import { extent, offsetTrim, type Project } from '../arrangement/model';
import {
  routineSlotStateAt,
  slotLanesAt,
  type PlannedRoutine,
  type RoutineTracePoint,
} from '../sets/routinePlan';
import type { RoutineScene } from './routineVideoScene';
import type { RenderMeters } from './routineAudioRender';

// The video scene uses a single beat clock. Keep the actual Set transport,
// deck assignments, and seek boundaries instead of planning a new Routine.
export function storyboardPlan(p: Project): PlannedRoutine {
  if (p.tempo.length !== 1)
    throw Error('Set storyboards currently require a constant master tempo.');
  const targetBpm = p.tempo[0][1],
    secPerBeat = 60 / targetBpm,
    endBeat = extent(p);
  const slots = p.clips.map((c, slot) => {
    const trace: RoutineTracePoint[] = [];
    for (const [x, z, a, h] of c.runs) {
      const prev = trace.at(-1);
      const jump = !!prev && Math.abs(prev.pos - a) > 0.001;
      if (prev && Math.abs(prev.beat - c.start - x) < 1e-6) trace.pop();
      trace.push(
        {
          beat: c.start + x,
          pos: a,
          moving: h > a,
          jump,
          ratePerBeat: (h - a) / (z - x),
        },
        {
          beat: c.start + z,
          pos: h,
          moving: false,
          jump: false,
          ratePerBeat: 0,
        },
      );
    }
    const lane = (
      key: 'fader' | 'filter' | 'trim' | 'eqLow' | 'eqMid' | 'eqHigh',
    ) =>
      (c[key] ?? []).map(([x, v]) => ({
        beat: c.start + x,
        value: key === 'trim' ? offsetTrim(c, v) : v,
      }));
    const entryMixSec = c.start * secPerBeat;
    return {
      slot,
      slotId: String(c.id),
      trackId: c.track,
      deck: c.deck,
      entryMixSec,
      occupyFromMixSec: entryMixSec,
      releaseMixSec: (c.start + c.length) * secPerBeat,
      entryTrackSec: trace[0]?.pos ?? 0,
      basePitchPercent: 100 * (targetBpm / c.bpm - 1),
      trace,
      trim: 0.5,
      jumpMixSecs: trace.filter((q) => q.jump).map((q) => q.beat * secPerBeat),
      lanes: {
        fader: lane('fader'),
        filter: lane('filter'),
        trim: lane('trim'),
        eqLow: lane('eqLow'),
        eqMid: lane('eqMid'),
        eqHigh: lane('eqHigh'),
        defaults: { fader: 0, trim: c.trimKnob ?? 0.5, eq: 0.5, filter: 0.5 },
        authored: {
          fader: true,
          filter: true,
          trim: true,
          eqLow: true,
          eqMid: true,
          eqHigh: true,
        },
      },
    };
  });
  const last = slots.reduce((a, b) =>
    a.releaseMixSec > b.releaseMixSec ? a : b,
  );
  return {
    startEntryIndex: 0,
    mixStartSec: 0,
    mixEndSec: endBeat * secPerBeat,
    beatOriginMixSec: 0,
    playbackBounds: { startBeat: 0, endBeat },
    boundsLimits: { maxStartBeat: 0, minEndBeat: endBeat },
    targetBpm,
    secPerBeat,
    slots,
    jumpMixSecs: slots.flatMap((s) => s.jumpMixSecs).sort((a, b) => a - b),
    exit: {
      slot: last.slot,
      deck: last.deck,
      trackId: last.trackId,
      trackSecAtEnd: last.trace.at(-1)?.pos ?? 0,
      pitchPercent: last.basePitchPercent,
    },
  };
}

// Scrubbing must work without decoding an hour of stereo PCM. Approximate
// preview levels from the analysed bands and the saved fader/EQ curves.
export function storyboardMeters(scene: RoutineScene): RenderMeters {
  const { routine: r } = scene,
    stepSec = 0.1,
    steps = Math.ceil(r.mixEndSec / stepSec) + 1;
  const fftSize = 128,
    sampleRate = 44100;
  const masterSpectrum = Array.from({ length: steps }, () =>
    new Float32Array(fftSize / 2).fill(-100),
  );
  const slot = r.slots.map((s) => {
    const post = new Float32Array(steps),
      low = new Float32Array(steps),
      mid = new Float32Array(steps),
      high = new Float32Array(steps);
    const w = scene.tracks.get(s.trackId)?.wave;
    for (
      let k = Math.ceil(s.entryMixSec / stepSec);
      w && k * stepSec < s.releaseMixSec;
      k++
    ) {
      const t = k * stepSec,
        st = routineSlotStateAt(r, s, t);
      if (!st.playing) continue;
      const f =
        4 * Math.floor((st.trackTime * w.header.sampleRate) / w.header.bandHop);
      const lanes = slotLanesAt(s, t / r.secPerBeat),
        gain = lanes.fader ** 2 / 255;
      low[k] = (w.bandsLo.data[f] ?? 0) * gain * lanes.eq.low;
      mid[k] = (w.bandsLo.data[f + 3] ?? 0) * gain * lanes.eq.mid;
      high[k] = (w.bandsHi.data[f + 1] ?? 0) * gain * lanes.eq.high;
      post[k] = (low[k] + mid[k] + high[k]) / 3;
      const bins = masterSpectrum[k];
      for (let i = 0; i < bins.length; i++)
        bins[i] = Math.max(
          bins[i],
          20 *
            Math.log10(0.00001 + (i < 2 ? low[k] : i < 12 ? mid[k] : high[k])) -
            25,
        );
    }
    return { post, low, mid, high };
  });
  return { slot, stepSec, steps, fftSize, sampleRate, masterSpectrum };
}
