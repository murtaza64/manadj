import { aContentSegments } from '../editor/mixModel';
import { outgoingAutomationStart } from '../editor/pairBounds';
import { traceDrawRuns } from '../routines/routineWaveRuns';
import { routineSlotStateAt } from './routinePlan';
import { incomingMotionSpans, type SetPlan } from './planner';

/** One linear run of audible content inside a clip (#161): between
 * these, the artifact jumps (beat jumps, stabs, loop-collapsed repeats),
 * pauses, or sits in a silent lead — rendered blank, exactly as it will
 * play. */
export interface ClipContentSegment {
  mixStart: number;
  mixEnd: number;
  trackStart: number;
  trackEnd: number;
}

export const SEGMENT_MERGE_EPS_S = 1e-6;

function pushRun(out: ClipContentSegment[], seg: ClipContentSegment): void {
  if (seg.mixEnd - seg.mixStart <= 1e-6) return;
  const prev = out[out.length - 1];
  // A continuous position is not enough: merging unequal rates moves
  // waveform features and cues away from their playback instants.
  if (
    prev &&
    Math.abs(prev.mixEnd - seg.mixStart) < 1e-6 &&
    Math.abs(prev.trackEnd - seg.trackStart) < SEGMENT_MERGE_EPS_S &&
    Math.abs(
      (prev.trackEnd - prev.trackStart) / (prev.mixEnd - prev.mixStart) -
      (seg.trackEnd - seg.trackStart) / (seg.mixEnd - seg.mixStart)
    ) < 1e-6
  ) {
    prev.mixEnd = seg.mixEnd;
    prev.trackEnd = seg.trackEnd;
    return;
  }
  out.push(seg);
}

/**
 * Per-entry audible content runs (#161): the ladder renders the audio AS
 * IT WILL PLAY — repeated sections drawn repeated, skipped audio skipped,
 * silent leads/pauses blank. Windowed entries take the transition model's
 * own piecewise walks (incoming and outgoing, jump-expanded); Routine entries
 * take their slot trace's moving runs; everything else is one linear
 * strip.
 */
