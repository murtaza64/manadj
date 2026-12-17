import { movePairFade } from '../routines/pairFade'
import { allocate, clamp, endOf, valueAt, type Clip, type Point, type Project, type Run } from './model'

// Keep the first/last fade at the new edge. A sampled fade often starts
// with a long run of zeros followed by many tiny increments.
function extendFade(points: Point[], enter: boolean, boundary: number): Point[] {
  const pts = enter ? points : [...points].reverse()
  const first = pts.findIndex(([, v]) => v > 0)
  if (first < 0) return points
  let peak = first
  while (peak + 1 < pts.length && pts[peak + 1][1] > pts[peak][1]) peak++
  const from = Math.max(0, first - 1)
  const delta = boundary - pts[from][0]
  const fade = pts.slice(from, peak + 1).map(([b, v]): Point => [b + delta, v])
  const result = [...fade, ...pts.slice(peak)]
  return enter ? result : result.reverse()
}

export function trimEdge(
  p: Project,
  c: Clip,
  side: 'start' | 'end',
  delta: number,
  duration?: number,
): Project {
  const enter = side === 'start'
  const first = c.runs[0],
    last = c.runs.at(-1)
  if (!first || !last || !delta) return p
  const slope = ([a, z, x, y]: Run) => (y - x) / (z - a)
  const leftLimit = slope(first) > 0 ? Math.min(0, first[0] - first[2] / slope(first)) : 0
  const rightLimit =
    duration && slope(last) > 0 ? Math.max(c.length, last[1] + (duration - last[3]) / slope(last)) : c.length
  const min = Math.min(0.25, c.length)
  const left = enter ? clamp(delta, Math.max(-c.start, leftLimit), c.length - min) : 0
  const right = enter ? c.length : clamp(c.length + delta, min, rightLimit)
  if (!left && right === c.length) return p
  const runs: Run[] = []
  for (const r of c.runs) {
    const a = r === first && left < 0 ? left : Math.max(left, r[0])
    const z = r === last && right > c.length ? right : Math.min(right, r[1])
    if (z <= a) continue
    const at = (b: number) => Math.max(0, r[2] + (b - r[0]) * slope(r))
    runs.push([a - left, z - left, at(a), at(z)])
  }
  if (!runs.length) return p
  const next = { ...c, start: c.start + left, length: right - left, runs }
  for (const key of ['eqLow', 'eqMid', 'eqHigh', 'trim', 'filter', 'fader'] as const) {
    let points = c[key]
    if (!points?.length) continue
    if (key === 'fader') {
      const boundary = enter ? left : right
      points =
        left < 0 || right > c.length
          ? extendFade(points, enter, boundary)
          : movePairFade(
              points.map(([beat, value]) => ({ beat, value })),
              enter,
              boundary,
            ).map(({ beat, value }): Point => [beat, value])
    }
    next[key] = [
      [0, valueAt(points, left)],
      ...points.filter(([b]) => b > left && b < right).map(([b, v]): Point => [b - left, v]),
      [right - left, valueAt(points, right)],
    ]
  }
  const blocks = p.blocks.map((b) => {
    const index = b.members.indexOf(c.id)
    if (index < 0) return b
    const anchor = b.kind === 'Routine' ? (enter ? 0 : b.members.length - 1) : enter ? 1 : 0
    if (index !== anchor || Math.abs(b[side] - (enter ? c.start : endOf(c))) > 1e-5) return b
    const edge = enter ? next.start : endOf(next)
    return (enter ? edge < b.end : edge > b.start) ? { ...b, [side]: edge } : b
  })
  return allocate({ ...p, blocks, clips: p.clips.map((o) => (o === c ? next : o)) })
}
