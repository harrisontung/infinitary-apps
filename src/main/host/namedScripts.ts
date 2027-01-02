import { CHOOSE_OPTION } from "./pageChoose";
import { pickerGuard } from "./pageGuard";
import {
  ACTIVE_ELEMENT,
  answerScript,
  canStillScrollExpression,
  END_TYPING,
  FIELD_DRAWN,
  FIELD_FACTS,
  FOCUS_IN_EDITOR,
  GIVE_FILES,
  GUARD_TYPING,
  heardAt,
  holdScript,
  IN_PAGE_LISTS,
  IS_PASSWORD,
  LAY_OUT,
  POINTER_IS_OVER,
  ROUND_TRIP,
  SELECT_ALL,
  scrollToScript,
  socketGuard,
  THE_DOCUMENT,
  THE_TITLE,
  TWO_FRAMES,
  TYPING_STANDS,
} from "./pageScripts";

/**
 * Every script a task page's commands run, by name (docs/task-browser.md,
 * "The person's own Chrome"). A page of the app's own browsers gets the
 * script's text. The person's Chrome is sent only the name and what it takes,
 * and the extension there writes the text from its own copy of this table, so
 * an app and an extension of different ages work together while
 * `WIRE_VERSION` (`src/shared/ownChrome/wire.ts`) says the same of both.
 */

/** Where a command carries a script: run before a document's own, read once, or called on an element. */
export const SCRIPT_FIELDS = ["source", "expression", "functionDeclaration"] as const;
export type ScriptField = (typeof SCRIPT_FIELDS)[number];

/** What a script takes: nothing that could carry code of its own. */
type Taken = {
  /** A random name of the guard's. */
  name: string;
  /** The key only the host passes the guard. */
  key: string;
  number: number;
  flag: boolean;
  /** Site names. */
  names: readonly string[];
  direction: "up" | "down";
};
type Kind = keyof Taken;
type Given<K extends readonly Kind[]> = { -readonly [I in keyof K]: Taken[K[I]] };

const matches =
  (pattern: RegExp) =>
  (value: unknown): boolean =>
    typeof value === "string" && pattern.test(value);
const isSiteName = matches(/^[a-z0-9_.-]*$/);

const IS: Readonly<Record<Kind, (value: unknown) => boolean>> = {
  name: matches(/^[ab][0-9a-f]{32}$/),
  key: matches(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
  number: (value) => Number.isFinite(value),
  flag: (value) => typeof value === "boolean",
  names: (value) => Array.isArray(value) && value.every(isSiteName),
  direction: (value) => value === "up" || value === "down",
};

const script = <const K extends readonly Kind[]>(
  fields: readonly ScriptField[],
  takes: K,
  text: (...given: Given<K>) => string,
) => ({ fields, takes, text });

const SCRIPTS = {
  lists: script(["source"], [], () => IN_PAGE_LISTS),
  /** The guard as the person's Chrome has it; the app's own browsers each need another. */
  sealedGuard: script(["source"], ["name", "name", "key"], (binding, answer, key) =>
    pickerGuard(binding, answer, key, false, true),
  ),
  sockets: script(["source", "expression"], ["names"], socketGuard),
  hold: script(["source"], ["name", "key", "flag"], holdScript),
  answer: script(["expression"], ["name", "key", "number", "flag"], answerScript),
  document: script(["expression"], [], () => THE_DOCUMENT),
  title: script(["expression"], [], () => THE_TITLE),
  roundTrip: script(["expression"], [], () => ROUND_TRIP),
  twoFrames: script(["expression"], [], () => TWO_FRAMES),
  pointerIsOver: script(["expression"], [], () => POINTER_IS_OVER),
  scrollTo: script(["expression"], ["number", "number"], scrollToScript),
  heardAt: script(["expression"], ["number", "number"], (x, y) => heardAt({ x, y })),
  canStillScroll: script(
    ["expression"],
    ["direction", "number", "number", "number"],
    canStillScrollExpression,
  ),
  selectAll: script(["functionDeclaration"], [], () => SELECT_ALL),
  focusInEditor: script(["functionDeclaration"], [], () => FOCUS_IN_EDITOR),
  chooseOption: script(["functionDeclaration"], [], () => CHOOSE_OPTION),
  giveFiles: script(["functionDeclaration"], [], () => GIVE_FILES),
  fieldFacts: script(["functionDeclaration"], [], () => FIELD_FACTS),
  activeElement: script(["functionDeclaration"], [], () => ACTIVE_ELEMENT),
  isPassword: script(["functionDeclaration"], [], () => IS_PASSWORD),
  fieldDrawn: script(["functionDeclaration"], [], () => FIELD_DRAWN),
  guardTyping: script(["functionDeclaration"], [], () => GUARD_TYPING),
  typingStands: script(["functionDeclaration"], [], () => TYPING_STANDS),
  endTyping: script(["functionDeclaration"], [], () => END_TYPING),
  layOut: script(["functionDeclaration"], [], () => LAY_OUT),
};
type Scripts = typeof SCRIPTS;
export type ScriptName = keyof Scripts;

/** A script by its name: read as text it is the script itself, and sent as data it is the name and what it takes. */
export class NamedScript {
  constructor(
    readonly script: ScriptName,
    readonly given: readonly unknown[],
  ) {}
  toString(): string {
    return (SCRIPTS[this.script].text as (...given: readonly unknown[]) => string)(...this.given);
  }
}

export function namedScript<N extends ScriptName>(
  name: N,
  ...given: Parameters<Scripts[N]["text"]>
): NamedScript {
  return new NamedScript(name, given);
}

/** The script data names, when this copy has it, it may stand in that field, and it is given what it takes and no more. */
export function readNamedScript(field: ScriptField, value: unknown): NamedScript | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { script: name, given, ...more } = value as Partial<Record<string, unknown>>;
  if (typeof name !== "string" || !Object.hasOwn(SCRIPTS, name)) return undefined;
  if (!Array.isArray(given) || Object.keys(more).length > 0) return undefined;
  const { fields, takes } = SCRIPTS[name as ScriptName] as {
    fields: readonly ScriptField[];
    takes: readonly Kind[];
  };
  if (!fields.includes(field) || given.length !== takes.length) return undefined;
  if (!takes.every((kind, at) => IS[kind](given[at]))) return undefined;
  return new NamedScript(name as ScriptName, given);
}

/** A command's fields with a named script written out, for a browser that runs text. */
export function withScriptText(params: Record<string, unknown>): Record<string, unknown> {
  const field = SCRIPT_FIELDS.find((each) => params[each] instanceof NamedScript);
  return field ? { ...params, [field]: String(params[field]) } : params;
}

/** Each script's name, where it may stand and what it takes: the part the two ends must agree on. */
export const SCRIPTS_SPOKEN = Object.entries(SCRIPTS).map(([name, { fields, takes }]) => [
  name,
  fields,
  takes,
]);
