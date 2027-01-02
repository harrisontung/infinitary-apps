import { CLOUD_NAMES, CLOUD_PROVIDERS } from "@shared/cloudSandboxes";
import type { CenterCue, CrewedWait } from "@shared/dependencyVisual";
import { type DeviceView, deviceConnecting, deviceRunsWork } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type { Slot } from "@shared/modelSlots";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { HERE } from "../../../../shared/deviceNames";
import { Spring } from "../face";
import type { MeteorFrame } from "../meteors";
import type { SupernovaFrame } from "../supernova";
import type { WarpFrame } from "../warp";
import { type Program, programShare } from "./constellation";
import {
  CLOUD_GROUP,
  type CrewGroupingInput,
  cloudGroupOf,
  type GroupPlan,
  groupOf,
  groupPlanOf,
  HOME_GROUP,
  PROJECT_GROUP,
  providerGroup,
} from "./crewGroups";
import {
  type CrewMove,
  type CrewMoveSaid,
  CrewMoves,
  isSecondSeat,
  seatedIn,
  seatOf,
} from "./crewMoves";
import { hopOf, type MoveGroup, unitToward } from "./crewMoveWires";
import {
  type CrewmateFrame,
  CrewOrbit,
  type CrewStatus,
  type CrewWait,
  type Cue,
  type DependencyLink,
  type LeaveMode,
  type MoveFrame,
  type OrbitFrame,
  type PacketDirection,
} from "./orbit";
import { formationRadius } from "./orbitalPlanes";

export const HOME_COMPUTER = HOME_GROUP;
export const COMPUTERS_PER_PAGE = 6;

/**
 * The multi-computer stage the captain chose on the FI3-1519 plan: every
 * other computer's crew form the home formation at a share of its size, in
 * two wings left and right of the home formation beyond its edge plus a
 * gap, stacked within a wing; the whole scene shrinks only when the room
 * the open side panels leave is narrower than it, or the window shorter
 * (docs/crew-orbits.md, "Multiple work computers" and "The room the panels
 * leave").
 */
export const CLUSTER_LAYOUT = {
  /** Clear air between the home formation's edge and a cluster's, px. */
  gapPx: 40,
  /** A remote cluster's orbits, as a share of home's. */
  sizeShare: 0.5,
  /** A cluster crewmate's glyph, px, before the depth cue... */
  crewGlyphPx: 23,
  /** ...and once the cluster holds more crew than `crowdedCrew`. */
  crowdedGlyphPx: 18,
  crowdedCrew: 12,
  /** Half a glyph beyond the outer orbit: where a formation's edge is, px. */
  glyphPx: 13,
  /** A cluster's name sits this far under its edge, px. */
  labelPx: 20,
  /** Room for that name between stacked clusters, on top of the gap, px. */
  stackPx: 22,
  /** Clear air the scene keeps from the room's sides, px... */
  sideMarginPx: 24,
  /** ...and from the top bar and the input, px. */
  endMarginPx: 44,
  /** The scene never shrinks below this share of its size. */
  minFit: 0.3,
} as const;

/**
 * One group of crew on the stage: a computer's, or while grouping by project
 * a project's (./crewGroups.ts), whose id starts `project:`.
 */
export type ComputerCluster = {
  id: string;
  name: string;
  reachable: boolean;
  /**
   * Why a computer not in reach is away, when the device list says: its
   * update is being followed, or its connection is being made. Absent, it is
   * out of reach (`awayWord`, docs/devices.md "Updating").
   */
  away?: "updating" | "connecting";
  /** The cluster's center, px from the Firstmate's center, screen axes. */
  x: number;
  y: number;
  labelY: number;
  /** The cluster's outer orbit as painted, px. */
  radius: number;
};

/** How far past the scene's side a move to or from another page's group sets off, px. */
const OFF_PAGE_PX = 60;

/** Where a cluster is headed, and its springs that carry it there. */
type Seat = { x: Spring; y: Spring; radius: number };
type LocalOrbit = {
  model: CrewOrbit;
  time: number;
  last: number;
  frozen?: OrbitFrame;
  frozenCenter?: { x: number; y: number };
  lastCenter?: { x: number; y: number };
  lastFrame?: OrbitFrame;
};

/** The original orbit always owns home. Remote computers add independent
 * adaptive orbits without changing home's geometry or lifecycle. */
