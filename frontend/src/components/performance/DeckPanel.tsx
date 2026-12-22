import { WaveMixer } from './WaveMixer';
/**
 * One Deck panel + its full-width waveform — deck-blind: everything reads
 * the nearest <DeckScope>, so the same component renders every Deck A–D.
 *
 * Ultra-flat layout (perf-layout 01): thin minimap header, then ONE dense
 * horizontal band in three zones ordered outer → inner (`mirrored` flips
 * the zone order, so both MIX zones meet at the crossfader strip):
 *   TRACK — persistent, curation class (yellow accent: edits write to the
 *           library): title/artist, tag pills, energy, tempo/grid cluster.
 *   PLAY  — three equal rows: jump|nudge, pads|CUE, pads|PLAY.
 *   MIX   — TRIM | [LOW MID HI] | FLT knobs, VOL + PITCH label-on-handle
 *           faders, KEY + effective-BPM(+pitch%) readouts beside MATCH.
 * Habit controls never mirror: transport order, slider polarity (right =
 * faster) and the foot's readout/button order are identical on every Deck.
 */
import {waveformFillTimeAt} from '../../performance/waveformFillView';
import {useHeardWaveformClock} from '../../performance/useHeardWaveformClock';
import{ResetMixButton}from'../../performance/ResetMixButton';
import {OutputDelayCue} from '../../performance/OutputDelayCue';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useDeck, useDeckReady, useDecks, useDeckSnapshot, useDeckSyncStatus, deckReadyNow, useBeatjumpBeats } from '../../hooks/useDeck';
import { useAutomationGhost, useMixer, useMixerValue } from '../../hooks/useMixer';
import { useTakeoverHint } from '../../hooks/useTakeoverHint';
import { takeoverKey } from '../../midi/takeoverFeedback';
import { useScrubTransport } from '../../hooks/useScrubTransport';
import { useViewActive } from '../../contexts/viewActive';
import WebGLWaveform from '../WebGLWaveform';
import {DeckActionTrail, playbackVisualState} from '../../performance/DeckActionTrail';
import WaveformMinimap from '../WaveformMinimap';
import { useStemWaveforms } from '../../waveform/useStemWaveform';
import { ALL_ON, stemMaskHistoryFor } from '../../performance/stemMaskHistory';
import type { StemMask } from '../../performance/stemMaskHistory';
import TagPill from '../TagPill';
import { TransportPair } from '../deckControls/TransportPair';
import { HotCuePads } from '../deckControls/HotCuePads';
import { BeatjumpRow } from '../deckControls/BeatjumpRow';
import { CueWalkButtons } from '../deckControls/CueWalkButtons';
import { LoopRow } from '../deckControls/LoopRow';
import { EnergyIcon, MusicIcon, PersonIcon, SpeedIcon, TagIcon } from '../icons';
import { BpmControl } from '../deckControls/BpmControl';
import { HFader, Knob } from './MixerStrip';
import { PlayGuideMinimapMarks } from '../../performance/PlayGuideMinimapMarks';
import { TagPopover } from './TagPopover';
import TagManagementModal from '../TagManagementModal';
import { createPortal } from 'react-dom';
import { useDeckDropTarget } from '../../selection/deckDrop';
import { DeckDropOverlay } from '../../selection/DeckDropOverlay';
import { NUDGE_BEND_PERCENT, composeRate, effectiveBpm, keyDrifted } from '../../playback/tempo';
import { DECK_COLORS, hexToRgbTriplet } from '../../theme/deckColors';
import { AUDIBILITY_FILL_ALPHA } from '../../theme/markers';
import { trackWindowSeconds } from '../../utils/waveformZoom';
import { channelFaderToGain, trimToGain } from '../../playback/mixerMath';
import { createStripHistory } from '../../performance/stripHistory';
import type { StripValues } from '../../performance/stripHistory';
import { eqValueToGain } from '../../playback/graph';
import { filterGroupGains } from '../../waveform/filterModulation';
import type { Mixer } from '../../playback/mixer';
import { focusDeck, useControlFocus } from '../../performance/controlFocus';
import { formatKeyDisplay } from '../../utils/keyUtils';
import { getBpmColor, getKeyColor } from '../../utils/displayColors';
import { setKeyLockFlag } from '../../playback/keyLockStore';
import { DECK_KEYS } from './performanceKeys';
import { CHANNEL_IDS, STEM_NAMES } from '../../playback/mixer';
import type { ChannelId, StemName } from '../../playback/mixer';
import { presentationOf } from '../../utils/presentationStore';
import { primaryModGlyph, primaryModName } from '../../utils/platform';

/** Stem kill-switch labels (stems #210): compact, hardware-ish. */
const STEM_LABELS: Record<StemName, string> = {
  vocals: 'VOC',
  drums: 'DRM',
  bass: 'BAS',
  other: 'OTH',
};
import type { EqBand } from '../../playback/graph';
import type { Track } from '../../types';

/** How long the MATCH out-of-reach hint stays up. */
const MATCH_HINT_MS = 2000;

/**
 * The deck's Track, kept fresh: the scope's loadedTrack is a snapshot from
 * load time, but the panel edits BPM/title/artist/energy in place — so the
 * panel reads through the query cache (seeded with the loaded snapshot) and
 * edits invalidate ['track', id].
 */
/** Stem-row affordance (stems review): for a loaded stem-less track, a
 * hover swaps the disabled kill buttons for EXTRACT STEMS — enqueues a
 * stem-split task, polls has_stems, then offers a one-click reload of
 * this deck (the Load is what flips it onto the stems path). */
