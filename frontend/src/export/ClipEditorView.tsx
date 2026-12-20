import { ScenePreview, Thumbnail } from './scenePreviews';
import { isLive, rememberTime, setSource as setBoardSource, sharedTime } from '../arrangement/linkedBoard'
import { openArrangement } from '../arrangement/open'
import { loadLiveSet, type LiveSet } from './liveSet'
import type { ClipNote } from './feedbackModel'
import { ClipFeedback } from './ClipFeedback';
import { feedbackPoint, readNotes } from './feedbackModel';
import { ClipClock } from './clipClock';
import { useSyncExternalStore } from 'react';
import { registerSurface, unregisterSurface } from '../playback/audibleSurface'
import { Audition } from '../arrangement/audition'
import { beatAt, seconds } from '../arrangement/model'
import { useMixer } from '../hooks/useMixer'
import { storyboardMeters } from './setStoryboard'
import { buildClipMetric } from './clipMetric'
/**
 * CLIP mode (#377 r3): the clip editor as an app mode (?view=clip&clip=
 * <kind>:<uuid>[:<start>-<end>][&autostart=1]).
 *
 * The source's whole mix renders once offline (real DSP + meters; the
 * preview needs real levels); trimming slices that render, so in/out and
 * fades never re-render. Layout: source bar · portrait preview + inspector
 * (PROGRAMME / LOOK / OUTPUT) · transport + timeline (deck presence, drops,
 * phrases, cue flags, draggable in/out). The performance itself is never
 * edited here; preview audio plays on its own AudioContext.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api, API_BASE, type CameoRowWire, type RoutineCandidateWire, type RoutineRowWire, type RoutineTakeRowWire, type SessionRowWire,
  type TakeRowWire,
} from '../api/client';
import type { Track } from '../types';
import { MixPicker } from '../routines/MixPicker';
import type { MixArtifactRef, TransitionRowLike } from '../routines/mixPickerModel';
import { useDecks } from '../hooks/useDeck';
import { ROUTINE_DECK_ORDER } from '../sets/routinePlan';
import { useToast } from '../components/Toast';
import '../routines/routineEditor.css';
import {
  attachRendered, BackgroundProgramme, clipRange, exportClip, loadClip, renderClipAudio, resolveAutoViz,
  type ExportProgress, type LoadedClip, type RenderedClipAudio, type RoutineVideoExportResult,
} from './routineVideoExport';
import { drawRoutineFrame, sceneDecks } from './routineVideoScene';
import {
  DEFAULT_HOLD_SEC, DEFAULT_LOOK, defaultPlacement, fadeGainAt, HELD_TRANSITIONS, loadClipSpec,
  clipSpecFile, parseClipSpecFile, programmeFrame, sourceKey, transitionBadge, programmePresetIds, rememberHandle, saveClipSpec,
  type ClipLook, type ClipSource, type ClipSpec, type CueTransition, type CueTransitionKind, type TransitionVfx,
  type VizCue,
} from './clipSpec';
import { autoVizCues, DEFAULT_AUTO_VIZ, type AutoVizOptions, type VizImpact } from './clipMetric';
import { ensureExportPresets, exportPresetById, isPresetLoaded, presetCatalogue } from './offlineVisualizer';
import { PresetBrowser } from './PresetBrowser';
import { LookControls } from './LookControls';
import { clipSourceString, OPEN_CLIP_EVENT, parseClipSource, takePendingClipSource } from './clipEvents';
import { beatLabel, mixBeat, snapCue, type SnapBeats } from './clipGrid';
import { ClipTimeline } from './ClipTimeline';
import { useViewActive } from '../contexts/viewActive';
import { DECK_COLORS } from '../theme/deckColors';
import './clipEditor.css';
import { LayerIcon } from './LayerIcons';
import { SceneLayers } from './SceneLayers';





declare global {
  interface Window {
    manadjClipEditorStarted?: boolean;
    manadjClipEditor?: {
      run: () => Promise<RoutineVideoExportResult>;
      state: () => { progress: ExportProgress | null; result: RoutineVideoExportResult | null; error: string | null; ready: boolean };
      /** Preview at a clip-relative second (headless checks). */
      seek: (clipSec: number) => void;
      /** The source's structure for authoring (headless): slots, hypermeter events, takeovers. */
      structure: () => unknown;
      /** Replace the spec in place (headless authoring: no reload, no re-render of the audio). */
      setSpec: (spec: ClipSpec) => void;
    };
  }
}

function fmt(sec: number, tenths = false): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return tenths ? `${m}:${r.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(r)).padStart(2, '0')}`;
}

const STORYBOARD_PREFIX = 'manadj-storyboard:';
const STORYBOARD_QUERY = ['clip-storyboards'];
type SavedStoryboard = { id: string; name: string; savedAt: string; spec: ClipSpec };

