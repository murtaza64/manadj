import { useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { DeckRegistryContext } from '../hooks/useDeck';
import { readLive } from './live';
import { claimLeds, releaseLeds } from '../midi/ledClaim';
import { connectedOutputs, subscribeOutputs, type ControllerOutput } from '../midi/outputStore';
import { subscribeRawMidi, type RawMidiEvent } from '../midi/rawTap';
import { decodeMessage } from '../setup/controllerCheck/check';
import { pickHardware, type HardwareId, type LessonHardware } from './hardware';
import {
  beatsToPhrase,
  EMPTY_LIVE,
  firstBonusIndex,
  initialLesson,
  phaseOffset,
  reduceLesson,
  type LiveState,
} from './lesson';
import { lessonFor } from './lessons';
import { frameMessages, ledFrame, type Frame } from './lessonLeds';
import { closeLearnDecks, forcedHardware, isLearnDecksOpen, subscribeLearnDecks } from './learnStore';
import { useHighlights } from './targets';
import { hasKeyboardOverlay, isTypingTarget } from '../components/performance/performanceKeys';
import './learnDecks.css';

export const LED_OWNER = 'learn-decks';
const TICK_MS = 50;

/** Mounted once inside DeckProvider; renders the lesson only while open. */
export default function LearnDecksCoach() {
  const open = useSyncExternalStore(subscribeLearnDecks, isLearnDecksOpen);
  const forced = useSyncExternalStore(subscribeLearnDecks, forcedHardware);
  return open ? <LearnDecksLesson onClose={closeLearnDecks} forced={forced} /> : null;
}

export interface LearnDecksLessonProps {
  onClose: () => void;
  /** Force a controller; null = pick from what's connected. */
  forced?: HardwareId | null;
  /** Live-state reader (tests pass a fake; default reads Decks A/B). */
  readLiveState?: () => LiveState;
  /** Clock (tests pass a fake). */
  now?: () => number;
}

const performanceNow = () => performance.now();

function useLiveReader(override?: () => LiveState): () => LiveState {
  const decks = useContext(DeckRegistryContext);
  return useCallback(
    () => override?.() ?? (decks ? readLive(decks) : EMPTY_LIVE),
    [override, decks]
  );
}

export function LearnDecksLesson({ onClose, forced = null, readLiveState, now = performanceNow }: LearnDecksLessonProps) {
  const outputs = useSyncExternalStore(subscribeOutputs, connectedOutputs);
  const connectedMatches = outputs.map((o) => o.mapping.portNameMatch).join('|');
  const hw = useMemo(
    () => pickHardware(forced, connectedMatches ? connectedMatches.split('|') : []),
    [forced, connectedMatches]
  );
  const lesson = lessonFor(hw);
  const [state, dispatch] = useReducer(reduceLesson, lesson, initialLesson);
  useEffect(() => dispatch({ type: 'lesson', lesson }), [lesson]);

  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const [dockLeft, setDockLeft] = useState(false);
  // The blink clock: every tick re-renders, so lights blink even while
  // nothing else changes.
  const [clockNow, setClockNow] = useState(0);
  const readLiveNow = useLiveReader(readLiveState);
  const liveRef = useRef<LiveState>(EMPTY_LIVE);
  const isOurs = useCallback((output: ControllerOutput) => output.mapping.portNameMatch === hw.portMatch, [hw]);
  const connected = outputs.some(isOurs);

  // MIDI in: every message from this controller, judged by the current
  // step against a fresh reading of the decks (timing steps need it).
  useEffect(
    () =>
      subscribeRawMidi((event: RawMidiEvent) => {
        if (event.portNameMatch !== hw.portMatch) return;
        const msg = decodeMessage(event.data);
        if (!msg) return;
        const sample = readLiveNow();
        liveRef.current = sample;
        dispatch({ type: 'midi', msg, now: now(), live: sample });
      }),
    [now, hw, readLiveNow]
  );

  // Clock: sample the Decks and let live-state steps pass.
  useEffect(() => {
    const tick = () => {
      const sample = readLiveNow();
      liveRef.current = sample;
      setLive(sample);
      const t = now();
      setClockNow(t);
      dispatch({ type: 'tick', now: t, live: sample });
    };
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [readLiveNow, now]);

  // Send only changed lights; a new output set (or controller) gets the
  // full frame.
  const pageHidden = useRef(false);
  const lastFrame = useRef<Frame | null>(null);
  const lastOutputs = useRef<readonly ControllerOutput[]>([]);
  const lastHw = useRef<LessonHardware | null>(null);
  useEffect(() => {
    const stop = () => {
      releaseLeds(LED_OWNER);
      lastFrame.current = null;
    };
    const hide = () => {
      pageHidden.current = true;
      stop();
    };
    const show = () => { pageHidden.current = false; };
    window.addEventListener('pagehide', hide, true);
    window.addEventListener('pageshow', show);
    return () => {
      window.removeEventListener('pagehide', hide, true);
      window.removeEventListener('pageshow', show);
      stop();
    };
  }, [hw]);
  useEffect(() => {
    if (pageHidden.current || state.lesson.hw !== hw) return; // lesson switch still pending
    const frame = ledFrame(state, clockNow, liveRef.current);
    claimLeds(LED_OWNER, hw.portMatch, frame.keys());
    const fresh = lastOutputs.current !== outputs || lastHw.current !== hw;
    const messages = frameMessages(fresh ? null : lastFrame.current, frame);
    for (const output of outputs.filter(isOurs)) {
      for (const message of messages) output.send(message);
    }
    lastFrame.current = frame;
    lastOutputs.current = outputs;
    lastHw.current = hw;
  }, [state, clockNow, outputs, hw, isOurs]);

  // Keyboard: Esc close, Alt+← back, Alt+→ skip.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The coach lives in the real Performance view: leave keys that belong
      // to text fields, open popovers or other handlers alone.
      if (e.defaultPrevented || isTypingTarget(e) || hasKeyboardOverlay()) return;
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' && e.altKey) dispatch({ type: 'skip', now: now() });
      else if (e.key === 'ArrowLeft' && e.altKey) dispatch({ type: 'back' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, now]);

  const steps = state.lesson.steps;
  const step = state.done ? null : steps[state.index];
  const location = useHighlights(step);
  const bonus = step?.bonus ?? false;
  const missingMusic = step?.needsMusic && !(live.loaded[1] && live.loaded[2]);
  const bonusIndex = firstBonusIndex(state.lesson);

  return (
    <aside
      className={dockLeft ? 'learn-decks learn-left' : 'learn-decks'}
      onMouseDown={(event) => event.preventDefault()}
      aria-label="Learn the decks"
      data-testid="learn-decks"
      data-hardware={hw.id}
    >
      <header className="learn-decks__bar">
        <span className="learn-decks__title" data-testid="learn-title">
          {hw.name} · {state.lesson.title}
        </span>
        <span className="learn-decks__progress" data-testid="learn-progress">
          {state.done ? 'Done!' : bonus ? `Bonus ${step!.group}` : `Step ${step!.group} of ${state.lesson.groups}`}
        </span>
        {!connected && <span>Plug in {hw.name}</span>}
      </header>

      {state.done ? (
        <div className="learn-decks__main">
          <p className="learn-decks__line" data-testid="learn-line">
            That’s everything. You can DJ!
          </p>
          <p className="learn-decks__sub">Press Restart to hand the decks to the next person.</p>
        </div>
      ) : (
        <div className="learn-decks__main">
          <p className="learn-decks__line" data-testid="learn-line">
            {state.passed ? state.passed.message : step!.line}
          </p>
          <p className="learn-decks__hint" data-testid="learn-hint" aria-live="polite">
            {!state.passed && state.hint ? state.hint.message : missingMusic ? 'Tip: load a track on both decks first.' : null}
          </p>
          <Panel kind={step!.panel ?? null} live={live} last={state.memo.last} hw={hw} />
          {location && <div data-testid="learn-location">{location}</div>}
        </div>
      )}

      <footer className="learn-decks__nav">
        <button tabIndex={-1} type="button" onClick={() => dispatch({ type: 'back' })} disabled={state.index === 0} data-testid="learn-back">
          ← Back
        </button>
        <button tabIndex={-1} type="button" onClick={() => dispatch({ type: 'skip', now: now() })} disabled={state.done} data-testid="learn-skip">
          Skip →
        </button>
        {!state.done && bonusIndex > 0 && state.index < bonusIndex && (
          <button tabIndex={-1} type="button" onClick={() => dispatch({ type: 'goto', index: bonusIndex })}>
            Bonus
          </button>
        )}
        <button tabIndex={-1} type="button" onClick={() => dispatch({ type: 'restart' })} data-testid="learn-restart">
          Restart
        </button>
        <button tabIndex={-1} type="button" onClick={() => setDockLeft((left) => !left)}>
          Move {dockLeft ? 'right' : 'left'}
        </button>
        <button tabIndex={-1} type="button" onClick={onClose} data-testid="learn-close">Close</button>
      </footer>
    </aside>
  );
}

// ── live readouts ───────────────────────────────────────────────────────

const pct = (v: number | undefined) => (v === undefined ? null : Math.round((v / 127) * 100));

function Panel({ kind, live, last, hw }: { kind: string | null; live: LiveState; last: Record<string, number>; hw: LessonHardware }) {
  if (kind === 'count-1' || kind === 'count-2') {
    const deck = kind === 'count-1' ? 1 : 2;
    const beat = live.beat[deck];
    const current = beat === null ? null : Math.floor(((beat % 4) + 4) % 4);
    return (
      <div className="learn-panel" data-testid="learn-panel-count">
        <span className="learn-panel__label">Deck {deck} is counting</span>
        <div className="learn-count">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={`learn-count__beat${current === i ? ' is-now' : ''}${i === 0 ? ' is-one' : ''}`}>
              {i + 1}
            </span>
          ))}
        </div>
        <span className="learn-panel__label">{beat === null ? `Start Deck ${deck} to hear the count.` : null}</span>
      </div>
    );
  }
  if (kind === 'bpm') {
    const fmt = (b: number | null) => (b === null ? '—' : b.toFixed(1));
    return (
      <div className="learn-panel learn-panel--bpm" data-testid="learn-panel-bpm">
        <div>
          <span className="learn-panel__label">Deck 1 BPM</span>
          <span className="learn-panel__big">{fmt(live.bpm[1])}</span>
        </div>
        <div className="learn-panel__eq">{live.synced[1] || live.synced[2] ? '= SYNC =' : ''}</div>
        <div>
          <span className="learn-panel__label">Deck 2 BPM</span>
          <span className="learn-panel__big">{fmt(live.bpm[2])}</span>
        </div>
      </div>
    );
  }
  if (kind === 'phase') {
    const off = phaseOffset(live);
    return (
      <div className="learn-panel" data-testid="learn-panel-phase">
        <span className="learn-panel__label">Phase: are the kicks together?</span>
        <div className="learn-meter learn-meter--phase">
          <span className="learn-meter__center" />
          {off !== null && <span className="learn-meter__dot" style={{ left: `${50 + off * 100}%` }} />}
        </div>
        <span className="learn-panel__label">{off === null ? 'Both decks need to be playing.' : Math.abs(off) <= 0.04 ? 'Locked ✓' : off > 0 ? 'Deck 1 is ahead' : 'Deck 1 is behind'}</span>
      </div>
    );
  }
  if (kind === 'phrase') {
    const left = beatsToPhrase(live.beat[2]);
    return (
      <div className="learn-panel" data-testid="learn-panel-phrase">
        <span className="learn-panel__label">Next 16-bar phrase on Deck 2 in</span>
        <span className="learn-panel__big">{left === null ? '—' : `${Math.ceil(left)} beats`}</span>
      </div>
    );
  }
  if (kind === 'fader' || kind === 'crossfader') {
    const key = kind === 'fader' ? `cc:${hw.deckChannel[1]}:${hw.cc.channelFader}` : `cc:${hw.global}:${hw.cc.crossfader}`;
    const value = pct(last[key]);
    return (
      <div className="learn-panel" data-testid={`learn-panel-${kind}`}>
        <span className="learn-panel__label">
          {kind === 'fader' ? 'Deck 1 volume' : 'Deck 1 ◀ crossfader ▶ Deck 2'}
        </span>
        <div className={`learn-meter${kind === 'crossfader' ? ' learn-meter--phase' : ''}`}>
          {value !== null &&
            (kind === 'fader' ? (
              <span className="learn-meter__fill" style={{ width: `${value}%` }} />
            ) : (
              <span className="learn-meter__dot" style={{ left: `${value}%` }} />
            ))}
        </div>
      </div>
    );
  }
  return null;
}
