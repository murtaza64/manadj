import type { RoutineLanePoint } from '../sets/routinePlan';

/** Work from silence toward the body of either fader. Moving the zero
 * changes the outer ramp only. When trimming through a point, cut at
 * the existing level with a short ramp and keep the remaining automation.
 * Always derive from the pointer-down snapshot so dragging back restores it. */
export function movePairFade(
  lane: readonly RoutineLanePoint[], enter: boolean, target: number
): RoutineLanePoint[] {
  const sign = enter ? 1 : -1;
  const points = enter ? [...lane] : [...lane].reverse();
  const first = points.findIndex(p => p.value > 0);
  if (first < 0) return [...lane];
  const result = [{ beat: target, value: 0 }];
  const inside = (p: RoutineLanePoint) => sign * (p.beat - target);
  if (first > 0 && inside(points[first]) > 0) {
    result.push(...points.slice(first));
  } else {
    // A transport-limited edge (no authored zero) also needs a cut.
    const ramp = 1 / 16;
    const i = points.findIndex(p => inside(p) > ramp);
    const prev = points[i < 0 ? points.length - 1 : Math.max(0, i - 1)];
    const next = points[i];
    const value = next && i > 0
      ? prev.value + (next.value - prev.value) * (ramp - inside(prev)) / (inside(next) - inside(prev))
      : prev.value;
    result.push({ beat: target + sign * ramp, value });
    if (i >= 0) result.push(...points.slice(i));
  }
  return enter ? result : result.reverse();
}
