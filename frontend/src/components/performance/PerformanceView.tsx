/**
 * The Performance view (performance-mode issues 03/04/05; layout per
 * perf-layout 01): the four-Deck TOP PANEL. CONTENT-SIZED — stacked
 * full-width waveforms, the MixerStrip (X-FADER + MASTER), then a 2×2 A–D
 * grid (each deck carries its own channel controls in its MIX zone). The
 * browse surface below is the ONE shared BrowsePanel (gh#165) — this view
 * registers its load policy there and drives the table through the shared
 * handle.
 *
 * This view owns its keyboard outright (issue 04): per-deck DeckKeys hubs
 * inside each scope, table keys here (↑/↓ navigate; ←/→ load to the focused
 * left/right Decks; Enter = the focused left Deck — issue 22). Control focus
 * decides the target, not the letter, so ← and Enter follow A↔C and → follows
 * B↔D without disturbing the selection. Space is deliberately unbound —
 * single-deck muscle memory must not toggle a live deck. The shared browse
 * panel mounts no hub in this mode.
 *
 * Load lock (view policy, not provider): a Load onto an audibly-running
 * deck is refused with a hint — in this view a deck is replaced only
 * deliberately. The library view keeps replace-freely.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { registerBrowseHost, sharedBrowseHandle } from '../browseHost';
import { DeckScope } from '../../contexts/DeckContext';
import { useViewActive } from '../../contexts/viewActive';
import { useBrowseActive } from '../../contexts/browseActive';
import { useDecks } from '../../hooks/useDeck';
import { isDeckLocked } from './deckLock';
import { DeckDropContext, type DeckDropPolicy } from '../../selection/deckDrop';
import type { ChannelId } from '../../playback/mixer';
import type { Track } from '../../types';
import { DeckPanel, DeckWaveform } from './DeckPanel';
import { MixerStrip } from './MixerStrip';
import { EdgePairLinks } from '../../links/PerformancePairLinks';
import { PerformanceKeyboard } from './PerformanceKeyboard';
import { PlayGuideOverlay } from '../../performance/PlayGuideOverlay';
import { dispatchSetSpace } from '../../sets/spaceTransport';
import { CONTROL_FOCUS_KEYS, browseLoadTarget, isGuardedKeyEvent } from './performanceKeys';
import { DEFAULT_VISIBLE_SECONDS } from '../../utils/waveformZoom';
import { PERFORMANCE_WAVEFORM_ORDER, performanceWaveformOrder, type DeckCount } from './waveformOrder';
import { useMidiCursorSuppression } from '../../performance/useMidiCursorSuppression';
import { writeSetting } from '../../settings/persistedSettings';
import { focusDeck, toggleControlFocus, useControlFocus } from '../../performance/controlFocus';
import { isPerfSectionShown, subscribePerfSections } from '../../performance/perfSectionsStore';
import './PerformanceView.css';

import {showLoadBlocked} from '../../performance/deckActionFeedback';

import {acceptedPerformanceLoad} from '../../performance/acceptedLoad';

const LOCK_HINT_MS = 1500;

/** Keyboard-hint visibility, persisted; read once (same idiom as ?view=). */
const HINTS_STORAGE_KEY = 'perf-kbd-hints';
const initialHintsOn = localStorage.getItem(HINTS_STORAGE_KEY) !== 'off';
const DECK_COUNT_STORAGE_KEY = 'manadj-perf-deck-count';

/** Stable snapshots for the section-visibility subscriptions (gh#68). */
const wavesShownSnapshot = () => isPerfSectionShown('waveforms');
const decksShownSnapshot = () => isPerfSectionShown('decks');

