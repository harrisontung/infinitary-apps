/** The system's answers to a plain file, such as a conversation's transcript, on a full disk or past a quota. */
const NO_SPACE = ["ENOSPC", "EDQUOT"];

export function isNoSpace(code: string): boolean {
  return NO_SPACE.includes(code);
}

/**
 * The full disk's refusal behind an error of which only the words are left, with its code again:
 * Pi's own note of a failed turn and another computer's end of one, of any version, carry no more.
 * The system puts the code first.
 */
export function noSpaceError(words: string | undefined): NodeJS.ErrnoException | undefined {
  const code = words?.split(": ", 1)[0] ?? "";
  return isNoSpace(code) ? Object.assign(new Error(words), { code }) : undefined;
}