async function listStoryboards(): Promise<SavedStoryboard[]> {
  const res = await fetch(`${API_BASE}/settings?prefix=${encodeURIComponent(STORYBOARD_PREFIX)}`);
  if (!res.ok) throw new Error('Could not load saved storyboards.');
  const { settings }: { settings: Record<string, string> } = await res.json();
  return Object.entries(settings).flatMap(([id, value]) => {
    try {
      const entry = JSON.parse(value);
      if (typeof entry.name !== 'string' || typeof entry.savedAt !== 'string') return [];
      return [{ id, name: entry.name, savedAt: entry.savedAt, spec: parseClipSpecFile(entry.clip) }];
    } catch {
      return [];
    }
  }).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

async function storeStoryboard({ name, spec }: Pick<SavedStoryboard, 'name' | 'spec'>): Promise<void> {
  const id = STORYBOARD_PREFIX + crypto.randomUUID();
  const value = JSON.stringify({ name, savedAt: new Date().toISOString(), clip: clipSpecFile(spec) });
  const res = await fetch(`${API_BASE}/settings/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value }),
  });
  if (!res.ok) throw new Error('Could not save storyboard.');
}

const IMPACTS: VizImpact[] = ['none', 'flash', 'zoom', 'shockwave', 'strobe'];
const TRANSITIONS: { id: CueTransitionKind; label: string; title: string }[] = [
  { id: 'crossfade', label: 'CROSSFADE', title: 'Fade the presets (and blend numeric look changes) over the fade length' },
  { id: 'cut', label: 'CUT', title: 'Instant switch' },
  { id: 'blackout', label: 'BLACKOUT', title: 'The visualizer goes black for a while (before: a build into the cue)' },
  { id: 'solo', label: 'SOLO', title: 'One deck’s waveform fills the frame for a while' },
  { id: 'blast', label: 'BLAST', title: 'Another preset takes over for a while, then the programme returns' },
  { id: 'vfx', label: 'VFX', title: 'A beat-synced effect over the frame for a while' },
];
const VFX: { id: TransitionVfx; label: string }[] = [
  { id: 'rgb', label: 'RGB SPLIT' }, { id: 'glitch', label: 'GLITCH' }, { id: 'kaleido', label: 'KALEIDO' },
  { id: 'mirror', label: 'MIRROR' }, { id: 'invert', label: 'INVERT' }, { id: 'tunnel', label: 'TUNNEL' }, { id: 'strobe', label: 'STROBE' },
  { id: 'chop', label: 'FADER CHOP' }, { id: 'freeze', label: 'FREEZE' }, { id: 'rise', label: 'RISE' }, { id: 'shake', label: 'SHAKE' },
];
type Tab = 'storyboard' | 'scene' | 'look' | 'output';


function TransportClock({clock, start, duration, grid}: {grid: Parameters<typeof mixBeat>[0]; clock: ClipClock; start: number; duration: number}) {
  const stamp = useSyncExternalStore(clock.subscribe, () => fmt(clock.read() - start, true));
  const beat = Math.floor(mixBeat(grid, clock.read()) + 1e-6);
  return <><span className="ce-clock">{stamp} <span className="ce-muted">/ {fmt(duration, true)}</span></span><span className="ce-beat-clock">{beatLabel(beat)} · BEAT {beat + 1}</span></>;
}

function PreviewTransport({ playing, disabled, toggle }: { playing: boolean; disabled: boolean; toggle: () => void }) {
  const active = useViewActive();
  useEffect(() => {
    if (!active || disabled) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== ' ' ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return;
      if (document.querySelector('dialog[open], [aria-modal="true"], .setup-sequence')) return;
      event.preventDefault();
      if (!event.repeat) toggle();
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [active, disabled, toggle]);
  return <button className="btn btn-mini ce-play" aria-label={playing ? 'Pause preview' : 'Play preview'}
    aria-keyshortcuts="Space" title="Play / pause preview (Space)" disabled={disabled} onClick={toggle}>{playing ? '❚❚' : '▶'}</button>;
}

export default function ClipEditorView() {
  const viewActive = useViewActive();
  const mixer = useMixer()
  const [setPlayer] = useState(()=>new Audition(mixer.arrangementPort(), 'storyboard'))
  const [liveSet, link] = useState<LiveSet | null>(null);
  const [boardNotes, setBoardNotes] = useState<ClipNote[]>([]);
  const [draftStatus, setDraftStatus] = useState('');
  const streamingSet = useRef(false)
  const paintRef = useRef<(t:number)=>void>(()=>{})

  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const [source, setSource] = useState<ClipSource | null>(() => takePendingClipSource() ?? parseClipSource(params.get('clip')));
  const [spec, setSpec] = useState<ClipSpec | null>(() => (source ? loadClipSpec(source) : null));
  const [sessions, setSessions] = useState<SessionRowWire[]>([]);
  const [spanOpen, setSpanOpen] = useState(false);
  /** Sources drawer: open until a source is picked. */
  const [pickerOpen, setPickerOpen] = useState(() => !source);
  const [storyboardsOpen, setStoryboardsOpen] = useState(false);
  const [storyboardName, setStoryboardName] = useState('');
  const queryClient = useQueryClient();
  const storyboards = useQuery({ queryKey: STORYBOARD_QUERY, queryFn: listStoryboards, enabled: storyboardsOpen });
  const saveStoryboard = useMutation({
    mutationFn: storeStoryboard,
    onSuccess: () => {
      setStoryboardName('');
      toast('Storyboard saved.');
      return queryClient.invalidateQueries({ queryKey: STORYBOARD_QUERY });
    },
  });
  const [sessionSpan, setSessionSpan] = useState({ uuid: '', startS: 0, endS: 120 });

  const [loaded, setLoaded] = useState<LoadedClip | null>(null);
  const [rendered, setRendered] = useState<RenderedClipAudio | null>(null);
  /** Mix second the (progressive) render is ready to; preview stops here. */
  const [readyUntil, setReadyUntil] = useState(-Infinity);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<RoutineVideoExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clock] = useState(() => new ClipClock());
  const [previewT, setPausedT] = useState(0);
  const setPreviewT = useCallback((t: number) => {
    clock.set(t);
    setPausedT(t);
  }, [clock]);
  const [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState<Tab>('scene');
  const [selectedCue, setSelectedCue] = useState<number | null>(null);
  const capturePlaying = useRef<(s:number, canvas:HTMLCanvasElement)=>void>(()=>{});
  const [auto, setAuto] = useState<AutoVizOptions>(DEFAULT_AUTO_VIZ);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ progress, result, error, ready: false });
  const renderDone = !!rendered && !!loaded && readyUntil >= loaded.routine.mixEndSec - 0.01;
  useEffect(() => { stateRef.current = { progress, result, error, ready: renderDone }; }, [progress, result, error, renderDone]);
  const audioRef = useRef<{ ctx: AudioContext; src: AudioBufferSourceNode; gain: GainNode; startedAt: number; offset: number } | null>(null);
  const programmeRef = useRef<{ key: string; programme: BackgroundProgramme; lastFrame?: number } | null>(null);

  // ── External opens (Mix editor ⇥ clip) ──
  useEffect(() => {
    const open = (e: Event) => { takePendingClipSource(); setPickerOpen(false); setSource((e as CustomEvent<ClipSource>).detail); };
    window.addEventListener(OPEN_CLIP_EVENT, open);
    return () => window.removeEventListener(OPEN_CLIP_EVENT, open);
  }, []);

  // ── Source inventory: the Mix editor's picker, same queries ──
  const toast = useToast();
  const openStoryboard = (next: ClipSpec) => {
    setPickerOpen(false);
    saveClipSpec(next);
    setSelectedCue(null);
    setTab('storyboard');
    stopAudio();
    if (source && sourceKey(source) === sourceKey(next.source)) {
      setSpec(next);
      if (loaded) setPreviewT(clipRange(next, loaded.routine).startSec);
    } else {
      setSource(next.source);
    }
    setStoryboardsOpen(false);
    toast('Storyboard loaded.');
  };
  useEffect(() => { api.sessions.list().then(setSessions).catch(() => {}); }, []);
  const { data: routineRows = [] } = useQuery<RoutineRowWire[]>({ queryKey: ['routines'], queryFn: api.routines.list });
  const { data: routineTakeRows = [] } = useQuery<RoutineTakeRowWire[]>({ queryKey: ['routine-takes'], queryFn: api.routineTakes.list });
  const { data: candidateRows = [] } = useQuery<RoutineCandidateWire[]>({ queryKey: ['routine-candidates'], queryFn: api.routineCandidates.list });
  const { data: transitionRows = [] } = useQuery<TransitionRowLike[]>({ queryKey: ['transitions'], queryFn: () => api.transitions.list() as Promise<TransitionRowLike[]> });
  const { data: cameoRows = [] } = useQuery<CameoRowWire[]>({ queryKey: ['cameos'], queryFn: () => api.cameos.list() });
  const { data: takeRows = [] } = useQuery<TakeRowWire[]>({ queryKey: ['takes'], queryFn: () => api.takes.list() });
  const { data: allTracksPage } = useQuery<{ items: Track[] }>({
    queryKey: ['tracks-picker'],
    queryFn: () => api.tracks.list(1, 10000) as Promise<{ items: Track[] }>,
    staleTime: 60_000,
  });
  const allTracks = useMemo(() => allTracksPage?.items ?? [], [allTracksPage]);
  const trackByIdMap = useMemo(() => new Map(allTracks.map((t) => [t.id, t])), [allTracks]);
  const trackById = useCallback((id: number) => trackByIdMap.get(id), [trackByIdMap]);
  const unpromotedTakes = useMemo(() => routineTakeRows.filter((t) => !t.promoted_routine_uuid), [routineTakeRows]);
  const unconfirmedCandidates = useMemo(() => {
    const confirmed = new Set(routineTakeRows.map((t) => t.origin_candidate_uuid).filter(Boolean));
    return candidateRows.filter((c) => !confirmed.has(c.uuid) && c.cast.length >= 3);
  }, [candidateRows, routineTakeRows]);
  const decks = useDecks();
  const deckTracks = useMemo(
    () => ROUTINE_DECK_ORDER.flatMap((deck) => { const track = decks[deck].loadedTrack; return track ? [{ deck, track }] : []; }),
    [decks],
  );
  /** Picker row → clip source (Routines, Transitions, Routine Takes,
   * candidates clip directly; the rest are Mix-editor-only kinds). */
  const onPick = (ref: MixArtifactRef) => {
    if (ref.kind === 'routine' || ref.kind === 'transition' || ref.kind === 'routine-take' || ref.kind === 'candidate') {
      setSource({ kind: ref.kind, uuid: ref.uuid });
    } else {
      toast('That kind opens in the Mix editor — clips take Routines, Transitions, Routine Takes, candidates or Session spans.');
    }
  };
  const pickerRefKey = source && source.kind !== 'session' ? `${source.kind}:${source.uuid}` : null;
  const noopEdit = () => toast('Rename, favorite and delete Transitions in the Mix editor.');

  // ── Source load + one full render ──
  useEffect(() => {
    if (!source || (isLive(source) && !viewActive)) return;
    stopAudio();
    setProgress(null);
    let s = loadClipSpec(source);
    link(null);
    setDraftStatus('');
    setBoardNotes([]);
    setSpec(s);
    setLoaded(null);
    setRendered(null);
    setReadyUntil(-Infinity);
    setResult(null);
    setLoadError(null);
    setSelectedCue(null);
    programmeRef.current?.programme.dispose();
    programmeRef.current = null;
    let cancelled = false;
    (async () => {
      try {
        const id = source.kind === 'set' ? Number(source.uuid.split('@')[0]) : 0;
        const live = isLive(source) ? await loadLiveSet(id, setDraftStatus) : null;
        if (cancelled) return;
        if (live) s = live.board.spec;
        const l = await loadClip(s, live?.project);
        if (cancelled) return;
        const snapshot = l.arrangement?.storyboard;
        if (live) {
          link(live);
          setBoardNotes(live.board.notes);
        } else if (snapshot) {
          s = {...snapshot.spec, source};
          setBoardNotes(snapshot.notes);
        }
        setSpec(s);
        setLoaded(l);
        const bounds = clipRange(s, l.routine);
        const position = live ? sharedTime(id) : undefined;
        const initial = Math.max(bounds.startSec, Math.min(bounds.endSec, position ?? bounds.startSec));
        setPreviewT(initial);
        const activeIndex = s.viz.cues.filter(c => c.atSec <= initial - bounds.startSec + 0.001).length - 1;
        setSelectedCue(activeIndex >= 0 ? activeIndex : null);
        const full = { startSec: l.routine.mixStartSec, endSec: l.routine.mixEndSec };
        if(l.arrangement){
          l.scene.meters=storyboardMeters(l.scene)
          l.scene.metric=buildClipMetric(l.routine,l.trackMetrics,full,l.scene.meters)
          setReadyUntil(full.endSec)
          return
        }
        const r = await renderClipAudio(l, full, (p) => { if (!cancelled) setProgress(p); }, (partial, ready) => {
          if (cancelled) return;
          setRendered(partial);
          setReadyUntil(ready);
        });
        if (cancelled) return;
        setRendered(r);
        setReadyUntil(full.endSec);
        setProgress(null);
        if (s.viz.auto) setSpec((cur) => (cur ? resolveAutoViz(cur, l) : cur));
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();
    const url = new URL(window.location.href);
    url.searchParams.set('clip', clipSourceString(source));
    window.history.replaceState(null, '', url);
    return () => { cancelled = true; };
  }, [source, isLive(source) && viewActive]);

  useEffect(() => {
    if (liveSet && spec && isLive(spec.source) && spec.source.uuid === liveSet.board.spec.source.uuid)
      liveSet.edit(spec, boardNotes);
    else if (spec && !isLive(spec.source)) saveClipSpec(spec);
  }, [spec, liveSet, boardNotes]);
  useEffect(() => {
    if (!liveSet) return;
    const flush = () => liveSet.writer.flush();
    window.addEventListener('pagehide', flush);
    window.addEventListener('online', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('online', flush);
      flush();
    };
  }, [liveSet]);
  // Genepool presets load lazily: fetch any the programme references, then repaint.
  const [presetEpoch, setPresetEpoch] = useState(0);
  useEffect(() => {
    if (!spec) return;
    const ids = programmePresetIds(spec);
    if (ids.every(isPresetLoaded)) return;
    let live = true;
    void ensureExportPresets(ids).then(() => { if (live) { programmeRef.current?.programme.dispose(); programmeRef.current = null; setPresetEpoch((n) => n + 1); } });
    return () => { live = false; };
  }, [spec]);
  const presetOptions = useMemo(() => [...presetCatalogue()].sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => <option key={p.id} value={p.id}>{p.name}</option>), []);
  const presetName = useMemo(() => {
    const names = new Map(presetCatalogue().map((p) => [p.id, p.name]));
    return (id: string) => names.get(id) ?? id;
  }, []);

  const range = loaded && spec ? clipRange(spec, loaded.routine) : null;
  const full = loaded ? { startSec: loaded.routine.mixStartSec, endSec: loaded.routine.mixEndSec } : null;
  const notePrefix = spec ? 'manadj-clip-note:' + encodeURIComponent(sourceKey(spec.source)) + ':' : '';
  const [noteVersion, refreshNotes] = useState(0);
  const cachedNotes = useMemo(() => {
    void noteVersion;
    return notePrefix ? readNotes(notePrefix) : [];
  }, [notePrefix, noteVersion]);
  const notes = useMemo(() => {
    if (liveSet) return boardNotes;
    if (!loaded?.arrangement?.storyboard) return cachedNotes;
    return [...boardNotes,...cachedNotes.filter(n=>!boardNotes.some(b=>b.id===n.id))]
      .sort((a,b)=>a.start.time-b.start.time);
  }, [liveSet,boardNotes,cachedNotes,loaded]);
  const clipDur = range ? range.endSec - range.startSec : 0;
  const sortedCues = useMemo(() => (spec ? [...spec.viz.cues].sort((a, b) => a.atSec - b.atSec) : []), [spec]);

  // ── Preview painter ──
  const [resolution, setResolution] = useState<270 | 360 | 540>(360);
  const paint = useCallback((t: number) => {
    const canvas = previewRef.current;
    if (!canvas || !loaded || !spec) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const r = clipRange(spec, loaded.routine);
    loaded.scene.look = spec.look;
    loaded.scene.range = r;
    let background: { canvas: HTMLCanvasElement; alpha: number }[] | undefined;
    const feed=rendered??(loaded.arrangement&&loaded.scene.meters?{meters:loaded.scene.meters,startSec:0}:null)
    if (feed) {
      const key = `${r.startSec}:${feed.startSec}:${spec.width > spec.height}:${resolution}`;
      if (!programmeRef.current || programmeRef.current.key !== key) {
        programmeRef.current?.programme.dispose();
        programmeRef.current = { key, programme: new BackgroundProgramme(feed.meters, loaded.routine, r, loaded.scene.metric, feed.startSec, spec.width > spec.height, resolution) };
      }
      const previous = programmeRef.current.lastFrame;
      const elapsed = previous === undefined ? 0 : t - previous;
      programmeRef.current.lastFrame = t;
      background = programmeRef.current.programme.at(spec, t, playing && elapsed > 0 && elapsed < 0.2 ? elapsed : 1 / 30);
    }
    const pf = programmeFrame(spec, t - r.startSec, r.endSec - r.startSec);
    loaded.scene.look = pf.look;
    drawRoutineFrame(ctx, loaded.scene, t, canvas.width, canvas.height, {
      background, fade: pf.fade, impact: pf.impact, overlay: pf.overlay, cues: spec.viz.cues,
    });
    if (playing) capturePlaying.current(t - r.startSec, canvas);
    void presetEpoch;
  }, [loaded, spec, rendered, sortedCues, presetEpoch, resolution, playing]);

  useEffect(() => { if (!playing) paint(previewT); }, [paint, previewT, playing]);

  useEffect(()=>{paintRef.current=paint},[paint])
  // ── Preview transport ──
  const stopAudio = useCallback(() => {
    if(streamingSet.current) setPlayer.stop()
    streamingSet.current=false
    const a = audioRef.current;
    if (a) {
      try { a.src.stop(); } catch { /* already stopped */ }
      void a.ctx.close();
      audioRef.current = null;
    }
    setPausedT(clock.read());
    setPlaying(false);
  }, [setPlayer, clock]);
  const play = useCallback(() => {
    if (!range) return;
    const p=loaded?.arrangement
    if(p){
      stopAudio()
      const from=previewT>=range.endSec-.05?range.startSec:previewT
      setPlaying(true)
      streamingSet.current=true
      void setPlayer.start(p,beatAt(p.tempo,from),b=>{
        const t=seconds(p.tempo,b)
        if(t>=range.endSec){stopAudio();setPreviewT(range.endSec);return}
        clock.set(t)
        paintRef.current(t)
      },msg=>{
        if(msg==='Playing'||msg==='Loading')return
        streamingSet.current=false
        setPausedT(clock.read())
        setPlaying(false)
        if(msg)toast(msg)
      }, b => spec ? fadeGainAt(spec, seconds(p.tempo,b)-range.startSec,range.endSec-range.startSec) : 1)
      return
    }
    if (!rendered) return;
    stopAudio();
    const ctx = new AudioContext();
    const src = ctx.createBufferSource();
    src.buffer = rendered.audio;
    const gain = ctx.createGain();
    src.connect(gain).connect(ctx.destination);
    const startT = previewT >= range.endSec - 0.05 ? range.startSec : previewT;
    const offset = Math.max(0, startT - rendered.startSec);
    src.start(0, offset);
    src.onended = () => { if (audioRef.current?.src === src) stopAudio(); };
    audioRef.current = { ctx, src, gain, startedAt: ctx.currentTime, offset };
    setPlaying(true);
  }, [loaded, spec, setPlayer, toast, rendered, range, previewT, stopAudio]);
  useEffect(() => {
    if (!playing || !spec || !range || !rendered) return;
    let raf = 0;
    const tick = () => {
      const a = audioRef.current;
      if (!a) return;
      const t = rendered.startSec + a.offset + (a.ctx.currentTime - a.startedAt);
      const stopAt = Math.min(range.endSec, readyUntil);
      if (t >= stopAt) { stopAudio(); setPreviewT(stopAt); return; }
      a.gain.gain.value = fadeGainAt(spec, t - range.startSec, range.endSec - range.startSec);
      clock.set(t);
      paint(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, spec, range, rendered, readyUntil, paint, stopAudio]);
  const setToggle = useRef<()=>void>(()=>{})
  useEffect(()=>{setToggle.current=()=>streamingSet.current?stopAudio():play()},[play,stopAudio])
  useEffect(()=>{
    registerSurface('storyboard',{transport:{togglePlay:()=>setToggle.current()},silence:()=>setPlayer.silence()})
    return ()=>unregisterSurface('storyboard')
  },[setPlayer])
  useEffect(() => () => stopAudio(), [stopAudio]);
  useEffect(() => {
    if (!viewActive) {
      if(liveSet && source?.kind==='set') rememberTime(Number(source.uuid.split('@')[0]),clock.read());
      stopAudio();
      liveSet?.writer.flush();
    }
  }, [viewActive, stopAudio, liveSet]);
  async function backToMix(id:number) {
    stopAudio();
    try {
      if(liveSet) await liveSet.writer.drain();
      rememberTime(id,clock.read());
      openArrangement({setId:id});
    } catch(e) { toast((e as Error).message); }
  }

  // ── Export ──
  const run = useCallback(async () => {
    if (!spec || !loaded || !rendered || !renderDone) throw new Error('not loaded');
    stopAudio();
    setError(null);
    setResult(null);
    setProgress({ stage: 'frames', fraction: 0 });
    try {
      const r = await exportClip(spec, { loaded, rendered, previewCanvas: previewRef.current, onProgress: setProgress });
      setResult(r);
      return r;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      throw e;
    } finally {
      programmeRef.current?.programme.dispose();
      programmeRef.current = null;
      attachRendered(loaded, rendered);
    }
  }, [spec, loaded, rendered, renderDone, stopAudio]);
  const seekRef = useRef<(s: number) => void>(() => {});
  useEffect(() => {
    seekRef.current = (s) => { if (range) { stopAudio(); setPreviewT(range.startSec + s); } };
  });
  const structureRef = useRef<() => unknown>(() => null);
  useEffect(() => {
    structureRef.current = () => {
      if (!loaded || !range) return null;
      const m = loaded.scene.metric;
      const rel = (t: number) => Math.round((t - range.startSec) * 100) / 100;
      return {
        range, secPerBeat: loaded.routine.secPerBeat,
        slots: loaded.routine.slots.map((sl, i) => {
          const tm = m?.tracks.get(sl.trackId);
          return { i, deck: sl.deck, trackId: sl.trackId, title: loaded.scene.tracks.get(sl.trackId)?.title, entry: rel(sl.entryMixSec), anchor: tm?.anchorSource, drops: tm?.dropSecs.map((x) => Math.round(x * 10) / 10) };
        }),
        events: (m?.events ?? []).filter((e) => e.tier >= 3 || e.drop).map((e) => ({ s: rel(e.t), slot: e.slot, tier: e.tier, drop: e.drop, dominant: e.dominant, level: Math.round(e.level * 100) / 100 })),
        takeovers: (m?.takeovers ?? []).map((x) => ({ s: rel(x.t), slot: x.slot })),
        actions: loaded.scene.actions.map((a) => ({ s: rel(loaded.routine.beatOriginMixSec + a.beat * loaded.routine.secPerBeat), slot: a.slot, kind: a.kind, label: a.label })),
      };
    };
  });
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; }, [run]);
  useEffect(() => {
    window.manadjClipEditor = {
      run: () => runRef.current(), state: () => stateRef.current, seek: (s) => seekRef.current(s), structure: () => structureRef.current(),
      setSpec: (next) => setSpec(parseClipSpecFile(clipSpecFile(next))),
    };
  }, []);
  useEffect(() => {
    if (params.get('autostart') === '1' && renderDone && !window.manadjClipEditorStarted) {
      window.manadjClipEditorStarted = true;
      void runRef.current().catch(() => {});
    }
  }, [renderDone, params]);

  // ── Spec editing ──
  const update = (patch: Partial<ClipSpec>) => setSpec((s) => (s ? { ...s, ...patch } : s));
  const updateLook = (patch: Partial<ClipLook>) => setSpec((s) => (s ? { ...s, look: { ...s.look, ...patch } } : s));
  const setCues = (cues: VizCue[]) => setSpec((s) => (s ? { ...s, viz: { ...s.viz, cues: [...cues].sort((a, b) => a.atSec - b.atSec), auto: null } } : s));
  const patchCue = (i: number, patch: Partial<VizCue>) => setCues(sortedCues.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const pct = progress ? Math.round(progress.fraction * 100) : 0;
  const busy = !!progress && progress.stage !== 'done';
  const exporting = busy && (progress?.stage === 'frames' || progress?.stage === 'mux') && !!rendered;
  const metric = loaded?.scene.metric ?? null;

  const [snap, setSnap] = useState<SnapBeats>(1);
  const moveCue = (i: number, at: number, free = false) => {
    if (!loaded || !range || !i) return;
    const next = snapCue(loaded.routine, range.startSec, at, free ? 0 : snap,
      sortedCues[i - 1].atSec + 0.01, Math.min(clipDur, sortedCues[i + 1]?.atSec ?? Infinity) - 0.01);
    if (next !== null && next !== sortedCues[i].atSec) patchCue(i, { atSec: next });
  };

  const look = spec?.look ?? DEFAULT_LOOK;
  const secPerBar = loaded ? loaded.routine.secPerBeat * 4 : 2;

  // ── Scenes: a cue is a scene — its preset, its look changes and how it arrives ──
  /** The scene in force at the preview playhead. */
  const currentScene = () => {
    const t = clock.read() - (range?.startSec ?? 0) + .001;
    let lo = 0, hi = sortedCues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedCues[mid].atSec <= t) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  };

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.querySelector('.ce-scene-now')?.classList.remove('ce-scene-now');
    const cards = list.querySelectorAll('.ce-scene');
    let last = -1;
    const highlight = () => {
      const next = currentScene();
      if (last === next) return;
      cards[last]?.classList.remove('ce-scene-now');
      cards[next]?.classList.add('ce-scene-now');
      last = next;
    };
    highlight();
    return clock.subscribe(highlight);
  }, [clock, sortedCues, range?.startSec, tab, loaded, selectedCue]);
  const sceneIdx = selectedCue !== null && sortedCues[selectedCue] ? selectedCue : null;
  useEffect(() => {
    if (sceneIdx !== null) listRef.current?.querySelector('.ce-scene-selected')?.scrollIntoView({ block: 'nearest' });
  }, [sceneIdx]);
  const sceneCue = sceneIdx !== null ? sortedCues[sceneIdx] : null;
  const looks = useMemo(() => {
    let previous = spec?.look ?? DEFAULT_LOOK;
    return sortedCues.map(c => {
      if (c.look) previous = { ...previous, ...c.look };
      return previous;
    });
  }, [sortedCues, spec?.look]);
  const sceneLook = sceneIdx !== null ? looks[sceneIdx] : look;
  /** Preview just past a cue's switch (its fade / held segment). */
  const previewAfterCue = (cue: VizCue) => {
    if (!range || !spec) return;
    const tr = cue.transition;
    const fade = !tr || tr.kind === 'crossfade' ? tr?.durationSec ?? spec.viz.crossfadeSec : 0;
    const hold = tr && HELD_TRANSITIONS.includes(tr.kind) && (tr.placement ?? defaultPlacement(tr.kind)) === 'after' ? tr.durationSec ?? DEFAULT_HOLD_SEC : 0;
    const at = range.startSec + cue.atSec + Math.max(fade, hold) + 0.1;
    const next = sortedCues.find((c) => c.atSec > cue.atSec);
    const end = next ? range.startSec + next.atSec - 0.05 : range.endSec;
    if (clock.read() < at || clock.read() > end) { stopAudio(); setPreviewT(Math.min(at, end)); }
  };
  const openScene = (i: number) => {
    setSelectedCue(i);
    setTab('scene');
    const c = sortedCues[i];
    if (c) previewAfterCue(c);
  };
  const setSceneLook = (patch: Partial<ClipLook>) => {
    if (!sceneCue || sceneIdx === null) return;
    patchCue(sceneIdx, { look: { ...(sceneCue.look ?? {}), ...patch } });
    previewAfterCue(sceneCue);
  };
  const clearSceneLook = (keys: (keyof ClipLook)[]) => {
    if (!sceneCue || sceneIdx === null) return;
    const next = { ...(sceneCue.look ?? {}) };
    for (const k of keys) delete next[k];
    patchCue(sceneIdx, { look: Object.keys(next).length > 0 ? next : undefined });
  };
  /** Short labels for a scene's look changes (storyboard cards). */
  const lookSummary = (i: number): string[] => {
    const raw = sortedCues[i]?.look;
    if (!raw || !spec) return [];
    const before = i > 0 ? looks[i - 1] : spec.look;
    const l: Partial<ClipLook> = {};
    for (const [k, v] of Object.entries(raw) as [keyof ClipLook, unknown][]) if (before[k] !== v) (l as Record<string, unknown>)[k] = v;
    const out: string[] = [];
    if (l.composite) out.push(l.composite === 'cards' ? 'solid' : l.composite === 'mask' ? 'window' : l.composite === 'screen' ? 'light' : l.composite);
    if (l.wavePalette) out.push(l.wavePalette);
    if (l.vizDim !== undefined && l.vizDim <= 0.05 && (l.vignette ?? 1) <= 0.05) out.push('bright');
    const hidden = (['showKnobs', 'showTitles', 'showPlayhead', 'showCues', 'showTicker'] as const).filter((k) => l[k] === false);
    if (hidden.length >= 4) out.push('waves only');
    else if (hidden.length) out.push(`− ${hidden.map((k) => k.replace('show', '').toLowerCase()).join(' ')}`);
    const shown = (['showKnobs', 'showTitles'] as const).filter((k) => l[k] === true);
    if (shown.length === 2 && !hidden.length) out.push('mixer');
    return out;
  };

  const [browseOpen, setBrowseOpen] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  /** ◀ ▶ on a scene: the storyboard presets first, then the catalogue. */
  const choosePreset = (i: number, id: string) => {
    const cue = sortedCues[i];
    if (cue.presetId !== id) patchCue(i, { presetId: id, params: undefined });
    setSelectedCue(i);
    setTab('scene');
    previewAfterCue(cue);
  };
  const stepPreset = (i: number, dir: 1 | -1) => {
    const cue = sortedCues[i];
    if (!cue) return;
    const ring = [...new Set([...auto.presets, ...presetCatalogue().map((p) => p.id)])];
    const k = ring.indexOf(cue.presetId);
    const id = ring[(k + dir + ring.length) % ring.length];
    choosePreset(i, id);
  };
  /** Scene thumbnails: a small frame of each scene as it looks once landed. */
  const thumbJobs = useMemo(() => sortedCues.map((c, i) => {
    const next = sortedCues[i + 1];
    const tr = c.transition;
    const settle = !tr || tr.kind === 'crossfade' ? (tr?.durationSec ?? spec?.viz.crossfadeSec ?? 2) : tr && HELD_TRANSITIONS.includes(tr.kind) && (tr.placement ?? defaultPlacement(tr.kind)) === 'after' ? (tr.durationSec ?? DEFAULT_HOLD_SEC) : 0;
    const end = next ? next.atSec : clipDur;
    return { preview: new ScenePreview(), at: Math.min(c.atSec + settle + 1.5, (c.atSec + end) / 2) };
  }), [sortedCues, clipDur, spec, loaded, presetEpoch]);
  useEffect(() => {
    const copy = document.createElement('canvas');
    let last = -1;
    capturePlaying.current = (s, frame) => {
      const i = currentScene();
      const job = thumbJobs[i];
      if (!job || i === last || job.preview.read() || s < job.at) return;
      last = i;
      copy.width = frame.width > frame.height ? 192 : 108;
      copy.height = frame.width > frame.height ? 108 : 192;
      copy.getContext('2d')?.drawImage(frame, 0, 0, copy.width, copy.height);
      job.preview.capture(copy);
    };
  }, [thumbJobs, clock, range?.startSec]);
  // Queue only cards within one screen of the visible set list. A long
  // storyboard otherwise compiles dozens of offscreen GPU presets on pause.
  const [nearby, setNearby] = useState<number[]>([]);
  useEffect(() => {
    const list = listRef.current;
    if (!loaded?.arrangement || !list) return;
    const cards = Array.from(list.querySelectorAll('.ce-scene'));
    const visible = new Set<number>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const i = cards.indexOf(entry.target);
        if (entry.isIntersecting) visible.add(i);
        else visible.delete(i);
      }
      setNearby([...visible].sort((a, b) => a - b));
    }, { root: list, rootMargin: '320px 0px' });
    cards.forEach(card => observer.observe(card));
    return () => observer.disconnect();
  }, [tab, loaded, sortedCues]);
  const queued = useMemo(() => {
    if (!loaded?.arrangement) return thumbJobs;
    return [...new Set(sceneIdx === null ? nearby : [sceneIdx, ...nearby])].map(i => thumbJobs[i]).filter(Boolean);
  }, [loaded, tab, sceneIdx, nearby, thumbJobs]);
  useEffect(() => {
    const feed = rendered ?? (loaded?.arrangement && loaded.scene.meters ? {meters: loaded.scene.meters, startSec: 0} : null);
    if ((!renderDone && !loaded?.arrangement) || !spec || !loaded || !feed || !range || playing || !viewActive || !queued.some(job => !job.preview.read())) return;
    let live = true;
    const timer = setTimeout(() => {
      void (async () => {
        const r = range;
        const wide = spec.width > spec.height;
        const programme = new BackgroundProgramme(feed.meters, loaded.routine, r, loaded.scene.metric, feed.startSec, wide, 108);
        const canvas = document.createElement('canvas');
        canvas.width = wide ? 192 : 108;
        canvas.height = wide ? 108 : 192;
        const ctx = canvas.getContext('2d');
        if (!ctx) { programme.dispose(); return; }
        const scene = {...loaded.scene, range: r, meterState: undefined, stripState: undefined, deckSpec: undefined};
        try {
          for (const job of queued) {
            if (!live) break;
            if (job.preview.read()) continue;
            const t = r.startSec + job.at;
            // Two frames back: the feed's ballistics settle a little.
            programme.at(spec, t - 1 / 15, 1 / 30);
            const background = programme.at(spec, t, 1 / 30);
            const pf = programmeFrame(spec, job.at, r.endSec - r.startSec);
            scene.look = pf.look;
            drawRoutineFrame(ctx, scene, t, canvas.width, canvas.height, {
              background, fade: pf.fade, impact: pf.impact, overlay: pf.overlay, cues: spec.viz.cues,
            });
            job.preview.capture(canvas);
            await new Promise((res) => setTimeout(res, 0));
          }
        } finally { programme.dispose(); }
      })();
    }, 320);
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, renderDone, rendered, spec, loaded, playing, viewActive]);

  // A long set can have hundreds of scene cards. Transport changes and
  // feedback should leave the inspector alone. Scene actions read the live clock.
  const sceneCards = useMemo(() => {

    const cards = sortedCues.map((cue, i) => {
      return (
        <div key={`${i}-${cue.atSec}`} data-scene-index={i}
          className={`ce-scene${selectedCue === i ? ' ce-scene-selected' : ''}`}>
          <button className="ce-open" aria-label={`Open scene ${i+1}`} onClick={() => openScene(i)}>
            <Thumbnail preview={thumbJobs[i].preview} />
          </button>
          <div className="ce-scene-main">
            <button className="ce-rail-time" onClick={() => openScene(i)} title={lookSummary(i).join(' · ')}>
              <b>{i+1}</b> {fmt(cue.atSec,true)} <span>{transitionBadge(cue.transition)} {cue.impact !== 'none' && cue.impact}</span>
            </button>
            <div className="ce-rail-preset">
              <button aria-label={`Previous preset for scene ${i+1}`} onClick={() => stepPreset(i,-1)}>◀</button>
              <select aria-label={`Scene ${i+1} preset`} value={cue.presetId} title={presetName(cue.presetId)}
                onChange={e => choosePreset(i,e.target.value)}>
                {nearby.includes(i) || !loaded?.arrangement || selectedCue === i ? presetOptions :
                  <option value={cue.presetId}>{presetName(cue.presetId)}</option>}
              </select>
              <button aria-label={`Next preset for scene ${i+1}`} onClick={() => stepPreset(i,1)}>▶</button>
            </div>
          </div>
          {i > 0 && <button className="btn btn-mini" title="Remove scene" onClick={(e) => { e.stopPropagation(); setCues(sortedCues.filter((_, k) => k !== i)); setSelectedCue(null); }}>×</button>}
        </div>
      );
    });
    if (!range || !loaded) return cards;
    const entries = loaded.routine.slots.flatMap((slot, i) => {
      const t = slot.entryMixSec;
      if (t < range.startSec || t >= range.endSec) return [];
      const track = loaded.scene.tracks.get(slot.trackId);
      const name = track?.title || 'Track ' + (i + 1);
      return [{at: t - range.startSec, row: (
        <button key={'entry-' + i} type="button" className="ce-entry"
          style={{color: slot.deck ? DECK_COLORS[slot.deck] : undefined}}
          title={name + (track?.artist ? ' · ' + track.artist : '') + ' · Jump to entry'}
          onClick={() => {stopAudio(); setPreviewT(t);}}>
          <time>{fmt(t-range.startSec,true)}</time>
          <b>{slot.deck} ↳</b>
          <span>#{i+1} {name}</span>
          <small>{track?.artist}</small>
        </button>
      )}];
    });
    return [...entries, ...cards.map((row, i) => ({at: sortedCues[i].atSec, row}))]
      // At the same displayed tenth, show the track entrance above the cue.
      .sort((a,b) => Math.round(a.at * 10) - Math.round(b.at * 10)).map(item => item.row);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearby, auto, presetOptions, sortedCues, selectedCue, loaded, thumbJobs, clipDur, presetName, stopAudio, clock, range?.startSec, range?.endSec]);

  const renderTransition = (cue: VizCue, index: number) => {
    const tr: CueTransition = cue.transition ?? { kind: 'crossfade' };
    const held = HELD_TRANSITIONS.includes(tr.kind);
    const setTr = (patch: Partial<CueTransition>) => { patchCue(index, { transition: { ...tr, ...patch } }); };
    const setKind = (kind: CueTransitionKind) => {
      const nowHeld = HELD_TRANSITIONS.includes(kind);
      const next: CueTransition = { ...tr, kind };
      if (!nowHeld) delete next.placement;
      if (kind === 'cut') delete next.durationSec;
      else if (nowHeld && !held) next.durationSec = Math.round(secPerBar * 2 * 100) / 100;
      else if (kind === 'crossfade' && held) delete next.durationSec;
      if (kind === 'blast' && !next.presetId) next.presetId = presetCatalogue().find((p) => p.id !== cue.presetId)?.id;
      if (kind === 'vfx' && !next.vfx) next.vfx = 'rgb';
      patchCue(index, { transition: kind === 'crossfade' && next.durationSec === undefined ? undefined : next });
    };
    const decksHere = loaded ? sceneDecks(loaded.routine) : [];
    return (
      <>
        <div className="layer-options" role="group" aria-label="Transition type">
          {TRANSITIONS.map(k => (
            <button key={k.id} title={k.title} aria-pressed={tr.kind === k.id} onClick={() => setKind(k.id)}>
              <LayerIcon id={k.id} />{k.id === 'vfx' ? 'VFX' : k.label.toLowerCase()}
            </button>
          ))}
        </div>
        {tr.kind === 'crossfade' && (
          <label className="layer-duration">Fade duration
            <input type="number" step={0.25} min={0} placeholder={String(spec?.viz.crossfadeSec ?? 2)} value={tr.durationSec ?? ''}
              onChange={e => setTr({ durationSec: e.target.value === '' ? undefined : Number(e.target.value) })} /> seconds
          </label>
        )}
        {held && <>
          <div className="layer-duration">Duration in bars
            <label><input aria-label="Duration in seconds" type="number" step={0.25} min={0.1} value={Number((tr.durationSec ?? DEFAULT_HOLD_SEC).toFixed(3))}
              onChange={e => setTr({ durationSec: Number(e.target.value) })} /> s</label>
          </div>
          <div className="layer-segments" role="group" aria-label="Duration in bars">
            {[0.5, 1, 2, 4, 8].map(b => {
              const d = Math.round(b * secPerBar * 100) / 100;
              return <button key={b} aria-pressed={Math.abs((tr.durationSec ?? DEFAULT_HOLD_SEC) - d) < 0.02}
                onClick={() => setTr({ durationSec: d })}>{b === 0.5 ? '½' : b}</button>;
            })}
          </div>
          <div className="layer-segments" role="group" aria-label="Placement">
            {(['before', 'after'] as const).map(p => (
              <button key={p} aria-pressed={(tr.placement ?? defaultPlacement(tr.kind)) === p}
                onClick={() => setTr({ placement: p })}>{p === 'before' ? 'Ends at cue ⇥' : '⇤ Starts at cue'}</button>
            ))}
          </div>
        </>}
        {tr.kind === 'blackout' && (
          <label className="ce-check"><input type="checkbox" checked={!!tr.hideWaves} onChange={e => setTr({ hideWaves: e.target.checked })} />Hide waveforms for full black</label>
        )}
        {tr.kind === 'solo' && (
          <div className="ce-seg">
            <span className="ce-muted">deck</span>
            <button className={`btn btn-mini${!tr.deck ? ' btn-selected' : ''}`} title="Whoever dominates as the solo begins" onClick={() => setTr({ deck: undefined })}>AUTO</button>
            {decksHere.map((d) => <button key={d} className={`btn btn-mini${tr.deck === d ? ' btn-selected' : ''}`} style={{ color: tr.deck === d ? undefined : DECK_COLORS[d] }} onClick={() => setTr({ deck: d })}>{d}</button>)}
          </div>
        )}
        {tr.kind === 'vfx' && (
          <div className="layer-segments layer-fx" role="group" aria-label="Effect">
            {VFX.map((v) => <button key={v.id} aria-pressed={(tr.vfx ?? 'rgb') === v.id} onClick={() => setTr({ vfx: v.id })}>{v.id === 'rgb' ? 'RGB split' : v.label.toLowerCase()}</button>)}
          </div>
        )}
        {tr.kind === 'blast' && (
          <>
            <span className="ce-muted">blast preset: {tr.presetId ? presetName(tr.presetId) : '—'}</span>
            <PresetBrowser selected={tr.presetId ? [tr.presetId] : []} height={130} onPick={(id) => setTr({ presetId: id })} />
          </>
        )}
      </>
    );
  };


  return (
    <div className="ce-view" data-testid="clip-editor">
      {/* ── Source bar ── */}
      <header className="ce-bar">
        <span className="ce-mode-label">CLIP</span>
        {source?.kind==='set' && <>
          <button className="btn btn-mini" disabled={!loaded} onClick={()=>void backToMix(Number(source.uuid.split('@')[0]))}>Mix Editor</button>
          {!isLive(source) && <button className="btn btn-mini" onClick={()=>{
            const id=Number(source.uuid.split('@')[0]);
            rememberTime(id,clock.read());
            setSource(setBoardSource(id,'live'));
          }}>Follow draft</button>}
          {liveSet && <span className="ce-muted">{draftStatus}</span>}
        </>}
        {source?.kind==='set' && <span className="ce-muted" title="Live Set playback · waveform-based preview meters · MP4 export unavailable">{loaded?.scene.title??'Set'}</span>}
        {source?.kind === 'session' && <span className="ce-muted">Session span {fmt(source.startS)}–{fmt(source.endS)}</span>}
        <button className={`btn btn-mini${spanOpen ? ' btn-selected' : ''}`} onClick={() => setSpanOpen(!spanOpen)} title="Clip an arbitrary Session span">SESSION SPAN</button>
        {spanOpen && (
          <span className="ce-span">
            <select value={sessionSpan.uuid} onChange={(e) => setSessionSpan({ ...sessionSpan, uuid: e.target.value })}>
              <option value="">session…</option>
              {sessions.map((s) => <option key={s.uuid} value={s.uuid}>{s.started_at.slice(0, 16)}</option>)}
            </select>
            <input type="number" value={sessionSpan.startS} onChange={(e) => setSessionSpan({ ...sessionSpan, startS: Number(e.target.value) })} title="start (session seconds)" />
            <span className="ce-muted">→</span>
            <input type="number" value={sessionSpan.endS} onChange={(e) => setSessionSpan({ ...sessionSpan, endS: Number(e.target.value) })} title="end (session seconds)" />
            <button className="btn btn-mini" disabled={!sessionSpan.uuid || sessionSpan.endS <= sessionSpan.startS}
              onClick={() => { setSource({ kind: 'session', uuid: sessionSpan.uuid, startS: sessionSpan.startS, endS: sessionSpan.endS }); setSpanOpen(false); }}>OPEN</button>
          </span>
        )}
        <button className={`btn btn-mini${pickerOpen ? ' btn-selected' : ''}`} onClick={() => setPickerOpen(!pickerOpen)} title="Routines, transitions, takes and candidates to clip">SOURCES</button>
        <span className="ce-grow" />
        {loaded && <span className="ce-title" title={loaded.scene.title}>{look.title || loaded.scene.title}</span>}
        {busy && !exporting && <span className="ce-muted">{progress?.stage === 'audio' ? 'rendering mix' : progress?.stage} {pct}%</span>}
        <button className={`btn btn-mini${storyboardsOpen ? ' btn-selected' : ''}`} aria-expanded={storyboardsOpen}
          onClick={() => {
            if (!storyboardsOpen) setStoryboardName(spec?.look.title || loaded?.scene.title || '');
            setStoryboardsOpen(!storyboardsOpen);
          }}>STORYBOARDS</button>
        <button className="btn btn-primary" title={source?.kind==="set"?"Set video export unavailable":undefined} disabled={!renderDone || busy} onClick={() => void run().catch(() => {})} data-testid="export-button">
          {exporting ? `EXPORTING ${pct}%` : 'EXPORT MP4'}
        </button>
      </header>
      <div>
        {storyboardsOpen && (
          <section className="ce-group ce-storyboard-library" aria-label="Saved storyboards">
            <h4>Saved storyboards</h4>
            {spec && <form className="ce-seg ce-wrap" onSubmit={(e) => {
              e.preventDefault();
              const name = storyboardName.trim();
              if (name && !saveStoryboard.isPending) saveStoryboard.mutate({ name, spec });
            }}>
              <input type="text" aria-label="Storyboard name" value={storyboardName} maxLength={120}
                onChange={(e) => setStoryboardName(e.target.value)} placeholder="Storyboard name" />
              <button className="btn btn-mini" disabled={!storyboardName.trim() || saveStoryboard.isPending}>
                {saveStoryboard.isPending ? 'SAVING…' : 'SAVE AS NEW'}
              </button>
            </form>}
            {saveStoryboard.isError && <div className="ce-error" role="alert">Could not save storyboard. Try again.</div>}
            {storyboards.isPending && <p className="ce-muted">Loading saved storyboards…</p>}
            {storyboards.isError && <button className="btn btn-mini" onClick={() => void storyboards.refetch()}>RETRY LOADING</button>}
            {storyboards.data?.length === 0 && <p className="ce-muted">No saved storyboards yet.</p>}
            <div className="ce-saved-storyboards">
              {storyboards.data?.map((entry) => (
                <div className="ce-seg" key={entry.id}>
                  <button className="btn btn-mini" onClick={() => openStoryboard(entry.spec)}>{entry.name}</button>
                  <time className="ce-muted" dateTime={entry.savedAt}>{new Date(entry.savedAt).toLocaleString()}</time>
                </div>
              ))}
            </div>
            <div className="ce-seg ce-wrap">
              {spec && <button className="btn btn-mini" title="Download this clip as a portable .clip.json" onClick={() => {
                const url = URL.createObjectURL(new Blob([clipSpecFile(spec)], { type: 'application/json' }));
                const a = document.createElement('a');
                a.href = url;
                a.download = `${(spec.look.title || loaded?.scene.title || 'clip').replace(/[^\w.-]+/g, '-')}.clip.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}>EXPORT JSON</button>}
              <label className="btn btn-mini" title="Open a .clip.json (its source opens with it)">
                IMPORT JSON
                <input type="file" accept=".json,application/json" hidden onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  void file.text().then((text) => {
                    const next = parseClipSpecFile(text);
                    openStoryboard(next);
                  }).catch((err: unknown) => toast(`Not a clip file: ${err instanceof Error ? err.message : String(err)}`));
                }} />
              </label>
            </div>
          </section>
        )}
        {(loadError || error) && <div className="ce-error" data-testid="load-error">{loadError ?? error}</div>}

      </div>

      {/* ── Preview + inspector ── */}
      <div className={`ce-body${pickerOpen ? '' : ' ce-body-nopicker'}`}>
        <div className="ce-monitor">
        <div className="ce-stage">
          <canvas ref={previewRef} width={spec && spec.width > spec.height ? 960 : 540} height={spec && spec.width > spec.height ? 540 : 960} className={`ce-preview${spec && spec.width > spec.height ? ' ce-preview-wide' : ''}`} />
          {!source && <div className="ce-empty">Pick a Routine, Transition, Take or Session span.</div>}
          {source && !rendered && !loaded?.arrangement && !loadError && (
            <div className="ce-empty">
              {loaded ? `Rendering the mix for preview… ${pct}%` : 'Loading…'}
              <div className="ce-progress"><div style={{ width: `${pct}%` }} /></div>
            </div>
          )}
        </div>

        {spec && loaded && range && <ClipFeedback key={notePrefix}
          prefix={notePrefix} notes={notes}
          frozenNotes={liveSet ? undefined : loaded?.arrangement?.storyboard?.notes}
          onNotes={liveSet ? setBoardNotes : undefined} start={range.startSec} end={range.endSec}
          active={viewActive} presetName={presetName}
          refresh={()=>refreshNotes(v=>v+1)}
          capture={()=>feedbackPoint(clock.read(),range.startSec,sortedCues,loaded.scene,playing)}
          seek={t=>{stopAudio();setPreviewT(t)}}
        />}
        </div>
        {spec && loaded && range && (
          <aside className={spec.width > spec.height ? "ce-rail ce-wide" : "ce-rail"} aria-label="Scenes">
            <div className="ce-rail-heading">SCENES <span>{sortedCues.length}</span></div>
            <div className="ce-scenes" ref={listRef}>{sceneCards}</div>
            <button className="btn btn-mini" onClick={() => {
              const at = snapCue(loaded.routine, range.startSec, clock.read() - range.startSec, snap, 0, clipDur - 0.01);
              if (at === null) return;
              const existing = sortedCues.findIndex((c) => Math.abs(c.atSec - at) < 0.01);
              if (existing >= 0) { openScene(existing); return; }
              const prev = [...sortedCues].reverse().find((c) => c.atSec <= at);
              const next = [...sortedCues, { atSec: at, presetId: prev?.presetId ?? 'voyage', impact: 'flash' as const }].sort((a, b) => a.atSec - b.atSec);
              setCues(next);
              setSelectedCue(next.findIndex((c) => c.atSec === at));
              setTab('scene');
            }}>+ SCENE AT PLAYHEAD</button>
          </aside>
        )}

        {spec && loaded && range && full && (
          <aside className={spec.width > spec.height ? "ce-inspector ce-wide" : "ce-inspector"}>
            <nav className="ce-tabs">
              {([['storyboard', 'STORYBOARD'], ['scene', sceneIdx !== null ? `SCENE ${sceneIdx + 1}` : 'SCENE'], ['look', 'BASE LOOK'], ['output', 'OUTPUT']] as [Tab, string][]).map(([t, label]) => (
                <button key={t} className={`btn btn-mini${tab === t ? ' btn-selected' : ''}`}
                  onClick={() => { if (t === 'scene' && sceneIdx === null) setSelectedCue(currentScene()); setTab(t); }}>{label}</button>
              ))}
            </nav>

            {tab === 'storyboard' && (
              <div className="ce-pane">
                <details className="ce-group ce-details" open>
                  <summary><h4>Auto storyboard <span className="ce-muted">scenes on the drops + phrases of the audible tracks</span></h4></summary>
                  <div className="ce-seg">
                    {([['storyboard', 'ARC', 'Mixer-forward intro → blackout into the drop → restyles that brighten the visualizer and strip the UI'], ['rotation', 'ROTATION', 'Presets cycle on drops / phrases; optional varied transitions / look changes']] as const).map(([id, label, title]) => (
                      <button key={id} title={title} className={`btn btn-mini${(auto.style ?? 'storyboard') === id ? ' btn-selected' : ''}`} onClick={() => setAuto({ ...auto, style: id })}>{label}</button>
                    ))}
                  </div>
                  <div className="ce-chips">
                    <span className="ce-muted">presets</span>
                    {auto.presets.map((id, i) => (
                      <button key={id} className="btn btn-mini btn-selected" title="Remove" onClick={() => setAuto({ ...auto, presets: auto.presets.filter((x) => x !== id) })}>
                        {i + 1} {presetName(id)} ×
                      </button>
                    ))}
                  </div>
                  <PresetBrowser
                    selected={auto.presets}
                    ordered
                    height={160}
                    onPick={(id) => setAuto({ ...auto, presets: auto.presets.includes(id) ? auto.presets.filter((x) => x !== id) : [...auto.presets, id] })}
                  />
                  <div className="ce-fields">
                    <label>drop impact
                      <select value={auto.dropImpact} onChange={(e) => setAuto({ ...auto, dropImpact: e.target.value as VizImpact })}>
                        {IMPACTS.map((i) => <option key={i} value={i}>{i}</option>)}
                      </select>
                    </label>
                    <label>phrase impact
                      <select value={auto.phraseImpact} onChange={(e) => setAuto({ ...auto, phraseImpact: e.target.value as VizImpact })}>
                        {IMPACTS.map((i) => <option key={i} value={i}>{i}</option>)}
                      </select>
                    </label>
                    <label>min gap s<input type="number" min={4} step={1} value={auto.minGapSec} onChange={(e) => setAuto({ ...auto, minGapSec: Number(e.target.value) })} /></label>
                    <label className="ce-check"><input type="checkbox" checked={auto.phrasePulses} onChange={(e) => setAuto({ ...auto, phrasePulses: e.target.checked })} />phrase pulses</label>
                    {auto.style === 'rotation' && <>
                      <label className="ce-check"><input type="checkbox" checked={!!auto.transitions} onChange={(e) => setAuto({ ...auto, transitions: e.target.checked })} />vary transitions</label>
                      <label className="ce-check"><input type="checkbox" checked={!!auto.lookChanges} onChange={(e) => setAuto({ ...auto, lookChanges: e.target.checked })} />look changes</label>
                    </>}
                  </div>
                  <button className="btn" disabled={!metric} onClick={() => { if (metric) { setCues(autoVizCues(metric, range, auto, secPerBar)); setSelectedCue(null); } }}>GENERATE STORYBOARD</button>
                </details>

                <section className="ce-group">
                  <h4>Default crossfade <span className="ce-muted">
                    <input className="ce-inline-num" type="number" step={0.5} min={0} value={spec.viz.crossfadeSec} onChange={(e) => update({ viz: { ...spec.viz, crossfadeSec: Number(e.target.value) } })} /> s</span></h4>
                </section>
              </div>
            )}

            {tab === 'scene' && (
              <div className="ce-pane">
                {!sceneCue && <span className="ce-muted">Pick a scene from the list or timeline.</span>}
                {sceneCue && sceneIdx !== null && (() => {
                  const cue = sceneCue;
                  const preset = isPresetLoaded(cue.presetId) ? exportPresetById(cue.presetId) : null;
                  const params = cue.params ?? {};
                  const setParam = (pid: string, v: number | null) => {
                    const next = { ...params };
                    if (v === null) delete next[pid]; else next[pid] = v;
                    patchCue(sceneIdx, { params: next });
                  };
                  const changed = Object.keys(cue.look ?? {}).length;
                  const prevLook = sceneIdx > 0 ? sortedCues[sceneIdx - 1].look : undefined;
                  return (
                    <>
                      <div className="ce-scene-head">
                        <button className="btn btn-mini" disabled={sceneIdx === 0} onClick={() => openScene(sceneIdx - 1)}>◀</button>
                        <b>SCENE {sceneIdx + 1}/{sortedCues.length}</b>
                        <strong>{presetName(cue.presetId)}</strong>
                        <button className="btn btn-mini" disabled={sceneIdx >= sortedCues.length - 1} onClick={() => openScene(sceneIdx + 1)}>▶</button>
                        <label className="ce-muted">at <input className="ce-inline-num" type="number" step={0.1} min={0} disabled={sceneIdx === 0} value={Number(cue.atSec.toFixed(2))}
                          onChange={(e) => patchCue(sceneIdx, { atSec: Math.max(0.1, Number(e.target.value)) })} /> s</label>
                        {sceneIdx > 0 && snap > 0 && <button className="btn btn-mini" title="Align this scene to the selected grid"
                          onClick={() => moveCue(sceneIdx, cue.atSec)}>SNAP TO GRID</button>}
                        <button className="btn btn-mini" title="Preview this scene" onClick={() => previewAfterCue(cue)}>◉ PREVIEW</button>
                        <span className="ce-grow" />
                        {sceneIdx > 0 && <button className="btn btn-mini" title="Remove scene" onClick={() => { setCues(sortedCues.filter((_, k) => k !== sceneIdx)); setSelectedCue(null); setTab('storyboard'); }}>DELETE</button>}
                      </div>

                      <SceneLayers index={sceneIdx} cue={cue} look={sceneLook}
                        prior={sceneIdx ? looks[sceneIdx - 1] : spec.look}
                        end={sortedCues[sceneIdx + 1]?.atSec ?? clipDur} beat={loaded.routine.secPerBeat}
                        patch={v => patchCue(sceneIdx, v)} change={setSceneLook} clear={clearSceneLook}
                        seek={t => seekRef.current(t)} transition={renderTransition(cue, sceneIdx)}
                        visualizer={
                      <div className="ce-group">
                        <div className="layer-title">Visualizer
                          <button aria-expanded={browseOpen} onClick={() => setBrowseOpen(!browseOpen)}>
                            {browseOpen ? 'Close browser' : 'Browse presets'}
                          </button>
                        </div>
                        <div className="layer-preset">
                          <button aria-label="Previous preset" onClick={() => stepPreset(sceneIdx, -1)}>‹</button>
                          <strong>{presetName(cue.presetId)}</strong>
                          <button aria-label="Next preset" onClick={() => stepPreset(sceneIdx, 1)}>›</button>
                        </div>
                        {browseOpen && <PresetBrowser selected={[cue.presetId]} height={150} onPick={(id) => { patchCue(sceneIdx, { presetId: id, params: id === cue.presetId ? cue.params : undefined }); previewAfterCue(cue); }} />}
                        {preset && !!preset.params?.length && (
                          <button className="layer-expand" aria-expanded={paramsOpen} onClick={() => setParamsOpen(!paramsOpen)}>
                            {paramsOpen ? '−' : '+'} Tune preset{Object.keys(params).length ? ` · ${Object.keys(params).length} adjusted` : ''}
                          </button>
                        )}
                        {paramsOpen && preset && (preset.params ?? []).length > 0 && (
                          <div className="ce-sliders">
                            {(preset.params ?? []).map((pp) => {
                              const v = params[pp.id] ?? pp.default;
                              return (
                                <label key={pp.id}><span>{pp.label}</span>
                                  <input type="range" min={pp.min} max={pp.max} step={pp.step} value={v} onChange={(e) => setParam(pp.id, Number(e.target.value))} />
                                  <span className="ce-val" title="double-click to reset" onDoubleClick={() => setParam(pp.id, null)}>{v.toFixed(pp.step < 0.1 ? 2 : 1)}</span>
                                </label>
                              );
                            })}
                            <button className="btn btn-mini" onClick={() => patchCue(sceneIdx, { params: undefined })}>RESET PARAMETERS</button>
                          </div>
                        )}
                      </div>

                        }
                        titleCard={
                      <div className="ce-group">
                        <h4>Title card</h4>
                        <label className="ce-check">
                          <input type="checkbox" checked={cue.titleCardOffsetSec !== undefined}
                            onChange={(e) => patchCue(sceneIdx, { titleCardOffsetSec: e.target.checked ? -0.28 : undefined })} />
                          Cue title card with this scene
                        </label>
                        {cue.titleCardOffsetSec !== undefined && range && <div className="ce-fields">
                          <label>Entrance offset (s)
                            <input type="number" min={-5} max={5} step={0.01} value={cue.titleCardOffsetSec}
                              onChange={(e) => {
                                if (e.target.value !== '') patchCue(sceneIdx, { titleCardOffsetSec: Math.max(-5, Math.min(5, Number(e.target.value))) });
                              }} />
                          </label>
                          <button className="btn btn-mini" onClick={() => {
                            stopAudio();
                            setPreviewT(Math.max(range.startSec, Math.min(range.endSec, range.startSec + cue.atSec + (cue.titleCardOffsetSec ?? 0) + 0.28)));
                          }}>PREVIEW LANDING</button>
                        </div>}
                      </div>

                        }
                        actions={
                        <div className="ce-seg">
                          {changed > 0 && <button className="btn btn-mini" title="This scene inherits the look" onClick={() => patchCue(sceneIdx, { look: undefined })}>Clear look changes</button>}
                          {prevLook && <button className="btn btn-mini" title="Repeat the previous scene's look changes" onClick={() => { patchCue(sceneIdx, { look: { ...prevLook } }); previewAfterCue(cue); }}>Copy previous look changes</button>}
                        </div>
                        }
                      />
                    </>
                  );
                })()}
              </div>
            )}

            {tab === 'look' && (
              <div className="ce-pane">
                <span className="ce-muted">The clip's starting look; scenes change it from their cue on.</span>
                <LookControls look={look} onChange={updateLook} onCaption={rememberHandle}>
                  <label className="lk-row"><span className="lk-label">File name</span><input className="lk-input" type="text" placeholder={loaded.scene.title} value={look.title} onChange={(e) => updateLook({ title: e.target.value })} /></label>
                </LookControls>
              </div>
            )}

            {tab === 'output' && (
              <div className="ce-pane">
                <section className="ce-group">
                  <h4>Range <span className="ce-muted">{fmt(clipDur)} of {fmt(full.endSec - full.startSec)}</span></h4>
                  <div className="ce-fields">
                    <label>in<input type="number" step={0.5} value={(range.startSec - full.startSec).toFixed(1)} onChange={(e) => update({ range: { startSec: full.startSec + Number(e.target.value), endSec: range.endSec } })} /></label>
                    <label>out<input type="number" step={0.5} value={(range.endSec - full.startSec).toFixed(1)} onChange={(e) => update({ range: { startSec: range.startSec, endSec: full.startSec + Number(e.target.value) } })} /></label>
                    <label>fade in s<input type="number" step={0.1} min={0} value={spec.fadeInSec} onChange={(e) => update({ fadeInSec: Number(e.target.value) })} /></label>
                    <label>fade out s<input type="number" step={0.1} min={0} value={spec.fadeOutSec} onChange={(e) => update({ fadeOutSec: Number(e.target.value) })} /></label>
                  </div>
                  <button className="btn btn-mini" onClick={() => update({ range: null })}>WHOLE MIX</button>
                </section>
                <section className="ce-group">
                  <h4>Video</h4>
                  <div className="ce-seg">
                    <span className="ce-muted">fps</span>
                    {[30, 60].map((f) => <button key={f} className={`btn btn-mini${spec.fps === f ? ' btn-selected' : ''}`} onClick={() => update({ fps: f })}>{f}</button>)}
                    <span className="ce-muted">{spec.width}×{spec.height} · H.264 + AAC</span>
                  </div>
                  <div className="ce-seg">
                    <span className="ce-muted">frame</span>
                    <button className={`btn btn-mini${spec.width < spec.height ? ' btn-selected' : ''}`} onClick={() => update({ width: 1080, height: 1920 })}>PORTRAIT</button>
                    <button className={`btn btn-mini${spec.width > spec.height ? ' btn-selected' : ''}`} onClick={() => update({ width: 1920, height: 1080 })}>LANDSCAPE</button>
                  </div>
                  {progress && exporting && (
                    <div data-testid="export-progress">
                      <div className="ce-muted">{progress.stage} {pct}% {progress.detail ?? ''}</div>
                      <div className="ce-progress"><div style={{ width: `${pct}%` }} /></div>
                    </div>
                  )}
                  {result?.url && (
                    <div data-testid="export-result" className="ce-result">
                      <span>{result.frames} frames · {result.seconds.toFixed(1)} s</span>
                      <a href={result.url} target="_blank" rel="noreferrer">{result.path}</a>
                    </div>
                  )}
                </section>
              </div>
            )}
          </aside>
        )}
        {pickerOpen && <div className="ce-picker">
          <MixPicker
            openPair={null}
            openRefKey={pickerRefKey}
            tracks={allTracks}
            transitions={transitionRows}
            cameos={cameoRows}
            routines={routineRows}
            routineTakes={unpromotedTakes}
            candidates={unconfirmedCandidates}
            takes={takeRows}
            deckTracks={deckTracks}
            busy={false}
            onOpen={onPick}
            onRenameTransition={noopEdit}
            onToggleFavoriteTransition={noopEdit}
            onDeleteTransition={noopEdit}
            trackById={trackById}
          />
        </div>}
      </div>

      {/* ── Transport + timeline ── */}
      {loaded && range && full && spec && (
        <footer className="ce-transport">
          <div className="ce-transport-row">
            <PreviewTransport playing={playing} disabled={(!rendered && !loaded.arrangement) || (busy && renderDone) || storyboardsOpen || spanOpen}
              toggle={playing ? stopAudio : play} />
            <select aria-label="Visualizer preview resolution" title="Visualizer resolution during editing. Waveforms and output settings stay unchanged." value={resolution}
              onChange={e=>setResolution(Number(e.target.value) as 270|360|540)}>
              <option value="270">Viz · 270p</option>
              <option value="360">Viz · 360p</option>
              <option value="540">Viz · 540p</option>
            </select>
            <TransportClock grid={loaded.routine} clock={clock} start={range.startSec} duration={clipDur} />
            <label className="ce-snap" title="Snap scene flags and new scenes. Hold Option or Alt while dragging to move freely.">
              SNAP <select value={snap} onChange={(e) => setSnap(Number(e.target.value) as SnapBeats)}>
                <option value={0}>Off</option><option value={1}>Beat</option><option value={4}>Bar</option><option value={16}>16 beats</option>
              </select>
            </label>
            <button className="btn btn-mini" onClick={() => update({ range: { startSec: Math.min(clock.read(), range.endSec - 2), endSec: range.endSec } })} title="Clip starts at the playhead">IN ⇤</button>
            <button className="btn btn-mini" onClick={() => update({ range: { startSec: range.startSec, endSec: Math.max(clock.read(), range.startSec + 2) } })} title="Clip ends at the playhead">⇥ OUT</button>
            {rendered && !renderDone && <span className="ce-muted">rendering {pct}% · preview ready to {fmt(Math.max(0, readyUntil - range.startSec))}</span>}
            <span className="ce-grow" />
            <span className="ce-legend"><i className="ce-dot-drop" />drop <i className="ce-dot-cue" />cue <i className="ce-dot-pulse" />pulse</span>
          </div>
          <ClipTimeline
            routine={loaded.routine}
            full={full}
            range={range}
            clock={clock}
            notes={notes}
            metric={rendered || loaded?.arrangement ? metric : null}
            playing={playing}
            readyUntil={renderDone ? null : readyUntil}
            cues={sortedCues}
            crossfadeSec={spec.viz.crossfadeSec}
            selectedCue={selectedCue}
            onSeek={(t) => { if (playing) stopAudio(); setPreviewT(t); }}
            onRange={(r) => update({ range: r })}
            snap={snap}
            onCueMove={moveCue}
            onCueSelect={(i) => { if (i !== null) openScene(i); else setSelectedCue(null); }}
          />
        </footer>
      )}
    </div>
  );
}
