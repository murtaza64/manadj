import { trimEdge } from './clipEdge'
import { recoverBands } from './recoverBands'
import { rasterWindow } from './raster'
import { valueAt, endOf } from './model'
import { projectLadder } from './ladder'
import { describe, it, expect } from 'vitest'
import {
  allocate,
  insertJump,
  beatAt,
  group,
  move,
  position,
  resize,
  seconds,
  ungroup,
  type Clip,
  type Project,
} from './model'

function fixture(): Project {
  const clips: Clip[] = [0, 100, 180, 260].map((start, id) => ({
    id,
    track: 1 + (id % 3),
    name: 'Track ' + id,
    artist: '',
    bpm: 120,
    deck: id % 2 ? 'B' : 'A',
    start,
    length: 120,
    runs: [
      [0, 60, 0, 30],
      [60, 120, 10, 40],
    ],
    fader: [
      [0, 0],
      [10, 1],
      [100, 1],
      [120, 0],
    ],
    filter: [[0, 0.5]],
  }))
  return {
    clips,
    tempo: [
      [0, 120],
      [240, 174],
      [400, 128],
    ],
    blocks: clips.slice(1).map((c, i) => ({
      id: 'b' + i,
      kind: 'Transition',
      members: [i, i + 1],
      start: c.start,
      end: clips[i].start + 120,
      name: 'Blend',
    })),
  }
}

describe('continuous Set', () => {
  it('limits the routine band to its members even when the recording runs long', () => {
    const p = fixture()
    const routine = { ...p.blocks[1], kind: 'Routine' as const, start: 0, end: 390 }
    p.blocks.push(routine)
    expect(projectLadder(p).routines[0]).toMatchObject({
      mixStartSec: seconds(p.tempo, 100),
      mixEndSec: seconds(p.tempo, 300),
    })
    expect(routine.end).toBe(390)
  })
  it('maps both playheads to the same beat across linear BPM ramps', () => {
    const { tempo } = fixture()
    for (const beat of [0, 1, 100, 239.9, 240, 305, 400, 10248])
      expect(beatAt(tempo, seconds(tempo, beat))).toBeCloseTo(beat, 6)
  })
  it('preserves a backwards seek while moving only one appearance of a repeated track', () => {
    const p = fixture(),
      q = move(p, [0], 16, false)
    expect(q.clips.map((c) => c.start)).toEqual([16, 100, 180, 260])
    expect(position(q.clips[0], 75)).toBe(29.5)
    expect(position(q.clips[0], 76)).toBe(10)
    expect(p.clips[0].start).toBe(0)
  })
  it('ripples downstream timing and isolates deck overrides', () => {
    const q = move(fixture(), [1], -16, true, 'D')
    expect(q.clips.map((c) => c.start)).toEqual([0, 84, 164, 244])
    expect(q.blocks.map((b) => b.start)).toEqual([84, 164, 244])
    expect(q.clips[1]).toMatchObject({ deck: 'D', locked: true })
    expect(q.clips[3].locked).toBeUndefined()
  })
  it('reuses a free deck without cutting or mutating the old appearance', () => {
    const p = fixture()
    p.clips[2].start = 122
    expect(allocate(p).clips[2].deck).toBe('C')
    expect(p.clips[2].deck).toBe('A')
    expect(p.clips[0].length).toBe(120)
  })
  it('groups without rewriting playback or the next handover', () => {
    const p = fixture(),
      q = group(p, [0, 1, 2], 'routine')
    expect(q.clips).toBe(p.clips)
    expect(q.blocks.filter((b) => b.parent)).toHaveLength(2)
    expect(ungroup(q, 'routine')).toEqual(p)
  })
  it('trims incoming or outgoing fader edges without moving source audio', () => {
    const p = fixture(),
      b = p.blocks[0]
    const a = resize(p, b, 'start', 105),
      z = resize(p, b, 'end', 114)
    expect(a.clips[1].fader[0]).toEqual([5, 0])
    expect(z.clips[0].fader.at(-1)).toEqual([114, 0])
    expect(z.clips[0].runs).toBe(p.clips[0].runs)
  })
})

