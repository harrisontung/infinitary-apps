import { describe, expect, it } from "vitest";
import {
  type ChannelInput,
  type ChannelRefusal,
  type End,
  type Identity,
  identityOf,
  newIdentityKeys,
  openChannel,
} from "./channel";

/**
 * The two ends of the relay to the person's own Chrome prove themselves to
 * each other (docs/task-browser.md, "The person's own Chrome"), through a
 * relay that may change, copy or make up what passes.
 */

const newIdentity = async () => identityOf(await newIdentityKeys(false));
type Words = Record<string, unknown>;

/** Both ends over a relay that may answer other words, or more, for each it carries. */
async function joined(
  options: {
    relay?: (from: End, message: Words) => Words[];
    app?: Partial<ChannelInput>;
    extension?: Partial<ChannelInput>;
  } = {},
) {
  const heard: Record<End, unknown[]> = { app: [], extension: [] };
  const refused: Partial<Record<End, ChannelRefusal>> = {};
  const say: Partial<Record<End, (message: unknown) => void>> = {};
  const receive: Partial<Record<End, (message: unknown) => void>> = {};
  const queued: [End, Words][] = [];
  const carry = (from: End, message: unknown): void => {
    // As the relay does: what it carries is text.
    const words = JSON.parse(JSON.stringify(message)) as Words;
    for (const each of options.relay?.(from, words) ?? [words]) {
      const to: End = from === "app" ? "extension" : "app";
      const end = receive[to];
      if (end) end(each);
      else queued.push([to, each]);
    }
  };
  for (const end of ["app", "extension"] as const) {
    receive[end] = openChannel({
      end,
      identity: await newIdentity(),
      trusts: () => true,
      post: (message) => carry(end, message),
      onOpen: ({ send }) => {
        say[end] = send;
      },
      onMessage: (message) => heard[end].push(message),
      onRefused: ({ reason }) => {
        refused[end] = reason;
      },
      ...options[end],
    }).receive;
  }
  for (const [to, message] of queued) receive[to]?.(message);
  const settled = async (done: () => boolean) => {
    for (let turn = 0; turn < 400 && !done(); turn += 1) await new Promise((r) => setTimeout(r, 5));
  };
  await settled(() => Boolean((say.app || refused.app) && (say.extension || refused.extension)));
  return { heard, refused, say, settled };
}

describe("the way between the app and its extension", () => {
  it("carries each end's words in order, one larger than Chrome takes at once too, and shows the relay none", async () => {
    const seen: string[] = [];
    const { heard, say, refused, settled } = await joined({
      relay: (_from, message) => {
        seen.push(JSON.stringify(message));
        return [message];
      },
    });
    const large = "x".repeat(1_300_000);
    say.app?.({ id: 1, do: "the words" });
    say.app?.({ id: 2, large });
    say.extension?.({ id: 1, ok: "the answer" });
    await settled(() => heard.extension.length === 2 && heard.app.length === 1);
    expect(heard.extension).toEqual([
      { id: 1, do: "the words" },
      { id: 2, large },
    ]);
    expect(heard.app).toEqual([{ id: 1, ok: "the answer" }]);
    expect(refused).toEqual({});
    expect(seen.join()).not.toMatch(/the words|the answer/);
    expect(Math.max(...seen.map((each) => each.length))).toBeLessThan(1024 * 1024);
  });

  it("refuses an end that shows another's key and cannot sign with it", async () => {
    const real = await newIdentity();
    const other = await newIdentity();
    const posing: Identity = { key: real.key, sign: other.sign };
    const { refused, say } = await joined({
      app: { trusts: (key) => key === real.key },
      extension: { identity: posing },
    });
    expect(refused.app).toBe("not-proved");
    expect(say.app).toBeUndefined();
  });

  it("refuses an end that proved itself but was never joined", async () => {
    const { refused, say } = await joined({ app: { trusts: () => false } });
    expect(refused.app).toBe("not-trusted");
    expect(say.app).toBeUndefined();
  });

  it("refuses an end whose commands are of another version", async () => {
    const { refused } = await joined({ extension: { version: 0 } });
    expect(refused).toMatchObject({ app: "other-version", extension: "other-version" });
  });

  it.each(["hello", "proof"] as const)(
    "refuses a relay that puts a %s of its own in",
    async (which) => {
      const made = await newIdentity();
      const { refused, say } = await joined({
        relay: (from, message) => {
          if (from !== "extension" || !message[which]) return [message];
          return which === "hello"
            ? [{ hello: { ...(message.hello as Words), key: made.key } }]
            : [{ proof: btoa("x".repeat(64)) }];
        },
      });
      expect(refused.app).toBe("not-proved");
      expect(say.app).toBeUndefined();
    },
  );

  it.each([
    [
      "changes a word",
      (sealed: string) => [sealed.replace(/^./, (first) => (first === "A" ? "B" : "A"))],
    ],
    ["sends one twice", (sealed: string) => [sealed, sealed]],
    ["keeps one back", (sealed: string, at: number) => (at === 0 ? [] : [sealed])],
  ])("refuses a relay that %s on its way, and reads nothing more", async (_what, change) => {
    let at = 0;
    const { heard, refused, say, settled } = await joined({
      relay: (from, message) =>
        from === "app" && typeof message.sealed === "string"
          ? change(message.sealed, at++).map((sealed) => ({ sealed }))
          : [message],
    });
    say.app?.({ id: 1 });
    say.app?.({ id: 2 });
    await settled(() => refused.extension !== undefined);
    expect(refused.extension).toBe("not-proved");
    expect(heard.extension).not.toContainEqual({ id: 2 });
  });
});
