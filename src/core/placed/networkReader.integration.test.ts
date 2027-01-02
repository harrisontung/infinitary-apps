import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { buildNetworkUseHelper } from "../../../scripts/build-load-supervisor";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import type { NetworkPass } from "./networkPass";
import { networkReader } from "./networkReader";

const exec = promisify(execFile);

/** What every port sent since the computer started, by the system's own printer of it. */
async function printed(): Promise<number> {
  const env = hostEnv();
  const platform = hostPlatform();
  if (platform === "darwin") {
    const { stdout } = await exec("/usr/sbin/netstat", ["-ibn"], { env });
    return stdout
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter(([name, , network]) => /^en\d+\*?$/.test(name ?? "") && /^<Link/.test(network ?? ""))
      .reduce((sum, fields) => sum + Number(fields.at(-2)), 0);
  }
  if (platform === "win32") {
    const { stdout } = await exec(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "(Get-NetAdapterStatistics | Measure-Object -Property SentBytes -Maximum).Maximum",
      ],
      { env },
    );
    return Number(stdout);
  }
  const route = readFileSync("/proc/net/route", "utf8");
  const leaving = /^(\S+)\t00000000\t/m.exec(route)?.[1];
  const line = readFileSync("/proc/net/dev", "utf8")
    .split("\n")
    .find((one) => one.trim().startsWith(`${leaving}:`));
  return Number(line?.split(":")[1]?.trim().split(/\s+/)[8]);
}

const sent = (pass: NetworkPass | undefined) =>
  [...(pass?.ports?.values() ?? [])].reduce((sum, port) => sum + port.sent, 0);

/** Two megabytes to an address set aside for documentation, which no computer has: they leave by the port and go nowhere. */
async function send(): Promise<void> {
  const socket = createSocket("udp4");
  const packet = Buffer.alloc(1_000);
  for (let count = 0; count < 2_000; count++) {
    await new Promise<void>((done) => socket.send(packet, 9, "192.0.2.1", () => done()));
    if (count % 100 === 0) await new Promise((done) => setTimeout(done, 5));
  }
  socket.close();
}

describe("the system's own network counts", () => {
  it("grow by what a program sends, as the system prints them, with no administrator", async () => {
    buildNetworkUseHelper();
    const reader = networkReader({
      packaged: false,
      resourcesDir: "",
      appDir: resolve(import.meta.dirname, "../../.."),
    });
    try {
      let first: NetworkPass | undefined;
      const outer = await printed();
      // The first questions may pass while a Mac's program starts.
      await vi.waitFor(
        async () => {
          first = await reader.read();
          expect(first?.ports).toBeDefined();
        },
        { timeout: 20_000 },
      );
      const inner = await printed();
      await send();
      // A Windows adapter tells its counts up to a second late.
      await new Promise((done) => setTimeout(done, 1_500));
      const innerEnd = await printed();
      const last = await reader.read();
      const outerEnd = await printed();
      const grew = sent(last) - sent(first);
      // macOS gives an ordinary account each count rounded to 1 KB.
      expect(grew).toBeGreaterThanOrEqual(innerEnd - inner - 64 * 1024);
      expect(grew).toBeLessThanOrEqual(outerEnd - outer + 64 * 1024);
      expect(grew).toBeGreaterThan(2_000_000);
      expect(last?.counter).toBe(first?.counter);
      if (hostPlatform() === "darwin") {
        const own = (pass: NetworkPass | undefined) => pass?.programs?.get(process.pid)?.sent ?? 0;
        expect(own(last) - own(first)).toBeGreaterThanOrEqual(2_000_000);
      }
      // Windows tells no program's traffic, and says so by leaving it out.
      if (hostPlatform() === "win32") expect(last?.programs).toBeUndefined();
    } finally {
      reader.dispose();
    }
  }, 60_000);
});