it('inserts a jump until the next recorded seek and leaves the original intact', () => {
  const c = fixture().clips[0]
  const result = insertJump(c, 20, -4)
  expect(position(result, 20)).toBe(8)
  expect(position(c, 20)).toBe(10)
  expect(position(result, 60)).toBe(10)
  expect(insertJump(c, 1, -4)).toBe(c)
})

it('keeps the ladder on the edited clock and the fader open across a seek', () => {
  const p = fixture()
  p.tempo = [
    [0, 120],
    [120, 160],
  ]
  const plan = projectLadder(p)
  const split = seconds(p.tempo, 60)
  expect(plan.segments[0][1]).toMatchObject({ mixStart: split, trackStart: 10 })
  expect(plan.levels.A).not.toContainEqual([split, 0])
  expect(plan.entries[0].exitMixSec).toBe(seconds(p.tempo, 120))
  expect(plan.modulate[0]([0, 0.01], 1)(0).scale).toBeLessThan(0.01)
})

it('restores only missing EQ lanes by appearance, preserving manual edits and timing', () => {
  const p = fixture(),
    source = fixture()
  const c = p.clips[0]
  c.start += 8
  c.eqLow = [[0, 0.5]]
  source.clips[0].eqLow = [[0, 0]]
  source.clips[0].eqMid = [[1, 0.3]]
  source.clips[2].eqHigh = [[0, 0.2]]
  source.clips[1].eqLow = [[0, 0.4]]
  source.clips[1].track++
  source.clips[3].eqLow = [[0, 0]]
  source.clips[3].length++
  source.clips.reverse()
  const { updated, count } = recoverBands(p, source)
  expect(count).toBe(2)
  expect(updated.clips[0]).toEqual({ ...c, eqMid: [[1, 0.3]] })
  expect(updated.clips[2].eqHigh).toEqual([[0, 0.2]])
  expect(c.eqMid).toBeUndefined()
  const all = recoverBands(p, source, true)
  expect(all.count).toBe(3)
  expect(all.updated.clips[0].eqLow).toEqual([[0, 0]])
  expect(c.eqLow).toEqual([[0, 0.5]])
  expect(recoverBands(updated, source).updated).toBe(updated)
})
it('extends the intro up to source zero without moving later jumps, EQ or other tracks', () => {
  const p = fixture(),
    c = p.clips[1]
  c.runs[0] = [0, 60, 10, 40]
  c.eqLow = [
    [0, 0],
    [32, 0.5],
  ]
  const next = trimEdge(p, c, 'start', -30)
  const clip = next.clips.find((x) => x.id === 1)!
  expect(clip.start).toBe(80)
  expect(endOf(clip)).toBe(endOf(c))
  expect(position(clip, 80)).toBe(0)
  expect(position(clip, 160)).toBe(position(c, 160))
  expect(valueAt(clip.fader, 12)).toBe(1)
  expect(valueAt(clip.eqLow!, 52)).toBe(0.5)
  expect(next.clips.find((x) => x.id === 2)?.start).toBe(180)
  expect(next.blocks[0].start).toBe(80)
})
it('clamps an extended outro to EOF and trims across a jump without stale points', () => {
  const p = fixture(),
    c = p.clips[1]
  const longer = trimEdge(p, c, 'end', 40, 45).clips.find((x) => x.id === 1)!
  expect(longer.length).toBe(130)
  expect(longer.runs.at(-1)?.[3]).toBe(45)
  const cut = trimEdge(p, c, 'start', 70).clips.find((x) => x.id === 1)!
  expect(cut.runs).toEqual([[0, 50, 15, 40]])
  expect(cut.fader.at(-1)?.[0]).toBe(50)
  expect(cut.fader[0]).toEqual([0, 0])
})
it('reuses the raster while panning and bounds the amount drawn at high zoom', () => {
  expect(rasterWindow(12, 800, 4, 5000)).toEqual(rasterWindow(17, 800, 4, 5000))
  expect(rasterWindow(15, 800, 800, 5000).width).toBeLessThan(1824)
})
