import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { app, webContents } from "electron";
import { TaskBrowsers } from "../../../src/core/browser/taskBrowsers";
import { WebSignIns } from "../../../src/core/browser/webSignIns";
import { createTaskBrowserHost } from "../../../src/main/host/taskBrowser";
import type { BrowserEntryRun } from "../../helpers/browserEntry";

/**
 * The task browser's core and its built-in engine in an Electron of their own,
 * for `tests/e2e/task-browser-page-moves.spec.ts`. Two sites are signed in to
 * the kept profile, each with a service worker of its own that answers its
 * "/account" and sends its "/sent-on" to the other site's "/account".
 *
 * The core's owners below are one import further than a journey's own reach
 * (docs/testing/task-browser-owners.md), so a change to one asks for it here.
 *
 * @journey-area src/core/browser/browserFacts.ts
 * @journey-area src/core/browser/captainOpens.ts
 * @journey-area src/core/browser/endedBrowsers.ts
 * @journey-area src/core/browser/pageWatchers.ts
 */

export type PageMoveStep = {
  name: string;
  /** What the first site's page does; `SITE` and `OTHER` are the two sites. */
  script: string;
  /** Whether the task may use the other site's sign-in too. */
  both?: boolean;
};
/** The documents that ran after the move, each by who answered it, and the audit stream's pages. */
export type PageMoveAnswer = { ran: string[]; pages: string[] };

const ran: string[] = [];

async function openSites(): Promise<{ site: string; other: string }> {
  const server = createServer((request, response) => {
    const { pathname, search } = new URL(request.url ?? "/", "http://any");
    const telling = (by: string) => `<!doctype html><title>${by}</title><body><script>
      const SITE = "${site}", OTHER = "${other}";
      const link = (href, target = "") => {
        const made = Object.assign(document.createElement("a"), { href, target, rel: target && "noopener" });
        document.body.append(made);
        made.click();
      };
      const send = (action) => {
        const made = Object.assign(document.createElement("form"), { action, method: "post" });
        document.body.append(made);
        made.submit();
      };
      const signed = document.cookie.includes("signed=in") ? "signed in" : "signed out";
      fetch("/ran?" + encodeURIComponent(location.origin + location.pathname + " from ${by}, " + signed));
    </script>`;
    if (pathname === "/ran") {
      ran.push(decodeURIComponent(search.slice(1)));
      response.end();
      return;
    }
    if (pathname === "/worker.js") {
      const answers = `self.addEventListener("fetch", (event) => {
        if (event.request.mode !== "navigate") return;
        const { origin, pathname } = new URL(event.request.url);
        const elsewhere = origin === "${site}" ? "${other}" : "${site}";
        event.respondWith(pathname === "/sent-on" ? Response.redirect(elsewhere + "/account")
          : new Response(${JSON.stringify(telling("its worker"))}, { headers: { "content-type": "text/html" } }));
      });`;
      response.setHeader("content-type", "text/javascript");
      response.end(answers);
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (pathname === "/redirects") {
      response.writeHead(302, { location: `${other}/account` });
      response.end();
      return;
    }
    if (pathname === "/signs-in")
      response.setHeader("set-cookie", "signed=in; path=/; max-age=999");
    response.end(telling("its server"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const site = `http://localhost:${port}`;
  const other = `http://127.0.0.1:${port}`;
  return { site, other };
}

const pageAt = (url: string) =>
  webContents.getAllWebContents().find((each) => each.getURL() === url);

/** Waits until nothing more ran, loaded or was asked for a second. */
async function quiet(seen: () => unknown): Promise<void> {
  let last = "";
  for (let same = 0; same < 10; ) {
    await new Promise((done) => setTimeout(done, 100));
    const now = JSON.stringify([
      seen(),
      webContents.getAllWebContents().map((each) => each.isLoading()),
    ]);
    same = now === last ? same + 1 : 0;
    last = now;
  }
}

async function runSteps(run: BrowserEntryRun<PageMoveStep>): Promise<Record<string, unknown>> {
  const { site, other } = await openSites();
  const signIns = new WebSignIns(join(run.evidence, "sign-ins"));
  const pages: string[] = [];
  const browsers = new TaskBrowsers({
    host: createTaskBrowserHost(),
    evidenceDir: () => run.evidence,
    signIns,
    audit: (_task, body) => {
      if (body.name === "browser.page") pages.push(`${body.url} ${body.outcome}`);
    },
  });
  const named = (each: string) => each.replaceAll(site, "site").replaceAll(other, "other site");
  const kept = (url: string) => signIns.record(new URL(url).host, { automatic: true });

  for (const at of [site, other]) {
    kept(at);
    await browsers.forTask(`signs in at ${at}`).navigate({ url: `${at}/signs-in` });
    await pageAt(`${at}/signs-in`)?.executeJavaScript(`(async () => {
      for (const scope of ["/account", "/sent-on"]) {
        const { installing } = await navigator.serviceWorker.register("/worker.js", { scope });
        await new Promise((done) => {
          installing.onstatechange = () => installing.state === "activated" && done();
        });
      }
    })()`);
    browsers.closeAll();
  }

  const answers: Record<string, unknown> = {};
  for (const step of run.steps) {
    browsers.closeAll();
    if (step.both) kept(other);
    else signIns.remove(new URL(other).host);
    const crewmate = browsers.forTask(step.name);
    // Each open outside the kept profile adds one site's sign-in by its rule,
    // and the first open of a site not added yet leaves the profile.
    const opens = step.both ? [other, site, site] : [site];
    for (const at of opens) await crewmate.navigate({ url: `${at}/` });
    const page = pageAt(`${site}/`);
    if (!page) throw new Error("The site's page is not open");
    await quiet(() => [ran, pages]);
    ran.length = 0;
    pages.length = 0;
    await page.executeJavaScript(`${step.script}; 0`);
    await quiet(() => [ran, pages]);
    answers[step.name] = { ran: ran.map(named), pages: pages.map(named) } satisfies PageMoveAnswer;
  }
  browsers.closeAll();
  return answers;
}

app.dock?.hide();
app.on("window-all-closed", () => undefined);
void app
  .whenReady()
  .then(async () => {
    const run = JSON.parse(readFileSync(process.argv.at(-1) ?? "", "utf8"));
    writeFileSync(run.answers, JSON.stringify(await runSteps(run), null, 2));
    app.exit(0);
  })
  .catch((error: unknown) => {
    console.error(error);
    app.exit(1);
  });
