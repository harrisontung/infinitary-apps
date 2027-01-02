import { WIRE_VERSION } from "./wire";

/**
 * The way between the app and its extension in the person's own Chrome
 * (docs/task-browser.md, "The person's own Chrome"). The relay between them
 * is a plain pipe any program of the person's could stand in, so neither end
 * trusts it: each signs the words both opened with, which hold both their
 * lasting keys and both keys made for this connection, and everything after
 * is sealed with what only those two can work out.
 *
 * Both ends run this file, over the cryptography the browser and Node share.
 */

const { subtle } = globalThis.crypto;
const CURVE = { name: "ECDSA", namedCurve: "P-256" };
const SIGNED = { name: "ECDSA", hash: "SHA-256" };
/** Chrome takes at most 1 MB from an app at once; a part is this much before it is sealed and written as text. */
const PART_BYTES = 512 * 1024;
/** What one message may come to: a file of the size a command may carry, written as text, and some. */
const MESSAGE_BYTES = 128 * 1024 * 1024;

type Bytes = Uint8Array<ArrayBuffer>;

/** One end's lasting key: its public half as text, and its use. The private half never leaves its store. */
export type Identity = { key: string; sign: (words: Bytes) => Promise<Bytes> };

export type End = "app" | "extension";

/** Why an end would not go on, for the app to say. */
export type ChannelRefusal =
  /** It speaks another version of the commands between them. */
  | "other-version"
  /** Its lasting key is not one this end was told to trust. */
  | "not-trusted"
  /** What it sent is not what its key would have signed or sealed. */
  | "not-proved";

export class ChannelRefused extends Error {
  constructor(readonly reason: ChannelRefusal) {
    // i18n-exempt: a log line; the person reads the catalog words for its reason
    super(`The other end of the relay was refused (${reason})`);
  }
}

type Hello = { version: number; key: string; once: string };

export type Channel = {
  /** The other end's lasting key. */
  peer: string;
  send: (message: unknown) => void;
};

export type ChannelInput = {
  end: End;
  identity: Identity;
  /** Stands in for `WIRE_VERSION` in a test. */
  version?: number;
  /** Whether the other end's lasting key is one this end knows. */
  trusts: (key: string) => boolean | Promise<boolean>;
  post: (message: unknown) => void;
  onOpen: (channel: Channel) => void;
  onMessage: (message: unknown) => void;
  /** The other end was refused, and nothing more of it is read. */
  onRefused: (refusal: ChannelRefused) => void;
};

const text = new TextEncoder();
const words = new TextDecoder();

export function toText(bytes: Uint8Array): string {
  let out = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(out);
}

export function fromText(value: string): Bytes {
  return Uint8Array.from(atob(value), (each) => each.charCodeAt(0));
}

/** A lasting key's two halves as an end uses them, from where that end keeps them. */
export async function identityOf(pair: {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}): Promise<Identity> {
  return {
    key: toText(new Uint8Array(await subtle.exportKey("raw", pair.publicKey))),
    sign: async (said) => new Uint8Array(await subtle.sign(SIGNED, pair.privateKey, said)),
  };
}

/** A new lasting key. `extractable` only for an end whose store keeps it as text. */
export function newIdentityKeys(extractable: boolean): Promise<CryptoKeyPair> {
  return subtle.generateKey(CURVE, extractable, ["sign", "verify"]);
}

function isHello(value: unknown): value is Hello {
  const hello = value as Partial<Hello> | undefined;
  return (
    typeof hello?.version === "number" &&
    typeof hello.key === "string" &&
    typeof hello.once === "string"
  );
}

/** One direction's seal: a key of its own, and a count no message shares. */
class Seal {
  private count = 0n;
  constructor(private readonly key: CryptoKey) {}
  private next(): { name: string; iv: Bytes } {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, this.count++);
    return { name: "AES-GCM", iv };
  }
  async close(part: Bytes): Promise<Bytes> {
    return new Uint8Array(await subtle.encrypt(this.next(), this.key, part));
  }
  async open(part: Bytes): Promise<Bytes> {
    return new Uint8Array(await subtle.decrypt(this.next(), this.key, part));
  }
}

