import { waitingElsewhereLines } from "@shared/filesWaiting";
import { waitingForCard, waitingReader } from "../app/filesWaiting";
import { useShellStore } from "../app/store";
import { useMinute } from "../design/core/useMinute";

/**
 * The lines above a card's reply field, one for each device where pictures or
 * files wait for the card that this window does not hold
 * (docs/card-authoring.md, "Files that wait elsewhere").
 */
export function FilesElsewhere({ cardId }: { cardId: string }) {
  const waiting = useShellStore((s) => waitingForCard(s, cardId) !== undefined);
  return waiting ? <Lines cardId={cardId} /> : null;
}

function Lines({ cardId }: { cardId: string }) {
  const waiting = useShellStore((s) => waitingForCard(s, cardId));
  const thisMac = useShellStore((s) => s.thisMac);
  // A time said today reads as a date once the day is over.
  const now = useMinute();
  return waitingElsewhereLines(waiting ?? [], waitingReader(thisMac), now).map((line) => (
    <div
      key={line.device ?? ""}
      data-files-elsewhere=""
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 6,
        fontSize: "var(--text-xs)",
        lineHeight: "var(--leading-body)",
        color: "var(--fg-2)",
      }}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        // The first line's height, so the icon sits beside it when the words wrap.
        style={{ flex: "none", height: "1lh" }}
      >
        {line.filesOnly ? (
          <>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <path d="M14 2v6h6" />
          </>
        ) : (
          <>
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="m21 15-5-5L5 21" />
          </>
        )}
      </svg>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{line.words}</span>
    </div>
  ));
}
