import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ImpactStrip } from './ImpactStrip';
import { LookControls, type LookSection } from './LookControls';
import type { ClipLook, VizCue } from './clipSpec';
import './sceneLayers.css';

interface Props {
  index: number;
  cue: VizCue;
  look: ClipLook;
  prior: ClipLook;
  end: number;
  beat: number;
  patch: (patch: Partial<VizCue>) => void;
  change: (patch: Partial<ClipLook>) => void;
  clear: (keys: (keyof ClipLook)[]) => void;
  seek: (time: number) => void;
  visualizer: ReactNode;
  transition: ReactNode;
  titleCard: ReactNode;
  actions: ReactNode;
}

const layers = ['Impact', 'Transition', 'Visualizer', 'Waveforms', 'Overlays', 'Lighting', 'Changes'] as const;
type Layer = typeof layers[number];
type Field = keyof ClipLook;
const fieldNames: Partial<Record<Field, string>> = {
  showTitles: 'Track names', showKnobs: 'Mixer', showTicker: 'Action pills', showCues: 'Cue flags',
  showGrid: 'Beat grid', showHeader: 'Top bar', showFxPanel: 'FX strip', hudModule: 'DJ readout',
  vizOpacity: 'Visualizer opacity', vizDim: 'Darken', waveZoomSec: 'Wave span', infoShade: 'Info scrim',
  beatPulse: 'Zoom pulse', hudAmount: 'Control pulse', hudSource: 'Pulse source',
};
function pretty(key: Field, v: ClipLook[Field]) {
  if (typeof v === 'boolean') return v ? 'On' : 'Off';
  if (typeof v === 'number') return key === 'waveZoomSec' ? v + ' s' : Math.round(v * 100) + '%';
  return v || '—';
}

