import { FACT_GAP } from "@shared/factGap";
import { formatDateTime, formatTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { TaskTime } from "@shared/taskTime";
import { type KeyboardEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { laneWords, timeWords } from "./taskTimeWords";
import "./taskTimeline.css";

const DAY_MS = 24 * 60 * 60 * 1000;
const LENGTH_MARK = "\u0000";

const CLOCK: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const DATED: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", ...CLOCK };

/** A moment on the clock: the time alone when the whole is within a day, the date too past it. */
const momentWords = (at: number, whole: TaskTime) =>
  whole.to - whole.from < DAY_MS ? formatTime(at, CLOCK) : formatDateTime(at, DATED);

/** A lane's name and total, as its row and its list are read out. */
const laneRead = (lane: TaskTime["lanes"][number]) =>
  m.taskTimeLaneRead({ lane: laneWords(lane.lane), duration: timeWords(lane.totalMs) });

/** A lane's stretches on one line of words; an empty lane has none. */
const stretchWords = (lane: TaskTime["lanes"][number], time: TaskTime) =>
  lane.spans
    .map((stretch) =>
      m.taskTimeSpanRead({
        from: momentWords(stretch.from, time),
        to: time.open && stretch.to === time.to ? m.taskTimeNow() : momentWords(stretch.to, time),
        duration: timeWords(stretch.to - stretch.from),
      }),
    )
    .join(FACT_GAP);

/**
 * A task record's Timeline tab (the design skill's TaskRecord, "The Timeline
 * tab"; docs/task-record.md, "Where a task's time went"): every lane on one
 * clock from created to closed or now, each lane's total in mono, and the
 * focused or hovered lane's stretches under the clock, scrolled there when long.
 */
export function TaskTimelineView({ time }: { time: TaskTime }) {
  const [focused, setFocused] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const [focusInside, setFocusInside] = useState(false);
  const [scrolls, setScrolls] = useState(false);
  const rows = useRef<(HTMLLIElement | null)[]>([]);
  const list = useRef<HTMLParagraphElement>(null);
  const span = Math.max(1, time.to - time.from);
  const whole = timeWords(time.to - time.from);
  // The length sits wherever the language puts it in the sentence, drawn in mono.
  const [wholeBefore, wholeAfter = ""] = (
    time.open
      ? m.taskTimeWholeOpen({ duration: LENGTH_MARK })
      : m.taskTimeWholeClosed({ duration: LENGTH_MARK })
  ).split(LENGTH_MARK);
  const shownLane = hovered ?? (focusInside ? focused : null);
  const shown = shownLane === null ? undefined : time.lanes[shownLane];
  // Kept across renders: every row the pointer crosses renders, and a long task has hundreds of stretches.
  const lists = useMemo(() => time.lanes.map((lane) => stretchWords(lane, time)), [time]);

  const shownWords = shownLane === null ? undefined : lists[shownLane];

  // biome-ignore lint/correctness/useExhaustiveDependencies: each newly shown lane's list starts at its top; new words in the same lane keep the reader's place.
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [shownLane]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: new words in a full room resize nothing, so measure again
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () => setScrolls(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shownWords]);

  const move = (event: KeyboardEvent<HTMLUListElement>) => {
    const last = time.lanes.length - 1;
    const next =
      event.key === "ArrowDown"
        ? Math.min(last, focused + 1)
        : event.key === "ArrowUp"
          ? Math.max(0, focused - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setFocused(next);
    rows.current[next]?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only hears the pointer and the focus leave its lanes and their list.
    <div
      className="fm-task-timeline"
      data-task-timeline=""
      data-open={time.open || undefined}
      onFocus={() => setFocusInside(true)}
      onBlur={(event) => {
        // The window losing its focus blurs the element and leaves it the active one, to
        // focus again on return: the list stays open meanwhile.
        if (event.target === document.activeElement) return;
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocusInside(false);
      }}
      onMouseLeave={() => setHovered(null)}
    >
      <p className="whole" data-time-whole="">
        {wholeBefore}
        <span className="whole-length">{whole}</span>
        {wholeAfter}
      </p>
      <div className="clock" aria-hidden="true">
        <span>{momentWords(time.from, time)}</span>
        <span data-time-clock-end="">
          {time.open ? m.taskTimeNow() : momentWords(time.to, time)}
        </span>
      </div>
      {/* One Tab stop for the lanes, arrows between them (docs/keyboard.md, "Lists and Settings"). */}
      <ul
        className="lanes"
        aria-label={m.taskTimeTitle()}
        onKeyDown={move}
        // The way down to a list crosses other lanes: a pressed lane takes its list back
        // there, and with none pressed the last lane crossed keeps its own.
        onMouseLeave={() => {
          if (focusInside) setHovered(null);
        }}
      >
        {time.lanes.map((lane, index) => {
          const total = timeWords(lane.totalMs);
          return (
            <li
              key={lane.lane}
              ref={(el) => {
                rows.current[index] = el;
              }}
              className="lane"
              data-time-lane={lane.lane}
              data-total-ms={lane.totalMs}
              data-shown={index === shownLane || undefined}
              tabIndex={index === focused ? 0 : -1}
              aria-label={laneRead(lane)}
              onFocus={() => {
                setFocused(index);
                setHovered(null);
              }}
              onMouseEnter={() => setHovered(index)}
            >
              <span className="label" aria-hidden="true">
                {laneWords(lane.lane)}
              </span>
              <span className="track" aria-hidden="true">
                {lane.spans.map((stretch) => (
                  <span
                    key={stretch.from}
                    className="bar"
                    data-bar={lane.lane}
                    style={{
                      insetInlineStart: `${((stretch.from - time.from) / span) * 100}%`,
                      width: `${((stretch.to - stretch.from) / span) * 100}%`,
                    }}
                  />
                ))}
              </span>
              <span className="total" data-time-total="" aria-hidden="true">
                {total}
              </span>
            </li>
          );
        })}
      </ul>
      {/* The card is centred, so a place that grew with the shown list would move the
          lanes under a resting pointer. Unseen copies of every list hold it at the
          longest, up to the limit past which the shown one scrolls; that one stays a single
          live region, as the copies are never read. */}
      <div className="stretches">
        {time.lanes.map((lane, index) => (
          <p key={lane.lane} className="held" aria-hidden="true">
            {lists[index]}
          </p>
        ))}
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset groups form fields, and this one holds words. */}
        <p
          ref={list}
          data-time-stretches=""
          role="group"
          aria-label={shown && laneRead(shown)}
          aria-live="polite"
          // Always pressable, so a press in the list never closes it; a Tab stop only when it scrolls.
          tabIndex={shownLane === null ? undefined : scrolls ? 0 : -1}
          onFocus={() => {
            if (shownLane !== null) setFocused(shownLane);
          }}
        >
          {shownWords}
        </p>
      </div>
      <p className="overlap">{m.taskTimeOverlap()}</p>
    </div>
  );
}
