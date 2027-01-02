import { existsSync, readFileSync } from "node:fs";
import { type RequestOptions, request } from "node:http";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, expect, it } from "vitest";
import type { Running } from "../../worker-environments/drivers/cloud/driver.ts";
import { ExecGate } from "../../worker-environments/drivers/cloud/gate.ts";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * INF-25100's goal: "Rewrite that connection for Windows", where any program
 * of the computer reaches a port of loopback.
 *
 * Formal verification (bounded check): only who holds the gate's own key
 * starts a command in a sandbox, or reads, feeds, stops or learns the end of
 * one that runs. Every request the gate knows, and one it does not, each with
 * every wrong key below, over both ways in; the token of a command that runs
 * is given, so that the key alone stands between.
 */

const gates: ExecGate[] = [];
afterEach(() => Promise.all(gates.splice(0).map((gate) => gate.close())));

async function opened(loopback: boolean) {
  const started: string[] = [];
  const fed: Buffer[] = [];
  let stops = 0;
  let end = (_code: number) => {};
  const exec = async (id: string): Promise<Running> => {
    started.push(id);
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    stdin.on("data", (data: Buffer) => fed.push(data));
    stdout.write("a secret");
    const ended = new Promise<number>((resolve) => {
      end = (code) => {
        stdout.end();
        stderr.end();
        resolve(code);
      };
    });
    const stop = async () => {
      stops++;
      end(143);
    };
    return { stdin, stdout, stderr, ended, drop: () => {}, stop };
  };
  const gate = new ExecGate({ exec }, scratchDir("gate-"), undefined, loopback);
  gates.push(gate);
  await gate.open();
  const file = readFileSync(gate.path, "utf8");
  const key = /Authorization: ([^"]+)/.exec(file)?.[1] as string;
  const at: RequestOptions = loopback
    ? { host: "127.0.0.1", port: Number(/:(\d+)"/.exec(file)?.[1]) }
    : { socketPath: /unix-socket = "([^"]+)/.exec(file)?.[1] };
  const ask = (path: string, authorization?: string, body = "") =>
    new Promise<{ status?: number; said: string }>((resolve, reject) => {
      const headers = authorization === undefined ? {} : { authorization };
      const sent = request({ ...at, path, method: "POST", headers }, async (answer) => {
        resolve({ status: answer.statusCode, said: await text(answer) });
      });
      sent.once("error", reject);
      sent.end(body);
    });
  return { gate, key, ask, started, fed, stops: () => stops, end: (code: number) => end(code) };
}

const START = `${btoa("an-environment")}\n1\n${btoa("true")}\n`;

it.skipIf(process.platform === "win32").each([false, true])(
  "lets only who holds the key start or reach a command (loopback: %s)",
  async (loopback) => {
    const one = await opened(loopback);
    const other = await opened(loopback);
    const { key } = one;
    const token = (await one.ask("/exec", key, START)).said;
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    const wrong = [
      undefined,
      "",
      "Bearer ",
      "Bearer undefined",
      key.slice(0, -1),
      `${key}0`,
      key.replace("Bearer", "Basic"),
      key.slice("Bearer ".length),
      key.toUpperCase(),
      `Bearer ${token}`,
      other.key,
    ];
    const paths = ["exec", "in", "out", "err", "stop", "end", "other"].map((what) =>
      what === "exec" ? "/exec" : `/${what}/${token}`,
    );
    for (const path of paths) {
      for (const given of wrong) {
        expect(await one.ask(path, given, START), `${path} ${given}`).toEqual({
          status: 401,
          said: "",
        });
      }
    }
    expect([one.started, one.fed, one.stops()]).toEqual([["an-environment"], [], 0]);
    const out = one.ask(`/out/${token}`, key);
    one.end(7);
    expect((await out).said).toBe("a secret");
    expect((await one.ask(`/end/${token}`, key)).said).toBe("7");
    await one.gate.close();
    expect(existsSync(one.gate.path)).toBe(false);
  },
);
