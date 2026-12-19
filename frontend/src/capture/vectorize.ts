/**
 * Vectorizer (transition-takes 03) — pure, under vitest.
 *
 * Raw Take slice in → ordinary seconds-based Transition draft out
 * (ADR 0020: promotion idealizes). The transform:
 *
 * - ANCHORS: `startSec`/`bInSec` from playhead samples (ticks + transport
 *   events) nearest the window start, extrapolated at each deck's own
 *   rate; `durationSec` is the window length in outgoing-track seconds.
 * - CROSSFADER COMPOSED AWAY: effective per-deck gain (channel fader ×
 *   crossfader, dipless curve) baked into the fader lanes as fader
 *   POSITIONS (the lane domain — MixPlayer re-applies the fader taper).
 *   Trim stays out: gain staging, not the move.
 * - CONTINUOUS GESTURES COLLAPSE: pitch riding and Nudges (bends) never
 *   become lanes; the single static tempo-match is decided rate-relatively
 *   (sets 169) — by the settled B-vs-A rate ratio against the BPM ratio,
 *   or by the measured cruise-slope ratio when the ticks prove the ride —
 *   octave-equivalently (grid-octave 168): the required ride is the grid
 *   ratio's dyadic fold nearest 1.
 * - SPARSE LANES: dense drag streams simplify (RDP) to editable
 *   breakpoints; untouched controls stay out of `lanes` entirely — except
 *   the incoming fader lane, always drawn: its model default (a 2s fade-in
 *   ramp) would lie about a deck that was already up.
 * - DISCRETE GESTURES PRESERVED (issue 04, both decks since issue 177):
 *   beat jumps and hot-cue presses become Jump events — incoming-deck ones
 *   on `jumps`, outgoing-deck ones on `jumpsA` (the doctrine's pre-planned
 *   relaxation: mix time ≡ the outgoing's elapsed play). Jumps are
 *   window-scoped; an ESSENTIAL pre-window outgoing jump — a backward
 *   jump/loop whose replayed stretch is still in progress when the
 *   incoming enters — WIDENS the window to contain it (pre-window jumps
 *   are never admitted; inessential ones are absorbed by the anchors).
 *   Plain seeks are scrubbing — not gestures: a mid-window seek simply
 *   shifts the commit-point alignment, i.e. the final (post-seek)
 *   alignment wins, per the idealization rule.
 *
 * The editor's deck roles are track-based: editor A = the outgoing deck,
 * whichever physical channel it was on.
 */
import { jumpRepeatCount, tempoMatchRatio } from '../editor/mixModel';
import type { JumpEvent, LaneId, LanePoint, Lanes, Transition } from '../editor/mixModel';
import { channelFaderToGain, crossfaderGains } from '../playback/mixerMath';
import type { TransitionScratch } from '../editor/mixModel';
import { slotScratchClips, type RecordedScratchClip } from '../sets/routineScratch';
import { DEFAULT_DETECTOR_PARAMS } from './events';
import type { CaptureChannel, CaptureEvent, InitDeckState } from './events';
import { deriveTransitionBeatFx } from '../editor/beatFxLane';

const OTHER: Record<CaptureChannel, CaptureChannel> = { A: 'B', B: 'A' };

/** Pre-step breakpoint spacing (normalized x) — mirrors the chop walls. */
const STEP_EPS = 0.002;
/** RDP tolerance in lane-value units. */
const SIMPLIFY_EPS = 0.015;
/** Constant-lane inclusion thresholds. */
const VARIES_EPS = 0.005;
/** Exported for the editor's lane shading (mix-editor 39): "renders as
 * neutral" and "vectorizes as untouched" must be the same epsilon. */
export const OFF_DEFAULT_EPS = 0.02;
/** Performed-vs-required pitch gap (percent) still reading as "matched". */
const TEMPO_MATCH_TOLERANCE_PERCENT = 1.5;
/** Measured-ride gap (percent) reading as "matched" (sets 169). The
 * cruise-slope RATIO cancels capture-clock skew, so it is an order more
 * precise than the settled-pitch evidence: real rides in the library
 * measure ≤0.15% off required; a no-touch pair reads the full BPM gap. */
const MEASURED_RIDE_TOLERANCE_PERCENT = 0.25;
/** Discontinuities smaller than this are sample jitter, not gestures. */
const MIN_JUMP_SEC = 0.1;
/** Baseline repair (sets 166): the measured rate replaces the recorded
 * pitch baseline only past this disagreement — tick-slope jitter on a
 * healthy slice is ~0.05%; a lost baseline is ≥ the ride itself. */
