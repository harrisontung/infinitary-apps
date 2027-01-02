import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type CopyPrograms, ToolCopy, type ToolRelease } from "./toolCopy";

const BYTES = Buffer.from("the maker's archive");
const release: ToolRelease = {
  version: "1.2.3",
  url: "https://example.com/tool.tar.gz",
  bytes: BYTES.length,
  sha256: createHash("sha256").update(BYTES).digest("hex"),
  app: "Tool.app",
  signer: "the maker",
};

function copyWith(more: Partial<CopyPrograms> = {}, changed: Partial<ToolRelease> = {}) {
  const dir = join(scratchDir("inf-tool-copy-"), "copy");
  let downloads = 0;
  const copy = new ToolCopy(
    dir,
    { ...release, ...changed },
    {
      fetch: async () => {
        downloads += 1;
        return new Response(BYTES);
      },
      unpack: async (_archive, into) => {
        mkdirSync(join(into, "tool-1.2.3", "Tool.app", "Contents"), { recursive: true });
      },
      verify: async () => undefined,
      ...more,
    },
  );
  return { dir, copy, downloads: () => downloads };
}

it("places the pinned release once, and deletes all of it", async () => {
  const { dir, copy, downloads } = copyWith();
  const [app] = await Promise.all([copy.install(), copy.install()]);
  expect(app).toBe(join(dir, "1.2.3", "Tool.app"));
  await copy.install();
  expect(downloads()).toBe(1);
  expect(existsSync(join(dir, "download.tar.gz"))).toBe(false);
  await copy.remove();
  expect(existsSync(dir)).toBe(false);
  expect(await copy.present()).toBe(false);
});

it.each([
  ["another file's bytes", {}, { sha256: "0".repeat(64) }, /not the file/],
  ["more bytes than the release has", {}, { bytes: 3 }, /did not arrive/],
  [
    "another maker's signature",
    {
      verify: async () => {
        throw new Error("not signed by its maker");
      },
    },
    {},
    /not signed by its maker/,
  ],
])("keeps nothing of a download with %s", async (_what, programs, changed, says) => {
  const { dir, copy } = copyWith(programs, changed);
  await expect(copy.install()).rejects.toThrow(says);
  expect(existsSync(dir)).toBe(false);
});

it("replaces a copy someone changed since it was placed", async () => {
  let whole = true;
  const { copy, downloads } = copyWith({
    verify: async (app) => {
      if (!whole && existsSync(join(app, "changed"))) throw new Error("changed");
    },
  });
  const app = await copy.install();
  writeFileSync(join(app, "changed"), "");
  whole = false;
  await copy.install();
  expect(downloads()).toBe(2);
  expect(existsSync(join(app, "changed"))).toBe(false);
});

it("ends a download under way when it is removed", async () => {
  const { dir, copy } = copyWith({
    fetch: (_url, init) =>
      new Promise((_done, fail) => {
        // As a real fetch does when it is asked after the abort.
        if (init?.signal?.aborted) return fail(new Error("aborted"));
        init?.signal?.addEventListener("abort", () => fail(new Error("aborted")));
      }),
  });
  const placing = copy.install();
  const ended = expect(placing).rejects.toThrow();
  expect(await copy.present()).toBe(true);
  await copy.remove();
  await ended;
  expect(existsSync(dir)).toBe(false);
});
