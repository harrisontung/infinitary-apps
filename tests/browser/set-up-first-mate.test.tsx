import type { HomeAtAnswer } from "@shared/homeAt";
import * as m from "@shared/i18n/messages.generated";
import type { JoinAtAnswer } from "@shared/joinByAddress";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import {
  ADDRESSES,
  afterNextFrame,
  button,
  gone,
  openDevices,
  shown,
  unansweredOf,
} from "./devicesTab";
import { freshHome, subscribed } from "./freshHome";
import { ONE_FIRST_MATE, setUpItem, setUpRunStandIn } from "./setUpRunStandIn";
import { openSize, openWindow } from "./window";

/**
 * Setting up a new first mate from a window that already shows one
 * (docs/first-launch.md, "Setting it up from here"): the menu at the top
 * and Settings -> Devices open one form, which, + A computer's and Join by
 * its address hand each other what was typed; the setup goes on with
 * Settings closed, its line in the menu says how it stands, and its end
 * shows the new one only on a press.
 */

const LINE = "ED25519 SHA256:Zm9yIGEgdGVzdCBvbmx5LCBub3QgYSByZWFsIGtleQ";

async function closeSettings(): Promise<void> {
  await userEvent.keyboard("{Escape}");
  await gone("[data-settings-column]");
}

