import { endianness } from "node:os";

/**
 * Chrome's native messaging on a stream (docs/task-browser.md, "The
 * person's own Chrome"): each message is its length as four bytes in this
 * computer's own order, then that many bytes of JSON.
 */

/** Longer than any part the two ends write (`PART_BYTES` in @shared/ownChrome/channel.ts), sealed and as text. */
const LONGEST = 1024 * 1024;
const LITTLE = endianness() === "LE";

export function nativeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message));
  const length = Buffer.alloc(4);
  if (LITTLE) length.writeUInt32LE(body.length);
  else length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

/** Answers each whole message of a stream's pieces; throws on one that is not a message. */
export function nativeFrames(): (piece: Buffer) => unknown[] {
  let held: Buffer = Buffer.alloc(0);
  return (piece) => {
    held = Buffer.concat([held, piece]);
    const whole: unknown[] = [];
    while (held.length >= 4) {
      const length = LITTLE ? held.readUInt32LE() : held.readUInt32BE();
      if (length > LONGEST) throw new Error("a native message is too long");
      if (held.length < 4 + length) break;
      whole.push(JSON.parse(held.subarray(4, 4 + length).toString("utf8")));
      held = held.subarray(4 + length);
    }
    return whole;
  };
}
