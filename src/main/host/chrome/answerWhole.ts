import { BROWSER_SCHEMES } from "@core/browser/schemes";

/**
 * A page's answer given to Chrome whole, with a policy of ours added
 * (docs/task-browser.md, "Installed browser engines"). Chrome keeps the
 * policies it read from an answer as it came when only its headers change
 * (`Fetch.continueResponse`), so the answer is given again
 * (`Fetch.fulfillRequest`), which Chrome reads afresh. Nothing else is
 * imported: the extension in the person's own Chrome holds the same file.
 */

export type Header = { name: string; value: string };

/**
 * The policy a page's documents load under from its return from the blank
 * page until new input reaches it: their frames load only what a browser
 * loads itself, so a frame written in them never asks for another app.
 * Chrome 158 refused such an ask by itself until new input reached the page;
 * Chrome 159 lets it ask and shows a new question.
 */
export const RETURN_POLICY = `frame-src ${BROWSER_SCHEMES.map((scheme) => `${scheme}:`).join(" ")}`;

/**
 * Headers a page answered whole drops: Chrome hands over its body already
 * decoded, so its encoding and length no longer hold, and the network
 * stack stored its cookies as the answer arrived, so answering it whole
 * would set them twice.
 */
const RESTATED = new Set(["content-encoding", "content-length", "transfer-encoding", "set-cookie"]);

export function headerOf(headers: readonly Header[], name: string): string | undefined {
  return headers.find((header) => header.name.toLowerCase() === name)?.value;
}

/** An answer's content type with no parameters, in lower case; empty when it names none. */
export function typeOf(headers: readonly Header[]): string {
  return headerOf(headers, "content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function isAttachment(headers: readonly Header[]): boolean {
  return /^\s*attachment/i.test(headerOf(headers, "content-disposition") ?? "");
}

/** Text Chrome saves rather than shows. */
const SAVED_TEXT = new Set(
  [
    "calendar",
    "x-calendar",
    "vcalendar",
    "x-vcalendar",
    "vcard",
    "x-vcard",
    "directory",
    "ldif",
    "qif",
    "x-qif",
    "x-csv",
    "csv",
    "x-vcf",
    "rtf",
    "comma-separated-values",
    "tab-separated-values",
  ].map((each) => `text/${each}`),
);

/**
 * How Chrome would take a top document's answer: a `page`, whose markup runs
 * and can open windows; `plain`, a picture, sound or text that does nothing;
 * or a `file` it saves. An answer that names no type, or one Chrome reads
 * the body to settle, may be a page. Chrome draws a PDF with an extension of
 * its own no command reaches, so one is a file.
 */
export function shownAs(headers: readonly Header[]): "page" | "plain" | "file" {
  if (isAttachment(headers)) return "file";
  const type = typeOf(headers);
  if (/^(?:|unknown\/unknown|application\/unknown|\*\/\*|[^/]*)$/.test(type)) return "page";
  if (type === "text/html" || /(?:\/|\+)xml$/.test(type)) return "page";
  if (type.startsWith("text/")) return SAVED_TEXT.has(type) ? "file" : "plain";
  if (/^(?:image|audio|video|multipart)\//.test(type)) return "plain";
  if (/^application\/(?:json|javascript|x-javascript|ecmascript|ogg)$|\+json$/.test(type))
    return "plain";
  return "file";
}

/** The name a site gives a file: its answer's own, or its address's last part. */
export function fileNameOf(headers: readonly Header[], address: string): string {
  const disposition = headerOf(headers, "content-disposition") ?? "";
  const encoded = /filename\*\s*=\s*utf-8'[^']*'([^;]+)/i.exec(disposition)?.[1];
  const named = /filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]+))/i.exec(disposition);
  const last = URL.parse(address)?.pathname.split("/").at(-1);
  const decoded = (text: string | undefined): string => {
    try {
      return decodeURIComponent(text?.trim() ?? "");
    } catch {
      return text ?? "";
    }
  };
  return (
    decoded(encoded) ||
    (named?.[1]?.replace(/\\(.)/g, "$1") ?? named?.[2]?.trim()) ||
    decoded(last) ||
    "download"
  );
}

function inBase64(text: string): string {
  let bytes = "";
  for (const byte of new TextEncoder().encode(text)) bytes += String.fromCharCode(byte);
  return btoa(bytes);
}

/** The fields of `Fetch.fulfillRequest` that give a paused answer back as it came, under `policies` too. */
export function answerWhole(
  paused: Readonly<Record<string, unknown>>,
  { body, base64Encoded }: { body: string; base64Encoded: boolean },
  policies: readonly string[],
): Record<string, unknown> {
  const phrase = typeof paused.responseStatusText === "string" ? paused.responseStatusText : "";
  return {
    requestId: paused.requestId,
    responseCode: paused.responseStatusCode,
    ...(phrase ? { responsePhrase: phrase } : {}),
    responseHeaders: [
      ...((paused.responseHeaders ?? []) as Header[]).filter(
        (header) => !RESTATED.has(header.name.toLowerCase()),
      ),
      ...policies.map((value) => ({ name: "Content-Security-Policy", value })),
    ],
    body: base64Encoded ? body : inBase64(body),
  };
}
