import {
  buildGlobalLadder,
  gridTicks,
  slotDownbeatMarks,
  slotLadderMarks,
  type TrackMeter,
  type SlotLadderMarks,
} from '../routines/routineEditorModel'
import type { Clip } from './model'

// Keep all projections in absolute Set beats. The slope can change inside
// an appearance and multiple runs can play the same source bar.
function runs(c: Clip) {
  return c.runs.map(([a, z, ph0, ph1]) => ({ b0: c.start + a, b1: c.start + z, ph0, ph1, held: ph0 === ph1 }))
}
export function clipGrid(c: Clip, meter: TrackMeter | undefined, px: number): SlotLadderMarks {
  if (meter) return slotLadderMarks(meter, runs(c), px)
  const grid = gridTicks(c.start, c.start + c.length, px)
  return {
    baseTier: grid.baseTier,
    resets: [],
    marks: grid.ticks.map((t) => ({ beatR: t.beat, tier: t.tier, parenthetical: false })),
  }
}
export function setLadder(clips: Clip[], meters: Map<number, TrackMeter>, total: number) {
  const slots = clips
    .map((c) => {
      const m = meters.get(c.track)
      const moving = runs(c).filter((r) => !r.held && r.ph1 > r.ph0)
      if (!m || !moving.length) return null
      const projection = slotDownbeatMarks(m, moving)
      // Trim silent tails from governance. A stopped deck can remain loaded
      // long after the incoming phrase has taken over.
      let last = c.fader.length - 1
      while (last >= 0 && c.fader[last][1] <= 0) last--
      if (last < 0) return null
      const first = c.fader.findIndex(([, v]) => v > 0)
      const entryBeat = Math.max(moving[0].b0, c.start + (c.fader[first - 1]?.[0] ?? 0))
      const releaseBeat = Math.min(moving.at(-1)!.b1, c.start + (c.fader[last + 1]?.[0] ?? c.length))
      return { ...projection, entryBeat, releaseBeat, top: m.topBars }
    })
    .filter((s) => s !== null)
    .sort((a, b) => a.entryBeat - b.entryBeat)
  return buildGlobalLadder(
    slots.map(({ entryBeat, releaseBeat }, slot) => ({ slot, entryBeat, releaseBeat })),
    slots.map((s) => s.downs),
    slots.map((s) => s.resets),
    slots.map((s) => s.top),
    total,
  )
}
