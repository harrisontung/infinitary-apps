import { join } from "node:path";
import { FirstMates, OWN } from "@core/devices/firstMates";
import { createKeyIdentity } from "@core/devices/identity";
import { buildPairingLink, type DeviceGrant, deviceGrantSchema } from "@shared/devices";
import type { HomeAtAnswer } from "@shared/homeAt";
import type { LinkAtAnswer } from "@shared/joinByAddress";
import { expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { ShellJoins, type ShellJoinsHost } from "./shellJoin";
import type { ShellOptions } from "./shellOptions";
import { ShellSetUp } from "./shellSetUp";

/**
 * Two rules of setting a first mate up on another computer from any window
 * (docs/first-launch.md, "Setting it up from here"):
 *
 * 1. A setup that stops, is cancelled or is left changes no kept first mate.
 * 2. The window shows another first mate only after a press that says so,
 *    except that a new install, with nothing done on it and nothing else
 *    kept, goes straight on to the one it set up.
 *
 * Bound: every order of up to `LONGEST` events that can happen next, from
 * every kind of window, on the real run, joins and kept list, with SSH and
 * the pairing wire standing in.
 */

const LONGEST = 5;

/** What the window is as the person starts. */
const WINDOWS = [
  "own",
  "new",
  "new-keeps",
  "own-shows-kept",
  "view",
  "beside",
  "beside-owned",
] as const;
type Window = (typeof WINDOWS)[number];

const EVENTS = [
  "start",
  "stops",
  "started",
  "link",
  "no-link",
  "not-joined",
  "again",
  "cancel",
  "leave",
  "first-work",
  "switch",
  "show",
] as const;
type Event = (typeof EVENTS)[number];

const pin = (n: number) => pins[n] as string;
const pins = [1, 2].map((n) => createKeyIdentity(`Home ${n}`).pin);
const device = createKeyIdentity("device");
const grantFor = (n: number): DeviceGrant =>
  deviceGrantSchema.parse({
    at: `192.168.1.${10 + n}:47615`,
    homeKey: pin(n),
    deviceId: `device-${n}`,
    kind: "view",
    key: device.key,
    cert: device.cert,
  });
const LINK = buildPairingLink({
  kind: "view",
  at: "192.168.1.11:47615",
  key: pin(1),
  code: pin(0),
});

const settle = () => new Promise<void>((done) => setImmediate(done));

async function world(window: Window) {
  const firstMates = new FirstMates(join(scratchDir("infinitary-set-up-"), "joined"), () => {});
  const keeps = window === "new-keeps" || window === "own-shows-kept" || window === "view";
  if (window === "view") firstMates.joinAsTop(grantFor(0), 1);
  else if (keeps) firstMates.add(grantFor(0), 1, null, window === "own-shows-kept");
  const at = {
    /** What the window shows, moved only by what the shell was told to show. */
    shows: firstMates.read().shown,
    untouched: window === "new" || window === "new-keeps" || window === "beside-owned",
    pending: [] as ((answer: HomeAtAnswer) => void)[],
    asked: [] as ((answer: LinkAtAnswer) => void)[],
    joins: true,
  };
  const login = {
    homeAt: () => new Promise<HomeAtAnswer>((done) => at.pending.push(done)),
    // As the setup itself does, a cancel is heard at its next step.
    cancelHomeAt: () => {},
    linkAt: () => new Promise<LinkAtAnswer>((done) => at.asked.push(done)),
  };
  const shown = window === "own-shows-kept" ? at.shows : null;
  const mode = {
    kind: window === "view" ? "view" : window.startsWith("beside") ? "beside" : "home",
    shown,
    core: { services: { remoteLogin: login } },
    beside: {
      ...login,
      setsUp: () => true,
      joinState: () => (window === "beside-owned" ? { owned: { pid: 1 } } : "outside"),
    },
  };
  const options = {
    deviceName: async () => "MacBook Air",
    setUp: () => login,
    signIn: () => login,
  } as unknown as ShellOptions;
  const host = {
    mode,
    switching: null,
    now: () => 2,
    firstMates,
    dispatch: async () => ({ untouched: at.untouched }),
    showsAnother: () => mode.kind !== "view" && at.shows !== OWN,
    tailscale: {
      claimLink: async () => {
        if (!at.joins) throw new Error("refused");
        return grantFor(1);
      },
    },
    switchToView: async () => {
      at.shows = firstMates.read().shown;
      host.switching = null;
    },
    showNow: async (id: string) => {
      at.shows = id;
    },
    openLinks: () => {},
  } as unknown as ShellJoinsHost;
  const joins = new ShellJoins(options, host);
  const setUp = new ShellSetUp(options, {
    mode: mode as never,
    joins,
    remoteOff: () => false,
    nameOfHome: () => null,
    broadcast: () => {},
    notifications: { supported: () => true, focused: () => false, show: () => {} },
    show: async (id) => {
      at.shows = id;
      return true;
    },
  });
  const kept = () => firstMates.read().entries.map((entry) => entry.id);
  return { at, firstMates, runs: setUp.runs, kept };
}

/** Plays one order, says every rule it broke, and which events may come next. */
async function play(window: Window, order: Event[]): Promise<{ broken: string[]; next: Event[] }> {
  const { at, firstMates, runs, kept } = await world(window);
  const broken: string[] = [];
  const first = { shows: at.shows, kept: kept() };
  let shows = at.shows;
  let listed = first.kept;
  /** The setup a link joined, which alone may add to the list. */
  let joining = false;
  for (const event of order) {
    const run = runs.current();
    const id = run?.id ?? "";
    let pressed = false;
    joining = false;
    if (event === "start") runs.ask({ do: "start", address: "sam@studio" });
    if (event === "stops")
      at.pending.shift()?.({ refused: "unreachable", step: "send", name: "studio" });
    if (event === "started")
      at.pending.shift()?.({
        started: true,
        address: "sam@studio",
        name: "studio",
        lingerOff: false,
        waitsForLogin: false,
        private: true,
      });
    if (event === "link" || event === "not-joined") {
      at.joins = event === "link";
      // Only a setup still wanted may join: one cancelled or left spends no link.
      joining = event === "link" && run?.at === "working" && !run.cancelling;
      at.asked.shift()?.({ link: LINK, host: null });
    }
    if (event === "no-link") at.asked.shift()?.({ refused: "too-old" });
    if (event === "again" || event === "cancel" || event === "leave")
      runs.ask({ do: event, run: id });
    if (event === "first-work") at.untouched = false;
    if (event === "switch" || event === "show") {
      const to = event === "show" ? run?.at === "ready" && run.firstMate : first.kept[0];
      if (to) {
        pressed = true;
        firstMates.show(to, 3);
        at.shows = to;
        runs.over(to);
      }
    }
    await settle();
    await settle();
    const now = kept();
    const added = now.filter((one) => !listed.includes(one));
    const gone = listed.filter((one) => !now.includes(one));
    if (gone.length > 0) broken.push(`${event} dropped a kept first mate`);
    if (added.length > (joining ? 1 : 0)) broken.push(`${event} added a kept first mate`);
    const straightOn =
      joining &&
      at.untouched &&
      first.kept.length === 0 &&
      ["new", "beside-owned"].includes(window);
    if (at.shows !== shows && !pressed && !straightOn)
      broken.push(`${event} showed another first mate with no press`);
    if (firstMates.read().shown !== at.shows) broken.push(`${event} saved another as shown`);
    shows = at.shows;
    listed = now;
  }
  const run = runs.current();
  const next: Event[] = [];
  if (run?.at !== "working") next.push("start");
  if (at.pending.length > 0) next.push("stops", "started");
  if (at.asked.length > 0) next.push("link", "no-link", "not-joined");
  if (run?.at === "stopped") next.push("again");
  if (run?.at === "working" && !run.cancelling) next.push("cancel");
  if (run) next.push("leave");
  if (at.untouched && run) next.push("first-work");
  if (first.kept[0] && shows !== first.kept[0]) next.push("switch");
  if (run?.at === "ready") next.push("show");
  return { broken, next };
}

it.each(WINDOWS)(
  "from a window that is %s, keeps every first mate as it is and shows another only after a press",
  async (window) => {
    const broken: string[] = [];
    let ready = 0;
    let orders: Event[][] = [[]];
    for (let length = 0; length <= LONGEST; length++) {
      const longer: Event[][] = [];
      for (const order of orders) {
        const went = await play(window, order);
        broken.push(...went.broken.map((what) => `${order.join(" > ")}: ${what}`));
        if (went.next.includes("show")) ready++;
        longer.push(...went.next.map((event) => [...order, event]));
      }
      orders = longer;
    }
    expect(broken.slice(0, 5)).toEqual([]);
    // The orders reach a first mate set up and kept unshown, so the rules were tried past it.
    expect(ready).toBeGreaterThan(0);
  },
  60_000,
);
