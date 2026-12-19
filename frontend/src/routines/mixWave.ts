import type { HotCue } from '../types';
import type { BeatRun } from './routineWaveRuns';
import type { DecodedWaveform } from '../waveform/blob';
import { drawCueFlag } from '../theme/markers';
import type { ColumnModulation } from '../sets/ladderWaveStyle';
import { drawStyledRuns } from '../sessions/waveformLanes';
import type { TimeAxis } from '../sessions/timelineModel';
import { cueCssColor } from '../hotcues/palette';

export function drawMixRuns(
  ctx: CanvasRenderingContext2D,
  wave: DecodedWaveform,
  styleId: string,
  params: import('../waveform/styles').StyleParams,
  runs: BeatRun[],
  modulate: (pxX: number) => ColumnModulation,
  geo: {
    xAt: (beat: number) => number;
    beatAt: (px: number) => number;
    width: number;
    waveH: number;
  }
): void {
  const live = runs.filter((r) => !r.held && r.b1 > r.b0);
  if (live.length === 0) return;
  const b0 = Math.min(...live.map((r) => r.b0));
  const b1 = Math.max(...live.map((r) => r.b1));
  if (b1 <= b0) return;
  const px0 = geo.xAt(b0);
  const px1 = geo.xAt(b1);
  const axis: TimeAxis = {
    segments: [{ start: b0, end: b1, px0, px1, collapsed: false }],
    tToPx: (t) => px0 + ((t - b0) / (b1 - b0)) * (px1 - px0),
    pxToT: (x) => b0 + ((x - px0) / Math.max(px1 - px0, 1e-9)) * (b1 - b0),
    totalPx: px1,
    visibleDurationS: b1 - b0,
    pxPerSec: (px1 - px0) / (b1 - b0),
  };
  const laneGeo = { width: geo.width, yOffset: 0, height: geo.waveH, x0: 0, x1: geo.width };
  drawStyledRuns(
    ctx,
    wave,
    styleId,
    params,
    live.map((r) => ({ t0: r.b0, t1: r.b1, ph0: r.ph0, ph1: r.ph1 })),
    axis,
    laneGeo,
    modulate
  );
}

/** Hotcue poles + numbered flags — the V2 renderer's exact idiom (2px
 * full-height pole, numbered square flag off the pole's right at the top
 * edge). A cue draws once per run whose track range contains it. */
export function drawHotCues(
  ctx: CanvasRenderingContext2D,
  cues: HotCue[],
  runs: BeatRun[],
  xAt: (beat: number) => number,
  width: number,
  waveH: number
): void {
  if (cues.length === 0) return;
  for (const run of runs) {
    if (run.held) continue; // a held frame has no meaningful cue x
    const lo = Math.min(run.ph0, run.ph1);
    const hi = Math.max(run.ph0, run.ph1);
    if (hi <= lo) continue;
    const rx0 = xAt(run.b0);
    const rx1 = xAt(run.b1);
    for (const cue of cues) {
      const t = cue.time_seconds;
      if (t < lo || t > hi) continue;
      const f = (t - run.ph0) / (run.ph1 - run.ph0);
      const x = rx0 + f * (rx1 - rx0);
      if (x < -2 || x > width + 2) continue;
      // The shared 'full' flag (theme/markers, gh#201: the 13px die dies).
      // LEFT-ALIGNED pole (gh#190 iteration): the pole's LEFT edge is the
      // quantum, exactly like the gridlines' left-aligned rects — a cue
      // on a beat sits flush on its gridline, not a pixel astride it
      // (drawCueFlag centers the pole, so offset by half its width).
      drawCueFlag(ctx, x + 1, {
        color: cueCssColor(cue.slot_number, cue.color),
        variant: 'full',
        height: waveH,
        slot: cue.slot_number,
      });
    }
  }
}

