import { type Dirent, lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import {
  RUNBOOK_RULES_FOLDER,
  type RunbookRule,
  readRunbookRules,
} from "../../shared/runbookRules";
import { crewSectionsOf, type RunbookManifest, runbookManifestSchema } from "../../shared/runbooks";
import { findUnknownAppToolPlaceholders } from "../axi/appToolWords";
import { readCardSections } from "./cardSections";
import { readReaderOffers } from "./readerOffers";

/** A declared path names a real child, never an absolute path or an escape. */
export function runbookPath(root: string, file: string): string {
  const path = resolve(root, file);
  const rel = relative(resolve(root), path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || resolve(file) === file)
    throw new Error("Runbook files must stay inside their folder.");
  return path;
}

export const GUIDANCE_FILES = new Set([
  ".md",
  ".txt",
  ".json",
  ".html",
  ".css",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
]);

/**
 * Why an added or project runbook that holds rules cannot be read
 * (docs/runbooks.md, "Rules a runbook brings"): a rule runs on the
 * person's own plan with their authority, so only a runbook that ships with
 * the app or one they keep themselves brings one.
 */
// i18n-exempt: an unreadable runbook's reason, as an added one's is shown (docs/runbooks.md)
export const RUNBOOK_RULES_REFUSAL = `Only a built-in runbook or one of your own brings automations; remove its ${RUNBOOK_RULES_FOLDER} folder to add it.`;

/**
 * The rules a runbook's `rules` folder brings, none when it has no such
 * folder; a fault throws with the reason the runbook cannot be read.
 */
export function runbookRulesOf(root: string, zone: string): RunbookRule[] {
  const folder = join(root, RUNBOOK_RULES_FOLDER);
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files = new Map<string, string>();
  for (const entry of entries) {
    // A Dirent reads the entry itself, as lstat does, so a symbolic link is not a file.
    if (!entry.isFile())
      // i18n-exempt: an unreadable runbook's reason, as an added one's is shown (docs/runbooks.md)
      throw new Error(`${RUNBOOK_RULES_FOLDER}/${entry.name} is not a rule's .json or .md file.`);
    files.set(entry.name, readText(join(folder, entry.name)));
  }
  const read = readRunbookRules(files, zone);
  if ("error" in read) throw new Error(read.error);
  return read.rules;
}

/** Every text a runbook's check reads, through one read. */
function readText(path: string): string {
  return readFileSync(path, "utf8");
}

/** Admission and every subsequent read share the guidance-only boundary. A panel folder holds
 * panel source, which the panel service checks and compiles as an added panel's while the runbook
 * is on (docs/runbooks.md, "Panels"). A project's runbook takes its author and version from its
 * repository and commit, `identity`, in place of what its manifest says. Only a personal runbook
 * may hold a `rules` folder: given `rulesZone`, the zone its rules' times read in, the folder is
 * read here and its rules returned, so one read serves both the check and the rules. */
export function checkRunbookFiles(
  root: string,
  identity?: { author: string; version: string },
  options: { rulesZone?: string } = {},
): RunbookManifest & { author: string; version: string; rules?: RunbookRule[] } {
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink())
    throw new Error("A runbook must be a plain folder.");
  if (
    !lstatSync(join(root, "runbook.json")).isFile() ||
    lstatSync(join(root, "runbook.json")).isSymbolicLink()
  )
    throw new Error("A runbook manifest must be a plain file.");
  const manifest = runbookManifestSchema.parse({
    ...JSON.parse(readText(join(root, "runbook.json"))),
    ...identity,
  });
  if (!manifest.author || !manifest.version)
    throw new Error("An added runbook must name its author and version.");
  const panels = (manifest.panels ?? []).map((file) => runbookPath(root, file));
  for (const panel of panels) {
    if (!lstatSync(panel).isDirectory()) throw new Error("A runbook's panel must be a folder.");
  }
  const inPanel = (path: string) =>
    panels.some((panel) => path === panel || path.startsWith(`${panel}${sep}`));
  let holdsRules = false;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error("A runbook cannot hold symbolic links.");
      if (dir === root && name === RUNBOOK_RULES_FOLDER) holdsRules = true;
      if (stat.isDirectory()) walk(path);
      else if (
        !stat.isFile() ||
        (!inPanel(path) && !GUIDANCE_FILES.has(extname(name).toLowerCase()))
      )
        throw new Error(
          `A runbook holds guidance, HTML parts and pictures only; ${relative(root, path)} is not one of those files.`,
        );
    }
  };
  walk(root);
  const reference = (file: string): string => {
    const path = runbookPath(root, file);
    if (inPanel(path) || panels.some((panel) => panel.startsWith(`${path}${sep}`)))
      throw new Error("Runbook guidance and skills cannot include a panel's source folder.");
    return path;
  };
  for (const file of [manifest.skills, manifest.parts]) {
    if (file && !lstatSync(reference(file)).isDirectory())
      throw new Error("Runbook skills and parts must be folders.");
  }
  const checkPlaceholders = (text: string, path: string) => {
    const unknown = findUnknownAppToolPlaceholders(text);
    if (unknown.length > 0)
      throw new Error(
        `Unknown tool placeholder {{tool:${unknown[0]}}} in ${relative(root, path)}.`,
      );
  };
  if (manifest.skills) {
    const walkSkills = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        const stat = lstatSync(path);
        if (stat.isDirectory()) walkSkills(path);
        else if (stat.isFile() && extname(name).toLowerCase() === ".md")
          checkPlaceholders(readText(path), path);
      }
    };
    walkSkills(reference(manifest.skills));
  }
  const crewFiles = new Set(crewSectionsOf(manifest).map((section) => section.file));
  for (const file of [
    manifest.firstmate,
    ...crewSectionsOf(manifest).map((section) => section.file),
  ]) {
    if (!file) continue;
    const path = reference(file);
    if (!lstatSync(path).isFile()) throw new Error("A runbook section must be a text file.");
    if (![".md", ".txt", ".json"].includes(extname(path)))
      throw new Error("A runbook section must be plain text.");
    const text = readText(path);
    const body = path.endsWith(".json") ? JSON.parse(text) : text;
    if (path.endsWith(".json") && typeof body !== "string")
      throw new Error("A runbook section must be text.");
    if (crewFiles.has(file) && typeof body === "string") checkPlaceholders(body, path);
  }
  readCardSections(root, manifest);
  readReaderOffers(root, manifest);
  if (options.rulesZone !== undefined)
    return {
      ...manifest,
      author: manifest.author,
      version: manifest.version,
      rules: runbookRulesOf(root, options.rulesZone),
    };
  if (holdsRules) throw new Error(RUNBOOK_RULES_REFUSAL);
  return { ...manifest, author: manifest.author, version: manifest.version };
}
