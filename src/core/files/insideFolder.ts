import path, { type PlatformPath } from "node:path";

/**
 * Whether `file` is beneath `folder`, and not the folder itself. Both are full
 * paths with their links resolved; `rules` are the computer's own path rules.
 */
export function isInsideFolder(
  folder: string,
  file: string,
  rules: Pick<PlatformPath, "relative" | "isAbsolute" | "sep"> = path,
): boolean {
  const rel = rules.relative(folder, file);
  // A name such as `..notes.html` is inside; on Windows another drive's path stays absolute.
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${rules.sep}`) && !rules.isAbsolute(rel);
}
