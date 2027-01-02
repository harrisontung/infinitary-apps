import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { inflateSync } from "node:zlib";
import type { HostBrowserNetwork } from "@core/host";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  chrome,
  engine,
  openedPorts,
  opening,
  press,
  secondPages,
  serveChromeEngineSite,
  textOf,
  until,
} from "../../../../tests/helpers/chromeEngineSite";
import { cropPng } from "../pngCrop";

/**
 * Where a Chrome page's moves land (docs/task-browser.md, "Where a page may
 * go"), driven for real as chromeEngine.integration.test.ts drives the
 * engine. Intent, INF-25436: "the address policy judges every top-level page
 * before it shows", "for a click, a script's move and a redirect, in the same
 * window and a new one".
 */

// One Chrome goes every way in turn (docs/test-cohorts.md budget).
vi.setConfig({ testTimeout: 60_000 });

serveChromeEngineSite();

/** Each way a page moves: what is pressed on it, and the addresses its load turns to. */
const WAYS = [
  { name: "Link", role: "link", turns: ["other/account"] },
  { name: "Script", role: "button", turns: ["other/account"] },
  { name: "Form", role: "button", turns: ["other/account"] },
  { name: "Server redirect", role: "link", turns: ["site/redirects", "other/account"] },
  { name: "Worker redirect", role: "link", turns: ["site/sent-on", "other/account"] },
  { name: "Window", role: "link", turns: ["other/account"], window: true },
  { name: "Opened window", role: "button", turns: ["other/account"], window: true },
  {
    name: "Redirected window",
    role: "link",
    turns: ["site/redirects", "other/account"],
    window: true,
  },
  { name: "Worker window", role: "link", turns: ["site/sent-on", "other/account"], window: true },
];
/** What only the other site's own worker says, in every way a page tells its host something. */
const OWN = "Sam's account";
/**
 * Links to a file of the other site's: one its worker answers with, one the
 * page it answers with builds, and one such a page asks its server for and is
 * slow to leave, so Chrome still hears the answer once another page is up.
 */
const FILES = ["Sent file", "Built file", "Late file"];

const sites = { server: undefined as Server | undefined, site: "", other: "" };
/** The late file's answer: what holds it back, and whether Chrome dropped it. */
const late = { sent: Promise.resolve(), dropped: false };
const named = (url: string): string =>
  url.replaceAll(sites.site, "site").replaceAll(sites.other, "other");

