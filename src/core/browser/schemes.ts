/**
 * The schemes a browser loads, or refuses, itself (docs/task-browser.md,
 * "Where a page may go"). A move to an address of any other scheme is one
 * the browser would hand to another app on its computer, which a task
 * browser never does; in Chrome its question about that app stops the page
 * taking input until someone answers it in Chrome's own window.
 */
export const BROWSER_SCHEMES: readonly string[] = [
  "http",
  "https",
  "ws",
  "wss",
  "data",
  "blob",
  "about",
  "javascript",
  "filesystem",
  "file",
  "chrome",
  "chrome-error",
  "chrome-untrusted",
  "devtools",
  "view-source",
];
