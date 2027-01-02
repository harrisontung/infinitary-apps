import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CodexStandIn,
  codexStandInRuntime,
  startCodexStandIn,
} from "../../../tests/helpers/codexDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { smallDisk } from "../../../tests/helpers/smallDisk";
import type { ModelSession, SessionEvent } from "../session/session";
import { catalogRefreshesSettled } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

// Outside issue #2718: a full disk can take part of a conversation's line before it refuses it.
// The rule: a refused write leaves the conversation's file as it was, so once there is room the
// conversation goes on in it and opens again with everything said. On real files.

const USAGE = {
  input: 30,
  output: 8,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 38,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
/** Large enough that the app leaves it in the conversation's file (`savedPictures.ts`). */
const picture = (letter: string) => ({
  type: "image" as const,
  data: letter.repeat(20_000),
  mimeType: "image/png",
});
const assistant = (content: object[], stopReason: string) => ({
  role: "assistant",
  content,
  api: "openai-responses",
  provider: "openai-codex",
  model: "gpt-6.1-sol",
  usage: USAGE,
  stopReason,
  timestamp: 2,
});

// Made anew each time: a picture is left in the first file that holds it.
/** What the conversation says before its file exists, then each line that writes to the file. */
const setup = () => [{ type: "text" as const, text: "The drawing to follow." }, picture("A")];
const lines = () =>
  [
    { role: "user", content: [{ type: "text", text: "Fix the “hinge” 🦊." }], timestamp: 1 },
    assistant(
      [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.png" } }],
      "toolUse",
    ),
    {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "read",
      content: [picture("B")],
      isError: false,
      timestamp: 3,
    },
    assistant([{ type: "text", text: "The hinge is fixed." }], "stop"),
  ] as Parameters<SessionManager["appendMessage"]>[0][];

const read = (session: SessionManager) =>
  JSON.parse(JSON.stringify(session.buildSessionContext().messages)) as { timestamp: unknown }[];

let disk: ReturnType<typeof smallDisk> | undefined;
let service: CodexStandIn | undefined;
let opened: ModelSession | undefined;
afterEach(async () => {
  disk?.restore();
  opened?.dispose();
  await opened?.closed();
  await catalogRefreshesSettled();
  await service?.close();
  disk = undefined;
  opened = undefined;
  service = undefined;
});

describe("a conversation's line the disk refuses partway", () => {
  /** A conversation whose first `count` lines are written, and its file. */
  function conversation(folder: string, count: number) {
    const session = SessionManager.create(folder, folder);
    session.appendCustomMessageEntry("drawing", setup(), true);
    for (const line of lines().slice(0, count)) session.appendMessage(line);
    return { session, file: session.getSessionFile() as string };
  }

  it.each([0, 1, 2, 3])("keeps the file as it was and goes on, at line %i", (at) => {
    const folder = scratchDir("infinitary-full-transcript-");
    disk = smallDisk(folder);
    const held = (file: string) => (existsSync(file) ? readFileSync(file) : undefined);
    const size = (count: number) => held(conversation(folder, count).file)?.length ?? 0;
    const length = size(at + 1) - size(at);
    // Nothing of it, its first byte, each quarter, all but its end, and all but its line break.
    const cuts = [0, 1, length >> 2, length >> 1, length - (length >> 2), length - 40, length - 1];
    const wrong: string[] = [];
    for (const keepsHalf of [false, true])
      for (const cut of cuts) {
        const { session, file } = conversation(folder, at);
        const before = held(file);
        const say = lines()[at] as Parameters<SessionManager["appendMessage"]>[0];
        const refusal = () => {
          disk?.fill(cut, { keepsHalf });
          try {
            session.appendMessage(say);
            return "taken";
          } catch (caught) {
            return (caught as NodeJS.ErrnoException).code;
          }
        };
        try {
          // Twice, as Pi writes its own note of the failure after the line that failed.
          expect([refusal(), refusal()]).toEqual(["ENOSPC", "ENOSPC"]);
          if (!keepsHalf) expect(held(file)?.equals(before as Buffer)).toBe(before && true);
          disk.free();
          for (const line of lines().slice(at)) session.appendMessage(line);
          const said = read(SessionManager.open(file, folder, folder));
          expect(said.slice(1)).toEqual(JSON.parse(JSON.stringify(lines())));
          expect(said[0]).toMatchObject({ content: setup() });
          expect(read(session)).toEqual(said);
        } catch (caught) {
          wrong.push(
            `${cut} of ${length} bytes, keepsHalf ${keepsHalf}: ${String(caught).slice(0, 300)}`,
          );
        }
        disk.free();
      }
    expect(wrong).toEqual([]);
  });
});

// Pi notes a refused line as the turn's failed reply. That short note can fit where the line did
// not, and the words it belongs to are then in no file: the turn must say the disk refused it.
it.each(["first", "later"])(
  "ends a %s turn as refused when only Pi's own note fits",
  async (which) => {
    service = await startCodexStandIn(() => ({ text: "Aye.", stop: "complete" }));
    const root = scratchDir("infinitary-full-turn-");
    const records = join(root, "sessions");
    const provider = "fm-codex-standin";
    const id = "gpt-6.1-sol";
    const runtime = await codexStandInRuntime(service.url, join(root, "store"), provider, id);
    opened = await createPiSessionFactory({ agentDir: join(root, "pi") }).open(
      codingSpec({
        binding: { backend: "pi", runtime },
        cwd: root,
        model: { provider, id },
        recordDir: records,
      }),
    );
    const events: SessionEvent[] = [];
    opened.subscribe((event) => events.push(event));
    disk = smallDisk(records);
    if (which === "later") await opened.prompt("Say aye.");

    disk.fill(20_000);
    const words = "Check every hinge. ".repeat(2_000);
    await expect(opened.prompt(words)).rejects.toMatchObject({ code: "ENOSPC" });
    disk.free();

    const file = readdirSync(records).find((name) => name.endsWith(".jsonl")) as string;
    const text = readFileSync(join(records, file), "utf8");
    expect(text).toContain("ENOSPC");
    expect(text).not.toContain("Check every hinge.");
    expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
  },
);
