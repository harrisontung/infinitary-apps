import { BOOT_CLOSED_EXIT } from "@shared/bootOptions";
import type { HomeAtAnswer } from "@shared/homeAt";
import { expect, it } from "vitest";
import type { Look } from "./farLook";
import { type HomeReach, homeAt } from "./homeAt";

/**
 * A rule of setting a first mate up on another computer from any window
 * (docs/first-launch.md, "Setting it up from here"): it never starts a
 * first mate on an account that runs work for one, nor where another
 * account's first mate answers or that computer's organization keeps this
 * one out, and every stop before the start leaves no copy there.
 *
 * Bound: every combination, on the real `homeAt` over a stand-in SSH, of
 * the account signed in to (an ordinary one, or root with and without the
 * yes to make one), what that account is as first looked at and again once
 * the copy is there (free, works for another first mate, its closed window
 * joined one), what Infinitary there answers, whether another first mate
 * holds the port, how the copy arrives (sent, or the Ubuntu package), what
 * its start answers, and the step during which the person cancels, if any.
 */

const ACCOUNTS = ["ordinary", "root", "root-agreed"] as const;
const WORKS = ["free", "joined", "window-joined"] as const;
const LINKS = [
  "link",
  "not-open",
  "too-old",
  "organization",
  "works-for",
  "controls",
  "refused",
] as const;
const PORTS = ["free", "busy"] as const;
const COPIES = ["sent", "package"] as const;
const BOOTS = [0, 1, BOOT_CLOSED_EXIT] as const;
const CANCELS = ["never", "first-look", "link", "port", "copy", "second-look"] as const;
const HOME = "a-first-mate-elsewhere";

type Case = {
  account: (typeof ACCOUNTS)[number];
  first: (typeof WORKS)[number];
  again: (typeof WORKS)[number];
  link: (typeof LINKS)[number];
  port: (typeof PORTS)[number];
  copy: (typeof COPIES)[number];
  boot: (typeof BOOTS)[number];
  cancel: (typeof CANCELS)[number];
};

function cases(): Case[] {
  const all: Case[] = [];
  for (const account of ACCOUNTS)
    for (const first of WORKS)
      for (const again of WORKS)
        for (const link of LINKS)
          for (const port of PORTS)
            for (const copy of COPIES)
              for (const boot of BOOTS)
                for (const cancel of CANCELS)
                  all.push({ account, first, again, link, port, copy, boot, cancel });
  return all;
}