export function PerformanceView() {
  const decks = useDecks();
  // Keep-alive: this view stays mounted while hidden — everything that
  // drives the SHARED browse panel (document keys, host registration is
  // fine, cursor policy) gates on activity so hidden copies stay inert.
  const viewActive = useViewActive();
  const browseActive = useBrowseActive();
  const rootRef = useRef<HTMLDivElement>(null);
  useMidiCursorSuppression(rootRef, viewActive && browseActive);
  const controlFocus = useControlFocus();
  const [deckCount, setDeckCount] = useState<DeckCount>(() =>
    localStorage.getItem(DECK_COUNT_STORAGE_KEY) === '2' ? 2 : 4
  );
  const leftFocus = deckCount === 2 ? 'A' : controlFocus.left;
  const rightFocus = deckCount === 2 ? 'B' : controlFocus.right;
  // MIDI can focus a hidden layer. Keep the indicators on the same decks
  // as the keyboard/load targets without touching hidden engine state.
  useLayoutEffect(() => {
    if (viewActive && deckCount === 2) {
      focusDeck('A');
      focusDeck('B');
    }
  }, [deckCount, controlFocus, viewActive]);
  const changeDeckCount = (next: DeckCount) => {
    if (next === 2) {
      focusDeck('A');
      focusDeck('B');
    }
    writeSetting(DECK_COUNT_STORAGE_KEY, String(next));
    setDeckCount(next);
  };
  // Live focus for the once-bound keydown listener: ← / → / Enter must
  // target the CURRENT focused Decks, but re-binding on every focus change
  // would churn the document listener. A ref keeps the handler stable.
  const controlFocusRef = useRef({ left: leftFocus, right: rightFocus });
  useEffect(() => {
    controlFocusRef.current = { left: leftFocus, right: rightFocus };
  });

  // ── Load lock ──────────────────────────────────────────────────────────
  const [lockHint, setLockHint] = useState<ChannelId | null>(null);
  const lockHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (lockHintTimer.current) clearTimeout(lockHintTimer.current);
  }, []);

  // All load paths in this view (row buttons, double-click, ←/→/Enter) go
  // through here. The callback stays stable between deck-count changes
  // (memoized rows depend on it).
  const flashLockHint = useCallback((deck: ChannelId) => {
    setLockHint(deck);
    showLoadBlocked(deck);
    if (lockHintTimer.current) clearTimeout(lockHintTimer.current);
    lockHintTimer.current = setTimeout(() => setLockHint(null), LOCK_HINT_MS);
  }, []);
  const tryLoad = useCallback(
    (deck: ChannelId, track: Track) => {
      if (deckCount === 2) deck = deck === 'C' ? 'A' : deck === 'D' ? 'B' : deck;
      const target = decks[deck];
      const engine = target.engine;
      if (isDeckLocked(engine)) {
        flashLockHint(deck);
        return;
      }
      target.loadTrack(track);
      focusDeck(deck);
      acceptedPerformanceLoad();
    },
    [decks, deckCount, flashLockHint]
  );

  // Drag-to-Load (gh#296): waveform rows + Deck panels accept track drags
  // through the same load-locked path; a running Deck refuses on hover.
  const deckDropPolicy = useMemo<DeckDropPolicy>(
    () => ({
      load: tryLoad,
      isRefused: (deck) => isDeckLocked(decks[deck].engine),
      onRefused: flashLockHint,
    }),
    [tryLoad, decks, flashLockHint]
  );

  // This view's load policy for the shared browse panel (gh#165): row
  // buttons and double-click route through the load lock; double-click
  // follows the focused left Deck (issue 22). Stays registered while
  // hidden (the panel reads only the active mode's entry) and refreshes
  // when focus flips.
  useEffect(
    () => registerBrowseHost('performance', { onLoadToDeck: tryLoad, doubleClickDeck: leftFocus }),
    [tryLoad, leftFocus]
  );

  // ── Table keys: ↑/↓ navigate; ←/→ load focused left/right; Enter = left ─
  // Bound only while this view is the visible one: the browse handle is
  // shared now, and the editor binds the same arrows.
  useEffect(() => {
    if (!viewActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isGuardedKeyEvent(event)) return;
      if (event.target instanceof Element && event.target.closest('.settings-page')) return;

      // Space (sets 34): with a Set selected in the embedded browse view,
      // space drives the Conductor's mix-level transport — the set wins
      // over the decks (d/k keep the per-deck toggles). With no Set
      // selected it stays deliberately unbound (confirmed decision),
      // claimed so it neither scrolls nor re-activates a focused control.
      if (browseActive && event.key === ' ') {
        event.preventDefault();
        dispatchSetSpace();
        return;
      }

      if (event.key === CONTROL_FOCUS_KEYS.left || event.key === CONTROL_FOCUS_KEYS.right) {
        event.preventDefault();
        if (deckCount === 4 && !event.repeat) {
          toggleControlFocus(event.key === CONTROL_FOCUS_KEYS.left ? 'left' : 'right');
        }
        return;
      }

      if (!browseActive) return;

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        sharedBrowseHandle.current?.navigate(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }

      // ← / → / Enter Load to the focused left/right Decks (issue 22): the
      // pure browseLoadTarget maps key + Control focus to a physical Deck,
      // so changing focus retargets the next Load without touching the
      // selection. Enter is suppressed on a focused button (library-hub
      // parity) before it can claim a target.
      if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'BUTTON') {
        return;
      }
      const loadDeck = browseLoadTarget(event.key, controlFocusRef.current);
      if (loadDeck) {
        const selected = sharedBrowseHandle.current?.getSelectedTrack();
        if (!selected) return;
        event.preventDefault();
        tryLoad(loadDeck, selected);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [tryLoad, viewActive, browseActive, deckCount]);

  // Section visibility (perf-layout 12 / gh#68): hide-don't-unmount —
  // display:none only, so engines, zoom state and canvases stay alive
  // (audio/transport untouched; KeepAliveView precedent). Subscribing at
  // view level is fine here: toggles are rare, explicit clicks — unlike
  // the per-tick zoom/lock state that must not re-render the view.
  const wavesShown = useSyncExternalStore(subscribePerfSections, wavesShownSnapshot);
  const decksShown = useSyncExternalStore(subscribePerfSections, decksShownSnapshot);

  // On-control keyboard hints — togglable from the mixer strip, persisted.
  const [hintsOn, setHintsOn] = useState(initialHintsOn);
  const toggleHints = () => {
    const next = !hintsOn;
    writeSetting(HINTS_STORAGE_KEY, next ? 'on' : 'off');
    setHintsOn(next);
  };

  return (
    <div
      ref={rootRef}
      data-learn="performance"
      className={`perf-root${hintsOn ? '' : ' kbd-hints-off'}`}
      data-deck-count={deckCount}
      data-view-active={viewActive}
    >
      {/* Performance surface — content-sized; the shared browse panel
          below (App-level BrowsePanel, gh#165) gets every remaining pixel. */}
      <DeckDropContext.Provider value={deckDropPolicy}>
      <div className="perf-surface">
        <PerfWaves showMixer={!decksShown && wavesShown} hidden={!wavesShown} deckCount={deckCount} />
        <MixerStrip
          hintsOn={hintsOn}
          onToggleHints={toggleHints}
          deckCount={deckCount}
          onDeckCountChange={changeDeckCount}
        />
        <div className="perf-decks" data-tour="performance.decks" style={decksShown ? undefined : { display: 'none' }}>
          {/* Six-pair Linking (four-deck-performance 19): the four
              adjacent pairs ride the grid's shared edges; the diagonals
              live on the mixer strip (DiagonalPairLinks). */}
          <EdgePairLinks deckCount={deckCount} />
          <DeckScope deck="A">
            <DeckPanel lockHint={lockHint === 'A'} />
          </DeckScope>
          <DeckScope deck="B">
            <DeckPanel mirrored lockHint={lockHint === 'B'} />
          </DeckScope>
          <DeckScope deck="C">
            <DeckPanel lockHint={lockHint === 'C'} />
          </DeckScope>
          <DeckScope deck="D">
            <DeckPanel mirrored lockHint={lockHint === 'D'} />
          </DeckScope>
        </div>
        <PerformanceKeyboard deckCount={deckCount} left={leftFocus} right={rightFocus} onLoad={tryLoad} />
      </div>
      </DeckDropContext.Provider>
    </div>
  );
}

