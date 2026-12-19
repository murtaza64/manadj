import type { EditedLadder } from '../sets/OverviewLadder'
import { beatAt, endOf, extent, seconds, valueAt, type Block, type Project } from './model'
import { modulation } from './modulation'

// An imported recording can keep rolling after its last member leaves.
// Bound the visual band without changing the saved recording or its pins.
export function displayBlock(p: Project, b: Block): Block {
  if (b.kind !== 'Routine') return b
  const members = p.clips.filter((c) => b.members.includes(c.id))
  if (!members.length) return b
  return {
    ...b,
    start: Math.max(b.start, Math.min(...members.map((c) => c.start))),
    end: Math.min(b.end, Math.max(...members.map(endOf))),
  }
}

export function projectLadder(p: Project): EditedLadder {
  const time = (beat: number) => seconds(p.tempo, beat)
  const byId = new Map(p.clips.map((c) => [c.id, c]))
  const levels: EditedLadder['levels'] = {}
  const segments = p.clips.map((c) => {
    const level = (levels[c.deck] ??= [])
    const t = (b: number) => time(c.start + b)
    const runs = c.runs.filter(([, , x, y]) => y > x)
    // A seek changes the waveform source while the fader stays open.
    // Drop the level to zero only across actual gaps in the performance.
    for (let i = 0; i < runs.length; i++) {
      const a = runs[i][0]
      while (i + 1 < runs.length && runs[i + 1][0] - runs[i][1] < 1e-5) i++
      const z = runs[i][1]
      level.push([t(a), 0], [t(a), valueAt(c.fader, a)])
      for (const [b, v] of c.fader) if (b > a && b < z) level.push([t(b), v])
      level.push([t(z), valueAt(c.fader, z)], [t(z), 0])
    }
    return runs.map(([a, z, trackStart, trackEnd]) => ({
      mixStart: t(a),
      mixEnd: t(z),
      trackStart,
      trackEnd,
    }))
  })
  return {
    entries: p.clips.map((c) => ({
      trackId: c.track,
      deck: c.deck,
      entryMixSec: time(c.start),
      exitMixSec: time(endOf(c)),
    })),
    routines: p.blocks
      .filter((b) => b.kind === 'Routine')
      .map((b) => displayBlock(p, b))
      .filter((b) => b.end > b.start)
      .map((b) => ({ slots: b.members, mixStartSec: time(b.start), mixEndSec: time(b.end) })),
    adjacencies: p.blocks
      .filter((b) => !b.parent && b.kind !== 'Routine')
      .map((b) => ({
        outDeck: byId.get(b.members[0])!.deck,
        inDeck: byId.get(b.members[1])!.deck,
        mixStartSec: time(b.start),
        mixEndSec: time(b.end),
        tempoReturnEndSec: time(b.end),
        kind: b.kind === 'Open' ? 'hardcut' : b.kind === 'Take' ? 'take' : 'transition',
      })),
    warnings: [],
    totalSec: time(extent(p)),
    segments,
    levels,
    modulate: p.clips.map(
      (c) =>
        ([l, r], width) =>
        (x) =>
          modulation(c, beatAt(p.tempo, l + ((r - l) * (x + 0.5)) / width) - c.start),
    ),
  }
}
