import type { DeviceView, TakeOverOffer } from "@shared/devices";
import type { StandbyView } from "@shared/standby";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DeviceAbilities } from "./DeviceAbilities";
import { StandbyLine } from "./Standby";
import { TakeOverCopyLines, TakeOverRowView } from "./TakeOverSection";

/**
 * Intent: #2900. A copy that lacked a file the home could not read was shown
 * in sync, and its Take over as whole (docs/devices.md, "A file the home
 * cannot read").
 */
const unread = { count: 2, paths: ["crewmates/t1/big.log", "fleet/plan.db"] };

it("a copy's row names the file it lacks in place of where it stands, in every state", () => {
  for (const state of ["in-sync", "catching-up", "away"] as const) {
    const view: StandbyView = { deviceId: "mini", state, copyAt: 1, behind: 2, unread };
    const html = renderToStaticMarkup(<StandbyLine view={view} now={2} />);
    expect(html).toContain("Copy incomplete: could not read crewmates/t1/big.log and 1 more");
    expect(html).toContain('data-tone="warn"');
    expect(html).not.toContain("in sync");
  }
});

it("its row never reads Ready to take over while the copy lacks a file", () => {
  const drawn = (view: StandbyView) =>
    renderToStaticMarkup(
      <DeviceAbilities
        device={{ id: "mini", name: "Mac mini" } as DeviceView}
        abilities={{ control: { on: true }, work: { on: true } }}
        firstMate={{
          run: { on: true },
          runs: false,
          standby: view,
          now: 2,
          onMove() {},
          onReady() {},
        }}
      />,
    );
  const whole: StandbyView = { deviceId: "mini", state: "in-sync", copyAt: 1 };
  expect(drawn(whole)).toContain(">Ready to take over<");
  const lacking = drawn({ ...whole, state: "catching-up", behind: 2, unread });
  expect(lacking).toContain(">Not ready to take over<");
  expect(lacking).not.toContain(">Ready to take over<");
});

it("Take over's row and a kept first mate's own say what this copy lacks before they ask, and say nothing of a whole one", () => {
  const offer: TakeOverOffer = {
    copyAt: 1,
    goodbye: null,
    copies: [],
    ready: true,
    asked: null,
  };
  const ask = { now: 2, asking: false, taking: false, said: null, onAsk() {}, onTakeOver() {} };
  const drawn = (offered: TakeOverOffer) =>
    [
      <TakeOverRowView key="row" name="MacBook Pro" offer={offered} {...ask} />,
      <TakeOverCopyLines key="lines" name="MacBook Pro" offer={offered} now={2} />,
    ].map((each) => renderToStaticMarkup(each));
  for (const html of drawn({ ...offer, unread }))
    expect(html).toContain(
      "This copy is not complete: MacBook Pro could not read crewmates/t1/big.log and fleet/plan.db.",
    );
  for (const html of drawn(offer)) expect(html).not.toContain("not complete");
});
