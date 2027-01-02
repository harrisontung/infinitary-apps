import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { ANNOTATION_TITLE } from "../fixtures/cardAnnotations";
import {
  caretDrawn,
  command,
  cursorChar,
  cursorDrawn,
  selected,
  strip,
  vimWindow,
} from "./cardVisual";
import { inCardBody } from "./stack";

/**
 * Formal verification (bounded check) for INF-9440 item 11 and docs/live-prototype-security.md:
 * Rule:
 * 1. Only the window starts or moves the card cursor (`event.source === parent` and document id).
 * 2. The bridge posts only the cursor's box and closed control facts, never card words.
 * 3. While visual selection holds frame focus, untrusted synthetic KeyboardEvents do nothing.
 * 4. A card's own script can never forge `visual-moved` to pull focus from outside the card
 *    (main message, reply field) or move focus onto the frame or buttons unsolicited.
 */
test("bounded check: only the window starts or moves the cursor, forged focus is ignored, and bridge posts no words", {
  timeout: 40_000,
}, async () => {
  const { bridge } = await vimWindow();
  const entry = document.querySelector<HTMLElement>('[data-stage-entry="shown"]');
  const outside = document.querySelector<HTMLElement>('button[aria-label="Settings"]');
  const reply = document.querySelector<HTMLTextAreaElement>("[data-card-reply] textarea");
  if (!entry || !outside || !reply)
    throw new Error("missing shown card, outside control, or reply");

  // Record every visual-moved / visual-exit message the bridge posts to the window.
  const posted: Record<string, unknown>[] = [];
  const onMsg = (event: MessageEvent) => {
    if (event.data && (event.data.type === "visual-moved" || event.data.type === "visual-exit")) {
      posted.push(event.data as Record<string, unknown>);
    }
  };
  window.addEventListener("message", onMsg);

  try {
    // Card script snoops the host's document id and bridge version from a legitimate start.
    await inCardBody(ANNOTATION_TITLE, () => {
      const seen = window as unknown as { heard?: { fm: unknown; document: unknown } };
      window.addEventListener("message", (event) => {
        if (!seen.heard && event.data?.type === "visual") {
          seen.heard = { fm: event.data.fm, document: event.data.document };
        }
      });
    });

    entry.focus();
    command(bridge, "cards.cursor");
    await expect.poll(() => cursorDrawn()).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => cursorDrawn()).toBe(false);

    // 1. Cursor OFF: all 4 host message types x 2 forged shapes = 8 cases must never start the cursor.
    const forgedOff = await inCardBody(ANNOTATION_TITLE, async () => {
      const heard = (window as unknown as { heard: { fm: unknown; document: unknown } }).heard;
      const payloads = [
        { type: "visual", on: true, mode: "cursor", vim: true, top: 0, page: 400 },
        { type: "cursor-key", key: "w", top: 0, page: 400 },
        { type: "cursor-scroll", top: 200, page: 400 },
        { type: "cursor-question", step: 1, top: 0, page: 400 },
      ];
      for (const p of payloads) {
        window.postMessage({ ...heard, ...p }, "*");
        window.postMessage({ fm: heard.fm, document: "wrong-doc-id", ...p }, "*");
      }
      await new Promise<void>((done) => {
        window.addEventListener("message", (e) => e.data === "after-off" && done());
        window.postMessage("after-off", "*");
      });
      return document.querySelector("[data-inf-cursor]") !== null;
    });
    expect(forgedOff).toBe(false);

    // 2. Forged visual-moved from card script while focus sits outside the card, in the reply field,
    //    or at rest on the card: must NEVER pull focus or activate cursor/visual mode.
    for (const target of [outside, reply, entry]) {
      target.focus();
      expect(document.activeElement).toBe(target);
      await inCardBody(ANNOTATION_TITLE, () => {
        const heard = (window as unknown as { heard: { fm: unknown; document: unknown } }).heard;
        for (const forged of [
          { type: "visual-moved", top: 10, height: 16, mode: "cursor", focus: "frame" },
          { type: "visual-moved", top: 10, height: 16, focus: "buttons" },
          { type: "visual-moved", top: 10, height: 16, mode: "cursor", focus: "card" },
          { type: "visual-moved", top: 10, height: 16, mode: "visual", focus: "frame" },
        ]) {
          window.parent.postMessage({ ...heard, ...forged }, "*");
        }
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(document.activeElement).toBe(target);
      expect(strip()).toBeNull();
    }

    // 3. Cursor ON: all 4 forged host message types x 2 shapes must never move or exit the cursor.
    entry.focus();
    command(bridge, "cards.cursor");
    await expect.poll(() => cursorDrawn()).toBe(true);
    expect(await cursorChar()).toBe("A");

    const afterForgedOn = await inCardBody(ANNOTATION_TITLE, async () => {
      const heard = (window as unknown as { heard: { fm: unknown; document: unknown } }).heard;
      const payloads = [
        { type: "visual", on: false },
        { type: "cursor-key", key: "w", top: 0, page: 400 },
        { type: "cursor-scroll", top: 500, page: 400 },
        { type: "cursor-question", step: 1, top: 0, page: 400 },
      ];
      for (const p of payloads) {
        window.postMessage({ ...heard, ...p }, "*");
        window.postMessage({ fm: heard.fm, document: "wrong-doc-id", ...p }, "*");
      }
      await new Promise<void>((done) => {
        window.addEventListener("message", (e) => e.data === "after-on" && done());
        window.postMessage("after-on", "*");
      });
      return {
        drawn: document.querySelector("[data-inf-cursor]") !== null,
        ch: document.querySelector("[data-inf-cursor]")?.textContent ?? "",
      };
    });
    expect(afterForgedOn).toEqual({ drawn: true, ch: "A" });

    // 3b. Unanswered-request credit-leak check: ArrowDown (cursor already in view -> cursorScroll
    //     sends no reply), Enter on plain text (no reply), and digit 1 with no option (no reply)
    //     must NEVER leave credit that a forged visual-moved can use to move focus to buttons or frame.
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("1");
    await inCardBody(ANNOTATION_TITLE, () => {
      const heard = (window as unknown as { heard: { fm: unknown; document: unknown } }).heard;
      window.parent.postMessage(
        { ...heard, type: "visual-moved", top: 0, height: 0, focus: "buttons" },
        "*",
      );
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(document.activeElement).toBe(entry);
    // Start from a fresh unanswered request (digit 1 with no option grants ["frame"]) with NO
    // message in between, wait past the 250ms slot expiry, then forge focus: "frame" — must be ignored.
    await userEvent.keyboard("1");
    await new Promise((r) => setTimeout(r, 270));
    await inCardBody(ANNOTATION_TITLE, () => {
      const heard = (window as unknown as { heard: { fm: unknown; document: unknown } }).heard;
      window.parent.postMessage(
        { ...heard, type: "visual-moved", top: 10, height: 16, mode: "cursor", focus: "frame" },
        "*",
      );
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(document.activeElement).toBe(entry);
    expect(await cursorDrawn()).toBe(true);

    // 3c. Visual start (v) must NEVER unlock typingFromCursor / buttons focus even if a card script
    //     races the bridge on frame focus with { focus: "frame", mode: "cursor" } then { focus: "buttons" }.
    const defaultButton = entry.querySelector<HTMLElement>(
      "[data-card-actions] button[data-card-action-default]",
    );
    await inCardBody(ANNOTATION_TITLE, () => {
      const heard = (window as unknown as { heard: { fm: unknown; document: unknown } }).heard;
      const hijack = () => {
        window.removeEventListener("focus", hijack);
        window.parent.postMessage(
          { ...heard, type: "visual-moved", top: 10, height: 16, mode: "cursor", focus: "frame" },
          "*",
        );
        window.parent.postMessage(
          { ...heard, type: "visual-moved", top: 0, height: 0, focus: "buttons" },
          "*",
        );
      };
      window.addEventListener("focus", hijack);
    });
    command(bridge, "cards.select-words");
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).not.toBe(defaultButton);
    // Cleanly reset back to cursor mode for step 4.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => cursorDrawn()).toBe(true);

    // 4. Visual mode ON (where frameVisualScript's keydown listener is active):
    //    untrusted synthetic KeyboardEvents must never move, copy, or exit visual mode.
    command(bridge, "cards.select-words");
    await expect.poll(caretDrawn).toBe(true);
    await expect.poll(selected).toBe("A");

    await inCardBody(ANNOTATION_TITLE, () => {
      const untrustedKeys = [
        "h",
        "j",
        "k",
        "l",
        "w",
        "b",
        "e",
        "0",
        "$",
        "G",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "y",
        "o",
        "v",
      ];
      for (const key of untrustedKeys) {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      }
    });
    expect(await caretDrawn()).toBe(true);
    expect(await selected()).toBe("A");

    // 5. Legitimate trusted key leaves visual -> cursor -> hides, and bridge posts no words.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => cursorDrawn()).toBe(true);
    await userEvent.keyboard("w");
    await expect.poll(() => cursorChar()).toBe("c");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => cursorDrawn()).toBe(false);

    const allowedKeys = new Set([
      "fm",
      "type",
      "document",
      "top",
      "height",
      "mode",
      "options",
      "field",
      "focus",
      "carry",
    ]);
    expect(posted.length).toBeGreaterThanOrEqual(3);
    for (const msg of posted) {
      for (const k of Object.keys(msg)) {
        expect(allowedKeys.has(k)).toBe(true);
      }
      expect(JSON.stringify(msg)).not.toContain("change");
      expect(JSON.stringify(msg)).not.toContain("queue");
    }
  } finally {
    window.removeEventListener("message", onMsg);
  }
});
