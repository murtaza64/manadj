import { it, expect } from 'vitest'
import { clipGrid, setLadder } from './meter'
import type { TrackMeter } from '../routines/routineEditorModel'
import type { Clip } from './model'

const meter: TrackMeter = {
  beats: [0, 1, 2, 3, 4],
  downbeats: [0, 2, 4],
  downs: new Map([0, 2, 4].map((t, i) => [t, { tier: 2, barIndex: i, parenthetical: i === 1 }])),
  resetMarks: [2],
  tierBars: [1, 2, 4],
  topBars: 4,
}
const clip: Clip = {
  id: 1,
  track: 1,
  deck: 'A',
  name: 'one',
  artist: '',
  bpm: 120,
  start: 10.2,
  length: 14,
  runs: [
    [0, 8, 0, 4],
    [8, 14, 0, 4],
  ],
  fader: [
    [0, 1],
    [14, 1],
  ],
  filter: [[0, 0.5]],
}
it('keeps repeated bars and meter resets on the audio through a seek and rate change', () => {
  const grid = clipGrid(clip, meter, 32)
  expect(grid.resets).toEqual([14.2, 21.2])
  expect(grid.marks.filter((m) => m.parenthetical).map((m) => m.beatR)).toEqual([14.2, 21.2])
  expect(clipGrid(clip, undefined, 32).marks.every((m) => Number.isInteger(m.beatR))).toBe(true)
})
it('hands off the ruler when the outgoing fader closes, even with an extended tail', () => {
  const other: Clip = { ...clip, id: 2, track: 2, start: 13.2, deck: 'B' }
  const grid = setLadder(
    [
      {
        ...clip,
        fader: [
          [0, 1],
          [4.5, 0],
          [14, 0],
        ],
      },
      other,
    ],
    new Map([
      [1, meter],
      [2, meter],
    ]),
    28,
  )
  expect(grid.marks.map((m) => m.beatR)).toContain(17.2)
  expect(grid.marks.map((m) => m.beatR)).not.toContain(18.2)
})
