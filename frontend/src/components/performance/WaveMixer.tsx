import type { CSSProperties } from 'react';
import type { AutomationChannelValues } from '../../playback/mixer';
import { useStyleSlot } from '../../waveform/styleSlots';
import { knobAppearance } from './knobAppearance';

/** Port: desktop counterpart of Android ReplayDecks.MiniMixer.
 * Read-only so waveform scrubbing and deck drops pass straight through. */
export function WaveMixer({ strip, trim }: { strip: AutomationChannelValues; trim: number }) {
  const waveform = useStyleSlot('full');
  const knobs = [
    ['TRM', 'trim', strip.trim ?? trim],
    ['HI', 'eqHigh', strip.eq.high],
    ['MID', 'eqMid', strip.eq.mid],
    ['LOW', 'eqLow', strip.eq.low],
    ['FLT', 'filter', (strip.filter + 1) / 2],
  ] as const;
  return (
    <div className="wave-mixer" aria-hidden="true">
      {knobs.map(([label, control, value]) => {
        const dial = knobAppearance(control, value, null, waveform);
        return (
          <span key={control} data-learn={control} style={dial.style as CSSProperties}>
            <i style={{ backgroundImage: dial.arcBackground }}>
              <b style={{ transform: `rotate(${dial.angle}deg)` }} />
            </i>
            {label}
          </span>
        );
      })}
      <div data-learn="fader" className="wave-mixer-fader">
        <b style={{ bottom: `${strip.fader * 100}%` }} />
      </div>
    </div>
  );
}
