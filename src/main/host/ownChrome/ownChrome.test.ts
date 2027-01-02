import { connect, createServer } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, onTestFinished } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import type { HostOwnChromeOpen } from "../../../core/host";
import {
  type Channel,
  identityOf,
  newIdentityKeys,
  openChannel,
} from "../../../shared/ownChrome/channel";
import type { ToExtension } from "../../../shared/ownChrome/wire";
import { chromeRelay } from "./chromeRelay";
import { nativeFrame, nativeFrames } from "./nativeFrames";
import { createOwnChrome, type OwnChromeOptions } from "./ownChrome";

/**
 * The app's end of the person's own Chrome against an extension that answers
 * late or not at all, which a real one does only by chance; all it does with
 * a real Chrome is `ownChrome.integration.test.ts`.
 */

const settled = (ms: number) => new Promise((done) => setTimeout(done, ms));
const until = async (met: () => boolean) => {
  while (!met()) await settled(5);
};

const aSocket = () =>
  process.platform === "win32"
    ? `\\\\.\\pipe\\infinitary-own-chrome-unit-${process.pid}-${Date.now()}`
    : join(scratchDir("own-"), "s");

async function appEnd(options: Partial<OwnChromeOptions> = {}) {
  const socket = aSocket();
  const identity = await identityOf(await newIdentityKeys(false));
  const app = createOwnChrome({
    socket,
    platform: process.platform,
    identity: async () => identity,
    trusts: () => true,
    chromeRuns: async () => true,
    clipboard: {} as OwnChromeOptions["clipboard"],
    claims: () => false,
    ...options,
  });
  await app.listen();
  onTestFinished(() => app.close());
  return { app, socket };
}

/** An extension that proves itself, and answers only what `answer` does. */
async function extension(
  path: string,
  answer: (asked: ToExtension, say: Channel["send"]) => void = () => undefined,
) {
  const identity = await identityOf(await newIdentityKeys(false));
  const asked: ToExtension[] = [];
  const socket = connect(path);
  const gone = new Promise<void>((done) => socket.once("close", () => done()));
  const read = nativeFrames();
  let way: Channel | undefined;
  const channel = openChannel({
    end: "extension",
    identity,
    trusts: () => true,
    post: (message) => void (socket.writable && socket.write(nativeFrame(message))),
    onOpen: (open) => {
      way = open;
    },
    onMessage: (message) => {
      asked.push(message as ToExtension);
      if (way) answer(message as ToExtension, way.send);
    },
    onRefused: () => socket.destroy(),
  });
  socket.on("error", () => undefined);
  socket.on("data", (piece: Buffer) => {
    for (const message of read(piece)) channel.receive(message);
  });
  onTestFinished(() => void socket.destroy());
  return { asked, gone };
}

const wanted = {
  group: { task: "T-1", title: "T-1" },
  keepsFrom: [],
  viewport: { width: 800, height: 600 },
  onStopped: () => undefined,
} as unknown as HostOwnChromeOpen;

it.each([
  ["opens after its time", 120],
  ["never opens", undefined],
] as const)("gives up a tab that %s, by name, and keeps none", async (_how, opensAt) => {
  const { app, socket } = await appEnd({ openMs: 60 });
  const { asked } = await extension(socket, (ask, say) => {
    if (ask.do === "open" && opensAt !== undefined)
      setTimeout(() => say({ id: ask.id, ok: { tab: 7, version: "150" } }), opensAt);
  });
  await until(app.ready);
  await expect(app.open(wanted)).rejects.toMatchObject({ gap: "no-tab" });
  if (opensAt === undefined) return;
  await until(() => asked.length === 2);
  expect(asked[1]).toMatchObject({ do: "close", tab: 7 });
});

it("gives up a tab whose page answers nothing, and closes it", async () => {
  const { app, socket } = await appEnd({ openMs: 60 });
  const { asked } = await extension(socket, (ask, say) => {
    if (ask.do === "open") say({ id: ask.id, ok: { tab: 7, version: "150" } });
  });
  await until(app.ready);
  await expect(app.open(wanted)).rejects.toMatchObject({ gap: "no-tab" });
  await until(() => asked.some((ask) => ask.do === "close" && ask.tab === 7));
});

it("opens in the one Chrome profile in use of two that joined, and in neither while none is", async () => {
  const keys: string[] = [];
  let used = 0;
  const { app, socket } = await appEnd({
    openMs: 60,
    trusts: (key) => keys.push(key) > 0,
    uses: (key) => key === keys[used],
  });
  const ends: Awaited<ReturnType<typeof extension>>[] = [];
  for (const joined of [1, 2]) {
    ends.push(
      await extension(socket, (ask, say) => {
        if (ask.do === "remove") say({ id: ask.id, ok: {} } as Parameters<typeof say>[0]);
      }),
    );
    await until(() => app.joined?.().length === joined);
  }
  expect(app.joined?.()).toEqual(keys);
  for (const [at, other] of [
    [0, 1],
    [1, 0],
  ] as const) {
    used = at;
    for (const end of ends) end.asked.length = 0;
    await expect(app.open(wanted)).rejects.toMatchObject({ gap: "no-tab" });
    await until(() => ends[at]?.asked.some((ask) => ask.do === "open") === true);
    expect(ends[other]?.asked).toEqual([]);
  }
  used = 2;
  expect(app.ready()).toBe(false);
  expect(await app.gap()).toBe("no-extension");
  await expect(app.open(wanted)).rejects.toMatchObject({ gap: "no-extension" });
  await app.removeExtension(keys[0]);
  await ends[0]?.gone;
  await until(() => app.joined?.().length === 1);
  expect(app.joined?.()).toEqual([keys[1]]);
});

it("says Chrome is closed once it is, whatever its extension was turned away for", async () => {
  let runs = true;
  const { app, socket } = await appEnd({ trusts: () => false, chromeRuns: async () => runs });
  const { gone } = await extension(socket);
  await gone;
  expect(await app.gap()).toBe("not-trusted");
  runs = false;
  expect(await app.gap()).toBe("closed");
  runs = true;
  expect(await app.gap()).toBe("no-extension");
});

it.each([
  ["whole", 1_000],
  ["a byte at a time", 1],
])(
  "carries every message past the line's end Electron writes on Windows, sent %s",
  async (_how, size) => {
    const sent = [{ hello: "é" }, { sealed: "a".repeat(9_000) }, { sealed: "b" }];
    const bytes = Buffer.concat(sent.map(nativeFrame));
    const app = createServer((socket) => {
      socket.on("error", () => undefined);
      for (let at = 0; at < 60; at += size)
        socket.write(bytes.subarray(at, Math.min(at + size, 60)));
      socket.end(bytes.subarray(60));
    });
    const path = aSocket();
    await new Promise<void>((done) => app.listen(path, done));
    onTestFinished(() => void app.close());
    const output = new PassThrough();
    output.write("\r\n");
    await chromeRelay(path, { input: new PassThrough(), output, lineEnded: true });
    expect(nativeFrames()(output.read())).toEqual(sent);
  },
);