test("a new first mate is set up from the menu while this one stays shown until a press", async () => {
  const pending: ((answer: HomeAtAnswer) => void)[] = [];
  const setUp = setUpRunStandIn({
    homeAt: () => new Promise((resolve) => pending.push(resolve)),
    ask: async () => ({ asks: "join", runsWork: false, alsoPrivate: false }),
    join: async () => ({ ok: true, firstMate: "studio" }),
  });
  const answered = async (answer: HomeAtAnswer) => {
    await expect.poll(() => pending.length).toBe(1);
    pending.shift()?.(answer);
  };
  const bridge = fakeBridge({
    ...subscribed(freshHome()),
    ...setUp.answers,
    "inf:devices:first-mates": ONE_FIRST_MATE,
    "inf:devices:show-first-mate": { shown: true },
    "inf:devices:list": [],
    "inf:devices:addresses": ADDRESSES,
    "inf:devices:sign-ins": [],
    "inf:devices:nearby": { state: "off", user: null, macs: [] },
    "inf:devices:join-at": { refused: "not-open" } satisfies JoinAtAnswer,
  });
  setUp.drawsIn(bridge);
  await openSize();
  await openWindow(bridge);

  // Section: the menu opens the form with its field focused.
  await userEvent.click(await setUpItem());
  let field = (await shown("#home-address")) as HTMLInputElement;
  await expect.poll(() => document.activeElement).toBe(field);
  expect((await shown("[data-home-at]")).textContent).toContain(m.devicesFirstMatesSetUp());
  await userEvent.keyboard("sam@studio");

  // Section: + A computer and this form hand each other the address typed.
  const instead = await shown("[data-home-add-instead]");
  expect(instead.textContent).toContain(m.devicesHomeAddInstead({ name: "Mac mini" }));
  await userEvent.click(button(instead, m.devicesHomeAddInsteadButton()));
  await gone("[data-home-at]");
  const typed = () =>
    document.querySelector<HTMLInputElement>("[data-device-address-question] input")?.value;
  await expect.poll(typed).toBe("sam@studio");
  const back = await shown("[data-device-set-up-instead]");
  expect(back.textContent).toContain(m.settingsDevicesSetUpInstead());
  expect(back.closest("[data-device-address-question]")).not.toBeNull();
  await userEvent.click(button(back, m.devicesFirstMatesSetUp()));
  await gone("[data-device-address-question]");
  field = (await shown("#home-address")) as HTMLInputElement;
  expect(field.value).toBe("sam@studio");

  // Section: an Infinitary already running there is connected to instead, with its address.
  await userEvent.click(field);
  await userEvent.keyboard("{Enter}");
  await answered({ asks: "runs", address: "sam@studio", name: "studio" });
  await userEvent.click(button(await shown("[data-home-runs]"), m.devicesHomeRunsConnect()));
  const join = (await shown("#join-address")) as HTMLInputElement;
  expect(join.value).toBe("sam@studio");
  await gone("[data-home-at]");

  // Section: nothing open there is set up from here instead, with its address.
  await userEvent.click(join);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(await shown("[data-join-set-up-from]"));
  field = (await shown("#home-address")) as HTMLInputElement;
  expect(field.value).toBe("sam@studio");

  // Section: a question waits with Settings closed, and the menu's line says so.
  await userEvent.click(field);
  await userEvent.keyboard("{Enter}");
  await shown("[data-home-steps]");
  await closeSettings();
  await answered({ asks: "confirm", address: "sam@studio", line: LINE });
  let item = await setUpItem();
  await expect.poll(() => item.textContent).toContain(m.devicesHomeLineAsks());
  await userEvent.click(item);
  let key = await shown("[data-home-key]");
  // The menu puts the keyboard in the form a frame after it is drawn.
  await afterNextFrame();
  expect(document.activeElement).toBe(button(key, m.devicesJoinCancel()));

  // Section: command search lands there too, and never on the yes to a key unread.
  (await shown('[role="tab"][aria-selected="true"]')).focus();
  bridge.push("inf:keyboard:command", { command: "commands.search" });
  await userEvent.fill(await shown("[data-command-search] input"), m.devicesFirstMatesAdd());
  await userEvent.click(await shown('[data-command-setting="add-first-mate"]'));
  await shown('[data-setting="add-first-mate"][data-setting-landed="on"]');
  key = await shown("[data-home-key]");
  expect(document.activeElement).toBe(button(key, m.devicesJoinCancel()));
  await userEvent.click(button(key, m.devicesJoinKeyYes()));
  await closeSettings();
  setUp.runs.heard({
    type: "device_setup",
    address: "sam@studio",
    doing: "add",
    stage: "setting-up",
    name: "studio",
    text: "Sending Infinitary to studio: 86 MB sent.",
    tone: "info",
    copy: { state: "sending", sent: 86_000_000 },
  });
  item = await setUpItem();
  await expect.poll(() => item.textContent).toContain(m.devicesHomeLineSent({ mb: "86" }));
  await userEvent.keyboard("{Escape}");

  // Section: it ends ready and unshown, which a notification says while no form draws it.
  await answered({
    started: true,
    address: "sam@studio",
    name: "studio",
    lingerOff: false,
    waitsForLogin: false,
    private: true,
  });
  await expect.poll(() => setUp.ready.length).toBe(1);
  expect(bridge.requests("inf:devices:show-first-mate")).toEqual([]);
  item = await setUpItem();
  expect(item.textContent).toContain(m.devicesHomeLineReady({ computer: "studio" }));
  await userEvent.click(item);
  const ready = await shown("[data-home-ready]");
  button(ready, m.devicesHomeStayOn({ name: "Mac mini" }));
  await userEvent.click(button(ready, m.devicesHomeShow()));
  await expect
    .poll(() => bridge.requests("inf:devices:show-first-mate").map(([id]) => id))
    .toEqual(["studio"]);

  // Section: Stay keeps this one, and the row to set up another is back.
  await openDevicesAgain();
  await userEvent.click(
    button(await shown("[data-home-ready]"), m.devicesHomeStayOn({ name: "Mac mini" })),
  );
  await gone("[data-home-at]");
  await shown("[data-set-up-first-mate]");
  expect(setUp.runs.current()).toBeNull();
  expect(unansweredOf(bridge)).toEqual([]);
});

/** Settings -> Devices, still open or opened again. */
async function openDevicesAgain(): Promise<void> {
  if (!document.querySelector("[data-devices]")) await openDevices();
}
