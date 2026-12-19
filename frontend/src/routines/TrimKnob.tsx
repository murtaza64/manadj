import { Knob } from '../components/performance/MixerStrip';
import { trimToGain } from '../playback/mixerMath';
import { trimLaneAverage, trimForAverage } from './routineEditorModel';

export function TrimKnob({ points, duration, fallback, linear, trim, setTrim, endGesture }: {
  points: {beat: number; value: number}[];
  duration: number;
  fallback: number;
  linear: boolean;
  trim: number;
  setTrim: (value: number) => void;
  endGesture: () => void;
}) {
  const unoffsetTrimAvg = trimLaneAverage(
    points,
    duration,
    fallback,
    { linear }
  );
  const avgTrim = trimLaneAverage(points, duration, fallback, {
    linear,
    offset: trim - 0.5,
  });
  return (
    <div
      className={`rt-sp-trim${trim !== 0.5 ? ' on' : ''}`}
      title="Channel trim: the current envelope average, including your offset. Double-click removes the offset without changing the envelope."
      onPointerUp={() => endGesture()}
      onPointerCancel={() => endGesture()}
      onDoubleClick={() => endGesture()}
      onWheel={(e) => {
        e.stopPropagation();
        endGesture();
      }}
    >
      <Knob
        label={
          Math.abs(avgTrim - 0.5) < 1e-3
            ? 'TRIM'
            : `${avgTrim > 0.5 ? '+' : ''}${(
                20 * Math.log10(trimToGain(avgTrim) / trimToGain(0.5))
              ).toFixed(1)}dB`
        }
        min={0}
        max={1}
        defaultValue={unoffsetTrimAvg}
        value={avgTrim}
        onChange={(v) =>
          setTrim(
            trimForAverage(points, duration, fallback, linear, v)
          )
        }
      />
    </div>
  );
}
