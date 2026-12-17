import type { LaneId } from '../editor/mixModel';
import { fillColorAt, strokeColorAt } from '../editor/laneShade';
import { FILTER_LPF_COLOR } from '../theme/automationColors';
import type { SlotLaneControl } from './routineEditorModel';

export const STRIP_H = 22;
/** Editing wants room for breakpoints (gh#190 iteration: taller). */
export const STRIP_H_AUTHORED = 56;
export const CONTROL_LANE_ID: Record<SlotLaneControl, LaneId> = {
  fader: 'faderA',
  // Scroll identity only; trim semantics come from LaneCanvas's kind.
  trim: 'eqLowA',
  eqLow: 'eqLowA',
  eqMid: 'eqMidA',
  eqHigh: 'eqHighA',
  filter: 'filterA',
};

/** Size a canvas's backing store WITHOUT the per-frame realloc (#221
 * perf pass): assigning .width/.height every draw frees + reallocates the
 * GPU-backed store for every canvas on every scroll step (ruler + N waves
 * + N strips). Only assign on real size changes; otherwise clear. Returns
 * the 2d context, dpr-transformed. */
export function sizedCtx(
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  dpr: number
): CanvasRenderingContext2D | null {
  const w = Math.round(cssW * dpr);
  const h = Math.round(cssH * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  return ctx;
}

/** Recorded lane steps in the editor's strip geometry (gh#190 items 1-3):
 * a step polyline + AREA FILL in the lane's color over the flat strip —
 * fader/EQ fill from the bottom (energy present, the LaneCanvas
 * doctrine), FILTER fills from its CENTER (bipolar) with the hi/lo hue
 * split (HPF above = base, LPF below = warm). EQ/filter strips carry a
 * neutral center guide. The default renders dim when nothing was
 * recorded (the lane plays its default). */
export function drawLaneSteps(
  ctx: CanvasRenderingContext2D,
  valueAt: (beat: number) => number,
  recorded: boolean,
  control: SlotLaneControl,
  color: string,
  geo: {
    width: number;
    stripH: number;
    scrollBeat: number;
    pxPerBeat: number;
    startBeat: number;
    endBeat: number;
    /** gh#206: TRIM renders DEVIATIONS around the slot's average — this is
     * that average (recorded avg + knob offset); the wiggle centers on the
     * strip's middle guide. */
    trimCenter?: number;
  }
): void {
  const yOf = (v: number) => geo.stripH - 2 - v * (geo.stripH - 4);
  const bipolar = control === 'filter';
  const centerY = yOf(0.5);

  // Neutral center guide (gh#190 item 1) — EQ/filter rest at center.
  if (control !== 'fader') {
    ctx.fillStyle = 'rgba(255,255,255,0.13)';
    ctx.fillRect(0, centerY, geo.width, 1);
  }

  // Sample the lane per pixel into contiguous spans (pen breaks outside
  // the authoring extent).
  const spans: { x0: number; ys: number[]; vs: number[] }[] = [];
  let cur: { x0: number; ys: number[]; vs: number[] } | null = null;
  for (let x = 0; x < geo.width; x++) {
    const beat = geo.scrollBeat + (x + 0.5) / geo.pxPerBeat;
    if (beat < geo.startBeat || beat > geo.endBeat) {
      cur = null;
      continue;
    }
    const value = valueAt(beat);
    const v =
      control === 'fader'
        ? value
        : control === 'trim'
          ? Math.max(0, Math.min(1, 0.5 + (value - (geo.trimCenter ?? 0.5))))
          : control === 'filter'
            ? (value + 1) / 2
            : value;
    if (!cur) {
      cur = { x0: x, ys: [], vs: [] };
      spans.push(cur);
    }
    cur.ys.push(yOf(v));
    cur.vs.push(v);
  }

  // Recorded fader/EQ/filter strips wear the SAME deviation ramp as the
  // editing lanes (#221 redirect: greyer near neutral, deck color with
  // deviation, filter hue-split by side) — the collapsed strip and the
  // breakpoint editor read as one vocabulary. Color rides a horizontal
  // gradient sampled along the curve (a first cut flat-filled
  // constant-value runs, which BANDED on slow continuous rides — the
  // smoothness feedback); one fill + one stroke per span.
  if (recorded && control !== 'trim') {
    const laneId: LaneId =
      control === 'fader' ? 'faderA' : control === 'filter' ? 'filterA' : 'eqLowA';
    const baseY = bipolar ? centerY + 0.5 : geo.stripH - 1;
    const SAMPLE_PX = 4;
    ctx.lineWidth = 1.4;
    for (const span of spans) {
      const n = span.ys.length;
      if (n === 0) continue;
      const x0 = span.x0;
      const x1 = span.x0 + n - 1;
      const gradFor = (colorAt: (id: LaneId, c: string, v: number) => string) => {
        if (n < 2) return colorAt(laneId, color, span.vs[0]);
        const g = ctx.createLinearGradient(x0, 0, x1, 0);
        let value = span.vs[0];
        let css = colorAt(laneId, color, value);
        let lastStop = 0;
        g.addColorStop(0, css);
        for (let i = SAMPLE_PX; i < n; i += SAMPLE_PX) {
          if (span.vs[i] === value) continue;
          // Preserve both ends of a plateau, not hundreds of identical stops.
          if (lastStop !== i - SAMPLE_PX) g.addColorStop((i - SAMPLE_PX) / (n - 1), css);
          value = span.vs[i];
          css = colorAt(laneId, color, value);
          g.addColorStop(i / (n - 1), css);
          lastStop = i;
        }
        const lastSample = Math.floor((n - 1) / SAMPLE_PX) * SAMPLE_PX;
        if (span.vs[n - 1] !== value && lastStop !== lastSample) g.addColorStop(lastSample / (n - 1), css);
        g.addColorStop(1, colorAt(laneId, color, span.vs[n - 1]));
        return g;
      };
      ctx.fillStyle = gradFor(fillColorAt);
      ctx.beginPath();
      ctx.moveTo(x0, baseY);
      span.ys.forEach((y, i) => {
        if (i > 0 && i < n - 1 && y === span.ys[i - 1] && y === span.ys[i + 1]) return;
        ctx.lineTo(x0 + i, y);
      });
      ctx.lineTo(x1, baseY);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = gradFor(strokeColorAt);
      ctx.beginPath();
      span.ys.forEach((y, i) => {
        if (i === 0) ctx.moveTo(x0, y);
        else if (i < n - 1 && y === span.ys[i - 1] && y === span.ys[i + 1]) return;
        else ctx.lineTo(x0 + i, y);
      });
      ctx.stroke();
    }
    return;
  }

  const fillAlpha = recorded ? 0.2 : 0.07;
  const strokeAlpha = recorded ? 0.95 : 0.28;
  // Filter hi/lo: the curve/fill above center wears the base color, the
  // below-center (LPF) side the warm one — clip-rect per side.
  const sides: { color: string; clip: [number, number] | null }[] = bipolar
    ? [
        { color, clip: [0, centerY + 0.5] },
        { color: FILTER_LPF_COLOR, clip: [centerY + 0.5, geo.stripH] },
      ]
    : [{ color, clip: null }];

  for (const side of sides) {
    ctx.save();
    if (side.clip) {
      ctx.beginPath();
      ctx.rect(0, side.clip[0], geo.width, side.clip[1] - side.clip[0]);
      ctx.clip();
    }
    // Area fill (gh#190 item 2): to the bottom for fader/EQ, to the
    // center for filter.
    const baseY = bipolar ? centerY + 0.5 : geo.stripH - 1;
    ctx.fillStyle = side.color;
    ctx.globalAlpha = fillAlpha;
    for (const span of spans) {
      ctx.beginPath();
      ctx.moveTo(span.x0, baseY);
      span.ys.forEach((y, i) => ctx.lineTo(span.x0 + i, y));
      ctx.lineTo(span.x0 + span.ys.length - 1, baseY);
      ctx.closePath();
      ctx.fill();
    }
    // Step polyline.
    ctx.strokeStyle = side.color;
    ctx.globalAlpha = strokeAlpha;
    ctx.lineWidth = 1.4;
    for (const span of spans) {
      ctx.beginPath();
      span.ys.forEach((y, i) => {
        if (i === 0) ctx.moveTo(span.x0, y);
        else ctx.lineTo(span.x0 + i, y);
      });
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }
}
