import type { PlannedRoutine } from '../sets/routinePlan';

export type SnapBeats = 0 | 1 | 4 | 16;
type Grid = Pick<PlannedRoutine, 'beatOriginMixSec' | 'secPerBeat'>;

export function mixBeat(grid: Grid, t: number) {
  return (t - grid.beatOriginMixSec) / grid.secPerBeat;
}

export function beatLabel(beat: number) {
  const bar = Math.floor(beat / 4);
  return `${bar + 1}.${beat - bar * 4 + 1}`;
}

/** Round on the mix clock, then translate back to clip seconds. Keep the
 * scene in its original slot so dragging never starts moving its neighbour. */
export function snapCue(grid: Grid, clipStart: number, at: number, step: SnapBeats, min: number, max: number) {
  if (max < min) return null;
  if (!step) return Math.max(min, Math.min(at, max));
  const first = Math.ceil(mixBeat(grid, clipStart + min) / step - 1e-8);
  const last = Math.floor(mixBeat(grid, clipStart + max) / step + 1e-8);
  if (last < first) return null;
  const tick = Math.round(mixBeat(grid, clipStart + at) / step);
  const beat = Math.max(first, Math.min(tick, last)) * step;
  return grid.beatOriginMixSec + beat * grid.secPerBeat - clipStart;
}
