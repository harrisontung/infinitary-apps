import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CARD_MEDIA_TYPES, type CardMediaExtension } from "@shared/cardPictures";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FrameMountRegistry } from "./frameMounts";
import { answerFrameRequest, MEDIA_PIECE_BYTES, type PictureSource } from "./frameProtocol";

/**
 * Formal verification (property test), the task's rule: "any part of a
 * card's recording or sound a player asks for is answered with exactly that
 * part, to its own end, whichever computer keeps the file". Chromium's
 * player reads no Content-Range on this scheme and takes an answer's length
 * as the rest of the file, so an answer cut short ends the recording there.
 *
 * Why a property test: the rule is over file sizes and byte ranges up to
 * megabytes, too many to run every one, and no prover reads TypeScript.
 */

const SEED = 0x26127;
const ASKS = 400;

/** A small fixed-seed generator (mulberry32), so every run tries the same cases. */
function random(seed: number) {
  let state = seed >>> 0;
  const int = (below: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
  return { int, pick };
}

/** No two offsets a piece apart hold the same bytes, so a piece sent twice or skipped shows. */
function recordingOf(size: number): Buffer {
  const bytes = Buffer.alloc(size);
  for (let at = 0; at < size; at++) bytes[at] = (at * 31 + (at >>> 8) * 7 + (at >>> 16)) & 0xff;
  return bytes;
}

describe("formal verification: a card's recording is answered to the end of what was asked", () => {
  it(`holds on this computer and on another across ${ASKS} generated asks (seed ${SEED})`, async () => {
    const rng = random(SEED);
    const P = MEDIA_PIECE_BYTES;
    const sizes = [1, 2, P - 1, P, P + 1, 2 * P - 1, 2 * P, 2 * P + 1, 3 * P];
    for (let more = 0; more < 6; more++) sizes.push(1 + rng.int(3 * P));
    const root = scratchDir("fm-card-recordings-");
    await mkdir(join(root, "t1", "cards"), { recursive: true });
    const kinds = Object.keys(CARD_MEDIA_TYPES) as CardMediaExtension[];
    const files = new Map<string, Buffer>();
    for (const [index, size] of sizes.entries()) {
      const name = `t1-${index.toString(16).padStart(32, "0")}.${kinds[index % kinds.length]}`;
      files.set(name, recordingOf(size));
      await writeFile(join(root, "t1", "cards", name), files.get(name) as Buffer);
    }
    const another: PictureSource = {
      fetch: async () => new Uint8Array(),
      fetchMedia: async (name, offset, length) => {
        // The connection refuses a longer ask (`inf:cards:media`).
        expect(length).toBeLessThanOrEqual(P);
        const bytes = files.get(name) as Buffer;
        return { data: bytes.subarray(offset, offset + length), size: bytes.length };
      },
    };
    const keptOn = { "this computer": { root }, "another computer": another };
    // How far the generated asks reached, so a run that only met refusals cannot pass.
    const reached = { whole: 0, parts: 0, past: 0, crossed: 0 };
    for (let ask = 0; ask < ASKS; ask++) {
      const [name, bytes] = rng.pick([...files]);
      const size = bytes.length;
      const edge = rng.pick([0, P - 1, P, P + 1, 2 * P, size - 1, size]);
      const start = rng.int(2) ? edge : rng.int(size + 2);
      const last = start + rng.pick([0, 1, P - 1, P, P + 1, rng.int(2 * P)]);
      const suffix = rng.pick([0, 1, P, P + 1, size, size + 1, 1 + rng.int(size)]);
      // Each ask with the part it means, worked out from HTTP's words: null for one past the end.
      const { range, part } = rng.pick([
        { range: null, part: [0, size - 1] },
        { range: `bytes=${start}-`, part: start < size ? [start, size - 1] : null },
        {
          range: `bytes=${start}-${last}`,
          part: start < size ? [start, Math.min(last, size - 1)] : null,
        },
        { range: `bytes=-${suffix}`, part: suffix ? [Math.max(0, size - suffix), size - 1] : null },
      ]);
      for (const [where, pictures] of Object.entries(keptOn)) {
        const said = `${range} of ${size} bytes on ${where}`;
        const answer = await answerFrameRequest(
          `app-frame://media/${name}`,
          { mounts: new FrameMountRegistry(), fonts: {}, pictures: () => pictures },
          undefined,
          { method: "GET", range },
        );
        if (!part) {
          expect(answer.status, said).toBe(416);
          reached.past++;
          continue;
        }
        const [from, to] = part as [number, number];
        expect(answer.status, said).toBe(range ? 206 : 200);
        expect(answer.headers.get("content-length"), said).toBe(String(to - from + 1));
        expect(answer.headers.get("content-range"), said).toBe(
          range ? `bytes ${from}-${to}/${size}` : null,
        );
        const body = Buffer.from(await answer.arrayBuffer());
        expect(body.equals(bytes.subarray(from, to + 1)), said).toBe(true);
        reached[range ? "parts" : "whole"]++;
        if (to - from + 1 > P) reached.crossed++;
      }
    }
    for (const [what, count] of Object.entries(reached)) expect(count, what).toBeGreaterThan(50);
  });
});