function useStemRowState(
  loadedTrack: Track | null,
  stemsLoaded: boolean,
  loadTrack: (track: Track) => void
) {
  const [hovered, setHovered] = useState(false);
  const [extracting, setExtracting] = useState<number | null>(null);
  const [ready, setReady] = useState<Track | null>(null);
  const trackId = loadedTrack?.id ?? null;

  // New load resets the affordance.
  useEffect(() => {
    setExtracting(null);
    setReady(null);
  }, [trackId]);

  // Poll while a split is in flight (the task takes ~20-40s).
  useEffect(() => {
    if (extracting === null) return;
    const timer = setInterval(async () => {
      try {
        const fresh = await api.tracks.getById(extracting);
        if (fresh.has_stems) {
          setReady(fresh);
          setExtracting(null);
        }
      } catch {
        /* keep polling */
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [extracting]);

  const wantsAffordance = trackId !== null && !stemsLoaded;
  let action: { label: string; title: string; disabled: boolean; run: () => void } | null = null;
  if (wantsAffordance && ready) {
    action = {
      label: 'STEMS READY — RELOAD',
      title: 'Stems extracted; reload the track to use them',
      disabled: false,
      run: () => loadTrack(ready),
    };
  } else if (wantsAffordance && extracting !== null) {
    action = {
      label: 'SPLITTING…',
      title: 'Stem separation running (~30s)',
      disabled: true,
      run: () => {},
    };
  } else if (wantsAffordance && hovered) {
    action = {
      label: 'EXTRACT STEMS',
      title: 'Split this track into stems (background task)',
      disabled: false,
      run: () => {
        if (trackId === null) return;
        setExtracting(trackId);
        api.tracks.extractStems(trackId).catch(() => setExtracting(null));
      },
    };
  }
  return {
    action,
    onHover: () => setHovered(true),
    onLeave: () => setHovered(false),
  };
}

/** The EFFECTIVE live stem mask (stems #213): an automation lane that
 * holds stems wins (ADR 0022), else the user's kill state. Returns a
 * stable-when-unchanged callback for per-frame sampling. */
function useLiveStemMask(deck: ChannelId): () => StemMask {
  const mixer = useMixer();
  const cache = useRef<{ src: unknown; mask: StemMask }>({ src: null, mask: ALL_ON });
  return useCallback(() => {
    const stems =
      mixer.getAutomation(deck)?.stems ?? mixer.getChannelState(deck).stems;
    if (stems !== cache.current.src) {
      cache.current = {
        src: stems,
        mask: [
          stems.vocals ? 1 : 0,
          stems.drums ? 1 : 0,
          stems.bass ? 1 : 0,
          stems.other ? 1 : 0,
        ],
      };
    }
    return cache.current.mask;
  }, [mixer, deck]);
}

function useDeckTrack(): Track | null {
  const { loadedTrack } = useDeck();
  const { data } = useQuery<Track>({
    queryKey: ['track', loadedTrack?.id],
    queryFn: () => api.tracks.getById(loadedTrack!.id),
    enabled: loadedTrack !== null,
    placeholderData: loadedTrack ?? undefined,
    staleTime: 60_000,
  });
  return loadedTrack === null ? null : (data ?? loadedTrack);
}

/** Persist a track-metadata edit and refresh everything it can touch. */
function useTrackEdit(track: Track | null) {
  const queryClient = useQueryClient();
  const enabled = track !== null;
  const commit = (data: Parameters<typeof api.tracks.update>[1]) => {
    if (!track) return;
    void (async () => {
      await api.tracks.update(track.id, data);
      void queryClient.invalidateQueries({ queryKey: ['track', track.id] });
      // Both track-table sources in the embedded library.
      void queryClient.invalidateQueries({ queryKey: ['tracks'] });
      void queryClient.invalidateQueries({ queryKey: ['playlist'] });
    })();
  };
  return { enabled, commit };
}

// ── Waveform ─────────────────────────────────────────────────────────────

export function DeckWaveform({
  showMixer = false,
  visibleSeconds,
  onVisibleSecondsChange,
}: {
  showMixer?: boolean;
  /** The one zoom all four Decks share (WALL-CLOCK seconds) — held by the view. */
  visibleSeconds: number;
  onVisibleSecondsChange: (seconds: number) => void;
}) {
  const { deck, engine, loadedTrack, beatjump } = useDeck();
  const waveformClock=useHeardWaveformClock(engine);
  const beatjumpBeats = useBeatjumpBeats(beatjump);
  const controlFocus = useControlFocus();
  const focused = controlFocus.left === deck || controlFocus.right === deck;
  const ready = useDeckReady();
  const visualState = useDeckSnapshot(playbackVisualState);
  const cuePoint = useDeckSnapshot((s) => s.cuePoint);
  const loop = useDeckSnapshot((s) => s.loop);
  // Any audibly-advancing state pins the waveform loop at 60fps and wakes it
  // instantly at play (performance-hardening 01) — same set usePlayGuides
  // treats as "moving".
  const advancing = useDeckSnapshot(
    (s) => s.playing || s.pendingPlay || s.previewing || s.hotCuePreviewSlot !== null || s.scratching,
  );

  const transport = useScrubTransport();
  const mixer = useMixer();
  // Stem waveforms (stems #213): per-stem textures + a per-column mask
  // sampled per frame — history behind the playhead (what was actually
  // heard, the EQ-modulation idiom), the live kill state ahead. Toggles
  // touch nothing heavy: no recomposite, no texture churn.
  const stemsLoaded = useDeckSnapshot((s) => s.stemsLoaded);
  const stemWaveforms = useStemWaveforms(loadedTrack?.id ?? null, stemsLoaded);
  const liveStemMask = useLiveStemMask(deck);
  const stemHistory = stemMaskHistoryFor(deck);
  useEffect(() => {
    stemHistory.clear();
  }, [stemHistory, loadedTrack?.id]);
  const stemMaskAt = useCallback(
    (t: number) => stemHistory.at(t, liveStemMask()),
    [stemHistory, liveStemMask]
  );
  const viewActive = useViewActive();
  // The deck's channel state (replaced immutably on every mixer move):
  // wakes the idle waveform loop so a PAUSED deck retints instantly on
  // fader/EQ moves, and restarts the fill recorder loop below
  // (performance-hardening 01 × performance-mode 09).
  const channelState = useMixerValue((m) => m.getChannelState(deck));

  // Per-gesture wake (#155): every transport gesture — notably paused MIDI
  // jog seeks, which arrive sparser than 60fps — pulls an idle-parked
  // render loop forward to the next frame. Without this the loop re-parks
  // on its 250ms poll between jog ticks and paused scrubbing jitters.
  const subscribeWake = useCallback(
    (cb: () => void) => engine.addTransportEventListener(cb),
    [engine],
  );

  // Live mixer → waveform modulation (performance-mode 09, the sessions-19
  // semantics applied live): EQ dims/removes its band group; trim scales
  // (display-normalized to center, capped at 1). PRE-FADER by design — the
  // fader renders as the area fill below, never as waveform height. The
  // renderer resamples the modTex every frame, so this closure self-updates;
  // channel states are replaced immutably, so the curve math is
  // identity-cached and the per-sample cost is a reference check.
  const modCacheRef = useRef<{
    state: ReturnType<Mixer['getChannelState']> | null;
    auto: ReturnType<Mixer['getAutomation']>;
    filterSettings: ReturnType<Mixer['getFilterSettings']> | null;
    value: StripValues;
  }>({ state: null, auto: null, filterSettings: null, value: { gain: 1, low: 1, mid: 1, high: 1, fader: 1 } });
  const liveStrip = useCallback(() => {
    const cache = modCacheRef.current;
    const ch = mixer.getChannelState(deck);
    // EFFECTIVE strip: a machine tenure (Conductor / session replay) drives
    // the automation overlay, not the human state (ADR 0022) — the waveform
    // must show what's audible, whoever's hands are on the strip.
    const auto = mixer.getAutomation(deck);
    const filterSettings = mixer.getFilterSettings();
    if (ch !== cache.state || auto !== cache.auto || filterSettings !== cache.filterSettings) {
      cache.state = ch;
      cache.auto = auto;
      cache.filterSettings = filterSettings;
      const eq = auto?.eq ?? ch.eq;
      const trim = auto?.trim ?? ch.trim;
      // Sweep filter (#377): the real response folded into the group gains
      // — an LPF thins the high/mid groups, an HPF the low, like a kill.
      const sweep = filterGroupGains(filterSettings, auto?.filter ?? ch.filter);
      cache.value = {
        // Real trim curve, center-normalized, UNCAPPED above neutral: a
        // boost fattens the body (the shader clamps heights at the rail,
        // like a meter pinning). The mod texture encodes up to 2× — a
        // +12 dB trim reads as 2× (saturated), which is the honest ceiling.
        gain: trimToGain(trim) / trimToGain(0.5),
        low: eqValueToGain(eq.low) * sweep[0],
        mid: eqValueToGain(eq.mid) * sweep[1],
        high: eqValueToGain(eq.high) * sweep[2],
        // Raw fader position — the fill's input, never the waveform's.
        fader: auto?.fader ?? ch.fader,
      };
    }
    return cache.value;
  }, [mixer, deck]);

  // Past-preserving modulation: behind the playhead the waveform shows the
  // strip as it WAS when that audio played (a per-frame recorder feeds a
  // step series in track time); the frontier and beyond show the live
  // strip. New track → fresh history.
  const historyRef = useRef(createStripHistory());
  useEffect(() => {
    historyRef.current.clear();
  }, [loadedTrack?.id]);
  const modulation = useCallback(
    (t: number) => historyRef.current.at(t, liveStrip()),
    [liveStrip]
  );
  const getSlipReturnPlayhead = useCallback(() => engine.getSlipReturnPlayhead(), [engine]);

  // Effective-BPM zoom (performance-mode 06): the renderer consumes TRACK
  // seconds, so scale the shared wall-clock window by this deck's rate —
  // beat spacing on screen then follows effective BPM, and beatmatched
  // decks line up visually. The wheel callback divides the multiplicative
  // step back out, keeping the shared state rate-free.
  //
  // Pitch only: a nudge's momentary bend must not breathe the zoom scale —
  // you nudge for phase while WATCHING the beats, so the ruler has to hold
  // still (the effective-BPM readout keeps bend; that one is for ears).
  const rate = useDeckSnapshot((s) => composeRate(s.pitchPercent, 0));

  // Fader area fill (performance-mode 09): the timeline's audibility-fill
  // idiom live, with the SAME history as the modulation — behind the
  // playhead the fill shows the fader as it was when that audio played;
  // ahead, the live fader. Drawn per column on a 2D canvas in the recorder
  // loop (a single DOM bar can't vary along the window). Mirrors the GL
  // renderer's view mapping: start = playhead − span × marker fraction.
  const fillCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fillViewRef = useRef({ span: 0, hasTrack: false });
  fillViewRef.current = {
    span: trackWindowSeconds(visibleSeconds, rate),
    hasTrack: loadedTrack !== null,
  };
  // Idle-gated like the GL loops (performance-hardening 01): rAF only while
  // the deck advances or the drawn inputs changed; 250ms poll when paused
  // and unchanged; nothing at all while the view is hidden. Restarting on
  // channelState keeps paused fader moves instant (history recording is
  // paused-safe: record() writes nothing while not playing).
  useEffect(() => {
    if (!viewActive) return;
    let raf = 0;
    let idleTimer = 0;
    let lastDrawKey = '';
    // UNDERLAY (performance-mode 09 review): the GL strip renders a
    // transparent background, so the fill sits BELOW the waveform — deck
    // identity without tinting the body. Slightly above the shared
    // audibility-fill wash (gh#201): an underlay must carry through the
    // strip's dark background where an overlay tint rode the content.
    const fillCss = `rgba(${hexToRgbTriplet(DECK_COLORS[deck])}, ${AUDIBILITY_FILL_ALPHA + 0.06})`;
    const schedule = (active: boolean) => {
      if (active) raf = requestAnimationFrame(loop);
      else idleTimer = window.setTimeout(loop, 250);
    };
    const loop = () => {
      raf = 0;
      idleTimer = 0;
      const snap = engine.getSnapshot();
      const rawPlayhead = engine.getPlayhead();
      const playhead = waveformClock.getPlayhead();
      const slip = engine.getSlipReturnPlayhead();
      const live = liveStrip();
      const advancing = snap.playing || snap.previewing;
      historyRef.current.record(rawPlayhead, advancing, live);
      stemHistory.record(rawPlayhead, advancing, liveStemMask());

      const canvas = fillCanvasRef.current;
      let didDraw = false;
      if (canvas) {
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        const { span, hasTrack } = fillViewRef.current;
        const drawKey =
          `${playhead}:${slip}:${span}:${hasTrack}:${w}x${h}:` +
          `${live.gain}:${live.low}:${live.mid}:${live.high}:${live.fader}`;
        didDraw = drawKey !== lastDrawKey;
        if (didDraw) {
          lastDrawKey = drawKey;
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          const ctx = canvas.getContext('2d');
          if (ctx && w > 0 && h > 0) {
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = fillCss;
            if (!hasTrack || span <= 0) {
              const bar = channelFaderToGain(live.fader) * h;
              ctx.fillRect(0, h - bar, w, bar);
            } else {
              const step = 2; // px per column — a translucent wash, not a plot
              const views = slip === null ? [[playhead, 0, h]] : [[playhead, 0, h / 2], [slip, h / 2, h]];
              for (const [position, y0, y1] of views) {
                for (let x = 0; x < w; x += step) {
                  const t = waveformFillTimeAt(position,span,x+step/2,w);
                  if (t < 0 || t > snap.duration) continue;
                  const v = historyRef.current.at(t, live);
                  const bar = channelFaderToGain(v.fader) * h;
                  const top = Math.max(y0, h - bar);
                  if (top < y1) ctx.fillRect(x, top, step, y1 - top);
                }
              }
            }
          }
        }
      }
      schedule(advancing || snap.scratching || didDraw);
    };
    // Like the GL body, the underlay must leave its idle poll on every
    // transport gesture. Queue a frame, not a synchronous draw: the engine
    // publishes its gesture before the corresponding playhead mutation.
    const unsubscribe = engine.addTransportEventListener(() => {
      window.clearTimeout(idleTimer);
      idleTimer = 0;
      if (!raf) raf = requestAnimationFrame(loop);
    });
    raf = requestAnimationFrame(loop);
    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
      window.clearTimeout(idleTimer);
    };
  }, [engine, deck, liveStrip, viewActive, channelState, waveformClock]);

  // Machine tenure (Conductor / session replay): the control-focus
  // indicators are meaningless on the waveforms while a machine holds the
  // strips — drop the frame, the bright side bars, and the unfocused dim
  // (deck CONTROLS keep theirs). The automation ghost doubles as the
  // tenure signal (non-null = overlay engaged).
  const automationGhost = useAutomationGhost(deck);
  const machineHeld = automationGhost !== null;
  const showFocus = focused && !machineHeld;
  const { dropState, dropHandlers } = useDeckDropTarget(deck);

  return (
    <div
      data-learn={`wave-${deck}`}
      className={`perf-wave-row deck-${deck.toLowerCase()}${showFocus ? ' focused' : ''}${machineHeld ? ' machine' : ''}`}
      {...dropHandlers}
      data-playback-state={visualState}
    >
      {/* Fader area fill UNDERLAY (see fillCss note): the GL strip has a
          transparent background, so the fill shows through background
          pixels only — the waveform body is never tinted. */}
      <canvas ref={fillCanvasRef} className="perf-wave-fader-fill" />
      <OutputDelayCue engine={engine} active={viewActive}/>
      {showMixer && loadedTrack && (
        <WaveMixer strip={automationGhost ?? channelState} trim={channelState.trim} />
      )}
      <WebGLWaveform
        playheadState={visualState}
        trackId={loadedTrack?.id ?? null}
        stemWaveforms={stemWaveforms}
        stemMaskAt={stemMaskAt}
        transparentBackground
        clock={waveformClock}
        cuePoint={cuePoint}
        loop={loop}
        transport={transport}
        dimmed={loadedTrack !== null && !ready}
        beatjumpBeats={beatjumpBeats}
        playing={advancing}
        wakeKey={channelState}
        subscribeWake={subscribeWake}
        visibleSeconds={trackWindowSeconds(visibleSeconds, rate)}
        onVisibleSecondsChange={(seconds) => onVisibleSecondsChange(seconds / rate)}
        modulation={modulation}
        modulationSplit
        getSlipReturnPlayhead={getSlipReturnPlayhead}
      />
      <DeckActionTrail engine={engine} mixer={mixer} deck={deck} active={viewActive} trackId={loadedTrack?.id ?? null} />
      {showFocus ? <div className="perf-wave-focus-frame" /> : null}
      <DeckDropOverlay deck={deck} state={dropState} />
    </div>
  );
}

/** On-control hint for this deck's key (from the shared map — can't drift). */
function Kbd({ k, offset = false }: { k: string; offset?: boolean }) {
  return <kbd className={`perf-kbd${offset ? ' perf-kbd-offset' : ''}`} aria-hidden="true">
    {Array.from(k.toUpperCase(), (character, index) => character === '\u21e7'
      ? <span className="perf-kbd-shift" key={index}>{character}
          <svg viewBox="0 0 12 14" aria-hidden="true">
            <path d="M6 1 11 6H8V13H4V6H1Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          </svg>
        </span>
      : character === '\u2303'
        ? <span className="perf-kbd-ctrl" key={index}>{character}
            <svg viewBox="0 0 12 14" aria-hidden="true">
              <path d="M1.5 8 6 3.5 10.5 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
          </span>
        : character)}
  </kbd>;
}

// ── TRACK zone (persistent — curation class) ─────────────────────────────

/** Uncontrolled input, remounted when the upstream value changes. */
function InlineEdit({
  className,
  value,
  placeholder,
  disabled,
  onCommit,
}: {
  className: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  onCommit: (value: string) => void;
}) {
  return (
    <input
      key={value}
      className={className}
      defaultValue={value}
      placeholder={placeholder}
      disabled={disabled}
      onBlur={(e) => onCommit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        e.stopPropagation();
      }}
    />
  );
}

/** Tag pills (category order, then tag order); the row opens the tag
 * popover (perf-layout 02) when editable. */
function TagRow({ track, onOpen }: { track: Track | null; onOpen?: () => void }) {
  const tags = [...(track?.tags ?? [])].sort(
    (a, b) =>
      (a.category?.display_order ?? 0) - (b.category?.display_order ?? 0) ||
      a.display_order - b.display_order ||
      a.id - b.id
  );
  return (
    <div
      className={`perf-tagrow${onOpen ? ' editable' : ''}`}
      title={onOpen ? 'Edit tags' : undefined}
      onClick={onOpen}
    >
      {/* Pills clip in their own shrinkable box so the + never overflows away */}
      <div className="perf-tagrow-pills">
        {tags.map((tag) => (
          <TagPill key={tag.id} tag={tag} />
        ))}
      </div>
      <button className="perf-tag-add" disabled={!onOpen} title="Edit tags">
        +
      </button>
    </div>
  );
}

function TrackZone({ track }: { track: Track | null }) {
  const { engine } = useDeck();
  const ready = useDeckReady();
  const queryClient = useQueryClient();
  const edit = useTrackEdit(track);
  const tempoEnabled = ready && track !== null;

  // Open state is PER TRACK ID: loading a different track implicitly
  // closes the popover (no effect needed — the ids stop matching).
  const [tagsOpenFor, setTagsOpenFor] = useState<number | null>(null);
  const tagsOpen = track !== null && tagsOpenFor === track.id;
  const tagRowRef = useRef<HTMLDivElement>(null);
  const [manageTagsOpen, setManageTagsOpen] = useState(false);

  const commitField = (field: 'title' | 'artist') => (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || trimmed === track?.[field]) return;
    edit.commit({ [field]: trimmed });
  };

  // The shared control invalidates beatgrid+track itself; the PERF panel
  // additionally refreshes both track-table sources in the embedded library.
  const saveBpm = async (bpm: number) => {
    if (!track) return;
    await api.tracks.update(track.id, { bpm });
    void queryClient.invalidateQueries({ queryKey: ['tracks'] });
    void queryClient.invalidateQueries({ queryKey: ['playlist'] });
  };

  return (
    <div className="perf-zone perf-zone-track">
      <div className="perf-track-row">
        <span className="perf-row-icon" title="Title">
          <MusicIcon width={13} height={13} />
        </span>
        <InlineEdit
          className="perf-inline-edit perf-title"
          value={track?.title ?? ''}
          placeholder="—"
          disabled={!edit.enabled}
          onCommit={commitField('title')}
        />
      </div>
      <div className="perf-track-row">
        <span className="perf-row-icon" title="Artist">
          <PersonIcon width={13} height={13} />
        </span>
        <InlineEdit
          className="perf-inline-edit"
          value={track?.artist ?? ''}
          placeholder="—"
          disabled={!edit.enabled}
          onCommit={commitField('artist')}
        />
      </div>
      <div className="perf-track-row" ref={tagRowRef}>
        <span className="perf-row-icon" title="Tags">
          <TagIcon width={13} height={13} />
        </span>
        <TagRow
          track={track}
          onOpen={
            edit.enabled
              ? () => setTagsOpenFor((open) => (open === track!.id ? null : track!.id))
              : undefined
          }
        />
        {tagsOpen && track && (
          <TagPopover
            key={track.id}
            track={track}
            anchorRef={tagRowRef}
            commit={(tagIds) => edit.commit({ tag_ids: tagIds })}
            onClose={() => setTagsOpenFor(null)}
            onManage={() => {
              setTagsOpenFor(null);
              setManageTagsOpen(true);
            }}
          />
        )}
        {manageTagsOpen &&
          createPortal(
            <TagManagementModal
              isOpen
              onClose={() => {
                setManageTagsOpen(false);
                // Back to tagging this track with the edited vocabulary.
                if (track) setTagsOpenFor(track.id);
              }}
            />,
            document.body
          )}
      </div>
      <div className="perf-track-row" title="Energy">
        <span className="perf-row-icon">
          <EnergyIcon width={14} height={14} />
        </span>
        <div className="perf-energy-picker">
          {[1, 2, 3, 4, 5].map((level) => (
            <button
              key={level}
              className={`perf-energy energy-${level}${track?.energy === level ? ' set' : ''}`}
              disabled={!edit.enabled}
              onClick={() => edit.commit({ energy: level })}
            >
              {level}
            </button>
          ))}
        </div>
      </div>
      <div className="perf-track-row perf-track-tempo">
        {/* One tempo/grid cluster (ADR 0016 — one domain), labeled by the
            tempo icon (icon language: no BPM/GRID text labels). */}
        <span className="perf-row-icon" title="Tempo / beatgrid">
          <SpeedIcon width={14} height={14} />
        </span>
        <BpmControl
          track={track}
          dense
          disabled={!tempoEnabled}
          onSave={saveBpm}
          onCommitted={(bpm) => track && engine.setTrackBpm(track.id, bpm)}
          grid={{ getPlayhead: () => deckReadyNow(engine, track?.id ?? null) ? engine.getPlayhead() : null,
            disabled: !tempoEnabled }}
        />
      </div>
    </div>
  );
}

// ── PLAY zone: jump/loop/pads column beside nudge/transport ──────────────
//   <jump>     <nudge>
//   <loop>     <cue>
//   <pads top> <play>
//   <pads bot>

function PlayZone() {
  const { deck, engine, loadedTrack, loadTrack } = useDeck();
  // Stem kill switches (stems #210): under the hotcue pads, INSIDE the
  // fixed-height pad band (5th row, all rows squashed — deck height never
  // changes; the row is ALWAYS present so decks match). Mixer state —
  // hardware toggles repaint, capture records (#212); worklet
  // declick-ramps every flip. Stem-less tracks: buttons disabled; hovering
  // offers EXTRACT STEMS (enqueues a stem-split task, #195's machinery).
  const stemsLoaded = useDeckSnapshot((s) => s.stemsLoaded);
  const mixer = useMixer();
  const stems = useMixerValue((m) => m.getChannelState(deck).stems);
  const stemRow = useStemRowState(loadedTrack, stemsLoaded, loadTrack);
  // Hand hints by side: left-side Decks (A/C) show the left-hand ('A')
  // keys, right-side (B/D) the right-hand ('B') keys.
  const keys = DECK_KEYS[deck === 'A' || deck === 'C' ? 'A' : 'B'];
  const ready = useDeckReady();
  const bend = useDeckSnapshot((s) => s.bendPercent);

  const bendStart = (sign: 1 | -1) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!deckReadyNow(engine, loadedTrack?.id ?? null)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    engine.setBend(sign * NUDGE_BEND_PERCENT);
  };
  const bendEnd = () => engine.setBend(0);

  return (
    <div className="perf-zone perf-zone-play">
      <div className="perf-play-inner">
        <div className="perf-padcol has-stems">
          <BeatjumpRow
            backKbd={<Kbd k={keys.jumpBack} />}
            forwardKbd={<Kbd k={keys.jumpForward} />}
            halveKbd={<Kbd k={`\u21e7${keys.jumpBack}`} offset />}
            doubleKbd={<Kbd k={`\u21e7${keys.jumpForward}`} offset />}
            halveTitleSuffix={` (Shift+${keys.jumpBack.toUpperCase()})`}
            doubleTitleSuffix={` (Shift+${keys.jumpForward.toUpperCase()})`}
          />
          <LoopRow
            kbd={<Kbd k={keys.loop} />}
            halveKbd={<Kbd k={`${primaryModGlyph()}\u21e7${keys.jumpBack}`} offset />}
            doubleKbd={<Kbd k={`${primaryModGlyph()}\u21e7${keys.jumpForward}`} offset />}
            halveTitleSuffix={` (${primaryModName()}+Shift+${keys.jumpBack.toUpperCase()})`}
            doubleTitleSuffix={` (${primaryModName()}+Shift+${keys.jumpForward.toUpperCase()})`}
          />
          <div className="perf-pads">
            <HotCuePads
              padKbd={(slot) => (slot <= 4 ? <Kbd k={keys.pads[slot - 1]} /> : null)}
            />
          </div>
          <div
            className="perf-stemrow"
            onMouseEnter={stemRow.onHover}
            onMouseLeave={stemRow.onLeave}
          >
            {stemRow.action ? (
              <button
                className="player-button perf-stem perf-stem-action"
                disabled={stemRow.action.disabled}
                onClick={stemRow.action.run}
                title={stemRow.action.title}
              >
                {stemRow.action.label}
              </button>
            ) : (
              STEM_NAMES.map((stem) => (
                <button
                  key={stem}
                  className={`player-button perf-stem perf-stem-${stem}${
                    stemsLoaded && stems[stem] ? ' on' : ''
                  }`}
                  disabled={!stemsLoaded}
                  onClick={(e) =>
                    e.shiftKey
                      ? mixer.soloStem(deck, stem)
                      : mixer.setStemEnabled(deck, stem, !stems[stem])
                  }
                  title={
                    stemsLoaded
                      ? `${stems[stem] ? 'Kill' : 'Restore'} ${stem} — shift-click to solo`
                      : 'No stems for this track'
                  }
                >
                  {STEM_LABELS[stem]}
                </button>
              ))
            )}
          </div>
        </div>
        <div className="perf-transport-col">
          <div className="perf-nudge">
            <button
              className={`player-button${bend < 0 ? ' perf-nudge-held' : ''}`}
              disabled={!ready}
              title={`Nudge slower (hold); hold ${keys.jog.toUpperCase()} and move mouse left to bend/seek; Shift arms scratch when Vinyl is on, movement grabs the platter`}
              onPointerDown={bendStart(-1)}
              onPointerUp={bendEnd}
              onPointerCancel={bendEnd}
            >
              ◀◀
            </button>
            <Kbd k={keys.jog} />
            <button
              className={`player-button${bend > 0 ? ' perf-nudge-held' : ''}`}
              disabled={!ready}
              title={`Nudge faster (hold); hold ${keys.jog.toUpperCase()} and move mouse right to bend/seek; Shift arms scratch when Vinyl is on, movement grabs the platter`}
              onPointerDown={bendStart(1)}
              onPointerUp={bendEnd}
              onPointerCancel={bendEnd}
            >
              ▶▶
            </button>
          </div>
          <CueWalkButtons
            prevTitle={`Previous Hot Cue or track start; also moves Cue (${primaryModName()}+${keys.jumpBack.toUpperCase()})`}
            nextTitle={`Next Hot Cue; also moves Cue (${primaryModName()}+${keys.jumpForward.toUpperCase()})`}
          />
          <TransportPair cueTitle={`Cue (${keys.cue.toUpperCase()})`} playTitleSuffix={` (${keys.play.toUpperCase()})`} />
        </div>
      </div>
    </div>
  );
}