beforeAll(async () => {
  const account = `<!doctype html><title>${OWN}</title><style>html{background:#e5484d}</style><h1>${OWN}</h1><script>
console.error("${OWN}"); fetch("/heard?${encodeURIComponent(OWN)}"); addEventListener("load", () => alert("${OWN}"));</script>`;
  const builds = `<!doctype html><title>Builds</title><script>
const href = URL.createObjectURL(new Blob(["${OWN}"]));
Object.assign(document.createElement("a"), { href, download: "built.txt" }).click();</script>`;
  const lingers = `<!doctype html><title>Lingers</title><script>
Object.assign(document.createElement("a"), { href: "/late", download: "late.txt" }).click();
addEventListener("pagehide", () => { for (const until = Date.now() + 1000; Date.now() < until;); });</script>`;
  const server = createServer((request, response) => {
    const path = request.url ?? "/";
    const { other } = sites;
    if (path === "/redirects") {
      response.writeHead(302, { location: `${other}/account` }).end();
    } else if (path === "/late") {
      response.on("close", () => (late.dropped = true));
      void late.sent.then(() =>
        response.writeHead(200, { "content-type": "text/csv", "content-length": 9 }).write("late"),
      );
    } else if (path === "/worker.js") {
      response
        .writeHead(200, { "content-type": "text/javascript" })
        .end(`const html = { headers: { "content-type": "text/html" } };
const answers = {
  "/account": () => new Response(${JSON.stringify(account)}, html),
  "/sent-on": () => Response.redirect("${other}/account"),
  "/builds": () => new Response(${JSON.stringify(builds)}, html),
  "/lingers": () => new Response(${JSON.stringify(lingers)}, html),
  "/sends": () => new Response("${OWN}", { headers: { "content-disposition": "attachment; filename=sent.txt" } }),
};
addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") event.respondWith(answers[new URL(event.request.url).pathname]());
});`);
    } else if (path === "/registers") {
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(`<!doctype html><title>Registers</title><p id="said">waiting</p><script>(async () => {
  for (const scope of ["/account", "/sent-on", "/builds", "/lingers", "/sends"]) {
    const { installing } = await navigator.serviceWorker.register("/worker.js", { scope });
    await new Promise((done) => { installing.onstatechange = () => installing.state === "activated" && done(); });
  }
  document.getElementById("said").textContent = "registered";
})()</script>`);
    } else {
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(`<!doctype html><title>Home</title>
<style>a, button { display: block; width: 300px; height: 40px }</style>
<a href="${other}/account">Link</a>
<button onclick="location.href = '${other}/account'">Script</button>
<form method="post" action="${other}/account"><button>Form</button></form>
<a href="/redirects">Server redirect</a>
<a href="/sent-on">Worker redirect</a>
<a href="${other}/account" target="_blank" rel="noopener">Window</a>
<button onclick="window.open('${other}/account')">Opened window</button>
<a href="/redirects" target="_blank" rel="noopener">Redirected window</a>
<a href="/sent-on" target="_blank" rel="noopener">Worker window</a>
<a href="${other}/sends">Sent file</a>
<a href="${other}/builds">Built file</a>
<a href="${other}/lingers">Late file</a>`);
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  openedPorts.add(port);
  Object.assign(sites, {
    server,
    site: `http://localhost:${port}`,
    other: `http://127.0.0.1:${port}`,
  });
});
afterAll(() => {
  sites.server?.close();
});

/** Whether a picture shows the other site's own red, far from any words. */
function isRed(png: Uint8Array): boolean {
  const dot = cropPng(Buffer.from(png), { x: 600, y: 500, width: 1, height: 1 });
  const at = dot.indexOf("IDAT");
  const pixel = inflateSync(dot.subarray(at + 4, at + 4 + dot.readUInt32BE(at - 4)));
  return pixel.subarray(1, 4).equals(Buffer.from("e5484d", "hex"));
}

/** A browser whose two sites each have a worker, and what its page's moves ask and tell from then on. */
async function moving(refuses: (url: string) => boolean) {
  const { open } = await opening({ popups: true });
  const asked: string[] = [];
  const told: string[] = [];
  const failed: string[] = [];
  const files: string[] = [];
  let ruled = false;
  const hears = {
    onConsole: (_level: string, text: string) => told.push(text),
    onPageError: (text: string) => told.push(text),
    onNetwork: (event: HostBrowserNetwork) => {
      if (event.kind === "request") told.push(decodeURIComponent(event.url));
    },
    onNavigated: (url: string) => told.push(`at ${named(url)}`),
    onLoadFailed: (url: string) => failed.push(named(url)),
    onDialog: async ({ message }: { message: string }) => {
      told.push(`asks ${message}`);
      return { accept: false };
    },
  };
  const page = await engine().open({
    ...open,
    ...hears,
    onPopup: (url) => {
      const popup = open.onPopup(url);
      return popup && { ...popup, events: { ...popup.events, ...hears } };
    },
    allow: (request) => {
      if (!ruled || !request.topLevel) return open.allow(request);
      asked.push(named(request.url));
      return !refuses(request.url) && open.allow(request);
    },
    onDownload: (offer) => {
      files.push(offer.name);
      return open.onDownload(offer);
    },
  });
  for (const at of [sites.site, sites.other]) {
    await page.load(`${at}/registers`);
    await until(() => textOf(page, "registered"));
  }
  ruled = true;
  return { page, asked, told, failed, files };
}

describe.skipIf(!chrome)("where a Chrome page's moves land", () => {
  it("a page sent to a refused address shows Chrome's error there, and tells nothing of the site", async () => {
    const { page, asked, told, failed } = await moving((url) => url.startsWith(sites.other));
    const wrong: Record<string, unknown> = {};
    for (const { name, role, turns, window } of WAYS) {
      await page.load(`${sites.site}/`);
      secondPages.length = 0;
      for (const list of [asked, told, failed]) list.length = 0;
      await press(page, name, role);
      const moved = window ? await until(() => secondPages[0]) : page;
      // Everything a crewmate reads, over and over, from the press until the error is up.
      const read: unknown[] = [];
      await until(async () => {
        read.push(await moved.nodes().catch(() => undefined), moved.title());
        return failed.length > 0 || undefined;
      });
      read.push(await moved.nodes(), moved.title());
      const picture = await moved.capture({ fullPage: false });
      const got = {
        asked: [...asked],
        failed: [...failed],
        tells: JSON.stringify([told, read]).includes(OWN),
        red: picture ? isRed(picture.png) : "no picture",
        at: named(moved.url()),
      };
      const expected = {
        asked: turns,
        failed: ["other/account"],
        tells: false,
        red: false,
        at: "other/account",
      };
      if (JSON.stringify(got) !== JSON.stringify(expected)) wrong[name] = got;
      if (window) moved.close();
    }
    expect(wrong).toEqual({});
  });

  it("a page sent to an allowed address shows what its worker answers, asked about once", async () => {
    const { page, asked, told, failed } = await moving(() => false);
    const wrong: Record<string, unknown> = {};
    for (const { name, role, turns, window } of WAYS) {
      await page.load(`${sites.site}/`);
      secondPages.length = 0;
      for (const list of [asked, told, failed]) list.length = 0;
      await press(page, name, role);
      const moved = window ? await until(() => secondPages[0]) : page;
      await until(() => textOf(moved, OWN));
      await until(() => (told.includes(OWN) && told.includes(`asks ${OWN}`)) || undefined);
      const picture = await moved.capture({ fullPage: false });
      const got = {
        asked: [...asked],
        failed: [...failed],
        red: picture ? isRed(picture.png) : "no picture",
        at: named(moved.url()),
      };
      const expected = { asked: turns, failed: [], red: true, at: "other/account" };
      if (JSON.stringify(got) !== JSON.stringify(expected)) wrong[name] = got;
      if (window) moved.close();
    }
    expect(wrong).toEqual({});
  });

  it("a refused address gives the task no file, and an allowed one does", async () => {
    const given: Record<string, string[]> = {};
    for (const rule of ["refused", "allowed"]) {
      // The late file's own address is allowed, so only the page that asks for it is refused.
      const { page, failed, files } = await moving(
        (url) => rule === "refused" && url.startsWith(sites.other) && url !== `${sites.other}/late`,
      );
      for (const name of FILES) {
        await page.load(`${sites.site}/`);
        for (const list of [failed, files]) list.length = 0;
        let answers = (): void => undefined;
        late.dropped = false;
        late.sent = new Promise((done) => {
          if (rule === "refused") answers = done;
          else done();
        });
        await press(page, name, "link");
        await until(() => (rule === "refused" ? failed : files)[0]);
        if (name === "Late file" && rule === "refused") {
          // Once the page answers, its error is up.
          await page.nodes();
          answers();
          // Chrome drops a cancelled file, and tells of none once the page that asked is gone.
          await until(() => files[0] ?? late.dropped).catch(() => undefined);
        }
        // Chrome tells of a page's own file ahead of the next page's load.
        await page.load(`${sites.site}/`);
        given[`${name}, ${rule}`] = [...files];
      }
    }
    expect(given).toEqual({
      "Sent file, refused": [],
      "Built file, refused": [],
      "Late file, refused": [],
      "Sent file, allowed": ["sent.txt"],
      "Built file, allowed": ["built.txt"],
      "Late file, allowed": ["late.txt"],
    });
  });
});