/**
 * The shared-zoom island (performance-mode 08): `visibleSeconds` — one
 * zoom for all waveforms (issue 05: equal effective BPM must mean equal
 * beat spacing on screen; survives loads, each waveform re-derives its
 * track-relative factor) — lives HERE, not in PerformanceView, so a wheel
 * tick re-renders exactly its consumers: the two DeckWaveforms and the
 * play-guide overlay. When this state sat at the view's top, every tick
 * re-rendered the whole surface INCLUDING the embedded browse Library —
 * the zoom stutter the library view never had (its zoom is
 * renderer-local and touches no React state at all).
 */
function PerfWaves({ hidden, deckCount, showMixer }: { hidden?: boolean; deckCount: DeckCount; showMixer: boolean }) {
  const [visibleSeconds, setVisibleSeconds] = useState(DEFAULT_VISIBLE_SECONDS);
  return (
    // Hidden = display:none (mixer-strip WAVE toggle, gh#68); stays mounted
    // so the shared zoom survives a hide/show round-trip.
    <div className="perf-waves" data-tour="performance.waves" style={hidden ? { display: 'none' } : undefined}>
      {PERFORMANCE_WAVEFORM_ORDER.map((deck) => (
        <DeckScope key={deck} deck={deck}>
          <DeckWaveform
            showMixer={showMixer}
            visibleSeconds={visibleSeconds}
            onVisibleSecondsChange={setVisibleSeconds}
          />
        </DeckScope>
      ))}
      {/* Play guides (play-guides PRD): saved playing→paused Transitions
          projected as pair-labeled press-play markers on only their two
          waveform rows. Derived, view-only, non-interactive. */}
      <PlayGuideOverlay visibleSeconds={visibleSeconds} order={performanceWaveformOrder(deckCount)} />
    </div>
  );
}
