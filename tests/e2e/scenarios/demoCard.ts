import { DEMO_UNPLAYED_WORDS } from "../../../src/core/pi/cardImages";
import { CARD_MEDIA_PIECE_BYTES } from "../../../src/shared/cardPictures";
import { mp4, withSpaceBeforeMedia } from "../../helpers/mp4Fixture";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { demoCardCall, pictureFile, writeChangePicturesCalls, writeFilesCalls } from "../crewCards";
import { DEMO_POSTER, DEMO_RECORDING } from "../demoFixtures";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages, toolCallCount } from "../providerRequest";
import { writeZippedFileCall } from "../zippedFile";

/**
 * Marker prompt (demo recordings, `tests/e2e/card-demo.spec.ts`): the mock
 * crewmate writes a demo recording and its poster into its working copy,
 * beside a recording whose boxes are sound and whose pictures are filler.
 * It offers its completion decision with that recording first - which the
 * host's decoder refuses - then, reading the refusal, with the real one: a
 * still picture under Before, the demo under After.
 */
export const DEMO_PROMPT_MARKER = "show the demo";
export const DEMO_WITHDRAW_MARKER =
  "I read the recording; withdraw this offer without ending the task.";

export const DEMO_REFUSAL = DEMO_UNPLAYED_WORDS;

/**
 * The demo recording with its pictures past the first 1 MB, the most one
 * request carries between computers, as a long recording's later seconds lie.
 */
export const LONG_DEMO_RECORDING = {
  ...DEMO_RECORDING,
  bytes: withSpaceBeforeMedia(DEMO_RECORDING.bytes, CARD_MEDIA_PIECE_BYTES),
} as const;

const BROKEN_DEMO = "shots/filler-demo.mp4";

function writeDemoCalls(): ScriptedCall[] {
  return [
    writeZippedFileCall(LONG_DEMO_RECORDING),
    ...writeFilesCalls([
      pictureFile(DEMO_POSTER),
      {
        path: BROKEN_DEMO,
        bytes: mp4({ width: DEMO_RECORDING.width, height: DEMO_RECORDING.height, seconds: 3 }),
      },
    ]),
  ];
}

export const demoCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    // INF-1879: archived playback needs a real withdrawal, not the presentation-only minus.
    if (!isFirstmate && wantsStream && latestUserTail.includes(DEMO_WITHDRAW_MARKER)) {
      if (hasToolResults)
        return { text: "The offer is withdrawn and the recording stays on its record." };
      const message =
        providerMessages(body).findLast((message) => message.role === "user")?.text ?? "";
      const cardId = message.match(/\((card-[\w-]+)\)/)?.[1];
      if (!cardId) throw new Error("The withdrawal request did not name its demo card");
      return {
        calls: [
          {
            name: "reply",
            args: {
              card_id: cardId,
              text: "I withdrew the offer; the recording stays on its record.",
            },
          },
          {
            name: "close_card",
            args: { card_id: cardId, reason: "The captain asked to withdraw this offer." },
          },
        ],
      };
    }
    if (!isFirstmate && latestUserTail.includes(DEMO_PROMPT_MARKER) && wantsStream) {
      if (!hasToolResults) {
        return { calls: [...writeChangePicturesCalls(), ...writeDemoCalls()] };
      }
      if (!calledTool(latestUserTail, "emit_card")) {
        return { calls: [demoCardCall(BROKEN_DEMO)] };
      }
      const emits = toolCallCount(latestUserTail, "emit_card");
      if (emits === 1 && latestUserTail.includes(DEMO_REFUSAL)) {
        return { calls: [demoCardCall(DEMO_RECORDING.path)] };
      }
    }
    return undefined;
  };
