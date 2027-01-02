import { connect } from "node:net";
import { ToolGone, ToolRefused } from "./adapter";

/**
 * Cua Driver's own socket: one connection for each call, one line of JSON
 * each way. Its maker's MCP server is never started (docs/computer-use.md,
 * "Cua Driver").
 */
type Wire = Record<string, unknown>;

const ANSWER_MAX = 64 * 1024 * 1024;

/** One request and its one answer; `ToolGone` once it was sent and no whole answer came. */
export function askDaemon(socket: string, request: Wire, timeoutMs: number): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const line = connect(socket);
    const chunks: Buffer[] = [];
    let size = 0;
    const end = (error?: Error, answer?: Wire) => {
      clearTimeout(timer);
      line.destroy();
      if (answer) resolve(answer);
      // i18n-exempt: a reason the owner puts in its own words
      else reject(new ToolGone(error?.message ?? "the tool closed the connection"));
    };
    const timer = setTimeout(() => end(new Error("the tool did not answer in time")), timeoutMs);
    line.on("connect", () => line.write(`${JSON.stringify(request)}\n`));
    line.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > ANSWER_MAX) return end(new Error("the tool's answer was too long"));
      const at = chunk.indexOf(10);
      chunks.push(at < 0 ? chunk : chunk.subarray(0, at));
      if (at < 0) return;
      try {
        end(undefined, JSON.parse(Buffer.concat(chunks).toString("utf8")) as Wire);
      } catch {
        end(new Error("the tool's answer could not be read"));
      }
    });
    line.on("error", (error) => end(error));
    line.on("close", () => end());
  });
}

function record(value: unknown): Wire {
  return typeof value === "object" && value !== null ? (value as Wire) : {};
}

/**
 * A tool call's facts, from whichever of its two refusals the driver gave:
 * its own, before the tool ran, or the tool's. An error of a call that
 * `changes` something is a refusal only where the driver says that nothing
 * was done; any other is an unknown outcome.
 */
export function factsOf(answer: Wire, changes = false): Wire {
  const result = record(answer.result);
  const facts = record(result.structuredContent);
  const error = record(facts.error ?? facts.refusal);
  const code = String(error.code ?? facts.code ?? "");
  const words = String(
    answer.error ?? error.message ?? facts.message ?? facts.summary ?? textOf(result) ?? code,
  ).trim();
  if (answer.ok === true && result.isError !== true) {
    if (facts.effect === "refused" || facts.status === "refused")
      throw new ToolRefused(refusalWords(code, words), front(code, facts));
    return facts;
  }
  const nothingDone =
    facts.effect === "refused" ||
    facts.effect === "none" ||
    (facts.effect === undefined && facts.status === "refused") ||
    // The daemon's own codes for a request it could not read or a tool it does not have.
    (answer.ok !== true && (answer.exit_code === 64 || answer.exit_code === 65));
  if (changes && !nothingDone) throw new ToolGone(words || "the outcome is unknown");
  throw new ToolRefused(refusalWords(code, words), front(code, facts));
}

function textOf(result: Wire): string | undefined {
  const first = Array.isArray(result.content) ? record(result.content[0]) : {};
  return typeof first.text === "string" ? first.text : undefined;
}

function front(code: string, facts: Wire): boolean {
  return (
    ["background_unavailable", "target_occluded"].includes(code) ||
    record(facts.escalation).recommended === "foreground"
  );
}

// i18n-exempt: a refusal the crewmate's command reads, served to a model in English
function refusalWords(code: string, words: string): string {
  switch (code) {
    case "screen_locked":
      return "The screen is locked, so nothing was done.";
    case "security_prompt_protected":
      return "macOS is asking a permission or password question, which is the person's to answer.";
    case "stale_element_token":
      return "That part of the window changed since the outline. Take a snapshot again.";
    case "background_unavailable":
    case "target_occluded":
      return "The app takes this only with its window in front.";
    default:
      return `The tool refused: ${words.split("\n", 1)[0]?.slice(0, 300) || "it gave no reason"}`;
  }
}
