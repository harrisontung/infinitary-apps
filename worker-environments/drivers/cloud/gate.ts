import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { type Failure, failureOf } from "../../lib/protocol.ts";
import type { CloudDriver, Running } from "./driver.ts";
import { SOCKETS } from "./ssh.ts";

/** A caller fetches its command's streams at once; one that never does has ended. */
const UNFETCHED_MS = 30_000;
/** How long an end waits for the caller that asks for it. */
const UNASKED_MS = 60_000;

type Command = Running & { fetched: Set<string>; timer?: NodeJS.Timeout; held?: Held };

/** A command this process itself asks for, whose words the gate holds until `exec.sh` names its ticket. */
export type Asked = {
  /** What stands in for the environment's id in the request. */
  readonly ticket: string;
  /** Whether `exec.sh` was told the command's own code, or whose failure its end was. */
  readonly end: "told" | Failure | undefined;
  stop(): void;
  forget(): void;
};

type Held = {
  id: string;
  words: readonly string[];
  values: Readonly<Record<string, string>>;
  stopped: boolean;
  end?: "told" | Failure;
  command?: Command;
};

const decoded = (line: string) => Buffer.from(line, "base64").toString();

/** What `exec.sh` writes: the id, the number of words, each word, then each variable's name and value. */
function requestIn(body: string): { id: string; words: string[]; values: Record<string, string> } {
  const [id = "", count = "0", ...rest] = body.split("\n");
  const words = rest.slice(0, Number(count)).map(decoded);
  const values: Record<string, string> = {};
  for (let at = Number(count); at + 1 < rest.length; at += 2) {
    values[rest[at] as string] = decoded(rest[at + 1] as string);
  }
  return { id: decoded(id), words, values };
}

/**
 * Where `exec.sh` meets the process that holds the provider's key: HTTP on a
 * socket, or on Windows, whose Node has none that curl reaches, on a port of
 * loopback. Either answers only who sends the gate's own key, which is in a
 * file only this user can open. That file is in no temporary folder: a Mac
 * clears `/tmp` of files a few days old, in use or not, and leaves only
 * sockets. Each command has a token, and its input, output, errors and end
 * are one request each.
 */
export class ExecGate {
  /** The file that tells `exec.sh`'s curl the way here and the key, there once the gate is open. */
  readonly path: string;
  readonly #folder: string;
  readonly #loopback: boolean;
  /** The socket's own folder, since the other's path can be too long for a socket's. */
  #sockets: string | undefined;
  readonly #driver: Pick<CloudDriver, "exec">;
  readonly #unfetchedMs: number;
  readonly #key = Buffer.from(`Bearer ${randomBytes(32).toString("hex")}`);
  readonly #commands = new Map<string, Command>();
  readonly #asked = new Map<string, Held>();
  #server: Server | undefined;

  constructor(
    driver: Pick<CloudDriver, "exec">,
    folder: string,
    unfetchedMs = UNFETCHED_MS,
    loopback = process.platform === "win32",
  ) {
    this.#driver = driver;
    this.#unfetchedMs = unfetchedMs;
    this.#loopback = loopback;
    this.#folder = folder;
    this.path = join(folder, `gate-${randomBytes(8).toString("hex")}`);
  }

