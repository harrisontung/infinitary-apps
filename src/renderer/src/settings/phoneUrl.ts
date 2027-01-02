/**
 * The phone's settings script runs in an engine with no page (JavaScriptCore
 * on iPhone, a bare sandbox on Android), which has no `URL`. Without one every
 * shared rule that reads an address answers "not an address", so a sign-in
 * step would lose the site it waits for and a Copilot Enterprise host. This
 * reads what those rules ask of a link: its parts as a browser's `URL` gives
 * them for a host made of plain letters, digits, dots and hyphens.
 * `phoneUrl.test.ts` holds it to the real one.
 */
export class PhoneUrl {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly host: string;
  readonly searchParams: { get(name: string): string | null; values(): string[] };

  constructor(input: string) {
    const parts =
      /^(https?:)\/\/(?:([^/?#@:]*)(?::([^/?#@]*))?@)?([a-z0-9_-]+(?:\.[a-z0-9_-]+)*)(?::(\d{0,5}))?(?:\/[^?#]*)?(?:\?([^#]*))?(?:#.*)?$/is.exec(
        input.trim(),
      );
    const port = Number(parts?.[5] || 0);
    if (!parts || port > 65_535) throw new TypeError("Invalid URL");
    this.protocol = (parts[1] ?? "").toLowerCase();
    this.username = parts[2] ?? "";
    this.password = parts[3] ?? "";
    this.hostname = (parts[4] ?? "").toLowerCase();
    const named = parts[5] && port !== (this.protocol === "https:" ? 443 : 80);
    this.host = named ? `${this.hostname}:${port}` : this.hostname;
    const pairs = (parts[6] ?? "")
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const at = pair.indexOf("=");
        return at < 0
          ? { name: plain(pair), value: "" }
          : { name: plain(pair.slice(0, at)), value: plain(pair.slice(at + 1)) };
      });
    this.searchParams = {
      get: (name) => pairs.find((pair) => pair.name === name)?.value ?? null,
      values: () => pairs.map((pair) => pair.value),
    };
  }

  static canParse(input: string): boolean {
    try {
      new PhoneUrl(input);
      return true;
    } catch {
      return false;
    }
  }
}

/** A query's text as it was before it was written into the link; one written wrongly stays as it reads. */
function plain(text: string): string {
  const spaced = text.replaceAll("+", " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

if (typeof URL === "undefined") Object.assign(globalThis, { URL: PhoneUrl });
