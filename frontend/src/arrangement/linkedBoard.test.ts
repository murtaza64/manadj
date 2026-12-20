import { describe, expect, it } from 'vitest'
import { defaultClipSpec } from '../export/clipSpec'
import { parseClipSource } from '../export/clipEvents'
import { remapBoard, setSource, timing } from './linkedBoard'
import type { Project } from './model'

const source = setSource(6, 'live')
const project = (offset: number) =>
  ({
    clips: [0, 32, 64].map((start, id) => ({
      id,
      track: 901,
      name: 'Test',
      artist: 'Artist',
      bpm: 174,
      length: 32,
      deck: 'A',
      runs: [[0, 32, 0, 11]],
      fader: [[0, 1]],
      filter: [[0, 0.5]],
      start: id ? start + offset : start,
    })),
    tempo: [[0, 174]],
    blocks: [],
  }) as Project
const point = (time: number) => ({
  time,
  clipTime: time,
  typedAt: 1234,
  playing: true,
  scene: 2,
  tracks: ['B'],
})
const spec = defaultClipSpec(source)
spec.viz.cues = [0, 5, 12, 24].map((atSec) => ({ atSec, presetId: 'test' }))
const board = {
  ...timing(project(0)),
  spec,
  notes: [{ id: '1', text: 'test', start: point(9), end: point(15) }],
}
describe('Set storyboards', () => {
  it('keeps live links distinct from saved revisions', () => {
    expect(parseClipSource('set:6@live')).toEqual(source)
    expect(parseClipSource('set:6@3')).toEqual(setSource(6, 3))
    expect(parseClipSource('set:6@0')).toBeNull()
  })
  it('ripples by appearance and moves note endpoints independently without drifting', () => {
    const updated = remapBoard(board, project(16), source)
    const delta = (16 * 60) / 174
    expect(updated.spec.viz.cues.slice(0, 2)).toEqual(spec.viz.cues.slice(0, 2))
    expect(updated.spec.viz.cues[2].atSec).toBeCloseTo(12 + delta)
    expect(updated.notes[0].start).toEqual(board.notes[0].start)
    expect(updated.notes[0].end.time).toBeCloseTo(15 + delta)
    expect(updated.notes[0].end.typedAt).toBe(1234)
    expect(remapBoard(updated, project(16), source)).toEqual(updated)
    expect(remapBoard(updated, project(0), source).notes[0].end.time).toBeCloseTo(15)
    expect(board.spec.viz.cues[2].atSec).toBe(12)
  })
  it('maintains clip-relative offsets after a trim and a ripple', () => {
    const trimmed = { ...board, spec: { ...spec, range: { startSec: 12, endSec: 26 } } }
    const updated = remapBoard(trimmed, project(16), source)
    expect(updated.spec.range?.startSec).toBeCloseTo(12 + (16 * 60) / 174)
    expect(updated.spec.viz.cues[1].atSec).toBeCloseTo(5)
  })
})