  async open(): Promise<void> {
    // A command's input and output stay open for as long as it runs.
    const server = createServer({ requestTimeout: 0 }, (request, response) => {
      this.#answer(request, response).catch(() => response.destroy());
    });
    this.#server = server;
    if (!this.#loopback) this.#sockets = mkdtempSync(join(SOCKETS, "we-gate-"));
    const socket = this.#sockets && join(this.#sockets, "socket");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      if (socket) server.listen(socket, resolve);
      else server.listen(0, "127.0.0.1", resolve);
    });
    const way = socket
      ? `unix-socket = "${socket}"`
      : `connect-to = "gate:80:127.0.0.1:${(server.address() as AddressInfo).port}"`;
    const settings = [way, 'noproxy = "*"', `header = "Authorization: ${this.#key}"`, ""];
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    writeFileSync(this.path, settings.join("\n"), { mode: 0o600 });
  }

  /** Holds a command of this process's own for the `exec.sh` that will name its ticket. */
  ask(id: string, words: readonly string[], values: Readonly<Record<string, string>>): Asked {
    const ticket = `asked-${randomBytes(16).toString("hex")}`;
    const held: Held = { id, words, values, stopped: false };
    this.#asked.set(ticket, held);
    const forget = () => void this.#asked.delete(ticket);
    return {
      ticket,
      get end() {
        return held.end;
      },
      stop: () => {
        held.stopped = true;
        forget();
        void held.command?.stop();
      },
      forget,
    };
  }

  async close(): Promise<void> {
    // First, while the app that quits still runs: nothing after an await is sure to.
    rmSync(this.path, { force: true });
    if (this.#sockets) rmSync(this.#sockets, { recursive: true, force: true });
    await Promise.all([...this.#commands.values()].map((command) => command.stop()));
    this.#server?.closeAllConnections();
    this.#server?.close();
  }

  #knows({ headers }: IncomingMessage): boolean {
    const given = Buffer.from(headers.authorization ?? "");
    return given.length === this.#key.length && timingSafeEqual(given, this.#key);
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.#knows(request)) return void response.writeHead(401, { Connection: "close" }).end();
    const [, what = "", token = ""] = (request.url ?? "").split("/");
    if (what === "exec") return void response.end(await this.#start(await text(request)));
    const command = this.#commands.get(token);
    if (!command) return void response.writeHead(404).end();
    switch (what) {
      case "in":
        // A command that ended takes no more, which its end tells.
        await pipeline(request, command.stdin).catch(() => {});
        return void response.end();
      case "out":
        return this.#give(command, what, command.stdout, response);
      case "err":
        return this.#give(command, what, command.stderr, response);
      case "stop":
        await command.stop();
        return void response.end();
      case "end":
        response.end(await endOf(command));
        this.#forget(token);
        return;
      default:
        response.writeHead(404).end();
    }
  }

  async #start(body: string): Promise<string> {
    const sent = requestIn(body);
    const held = this.#asked.get(sent.id);
    const { id, words, values } = held ?? sent;
    let running: Running;
    try {
      running = await this.#driver.exec(id, words, values);
    } catch (error) {
      const failure = failureOf(error);
      if (held) held.end = failure;
      return JSON.stringify(failure);
    }
    const token = randomBytes(16).toString("hex");
    const command: Command = { ...running, fetched: new Set() };
    this.#commands.set(token, command);
    if (held) {
      held.command = command;
      command.held = held;
      if (held.stopped) void command.stop();
    }
    command.timer = setTimeout(() => {
      const { fetched, stdout, stderr } = command;
      if (fetched.size === 2) return;
      // An output that waits for a reader keeps its command from ending, whatever became of it at the provider.
      if (!fetched.has("out")) stdout.resume();
      if (!fetched.has("err")) stderr.resume();
      void command.stop();
    }, this.#unfetchedMs);
    command.timer.unref();
    const gone = () => setTimeout(() => this.#forget(token), UNASKED_MS).unref();
    command.ended.then(gone, gone);
    return token;
  }

  /** A caller that lets go of the output before its end has ended itself, so the command ends too. */
  async #give(command: Command, what: string, from: Readable, to: ServerResponse): Promise<void> {
    command.fetched.add(what);
    to.flushHeaders();
    await pipeline(from, to).catch(() => command.stop());
  }

  #forget(token: string): void {
    clearTimeout(this.#commands.get(token)?.timer);
    this.#commands.delete(token);
  }
}

async function endOf({ ended, held }: Command): Promise<string> {
  try {
    const code = await ended;
    if (held) held.end = "told";
    return String(code);
  } catch (error) {
    const failure = failureOf(error);
    if (held) held.end = failure;
    return JSON.stringify(failure);
  }
}
