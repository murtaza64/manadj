import { ladderBaseTier, ROUTINE_TIER_BARS } from '../routines/routineEditorModel'
import { beatTierStyle, BEAT_TIER_FULL, LADDER_GOLD_RGB } from '../theme/markers'
import type { GlobalLadder } from '../routines/routineEditorModel'
import type { PointerEventHandler } from 'react'

type Props = {
  globalMeter: GlobalLadder
  start: number
  visible: number
  px: number
  scrub: PointerEventHandler<HTMLDivElement>
}

export function BeatRuler({ globalMeter, start, visible, px, scrub }: Props) {
  const minTier = ladderBaseTier(px, ROUTINE_TIER_BARS)
  const left = (beat: number) => (beat - start) * px
  const inView = (beat: number) => beat > start && beat < start + visible
  const step = 2 ** Math.ceil(Math.log2(70 / px))
  const ticks = Array.from(
    { length: Math.ceil(visible / step) + 1 },
    (_, i) => Math.ceil(start / step) * step + i * step,
  )
  return (
    <div className="lane ruler">
      <b>BEAT</b>
      <div onPointerDown={scrub}>
        {globalMeter.marks.map((m) => {
          if (!inView(m.beatR) || (m.tier < minTier && !m.parenthetical)) return null
          const line = beatTierStyle(m.tier - (px >= 12 ? -1 : minTier), BEAT_TIER_FULL)
          return (
            <i
              key={m.beatR}
              data-meter={m.tier}
              style={{
                position: 'absolute',
                left: left(m.beatR),
                top: 0,
                height: m.tier >= 2 ? 13 : 7,
                width: line.width,
                background: m.parenthetical
                  ? 'rgb(' + LADDER_GOLD_RGB + ')'
                  : 'rgba(255,255,255,' + line.alpha + ')',
              }}
            />
          )
        })}
        {globalMeter.resets.filter(inView).map((b, i) => (
          <i
            key={i}
            title="Phrase reset"
            style={{
              position: 'absolute',
              left: left(b),
              top: 0,
              height: 32,
              borderLeft: '2px solid rgb(' + LADDER_GOLD_RGB + ')',
              color: 'rgb(' + LADDER_GOLD_RGB + ')',
            }}
          >
            ⚑
          </i>
        ))}
        {ticks.map((b) => (
          <span key={b} style={{ left: left(b), borderLeft: globalMeter.marks.length ? 'none' : undefined }}>
            {b}
          </span>
        ))}
      </div>
    </div>
  )
}
