import type { VizImpact } from './clipMetric';
import './impactStrip.css';

const symbols = {
  none: <><circle r="9"/><path d="M-6 6 6-6"/></>,
  flash: <path fill="currentColor" stroke="none" d="M0-13 2-4 8-8 4-2 14 0 4 2 8 8 2 4 0 13-2 4-8 8-4 2-14 0-4-2-8-8-2-4Z"/>,
  zoom: <><path d="M-4-10H-10V-4M4-10H10V-4M10 4V10H4M-10 4V10H-4"/><rect x="-4" y="-4" width="8" height="8"/></>,
  shockwave: <><circle r="11" opacity=".45"/><circle r="7"/><circle r="2" fill="currentColor"/></>,
  strobe: <path d="M-13 5H-9V-6H-6V5H-2V-6H1V5H5V-6H8V5H13"/>,
};

export function ImpactStrip({ value, onChange }: { value: VizImpact; onChange: (id: VizImpact) => void }) {
  return <div className="impact-strip" role="group" aria-label="Impact">
    {(Object.keys(symbols) as VizImpact[]).map(id => <button key={id} type="button" aria-pressed={value === id}
      data-effect={id} onClick={() => onChange(id)} title={id === 'shockwave' ? 'Shockwave · expanding ring' : id}>
      <svg viewBox="-16 -16 32 32" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <g>{symbols[id]}</g>
      </svg>{id === 'shockwave' ? 'Ring' : id[0].toUpperCase() + id.slice(1)}
    </button>)}
  </div>;
}