const BASELINE_REPAIR_TOLERANCE_PERCENT = 0.2;
/** Minimum consecutive-tick pairs for a trustworthy rate measurement. */
const MIN_RATE_PAIRS = 3;
/** Self-consistency bound: the pairs must agree (median absolute
 * deviation, rate units) or the span is ambiguous — heavy nudging over
 * few samples — and the recorded baseline stands. Real ~1 Hz ticks carry
 * ~0.15% sampling jitter; ambiguity reads an order louder. */
const MAX_RATE_MAD = 0.005;

export interface VectorizeInput {
  /** The Take's raw slice, starting with its `init` head. */
  events: CaptureEvent[];
  windowStartS: number;
  windowEndS: number;
}

export interface VectorizeFacts {
  /** Outgoing / incoming track BPMs (tempo-match inference). */
  bpmA: number | null;
  bpmB: number | null;
}

export interface VectorizedDraft {
  transition: Transition;
  /** Physical deck the outgoing track was on (editor A role). */
  outgoingChannel: CaptureChannel;
}

export function vectorizeTake(
  input: VectorizeInput,
  facts: VectorizeFacts
): VectorizedDraft | null {
  // Slip-loop returns aren't representable by this vectorizer. Refuse
  // rather than silently retaining only the loop's backward wraps.
  if (input.events.some((e) =>
    (e.kind === 'loop' && e.slip) ||
    (e.kind === 'init' && Object.values(e.decks).some((d) => d.slipLoopActive))
  )) return null;
  const init = input.events.find((e) => e.kind === 'init');
  if (!init || init.kind !== 'init') return null;
  const out = init.outgoingChannel;
  const inc = OTHER[out];
  // SCRATCH CLIPS (#352): Vinyl gestures are kept whole, as recorded
  // frames the audio thread replays; position math sees only each
  // gesture's net landing. A gesture straddling a window edge (the
  // classic exit backspin as the fader closes) widens the window to
  // contain it; gestures wholly in the padding stay out (the anchors
  // absorb their landing, like inessential jumps).
  const scratchClips = {} as Record<CaptureChannel, RecordedScratchClip[]>;
  for (const ch of [out, inc]) {
    scratchClips[ch] = slotScratchClips(
      input.events.flatMap((e) => (e.kind === 'transport' || e.kind === 'load')
        ? [{ ...e, slot: e.channel, beat: e.t } as Record<string, unknown>] : []),
      ch
    ).filter((c) => c.endBeat > input.windowStartS && c.startBeat < input.windowEndS);
  }
  const allClips = [...scratchClips[out], ...scratchClips[inc]];
  if (allClips.length > 0) {
    input = {
      ...input,
      windowStartS: Math.min(input.windowStartS, ...allClips.map((c) => c.startBeat)),
      windowEndS: Math.max(input.windowEndS, ...allClips.map((c) => c.endBeat)),
    };
  }
  const { windowEndS } = input;

  // LOST BASELINE REPAIR (sets 166): slices captured before the recorder
  // seeded pitch explicitly (the sessions-18 fix) carry a false zero
  // baseline for any deck pitched before the seed — the whole damaged-era
  // library replays unmatched and out of phase. The playhead samples ARE
  // direct observations of the actual rate: when the measured baseline
  // contradicts the recorded one beyond jitter, the measurement wins.
  // Post-fix slices agree within jitter and keep their exact recorded
  // values (bit-identical output).
  const baseline: Partial<Record<CaptureChannel, number>> = {};
  for (const ch of Object.keys(init.decks) as CaptureChannel[]) {
    const measured = measuredPitchBaseline(input.events, ch, input.windowStartS, windowEndS);
    if (
      measured !== null &&
      Math.abs(measured - init.decks[ch].pitch) > BASELINE_REPAIR_TOLERANCE_PERCENT
    ) {
      baseline[ch] = measured;
    }
  }

  const pitchAt = (ch: CaptureChannel, t: number): number => {
    let p = baseline[ch] ?? init.decks[ch].pitch;
    for (const e of input.events) {
      if (e.kind === 'pitch' && e.channel === ch && e.t <= t) p = e.value;
    }
    return p;
  };
  const rateAt = (ch: CaptureChannel, t: number) => 1 + pitchAt(ch, t) / 100;

  const playheadAt = (ch: CaptureChannel, t: number): number => {
    const samples: { t: number; pos: number }[] = [];
    for (const e of input.events) {
      if (e.kind === 'tick' && e.playheads[ch] !== undefined) {
        samples.push({ t: e.t, pos: e.playheads[ch]! });
      } else if ((e.kind === 'transport' || e.kind === 'loop') && e.channel === ch && !isScratchMove(e)) {
        samples.push({ t: e.t, pos: e.playhead });
      }
    }
    if (samples.length === 0) return 0;
    samples.sort((a, b) => a.t - b.t);
    const before = [...samples].reverse().find((s) => s.t <= t);
    const ref = before ?? samples[0];
    // NO clamp: back-extrapolating past a mid-window start yields a
    // NEGATIVE position — exactly the model's silent lead gap (bInSec < 0
    // = the incoming's audio begins partway into the window).
    return ref.pos + (t - ref.t) * rateAt(ch, ref.t);
  };

  // WINDOW WIDENING (issue 177): an essential pre-window outgoing jump —
  // a backward jump or loop whose replayed stretch is still in progress
  // at the window start (the double's setup: jump back, then bring the
  // incoming in over the repeated material) — widens the window to
  // contain it, landing the jump at x=0. Iterated to a fixpoint: an even
  // earlier jump may be essential relative to the widened start.
  // Inessential pre-window jumps (forward, or replay already completed)
  // are absorbed by the track-time anchors and never admitted.
  let windowStartS = input.windowStartS;
  for (let pass = 0; pass < 8; pass++) {
    const t = essentialPreWindowJumpInstant(input.events, out, windowStartS, rateAt);
    if (t === null || t >= windowStartS) break;
    windowStartS = t;
  }
  const widened = windowStartS < input.windowStartS;
  const win: VectorizeInput = { events: input.events, windowStartS, windowEndS };
  const windowLen = Math.max(0, windowEndS - windowStartS);

  // A widened start IS a jump instant: the anchor must be the PRE-jump
  // position (the model applies the delta AT the instant), so extrapolate
  // from the latest sample strictly before it. Unwidened keeps the exact
  // legacy read (samples at the boundary included).
  const startSec = widened
    ? (playheadStrictlyBefore(input.events, out, windowStartS, rateAt) ??
      playheadAt(out, windowStartS))
    : playheadAt(out, windowStartS);
  const durationSec = windowLen * rateAt(out, windowStartS);

  // Static tempo-match from the settled incoming pitch (idealization),
  // RENORMALIZED into the mix domain (4dp 39): the editor pins A at
  // native, so the performance's B-vs-A rate ratio — not B's absolute
  // pitch — is what must read as matched. A DJ who matched B to a PITCHED
  // A (both decks −0.7%-ish) performed a perfect match that absolute
  // comparison misses.
  const renormPct = (rateAt(inc, windowEndS) / rateAt(out, windowEndS) - 1) * 100;
  // OCTAVE-AWARE REQUIRED (grid-octave 168): half/double-BPM beatgrids
  // are first-class in this library (DnB gridded at 87 and ridden at 174;
  // the browse gate already folds dyadically — crud.get_tracks). Against
  // a half-gridded track the raw grid ratio reads +~100%/−~50% required:
  // unmatchable, every real match lost (track 959 field evidence). The
  // required ride is the CANONICAL octave fold (tempoMatchRatio — the
  // dyadic fold of the grid ratio nearest 1), the same fold the model
  // replays a matched draft at, so the verdict and the playback agree.
  // Folds sit ≥ 33% apart across the library's BPM range while the
  // tolerance is 1.5% — folding cannot flip a healthy verdict.
  const gridRatio = facts.bpmA && facts.bpmB ? facts.bpmA / facts.bpmB : null;
  const matchRatio = tempoMatchRatio(facts.bpmA, facts.bpmB);
  const fold = gridRatio !== null && matchRatio !== null ? matchRatio / gridRatio : null;
  const required = matchRatio !== null ? (matchRatio - 1) * 100 : null;
  // Beat-domain drift bound (4dp 39): a pitch-domain tolerance alone lets
  // the accumulated back-projection error grow with the window — 1% over
  // a 145-beat double is 1.5 beats. Match only when the residual drift
  // over the whole window stays under a quarter-beat of B. Under a fold
  // B's true beat is ambiguous (B half-gridded vs A double-gridded), so
  // read the bound at the FASTEST interpretation of B's BPM — the
  // conservative bound, never looser than the grid's own.
  const driftBoundS =
    facts.bpmB && fold !== null
      ? 0.25 * (60 / (facts.bpmB * Math.max(1, 1 / fold)))
      : null;
  const settledMatch =
    required !== null &&
    driftBoundS !== null &&
    Math.abs(renormPct - required) <= TEMPO_MATCH_TOLERANCE_PERCENT &&
    (Math.abs(renormPct - required) / 100) * durationSec <= driftBoundS;
  // MEASURED-RIDE evidence (sets 169): the settled-pitch verdict leans on
  // recorded/repaired baselines, and mixing a repaired deck with a
  // recorded one injects capture-clock skew (~0.1%) into the ratio —
  // which the quarter-beat drift bound amplifies into false negatives on
  // any window past ~45s (elevated standing tempo reads as unmatched).
  // The Transition doctrine's reference is the outgoing's ACTUAL rate, so
  // measure the ride directly: each deck's cruise slope from the slice's
  // own ticks, ratioed — the shared capture clock cancels out. tempoMatch
  // ⇔ rateOut·bpmA ≈ rateInc·bpmB. A bend-corrected ride never
  // accumulates its residual as phase error (the DJ absorbed it), so this
  // gate carries a looser HALF-beat bound: enough to keep a genuinely
  // sloppy uncorrected cruise on a long window out.
  const cruiseOut = medianTickSlopePct(input.events, out, windowStartS, windowEndS);
  const cruiseInc = medianTickSlopePct(input.events, inc, windowStartS, windowEndS);
  const measuredPct =
    cruiseOut !== null && cruiseInc !== null
      ? ((100 + cruiseInc) / (100 + cruiseOut) - 1) * 100
      : null;
  const measuredMatch =
    required !== null &&
    driftBoundS !== null &&
    measuredPct !== null &&
    Math.abs(measuredPct - required) <= MEASURED_RIDE_TOLERANCE_PERCENT &&
    (Math.abs(measuredPct - required) / 100) * durationSec <= 2 * driftBoundS;
  const tempoMatch = settledMatch || measuredMatch;

  // DISCRETE GESTURES → JUMP EVENTS (issue 04, ADR 0020's line; both
  // decks since issue 177): beat jumps and hot-cue presses are intentional
  // structure, preserved — incoming-deck ones as `jumps`, outgoing-deck
  // ones as `jumpsA` (window-scoped; essential pre-window ones already
  // pulled in by the widening above). Each delta measures the landing
  // against the pre-jump path — extrapolated from the latest sample
  // strictly before the gesture, so chained jumps compose correctly.
  // Plain seeks are scrubbing, not gestures.
  const jumpsFor = (ch: CaptureChannel): JumpEvent[] => {
    const js: JumpEvent[] = [];
    if (windowLen <= 0) return js;
    for (const e of input.events) {
      if (e.kind !== 'transport' || e.channel !== ch) continue;
      if (e.action !== 'jumpBeats' && e.action !== 'hotCue') continue;
      if (e.t < windowStartS || e.t > windowEndS) continue;
      // Inside a scratch clip the gesture's own frames carry the snap.
      if (scratchClips[ch].some((c) => e.t >= c.startBeat && e.t <= c.endBeat)) continue;
      const pre = playheadStrictlyBefore(input.events, ch, e.t, rateAt);
      if (pre === null) continue;
      const deltaSec = e.playhead - pre;
      if (Math.abs(deltaSec) < MIN_JUMP_SEC) continue;
      js.push({ x: (e.t - windowStartS) / windowLen, deltaSec });
    }
    js.push(...loopJumps(win, ch, rateAt));
    return js;
  };
  const jumps = jumpsFor(inc);
  const jumpsA = jumpsFor(out);
  // Scratch clips in the mix domain: mix time ≡ the outgoing's track time,
  // so a wall second is rateOut mix seconds. The incoming's uninterrupted
  // mix-domain rate is the promoted one (matched) or native (unmatched —
  // the editor plays an unmatched B at pitch 0).
  const rateOut = rateAt(out, windowStartS);
  const rateIncMix = tempoMatchRequiredRatio(facts) ?? 1;
  const toMixScratch = (clip: RecordedScratchClip, roleRate: number): TransitionScratch =>
    transitionScratch(clip, windowStartS, windowLen, rateOut, roleRate);
  const scratchesA = scratchClips[out].map((c) => toMixScratch(c, 1));
  const scratches = scratchClips[inc].map((c) => toMixScratch(c, rateIncMix));
  // Repeats each apply their delta (the model expands them back); scratch
  // landings are displacement too (applied at each gesture's end).
  const jumpTotal = jumps.reduce((sum, j) => sum + j.deltaSec * jumpRepeatCount(j), 0)
    + scratches.reduce((sum, c) => sum + c.deltaSec, 0);

  // ALIGNMENT AT THE COMMIT POINT (PRD): the incoming's position is read
  // at the window END — after every Nudge/pitch correction has done its
  // work — and back-projected to the window start at the promoted rate.
  // Corrections thus fold INTO the single static alignment instead of
  // being frozen out of it. Jump deltas are subtracted: the model adds
  // them back at their instants (bTrackTimeAt), so the anchor stays the
  // PRE-jump alignment.
  //
  // DOMAINS (4dp 39): the model's B advances per MIX second (mix time ≡
  // A-track time, A native), so the matched back-projection spans
  // `durationSec` (the window in A-track seconds) at the promoted
  // bpmA/bpmB — NOT wall seconds. Getting this wrong under a pitched A
  // put a full beat of entry error on a 145-beat double. The UNMATCHED
  // branch back-projects at B's performed wall rate, which lands exactly
  // on the performed entry position (start-anchored): with no match
  // performed, there are no corrections to fold, and B's entry instant is
  // the alignment the performance actually asserted.
  const bInSec =
    tempoMatch && required !== null
      ? playheadAt(inc, windowEndS) - durationSec * (1 + required / 100) - jumpTotal
      : playheadAt(inc, windowEndS) - windowLen * rateAt(inc, windowEndS) - jumpTotal;

  return {
    outgoingChannel: out,
    transition: {
      startSec: Math.max(0, startSec),
      durationSec,
      bInSec,
      tempoMatch,
      lanes: windowLen > 0 ? buildLanes(win, init, out) : {},
      ...(jumps.length > 0 ? { jumps } : {}),
      ...(jumpsA.length > 0 ? { jumpsA } : {}),
      ...(scratches.length > 0 ? { scratches } : {}),
      ...(scratchesA.length > 0 ? { scratchesA } : {}),
      // Beat FX (#353): window-scoped section steps + depth, x on the
      // (possibly widened) window.
      ...withBeatFx(deriveTransitionBeatFx(input.events, windowStartS, windowEndS, out)),
    },
  };
}

