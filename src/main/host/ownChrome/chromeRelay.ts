import { connect, type Socket } from "node:net";
import type { Readable, Writable } from "node:stream";

/**
 * Where `lineEnded`, this process's output already holds a line's end, as
 * Electron's does on Windows from before any of the app's code runs
 * (`ElectronMainDelegate::BasicStartupComplete`). Chrome takes those two
 * bytes for the start of the first message's length, so that message is made
 * as long as they then say: two zero bytes end the length, and spaces, which
 * JSON takes after any message, fill what is left.
 */
const LINE_END_AS_LENGTH = Buffer.from("\r\n\0\0").readUInt32LE();

function afterLineEnd(socket: Socket, output: Writable, end: () => void): void {
  let held: Buffer = Buffer.alloc(0);
  const first = (piece: Buffer): void => {
    held = Buffer.concat([held, piece]);
    if (held.length < 4) return;
    const length = held.readUInt32LE();
    if (length > LINE_END_AS_LENGTH) {
      end();
      return;
    }
    if (held.length < 4 + length) return;
    socket.off("data", first);
    const message = Buffer.alloc(2 + LINE_END_AS_LENGTH, " ");
    message.fill(0, 0, 2);
    held.copy(message, 2, 4, 4 + length);
    output.write(message);
    output.write(held.subarray(4 + length));
    socket.pipe(output, { end: false });
  };
  socket.on("data", first);
}

/**
 * The relay Chrome starts for Infinitary's extension (`<app> chrome-relay
 * <socket>`, docs/task-browser.md, "The person's own Chrome"): it joins
 * Chrome's pipe to the running app's socket and reads none of what passes but, on Windows, the first message's length,
 * since the two ends prove themselves to each other. With no app listening
 * it ends at once, and it ends when either side does.
 */
export function chromeRelay(
  path: string,
  { input, output, lineEnded }: { input: Readable; output: Writable; lineEnded: boolean },
): Promise<void> {
  return new Promise((done) => {
    const socket = connect(path);
    const end = (): void => {
      socket.destroy();
      done();
    };
    socket.once("connect", () => {
      input.pipe(socket);
      if (lineEnded) afterLineEnd(socket, output, end);
      else socket.pipe(output, { end: false });
    });
    socket.once("error", end);
    socket.once("close", end);
    input.once("end", end);
    input.once("error", end);
    output.once("error", end);
  });
}
