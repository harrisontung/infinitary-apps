import { utimesSync } from "node:fs";
import { PLACED_COPY_CHUNK_BYTES } from "@shared/work";
import { describe, expect, it, vi } from "vitest";
import { copyOn, home, until } from "../../../tests/helpers/unreadHome";

// It waits on a real watch and a full copy: about 2 s on a quiet Mac.
vi.setConfig({ testTimeout: 30_000 });

describe.runIf(process.platform === "darwin")("a copy's own clones on a Mac", () => {
  // macOS tells a file's watch of each clone of it, and a long file was cloned at each change it told of.
  it("a long file touched with its bytes the same is compared once, and its copy is in sync again", async () => {
    const at = home();
    const copy = copyOn("one");
    at.put("crewmates/t1/large.bin", "x".repeat(PLACED_COPY_CHUNK_BYTES + 1));
    const stream = at.start([copy]);
    await at.carried(stream, [copy]);
    let orders = 0;
    copy.heard = () => void orders++;
    const now = new Date();
    utimesSync(at.abs("crewmates/t1/large.bin"), now, now);
    await until(() => orders > 0, "the touch to cross");
    await new Promise((done) => setTimeout(done, 1_500));
    expect(at.views.get("one")?.state).toBe("in-sync");
    // The touch, and what the one clone it takes is heard as.
    expect(orders).toBeLessThanOrEqual(4);
  });
});
