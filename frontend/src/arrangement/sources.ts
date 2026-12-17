import { api, type SetWithEntriesWire } from '../api/client'
import type { Track } from '../types'
import { snapshotPairStore } from '../editor/pairStore'
import { clipContentSegments } from '../sets/clipContentSegments'
import { PLAN_DECKS, planStateAt, type SetPlan, type PlanDeck } from '../sets/planner'
import { deriveTimeline, gainAt } from '../sessions/timelineModel'
import type { CaptureEvent } from '../capture/events'
import { endOf, type Project, type Clip, type Block, type Point, type Run } from './model'

export async function metadata(ids: number[]) {
  const map = new Map<number, Track>()
  const queue = [...new Set(ids)]
  while (queue.length)
    await Promise.all(
      queue.splice(0, 8).map(async (id) => {
        map.set(id, await api.tracks.getById(id))
      }),
    )
  return map
}

function appearance(
  track: number,
  id: number,
  deck: PlanDeck,
  start: number,
  length: number,
  tracks: Map<number, Track>,
): Clip {
  const t = tracks.get(track)
  return {
    track,
    id,
    deck,
    start,
    length: Math.max(0.01, length),
    name: t?.title || t?.filename || 'Track ' + track,
    artist: t?.artist ?? '',
    bpm: t?.bpm ?? 0,
    runs: [],
    fader: [],
    filter: [],
  }
}
function sample(pts: Point[], b: number, v: number) {
  const n = pts.length
  if (n > 1 && pts[n - 2][1] === v && pts[n - 1][1] === v) pts.pop()
  pts.push([b, v])
}
export function fromSet(
  plan: SetPlan,
  set: SetWithEntriesWire,
  tracks: Map<number, Track>,
  names: Map<string, string>,
) {
  const bpm =
    (set.tempo_policy === 'fixed' && set.set_tempo_bpm) || tracks.get(plan.entries[0].trackId)?.bpm || 120
  const k = bpm / 60
  const segments = clipContentSegments(plan, (id) => tracks.get(id)?.duration_secs ?? 0)
  const clips = plan.entries.map((e, i) => {
    const runs = segments[i]
    const start = e.entryMixSec
    const end = Math.min(e.exitMixSec, runs.at(-1)?.mixEnd ?? e.exitMixSec)
    const c = appearance(e.trackId, i, e.deck, start * k, (end - start) * k, tracks)
    c.runs = runs.map((r) => [(r.mixStart - start) * k, (r.mixEnd - start) * k, r.trackStart, r.trackEnd])
    return c
  })
  // Sample the plan once for all four channels, including solo automation.
  for (let b = 0; b < plan.totalSec * k; b += 0.5) {
    const s = planStateAt(plan, b / k)
    for (const deck of PLAN_DECKS) {
      const d = s.decks[deck],
        c = clips[d.entryIndex ?? -1]
      if (!c || c.deck !== deck || b < c.start || b > endOf(c)) continue
      sample(c.fader, b - c.start, d.playing ? s.lanes[deck].fader : 0)
      const { eq, trim, filter } = s.lanes[deck]
      sample(c.filter, b - c.start, (filter + 1) / 2)
      sample((c.trim ??= []), b - c.start, trim ?? 0.5)
      sample((c.eqLow ??= []), b - c.start, eq.low)
      sample((c.eqMid ??= []), b - c.start, eq.mid)
      sample((c.eqHigh ??= []), b - c.start, eq.high)
    }
  }
  for (const c of clips) {
    if (!c.fader.length) c.fader = [[0, 0]]
    if (!c.filter.length) c.filter = [[0, 0.5]]
  }
  const blocks: Block[] = plan.routines.map((r, i) => {
    const members = r.slots.map((s) => r.startEntryIndex + s.slot)
    return {
      id: 'r' + i,
      kind: 'Routine',
      name:
        names.get(set.entries[r.startEntryIndex].pin_uuid ?? '') ||
        clips[members[0]].name + ' → ' + clips[members.at(-1)!].name,
      members,
      start: r.mixStartSec * k,
      end: r.mixEndSec * k,
    }
  })
  const pairs = snapshotPairStore()
  plan.adjacencies.forEach((a, i) => {
    const rout = a.kind === 'routine'
    const left = clips[i],
      right = clips[i + 1]
    const tr = pairs[left.track + ':' + right.track]?.items.find((t) => t.uuid === a.pinUuid)
    const start = rout ? right.start : a.mixStartSec * k
    blocks.push({
      id: 'p' + i,
      kind: a.kind === 'take' ? 'Take' : a.kind === 'hardcut' ? 'Open' : 'Transition',
      name: tr?.name || left.name + ' → ' + right.name,
      start,
      end: Math.max(
        start + 0.25,
        rout ? Math.min(endOf(left), plan.routines[a.routineIndex].mixEndSec * k) : a.mixEndSec * k,
      ),
      members: [i, i + 1],
      parent: rout ? 'r' + a.routineIndex : undefined,
    })
  })
  for (const g of plan.cameos) {
    const c = appearance(
      g.guestTrackId,
      clips.length,
      g.deck,
      g.mixStartSec * k,
      (g.mixEndSec - g.mixStartSec) * k,
      tracks,
    )
    c.runs = [[0, c.length, g.guestStartSec, g.guestStartSec + (g.guestRate * c.length) / k]]
    c.fader = [
      [0, 0],
      [g.fadeInSec * k, 1],
      [c.length - g.fadeOutSec * k, 1],
      [c.length, 0],
    ]
    c.filter = [[0, 0.5]]
    clips.push(c)
    blocks.push({
      kind: 'Cameo',
      id: 'g' + c.id,
      name: c.name,
      members: [g.entryIndex, c.id],
      start: c.start,
      end: endOf(c),
    })
  }
  return { clips: clips.sort((a, b) => a.start - b.start), blocks, tempo: [[0, bpm]] } satisfies Project
}

