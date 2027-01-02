import type { CardDraft } from "@shared/cardDrafts";
import type { HomeBrowserDoor } from "../browsers/homeBrowserDoor";
import type { DevicePairing } from "../devices/pairing";
import type { AppDatabase } from "../storage/db";
import { CardDrafts } from "./cardDrafts";

/**
 * Opens the drafts' one writer with what names the devices whose files wait
 * for a card (./filesWaiting.ts), and keeps their lines in step with the
 * paired devices and browsers.
 */
export function openCardDrafts(
  options: {
    db: AppDatabase;
    ownName: () => string;
    devices: Pick<DevicePairing, "list" | "lastSeen" | "readable" | "subscribe">;
    paired: { pairedBrowsers: Pick<HomeBrowserDoor, "nameOf" | "loaded" | "subscribe"> };
  },
  send: (draft: CardDraft) => void,
): CardDrafts {
  const { devices } = options;
  const browsers = options.paired.pairedBrowsers;
  const drafts = new CardDrafts(options.db, send, {
    own: options.ownName,
    known: (id) => {
      const name = devices.list().find((device) => device.id === id)?.name ?? browsers.nameOf(id);
      return name === undefined ? undefined : { name, lastSeen: devices.lastSeen(id) };
    },
  });
  drafts.waiting.started();
  let browsersRead = false;
  const changed = () => {
    // A list not read yet, or that could not be, names nobody, and takes no line away.
    if (devices.readable() && browsersRead) drafts.waiting.devicesChanged();
  };
  void browsers.loaded.then(() => {
    browsersRead = true;
    changed();
  });
  devices.subscribe(changed);
  browsers.subscribe(changed);
  return drafts;
}
