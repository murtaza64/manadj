import {noteTime, type ClipNote} from './feedbackModel';
import type { ClipClock } from './clipClock';
/**
 * Clip editor timeline (#377 r3): the whole source on one canvas — per-deck
 * presence envelopes (post-fader level), drops, 16-bar phrase ticks of the
 * dominant track, the visualizer cues as flags, the clip's in/out handles
 * and the preview playhead. Drag a handle to trim, drag a flag to move a
 * cue, click/drag anywhere else to scrub. Wheel / pinch zooms around the
 * pointer, horizontal wheel or shift+wheel pans, double-click shows all.
 */
import { useEffect, useRef, useState } from 'react';
import type { PlannedRoutine, RoutineDeck } from '../sets/routinePlan';
import { DECK_COLORS } from '../theme/deckColors';
import { ROUTINE_ACCENT } from '../theme/routineColor';
import { CRUST, DANGER, FONT_MONO, OVERLAY0, PLAYHEAD, SUBTEXT0, SURFACE0, TEXT, VOID } from '../theme/tokens';
import { beatLabel, mixBeat, type SnapBeats } from './clipGrid';
import type { ClipMetric } from './clipMetric';
import { holdSpan, transitionBadge, type VizCue } from './clipSpec';
import { EXPORT_PRESETS } from './offlineVisualizer';
import { sceneDecks } from './routineVideoScene';

interface Props {
  routine: PlannedRoutine;
  full: { startSec: number; endSec: number };
  range: { startSec: number; endSec: number };
  clock: ClipClock;
  notes: ClipNote[];
  playing: boolean;
  metric: ClipMetric | null;
  /** Progressive render: mix second rendered so far (null = complete). */
  readyUntil?: number | null;
  /** Clip-relative cue seconds. */
  cues: VizCue[];
  /** Default crossfade length (cues without their own). */
  crossfadeSec: number;
  selectedCue: number | null;
  onSeek: (t: number) => void;
  onRange: (range: { startSec: number; endSec: number }) => void;
  snap: SnapBeats;
  onCueMove: (index: number, atSec: number, free: boolean) => void;
  onCueSelect: (index: number | null) => void;
}

const RULER_H = 36;
const FLAG_H = 26;
const LANE_H = 16;
const PAD_X = 12;
const HANDLE_HIT = 8;
const MIN_VIEW_SEC = 6;
/** Ruler step: the smallest of these leaving ≥ 60 px between labels. */
const RULER_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300];

const presetName = (id: string): string => EXPORT_PRESETS.find((p) => p.id === id)?.name ?? id;

/** Held-segment colors per transition kind. */
const HOLD_COLORS: Record<string, string> = { blackout: '#ffffff', solo: '#00e5ff', blast: '#ff00ff', vfx: '#ffea00' };

