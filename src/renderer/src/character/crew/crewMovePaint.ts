import { type MoveSide, moveWires, ownLook } from "./crewMoveWires";
import {
  type CrewColors,
  crewmateLight,
  drawCrewmateHalo,
  drawCrewmateRings,
  mixRgb,
  type Rgb,
  rgba,
  solidFor,
  WHITE_HOT,
} from "./crewmate";
import type { CrewmateFrame, MoveFrame } from "./orbit";

const TAU = Math.PI * 2;

/** One side of a crossing, from the frame of the seat it is drawn at. */
export function moveSide(f: CrewmateFrame, colors: CrewColors): MoveSide {
  return {
    x: f.x,
    y: f.y,
    size: f.size,
    alpha: f.alpha * f.unfold,
    depth: f.depth,
    work: f.work,
    strength: crewmateLight(colors, f.work, f.wait, f.captain, f.job).strength,
  };
}

/**
 * A crewmate whose work crosses to another group (docs/crew-orbits.md, "A
 * task that moves between computers"): half of it at each seat, and the
 * wires on their way. What its seats say of it stays with them, each as far
 * as its own look shows.
 */
export function drawCrewMove(
  near: CanvasRenderingContext2D,
  far: CanvasRenderingContext2D,
  move: MoveFrame,
  cx: number,
  cy: number,
  colors: CrewColors,
): void {
  const own = ownLook(move.draw);
  for (const [f, look] of [
    [move.src, own.src],
    [move.dst, own.dst],
  ] as const) {
    const ctx = f.depth >= 0.5 ? near : far;
    const px = cx + f.x;
    const py = cy + f.y;
    drawCrewmateRings(ctx, { ...f, wait: (f.wait ?? 0) * look }, px, py, colors);
    const color = crewmateLight(colors, f.work, f.wait, f.captain, f.job).color;
    drawCrewmateHalo(ctx, color, 0.14 * f.work * look * f.alpha * f.unfold, f.size * 0.95, px, py);
  }
  const rest = crewmateLight(colors, 0).color;
  // On a light stage white is no light, so the accent keeps its own ink.
  const lifted =
    (colors.bg?.[0] ?? 0) > 128 ? colors.accent : mixRgb(colors.accent, WHITE_HOT, 0.5);
  const ink = (heat: number, glow: number): Rgb =>
    glow > 0 ? mixRgb(rest, lifted, glow) : mixRgb(rest, colors.hot, heat);
  const { strokes, dots } = moveWires(solidFor(move.tier), {
    ...move.draw,
    src: moveSide(move.src, colors),
    dst: moveSide(move.dst, colors),
  });
  near.globalAlpha = far.globalAlpha = 1;
  near.lineCap = far.lineCap = "round";
  for (const stroke of strokes) {
    if (stroke.alpha <= 0.005) continue;
    const ctx = stroke.near ? near : far;
    ctx.strokeStyle = rgba(ink(stroke.heat, stroke.glow), Math.min(1, stroke.alpha * colors.boost));
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    ctx.moveTo(cx + stroke.a.x, cy + stroke.a.y);
    ctx.lineTo(cx + stroke.b.x, cy + stroke.b.y);
    ctx.stroke();
  }
  for (const dot of dots) {
    const ctx = dot.near ? near : far;
    ctx.fillStyle = rgba(ink(dot.heat, 0), Math.min(1, dot.alpha * colors.boost));
    ctx.beginPath();
    ctx.arc(cx + dot.at.x, cy + dot.at.y, dot.r, 0, TAU);
    ctx.fill();
  }
}