/** Opens this end and answers where the other end's words go, in the order they came. */
export function openChannel(input: ChannelInput): { receive: (message: unknown) => void } {
  const { end, post } = input;
  const started = (async () => {
    const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
      "deriveBits",
    ]);
    const hello: Hello = {
      version: input.version ?? WIRE_VERSION,
      key: input.identity.key,
      once: toText(new Uint8Array(await subtle.exportKey("raw", pair.publicKey))),
    };
    post({ hello });
    return { pair, hello };
  })();

  let theirs: Hello | undefined;
  /** What both ends opened with, in one order both write. */
  let said = new Uint8Array();
  let opening: Seal | undefined;
  let proved = false;
  let refused = false;
  let parts: Bytes[] = [];
  let held = 0;
  let sending: Promise<void> = Promise.resolve();

  const signedBy = (who: End): Bytes => {
    // i18n-exempt: bytes each end signs, never shown
    const name = text.encode(`infinitary own chrome ${who}\0`);
    const whole = new Uint8Array(name.length + said.length);
    whole.set(name);
    whole.set(said, name.length);
    return whole;
  };

  const greeted = async (value: unknown): Promise<void> => {
    if (theirs || !isHello(value)) throw new ChannelRefused("not-proved");
    const own = await started;
    if (value.version !== own.hello.version) {
      throw new ChannelRefused("other-version");
    }
    theirs = value;
    const both = end === "app" ? [own.hello, value] : [value, own.hello];
    said = new Uint8Array(
      await subtle.digest(
        "SHA-256",
        text.encode(JSON.stringify(both.map(({ version, key, once }) => [version, key, once]))),
      ),
    );
    post({ proof: toText(await input.identity.sign(signedBy(end))) });
  };

  const proof = async (value: unknown): Promise<void> => {
    if (!theirs || proved || typeof value !== "string") throw new ChannelRefused("not-proved");
    const other: End = end === "app" ? "extension" : "app";
    const key = await subtle.importKey("raw", fromText(theirs.key), CURVE, false, ["verify"]);
    if (!(await subtle.verify(SIGNED, key, fromText(value), signedBy(other)))) {
      throw new ChannelRefused("not-proved");
    }
    // Asked only of a key that proved itself, so a store that learns a first key learns a real one.
    if (!(await input.trusts(theirs.key))) throw new ChannelRefused("not-trusted");
    const { pair } = await started;
    const once = await subtle.importKey(
      "raw",
      fromText(theirs.once),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const shared = await subtle.importKey(
      "raw",
      await subtle.deriveBits({ name: "ECDH", public: once }, pair.privateKey, 256),
      "HKDF",
      false,
      ["deriveKey"],
    );
    const sealOf = async (who: End): Promise<Seal> =>
      // i18n-exempt: a key's label, never shown
      new Seal(
        await subtle.deriveKey(
          { name: "HKDF", hash: "SHA-256", salt: said, info: text.encode(`from ${who}`) },
          shared,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ),
      );
    const closing = await sealOf(end);
    opening = await sealOf(other);
    proved = true;
    input.onOpen({
      peer: theirs.key,
      send: (message) => {
        const whole = text.encode(JSON.stringify(message));
        sending = sending
          .then(async () => {
            for (let at = 0; at < whole.length; at += PART_BYTES) {
              const body = whole.subarray(at, at + PART_BYTES);
              const part = new Uint8Array(body.length + 1);
              part[0] = at + PART_BYTES < whole.length ? 1 : 0;
              part.set(body, 1);
              post({ sealed: toText(await closing.close(part)) });
            }
          })
          // The other end is gone; its own close is what tells this one.
          .catch(() => undefined);
      },
    });
  };

  const sealed = async (value: unknown): Promise<void> => {
    if (!opening || typeof value !== "string") throw new ChannelRefused("not-proved");
    const part = await opening.open(fromText(value));
    parts.push(part.subarray(1));
    held += part.length;
    if (held > MESSAGE_BYTES) throw new ChannelRefused("not-proved");
    if (part[0] === 1) return;
    const whole = new Uint8Array(parts.reduce((sum, each) => sum + each.length, 0));
    let at = 0;
    for (const each of parts) {
      whole.set(each, at);
      at += each.length;
    }
    parts = [];
    held = 0;
    input.onMessage(JSON.parse(words.decode(whole)));
  };

  let reading: Promise<void> = Promise.resolve();
  const fail = (error: unknown): void => {
    if (refused) return;
    refused = true;
    input.onRefused(error instanceof ChannelRefused ? error : new ChannelRefused("not-proved"));
  };
  return {
    receive: (message) => {
      reading = reading.then(async () => {
        if (refused) return;
        const { hello, proof: signed, sealed: closed } = (message ?? {}) as Record<string, unknown>;
        try {
          if (hello !== undefined) await greeted(hello);
          else if (signed !== undefined) await proof(signed);
          else await sealed(closed);
        } catch (error) {
          fail(error);
        }
      });
    },
  };
}