/** One setup at a stand-in computer: its answer, whether a first mate was started, and whether a copy is left. */
async function setUp(at: Case): Promise<{ answer: HomeAtAnswer; started: boolean; copy: boolean }> {
  const there = { started: false, copy: false, looks: 0 };
  const typed = at.account === "ordinary" ? "sam@vps" : "root@vps";
  const cancels = new Set<string>();
  /** The person's Cancel, heard while this step runs there. */
  const during = (step: Case["cancel"]) => {
    if (at.cancel === step) cancels.add(typed);
  };
  const works = (now: Case["first"]): Partial<Look> =>
    now === "joined"
      ? { joined: true, home: HOME }
      : now === "window-joined"
        ? { windowHome: HOME, windowDevice: "d1" }
        : {};
  const look = (address: string): Look => {
    const root = address.startsWith("root@");
    if (!root) there.looks++;
    during(there.looks > 1 ? "second-look" : "first-look");
    return {
      os: "Linux",
      arch: "x86_64",
      needs: [],
      installs: {},
      sandboxOff: false,
      systemd: true,
      name: "vps",
      uid: root ? 0 : 1001,
      user: root ? "root" : "sam",
      ...(at.copy === "package" ? { distro: "ubuntu", release: "24.04", sudo: "free" } : {}),
      ...(root ? {} : works(there.looks > 1 ? at.again : at.first)),
    };
  };
  const remembered = new Map<string, unknown>([["root@vps", { line: "vps key" }]]);
  const ran = (stdout: string, code = 0) => ({ stdout, stderr: "", code, stopped: false });
  const reach = {
    options: {
      pairing: {
        ownUid: 501,
        rememberedHost: (address: string) => remembered.get(address),
        rememberHost: (address: string, key: unknown) => remembered.set(address, key),
        ownKeyPlacedIn: () => false,
        ownKeyPlacedAt: () => {},
      },
      here: () => ({ path: "/tmp/here", localityOf: () => "elsewhere", dispose: () => {} }),
    },
    builds: {
      readsPublished: () => at.copy === "package",
      canSend: () => true,
      fetches: () => false,
      for: async () => ({ form: "appimage", sha256: "0".repeat(64) }),
    },
    cancels,
    confirmHost: async () => ({ ok: true }),
    look: async (address: string) => look(address),
    withPassword: async (
      _a: string,
      _p: unknown,
      _s: unknown,
      attempt: () => Promise<unknown>,
    ) => ({
      ran: await attempt(),
    }),
    refusedOver: async (_a: string, refusal: string) => ({ refusal }),
    installUbuntu: async (
      _look: Look,
      how: { beforeInstall: () => Promise<void> },
    ): Promise<string> => {
      during("copy");
      await how.beforeInstall();
      return "ready";
    },
    askLink: async () => {
      during("link");
      return at.link === "link"
        ? { link: "infinitary://join?x", host: null }
        : { none: at.link, ...(at.link === "works-for" ? { home: HOME } : {}) };
    },
    sshFor: (address: string) => ({ ssh: { program: "none", args: [] }, address }),
    run: async ({ command }: { command: string[] }) => {
      const said = command.join(" ");
      if (command[0] === "/bin/rm") {
        there.copy = false;
        return ran("");
      }
      if (said.includes("useradd")) return ran("infinitary:account=infinitary\n");
      if (said.includes("start-at-boot")) {
        if (at.boot === 0) there.started = true;
        return ran(`infinitary:boot=${at.boot}\n`);
      }
      if (said.includes("infinitary:port=")) {
        during("port");
        return ran(at.port === "busy" ? "infinitary:port=busy\n" : "");
      }
      during("copy");
      there.copy = true;
      return ran("infinitary:kept=/home/sam/Applications/infinitary.AppImage\n");
    },
    stepper: () => ({ say: () => {}, refuse: () => {}, warn: () => {} }),
    once: (_key: string, run: () => Promise<unknown>) => run(),
  } as unknown as HomeReach;
  const answer = await homeAt(reach, typed, {
    finds: true,
    ...(at.account === "root-agreed" ? { account: true } : {}),
  });
  return { answer, started: there.started, copy: there.copy };
}

it("starts a first mate only on a free account of a computer that lets this one in, never after a cancel, and leaves no copy after a stop", async () => {
  const broken: string[] = [];
  let started = 0;
  for (const at of cases()) {
    const went = await setUp(at);
    // What the rule allows, worked out from the computer alone.
    const allowed =
      at.account !== "root" &&
      at.first === "free" &&
      at.again === "free" &&
      at.link === "not-open" &&
      at.port === "free" &&
      at.boot === 0 &&
      at.cancel === "never";
    if (went.started !== allowed || "started" in went.answer !== allowed)
      broken.push(`${JSON.stringify(at)}: ${JSON.stringify(went.answer)}`);
    if (went.started) started++;
    // A start that failed keeps the copy for Ask again; every stop before it, and a closed one, keeps none.
    const kept =
      went.started || ("refused" in went.answer && went.answer.refused === "not-started");
    if (went.copy && !kept) broken.push(`${JSON.stringify(at)}: left its copy`);
    // A stop for that account's first mate names it, so the window can say which one is kept here.
    if (
      "refused" in went.answer &&
      went.answer.refused === "already-joined" &&
      went.answer.home !== HOME
    )
      broken.push(`${JSON.stringify(at)}: named no first mate`);
  }
  expect(broken).toEqual([]);
  expect(started).toBe(4);
});
