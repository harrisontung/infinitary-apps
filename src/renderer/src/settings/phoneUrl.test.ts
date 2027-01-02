import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { phoneFile } from "../../../../tests/helpers/phoneFiles";
import type { PhoneSignInOutput } from "./phoneSignIn";
import { PhoneUrl } from "./phoneUrl";

const LINKS = [
  "https://auth.openai.com/codex/device",
  "https://claude.ai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcode#top",
  "https://auth.openai.com/authorize?a=1&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fback&a=2",
  "https://site.test?words=one+two&empty=&bare&=unnamed&&odd=%zz",
  "  HTTPS://Company.GHE.com:443/Path ",
  "http://127.0.0.1:8080?x=1",
  "http://site.test:80/",
  "https://site.test:0443",
  "https://person:word@site.test/",
  "https://not an address",
  "https://",
  "https:///",
  "https://site.test:99999/",
  "https://a@b@site.test:x/",
  "company.ghe.com",
  "",
];

function parts(Kind: typeof URL | typeof PhoneUrl, link: string) {
  if (!Kind.canParse(link)) return null;
  const { protocol, username, password, hostname, host, searchParams } = new Kind(link);
  return {
    ...{ protocol, username, password, hostname, host },
    values: [...searchParams.values()],
    back: searchParams.get("redirect_uri"),
  };
}

describe("an address in the phone's settings script", () => {
  it.each(LINKS)("reads %j as a browser does", (link) => {
    expect(parts(PhoneUrl, link)).toEqual(parts(URL, link));
  });

  it("names the site a sign-in waits for, in an engine with no URL of its own", () => {
    const engine = vm.createContext({});
    vm.runInContext(phoneFile("ios/Infinitary/InfinitaryApp/SettingsWords.generated.js"), engine);
    const page = vm.runInContext("PhoneSettingsWords.page", engine) as (
      name: string,
      input: string,
    ) => string;
    const facts = {
      ...{ home: "harbor", takes: true, canChange: true, reached: true },
      ...{ accounts: [], devices: [] },
      providers: [
        ["openai-codex", "Codex"],
        ["github-copilot", "GitHub Copilot"],
      ].map(([id, label]) => ({ id, label, tier: "subscription", authTypes: ["oauth"] })),
    };
    let out: PhoneSignInOutput = { state: { at: "closed", cancels: [] }, step: null, effects: [] };
    let names = 0;
    const happen = (event: object) => {
      names += 1;
      const input = { state: out.state, event: { ...event, fresh: `n${names}` }, facts };
      out = JSON.parse(page("signIn", JSON.stringify(input))) as PhoneSignInOutput;
    };
    const agree = () => {
      const ask = out.effects.find((effect) => effect.do === "confirm");
      happen({ type: "confirmed", id: ask?.id, answer: "yes" });
    };

    happen({ type: "connect", providerId: "openai-codex" });
    agree();
    const { signInId, providerId } = out.state;
    const link = "https://auth.openai.com/codex/device";
    const code = { userCode: "WDJB-MJHT" };
    happen({ type: "flow", flow: { signInId, providerId, step: 1, link, code } });
    expect(out.step?.waiting).toBe("Waiting for openai.com...");

    out = { state: { at: "closed", cancels: [] }, step: null, effects: [] };
    happen({ type: "connect", providerId: "github-copilot" });
    happen({ type: "press", id: "enterprise" });
    happen({ type: "typed", value: "https://acme.ghe.com/" });
    agree();
    expect(out.effects).toContainEqual(
      expect.objectContaining({
        args: [
          "github-copilot",
          "oauth",
          expect.objectContaining({ enterpriseHost: "acme.ghe.com" }),
        ],
      }),
    );
  });
});
