import { beatAt, seconds, type Point, type Project } from './model'
import { loadClipSpec, sourceKey, type ClipSpec, type ClipSource } from '../export/clipSpec'
import { readNotes, type ClipNote, type FeedbackPoint } from '../export/feedbackModel'

type Timing = { tempo: Point[]; starts: [number, number, number][] }
export type LinkedBoard = Timing & { spec: ClipSpec; notes: ClipNote[] }
export function timing(p: Project): Timing {
  return { tempo: p.tempo, starts: p.clips.map((c) => [c.id, c.track, c.start]) }
}
export const setSource = (id: number, revision: number | 'live'): ClipSource => ({
  kind: 'set',
  uuid: id + '@' + revision,
})
export const isLive = (s: ClipSource | null) => s?.kind === 'set' && s.uuid.endsWith('@live')

// Anchor points to the most recent track entrance in the original timeline.
// Appearance IDs distinguish repeats of the same record. Keep offsets in beats.
export function remapBoard(board: LinkedBoard, p: Project, source: ClipSource): LinkedBoard {
  const next = timing(p)
  const current = new Map(p.clips.map((c) => [c.id, c]))
  const anchors = board.starts.flatMap(([id, track, start]) => {
    const c = current.get(id)
    return c?.track === track ? [{ start, delta: c.start - start }] : []
  })
  const shift = (sec: number) => {
    const beat = beatAt(board.tempo, sec)
    let delta = 0
    for (const a of anchors) {
      if (a.start > beat + 1e-6) break
      delta = a.delta
    }
    if (!delta && board.tempo.length === 1 && p.tempo.length === 1 && board.tempo[0][1] === p.tempo[0][1])
      return sec
    return seconds(p.tempo, Math.max(0, beat + delta))
  }
  const { spec } = board
  const origin = spec.range?.startSec ?? 0
  const start = spec.range ? shift(origin) : 0
  const range = spec.range ? { startSec: start, endSec: shift(spec.range.endSec) } : null
  if (range && range.endSec <= start) throw Error('Clip range collapsed. Check the Set timing.')
  const cues = spec.viz.cues
    .map((c) => ({ ...c, atSec: c.atSec === 0 ? 0 : Math.max(0, shift(origin + c.atSec) - start) }))
    .sort((a, b) => a.atSec - b.atSec)
  const point = (v: FeedbackPoint) => {
    const time = shift(v.time)
    return {
      ...v,
      time,
      clipTime: time - start,
      cueSec: v.cueSec == null ? undefined : shift(origin + v.cueSec) - start,
    }
  }
  const notes = board.notes
    .map((n) => ({ ...n, start: point(n.start), end: point(n.end) }))
    .sort((a, b) => a.start.time - b.start.time)
  return { ...next, spec: { ...spec, source, range, viz: { ...spec.viz, cues } }, notes }
}

export function linkedBoard(
  id: number,
  revision: number,
  base: Project,
  p: Project,
  destination: number | 'live',
): LinkedBoard {
  const source = setSource(id, revision)
  const board = p.storyboard ?? {
    ...timing(base),
    spec: loadClipSpec(source),
    notes: readNotes('manadj-clip-note:' + encodeURIComponent(sourceKey(source)) + ':'),
  }
  return remapBoard(board, p, setSource(id, destination))
}
const positions = new Map<number, number>()
export function rememberTime(id: number, time: number) {
  positions.set(id, time)
}
export function sharedTime(id: number) {
  return positions.get(id)
}