export function clipContentSegments(
  plan: SetPlan,
  durOf: (trackId: number) => number
): ClipContentSegment[][] {
  return plan.entries.map((entry, i) => {
    const out: ClipContentSegment[] = [];
    const span = entry.exitMixSec - entry.entryMixSec;
    if (span <= 0) return out;

    const exitAdj = plan.adjacencies[i];
    const exitWindow = exitAdj && (exitAdj.kind === 'transition' || exitAdj.kind === 'take') &&
      exitAdj.transition.jumpsA?.length ? exitAdj : null;
    const appendTail = (mixStart: number, trackStart: number) => {
      const soloEnd = Math.min(entry.exitMixSec, exitWindow?.mixStartSec ?? entry.exitMixSec);
      pushRun(out, {
        mixStart,
        mixEnd: soloEnd,
        trackStart,
        trackEnd: exitWindow && soloEnd === exitWindow.mixStartSec
          ? exitWindow.transition.startSec : entry.exitSec,
      });
      if (!exitWindow) return;
      // The outgoing walk uses authored elapsed time, not its jumped exit position.
      const tr = exitWindow.transition;
      const rate = exitWindow.rateOutgoing;
      for (const s of aContentSegments(tr, durOf(entry.trackId))) {
        const g0 = exitWindow.mixStartSec + (s.mixStartSec - tr.startSec) / rate;
        const g1 = exitWindow.mixStartSec + (s.mixEndSec - tr.startSec) / rate;
        const start = Math.max(mixStart, exitWindow.mixStartSec, g0);
        const end = Math.min(entry.exitMixSec, g1);
        pushRun(out, {
          mixStart: start,
          mixEnd: end,
          trackStart: s.bStartSec + (start - g0) * rate,
          trackEnd: s.bStartSec + (end - g0) * rate,
        });
      }
    };

    const entryAdj = i > 0 ? plan.adjacencies[i - 1] : undefined;
    const appendIncoming = (until: number) => {
      if (!entryAdj || (entryAdj.kind !== 'transition' && entryAdj.kind !== 'take')) return false;
      for (const s of incomingMotionSpans(entryAdj, entry.rate, until)) {
        const position = (t: number) => s.trackTime + s.rate * (t - s.start) + s.acceleration * (t - s.start) ** 2 / 2;
        if (position(s.end) <= 0) continue;
        const zeroOffset = s.trackTime < 0
          ? -2 * s.trackTime / (s.rate + Math.sqrt(s.rate * s.rate - 2 * s.acceleration * s.trackTime)) : 0;
        const start = Math.max(entry.entryMixSec, s.start + zeroOffset);
        // Tempo-return curvature remains an endpoint-exact minimap chord.
        pushRun(out, {
          mixStart: start, mixEnd: s.end,
          trackStart: position(start), trackEnd: position(s.end),
        });
      }
      return true;
    };

    // Routine slot? Its trace IS the playback (runs between jumps/pauses).
    const routines = plan.routines.filter(
      (r) => i >= r.startEntryIndex && i < r.startEntryIndex + r.slots.length
    );
    // A shared track can close one routine and open the next. Walk both
    // traces, with only the intervening solo using the entry clock.
    let previous: SetPlan['routines'][number] | undefined;
    for (const routine of routines) {
      const slot = routine.slots[i - routine.startEntryIndex];
      if (!slot || slot.deck === null) continue;
      const spb = routine.secPerBeat;
      // The head can enter via a Take with seeks or a tempo return.
      // Draw that motion up to the instant the routine takes control.
      if (previous) {
        const previousEnd = previous.mixEndSec;
        pushRun(out, {
          mixStart: previousEnd,
          mixEnd: routine.mixStartSec,
          trackStart: (previousEnd - entry.mixOffsetSec) * entry.rate,
          trackEnd: (routine.mixStartSec - entry.mixOffsetSec) * entry.rate,
        });
      } else if (entry.entryMixSec < routine.mixStartSec && !appendIncoming(routine.mixStartSec)) {
        pushRun(out, {
          mixStart: entry.entryMixSec,
          mixEnd: routine.mixStartSec,
          trackStart: entry.entrySec,
          trackEnd: routineSlotStateAt(routine, slot, routine.mixStartSec).trackTime,
        });
      }
      const durationBeats = routine.playbackBounds.endBeat;
      // Replay extrapolates until another slot claims the deck, not merely
      // until this slot's last recorded motion sample (releaseMixSec).
      const nextOccupant = routine.slots.find((s) => s.slot > slot.slot && s.deck === slot.deck);
      for (const run of traceDrawRuns(slot.trace, durationBeats)) {
        if (run.held || run.ph1 <= run.ph0) continue;
        const rate = (run.ph1 - run.ph0) / ((run.b1 - run.b0) * spb);
        const start = routine.beatOriginMixSec + run.b0 * spb;
        const mixStart = Math.max(
          entry.entryMixSec, routine.mixStartSec, slot.occupyFromMixSec, start,
          start - run.ph0 / rate // silent lead ends when track time reaches zero
        );
        const mixEnd = Math.min(
          entry.exitMixSec, nextOccupant?.occupyFromMixSec ?? routine.mixEndSec, routine.mixEndSec,
          routine.beatOriginMixSec + run.b1 * spb
        );
        // Clip both axes together, including traces that started before
        // this slot's entry. The last trace point extrapolates to the end.
        pushRun(out, {
          mixStart,
          mixEnd,
          trackStart: run.ph0 + (mixStart - start) * rate,
          trackEnd: run.ph0 + (mixEnd - start) * rate,
        });
      }
      previous = routine;
    }
    if (previous) {
      const routine = previous;
      // The exit slot keeps sounding past the span end, including its outgoing jumps.
      if (entry.exitMixSec > routine.mixEndSec) {
        appendTail(routine.mixEndSec, routine.exit.trackSecAtEnd);
      }
      return out;
    }

    // Incoming trajectory through handover, return, and retained jumps.
    if (entryAdj && (entryAdj.kind === 'transition' || entryAdj.kind === 'take')) {
      const until = Math.min(entry.exitMixSec,
        exitAdj && (exitAdj.kind === 'transition' || exitAdj.kind === 'take')
          ? exitAdj.mixStartSec + (outgoingAutomationStart(exitAdj.transition) - exitAdj.transition.startSec) / exitAdj.rateOutgoing
          : Infinity);
      appendIncoming(until);
      if (entry.exitMixSec > until) {
        const last = out[out.length - 1];
        appendTail(until, last ? last.trackEnd : entry.entrySec);
      }
      if (out.length > 0) return out;
    }

    appendTail(entry.entryMixSec, entry.entrySec);
    return out;
  });
}