export class ComputerOrbits extends CrewOrbit {
  private devices: readonly DeviceView[] = [];
  private placement = new Map<string, string | null>();
  /** The cloud sandbox provider's group each crewmate in one works in (`setPlacement`). */
  private clouds = new Map<string, string>();
  /** Each task's project as its own change says, ahead of the board (`setProject`). */
  private projectIds = new Map<string, string>();
  private locals = new Map<string, LocalOrbit>();
  private seats = new Map<string, Seat>();
  private clock: number;
  private pageIndex = 0;
  private positions = new Map<string, ComputerCluster>();
  private homeName: string = HERE.This;
  private clusterCues: Cue[] = [];
  private owners = new Map<string, string>();
  /** The crew the board has named a project for while grouping by project (`groupOf`). */
  private named = new Set<string>();
  private tiers = new Map<string, Slot | undefined>();
  private reviewEdges = new Map<string, string>();
  private waits: readonly CrewedWait[] = [];
  /** The board's programs, and the computers each is drawn on. */
  private programList: readonly Program[] = [];
  private programAt = new Map<string, readonly string[]>();
  /** Grouping by project or not at all, when Appearance asks for it (./crewGroups.ts); null groups by computer. */
  private grouping: CrewGroupingInput | null = null;
  /** The board's own reading, which alone says a closing crewmate's row has gone (`groupOf`). */
  private boardProjectOf: CrewGroupingInput["projectOf"] = () => undefined;
  private plan: GroupPlan | null = null;
  private rosterKey = "";
  /** The projects the crew web places the crew by (`setProjectOf`), before a task's own word. */
  private webProjects: ReadonlyMap<string, string> = new Map();
  private sharedProjects: ReadonlyMap<string, string> = new Map();
  /** Each crewmate's move as its record names it, its ends computers or sandbox providers (`setMove`). */
  private saidMoves = new Map<string, CrewMoveSaid>();
  private moves = new CrewMoves();
  /** The group each crossing crewmate's second seat is in: the one its record does not name. */
  private secondSeats = new Map<string, string>();
  constructor(now: number, random: () => number = Math.random) {
    super(now, undefined, random, "adaptive");
    this.clock = now;
  }
  get multiple(): boolean {
    return this.computers().length > 1 && this.present().every((id) => this.placement.has(id));
  }
  /** Whether the crew sit by project now: chosen, and the board names its projects. */
  get byProject(): boolean {
    return this.plan !== null && !this.plan.none;
  }
  /**
   * Group the crew by project or not at all, or by computer with null. Each
   * crewmate whose group changes moves at once, as a late placement does
   * (`relocate`).
   */
  setGrouping(grouping: CrewGroupingInput | null): void {
    this.boardProjectOf = grouping?.projectOf ?? (() => undefined);
    // A task's change is committed before the board that names its project is
    // pushed, so its word on the project is the newer one.
    this.grouping = grouping && {
      ...grouping,
      projectOf: (id) => this.projectIds.get(id) ?? grouping.projectOf(id),
    };
    this.regroup();
  }
  /**
   * A task's project, from its own change: a starting crewmate takes its
   * project's group from its first frame instead of its computer's until the
   * board arrives.
   */
  setProject(id: string, projectId: string): void {
    if (this.projectIds.get(id) === projectId) return;
    this.projectIds.set(id, projectId);
    this.shareProjects();
    if (this.grouping && this.present().includes(id)) this.regroup();
  }
  /** Each crewmate's project for the crew web, at home and in every cluster. */
  override setProjectOf(projects: ReadonlyMap<string, string>): void {
    this.webProjects = projects;
    this.shareProjects();
  }
  private shareProjects(): void {
    // A task's own change names its project ahead of the board, as for grouping.
    this.sharedProjects = new Map([...this.webProjects, ...this.projectIds]);
    super.setProjectOf(this.sharedProjects);
    for (const local of this.locals.values()) local.model.setProjectOf(this.sharedProjects);
  }
  get page(): number {
    return this.pageIndex;
  }
  get pages(): number {
    return Math.max(1, Math.ceil((this.computers().length - 1) / (COMPUTERS_PER_PAGE - 1)));
  }
  setPage(page: number): void {
    const next = Math.max(0, Math.min(this.pages - 1, page));
    if (next === this.pageIndex) return;
    this.pageIndex = next;
    this.bump();
  }
  configure(devices: readonly DeviceView[], homeName: string = HERE.This): void {
    this.homeName = homeName;
    this.devices = devices;
    this.regroup();
  }
  /**
   * Where a crewmate works, as its record says: its computer, null for the
   * first mate's own, and the provider of its cloud sandbox, null for none.
   * An absent `provider` says nothing new of it. Both are taken in one move,
   * so a crewmate that changes from one to the other never stops at home.
   */
  setPlacement(id: string, deviceId: string | null, provider?: string | null): void {
    const cloud = provider === undefined ? this.clouds.get(id) : cloudGroupOf(provider);
    if (this.placement.get(id) === deviceId && this.clouds.get(id) === cloud) return;
    const before = this.groupOf(id);
    this.placement.set(id, deviceId);
    if (cloud) this.clouds.set(id, cloud);
    else this.clouds.delete(id);
    this.plan = this.planFor(this.present());
    this.readMove(id, false);
    for (const each of this.present()) this.relocate(each);
    this.settleSecondSeats();
    const after = this.groupOf(id);
    this.routeDependencies();
    if (before !== after) this.routePrograms(this.clock);
    this.bump();
  }
  /**
   * The move its record names, null for none (docs/crew-orbits.md, "A task
   * that moves between computers"). `opened` takes one that stood before the
   * stage looked as it stands. Its landing is `setPlacement`'s own.
   */
  setMove(id: string, said: CrewMoveSaid | null, opened = false): void {
    const was = this.saidMoves.get(id);
    if (was?.from === said?.from && was?.to === said?.to && was?.state === said?.state) return;
    if (said) this.saidMoves.set(id, said);
    else this.saidMoves.delete(id);
    this.readMove(id, opened);
    this.settleSecondSeats();
    this.bump();
  }
  /** Only grouping by computer draws a move: nobody changes groups for one in the others. */
  private readMove(id: string, opened: boolean): void {
    if (this.plan) return;
    const said = this.saidMoves.get(id);
    const from = said && this.groupAt(said.from);
    const to = said && this.groupAt(said.to);
    const move = said && from && to ? { from, to, state: said.state } : null;
    if (move || this.moves.of(id))
      this.moves.record(id, this.computerOf(id), move, this.clock, opened);
  }
  /** The group of a move's end: none for a computer or provider this window does not know. */
  private groupAt(end: string): string | undefined {
    if (end.startsWith(CLOUD_GROUP)) return cloudGroupOf(end.slice(CLOUD_GROUP.length));
    if (end === RUNS_ON_THIS_MAC) return HOME_COMPUTER;
    const device = this.devices.find((d) => d.id === end);
    return device && (device.onThisMac ? HOME_COMPUTER : device.id);
  }
  /** Opens the seat each crossing crewmate holds in its other group, and closes those no move holds. */
  private settleSecondSeats(): void {
    for (const [id, group] of this.secondSeats) {
      if (this.moves.otherSeat(id) === group) continue;
      this.secondSeats.delete(id);
      this.thaw(group);
      this.orbitAt(group)?.discard(seatOf(id));
    }
    for (const { id } of this.moves.all()) {
      const group = this.moves.otherSeat(id);
      if (!group || this.secondSeats.has(id) || !this.owners.has(id)) continue;
      this.secondSeats.set(id, group);
      if (group !== HOME_COMPUTER) this.local(group);
      this.thaw(group);
      this.orbitAt(group)?.spawn(
        seatOf(id),
        "idle",
        this.localTime(group),
        true,
        this.tiers.get(id),
      );
    }
  }
  /** The orbit of one group, as the crew in it are held: home's is this one's own. */
  private orbitAt(
    group: string | undefined,
  ):
    | Pick<
        CrewOrbit,
        | "spawn"
        | "discard"
        | "rename"
        | "turnOf"
        | "setTurn"
        | "statusOf"
        | "setStatus"
        | "waitOf"
        | "setWait"
        | "setTier"
        | "phaseOf"
      >
    | undefined {
    if (group !== HOME_COMPUTER) return this.locals.get(group ?? "")?.model;
    return {
      spawn: (...args) => super.spawn(...args),
      discard: (id) => super.discard(id),
      rename: (id, as) => super.rename(id, as),
      turnOf: (id) => super.turnOf(id),
      setTurn: (id, turn) => super.setTurn(id, turn),
      statusOf: (id) => super.statusOf(id),
      setStatus: (id, status) => super.setStatus(id, status),
      waitOf: (id) => super.waitOf(id),
      setWait: (id, wait) => super.setWait(id, wait),
      setTier: (id, tier) => super.setTier(id, tier),
      phaseOf: (id) => super.phaseOf(id),
    };
  }
  /** A group out of reach shows its last picture until its crew change. */
  private thaw(group: string | undefined): void {
    const local = this.locals.get(group ?? "");
    if (!local) return;
    delete local.frozen;
    delete local.lastFrame;
  }
  isHome(id: string): boolean {
    return this.groupOf(id) === HOME_COMPUTER;
  }
  override present(): string[] {
    const held = [
      ...super.present(),
      ...Array.from(this.locals.values()).flatMap((local) => local.model.present()),
    ];
    return this.secondSeats.size > 0 ? held.filter((id) => !isSecondSeat(id)) : held;
  }
  override has(id: string): boolean {
    return super.has(id) || Array.from(this.locals.values()).some((local) => local.model.has(id));
  }
  override statusOf(id: string): CrewStatus | undefined {
    return this.isHome(id)
      ? super.statusOf(id)
      : this.locals.get(this.groupOf(id))?.model.statusOf(id);
  }
  /**
   * A crewmate's placement arrived after its spawn, or changed: it leaves
   * the orbit it was on at once - no departure, no snap of the others - and
   * takes its place on the right one, still as a spark if it was one. One
   * whose move lands keeps the seat it leaves until its wires are across,
   * and takes the seat that was open for it.
   */
  private relocate(id: string): void {
    const after = this.groupOf(id);
    const before = this.owners.get(id);
    if (before === after) return;
    const source = this.orbitAt(before);
    const status = source?.statusOf(id) ?? "idle";
    const wait = source?.waitOf(id) ?? null;
    const settled = source?.phaseOf(id) !== "spawning";
    const turn = source?.turnOf(id);
    const seat = seatOf(id);
    const open = this.secondSeats.get(id) === after;
    const keeps = before !== undefined && this.moves.otherSeat(id) === before;
    if (keeps) {
      source?.rename(id, seat);
      source?.setStatus(seat, "idle");
      source?.setWait(seat, null);
      this.secondSeats.set(id, before);
    } else {
      source?.discard(id);
      if (open) this.secondSeats.delete(id);
    }
    this.thaw(before);
    this.owners.set(id, after);
    if (after !== HOME_COMPUTER) this.local(after);
    this.thaw(after);
    const next = this.orbitAt(after);
    if (open) {
      next?.rename(seat, id);
      next?.setStatus(id, status);
      next?.setWait(id, wait);
      next?.setTier(id, this.tiers.get(id));
    } else next?.spawn(id, status, this.localTime(after), settled, this.tiers.get(id), wait);
    // Both halves are one crewmate, so it goes on turning as it turned.
    if (turn && (open || keeps)) next?.setTurn(id, turn);
  }