function isScratchMove(e: CaptureEvent): boolean {
  return e.kind === 'transport' && e.action === 'scratchMove';
}

/** The matched incoming's mix-domain rate (bpmA/bpmB folded), or null. */
function tempoMatchRequiredRatio(facts: VectorizeFacts): number | null {
  return tempoMatchRatio(facts.bpmA, facts.bpmB);
}

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

/** A recorded gesture (wall-clock capture seconds) as a Transition scratch
 * clip (mix domain, start-relative). `roleRate` is the deck's
 * uninterrupted mix-domain rate, so `deltaSec` is the landing measured
 * against where plain play would have put it — the Jump convention. */
function transitionScratch(
  clip: RecordedScratchClip,
  windowStartS: number,
  windowLen: number,
  rateOut: number,
  roleRate: number
): TransitionScratch {
  const t0 = clip.startBeat;
  const p0 = clip.frames[0].position;
  const durationSec = (clip.endBeat - t0) * rateOut;
  const landing = clip.frames[clip.frames.length - 1].position;
  return {
    x: windowLen > 0 ? (t0 - windowStartS) / windowLen : 0,
    durationSec: round5(durationSec),
    deltaSec: round5(landing - (p0 + durationSec * roleRate)),
    frames: clip.frames.map((f) => [
      round5((f.beat - t0) * rateOut),
      round5(f.position - p0),
      round5((f.filter?.drive ?? 0) / rateOut),
      round5((f.filter?.rate ?? 0) / rateOut),
      f.playing ? 1 : 0,
      f.filter ? 1 : 0,
    ]),
  };
}

