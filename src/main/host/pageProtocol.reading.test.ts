import { RefBook, unreadTypedOn } from "@core/browser/outline";
import { describe, expect, it } from "vitest";
import { typedNamesNodes } from "../../../tests/helpers/typedNamesPage";

// Intent: half of a split key must not read as a whole one. The key reader
// tells whether two texts run together from where the document lays them out,
// which it needs even when nothing can be placed on the window.
describe("a page read without its window's layout", () => {
  it("keeps where its text is, places nothing on the window and says its typed text is unknown", async () => {
    const nodes = await typedNamesNodes({ metrics: false });
    const text = (name: string) => nodes.find((node) => node.name === name)?.layout;
    // The recording's boxes: the second text starts where the first ends.
    expect(text("Kept as ")).toEqual({ x: 8, y: 165, width: 83, height: 28 });
    expect(text("Ada's spare key")).toEqual({ x: 91, y: 165, width: 162, height: 28 });
    expect(nodes.filter((node) => node.onScreen !== undefined || node.box)).toEqual([]);
    expect(unreadTypedOn(nodes, new RefBook(() => 1))).toBe("unknown");
  });
});
