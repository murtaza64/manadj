import type { PlanDeck } from '../sets/planner'
import { PLAN_DECKS } from '../sets/planner'

export type Point = [beat: number, value: number]
export type Run = [start: number, end: number, fromSec: number, toSec: number]
import type { SlotLaneControl } from '../routines/routineEditorModel'
export type Control = SlotLaneControl
export function envelope(c: Clip, lane: Control): Point[] {
  return c[lane] ?? [[0, 0.5]]
}
export type Clip = {
  id: number
  track: number
  name: string
  artist: string
  bpm: number
  start: number
  length: number
  deck: PlanDeck
  locked?: boolean
  runs: Run[]
  fader: Point[]
  filter: Point[]
  trimKnob?: number
  trim?: Point[]
  eqLow?: Point[]
  eqMid?: Point[]
  eqHigh?: Point[]
}
export function offsetTrim(c: Clip, value: number) {
  return clamp(value + ((c.trimKnob ?? 0.5) - 0.5), 0, 1)
}
export type Block = {
  id: string
  kind: 'Routine' | 'Transition' | 'Take' | 'Cameo' | 'Open'
  name: string
  members: number[]
  start: number
  end: number
  parent?: string
}
export type Project = { storyboard?: import('./linkedBoard').LinkedBoard; clips: Clip[]; blocks: Block[]; tempo: Point[] }
export const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))
export const endOf = (c: Clip) => c.start + c.length
export const extent = (p: Project) => Math.max(8, ...p.clips.map(endOf), ...p.blocks.map((b) => b.end))
export function valueAt(points: Point[], b: number) {
  let lo = 0,
    hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (points[mid][0] <= b) lo = mid + 1
    else hi = mid
  }
  const [a, v] = points[Math.max(0, lo - 1)]
  if (!lo || lo === points.length) return v
  const [z, w] = points[lo]
  return v + ((w - v) * (b - a)) / (z - a)
}
export function point(points: Point[], at: number, v: number): Point[] {
  const keep = points.filter(([x]) => Math.abs(x - at) > 0.001)
  keep.push([at, v])
  return keep.sort((a, b) => a[0] - b[0])
}
// Integral of seconds per beat under a linear BPM ramp.
export function seconds(tempo: Point[], beat: number) {
  let t = 0
  for (let i = 0; i < tempo.length && beat > tempo[i][0]; i++) {
    const [a, v] = tempo[i],
      next = tempo[i + 1]
    const n = Math.min(beat, next?.[0] ?? beat) - a
    const k = next ? (next[1] - v) / (next[0] - a) : 0
    t += Math.abs(k) < 1e-9 ? (n * 60) / v : (60 * Math.log1p((n * k) / v)) / k
  }
  return t
}
export function beatAt(tempo: Point[], t: number) {
  let low = 0,
    high = t * 5 + 1
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2
    if (seconds(tempo, mid) < t) low = mid
    else high = mid
  }
  return low
}
export function position(c: Clip, b: number) {
  const offset = b - c.start
  let lo = 0,
    hi = c.runs.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (c.runs[mid][1] <= offset) lo = mid + 1
    else hi = mid
  }
  const r = c.runs[lo]
  if (!r || offset < r[0]) return null
  return r[2] + ((offset - r[0]) * (r[3] - r[2])) / (r[1] - r[0])
}
export function allocate(p: Project): Project {
  const clips = p.clips.map((c) => ({ ...c })).sort((a, b) => a.start - b.start)
  const placed = clips.filter((c) => c.locked)
  for (const c of clips) {
    if (c.locked) continue
    const deck = [c.deck, ...PLAN_DECKS].find((d) =>
      placed.every(
        (o) =>
          o.deck !== d ||
          seconds(p.tempo, c.start) - seconds(p.tempo, endOf(o)) >= 5 ||
          seconds(p.tempo, o.start) - seconds(p.tempo, endOf(c)) >= 5,
      ),
    )
    if (deck) c.deck = deck
    placed.push(c)
  }
  return { ...p, clips }
}
export function conflicts(p: Project) {
  const ids = new Set<number>()
  for (const deck of PLAN_DECKS) {
    let last: Clip | undefined
    for (const c of p.clips.filter((c) => c.deck === deck)) {
      if (last && seconds(p.tempo, c.start) - seconds(p.tempo, endOf(last)) < 5) {
        ids.add(c.id)
        ids.add(last.id)
      }
      if (!last || endOf(c) > endOf(last)) last = c
    }
  }
  return ids
}
export function move(p: Project, ids: number[], delta: number, ripple: boolean, deck?: PlanDeck): Project {
  const first = p.clips.find((c) => ids.includes(c.id))!
  const moving = new Set(ripple ? p.clips.slice(p.clips.indexOf(first)).map((c) => c.id) : ids)
  const follows = (b: Block) => moving.has(b.members[b.kind === 'Routine' ? 0 : b.members.length - 1])
  delta = Math.max(delta, -first.start, ...p.blocks.filter(follows).map((b) => -b.start))
  const clips = p.clips.map((c) => ({
    ...c,
    start: c.start + (moving.has(c.id) ? delta : 0),
    ...(deck && c.id === first.id ? { deck, locked: true } : {}),
  }))
  const blocks = p.blocks.map((b) => (follows(b) ? { ...b, start: b.start + delta, end: b.end + delta } : b))
  return allocate({ ...p, clips, blocks })
}
export function group(p: Project, ids: number[], id: string): Project {
  const clips = p.clips.filter((c) => ids.includes(c.id))
  const members = clips.map((c) => c.id)
  const children = p.blocks.filter((b) => !b.parent && b.members.every((n) => members.includes(n)))
  if (clips.length < 3 || children.some((b) => b.kind === 'Routine')) return p
  const block: Block = {
    id,
    kind: 'Routine',
    name: clips[0].name + ' → ' + clips.at(-1)!.name,
    members,
    start: Math.min(clips[1].start, ...children.map((b) => b.start)),
    end: Math.max(clips.at(-1)!.start + 1, ...clips.slice(0, -1).map(endOf), ...children.map((b) => b.end)),
  }
  return { ...p, blocks: [...p.blocks.map((b) => (children.includes(b) ? { ...b, parent: id } : b)), block] }
}
export function ungroup(p: Project, id: string): Project {
  return {
    ...p,
    blocks: p.blocks
      .filter((b) => b.id !== id)
      .map((b) => (b.parent === id ? { ...b, parent: undefined } : b)),
  }
}
export function resize(p: Project, b: Block, side: 'start' | 'end', at: number): Project {
  const enter = side === 'start'
  const target = b.members[enter || b.kind === 'Cameo' ? 1 : 0]
  const c = p.clips.find((c) => c.id === target)!
  const isPair = b.kind !== 'Routine' && b.kind !== 'Open'
  const low = enter ? 0 : b.start + 0.25,
    high = enter ? b.end - 0.25 : extent(p)
  const beat = clamp(at, isPair ? Math.max(low, c.start) : low, isPair ? Math.min(high, endOf(c)) : high)
  if (beat < low || beat > high) return p
  const blocks = p.blocks.map((o) => (o.id === b.id ? { ...b, [side]: beat } : o))
  if (!isPair) return { ...p, blocks }
  const offset = beat - c.start
  const inside = c.fader.filter(([x]) => (enter ? x > offset : x < offset))
  const fade = point(inside, offset, 0)
  if (!inside.some(([, y]) => y > 0)) return p
  return { ...p, blocks, clips: p.clips.map((o) => (o === c ? { ...c, fader: fade } : o)) }
}

// Offset the continuous part of the trace up to the next recorded seek.
export function insertJump(c: Clip, at: number, beats: number): Clip {
  const i = c.runs.findIndex(([a, z]) => a <= at && at < z)
  if (i < 0 || !Number.isFinite(beats) || !beats) return c
  const [a, z, x, y] = c.runs[i]
  const landing = x + ((y - x) * (at - a)) / (z - a)
  const delta = (beats * 60) / (c.bpm || 120)
  if (landing + delta < 0 || y <= x) return c
  const runs = c.runs.slice(0, i)
  if (at > a) runs.push([a, at, x, landing])
  runs.push([at, z, landing + delta, y + delta])
  let j = i + 1
  for (; j < c.runs.length; j++) {
    const [l, r, u, v] = c.runs[j],
      prev = c.runs[j - 1]
    if (Math.abs(prev[1] - l) > 1e-5 || Math.abs(prev[3] - u) > 0.001) break
    runs.push([l, r, u + delta, v + delta])
  }
  return { ...c, runs: [...runs, ...c.runs.slice(j)] }
}