  /** Where a crewmate works: another computer's id, its cloud sandbox provider's group, or home. */
  computerOf(id: string): string {
    const placed = this.placement.get(id);
    if (!placed || this.devices.some((d) => d.id === placed && d.onThisMac))
      return this.clouds.get(id) ?? HOME_COMPUTER;
    return placed;
  }
  /**
   * The group a crewmate sits in: its computer's, while grouping by project
   * its project's, or with no grouping the first mate's ring, unless its
   * computer is away (./crewGroups.ts).
   * Every seat, route and name reads this; reach reads `computerOf`.
   */
  groupOf(id: string): string {
    if (!this.plan || !this.grouping) return this.computerOf(id);
    const crew = this.groupCrew(id);
    if (this.plan.none) return groupOf(this.plan, this.grouping, crew);
    // A closing task's board row goes before its fall home starts, so a
    // crewmate the board named once and stops naming keeps the group it sits
    // in, the first mate's ring included, and falls home from there instead of
    // jumping to its computer's group. One never named yet takes its
    // computer's group until its row arrives.
    const owner = this.owners.get(id);
    if (this.grouping.projectOf(id) !== undefined) this.named.add(id);
    if (
      this.boardProjectOf(id) === undefined &&
      !crew.away &&
      owner !== undefined &&
      this.named.has(id)
    )
      return owner;
    return groupOf(this.plan, this.grouping, crew);
  }
  /** Whether a computer is away: out of reach, updating, connecting or removed. */
  private away(computer: string): boolean {
    // The first mate's computer reports what a sandbox does, so its crew are as near as that computer's own.
    if (computer === HOME_COMPUTER || computer.startsWith(CLOUD_GROUP)) return false;
    return this.devices.find((d) => d.id === computer)?.inReach !== true;
  }
  private groupCrew(id: string): { id: string; computer: string; away: boolean } {
    const computer = this.computerOf(id);
    return { id, computer, away: this.away(computer) };
  }
  private planFor(ids: readonly string[]): GroupPlan | null {
    return groupPlanOf(
      this.grouping,
      ids.map((id) => this.groupCrew(id)),
    );
  }
  /**
   * Settles the plan for the roster as it stands and moves each crewmate
   * whose group changed: a new project's crew, the middle project's change,
   * a computer leaving or regaining reach.
   */
  private regroup(): void {
    const ids = this.present();
    this.rosterKey = ids.join();
    this.plan = this.planFor(ids);
    if (this.plan) {
      // Every one, a crewmate's not on the stage yet too: only grouping by computer draws a move.
      this.moves.clear();
      this.settleSecondSeats();
    } else for (const id of this.saidMoves.keys()) this.readMove(id, true);
    for (const id of ids) this.relocate(id);
    this.settleSecondSeats();
    this.routeDependencies();
    this.routePrograms(this.clock);
    this.pageIndex = Math.min(this.pageIndex, this.pages - 1);
    this.bump();
  }
  /** The groups on the stage, the first mate's first: by computer, or by project (`groupOf`). */
  private computers(): Array<Pick<ComputerCluster, "id" | "name" | "reachable" | "away">> {
    if (this.plan) {
      // A computer keeps its group while it holds crew: away ones, and ones
      // whose project the board does not name yet.
      const held = this.machines().filter((computer) =>
        this.present().some((id) => this.groupOf(id) === computer.id),
      );
      // A project group whose last crewmate is leaving stays listed, so its
      // orbit keeps stepping until the fall home's cue reaches the first mate.
      const listed = new Set(this.plan.groups.map((group) => group.id));
      for (const [id, group] of this.owners)
        if (group.startsWith(PROJECT_GROUP) && this.locals.get(group)?.model.has(id))
          listed.add(group);
      const groups = (this.grouping?.projects ?? [])
        .filter((project) => listed.has(PROJECT_GROUP + project.id))
        .map((project) => ({ id: PROJECT_GROUP + project.id, name: project.name }));
      // The first mate's ring holds crew from every computer now, so it takes
      // the name of the middle project sitting there, or none (the captain's
      // answer on the review of INF-6955's build); with no grouping it has no
      // middle project, so no name.
      const projectOf = this.grouping?.projectOf;
      const seated = this.present().some(
        (id) => this.groupOf(id) === HOME_COMPUTER && projectOf?.(id) === this.plan?.middle,
      );
      const middle = seated
        ? this.grouping?.projects.find((project) => project.id === this.plan?.middle)
        : undefined;
      return [
        { id: HOME_COMPUTER, name: middle?.name ?? "", reachable: true },
        ...groups.map((group) => ({ ...group, reachable: true })),
        ...held,
        ...this.providers(),
      ];
    }
    return [
      { id: HOME_COMPUTER, name: this.homeName, reachable: true },
      ...this.machines(),
      ...this.providers(),
    ];
  }
  /**
   * The cloud sandbox providers with crew in their group, in the order
   * Settings lists them. One whose last crewmate is leaving stays listed, as
   * a project group does, so its fall home's cue reaches the first mate.
   */
  private providers(): Array<Pick<ComputerCluster, "id" | "name" | "reachable" | "away">> {
    const held = new Set<string>();
    for (const [id, group] of this.owners)
      if (group.startsWith(CLOUD_GROUP) && this.locals.get(group)?.model.has(id)) held.add(group);
    for (const group of this.secondSeats.values()) held.add(group);
    return CLOUD_PROVIDERS.filter((provider) => held.has(providerGroup(provider))).map(
      (provider) => ({ id: providerGroup(provider), name: CLOUD_NAMES[provider], reachable: true }),
    );
  }
  /** The other computers, in pairing order, and any removed one whose crew are still here. */
  private machines(): Array<Pick<ComputerCluster, "id" | "name" | "reachable" | "away">> {
    const list = this.devices
      .filter((d) => deviceRunsWork(d.kind) && !d.onThisMac)
      .slice()
      .sort((a, b) => a.pairedAt - b.pairedAt || a.id.localeCompare(b.id))
      .map((d) => ({
        id: d.id,
        name: d.name,
        reachable: d.inReach === true,
        ...(d.inReach !== true && d.updating
          ? { away: "updating" as const }
          : deviceConnecting(d)
            ? { away: "connecting" as const }
            : {}),
      }));
    // A removed computer's still-active last-known crew retain their identity.
    for (const computer of [
      ...this.present().map((id) => this.computerOf(id)),
      ...this.secondSeats.values(),
    ]) {
      if (
        computer !== HOME_COMPUTER &&
        !computer.startsWith(CLOUD_GROUP) &&
        !list.some((d) => d.id === computer)
      )
        list.push({ id: computer, name: m.crewUnavailableComputer(), reachable: false });
    }
    return list;
  }
  /** The other groups on this page, in order. */
  private pagePeers(): Array<Pick<ComputerCluster, "id" | "name" | "reachable" | "away">> {
    return this.computers().slice(1 + this.pageIndex * 5, 1 + (this.pageIndex + 1) * 5);
  }
  /** The group of every seat taken on the stage: each crewmate's, and a crossing one's second. */
  private seatedGroups(): string[] {
    return [...this.present().map((id) => this.groupOf(id)), ...this.secondSeats.values()];
  }
  /**
   * Where each crewed computer on the page is headed: the wings. The first
   * sits right of the home formation, the second left, then they stack top
   * to bottom within a wing; a computer with no crew keeps no seat. Every
   * seat clears the home formation's edge by the gap, and a wing's seats
   * stand as far out as its widest cluster needs. `opening` counts one more
   * group as crewed: where it would open.
   */
  private targets(opening?: string): Map<string, { x: number; y: number; radius: number }> {
    const crewed = new Map<string, number>();
    for (const computer of this.seatedGroups()) {
      crewed.set(computer, (crewed.get(computer) ?? 0) + 1);
    }
    if (opening && !crewed.has(opening)) crewed.set(opening, 1);
    const homeEdge = formationRadius(crewed.get(HOME_COMPUTER) ?? 0) + CLUSTER_LAYOUT.glyphPx;
    const radiusOf = (id: string) =>
      formationRadius(crewed.get(id) ?? 0) * CLUSTER_LAYOUT.sizeShare;
    const seated = this.pagePeers().filter((peer) => (crewed.get(peer.id) ?? 0) > 0);
    const targets = new Map<string, { x: number; y: number; radius: number }>();
    const wing = (list: typeof seated, side: 1 | -1) => {
      if (list.length === 0) return;
      const widest = Math.max(...list.map((peer) => radiusOf(peer.id)));
      const step = 2 * widest + CLUSTER_LAYOUT.gapPx + CLUSTER_LAYOUT.stackPx;
      const x = side * (homeEdge + CLUSTER_LAYOUT.gapPx + widest);
      list.forEach((peer, j) => {
        targets.set(peer.id, {
          x,
          y: (j - (list.length - 1) / 2) * step,
          radius: radiusOf(peer.id),
        });
      });
    };
    wing(
      seated.filter((_, i) => i % 2 === 0),
      1,
    );
    wing(
      seated.filter((_, i) => i % 2 === 1),
      -1,
    );
    return targets;
  }
  /**
   * The seats as they stand: each glides to its target on a spring when the
   * formations around it grow or shrink, and a new one appears in place.
   */
  private settleSeats(dt: number, settled: boolean): void {
    const targets = this.targets();
    for (const id of this.seats.keys()) if (!targets.has(id)) this.seats.delete(id);
    for (const [id, target] of targets) {
      let seat = this.seats.get(id);
      if (!seat) {
        seat = {
          x: new Spring(target.x, 0.7, 1),
          y: new Spring(target.y, 0.7, 1),
          radius: target.radius,
        };
        this.seats.set(id, seat);
      }
      seat.radius = target.radius;
      if (settled || dt === 0) {
        if (settled) {
          seat.x.x = target.x;
          seat.y.x = target.y;
          seat.x.v = 0;
          seat.y.v = 0;
        }
        continue;
      }
      seat.x.step(target.x, dt);
      seat.y.step(target.y, dt);
    }
  }
  clusters(): ComputerCluster[] {
    if (!this.multiple) return [];
    if (this.seats.size === 0) this.settleSeats(0, false);
    const [home, ...peers] = this.computers();
    const out: ComputerCluster[] = [];
    if (home) {
      const radius = formationRadius(super.present().length);
      out.push({ ...home, x: 0, y: 0, labelY: 224, radius });
    }
    for (const peer of peers) {
      const seat = this.seats.get(peer.id);
      if (!seat) continue;
      const x = seat.x.x;
      const y = seat.y.x;
      out.push({
        ...peer,
        x,
        y,
        labelY: y + seat.radius + CLUSTER_LAYOUT.labelPx,
        radius: seat.radius,
      });
    }
    return out;
  }
  /** The clusters that show their name: only those with crew on this page
   * and a name, and none while home's are the only crew. */
  labeled(): ComputerCluster[] {
    // Read as the roster changes, before the next frame would seat a group that just got its first crewmate.
    this.settleSeats(0, false);
    const crewed = new Set(this.seatedGroups());
    const named = this.clusters().filter((cluster) => crewed.has(cluster.id) && cluster.name);
    return named.some((cluster) => cluster.id !== HOME_COMPUTER) ? named : [];
  }
  /**
   * How far the scene reaches from the Firstmate's center, px, with the
   * clear air it keeps: the view fits the scene to the window's height from
   * it; the width comes from the room the panels leave (./sceneFrame.ts).
   */
  private sceneNeed(clusters: readonly ComputerCluster[]): {
    halfWidth: number;
    halfHeight: number;
  } {
    let halfWidth = 1;
    let halfHeight = 1;
    for (const cluster of clusters) {
      if (cluster.id === HOME_COMPUTER) continue;
      halfWidth = Math.max(
        halfWidth,
        Math.abs(cluster.x) + cluster.radius + CLUSTER_LAYOUT.sideMarginPx,
      );
      halfHeight = Math.max(
        halfHeight,
        Math.abs(cluster.y) + cluster.radius + CLUSTER_LAYOUT.endMarginPx,
      );
    }
    return { halfWidth, halfHeight };
  }
  private localTime(id: string): number {
    return this.locals.get(id)?.time ?? this.clock;
  }
  private local(id: string): LocalOrbit {
    const found = this.locals.get(id);
    if (found) return found;
    const local: LocalOrbit = {
      time: this.clock,
      last: this.clock,
      model: new CrewOrbit(
        this.clock,
        undefined,
        () => 0.5,
        "adaptive",
        // The home formation at a share of its size, around the cluster's
        // seat. Sparks, falls home and packets fly in screen space to the
        // ONE Firstmate (orbit.ts), never to an invisible remote character.
        (point) => {
          const cluster = this.positions.get(id);
          return {
            x: point.x * CLUSTER_LAYOUT.sizeShare + (cluster?.x ?? 0),
            y: point.y * CLUSTER_LAYOUT.sizeShare + (cluster?.y ?? 0),
            depth: point.depth,
          };
        },
      ),
    };
    local.model.subscribe(() => this.bump());
    this.locals.set(id, local);
    for (const [reviewer, builder] of this.reviewEdges) local.model.setReview(reviewer, builder);
    local.model.setCaptainWaits(this.captainIds);
    local.model.setPinned(this.pinnedIds);
    local.model.setProjectOf(this.sharedProjects);
    this.routeDependencies();
    return local;
  }
  private pendingDependencies: CenterCue[] = [];
  /** Split the board's waits onto the orbit that actually holds each crewmate. */
  override setDependencies(cues: readonly CenterCue[]): void {
    this.pendingDependencies = [...cues];
    this.routeDependencies();
  }
  /** Every wait between two crewmates; the ones that cross computers draw an arrow across the stage. */
  setWaits(waits: readonly CrewedWait[]): void {
    const key = (list: readonly CrewedWait[]) =>
      list.map((wait) => `${wait.waiterId}>${wait.blockerId}`).join();
    if (key(waits) === key(this.waits)) return;
    this.waits = [...waits];
    this.bump();
  }
  /**
   * The arrows between crewmates on different computers (captain, INF-556):
   * a wait in the quiet gray and a review in the working ember, with the
   * same reach. Nobody moves for them: each computer's orbit circles only
   * its own crew. A builder's merge hold on its own reviewer draws nothing,
   * as on one computer, and an end not on the stage draws nothing.
   */
  private acrossLinks(crew: OrbitFrame["crew"]): DependencyLink[] {
    const shown = new Set(crew.filter((c) => c.phase === "orbiting").map((c) => c.id));
    const across = (from: string, to: string) =>
      shown.has(from) && shown.has(to) && this.groupOf(from) !== this.groupOf(to);
    const links: DependencyLink[] = [];
    for (const [reviewer, builder] of this.reviewEdges)
      if (across(reviewer, builder))
        links.push({ fromId: reviewer, toId: builder, kind: "review" });
    for (const { waiterId, blockerId } of this.waits) {
      if (this.reviewEdges.get(blockerId) === waiterId) continue;
      if (this.reviewEdges.get(waiterId) === blockerId) continue;
      if (across(waiterId, blockerId))
        links.push({ fromId: waiterId, toId: blockerId, kind: "wait" });
    }
    return links;
  }
  /**
   * A program draws a copy of its ring in the group of each computer that
   * runs its parts, each copy with the crewmates running there (INF-1037,
   * the captain's choice A), so every crewmate stays where its work runs.
   * With none running, between stages, its rings stay where they were drawn
   * while those groups hold crew, or one at home: a computer or a cloud
   * sandbox provider without crew has no seat on the stage.
   */
  override setPrograms(list: readonly Program[], now: number): void {
    this.programList = [...list];
    this.routePrograms(now);
  }
  private routePrograms(now: number): void {
    const byComputer = new Map<string, Program[]>();
    const placed = new Map<string, readonly string[]>();
    const crewed = new Set(this.present().map((id) => this.groupOf(id)));
    for (const program of this.programList) {
      const running = program.parts.filter((part) => part.state === "live");
      const live = [...new Set(running.map((part) => this.groupOf(part.id)))];
      const before = this.programAt.get(program.id);
      const kept = (before ?? []).filter(
        (group) => group === HOME_COMPUTER || group.startsWith(PROJECT_GROUP) || crewed.has(group),
      );
      const at = live.length > 0 ? live : kept.length > 0 ? kept : [HOME_COMPUTER];
      // A closed program whose fold has ended there moves nowhere: it folds once.
      const moved =
        live.length === 0 &&
        kept.length === 0 &&
        (before ?? []).some((group) => this.locals.get(group)?.model.holdsProgram(program.id));
      placed.set(program.id, at);
      for (const computer of at) {
        const parts = program.parts.filter(
          (part) => part.state !== "live" || this.groupOf(part.id) === computer,
        );
        const list = byComputer.get(computer) ?? [];
        // Each copy's gem counts the whole program's parts.
        list.push({ ...program, parts, share: programShare(program), moved });
        byComputer.set(computer, list);
      }
    }
    this.programAt = placed;
    super.setPrograms(byComputer.get(HOME_COMPUTER) ?? [], now);
    for (const id of byComputer.keys()) if (id !== HOME_COMPUTER) this.local(id);
    for (const [id, local] of this.locals)
      local.model.setPrograms(byComputer.get(id) ?? [], local.time);
  }
  private routeDependencies(): void {
    const byComputer = new Map<string, CenterCue[]>();
    for (const cue of this.pendingDependencies) {
      const computer = this.groupOf(cue.waiterId);
      const list = byComputer.get(computer) ?? [];
      list.push(cue);
      byComputer.set(computer, list);
    }
    super.setDependencies(byComputer.get(HOME_COMPUTER) ?? []);
    for (const [id, local] of this.locals) local.model.setDependencies(byComputer.get(id) ?? []);
  }
  override spawn(
    id: string,
    status: CrewStatus,
    now: number,
    settled = false,
    tier?: Slot,
    wait: CrewWait = null,
  ): void {
    // One leaving counts as new: it arrives anew (CrewOrbit.spawn).
    const existed = this.present().includes(id);
    const computer = this.groupOf(id);
    this.owners.set(id, computer);
    if (!existed) this.tiers.set(id, tier);
    if (computer === HOME_COMPUTER) {
      super.spawn(id, status, now, settled, tier, wait);
      return;
    }
    const local = this.local(computer);
    if (!existed) {
      delete local.frozen;
      delete local.lastFrame;
    }
    local.model.spawn(id, status, local.time, settled, tier, wait);
  }
  override setStatus(id: string, status: CrewStatus): void {
    if (this.isHome(id)) super.setStatus(id, status);
    else this.local(this.groupOf(id)).model.setStatus(id, status);
  }
  private captainIds: string[] = [];
  /** Every orbit hears the whole set; each paints only the crew it holds. */
  override setCaptainWaits(ids: Iterable<string>): void {
    this.captainIds = [...ids];
    super.setCaptainWaits(this.captainIds);
    for (const local of this.locals.values()) local.model.setCaptainWaits(this.captainIds);
  }
  private pinnedIds: string[] = [];
  /** Every orbit hears the whole list; each hangs only the crew it holds, as its own constellation. */
  override setPinned(ids: Iterable<string>): void {
    this.pinnedIds = [...ids];
    super.setPinned(this.pinnedIds);
    for (const local of this.locals.values()) local.model.setPinned(this.pinnedIds);
  }
  override setWait(id: string, wait: CrewWait): void {
    if (this.isHome(id)) super.setWait(id, wait);
    else this.local(this.groupOf(id)).model.setWait(id, wait);
  }
  override setTier(id: string, tier: Slot | undefined): void {
    this.tiers.set(id, tier);
    if (this.isHome(id)) super.setTier(id, tier);
    else this.local(this.groupOf(id)).model.setTier(id, tier);
  }
  override setReview(reviewer: string, builder: string | null): void {
    super.setReview(reviewer, builder);
    if (builder) this.reviewEdges.set(reviewer, builder);
    else this.reviewEdges.delete(reviewer);
    for (const local of this.locals.values()) local.model.setReview(reviewer, builder);
  }
  override signal(id: string, direction: PacketDirection, now: number): void {
    if (this.isHome(id)) {
      super.signal(id, direction, now);
      return;
    }
    const computer = this.groupOf(id);
    this.local(computer).model.signal(id, direction, this.localTime(computer));
  }
  override nudge(id: string, now: number): void {
    if (this.isHome(id)) {
      super.nudge(id, now);
      return;
    }
    const computer = this.groupOf(id);
    this.local(computer).model.nudge(id, this.localTime(computer));
  }
  override flicker(id: string, strength: number, now: number): void {
    if (this.isHome(id)) {
      super.flicker(id, strength, now);
      return;
    }
    const computer = this.groupOf(id);
    this.local(computer).model.flicker(id, strength, this.localTime(computer));
  }
  override leave(id: string, mode: LeaveMode, now: number): void {
    this.saidMoves.delete(id);
    if (this.moves.of(id)) {
      this.moves.forget(id);
      this.settleSecondSeats();
    }
    if (this.isHome(id)) {
      super.leave(id, mode, now);
      return;
    }
    const computer = this.groupOf(id);
    const local = this.local(computer);
    delete local.frozen;
    delete local.lastFrame;
    local.model.leave(id, mode, this.localTime(computer));
  }
  override settleBootRoster(now: number): void {
    super.settleBootRoster(now);
    for (const local of this.locals.values()) local.model.settleBootRoster(local.time);
  }
  override takeCues(): Cue[] {
    const legacy = super.takeCues();
    const cues = [...legacy, ...this.clusterCues];
    this.clusterCues = [];
    return cues;
  }
  override update(
    now: number,
    settled = false,
    rush = 0,
    warp: WarpFrame | null = null,
    supernova: SupernovaFrame | null = null,
    meteors: MeteorFrame | null = null,
  ): OrbitFrame {
    const dt = Math.min(Math.max(0, now - this.clock) / 1000, 0.05);
    this.clock = now;
    if (this.moves.size > 0) {
      this.moves.step(now, settled, dt * 1000);
      this.settleSecondSeats();
    }
    // A crewmate arriving or gone can change the middle project, and with it others' groups, and the last one gone
    // takes its group off the stage from under a program's ring. Read here, not in `leave`: one a steer is still
    // flying to departs only as the steer lands, inside an update.
    const roster = this.present().join();
    if (roster !== this.rosterKey) {
      if (this.grouping?.grouping === "project") this.regroup();
      else {
        this.rosterKey = roster;
        this.routePrograms(now);
      }
    }
    const legacy = super.update(now, settled, rush, warp, supernova, meteors);
    this.settleSeats(dt, settled);
    const clusters = this.clusters();
    this.positions = new Map(clusters.map((c) => [c.id, c]));
    const frames: OrbitFrame[] = [
      { ...legacy, crew: legacy.crew.map((c) => ({ ...c, computerId: HOME_COMPUTER })) },
    ];
    // Read before the orbits step: a project group's last fall home landing
    // in this step takes the group off the stage, and its cue must still go.
    const cueing = this.multiple;
    const peers = new Set(this.pagePeers().map((peer) => peer.id));
    for (const computer of this.computers()) {
      if (computer.id === HOME_COMPUTER) continue;
      const local = this.local(computer.id);
      const count = local.model.present().length;
      const glyph =
        count > CLUSTER_LAYOUT.crowdedCrew
          ? CLUSTER_LAYOUT.crowdedGlyphPx
          : CLUSTER_LAYOUT.crewGlyphPx;
      // The galaxy's arms read their room against the cluster's own glyph on screen.
      local.model.fleet.glyph = { px: glyph, share: CLUSTER_LAYOUT.sizeShare };
      const delta = Math.max(0, now - local.last);
      local.last = now;
      if (computer.reachable) {
        local.time += delta;
        delete local.frozen;
        delete local.frozenCenter;
      }
      if (!computer.reachable && !local.frozen) {
        local.frozen = local.lastFrame ?? local.model.update(local.time, true, 0);
        const center = this.positions.get(computer.id);
        local.frozenCenter = local.lastCenter ?? { x: center?.x ?? 0, y: center?.y ?? 0 };
      }
      // The black hole's rush, the warps, the supernova and the meteors stay at home: a remote cluster
      // orbits its own center, out of the Firstmate's pull.
      let frame = computer.reachable
        ? local.model.update(local.time, settled, 0)
        : (local.frozen ?? local.model.update(local.time, true, 0));
      if (computer.reachable) {
        local.lastFrame = frame;
        const center = this.positions.get(computer.id);
        local.lastCenter = { x: center?.x ?? 0, y: center?.y ?? 0 };
      } else {
        const center = this.positions.get(computer.id);
        const dx = (center?.x ?? 0) - (local.frozenCenter?.x ?? 0);
        const dy = (center?.y ?? 0) - (local.frozenCenter?.y ?? 0);
        frame = {
          ...frame,
          crew: frame.crew.map((c) => ({ ...c, x: c.x + dx, y: c.y + dy })),
          orbits: frame.orbits.map((o) => ({ ...o, x: o.x + dx, y: o.y + dy })),
          programs: frame.programs.map((p) => ({
            ...p,
            x: p.x + dx,
            y: p.y + dy,
            nodes: p.nodes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })),
          })),
          ...(frame.galaxy
            ? {
                galaxy: {
                  ...frame.galaxy,
                  // Dimmed with its crew: what an unreachable computer shows is last known.
                  dust: frame.galaxy.dust.map((d) => ({
                    ...d,
                    x: d.x + dx,
                    y: d.y + dy,
                    alpha: d.alpha * 0.45,
                  })),
                },
              }
            : {}),
        };
      }
      const visible = clusters.some((c) => c.id === computer.id);
      // A cue reaches the Firstmate from any computer on the page, including
      // the last crewmate's fall home, which leaves its computer unseated.
      const cues = local.model.takeCues();
      if (cueing && peers.has(computer.id) && computer.reachable) this.clusterCues.push(...cues);
      if (!this.multiple || !visible) continue;
      // Unknown activity is never guessed from old heat. Keep last-known
      // position and spin; no packets or review motion on an unreachable Mac.
      frame = {
        ...frame,
        crew: frame.crew.map((c) => ({
          ...c,
          computerId: computer.id,
          // The glyphs keep their size, with home's depth cue: nearer is
          // larger, shrinking only as the large fleet's galaxy arms fill and
          // back to whole as the crew web takes over, whose lights open their
          // solid at it.
          size:
            glyph *
            (0.84 + 0.32 * c.depth) *
            (c.galaxy
              ? local.model.fleet.glyphShare(c.plane ?? 0, c.galaxy.blend) +
                (1 - local.model.fleet.glyphShare(c.plane ?? 0, c.galaxy.blend)) *
                  (c.web?.blend ?? 0)
              : 1),
          ...(!computer.reachable
            ? {
                work: 0,
                wait: undefined,
                waitArc: undefined,
                job: undefined,
                activityUnknown: true,
                status: "idle" as const,
                alpha: c.alpha * 0.45,
                flicker: 0,
                flash: 0,
                nudge: 0,
                streak: undefined,
              }
            : {}),
        })),
        packets: computer.reachable ? frame.packets : [],
        ...(frame.web && !computer.reachable ? { web: { ...frame.web, pulses: [] } } : {}),
      };
      frames.push(frame);
    }
    // A provider's group goes with its last crewmate, and the page it was alone on with it.
    if (this.pageIndex >= this.pages) this.setPage(this.pages - 1);
    if (!this.multiple) {
      if (!cueing) this.clusterCues = [];
      return this.secondSeats.size > 0 ? this.withoutSecondSeats(legacy) : legacy;
    }
    const scene = this.sceneNeed(clusters);
    const painted = frames.flatMap((f) => f.crew).sort((a, b) => a.depth - b.depth);
    const { crew, moves } =
      this.moves.size > 0
        ? this.drawMoves(painted, scene.halfWidth, settled)
        : { crew: painted, moves: [] };
    return {
      ...this.withoutSecondSeats(legacy),
      clustered: true,
      scene,
      crew,
      ...(moves.length > 0 ? { moves } : {}),
      orbits: frames.flatMap((f) => f.orbits),
      packets: frames.flatMap((f) => f.packets),
      programs: frames.flatMap((f) => f.programs),
      starJoins: frames.flatMap((f) => f.starJoins ?? []),
      ...(frames.some((f) => f.galaxy)
        ? {
            galaxy: {
              blend: Math.max(...frames.map((f) => f.galaxy?.blend ?? 0)),
              dust: frames.flatMap((f) => f.galaxy?.dust ?? []),
            },
          }
        : {}),
      ...(frames.some((f) => f.web)
        ? {
            web: {
              blend: Math.max(...frames.map((f) => f.web?.blend ?? 0)),
              links: frames.flatMap((f) => f.web?.links ?? []),
              pulses: frames.flatMap((f) => f.web?.pulses ?? []),
            },
          }
        : {}),
      links: [...frames.flatMap((f) => f.links), ...this.acrossLinks(crew)],
    };
  }
  /** Home's own frame with no second seat in it, drawn or counted. */
  private withoutSecondSeats(frame: OrbitFrame): OrbitFrame {
    const crew = frame.crew.filter((c) => !isSecondSeat(c.id));
    const extra = frame.crew.length - crew.length;
    return extra === 0
      ? frame
      : { ...frame, crew, count: frame.count - extra, idle: frame.idle - extra };
  }
  /** A group's center, where one with no crew yet would open, or past the side its page lies on for one on another page. */
  private moveGroup(group: string, halfWidth: number): MoveGroup {
    if (group === HOME_COMPUTER) return { x: 0, y: 0, home: true };
    const at = this.positions.get(group) ?? this.targets(group).get(group);
    if (at) return { x: at.x, y: at.y, home: false };
    const index = this.computers().findIndex((computer) => computer.id === group) - 1;
    const later = index < 0 || Math.floor(index / (COMPUTERS_PER_PAGE - 1)) > this.pageIndex;
    const edge = Math.max(halfWidth, formationRadius(super.present().length)) + OFF_PAGE_PX;
    return { x: edge * (later ? 1 : -1), y: 0, home: false };
  }
  /**
   * The crew as painted with their moves: a waiting one's wires hop toward its
   * destination, and a crossing one is one entry of `crew`, at the seat its
   * record names or the one on this page, drawn from `moves` as two halves.
   */
  private drawMoves(
    painted: readonly CrewmateFrame[],
    halfWidth: number,
    still: boolean,
  ): { crew: CrewmateFrame[]; moves: MoveFrame[] } {
    const byId = new Map(painted.map((c) => [c.id, c]));
    const moving = new Map<string, CrewmateFrame>();
    const moves: MoveFrame[] = [];
    const drawn = (move: CrewMove) => {
      const own = byId.get(move.id);
      const second = byId.get(seatOf(move.id));
      const to = this.moveGroup(move.to, halfWidth);
      if (!this.secondSeats.has(move.id)) {
        const hop = own && hopOf(move, unitToward(own, to), this.clock, still);
        if (own && hop) moving.set(move.id, { ...own, hop });
        return;
      }
      const here = own ?? second;
      if (!here) return;
      const from = this.moveGroup(move.from, halfWidth);
      const past = (group: MoveGroup): CrewmateFrame => ({
        ...here,
        x: group.x,
        y: group.y,
        alpha: 0,
      });
      const landed = this.computerOf(move.id) === move.to;
      const src = (landed ? second : own) ?? past(from);
      const dst = (landed ? own : second) ?? past(to);
      moving.set(move.id, { ...here, id: move.id, crossing: true });
      const hop = hopOf(move, unitToward(src, to), this.clock, still);
      moves.push({
        id: move.id,
        ...(here.tier ? { tier: here.tier } : {}),
        src,
        dst,
        draw: {
          move,
          way: this.moves.way(move),
          spin: here.spin,
          from,
          to,
          now: this.clock,
          still,
          ...(hop ? { hop } : {}),
        },
      });
    };
    for (const move of this.moves.all()) drawn(move);
    const crew: CrewmateFrame[] = [];
    for (const c of painted) {
      const id = seatedIn(c.id);
      if (id === c.id) crew.push(moving.get(id) ?? c);
      else if (!byId.has(id)) crew.push(moving.get(id) ?? c);
    }
    return { crew, moves };
  }
}