export function SceneLayers({ index, cue, look, prior, end, beat, patch, change, clear, seek,
  visualizer, transition, titleCard, actions }: Props) {
  const [layer, setLayer] = useState<Layer>('Impact');
  const [includeSame, setIncludeSame] = useState(false);
  const frame = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);

  function jump(name: Layer) {
    const pane = list.current;
    const target = pane?.querySelector<HTMLElement>(`[data-layer="${name}"]`);
    if (pane && target) pane.scrollTop = target.offsetTop;
  }

  useLayoutEffect(() => {
    const pane = list.current!;
    const sections = Array.from(pane.querySelectorAll<HTMLElement>('[data-layer]'));
    const follow = () => {
      const current = sections.filter(section => section.offsetTop <= pane.scrollTop + 4).at(-1);
      setLayer((current?.dataset.layer as Layer) ?? 'Impact');
    };
    const observer = new ResizeObserver(follow);
    sections.forEach(section => observer.observe(section));
    pane.addEventListener('scroll', follow);
    return () => {
      observer.disconnect();
      pane.removeEventListener('scroll', follow);
    };
  }, []);

  useLayoutEffect(() => {
    const rail = nav.current!;
    const active = rail.querySelector<HTMLElement>('[aria-current]');
    if (!active) return;
    const top = active.offsetTop;
    const bottom = top + active.offsetHeight;
    if (top < rail.scrollTop) rail.scrollTop = top;
    else if (bottom > rail.scrollTop + rail.clientHeight) rail.scrollTop = bottom - rail.clientHeight;
  }, [layer]);
  const keys = Object.keys(cue.look ?? {}) as Field[];
  const changed = keys.filter(k => prior[k] !== look[k]);
  const impact = cue.impact ?? 'none';
  const summary: Record<Layer, string> = {
    Impact: impact === 'shockwave' ? 'Ring' : impact,
    Transition: cue.transition?.kind ?? 'Crossfade',
    Visualizer: Math.round(look.vizOpacity * 100) + '% opacity',
    Waveforms: look.wavePalette,
    Overlays: look.showTitles ? 'Titles on' : 'Titles off',
    Lighting: Math.round(look.glow * 100) + '% glow',
    Changes: String(changed.length),
  };

  // A silent audition yields to manual seeking, transport and scene navigation.
  useEffect(() => {
    const cancel = () => cancelAnimationFrame(frame.current);
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', cancel, true);
    return () => {
      cancel();
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', cancel, true);
    };
  }, [index]);
  function audition(lead = 0) {
    cancelAnimationFrame(frame.current);
    const start = performance.now();
    const from = Math.max(0, cue.atSec - lead);
    const finish = Math.min(end - 0.01, cue.atSec + 1.2);
    const tick = (now: number) => {
      const t = from + Math.max(0, now - start) / 1000;
      seek(Math.min(t, finish));
      if (t < finish) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }
  const controls = (...sections: LookSection[]) => (
    <LookControls sections={sections} look={look} onChange={change} overrides={cue.look ?? {}} onClear={clear} />
  );
  const visible = includeSame ? keys : changed;
  return <div className="scene-layers">
    <nav ref={nav} aria-label="Scene layers">
      {layers.map(name => <button key={name} aria-current={name === layer ? 'location' : undefined} onClick={() => jump(name)}>
        {name}<small>{summary[name]}</small>
      </button>)}
    </nav>
    <div className="layer-list" ref={list}>
      <section data-layer="Impact" aria-label="Impact">
        <div className="layer-title">Impact on cue
          <button disabled={impact === 'none'} onClick={() => audition()}>↻ Replay hit</button>
        </div>
        <ImpactStrip value={impact} onChange={value => { patch({ impact: value }); audition(); }} />
        {impact !== 'none' && <>
          <div className="layer-strength">
            <label>Strength<input type="range" min={0} max={1} step={0.01} value={look.impactStrength}
              onChange={e => change({ impactStrength: Number(e.target.value) })} />
              <output>{Math.round(look.impactStrength * 100)}%</output>
            </label>
            {keys.includes('impactStrength') && <button onClick={() => clear(['impactStrength'])}>Inherit</button>}
          </div>
          <small>The effect plays once. Strength carries forward until changed.</small>
        </>}
      </section>
      <section data-layer="Transition" aria-label="Transition">
        <div className="layer-title">Transition<button onClick={() => audition(4 * beat)}>▶ From one bar before</button></div>
        {transition}
      </section>
      <section data-layer="Visualizer" aria-label="Visualizer">
        {visualizer}
        <details><summary>Apply a look across layers</summary>{controls('Styles')}</details>
      </section>
      <section data-layer="Waveforms" aria-label="Waveforms">
        {controls('Decks')}
        {controls('Waveform')}
      </section>
      <section data-layer="Overlays" aria-label="Overlays">
        {controls('Overlays')}
        <details><summary>Title card timing</summary>{titleCard}</details>
        <details><summary>Typography &amp; controls</summary>{controls('Type & controls', 'Text')}</details>
      </section>
      <section data-layer="Lighting" aria-label="Lighting">
        {controls('Light')}
        <details><summary>Motion &amp; beat response</summary>{controls('Motion')}</details>
      </section>
      <section data-layer="Changes" aria-label="Changes">
        <div className="layer-title">Look changes</div>
        <small>These settings carry forward until changed. ↶ restores the {index ? 'previous scene’s' : 'base'} value.</small>
        {keys.length > changed.length && <label className="ce-check">
          <input type="checkbox" checked={includeSame} onChange={e => setIncludeSame(e.target.checked)} />
          Include {keys.length - changed.length} unchanged
        </label>}
        {!visible.length && <p>No look differences.</p>}
        {visible.map(k => <div className="layer-diff" key={k}>
          <span>{fieldNames[k] ?? k.replace(/[A-Z]/g, v => ' ' + v.toLowerCase())}</span>
          <small>{pretty(k, prior[k])} → {pretty(k, look[k])}</small>
          <button title={'Inherit ' + k} onClick={() => clear([k])}>↶</button>
        </div>)}
        {actions}
      </section>
    </div>
  </div>;
}
