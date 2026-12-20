import { linkedBoard, rememberTime, sharedTime, setSource } from './linkedBoard'
import { openClipEditor } from '../export/clipEvents'
import { DraftWriter } from './DraftWriter'
import { useMeters } from './useMeters'
import { clipGrid, setLadder } from './meter'
import { BeatRuler } from './BeatRuler'
import { PracticeFlag } from '../sets/PracticeFlag'
import { TakeActions } from './TakeActions'
import { trimEdge } from './clipEdge'
import { RecoverEq } from './RecoverEq'
import { TrimKnob } from '../routines/TrimKnob'
import { getBpmColor } from '../utils/displayColors'
import { LaneStrip, LaneToggles } from '../routines/LaneStrip'
import { deleteSelected } from '../editor/laneSelection'
import { Strip, CompactStrip } from './Strip'
import { SLOT_LANE_ORDER, slotLaneColors } from '../routines/routineEditorModel'
import { OverviewLadder } from '../sets/OverviewLadder'
import { displayBlock, projectLadder } from './ladder'
import { insertJump, beatAt } from './model'
import '../routines/routineEditor.css'
import { useMixer } from '../hooks/useMixer'
import { registerSurface, unregisterSurface } from '../playback/audibleSurface'
import { saveArrangement, readArrangement } from './revisions'
import type { Navigation } from './Source'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  type PointerEvent as PE,
  type CSSProperties,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { PLAN_DECKS, type PlanDeck } from '../sets/planner'
import { DECK_COLORS } from '../theme/deckColors'
import { Audition } from './audition'
import { Wave } from './Wave'
import {
  allocate,
  clamp,
  conflicts,
  endOf,
  envelope,
  extent,
  group,
  move,
  point,
  resize,
  seconds,
  ungroup,
  valueAt,
  type Clip,
  type Control,
  type Project,
  type Block,
} from './model'

const colors = {
  Routine: '#a7f567',
  Transition: '#67aaff',
  Take: '#ffd454',
  Cameo: '#ff9147',
  Open: '#898b9c',
}
const label = (k: string) =>
  k === 'Routine' ? '◆' : k === 'Transition' ? '⇄' : k === 'Take' ? '●' : k === 'Cameo' ? '◐' : '◇'
const tint = (color: string) => ({ '--tint': color }) as CSSProperties
const clock = (s: number) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0')
const coord = (n: number) => Math.round(n * 100) / 100

const gutter = 208
const defaults: Control[] = ['fader', 'eqLow', 'filter']

function layout(blocks: Block[]) {
  const ends: number[] = []
  return [...blocks]
    .sort((a, b) => a.start - b.start)
    .map((b) => {
      let row = ends.findIndex((e) => e <= b.start)
      if (row < 0) row = ends.length
      ends[row] = b.end
      return { b, row }
    })
}
function gesture(e: PE, update: (ev: PointerEvent) => void, finish?: () => void) {
  e.preventDefault()
  e.stopPropagation()
  const up = () => {
    window.removeEventListener('pointermove', update)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    window.removeEventListener('blur', up)
    finish?.()
  }
  window.addEventListener('pointermove', update)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
  window.addEventListener('blur', up)
}