function withBeatFx(beatFx: Transition['beatFx']): { beatFx?: Transition['beatFx'] } {
  return beatFx ? { beatFx } : {};
}

/**
 * A channel's measured pitch baseline (percent), from the slice's own
 * tick playheads (sets 166): the cruise slope over the span before the
 * channel's first pitch event (from the event on, the recorded value
 * governs).
 */
function measuredPitchBaseline(
  events: CaptureEvent[],
  ch: CaptureChannel,
  windowStartS: number,
  windowEndS: number
): number | null {
  const firstPitchT = events.find((e) => e.kind === 'pitch' && e.channel === ch)?.t ?? Infinity;
  return medianTickSlopePct(events, ch, windowStartS, Math.min(windowEndS, firstPitchT));
}

/**
 * A channel's measured cruise rate as a pitch percent: median slope of
 * consecutive tick pairs over [spanStart, spanEnd], with the sets-166
 * guards (≥ MIN_RATE_PAIRS pairs, slopes in the plausible playing range,
 * pair self-consistency MAD ≤ MAX_RATE_MAD). The median rejects isolated
 * discontinuities — jumps, seeks, momentary bends. Null when the span is
 * unmeasurable or ambiguous. Note: slopes live in the CAPTURE clock; the
 * absolute value carries the clock's skew, but a RATIO of two channels'
 * slopes cancels it (sets 169).
 */
