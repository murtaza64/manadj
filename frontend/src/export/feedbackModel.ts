import type { VizCue } from './clipSpec';
import type { RoutineScene } from './routineVideoScene';

export type FeedbackPoint = {
  time: number; // untrimmed source second, independent of later trim edits
  clipTime: number;
  typedAt: number;
  playing: boolean;
  scene: number;
  cueSec?: number;
  preset?: string;
  tracks: string[];
};
export type ClipNote = { id: string; text: string; start: FeedbackPoint; end: FeedbackPoint };

export function feedbackPoint(
  t: number,
  clipStart: number,
  cues: VizCue[],
  scene: RoutineScene,
  playing: boolean,
): FeedbackPoint {
  const clipTime = t - clipStart;
  let i = cues.length - 1;
  while (i >= 0 && cues[i].atSec > clipTime + 0.001) i--;
  const cue = cues[i];
  const tracks = scene.routine.slots.flatMap((s, index) => {
    if (
      !s.deck ||
      t < s.entryMixSec ||
      t >= s.releaseMixSec ||
      (scene.metric?.levelAt(index, t) ?? 1) < 0.015
    )
      return [];
    return [s.deck + ' · ' + (scene.tracks.get(s.trackId)?.title ?? s.trackId)];
  });
  return {
    time: t,
    clipTime,
    typedAt: Date.now(),
    playing,
    scene: i + 1,
    cueSec: cue?.atSec,
    preset: cue?.presetId,
    tracks,
  };
}
export function typeFeedback(prev: ClipNote | null, text: string, at: FeedbackPoint): ClipNote | null {
  if (!text) return null;
  return { id: prev?.id ?? crypto.randomUUID(), text, start: prev?.start ?? at, end: at };
}
export function readNotes(prefix: string) {
  const notes: ClipNote[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) {
      const n = readNote(key);
      if (n) notes.push(n);
    }
  }
  return notes.sort((a, b) => a.start.time - b.start.time || a.start.typedAt - b.start.typedAt);
}
export function readNote(key: string): ClipNote | null {
  try {
    const n = JSON.parse(localStorage.getItem(key) ?? 'null');
    const validPoint = (p: FeedbackPoint) =>
      Number.isFinite(p?.time) &&
      Number.isInteger(p.scene) &&
      Array.isArray(p.tracks) &&
      p.tracks.every((track) => typeof track === 'string');
    return typeof n?.id === 'string' && typeof n.text === 'string' && validPoint(n.start) && validPoint(n.end)
      ? n
      : null;
  } catch {
    return null;
  }
}
export function noteTime(t: number) {
  const ds = Math.round(Math.abs(t) * 10);
  return (
    (t < 0 ? '−' : '') +
    Math.floor(ds / 600) +
    ':' +
    String(Math.floor(ds / 10) % 60).padStart(2, '0') +
    '.' +
    (ds % 10)
  );
}