export async function fromSession(uuid: string) {
  const session = await api.sessions.get(uuid)
  const m = deriveTimeline(session.events as unknown as CaptureEvent[])
  const tracks = await metadata(m.trackIds)
  const spans = PLAN_DECKS.flatMap((deck) => m.decks[deck].trackSpans.map((s) => ({ ...s, deck }))).sort(
    (a, b) => a.start - b.start,
  )
  const bpm = tracks.get(spans[0]?.trackId)?.bpm || 120,
    k = bpm / 60
  const clips: Clip[] = []
  for (const span of spans) {
    const d = m.decks[span.deck]
    const runs: Run[] = []
    for (const trace of d.traces) {
      if (!trace.length || trace[0].t >= span.end || trace.at(-1)!.t <= span.start) continue
      for (let i = 1; i < trace.length; i++) {
        const a = trace[i - 1],
          z = trace[i]
        if (a.t < span.start || z.t > span.end || z.t <= a.t) continue
        runs.push([(a.t - m.start) * k, (z.t - m.start) * k, a.playhead, z.playhead])
      }
    }
    if (!runs.length) continue
    const start = runs[0][0],
      end = runs.at(-1)![1]
    const c = appearance(span.trackId, clips.length, span.deck, start, end - start, tracks)
    c.locked = true
    c.runs = runs.map(([a, b, x, y]) => [a - start, b - start, x, y])
    c.filter = [[0, 0.5]]
    const steps = d.controlSteps.fader
    c.fader = [[0, gainAt(steps, start / k + m.start)]]
    for (const { t, gain } of steps) {
      const b = (t - m.start) * k - start
      if (b > 0 && b < c.length)
        c.fader.push([Math.max(c.fader.at(-1)![0], b - 0.001), c.fader.at(-1)![1]], [b, gain])
    }
    clips.push(c)
  }
  clips.sort((a, b) => a.start - b.start)
  if (!clips.length) throw Error('No recorded playback traces in this Session.')
  // Capture clocks can begin hours before the first transport event.
  // Keep every gap between appearances and omit only the initial wait.
  const origin = clips[0].start
  for (const c of clips) c.start -= origin
  const blocks: Block[] = clips.slice(1).map((c, i) => ({
    id: 's' + i,
    kind: 'Open',
    name: 'Session overlap',
    members: [clips[i].id, c.id],
    start: c.start,
    end: Math.max(c.start + 0.25, Math.min(endOf(c), endOf(clips[i]))),
  }))
  return { clips, blocks, tempo: [[0, bpm]] } satisfies Project
}
