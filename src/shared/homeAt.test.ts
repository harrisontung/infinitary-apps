import { describe, expect, it } from "vitest";
import { CONNECTION_PORT } from "./connection";
import {
  type HomeAtRefusal,
  type HomeAtStarted,
  homeAtRefusalLines,
  homeAtRefusalSchema,
  homeConnectLines,
} from "./homeAt";
import * as m from "./i18n/messages.generated";

/**
 * INF-6207's approved plan, part 2, "Stops": every stop says what stopped
 * it and what to try, ending at setting it up with commands where asking
 * again cannot help, and a stop after the first mate started there says it
 * keeps running.
 */

const STARTED: HomeAtStarted = {
  started: true,
  address: "sam@studio",
  name: "studio",
  lingerOff: false,
  waitsForLogin: false,
  private: true,
};

describe("a stop's words", () => {
  it("sends the person to the commands where asking again cannot help", () => {
    for (const refused of ["root", "no-systemd", "not-started"] as const)
      expect(homeAtRefusalLines({ refused, step: "look", name: "studio" }, "sam@studio")).toEqual([
        expect.stringContaining("studio"),
        m.devicesHomeCommandsInstead(),
      ]);
    // Where Remote Login's own words would send the person to add it with a command,
    // this screen's two ways stand instead.
    const [, then] = homeAtRefusalLines(
      { refused: "unreachable", step: "key", reach: { step: "key", port: 22 } },
      "sam@studio",
    );
    expect(then).toContain(m.devicesHomeOrCommands());
    expect(homeAtRefusalLines({ refused: "password-off", step: "sign-in" }, "sam@studio")[1]).toBe(
      m.devicesHomeOrCommands(),
    );
  });

  it("ends with the commands way, not nothing changed, once something there changed", () => {
    const failed = { refused: "failed", step: "send", name: "studio" } as const;
    expect(homeAtRefusalLines(failed, "sam@studio")[1]).toContain("Nothing changed there.");
    expect(homeAtRefusalLines(failed, "sam@studio", true)).toEqual([
      homeAtRefusalLines(failed, "sam@studio")[0],
      m.devicesHomeOrCommands(),
    ]);
    expect(homeAtRefusalLines({ ...failed, changed: true }, "sam@studio")[1]).toBe(
      m.devicesHomeOrCommands(),
    );
  });

  it("never says nothing changed once something there changed, whatever stopped it", () => {
    const refusals: HomeAtRefusal[] = homeAtRefusalSchema.options.flatMap((kind) => kind.options);
    expect(refusals).toContain("another-account");
    for (const refused of refusals)
      expect(
        homeAtRefusalLines({ refused, step: "look", name: "studio" }, "sam@studio", true).join(" "),
        refused,
      ).not.toContain("Nothing changed there");
  });

  it("names the first mate an account works for, and what holds the port or closes connections", () => {
    const at = { step: "look", name: "studio" } as const;
    const lines = (refused: "already-joined" | "another-account" | "organization", kept?: string) =>
      homeAtRefusalLines({ refused, ...at }, "sam@studio", false, kept);
    expect(lines("already-joined", "MacBook Pro")).toEqual([
      m.devicesHomeWorksFor({ address: "sam@studio", name: "MacBook Pro" }),
      m.devicesHomeWorksForWay(),
    ]);
    expect(lines("already-joined")[0]).toBe(
      m.devicesHomeWorksForAnother({ address: "sam@studio" }),
    );
    expect(lines("another-account")).toEqual([
      m.devicesHomeAnotherAccount({ computer: "studio", port: String(CONNECTION_PORT) }),
      m.devicesHomeAnotherAccountWay(),
    ]);
    expect(lines("organization")[0]).toBe(m.devicesJoinAtOrganization({ name: "studio" }));
  });

  it("says nothing was started there after Cancel", () => {
    expect(homeAtRefusalLines({ refused: "cancelled", step: "send" }, "sam@studio")[0]).toBe(
      m.devicesHomeCancelled({ computer: "sam@studio" }),
    );
  });
});

describe("connecting from here after it started", () => {
  it("names no private address first, then a firewall with its one command, then its port", () => {
    expect(homeConnectLines({ ...STARTED, private: false }, "studio").lines[0]).toBe(
      m.devicesHomeNoPrivate({ computer: "studio" }),
    );
    const firewall = homeConnectLines(
      { ...STARTED, firewall: { name: "ufw", port: CONNECTION_PORT } },
      "studio",
    );
    expect(firewall.lines[0]).toBe(m.devicesHomeFirewall({ computer: "studio" }));
    expect(firewall.way).toContain(String(CONNECTION_PORT));
    expect(homeConnectLines(STARTED, "studio").lines[0]).toBe(
      m.devicesHomeUnreachable({ computer: "studio", port: String(CONNECTION_PORT) }),
    );
  });
});
