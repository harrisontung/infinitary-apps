import type { HomeAtAnswer } from "@shared/homeAt";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { ADDRESSES, shown } from "./devicesTab";
import { freshHome, subscribed } from "./freshHome";
import { ONE_FIRST_MATE, setUpItem, setUpRunStandIn } from "./setUpRunStandIn";
import { openSize, openWindow } from "./window";

/**
 * A setup of a first mate on another computer moves on by itself, minutes
 * after it was asked (docs/first-launch.md, "Setting it up from here"): each
 * step takes the keyboard only where nothing else in the window holds it, so
 * words typed in another field of Settings never press its buttons.
 */

test("a setup that moves on by itself leaves the keyboard in the field being typed in", async () => {
  const pending: ((answer: HomeAtAnswer) => void)[] = [];
  const setUp = setUpRunStandIn({
    homeAt: () => new Promise((resolve) => pending.push(resolve)),
    ask: async () => ({ asks: "join", runsWork: false, alsoPrivate: false }),
    join: async () => ({ ok: true, firstMate: "studio" }),
  });
  const bridge = fakeBridge({
    ...subscribed(freshHome()),
    ...setUp.answers,
    "inf:devices:first-mates": ONE_FIRST_MATE,
    "inf:devices:list": [],
    "inf:devices:addresses": ADDRESSES,
    "inf:devices:sign-ins": [],
    "inf:devices:nearby": { state: "off", user: null, macs: [] },
  });
  setUp.drawsIn(bridge);
  await openSize();
  await openWindow(bridge);
  await userEvent.click(await setUpItem());
  await userEvent.click(await shown("#home-address"));
  await userEvent.keyboard("sam@studio{Enter}");
  const cancel = await shown("[data-home-cancel]");
  // Nothing else holds it, so the step under way does.
  await expect.poll(() => document.activeElement).toBe(cancel);

  await userEvent.click(await shown("[data-join-address-chip]"));
  const field = (await shown("#join-address")) as HTMLInputElement;
  await userEvent.click(field);
  await userEvent.keyboard("kim");
  await expect.poll(() => pending.length).toBe(1);
  pending.shift()?.({
    started: true,
    address: "sam@studio",
    name: "studio",
    lingerOff: false,
    waitsForLogin: false,
    private: true,
  });
  await shown("[data-home-ready]");
  expect(document.activeElement).toBe(field);
  await userEvent.keyboard("@box ");
  expect(field.value).toBe("kim@box ");
  expect(bridge.requests("inf:devices:show-first-mate")).toEqual([]);
});