function medianTickSlopePct(
  events: CaptureEvent[],
  ch: CaptureChannel,
  spanStart: number,
  spanEnd: number
): number | null {
  const samples: { t: number; pos: number }[] = [];
  for (const e of events) {
    if (e.kind !== 'tick' || e.t < spanStart || e.t > spanEnd) continue;
    const pos = e.playheads[ch];
    if (pos !== undefined) samples.push({ t: e.t, pos });
  }
  samples.sort((a, b) => a.t - b.t);
  const slopes: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    if (dt <= 0) continue;
    const slope = (samples[i].pos - samples[i - 1].pos) / dt;
    if (slope > 0.5 && slope < 2) slopes.push(slope);
  }
  if (slopes.length < MIN_RATE_PAIRS) return null;
  const median = medianOf(slopes);
  const mad = medianOf(slopes.map((s) => Math.abs(s - median)));
  if (mad > MAX_RATE_MAD) return null;
  return (median - 1) * 100;
}

function medianOf(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * LOOP ENGAGEMENTS → REPEATED JUMP EVENTS (looping 06, extending ADR
 * 0020's discrete-gesture rule; both decks since issue 177): a held loop
 * collapses to ONE backward Jump — displacement = the loop length, count
 * = the number of wraps — rather than k separate jumps. Wraps are pure
 * derivation (region + engage playhead + rate), never guessed from the
 * coarse ticks: the deck crosses the end edge every `len` track-seconds
 * once it reaches it. Each loop event (engage/resize/translate/release)
 * closes the previous segment; a loop still open at the window end counts
 * wraps up to the end.
 */
function loopJumps(
  input: VectorizeInput,
  ch: CaptureChannel,
  rateAt: (ch: CaptureChannel, t: number) => number
): JumpEvent[] {
  const { windowStartS, windowEndS } = input;
  const windowLen = windowEndS - windowStartS;
  const out: JumpEvent[] = [];
  let open: { t: number; playhead: number; start: number; end: number } | null = null;

  const close = (tEnd: number): void => {
    if (!open) return;
    const { t: t0, playhead: p0, start, end } = open;
    open = null;
    const len = end - start;
    if (len <= 0 || tEnd <= t0) return;
    const rate = rateAt(ch, t0);
    const clampedEnd = Math.min(tEnd, windowEndS);
    const unwrapped = p0 + (clampedEnd - t0) * rate;
    const count = Math.floor((unwrapped - end) / len) + 1;
    if (count < 1) return;
    // First wrap: when the playhead reaches the end edge.
    const tw = t0 + (end - p0) / rate;
    const x = Math.min(1, Math.max(0, (tw - windowStartS) / windowLen));
    out.push({ x, deltaSec: -len, ...(count > 1 ? { count } : {}) });
  };

  for (const e of input.events) {
    if (e.kind !== 'loop' || e.channel !== ch || e.t > windowEndS) continue;
    close(e.t);
    if (e.region) {
      open = { t: e.t, playhead: e.playhead, start: e.region.start, end: e.region.end };
    }
  }
  close(windowEndS);
  return out;
}

/**
 * The earliest ESSENTIAL outgoing jump instant strictly before the window
 * start, or null (issue 177's widening rule). Essential = the replayed
 * material is still in progress when the incoming enters:
 * - a discrete BACKWARD jump (beat jump / hot cue) whose replay hasn't
 *   re-reached the pre-jump position by `startS` (measured on the actual
 *   sampled path, so later gestures are respected);
 * - a loop engagement still open at `startS` whose first wrap precedes it
 *   (the wraps continue into the window; the collapsed repeated Jump must
 *   sit inside it).
 * Forward jumps and completed replays are inessential — the track-time
 * anchors absorb them.
 */
function essentialPreWindowJumpInstant(
  events: CaptureEvent[],
  ch: CaptureChannel,
  startS: number,
  rateAt: (ch: CaptureChannel, t: number) => number
): number | null {
  const candidates: number[] = [];

  const atStart = playheadStrictlyBefore(events, ch, startS, rateAt);
  if (atStart !== null) {
    for (const e of events) {
      if (e.kind !== 'transport' || e.channel !== ch || e.t >= startS) continue;
      if (e.action !== 'jumpBeats' && e.action !== 'hotCue') continue;
      const pre = playheadStrictlyBefore(events, ch, e.t, rateAt);
      if (pre === null) continue;
      const deltaSec = e.playhead - pre;
      if (deltaSec > -MIN_JUMP_SEC) continue; // forward or jitter
      if (atStart < pre) candidates.push(e.t); // replay still in progress
    }
  }

  let open: { t: number; playhead: number; start: number; end: number } | null = null;
  for (const e of events) {
    if (e.kind !== 'loop' || e.channel !== ch || e.t >= startS) continue;
    open = e.region
      ? { t: e.t, playhead: e.playhead, start: e.region.start, end: e.region.end }
      : null;
  }
  if (open && open.end - open.start > 0) {
    const rate = rateAt(ch, open.t);
    const tw = open.t + (open.end - open.playhead) / rate;
    if (tw >= open.t && tw < startS) candidates.push(tw);
  }

  return candidates.length > 0 ? Math.min(...candidates) : null;
}

/** Playhead extrapolated from the latest sample STRICTLY before t (null
 * when none) — the pre-gesture path a jump's delta is measured against. */
function playheadStrictlyBefore(
  events: CaptureEvent[],
  ch: CaptureChannel,
  t: number,
  rateAt: (ch: CaptureChannel, t: number) => number
): number | null {
  let ref: { t: number; pos: number } | null = null;
  for (const e of events) {
    if (e.t >= t) continue;
    if (e.kind === 'tick' && e.playheads[ch] !== undefined) ref = { t: e.t, pos: e.playheads[ch]! };
    else if ((e.kind === 'transport' || e.kind === 'loop') && e.channel === ch && !isScratchMove(e)) ref = { t: e.t, pos: e.playhead };
  }
  return ref === null ? null : ref.pos + (t - ref.t) * rateAt(ch, ref.t);
}

// ── Lane building ────────────────────────────────────────────────────────

interface ControlState {
  decks: Record<
    CaptureChannel,
    Pick<InitDeckState, 'fader' | 'eq' | 'filter'> & { assignment: 'left' | 'thru' | 'right' }
  >;
  crossfader: number;
  crossfaderEnabled: boolean;
}

function buildLanes(
  input: VectorizeInput,
  init: Extract<CaptureEvent, { kind: 'init' }>,
  out: CaptureChannel
): Lanes {
  const { windowStartS, windowEndS } = input;
  const windowLen = windowEndS - windowStartS;
  const role = (ch: CaptureChannel): 'A' | 'B' => (ch === out ? 'A' : 'B');

  const state: ControlState = {
    decks: {
      A: {
        fader: init.decks.A.fader,
        eq: { ...init.decks.A.eq },
        filter: init.decks.A.filter,
        // Legacy inits (pre-4dp-39) carried no assignment: those takes were
        // physical A/B on their default sides — role A left, role B right.
        assignment: init.decks.A.assignment ?? 'left',
      },
      B: {
        fader: init.decks.B.fader,
        eq: { ...init.decks.B.eq },
        filter: init.decks.B.filter,
        assignment: init.decks.B.assignment ?? 'right',
      },
    },
    crossfader: init.crossfader,
    crossfaderEnabled: init.crossfaderEnabled,
  };

  // Effective fader-lane POSITION: position × √(crossfader gain) — squares
  // back to gain × gain under the lane's quadratic fader taper. The
  // crossfader gain follows the deck's ASSIGNMENT (4dp 39): relabeled
  // pairs sit on arbitrary sides; thru bypasses the crossfader.
  const faderY = (ch: CaptureChannel): number => {
    const xf = crossfaderGains(state.crossfaderEnabled ? state.crossfader : 0);
    const side = state.decks[ch].assignment;
    const xfGain = side === 'thru' ? 1 : side === 'left' ? xf.a : xf.b;
    const gain = channelFaderToGain(state.decks[ch].fader) * xfGain;
    return Math.min(1, Math.sqrt(gain));
  };
  const laneValue = (id: LaneId): number => {
    const ch: CaptureChannel = id.endsWith('A') ? out : OTHER[out];
    if (id.startsWith('fader')) return faderY(ch);
    if (id.startsWith('eqLow')) return state.decks[ch].eq.low;
    if (id.startsWith('eqMid')) return state.decks[ch].eq.mid;
    if (id.startsWith('eqHigh')) return state.decks[ch].eq.high;
    return (state.decks[ch].filter + 1) / 2; // filter → lane domain
  };

  const series = new Map<LaneId, LanePoint[]>();
  const initialY = new Map<LaneId, number>();
  const ensure = (id: LaneId): LanePoint[] => {
    let pts = series.get(id);
    if (!pts) {
      pts = [{ x: 0, y: initialY.get(id)! }];
      series.set(id, pts);
    }
    return pts;
  };
  const push = (id: LaneId, x: number, y: number): void => {
    const pts = ensure(id);
    const last = pts[pts.length - 1];
    if (Math.abs(last.y - y) < 1e-9) return;
    // Step shoulder so slams stay vertical after linear interpolation.
    if (x - last.x > 2 * STEP_EPS) pts.push({ x: x - STEP_EPS, y: last.y });
    pts.push({ x: Math.max(last.x, x), y });
  };

  const ALL_LANES: LaneId[] = [
    'faderA', 'faderB',
    'eqLowA', 'eqLowB', 'eqMidA', 'eqMidB', 'eqHighA', 'eqHighB',
    'filterA', 'filterB',
  ];
  for (const id of ALL_LANES) initialY.set(id, laneValue(id));
  // The incoming fader lane is always drawn (see module doc).
  ensure('faderB');

  for (const e of input.events) {
    if (e.kind !== 'control' || e.t < windowStartS || e.t > windowEndS) continue;
    const x = (e.t - windowStartS) / windowLen;
    const touched: LaneId[] = [];
    // A Take slice is an A/B pair (ADR 0032 phase-1); C/D never appear in
    // one. Narrow the log's four-deck channel to the pair here.
    const ch: CaptureChannel | null =
      e.channel === 'A' || e.channel === 'B' ? e.channel : null;
    if (e.control === 'fader' && ch) {
      state.decks[ch].fader = e.value;
      touched.push(`fader${role(ch)}` as LaneId);
    } else if (e.control === 'crossfader' || e.control === 'crossfaderEnabled') {
      if (e.control === 'crossfader') state.crossfader = e.value;
      else state.crossfaderEnabled = e.value !== 0;
      touched.push('faderA', 'faderB');
    } else if (e.control === 'crossfaderAssignment' && ch) {
      // Mid-window side flips re-route the deck's crossfader gain (4dp 39).
      state.decks[ch].assignment = e.value < 0 ? 'left' : e.value > 0 ? 'right' : 'thru';
      touched.push(`fader${role(ch)}` as LaneId);
    } else if (e.control === 'eqLow' && ch) {
      state.decks[ch].eq.low = e.value;
      touched.push(`eqLow${role(ch)}` as LaneId);
    } else if (e.control === 'eqMid' && ch) {
      state.decks[ch].eq.mid = e.value;
      touched.push(`eqMid${role(ch)}` as LaneId);
    } else if (e.control === 'eqHigh' && ch) {
      state.decks[ch].eq.high = e.value;
      touched.push(`eqHigh${role(ch)}` as LaneId);
    } else if (e.control === 'filter' && ch) {
      state.decks[ch].filter = e.value;
      touched.push(`filter${role(ch)}` as LaneId);
    }
    for (const id of touched) push(id, x, laneValue(id));
  }

  // Detection ends at the audibility threshold, often one controller
  // sample before the fader reaches zero. Preserve a continuous close
  // in the padding. Extending only the lane keeps the commit anchor and
  // jumps unchanged (pairAuthoringTransition expands the frame).
  const tail: LanePoint[] = [];
  let last = state.decks[out].fader;
  for (const e of input.events) {
    if (e.t < windowEndS || e.t > windowEndS + DEFAULT_DETECTOR_PARAMS.padS) continue;
    if (e.kind === 'transport' && e.channel === out) {
      if (e.action === 'pause' && e.t === windowEndS) push('faderA', 1, 0);
      break;
    }
    if (e.t === windowEndS || e.kind !== 'control' || e.channel !== out || e.control !== 'fader') continue;
    if (e.value > last + SIMPLIFY_EPS) break;
    last = e.value;
    state.decks[out].fader = last;
    tail.push({ x: (e.t - windowStartS) / windowLen, y: faderY(out) });
    if (last <= VARIES_EPS) {
      for (const point of tail) push('faderA', point.x, point.y);
      break;
    }
  }

  const lanes: Lanes = {};
  for (const [id, pts] of series) {
    const simplified = simplify(pts, SIMPLIFY_EPS);
    const ys = simplified.map((p) => p.y);
    const varies = Math.max(...ys) - Math.min(...ys) > VARIES_EPS;
    const restingDefault = id.startsWith('fader') ? 1 : 0.5;
    const offDefault = Math.abs(ys[0] - restingDefault) > OFF_DEFAULT_EPS;
    if (id === 'faderB' || varies || offDefault) lanes[id] = simplified;
  }
  return lanes;
}

/** Ramer–Douglas–Peucker on function-like points (vertical distance). */
function simplify(points: LanePoint[], eps: number): LanePoint[] {
  if (points.length <= 2) return points;
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    const a = points[lo];
    const b = points[hi];
    let worst = -1;
    let worstDist = eps;
    for (let i = lo + 1; i < hi; i++) {
      const p = points[i];
      const span = b.x - a.x;
      const yOnSeg = span <= 0 ? a.y : a.y + ((p.x - a.x) / span) * (b.y - a.y);
      const d = Math.abs(p.y - yOnSeg);
      if (d > worstDist) {
        worst = i;
        worstDist = d;
      }
    }
    if (worst >= 0) {
      keep[worst] = true;
      stack.push([lo, worst], [worst, hi]);
    }
  }
  return points.filter((_, i) => keep[i]);
}