// ── MIX zone: knobs / pitch / vol / readouts + MATCH/nudge ───────────────

function MixZone({ track }: { track: Track | null }) {
  const { deck, engine, syncGroup } = useDeck();
  const syncStatus = useDeckSyncStatus();
  const left = deck === 'A' || deck === 'C';
  const keys = DECK_KEYS[left ? 'A' : 'B'];
  const decks = useDecks();
  const ready = useDeckReady();

  // Mixer state is not React state (ADR 0009): controls are controlled
  // components subscribed through useMixerValue, so hardware Controller
  // moves repaint them too (midi-controller 09).
  const mixer = useMixer();
  const channel = useMixerValue((m) => m.getChannelState(deck));
  // Automation ghosts (sets 15): the overlay's live values, rAF-polled
  // (the automation write path never notifies — ADR 0022). Null while no
  // overlay is engaged; display only.
  const auto = useAutomationGhost(deck);

  const pitch = useDeckSnapshot((s) => s.pitchPercent);
  const keyLock = useDeckSnapshot((s) => s.keyLock);
  const slipMode = useDeckSnapshot((s) => s.slipMode);
  const vinylMode = useDeckSnapshot((s) => s.vinylMode);
  const scratching = useDeckSnapshot((s) => s.scratching);

  // Soft-takeover hints (midi-controller 18): pulse the control a
  // mismatched hardware fader/knob is reaching for. Read per control —
  // eqKnob is a render helper, so band hints are read here, not inside it.
  const trimTakeover = useTakeoverHint(takeoverKey.trim(deck));
  const eqTakeover = {
    low: useTakeoverHint(takeoverKey.eq(deck, 'low')),
    mid: useTakeoverHint(takeoverKey.eq(deck, 'mid')),
    high: useTakeoverHint(takeoverKey.eq(deck, 'high')),
  };
  const filterTakeover = useTakeoverHint(takeoverKey.filter(deck));
  const faderTakeover = useTakeoverHint(takeoverKey.channelFader(deck));
  const pitchTakeover = useTakeoverHint(takeoverKey.pitch(deck));
  const drifted = keyDrifted(keyLock, pitch);
  // Effective BPM follows the pitch fader only: a nudge's momentary bend is
  // a phase correction, not a tempo change — the readout must not wobble
  // mid-beatmatch (same reasoning as the zoom window, performance-mode 06).
  const effective = track?.bpm ? effectiveBpm(track.bpm, pitch) : null;

  const [hint, setHint] = useState<'match' | 'sync' | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (hintTimer.current) clearTimeout(hintTimer.current);
  }, []);

  const subscribeMatchTargets = useCallback(
    (listener: () => void) => {
      const unsubs = CHANNEL_IDS.filter((candidate) => candidate !== deck).map((candidate) =>
        presentationOf(decks[candidate].engine).subscribe(listener)
      );
      return () => unsubs.forEach((unsubscribe) => unsubscribe());
    },
    [deck, decks]
  );
  const getHasPlayingReference = useCallback(
    () =>
      CHANNEL_IDS.some(
        (candidate) =>
          candidate !== deck &&
          presentationOf(decks[candidate].engine).getSnapshot().playing &&
          !!presentationOf(decks[candidate].engine).getSnapshot().bpm
      ),
    [deck, decks]
  );
  const hasPlayingReference = useSyncExternalStore(
    subscribeMatchTargets,
    getHasPlayingReference
  );

  const onTempoAction = (action: 'match' | 'sync') => {
    const result = action === 'match' ? syncGroup.match(deck) : syncGroup.toggle(deck);
    if (result?.kind === 'out-of-reach') {
      setHint(action);
      if (hintTimer.current) clearTimeout(hintTimer.current);
      hintTimer.current = setTimeout(() => setHint(null), MATCH_HINT_MS);
    } else setHint(null);
  };

  const eqKnob = (band: EqBand, label: string) => (
    <Knob
      key={band}
      control={band === 'low' ? 'eqLow' : band === 'mid' ? 'eqMid' : 'eqHigh'}
      label={label}
      kbd={keys.knobs[band].toUpperCase()}
      title={`Hold ${keys.knobs[band].toUpperCase()} and move mouse right/up to increase, left/down to decrease; double-tap key: cut/neutral (double-click to reset)`}
      min={0}
      max={1}
      defaultValue={0.5}
      value={channel.eq[band]}
      onChange={(v) => mixer.setEq(deck, band, v)}
      ghost={auto ? auto.eq[band] : null}
      takeover={eqTakeover[band]}
    />
  );

  const filterKnob = (
    <Knob
      label="FLT"
      control="filter"
      kbd={keys.knobs.filter.toUpperCase()}
      title={`Hold ${keys.knobs.filter.toUpperCase()} and move mouse horizontally/vertically; double-tap key: reset to center (double-click to center)`}
      min={-1}
      max={1}
      defaultValue={0}
      value={channel.filter}
      onChange={(v) => mixer.setFilter(deck, v)}
      ghost={auto ? auto.filter : null}
      takeover={filterTakeover}
      className="perf-knob-filter"
    />
  );

  return (
    <div className="perf-zone perf-zone-mix">
      <div className="perf-knobrow">
        {/* TRIM/EQ/FLT and PFL spread evenly across the row; PFL at the
            right end on every Deck */}
        {/* TRIM runs smaller than the EQ knobs (set-and-forget gain, not a
            performance control); FLT wears a double outer ring — the one
            knob whose sweep is bipolar LPF↔HPF. */}
        <Knob
          label="TRIM"
          control="trim"
          min={0}
          max={1}
          defaultValue={0.5}
          value={channel.trim}
          onChange={(v) => mixer.setTrim(deck, v)}
          takeover={trimTakeover}
          ghost={auto && auto.trim !== undefined ? auto.trim : null}
          className="perf-knob-small"
        />
        {left && filterKnob}
        {(left ? ['high', 'mid', 'low'] as const : ['low', 'mid', 'high'] as const)
          .map((band) => eqKnob(band, band === 'high' ? 'HI' : band.toUpperCase()))}
        {!left && filterKnob}
        {/* PFL (headphone-cue 02): mixer state, so it works with no track
            loaded and repaints from hardware toggles (note 0x0C). Headphone
            glyph like the hardware button; "PFL" stays in the tooltip. */}
        <button
          className={`player-button perf-mini perf-pfl${channel.pfl ? ' on' : ''}`}
          onClick={() => mixer.togglePfl(deck)}
          data-learn="pfl"
          aria-label="PFL"
          title={
            channel.pfl
              ? 'Remove this channel from the headphones (PFL)'
              : 'Pre-listen this channel in the headphones (PFL)'
          }
        >
          <svg className="perf-pfl-icon" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M2.5 12 V8 a5.5 5.5 0 0 1 11 0 V12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
            <rect x="1.2" y="9.4" width="3.1" height="4.8" rx="1" fill="currentColor" />
            <rect x="11.7" y="9.4" width="3.1" height="4.8" rx="1" fill="currentColor" />
          </svg>
        </button>
      </div>
      <HFader
        learn="fader"
        label="VOL"
        kbd={keys.fader.toUpperCase()}
        fill
        fillColor={`var(--deck-${deck.toLowerCase()})`}
        min={0}
        max={1}
        value={channel.fader}
        defaultValue={1}
        onChange={(v) => mixer.setFader(deck, v)}
        title={`Channel volume: hold ${keys.fader.toUpperCase()} and move mouse right/up to increase, left/down to decrease; double-tap key: cut/full (double-click = full)`}
        ghost={auto ? auto.fader : null}
        takeover={faderTakeover}
      />
      {/* Horizontal pitch: right = faster (grill decision — the vertical
          fader's hardware polarity died with the vertical fader). */}
      <HFader
        learn="tempo"
        label="PITCH"
        accent={pitch !== 0}
        detent
        min={-8}
        max={8}
        value={pitch}
        defaultValue={0}
        onChange={(v) => syncGroup.setPitch(deck, Math.round(v * 10) / 10)}
        disabled={!ready}
        title="Pitch (right = faster; double-click resets)"
        takeover={pitchTakeover}
      />
      <div className="perf-mix-foot">
        <div className="perf-mode-cluster">
        <ResetMixButton/>
        <div className="perf-mode-stack" role="group" aria-label="Deck modes">
          <button
            className={`player-button perf-mini perf-vinyl${vinylMode ? ' on' : ''}${scratching ? ' scratching' : ''}`}
            onClick={() => engine.setVinylMode(!engine.getSnapshot().vinylMode)}
            aria-pressed={vinylMode}
            aria-label="Vinyl mode"
            title="Vinyl: platter touch holds and scratches; off uses pitch bend (GRV6: Shift + Slip)"
          >
            VINYL
          </button>
          <button
            className={`player-button perf-mini perf-slip${slipMode ? ' on' : ''}`}
            onClick={() => engine.setSlipMode(!engine.getSnapshot().slipMode)}
            aria-pressed={slipMode}
            aria-label="Slip mode"
            title="Slip: return to the continuing timeline after a scratch, spinback, or loop. Off cancels the pending return; on applies to the next gesture."
          >
            SLIP
          </button>
        </div>
        {/* Key Lock (key-lock 03): Deck setting — works with no track
            loaded, sticky per Deck (engine holds live state, store
            persists). Lit while tempo changes leave the Key unchanged. */}
        <button
          className={`player-button perf-mini perf-keylock${keyLock ? ' on' : ''}`}
          onClick={() => {
            const next = !engine.getSnapshot().keyLock;
            engine.setKeyLock(next);
            setKeyLockFlag(deck, next);
          }}
          aria-pressed={keyLock}
          aria-label="Key Lock"
          title={
            keyLock
              ? 'Key Lock on: pitch changes keep the Track\u2019s Key (click for vinyl-style varispeed)'
              : 'Key Lock off: speed and pitch coupled, like vinyl (click to hold the Key)'
          }
        >
          <svg className="perf-keylock-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M10.5 3 8.5 19 M16.5 2 14.5 18 M6.5 9 18.5 6 M5.5 15 17.5 12"
              fill="none" stroke="currentColor" strokeWidth="2.7" />
            <path d="M18 18v-1.6a2 2 0 0 1 4 0V18" fill="none"
              stroke="currentColor" strokeWidth="1.5" />
            <rect x="17" y="18" width="6" height="5" rx=".8" fill="currentColor" />
          </svg>
        </button>
        </div>
        {/* Drift marker (key-lock 04): unlocked + |pitch| ≥ ~half a
            semitone means the sounding key is no longer the Track's Key —
            dim it and mark with ~ (no computed "actual key"; PRD). */}
        <span
          className="perf-readout"
          title={
            drifted
              ? 'Key drifted: Key Lock is off and pitch has shifted the sounding key'
              : 'Key'
          }
        >
          <span
            className={`perf-readout-val perf-readout-key${
              drifted ? ' perf-key-drift' : ''
            }`}
            // Library color coding (sneak fix 2026-07-10): same
            // circle-of-fifths hue as the track rows' key column.
            style={{ color: getKeyColor(formatKeyDisplay(track?.key)) ?? undefined }}
          >
            {/* Always rendered so the readout width never jumps; invisible
                until the key has drifted. */}
            <span className="perf-key-tilde" aria-hidden={!drifted}>
              ~
            </span>
            {formatKeyDisplay(track?.key)}
          </span>
        </span>
        <span className="perf-mix-spacer" />
        <span className="perf-readout" data-learn="bpm" title="Effective BPM (base × pitch × bend)">
          <span
            className="perf-readout-val"
            style={{ color: getBpmColor(effective) ?? undefined }}
          >
            {effective !== null ? effective.toFixed(1) : '-'}
          </span>
          <span className="perf-readout-sub">
            {pitch >= 0 ? '+' : ''}
            {pitch.toFixed(1)}%
          </span>
        </span>
        <div className="perf-tempo-buttons" role="group" aria-label="Tempo sync">
          <button
            className={`player-button perf-mini perf-sync${syncStatus !== 'off' ? ' on' : ''}${hint === 'sync' || syncStatus === 'out-of-lock' || syncStatus === 'waiting' ? ' perf-match-hint' : ''}`}
            disabled={syncStatus === 'off' && (!ready || !track?.bpm)}
            onClick={() => onTempoAction('sync')}
            data-learn="sync"
            aria-label="Sync tempo"
            aria-pressed={syncStatus !== 'off'}
            title={`${syncStatus === 'out-of-lock'
              ? 'SYNC: out of lock at pitch limit; recovers when group tempo returns in range'
              : syncStatus === 'waiting'
                ? 'SYNC: waiting for a ready Track with BPM'
                : 'SYNC: join/leave shared tempo; ride any member pitch fader. Quantize snaps beats once on entry.'} (${primaryModName()}+Shift+${keys.fader.toUpperCase()})`}
          >
            <span className="perf-sync-label">{hint === 'sync' || syncStatus === 'out-of-lock' ? 'SYNC!' : 'SYNC'}</span>
          </button>
          {/* MATCH as an equals glyph: = matches the other deck's tempo;
              ≠ flashes red while the target is out of pitch-fader reach. */}
          <button
            className={`player-button perf-mini perf-match${hint === 'match' ? ' perf-match-hint' : ''}`}
            disabled={!ready || !track?.bpm || !hasPlayingReference}
            onClick={() => onTempoAction('match')}
            aria-label="Match tempo"
            title={`MATCH: nearest playing Deck's tempo; align beats once with Quantize on (Shift + BEAT SYNC; ${primaryModName()}+${keys.fader.toUpperCase()})`}
          >
            {hint === 'match' ? '\u2260' : '='}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Panel ────────────────────────────────────────────────────────────────

export function DeckPanel({
  mirrored = false,
  lockHint = false,
}: {
  mirrored?: boolean;
  /** Flash the load-lock refusal hint (view policy — a running deck). */
  lockHint?: boolean;
}) {
  const { deck, engine } = useDeck();
  const waveformClock=useHeardWaveformClock(engine);
  const controlFocus = useControlFocus();
  const focused = controlFocus.left === deck || controlFocus.right === deck;
  const { dropState, dropHandlers } = useDeckDropTarget(deck);
  const ready = useDeckReady();
  const cuePoint = useDeckSnapshot((s) => s.cuePoint);
  const loop = useDeckSnapshot((s) => s.loop);
  // Same advancing set as the full waveform (performance-hardening 01).
  const advancing = useDeckSnapshot(
    (s) => s.playing || s.pendingPlay || s.previewing || s.hotCuePreviewSlot !== null,
  );
  const track = useDeckTrack();
  // Stem waveforms (stems #213) — same textures/mask history as the strip.
  const stemsLoaded = useDeckSnapshot((s) => s.stemsLoaded);
  const stemWaveforms = useStemWaveforms(track?.id ?? null, stemsLoaded);
  const liveStemMask = useLiveStemMask(deck);
  const stemMaskAt = useCallback(
    (t: number) => stemMaskHistoryFor(deck).at(t, liveStemMask()),
    [deck, liveStemMask]
  );
  const minimapWake = useMixerValue((m) => m.getChannelState(deck).stems);
  // Per-gesture wake (#155): paused seeks repaint the minimap playhead on
  // the next frame instead of the 250ms idle poll.
  const subscribeWake = useCallback(
    (cb: () => void) => engine.addTransportEventListener(cb),
    [engine],
  );

  return (
    <section
      data-tutorial-deck={deck}
      data-learn={`deck-${deck}`}
      className={`perf-deckpanel deck-${deck.toLowerCase()}${mirrored ? ' mirrored' : ''}${
        focused ? ' focused' : ''
      }`}
      onPointerDownCapture={() => focusDeck(deck)}
      {...dropHandlers}
    >
      <div className="perf-deck-minimap">
        <span className={`perf-decktag deck-${deck.toLowerCase()}`}>{deck}</span>
        {lockHint && <span className="perf-lock-hint">PLAYING — LOAD BLOCKED</span>}
        <div className="perf-minimap-wrap">
          <WaveformMinimap
            trackId={track?.id ?? null}
            stemWaveforms={stemWaveforms}
            stemMaskAt={stemMaskAt}
            wakeKey={minimapWake}
            clock={waveformClock}
            cuePoint={cuePoint}
            loop={loop}
          onSeek={(t) => { if (deckReadyNow(engine, track?.id ?? null)) engine.seek(t); }}
            dimmed={track !== null && !ready}
            playing={advancing}
            subscribeWake={subscribeWake}
          />
          {/* Play guides at track scale (play-guides PRD): how far out is
              the press moment. Shows only while this Deck is outgoing. */}
          <PlayGuideMinimapMarks />
        </div>
      </div>
      <div className="perf-deck-band">
        <TrackZone track={track} />
        <PlayZone />
        <MixZone track={track} />
      </div>
      <DeckDropOverlay deck={deck} state={dropState} />
    </section>
  );
  }
