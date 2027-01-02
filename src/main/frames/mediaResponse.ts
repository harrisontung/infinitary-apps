/**
 * How a demo recording is answered (docs/card-authoring.md "Demo
 * recordings"): a `<video>` asks for its file a range at a time, to start
 * playing before it has every byte and to seek without reading from the
 * start, so the answer honours one byte range - 206 with the part asked for,
 * 416 for a range past the end - and the whole file otherwise. Several
 * ranges in one request are answered with the whole file, which HTTP allows
 * and no media player asks for.
 */

/** The part of a file one request asks for, inclusive at both ends. */
export type ByteRange = { start: number; end: number };

/**
 * What a `Range` header asks of a file of `size` bytes: the one range,
 * `unsatisfiable` for a range that starts past the end, or `undefined` for
 * no header, a malformed one or several ranges - each answered whole.
 */
export function requestedRange(
  header: string | null | undefined,
  size: number,
): ByteRange | "unsatisfiable" | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match) return undefined;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return undefined;
  if (first === "") {
    // The last N bytes.
    const suffix = Number(last);
    if (suffix === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return "unsatisfiable";
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  if (end < start) return undefined;
  return { start, end };
}

function mediaHeaders(contentType: string, length: number): Record<string, string> {
  return {
    "content-type": contentType,
    "content-length": String(length),
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    // Read from its file each time, never kept in the browser's cache: a
    // recording is up to 16 MB, and the task's folder already keeps it.
    "cache-control": "no-store",
  };
}

/**
 * The answer for one request of a recording of `size` bytes: `read` gives
 * the bytes of the range to send (a stream, so a file is never held whole)
 * and is called only once the range is known to be in the file.
 *
 * Hand it the range as it was asked, never cut to a piece: Chromium's player
 * reads no Content-Range outside http and https, so on the frame scheme it
 * takes an answer's length as the rest of the file. An open-ended first ask
 * (bytes=0-) answered with one piece made the player end there, a few
 * seconds in. A file read a piece at a time is answered with `inPieces`.
 */
export async function mediaResponse(
  rangeHeader: string | null | undefined,
  size: number,
  contentType: string,
  read: (range: ByteRange) => Promise<BodyInit>,
): Promise<Response> {
  const range = requestedRange(rangeHeader, size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${size}`, "x-content-type-options": "nosniff" },
    });
  }
  if (!range) {
    return new Response(size === 0 ? null : await read({ start: 0, end: size - 1 }), {
      status: 200,
      headers: mediaHeaders(contentType, size),
    });
  }
  return new Response(await read(range), {
    status: 206,
    headers: {
      ...mediaHeaders(contentType, range.end - range.start + 1),
      "content-range": `bytes ${range.start}-${range.end}/${size}`,
    },
  });
}

/**
 * A range's bytes from a file read a piece at a time: `read` gives the piece
 * at an offset, as far as it reaches and never past the range. The first is
 * read before answering, so one that fails is refused rather than cut short;
 * each later one is read only as the player takes the bytes, so a paused or
 * seeking player reads no further and the file is never held whole. A later
 * piece that fails ends the stream.
 */
export async function inPieces(
  { start, end }: ByteRange,
  read: (at: number) => Promise<Uint8Array>,
): Promise<BodyInit> {
  let at = start;
  const next = async (): Promise<Uint8Array> => {
    const piece = await read(at);
    if (piece.byteLength === 0 || at + piece.byteLength > end + 1)
      throw new Error("a piece of the wrong size");
    at += piece.byteLength;
    return piece;
  };
  const first = await next();
  if (at > end) return first as BodyInit;
  return new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(first),
    pull: async (controller) => {
      controller.enqueue(await next());
      if (at > end) controller.close();
    },
  });
}
