import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import type { MarkerMatch } from "../storage/taskMarkerStore";
import { seedProject } from "../workspace/seedProject";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";

/**
 * INF-16593's approved plan, part task-markers: "a live task is found by a
 * marker exactly when it carries it, or a task closed through replaced_by
 * into it carries it, through chains", and the read names the key each
 * carried marker came from. A bounded check: every record of three tasks,
 * each open, done or dropped, each with no replaced-by link or one to
 * either other task (loops included), each carrying item:1 or only
 * other:1, read by the whole marker and by the prefix item:.
 *
 * Every record shares one database: record g's tasks carry, for each of the
 * eight carrying sets c, the marker g<g>c<c>/item:1 or g<g>c<c>/other:1, so
 * a find for one record and set never reaches another's tasks.
 */

type State = "open" | "done" | "dropped";
const STATES: State[] = ["open", "done", "dropped"];

type Record3 = { states: State[]; links: (number | null)[] };

function record(g: number): Record3 {
  const s = Math.floor(g / 27);
  const l = g % 27;
  const states = [0, 1, 2].map((i) => STATES[Math.floor(s / 3 ** i) % 3] as State);
  // Each task links to nothing, or to one of the two others.
  const links = [0, 1, 2].map((i) => {
    const pick = Math.floor(l / 3 ** i) % 3;
    return pick === 0 ? null : (i + pick) % 3;
  });
  return { states, links };
}

const carries = (c: number, i: number) => ((c >> i) & 1) === 1;
const idOf = (g: number, i: number) => `${g.toString(16).padStart(6, "0")}0${i}`;

/**
 * The rule worked out from the case alone: a task's markers reach it from
 * itself and from every task whose chain of replaced-by links out of closed
 * tasks ends at it, walked backward from t. Returns each origin that
 * carries item:1.
 */
function expectedOrigins(r: Record3, c: number, t: number): number[] {
  const reached = new Set<number>([t]);
  const queue = [t];
  while (queue.length > 0) {
    const at = queue.shift() as number;
    for (let o = 0; o < 3; o++)
      if (r.links[o] === at && r.states[o] !== "open" && !reached.has(o)) {
        reached.add(o);
        queue.push(o);
      }
  }
  return [...reached].filter((o) => carries(c, o)).sort();
}

function byOrigin(a: { from?: string }, b: { from?: string }): number {
  return (a.from ?? "").localeCompare(b.from ?? "");
}

function build() {
  const db = freshDatabase();
  seedProject(db, { id: "infinitary", name: "Infinitary", path: "/fleet/infinitary", key: "INF" });
  const tasks = new TaskService({ db, strict: true });
  for (let g = 0; g < 729; g++) {
    const r = record(g);
    for (let i = 0; i < 3; i++) {
      seedTask(tasks, {
        id: idOf(g, i),
        title: `Task ${g}.${i}`,
        repoId: "infinitary",
        status: "queued",
      });
      const markers = [0, 1, 2, 3, 4, 5, 6, 7].map(
        (c) => `g${g}c${c}/${carries(c, i) ? "item" : "other"}:1`,
      );
      tasks.replaceMarkers(idOf(g, i), markers, "crewmate");
    }
    r.links.forEach((to, from) => {
      if (to !== null)
        tasks.graph.insertLink(idOf(g, from), idOf(g, to), "replaced-by", "firstmate", 1);
    });
    r.states.forEach((state, i) => {
      if (state !== "open")
        tasks.close(idOf(g, i), {
          status: state,
          reason: state === "done" ? "superseded" : "cancelled",
          actor: "firstmate",
        });
    });
  }
  return tasks;
}

describe("a marker finds a task through replaced-by chains", () => {
  it("finds exactly the tasks the rule names, with each marker's origin, in every record of three tasks", () => {
    const tasks = build();
    let checked = 0;
    for (let g = 0; g < 729; g++) {
      const r = record(g);
      const ids = [0, 1, 2].map((i) => idOf(g, i));
      const keys = ids.map((id) => tasks.get(id)?.key as string);
      for (let c = 0; c < 8; c++) {
        const marker = `g${g}c${c}/item:1`;
        for (const match of [{ marker }, { prefix: `g${g}c${c}/item:` }] as MarkerMatch[]) {
          const input =
            "marker" in match ? { marker: match.marker } : { marker_prefix: match.prefix };
          const all = tasks.select({ ...input, limit: 100, skip: 0 }).ids;
          const live = tasks.select({ ...input, status: "live", limit: 100, skip: 0 }).ids;
          const expectAll = ids.filter((_, t) => expectedOrigins(r, c, t).length > 0);
          const label = JSON.stringify({ r, c, match });
          expect([...all].sort(), label).toEqual(expectAll);
          expect([...live].sort(), label).toEqual(
            expectAll.filter((id) => r.states[ids.indexOf(id)] === "open"),
          );
          const found = tasks.markersFinding(all, match);
          for (const id of all) {
            const t = ids.indexOf(id);
            const want = expectedOrigins(r, c, t).map((o) =>
              o === t ? { marker } : { marker, from: keys[o] },
            );
            expect([...(found.get(id) ?? [])].sort(byOrigin), label).toEqual(want.sort(byOrigin));
          }
          checked += 1;
        }
      }
    }
    // 27 state triples x 27 link triples x 8 carrying sets x 2 finds.
    expect(checked).toBe(27 * 27 * 8 * 2);
  }, 300_000);
});