export function ClipTimeline(props: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const propsRef = useRef(props);
  useEffect(() => { propsRef.current = props; });
  const decks = sceneDecks(props.routine);
  const height = RULER_H + FLAG_H + decks.length * (LANE_H + 4) + 14;
  const dragRef = useRef<{ kind: 'in' | 'out' | 'cue' | 'seek'; cue?: number; startX?: number; at?: number } | null>(null);
  // Visible window (null = the whole source).
  const [view, setView] = useState<{ startSec: number; endSec: number } | null>(null);
  const viewRef = useRef(view);
  useEffect(() => { viewRef.current = view; });
  const clampView = (v: { startSec: number; endSec: number }, full = propsRef.current.full) => {
    const fullSpan = full.endSec - full.startSec;
    const span = Math.max(MIN_VIEW_SEC, Math.min(fullSpan, v.endSec - v.startSec));
    if (span >= fullSpan - 1e-3) return null;
    const start = Math.max(full.startSec, Math.min(full.endSec - span, v.startSec));
    return { startSec: start, endSec: start + span };
  };

  // Geometry helpers bound to the current width and view.
  const geom = (w: number) => {
    const { full } = propsRef.current;
    const v = viewRef.current ?? full;
    const span = Math.max(1, v.endSec - v.startSec);
    const xOf = (sec: number) => PAD_X + ((sec - v.startSec) / span) * (w - PAD_X * 2);
    const secOf = (x: number) => v.startSec + ((x - PAD_X) / (w - PAD_X * 2)) * span;
    return { xOf, secOf };
  };

  const needle = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([r]) => resize(r.contentRect.width));
    observer.observe(canvasRef.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let previous = props.clock.read();
    const tick = (follow = true) => {
      const t = props.clock.read();
      const v = viewRef.current;
      const wasVisible = v && previous >= v.startSec && previous <= v.endSec;
      previous = t;
      if (follow && (!propsRef.current.playing || wasVisible) && v && (t > v.endSec || t < v.startSec)) {
        const span = v.endSec - v.startSec;
        setView(clampView({startSec:t-span*.1,endSec:t+span*.9}));
      }
      if (needle.current) needle.current.style.transform = 'translateX(' + (geom(width).xOf(t)-1) + 'px)';
    };
    tick(false);
    return props.clock.subscribe(tick);
  }, [props.clock, width, view, props.full.startSec, props.full.endSec]);

  // Wheel: zoom (vertical / pinch) around the pointer, pan (horizontal / shift).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let axis: 'pan' | 'zoom' = 'pan';
    let lastWheel = -Infinity;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const width = Math.max(1, canvas.clientWidth - PAD_X * 2);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      // A trackpad swipe often ends with diagonal momentum. Keep its axis
      // until the gesture ends so a stray vertical delta cannot zoom it.
      if (e.ctrlKey || e.metaKey) axis = 'zoom';
      else if (e.shiftKey) axis = 'pan';
      else if (e.timeStamp - lastWheel > 140) axis = Math.abs(dx) > Math.abs(dy) ? 'pan' : 'zoom';
      lastWheel = e.timeStamp;
      const full = propsRef.current.full;
      const v = viewRef.current ?? full;
      const span = v.endSec - v.startSec;
      let next;
      if (axis === 'pan') {
        const delta = (e.shiftKey ? dx || dy : dx) * span / width;
        if (!delta) return;
        next = clampView({ startSec: v.startSec + delta, endSec: v.endSec + delta }, full);
      } else {
        const frac = Math.max(0, Math.min(1, (e.clientX - canvas.getBoundingClientRect().left - PAD_X) / width));
        const scale = Math.exp(dy * (e.ctrlKey || e.metaKey ? 0.01 : 0.002));
        const size = Math.max(MIN_VIEW_SEC, Math.min(full.endSec - full.startSec, span * scale));
        const startSec = v.startSec + frac * (span - size);
        next = clampView({ startSec, endSec: startSec + size }, full);
      }
      // More than one wheel event can arrive before React commits.
      viewRef.current = next;
      setView(next);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // Paint
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { routine, full, range, metric, cues, selectedCue } = props;
    const { xOf, secOf } = geom(w);
    const v = view ?? full;
    ctx.fillStyle = CRUST;
    ctx.fillRect(0, 0, w, height);
    ctx.font = `11px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    // Ruler
    ctx.fillStyle = OVERLAY0;
    const pxPerSec = (w - PAD_X * 2) / Math.max(1, v.endSec - v.startSec);
    const step = RULER_STEPS.find((x) => x * pxPerSec >= 60) ?? 600;
    const s0 = full.startSec + Math.ceil((v.startSec - full.startSec) / step) * step;
    for (let s = s0; s <= v.endSec; s += step) {
      const x = Math.round(xOf(s));
      ctx.fillRect(x, 12, 1, 6);
      const rel = s - full.startSec;
      ctx.fillText(`${Math.floor(rel / 60)}:${String(Math.round(rel % 60)).padStart(2, '0')}`, x + 3, 8);
    }
    // Deck presence lanes
    const lanesY = RULER_H + FLAG_H;
    decks.forEach((deck: RoutineDeck, di) => {
      const y = lanesY + di * (LANE_H + 4);
      ctx.fillStyle = VOID;
      ctx.fillRect(PAD_X, y, w - PAD_X * 2, LANE_H);
      ctx.fillStyle = DECK_COLORS[deck];
      for (let x = PAD_X; x < w - PAD_X; x++) {
        const sec = secOf(x);
        let lv = 0;
        routine.slots.forEach((s, i) => {
          if (s.deck !== deck || sec < s.occupyFromMixSec) return;
          lv = Math.max(lv, metric ? metric.levelAt(i, sec) : 0);
        });
        if (lv <= 0.02) continue;
        const hh = Math.max(1, lv * LANE_H);
        ctx.globalAlpha = 0.35 + 0.65 * lv;
        ctx.fillRect(x, y + (LANE_H - hh) / 2, 1, hh);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = SUBTEXT0;
      ctx.fillText(deck, 1, y + LANE_H / 2);
    });
    const lanesBottom = lanesY + decks.length * (LANE_H + 4);
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD_X - 6, 0, w - PAD_X * 2 + 12, height);
    ctx.clip();
    // One-based bars and beats share the snap origin, even after a trim.
    const beatWidth = routine.secPerBeat * pxPerSec;
    if (beatWidth > 0) {
      const stride = (minWidth: number) => 2 ** Math.max(0, Math.ceil(Math.log2(minWidth / beatWidth)));
      const tick = stride(6);
      const label = stride(62);
      const first = Math.ceil(mixBeat(routine, v.startSec) / tick) * tick;
      for (let beat = first; beat <= mixBeat(routine, v.endSec); beat += tick) {
        const x = Math.round(xOf(routine.beatOriginMixSec + beat * routine.secPerBeat));
        const major = beat % 4 === 0;
        ctx.fillStyle = major ? ROUTINE_ACCENT : SUBTEXT0;
        if (beat % label === 0) ctx.fillText(beatLabel(beat), x + 3, 26);
        ctx.fillRect(x, major ? 20 : 30, 1, major ? 16 : 6);
        ctx.globalAlpha = props.snap && beat % props.snap === 0 ? 0.32 : 0.11;
        ctx.fillRect(x, lanesY, 1, lanesBottom - lanesY);
        ctx.globalAlpha = 1;
      }
    }
    // Hypermeter: dominant 16-bar phrases (faint), drops (danger)
    for (const e of metric?.events ?? []) {
      const x = Math.round(xOf(e.t));
      if (e.drop) {
        ctx.fillStyle = DANGER;
        ctx.fillRect(x, RULER_H, 2, lanesBottom - RULER_H);
        ctx.beginPath();
        ctx.moveTo(x - 5, RULER_H);
        ctx.lineTo(x + 6, RULER_H);
        ctx.lineTo(x + 1, RULER_H + 7);
        ctx.fill();
      } else if (e.dominant && e.tier >= 4) {
        ctx.fillStyle = SURFACE0;
        ctx.fillRect(x, lanesY - 4, 1, lanesBottom - lanesY + 4);
      }
    }
    // Out-of-clip shade
    ctx.fillStyle = CRUST;
    ctx.globalAlpha = 0.7;
    ctx.fillRect(0, RULER_H, xOf(range.startSec), height - RULER_H);
    ctx.fillRect(xOf(range.endSec), RULER_H, w - xOf(range.endSec), height - RULER_H);
    ctx.globalAlpha = 1;
    // In/out handles
    for (const sec of [range.startSec, range.endSec]) {
      const x = Math.round(xOf(sec));
      ctx.fillStyle = ROUTINE_ACCENT;
      ctx.fillRect(x - 1, RULER_H, 3, height - RULER_H);
      ctx.fillRect(x - 4, height - 12, 9, 12);
    }
    // Transitions: crossfade ramps and held segments under the flags
    const segY = RULER_H + 17;
    const segH = FLAG_H - 19;
    cues.forEach((c, i) => {
      if (i === 0) return;
      const x0 = xOf(range.startSec + c.atSec);
      const tr = c.transition;
      if (!tr || tr.kind === 'crossfade') {
        const fade = tr?.durationSec ?? props.crossfadeSec;
        if (fade <= 0 || cues[i - 1]?.presetId === c.presetId) return;
        const x1 = xOf(range.startSec + c.atSec + fade);
        ctx.fillStyle = ROUTINE_ACCENT;
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.moveTo(x0, segY + segH);
        ctx.lineTo(x1, segY);
        ctx.lineTo(x1, segY + segH);
        ctx.fill();
        ctx.globalAlpha = 1;
        return;
      }
      const h = holdSpan(c);
      if (!h) return;
      const hx0 = xOf(range.startSec + h.startSec);
      const hx1 = xOf(range.startSec + h.endSec);
      const color = tr.kind === 'solo' && tr.deck ? DECK_COLORS[tr.deck] : HOLD_COLORS[tr.kind];
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(hx0, segY, Math.max(2, hx1 - hx0), segH);
      ctx.globalAlpha = 1;
      const label = transitionBadge(tr);
      if (hx1 - hx0 > ctx.measureText(label).width + 4) {
        ctx.fillStyle = CRUST;
        ctx.font = `9px ${FONT_MONO}`;
        ctx.fillText(label, hx0 + 2, segY + segH / 2);
        ctx.font = `11px ${FONT_MONO}`;
      }
    });
    // Cue flags
    cues.forEach((c, i) => {
      const x = Math.round(xOf(range.startSec + c.atSec));
      const sel = i === selectedCue;
      const impactOnly = i > 0 && cues[i - 1]?.presetId === c.presetId;
      ctx.fillStyle = sel ? TEXT : impactOnly ? OVERLAY0 : ROUTINE_ACCENT;
      ctx.fillRect(x, RULER_H + 2, 1, FLAG_H - 2 + (lanesBottom - lanesY));
      if (impactOnly && !(c.look && Object.keys(c.look).length > 0)) {
        ctx.beginPath();
        ctx.arc(x, RULER_H + 8, 3, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      const hasLook = !!c.look && Object.keys(c.look).length > 0;
      const label = `${hasLook ? '◆ ' : ''}${presetName(c.presetId)}`;
      const lw = ctx.measureText(label).width + 8;
      ctx.fillRect(x, RULER_H + 2, lw, 14);
      ctx.fillStyle = CRUST;
      ctx.fillText(label, x + 4, RULER_H + 9);
    });
    // Not yet rendered (progressive preview)
    if (props.readyUntil != null && props.readyUntil < full.endSec) {
      const rx = Math.max(PAD_X, xOf(props.readyUntil));
      ctx.fillStyle = CRUST;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(rx, RULER_H, w - rx, height - RULER_H);
      ctx.globalAlpha = 1;
      ctx.fillStyle = OVERLAY0;
      ctx.fillText('rendering…', rx + 6, RULER_H + FLAG_H + 8);
    }
    ctx.restore();
    // Zoomed: where the view sits in the source.
    if (view) {
      const span = full.endSec - full.startSec;
      const bx = PAD_X + ((view.startSec - full.startSec) / span) * (w - PAD_X * 2);
      const bw = Math.max(6, ((view.endSec - view.startSec) / span) * (w - PAD_X * 2));
      ctx.fillStyle = SURFACE0;
      ctx.fillRect(PAD_X, height - 3, w - PAD_X * 2, 3);
      ctx.fillStyle = ROUTINE_ACCENT;
      ctx.fillRect(bx, height - 3, bw, 3);
    }
  }, [width, height, view, props.routine, props.full.startSec, props.full.endSec,
    props.range.startSec, props.range.endSec, props.metric, props.cues, props.selectedCue,
    props.snap, props.crossfadeSec, props.readyUntil]);

  const hit = (x: number, y: number) => {
    const canvas = canvasRef.current!;
    const { xOf } = geom(canvas.clientWidth);
    const { range, cues } = propsRef.current;
    if (Math.abs(x - xOf(range.startSec)) <= HANDLE_HIT) return { kind: 'in' as const };
    if (Math.abs(x - xOf(range.endSec)) <= HANDLE_HIT) return { kind: 'out' as const };
    if (y >= RULER_H && y <= RULER_H + FLAG_H) {
      for (let i = cues.length - 1; i >= 0; i--) {
        const cx = xOf(range.startSec + cues[i].atSec);
        if (x >= cx - 4 && x <= cx + 60) return { kind: 'cue' as const, cue: i };
      }
    }
    return { kind: 'seek' as const };
  };

  const onPointer = (e: React.PointerEvent<HTMLCanvasElement>, phase: 'down' | 'move' | 'up') => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { secOf } = geom(canvas.clientWidth);
    const p = propsRef.current;
    const sec = Math.max(p.full.startSec, Math.min(p.full.endSec, secOf(x)));
    if (phase === 'down') {
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      const h = hit(x, y);
      dragRef.current = h.kind === 'cue'
        ? { ...h, startX: x, at: p.cues[h.cue].atSec }
        : h;
      if (h.kind === 'cue') p.onCueSelect(h.cue ?? null);
      if (h.kind === 'seek') p.onSeek(Math.max(p.range.startSec, Math.min(p.range.endSec, sec)));
      return;
    }
    if (phase === 'up') {
      dragRef.current = null;
      return;
    }
    const d = dragRef.current;
    if (!d) {
      const h = hit(x, y);
      canvas.style.cursor = h.kind === 'in' || h.kind === 'out' ? 'ew-resize' : h.kind === 'cue' ? 'grab' : 'pointer';
      return;
    }
    if (d.kind === 'in') p.onRange({ startSec: Math.min(sec, p.range.endSec - 2), endSec: p.range.endSec });
    else if (d.kind === 'out') p.onRange({ startSec: p.range.startSec, endSec: Math.max(sec, p.range.startSec + 2) });
    else if (d.kind === 'cue' && d.cue && d.at !== undefined && d.startX !== undefined) {
      // Drag by the delta, not the absolute pointer time inside the label.
      if (Math.abs(x - d.startX) >= 2 || p.cues[d.cue]?.atSec !== d.at) {
        p.onCueMove(d.cue, d.at + secOf(x) - secOf(d.startX), e.altKey);
      }
    }
    else if (d.kind === 'seek') p.onSeek(Math.max(p.range.startSec, Math.min(p.range.endSec, sec)));
  };

  const visible = view ?? props.full;
  const fraction = (sec: number) => (sec-visible.startSec)/(visible.endSec-visible.startSec);
  return (
    <div style={{position:"relative",overflow:"hidden"}}>
    <canvas
      ref={canvasRef}
      className="ce-timeline"
      tabIndex={0}
      aria-label="Scene timeline, mix time and bar.beat"
      style={{ height }}
      onPointerDown={(e) => onPointer(e, 'down')}
      onPointerMove={(e) => onPointer(e, 'move')}
      onPointerUp={(e) => onPointer(e, 'up')}
      onLostPointerCapture={() => { dragRef.current = null; }}
      onDoubleClick={() => setView(null)}
      title="Mix time · bar.beat · Alt/Option-drag for free placement · wheel / pinch: zoom · shift+wheel: pan · double-click: show all"
    />
    {props.notes.length>0 && <div className="ce-note-rail" style={{marginInline:PAD_X}}>
      {props.notes.map(n=>{
        const a=n.start.time,b=n.end.time;
        if(a<visible.startSec||a>visible.endSec||a<props.range.startSec||a>props.range.endSec)return null;
        const label=noteTime(a-props.range.startSec)+' · '+n.text;
        return <button key={n.id} title={label} aria-label={label}
          style={{left:100*fraction(a)+'%'}}
          onClick={()=>props.onSeek(a)}>
          <span style={{width:Math.abs(fraction(b)-fraction(a))*Math.max(0,width-2*PAD_X),right:b<a?'50%':undefined}}/>
        </button>
      })}
    </div>}
    <div ref={needle} style={{position:'absolute',pointerEvents:'none',top:0,left:0,height,width:2,background:PLAYHEAD}}/>
    </div>
  );
}