export function Editor({
  initial,
  name,
  nav,
  revision,
  draft,
  draftToken,
}: {
  initial: Project
  name: string
  nav: Navigation
  revision: number
  draft?: Project | null
  draftToken?: string
}) {
  const mixer = useMixer()
  const [bus] = useState(() => new Audition(mixer.arrangementPort()))
  const client = useQueryClient()
  const target = nav.source
  const source = 'setId' in target ? 'set:' + target.setId : 'session:' + target.sessionUuid
  const [base, mark] = useState({ project: initial, revision })
  const [pending, saveStatus] = useState(false)
  const [stamp, saved] = useState('')
  const [writer] = useState(() => new DraftWriter(source, revision, initial, draft, draftToken, saved))
  const [p, set] = useState<Project>(() => writer.project)
  const [newName, rename] = useState(name)
  const [failure, report] = useState('')

  const [undo, setUndo] = useState<Project[]>([]),
    [redo, setRedo] = useState<Project[]>([])
  const [resumeTime] = useState(() => 'setId' in target ? sharedTime(target.setId) : undefined)
  const initialBeat = resumeTime == null ? p.clips[0].start : clamp(beatAt(p.tempo,resumeTime),0,extent(p))
  const [ids, select] = useState(() => [p.clips.filter(c=>c.start<=initialBeat).at(-1)?.id ?? p.clips[0].id])
  const [blockId, choose] = useState(''),
    [expanded, expand] = useState<string[]>([])
  const [control, mode] = useState<'pan' | 'jump' | 'move'>('move')
  const [opened, openLanes] = useState<Partial<Record<PlanDeck, Control[]>>>({})
  const trimGesture = useRef<number | null>(null)
  const [editing, setEditing] = useState<Record<string, boolean>>({})
  const [laneSelection, setLaneSelection] = useState<{ id: number; lane: Control; indices: number[] } | null>(
    null,
  )
  const [jumpEdit, setJump] = useState<{ id: number; at: number; beats: number } | null>(null)
  const [ripple, toggle] = useState(true),
    [snap, grid] = useState(1)
  const [playing, status] = useState(''),
    [menu, show] = useState(false)
  const { data: sessions } = useQuery({ queryKey: ['sessions'], queryFn: api.sessions.list, enabled: menu })
  const { data: sets } = useQuery({ queryKey: ['sets'], queryFn: api.sets.list, enabled: menu })
  const [scroll, pan] = useState(() => Math.max(0, initialBeat - 100))
  const [span, scale] = useState(320),
    [head, seek] = useState(initialBeat)
  const [following, setFollowing] = useState(true)
  const ladder = useMemo(() => projectLadder(p), [p])
  const mixTime = useRef(0)
  useLayoutEffect(() => {
    mixTime.current = seconds(p.tempo, head)
    if ('setId' in target) rememberTime(target.setId, mixTime.current)
  }, [p.tempo, head])
  const detail = useRef({ left: 0, center: 0, right: 0 })
  const editorClock = useMemo(
    () => ({
      getMixTime: () => mixTime.current,
      getDetail: () => detail.current,
      setFollow: setFollowing,
    }),
    [],
  )
  const tracks = useMemo(
    () => new Map(p.clips.map((c) => [c.track, { title: c.name, filename: c.name }])),
    [p.clips],
  )
  const trackIds = [...tracks.keys()].sort((a, b) => a - b)
  const { data: hot } = useQuery({
    queryKey: ['arrangement-cues', trackIds],
    queryFn: () => api.hotcues.getBulk(trackIds),
  })
  const cues = useMemo(
    () => new Map(Object.entries(hot ?? {}).map(([id, list]) => [Number(id), list])),
    [hot],
  )
  const seekLadder = useRef<(t: number) => void>(() => {})
  useLayoutEffect(() => {
    seekLadder.current = (t) => {
      const beat = clamp(beatAt(p.tempo, t), 0, total)
      const resume = playing === 'Playing'
      jump(beat)
      if (resume) void bus.start(p, beat, follow, status)
    }
  })
  const selectEntry = useRef<(i: number, extend: boolean) => void>(() => {})
  useLayoutEffect(() => {
    selectEntry.current = (i, extend) => pick(p.clips[i], extend)
  })
  const onSelectEntry = useMemo(() => (i: number, extend: boolean) => selectEntry.current(i, extend), [])
  const onLadderSeek = useMemo(() => (t: number) => seekLadder.current(t), [])
  const [width, setWidth] = useState(900)
  const main = useRef<HTMLDivElement>(null),
    list = useRef<HTMLElement>(null)
  const first = p.clips.find((c) => ids.includes(c.id)) ?? p.clips[0]
  const block = p.blocks.find((b) => b.id === blockId)
  const total = extent(p),
    visible = Math.min(span, total),
    start = clamp(scroll, 0, total - visible)
  useLayoutEffect(() => {
    detail.current = {
      left: seconds(p.tempo, start),
      center: seconds(p.tempo, start + visible / 2),
      right: seconds(p.tempo, start + visible),
    }
  }, [p.tempo, start, visible])
  const px = width / visible,
    left = (b: number) => (b - start) * px
  const meters = useMeters(p.clips)
  const globalMeter = useMemo(() => setLadder(p.clips, meters, total), [p.clips, meters, total])
  const grids = useMemo(
    () => new Map(p.clips.map((c) => [c.id, clipGrid(c, meters.get(c.track), px)])),
    [p.clips, meters, px],
  )
  const danger = useMemo(() => conflicts(p), [p])
  const shown = layout(p.blocks.filter((b) => !b.parent || expanded.includes(b.parent)))
  const timeline = layout(shown.map(({ b }) => displayBlock(p, b)).filter((b) => b.end > b.start))
  const tier = Math.max(1, ...timeline.map((o) => o.row + 1))
  const inView = (a: number, z: number) => a < start + visible && z > start
  useLayoutEffect(() => {
    const el = main.current!
    const size = () => setWidth(Math.max(100, el.clientWidth - gutter))
    const ro = new ResizeObserver(size)
    const preventScroll = (e: WheelEvent) => {
      if (
        (e.target as Element).closest('.rt-sp-trim .perf-knob') ||
        e.ctrlKey ||
        e.metaKey ||
        el.dataset.mode === 'pan' ||
        e.shiftKey ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY)
      )
        e.preventDefault()
    }
    el.addEventListener('wheel', preventScroll, { passive: false })
    ro.observe(el)
    size()
    return () => {
      el.removeEventListener('wheel', preventScroll)
      ro.disconnect()
    }
  }, [])
  const transport = useRef(play)
  useLayoutEffect(() => {
    transport.current = play
  })
  useEffect(() => {
    registerSurface('arrangement', {
      transport: { togglePlay: () => transport.current() },
      silence: () => bus.silence(),
    })
    return () => {
      bus.stop()
      unregisterSurface('arrangement')
    }
  }, [bus])
  async function persist() {
    if (pending) return
    const creating = 'sessionUuid' in target
    const title = creating ? newName : name
    if (!title?.trim()) return
    report('')
    saveStatus(true)
    try {
      await writer.pause()
      const document = 'setId' in target && (base.revision || p.storyboard)
        ? {...p,storyboard:linkedBoard(target.setId,base.revision,base.project,p,base.revision+1)}
        : p
      const result = await saveArrangement(target, base.revision, document, title.trim(), writer.token)
      if (document !== p) set(current => current === p ? document : current)
      mark({ project: document, revision: result.revision })
      writer.resume({ project: document, revision: result.revision, previous: p })
      if (creating) {
        void client.invalidateQueries({ queryKey: ['sets'] })
        nav.onOpen({ setId: result.set_id })
      }
    } catch (err) {
      writer.resume()
      report(err instanceof Error ? err.message : 'Save failed')
    } finally {
      saveStatus(false)
    }
  }
  async function restore(value: number) {
    if (!('setId' in target)) return
    report('')
    saveStatus(true)
    try {
      const past = await readArrangement(target.setId, value)
      if (past.document) {
        change(past.document)
        select([past.document.clips[0].id])
        choose('')
        pan(0)
        seek(0)
      }
    } catch (err) {
      report(err instanceof Error ? err.message : 'Revision unavailable')
    } finally {
      saveStatus(false)
    }
  }
  useLayoutEffect(() => writer.edit(p), [writer, p])
  useEffect(() => {
    const flush = () => writer.flush()
    window.addEventListener('pagehide', flush)
    window.addEventListener('online', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('online', flush)
      flush()
    }
  }, [writer])
  const selectedId = ids[0]
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedId])
  const viewport = useRef({ start, visible, total, detached: false })
  useLayoutEffect(() => {
    Object.assign(viewport.current, { start, visible, total })
  }, [start, visible, total])
  // The audio clock keeps ticking while the user inspects another phrase.
  // Overview follow is independent: it still tracks the detail viewport.
  function manualPan(next: number) {
    const x = clamp(next, 0, total - visible)
    if (x !== start) viewport.current.detached = true
    pan(x)
  }
  function follow(b: number) {
    seek(b)
    const v = viewport.current
    if (v.detached) return
    if (b < v.start || b > v.start + v.visible * 0.88)
      pan(clamp(b - v.visible * 0.15, 0, v.total - v.visible))
  }
  function checkpoint() {
    bus.stop()
    setJump(null)
    setUndo([...undo.slice(-59), p])
    setRedo([])
  }
  function change(next: Project) {
    if (next === p) return
    checkpoint()
    set(next)
  }
  function history(back: boolean) {
    const target = (back ? undo : redo).at(-1)
    if (!target) return
    bus.stop()
    setJump(null)
    setUndo(back ? undo.slice(0, -1) : [...undo, p])
    setRedo(back ? [...redo, p] : redo.slice(0, -1))
    setLaneSelection(null)
    set(target)
    choose('')
    select([target.clips.find((c) => c.id === first.id)?.id ?? target.clips[0].id])
    seek(Math.min(head, extent(target)))
  }
  function play() {
    if (playing === 'Playing' || playing === 'Loading') bus.stop()
    else void bus.start(p, head >= total ? 0 : head, follow, status)
  }
  function jump(beat: number) {
    viewport.current.detached = false
    setFollowing(true)
    const target = clamp(beat, 0, total)
    bus.stop()
    seek(target)
    if (target < start || target > start + visible) pan(target - visible * 0.3)
  }
  function zoom(
    size: number,
    at = head >= start && head <= start + visible ? head : start + visible / 2,
    fraction = 0.35,
  ) {
    const next = clamp(size, Math.min(8, total), total)
    const left = clamp(at - fraction * next, 0, total - next)
    if (head < left || head > left + next) viewport.current.detached = true
    pan(left)
    scale(next)
  }
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).matches('input,select,textarea')) return
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.code === 'KeyV') mode('move')
        if (e.code === 'KeyH') mode('pan')
        if (e.code === 'KeyJ') mode('jump')
      }
      if (e.code === 'Space') {
        e.stopPropagation()
        e.preventDefault()
        play()
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && laneSelection) {
        e.preventDefault()
        e.stopPropagation()
        const { id, lane, indices } = laneSelection
        const c = p.clips.find((o) => o.id === id)
        if (
          c &&
          editing[c.deck + lane] &&
          (opened[c.deck] ?? defaults).includes(lane) &&
          inView(c.start, endOf(c))
        ) {
          const points = deleteSelected(
            envelope(c, lane).map(([x, y]) => ({ x, y })),
            indices,
          ).map(({ x, y }) => [x, y])
          change({ ...p, clips: p.clips.map((o) => (o === c ? { ...c, [lane]: points } : o)) })
        }
        setLaneSelection(null)
        return
      }
      if (e.key === 'Escape') {
        if (laneSelection) {
          setLaneSelection(null)
          return
        }
        show(false)
        setJump(null)
        choose('')
        mode('move')
      }
      if (e.key === 'z' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        history(!e.shiftKey)
      }
      if (e.key === '=' || e.key === '+') zoom(visible / 2)
      if (e.key === '-') zoom(visible * 2)
    }
    window.addEventListener('keydown', down, true)
    return () => window.removeEventListener('keydown', down, true)
  })
  function scrub(e: PE) {
    viewport.current.detached = false
    setFollowing(true)
    const rect = e.currentTarget.getBoundingClientRect()
    const resume = playing === 'Playing'
    bus.stop()
    let target = head
    const drag = (ev: { clientX: number }) => {
      target = clamp(start + ((ev.clientX - rect.left) / rect.width) * visible, 0, total)
      seek(target)
    }
    drag(e)
    gesture(e, drag, () => {
      if (resume) void bus.start(p, target, follow, status)
    })
  }
  function edit(e: PE, fn: (ev: PointerEvent) => Project, instant = false) {
    let changed = false
    const drag = (ev: PointerEvent) => {
      if (!instant && !changed && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
      if (!changed) {
        checkpoint()
        changed = true
      }
      set(fn(ev))
    }
    if (instant) drag(e.nativeEvent)
    gesture(e, drag)
  }
  const quant = (n: number, ev: PointerEvent) => (snap && !ev.shiftKey ? Math.round(n / snap) * snap : n)
  const delta = (e: PE, ev: PointerEvent) => quant((ev.clientX - e.clientX) / px, ev)
  async function openBoard(id:number) {
    bus.stop()
    saveStatus(true)
    try {
      await writer.drain()
      rememberTime(id, seconds(p.tempo,head))
      openClipEditor(setSource(id,'live'))
    } catch(e) { report((e as Error).message) }
    finally { saveStatus(false) }
  }
  function pick(c: Clip, range = false, focus = false) {
    choose('')
    if (range) {
      const a = p.clips.indexOf(first),
        b = p.clips.indexOf(c)
      select(p.clips.slice(Math.min(a, b), Math.max(a, b) + 1).map((o) => o.id))
    } else select([c.id])
    if (focus) {
      jump(c.start)
      pan(c.start - visible * 0.2)
    }
  }
  function pickBlock(b: Block, focus = false) {
    choose(b.id)
    select(b.members)
    if (focus) {
      jump(b.start)
      pan(b.start - visible * 0.2)
    }
  }
  function clipDown(e: PE, c: Clip) {
    if (e.button !== 0) return
    if (control === 'move') {
      pick(c, e.shiftKey)
      if (e.shiftKey) return
      edit(e, (ev) => {
        const lane = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-deck]')
          ?.dataset.deck as PlanDeck | undefined
        return move(p, [c.id], delta(e, ev), ripple !== ev.altKey, lane === c.deck ? undefined : lane)
      })
    } else if (control === 'jump') {
      e.stopPropagation()
      placeJump(e, c)
    }
  }
  function placeJump(e: { clientX: number; shiftKey: boolean }, c: Clip) {
    const raw = start + (e.clientX - main.current!.getBoundingClientRect().left - gutter) / px
    const at = (e.shiftKey ? raw : Math.round(raw)) - c.start
    const next = insertJump(c, at, -4)
    if (next === c) return
    change({ ...p, clips: p.clips.map((o) => (o === c ? next : o)) })
    setJump({ id: c.id, at, beats: -4 })
  }
  function adjustJump(beats: number) {
    if (!jumpEdit) return
    const c = p.clips.find((o) => o.id === jumpEdit.id)
    if (c) {
      const next = insertJump(c, jumpEdit.at, beats - jumpEdit.beats)
      if (next !== c) change({ ...p, clips: p.clips.map((o) => (o === c ? next : o)) })
    }
    setJump(null)
  }
  function flag(b: Block, toggle = false) {
    if (!('setId' in target) || b.members.length !== 2 || b.kind === 'Cameo') return null
    const [a, z] = b.members.map((id) => p.clips.find((c) => c.id === id)?.track)
    return a && z ? <PracticeFlag setId={target.setId} a={a} b={z} toggle={toggle} /> : null
  }
  const active = block?.kind === 'Routine' ? block : undefined
  const canGroup =
    ids.length >= 3 &&
    !p.blocks.some((b) => b.kind === 'Routine' && b.members.slice(1, -1).some((n) => ids.includes(n)))
  const [dragId, dragRow] = useState<number>()
  const currentTime = clock(seconds(p.tempo, head))
  const bars = (a: number, z: number) => ({ left: left(a), width: Math.max(2, (z - a) * px) })
  const tempoY = (b: number) => clamp(17 - (valueAt(p.tempo, b) - p.tempo[0][1]) * 0.8, 3, 31)
  return (
    <div
      className="studio routine-editor"
      onPointerDownCapture={(e) => {
        if (!(e.target as Element).closest('.editor-lanehit')) setLaneSelection(null)
      }}
    >
      <header className="re-header">
        <button className="btn btn-mini" disabled={pending} onClick={nav.onClose}>
          ‹ Back
        </button>
        <span className="re-kind">◆ SET</span>
        <button className="btn btn-mini" onClick={() => show(!menu)}>
          {'sessionUuid' in target ? 'Session' : name} ▾
        </button>
        {'sessionUuid' in target && (
          <input
            aria-label="New Set name"
            maxLength={256}
            value={newName}
            disabled={pending}
            onChange={(e) => rename(e.target.value)}
          />
        )}
        <small>
          {p.clips.length} tracks · {clock(seconds(p.tempo, total))}
        </small>
        <div className="space" />
        <small>{failure || stamp}</small>
        {'setId' in target && base.revision > 0 && p.clips.some((c) => !c.eqLow || !c.eqMid || !c.eqHigh) && (
          <RecoverEq id={target.setId} project={p} disabled={pending} apply={change} />
        )}
        {'setId' in target && base.revision > 0 && (
          <button className="btn btn-mini" disabled={pending}
            title="Edit the storyboard with the current Set draft"
            onClick={() => void openBoard(target.setId)}>Storyboard</button>
        )}
        {base.revision > 0 && (
          <select
            disabled={pending}
            aria-label="Load revision as draft"
            value=""
            onChange={(e) => void restore(Number(e.target.value))}
          >
            <option disabled value="">
              Rev {base.revision}
            </option>
            {Array.from({ length: base.revision }, (_, i) => (
              <option key={i} value={base.revision - i}>
                Load rev {base.revision - i}
              </option>
            ))}
          </select>
        )}
        <button
          className="btn btn-mini"
          disabled={pending || !newName.trim() || (!!base.revision && p === base.project)}
          onClick={() => void persist()}
        >
          {pending ? 'Saving…' : 'sessionUuid' in target ? 'Create Set' : 'Save version'}
        </button>
        <button
          className="btn btn-mini"
          disabled={pending || p === base.project}
          onClick={() => {
            change(base.project)
            choose('')
            select([base.project.clips[0].id])
            seek(0)
            pan(0)
          }}
        >
          Reset
        </button>
      </header>
      {menu && (
        <div className="sources">
          <button className="btn btn-mini" onClick={() => show(false)}>
            Close ×
          </button>
          <h3>Sets</h3>
          {sets?.map((s) => (
            <button
              className="btn btn-mini"
              key={s.id}
              disabled={pending}
              onClick={() => {
                show(false)
                nav.onOpen({ setId: s.id })
              }}
            >
              {s.name}
            </button>
          ))}
          <h3>Open Session as local Set</h3>
          {sessions?.map((s) => (
            <button
              className="btn btn-mini"
              key={s.uuid}
              disabled={pending}
              onClick={() => {
                show(false)
                nav.onOpen({ sessionUuid: s.uuid })
              }}
            >
              {new Date(s.started_at).toLocaleString()} · {s.take_count} Takes
            </button>
          ))}
        </div>
      )}
      <div className="re-transport toolbar">
        <button
          aria-label={playing === 'Playing' ? 'Pause' : 'Play'}
          className={'play re-play' + (playing === 'Playing' ? ' on' : '')}
          onClick={play}
        >
          {playing === 'Playing' ? 'Ⅱ' : playing === 'Loading' ? '…' : '▶'}
        </button>
        <span className="re-modebar">
          {(['move', 'pan', 'jump'] as const).map((m, i) => (
            <button key={m} className={'re-modebtn' + (control === m ? ' on' : '')} onClick={() => mode(m)}>
              {m === 'move' ? 'select' : m} <kbd>{'VHJ'[i]}</kbd>
            </button>
          ))}
        </span>
        <button
          className="btn btn-mini re-beat"
          title="Center and follow playhead"
          onClick={() => {
            viewport.current.detached = false
            pan(clamp(head - visible / 2, 0, total - visible))
          }}
        >
          {head < start ? '← ' : ''}
          {coord(head)} b · {currentTime}
          {head > start + visible ? ' →' : ''}
        </button>
        <span className="re-history">
          {' '}
          <button className="re-histbtn" title="Undo" disabled={!undo.length} onClick={() => history(true)}>
            ↶
          </button>
          <button className="re-histbtn" title="Redo" disabled={!redo.length} onClick={() => history(false)}>
            ↷
          </button>
        </span>
        {p !== base.project && <span className="re-edited">✎ edited</span>}
        <label className="re-bpm">
          @{' '}
          <input
            aria-label="Tempo at playhead"
            type="number"
            min={40}
            max={250}
            step="any"
            key={valueAt(p.tempo, head)}
            defaultValue={coord(valueAt(p.tempo, head))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={(e) => {
              const v = e.target.valueAsNumber
              if (v >= 40 && v <= 250 && v !== coord(valueAt(p.tempo, head)))
                change({ ...p, tempo: point(p.tempo, head, v) })
              else e.target.value = String(coord(valueAt(p.tempo, head)))
            }}
          />{' '}
          BPM
        </label>
        <button className={'rt-fit' + (ripple ? ' on' : '')} onClick={() => toggle(!ripple)}>
          Ripple
        </button>
        <label>
          Snap{' '}
          <select value={snap} onChange={(e) => grid(+e.target.value)}>
            {[0, 0.25, 1, 4, 8, 16, 32].map((n) => (
              <option key={n} value={n}>
                {n ? n + ' b' : 'Off'}
              </option>
            ))}
          </select>
        </label>
        <i />
        {active ? (
          <>
            <button
              className="btn btn-mini"
              onClick={() =>
                expand(
                  expanded.includes(active.id)
                    ? expanded.filter((id) => id !== active.id)
                    : [...expanded, active.id],
                )
              }
            >
              {expanded.includes(active.id) ? 'Collapse' : 'Expand'}
            </button>
            <button
              className="btn btn-mini"
              onClick={() => {
                change(ungroup(p, active.id))
                choose('')
              }}
            >
              Ungroup
            </button>
          </>
        ) : (
          <button
            className="btn btn-mini"
            disabled={!canGroup}
            title="Shift-click a range of at least three tracks"
            onClick={() => {
              const id = crypto.randomUUID(),
                next = group(p, ids, id)
              if (next !== p) {
                change(next)
                choose(id)
              }
            }}
          >
            Group {ids.length > 1 ? ids.length : ''}
          </button>
        )}
        <button
          className="btn btn-mini"
          title="Duplicate this appearance at the end"
          onClick={() => {
            const c = { ...first, id: Math.max(...p.clips.map((o) => o.id)) + 1, start: total, locked: false }
            change(allocate({ ...p, clips: [...p.clips.map((o) => ({ ...o })), c] }))
            pick(c, false, true)
          }}
        >
          Duplicate
        </button>
        <div className="space" />
        <button className="btn btn-mini" onClick={() => zoom(visible * 2)}>
          −
        </button>
        <button className="btn btn-mini" onClick={() => zoom(visible / 2)}>
          +
        </button>
        <button className="btn btn-mini" onClick={() => zoom(total, 0, 0)}>
          Fit Set
        </button>
      </div>
      <div className="workspace re-body">
        <main
          className="rt-timeline"
          data-mode={control === 'move' ? 'select' : control}
          ref={main}
          onWheel={(e) => {
            const x = clamp((e.clientX - e.currentTarget.getBoundingClientRect().left - gutter) / width, 0, 1)
            if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey)
              manualPan(start + (e.deltaX || e.deltaY) / px)
            else if (e.ctrlKey || e.metaKey || control === 'pan')
              zoom(visible * Math.exp(e.deltaY * 0.01), start + x * visible, x)
          }}
        >
          <div className="rt-ruler">
            <BeatRuler globalMeter={globalMeter} start={start} visible={visible} px={px} scrub={scrub} />
            <div className="lane tempo">
              <b>TEMPO</b>
              <div
                title="Drag vertically to set a tempo point · Right click a point to remove"
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  const rect = e.currentTarget.getBoundingClientRect()
                  const raw = start + (e.clientX - rect.left) / px
                  const at =
                    p.tempo.find(([x]) => Math.abs(raw - x) * px < 6)?.[0] ?? clamp(Math.round(raw), 0, total)
                  const v = valueAt(p.tempo, at)
                  edit(
                    e,
                    (ev) => ({
                      ...p,
                      tempo: point(
                        p.tempo,
                        at,
                        clamp(Math.round((v + (e.clientY - ev.clientY) * 0.5) * 10) / 10, 40, 250),
                      ),
                    }),
                    true,
                  )
                }}
              >
                <svg height="100%" width="100%">
                  <polyline
                    points={[start, ...p.tempo.map((t) => t[0]).filter((b) => inView(b, b)), start + visible]
                      .map((b) => left(b) + ',' + tempoY(b))
                      .join(' ')}
                  />
                </svg>
                {p.tempo.map(([b, v]) => (
                  <small
                    key={b}
                    style={{ left: left(b), top: tempoY(b) - 9 }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      if (b) change({ ...p, tempo: p.tempo.filter((t) => t[0] !== b) })
                    }}
                  >
                    ◆ {v}
                  </small>
                ))}
              </div>
            </div>
            <div className="lane blocks">
              <b> MIX </b>
              <div style={{ height: Math.min(4, tier) * 25 + 4 }} onPointerDown={(e) => scrub(e)}>
                {timeline.map(
                  ({ b, row }) =>
                    inView(b.start, b.end) && (
                      <button
                        key={b.id}
                        data-kind={b.kind}
                        className={blockId === b.id ? 'chosen' : ''}
                        style={{ ...bars(b.start, b.end), ...tint(colors[b.kind]), top: 2 + row * 25 }}
                        title={
                          b.name +
                          ' · ' +
                          coord(b.end - b.start) +
                          ' beats\n' +
                          b.members.map((n) => p.clips.find((c) => c.id === n)?.name).join('\n')
                        }
                        onDoubleClick={() => {
                          zoom((b.end - b.start) * 1.3, b.start, 0.12)
                          jump(b.start)
                        }}
                        onPointerDown={(e) => {
                          pickBlock(b)
                          const side = (e.target as HTMLElement).dataset.edge as 'start' | 'end' | undefined
                          edit(e, (ev) =>
                            side
                              ? resize(p, b, side, b[side] + delta(e, ev))
                              : move(
                                  p,
                                  b.kind === 'Routine' ? b.members : [b.members[1]],
                                  delta(e, ev),
                                  ripple !== ev.altKey,
                                ),
                          )
                        }}
                      >
                        <i data-edge="start" />
                        <span style={{ marginLeft: Math.max(0, -left(b.start)) }}>
                          {flag(b)}
                          {label(b.kind)} {b.kind === 'Routine' ? b.members.length + ' tracks · ' : ''}
                          {b.name}
                        </span>
                        <i data-edge="end" />
                      </button>
                    ),
                )}
              </div>
            </div>
          </div>
          <div
            className="rt-rows"
            onPointerDownCapture={(e) => {
              if (
                control !== 'pan' ||
                e.button !== 0 ||
                (e.target as Element).closest('.rt-slotpanel, .rt-laneauthor')
              )
                return
              const y = main.current!.scrollTop
              gesture(e, (ev) => {
                manualPan(start - (ev.clientX - e.clientX) / px)
                main.current!.scrollTop = y - (ev.clientY - e.clientY)
              })
            }}
          >
            {PLAN_DECKS.map((deck) => {
              const clips = p.clips.filter((c) => c.deck === deck && inView(c.start, endOf(c)))
              const current =
                clips.find((c) => ids.includes(c.id)) ??
                clips.find((c) => c.start <= head && endOf(c) > head) ??
                clips[0]
              const colors = slotLaneColors(deck)
              const lanes = opened[deck] ?? defaults
              function toggleLane(k: Control) {
                openLanes({
                  ...opened,
                  [deck]: lanes.includes(k) ? lanes.filter((v) => v !== k) : [...lanes, k],
                })
              }
              return (
                <div className="rt-slotblock deck" key={deck} data-deck={deck}>
                  <div className="rt-wave-row" onPointerDown={(e) => scrub(e)}>
                    {clips.map((c) => {
                      const l = Math.max(c.start, start),
                        z = Math.min(endOf(c), start + visible)
                      return (
                        <div
                          key={c.id}
                          className="mix-clip"
                          data-clip={c.id}
                          data-selected={ids.includes(c.id) || undefined}
                          style={{ ...bars(l, z), ...tint(colors.fader) }}
                          title={c.name + ' · ' + c.artist}
                          onPointerDown={(e) => clipDown(e, c)}
                          onDoubleClick={() => {
                            if (control === 'move') pick(c, false, true)
                          }}
                        >
                          <Wave
                            grid={grids.get(c.id)!}
                            cues={cues.get(c.track)}
                            c={c}
                            offset={l - c.start}
                            width={(z - l) * px}
                            px={px}
                          />
                          {(clips.length > 1 || danger.has(c.id)) && (
                            <small>
                              {danger.has(c.id) ? '⚠ ' : ''}
                              {c.name}
                            </small>
                          )}
                          {control === 'move' &&
                            (['start', 'end'] as const).map((side) => {
                              if (side === 'start' ? l !== c.start : z !== endOf(c)) return null
                              return (
                                <button
                                  key={side}
                                  className="clip-edge"
                                  data-side={side}
                                  aria-label={`Adjust ${c.name} ${side}`}
                                  title={`Drag to trim or extend ${side} · Shift for fine adjustment`}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => {
                                    if (e.button !== 0) return
                                    pick(c)
                                    const wave = client.getQueryData<{ duration: number }>([
                                      'waveform-blob',
                                      c.track,
                                    ])
                                    edit(e, (ev) => trimEdge(p, c, side, delta(e, ev), wave?.duration))
                                  }}
                                />
                              )
                            })}
                          {c.runs.map(([a, , x], i) =>
                            i > 0 &&
                            Math.abs(c.runs[i - 1][3] - x) > 0.001 &&
                            a + c.start >= l &&
                            a + c.start < z ? (
                              <button
                                key={i}
                                className="rt-jump mix-seek"
                                style={{ left: (a + c.start - l) * px }}
                                onPointerDown={(e) => e.stopPropagation()}
                                onDoubleClick={(e) => e.stopPropagation()}
                                title="Edit jump in beats"
                                onClick={() =>
                                  setJump({
                                    id: c.id,
                                    at: a,
                                    beats: coord(((x - c.runs[i - 1][3]) * (c.bpm || 120)) / 60),
                                  })
                                }
                              >
                                <span
                                  className="rt-jump-chip"
                                  style={{ background: 'var(--tint)', bottom: 1 + (i % 3) * 18 }}
                                >
                                  {x > c.runs[i - 1][3] ? '+' : ''}
                                  {coord(((x - c.runs[i - 1][3]) * (c.bpm || 120)) / 60)} b
                                </span>
                              </button>
                            ) : null,
                          )}
                        </div>
                      )
                    })}
                  </div>
                  <div className="rt-slotpanel">
                    <div className="rt-sp-title">
                      <span className="rt-slotnum" style={{ background: colors.fader }}>
                        {deck}
                      </span>
                      <span className="rt-sp-trunc" title={current?.name}>
                        {current?.name ?? '—'}
                      </span>
                    </div>
                    <div className="rt-sp-artist rt-sp-trunc">{current?.artist || ' '}</div>
                    {current && (
                      <>
                        <div className="rt-sp-meta">
                          <span style={{ color: colors.fader }}>#{p.clips.indexOf(current) + 1}</span>
                          <span style={{ color: getBpmColor(current.bpm) ?? undefined }}>
                            {coord(current.bpm)} BPM
                          </span>
                        </div>
                        <div className="rt-sp-controls">
                          <span className="rt-sp-role">
                            {block?.members[0] === current.id && (
                              <span className="rt-boundary-tag">enters with</span>
                            )}
                            {block?.members.at(-1) === current.id && (
                              <span className="rt-boundary-tag">exits with</span>
                            )}
                          </span>
                        </div>
                        <TrimKnob
                          key={current.id}
                          points={envelope(current, 'trim').map(([beat, value]) => ({ beat, value }))}
                          duration={current.length}
                          fallback={0.5}
                          linear
                          trim={current.trimKnob ?? 0.5}
                          setTrim={(value) => {
                            if (trimGesture.current !== current.id) {
                              checkpoint()
                              trimGesture.current = current.id
                            }
                            set((prev) => ({
                              ...prev,
                              clips: prev.clips.map((o) =>
                                o.id === current.id ? { ...o, trimKnob: value } : o,
                              ),
                            }))
                          }}
                          endGesture={() => {
                            trimGesture.current = null
                          }}
                        />
                      </>
                    )}
                    <LaneToggles colors={colors} lanes={lanes} toggleLane={toggleLane} />
                  </div>
                  {SLOT_LANE_ORDER.filter((k) => lanes.includes(k)).map((k) => {
                    const key = deck + k
                    const expanded = !!editing[key]
                    const original =
                      current &&
                      base.project.clips.find((c) => c.id === current.id && c.track === current.track)
                    const changed =
                      !!original &&
                      original[k] !== current[k] &&
                      JSON.stringify(original[k]) !== JSON.stringify(current[k])
                    const toggle = () => setEditing((prev) => ({ ...prev, [key]: !prev[key] }))
                    return (
                      <LaneStrip
                        key={k}
                        control={k}
                        color={colors[k]}
                        editable={!!current || expanded}
                        authored={expanded || changed}
                        collapsed={!expanded && changed}
                        edit={toggle}
                        toggleCollapsed={toggle}
                        reset={() => {
                          if (!original) return
                          change({
                            ...p,
                            clips: p.clips.map((c) => (c === current ? { ...c, [k]: original[k] } : c)),
                          })
                        }}
                      >
                        <div className="mix-windows">
                          {clips.map((c) => {
                            const view = {
                              grid: grids.get(c.id)!,
                              clip: c,
                              lane: k,
                              color: colors[k],
                              px,
                              start,
                              end: start + visible,
                            }
                            if (!expanded) return <CompactStrip key={c.id} {...view} />
                            return (
                              <Strip
                                key={c.id}
                                {...view}
                                selected={
                                  laneSelection?.id === c.id && laneSelection.lane === k
                                    ? laneSelection.indices
                                    : []
                                }
                                select={(indices) =>
                                  setLaneSelection(indices.length ? { id: c.id, lane: k, indices } : null)
                                }
                                onEdit={(points, begin) => {
                                  if (begin) {
                                    checkpoint()
                                    pick(c)
                                  }
                                  set((prev) => ({
                                    ...prev,
                                    clips: prev.clips.map((o) => (o.id === c.id ? { ...o, [k]: points } : o)),
                                  }))
                                }}
                              />
                            )
                          })}
                        </div>
                      </LaneStrip>
                    )
                  })}
                </div>
              )
            })}
            {head >= start && head <= start + visible && (
              <div className="rt-playhead needle" style={{ left: gutter + left(head) }} />
            )}
          </div>
        </main>
        <aside ref={list}>
          <h3>
            SET TRACKLIST <span>{p.clips.length}</span>
          </h3>
          {p.clips.map((c, i) => {
            const routine = p.blocks.find((b) => b.kind === 'Routine' && b.members.includes(c.id))
            const details = routine?.members
              .map((n, j) => {
                const o = p.clips.find((x) => x.id === n)!
                return j + 1 + '. ' + o.name + ' — ' + o.artist
              })
              .join('\n')
            return (
              <section key={c.id} style={tint(DECK_COLORS[c.deck])} className={routine ? 'cast' : ''}>
                <button
                  draggable
                  className="track"
                  aria-current={ids.includes(c.id) ? 'true' : undefined}
                  onDragStart={(e) => {
                    dragRow(c.id)
                    e.dataTransfer.setData('text/plain', String(c.id))
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDragEnd={() => dragRow(undefined)}
                  onDrop={(e) => {
                    e.preventDefault()
                    const a = p.clips.find((x) => x.id === dragId)
                    if (!a || a.id === c.id) return
                    const next = move(p, [a.id], c.start - a.start + (a.start < c.start ? 1 : -1), false)
                    change(next)
                    pick(a)
                  }}
                  onClick={(e) => pick(c, e.shiftKey)}
                  onDoubleClick={() => pick(c, false, true)}
                  title={c.name + ' · ' + c.artist + ' · ' + coord(c.bpm) + ' BPM'}
                >
                  <span>{i + 1}</span>
                  <small>{clock(seconds(p.tempo, c.start))}</small>
                  <div>
                    {c.name}
                    <small>{c.artist}</small>
                  </div>
                  <b>{c.deck}</b>
                </button>
                {shown
                  .filter(({ b }) => b.members[0] === c.id)
                  .map(({ b }) => (
                    <div className="handover" key={b.id} style={tint(colors[b.kind])}>
                      <button
                        title={b.kind === 'Routine' ? details : b.name}
                        className={blockId === b.id ? 'chosen' : ''}
                        onClick={() => pickBlock(b, true)}
                        onDoubleClick={() => zoom((b.end - b.start) * 1.4, b.start, 0.15)}
                      >
                        {flag(b)}
                        {label(b.kind)} {b.kind === 'Routine' ? b.members.length + ' tracks' : b.kind} ·{' '}
                        {b.name}
                      </button>
                      <small>{clock(seconds(p.tempo, b.end) - seconds(p.tempo, b.start))}</small>
                    </div>
                  ))}
              </section>
            )
          })}
        </aside>
      </div>
      {jumpEdit && (
        <form
          className="re-transport"
          onSubmit={(e) => {
            e.preventDefault()
            adjustJump(Number(new FormData(e.currentTarget).get('beats')))
          }}
        >
          Jump{' '}
          <input
            key={jumpEdit.id + ':' + jumpEdit.at}
            className="input"
            name="beats"
            type="number"
            step="any"
            required
            defaultValue={jumpEdit.beats}
          />{' '}
          beats <button className="btn">Apply</button>
          <button className="btn" type="button" onClick={() => adjustJump(0)}>
            Remove jump
          </button>
          <button className="btn" type="button" onClick={() => setJump(null)}>
            Close
          </button>
        </form>
      )}
      <section className="inspect">
        <strong style={{ color: block ? colors[block.kind] : DECK_COLORS[first.deck] }}>
          {block ? block.name : first.name}
        </strong>
        <small>
          {block
            ? coord(block.end - block.start) + ' beats'
            : first.artist + ' · ' + coord(first.bpm) + ' BPM'}
        </small>
        {block && flag(block, true)}
        {block?.kind === 'Take' && 'setId' in target && (
          <TakeActions
            key={block.id}
            setId={target.setId}
            project={p}
            block={block}
            rename={(name) =>
              change({ ...p, blocks: p.blocks.map((b) => (b === block ? { ...b, name } : b)) })
            }
            promoted={(name) =>
              set((prev) => ({
                ...prev,
                blocks: prev.blocks.map((b) => (b.id === block.id ? { ...b, name, kind: 'Transition' } : b)),
              }))
            }
          />
        )}
        {!block && (
          <label>
            Deck{' '}
            <select
              value={first.locked ? first.deck : 'auto'}
              onChange={(e) => {
                const v = e.target.value
                change(
                  allocate({
                    ...p,
                    clips: p.clips.map((c) =>
                      c === first
                        ? { ...c, locked: v !== 'auto', deck: v === 'auto' ? c.deck : (v as PlanDeck) }
                        : { ...c },
                    ),
                  }),
                )
              }}
            >
              <option value="auto">Auto · {first.deck}</option>
              {PLAN_DECKS.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
        )}
        <div className="space" />
        {danger.size > 0 && (
          <button
            className="btn btn-mini warning"
            onClick={() => pick(p.clips.find((c) => danger.has(c.id))!, false, true)}
          >
            ⚠ {danger.size} tight loads
          </button>
        )}
        <small>Click to select · Double-click to seek · Shift-click range</small>
      </section>
      <OverviewLadder
        setId={'setId' in target ? target.setId : -1}
        plan={ladder}
        tracks={tracks}
        hotCuesByTrack={cues}
        conducting
        follow={following}
        editorClock={editorClock}
        onSeek={onLadderSeek}
        onSelectEntry={onSelectEntry}
      />
      <footer>
        {playing && playing !== 'Playing' && playing !== 'Loading'
          ? playing
          : '◉ Linked playhead · ' + currentTime}
        <div className="space" />
        {Object.entries(colors).map(([k, v]) => (
          <span key={k} style={{ color: v }}>
            {label(k)} {k}
          </span>
        ))}
        <div className="space" />
        {'sessionUuid' in target
          ? 'Session draft'
          : (p === base.project && base.revision ? 'Saved rev ' + base.revision : 'Arrangement draft') +
            ' · Library playback uses pins'}
      </footer>
    </div>
  )
}
