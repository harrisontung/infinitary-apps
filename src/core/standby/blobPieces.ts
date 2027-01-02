import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { STANDBY_PIECE_ORDER, standbyOrders } from "@shared/standby";
import { PLACED_COPY_CHUNK_BYTES } from "@shared/work";

/** Asks one copy an order of the home's stream. */
export type AskCopy = (channel: string, args: unknown) => Promise<unknown>;

const PIECE = PLACED_COPY_CHUNK_BYTES;

/** A blob in pieces, by its hash; answers the hash. */
export async function sendBlob(ask: AskCopy, data: Buffer): Promise<string> {
  const sha256 = createHash("sha256").update(data).digest("hex");
  let offset = 0;
  do {
    const piece = data.subarray(offset, offset + PIECE);
    const answer = standbyOrders[STANDBY_PIECE_ORDER].response.parse(
      await ask(STANDBY_PIECE_ORDER, [
        { sha256, size: data.length, offset, data: piece.toString("base64") },
      ]),
    );
    offset += piece.length;
    if (answer.complete) break;
  } while (offset < data.length);
  return sha256;
}

/** A file's bytes as a blob, read a piece at a time. */
export async function sendFileBlob(
  ask: AskCopy,
  abs: string,
  sha256: string,
  size: number,
): Promise<void> {
  const handle = await open(abs, "r");
  try {
    let offset = 0;
    do {
      const buffer = Buffer.alloc(Math.min(PIECE, size - offset));
      const { bytesRead } = buffer.length
        ? await handle.read(buffer, 0, buffer.length, offset)
        : { bytesRead: 0 };
      const answer = standbyOrders[STANDBY_PIECE_ORDER].response.parse(
        await ask(STANDBY_PIECE_ORDER, [
          { sha256, size, offset, data: buffer.subarray(0, bytesRead).toString("base64") },
        ]),
      );
      offset += bytesRead;
      if (answer.complete || bytesRead === 0) break;
    } while (offset < size);
  } finally {
    await handle.close();
  }
}
