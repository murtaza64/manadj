import { rasterWindow } from './raster'
import { memo, useLayoutEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import { decodeWaveformBlob } from '../waveform/blob'
import { useStyleSlot } from '../waveform/styleSlots'
import { beatTierStyle, BEAT_TIER_FULL } from '../theme/markers'
import { gridTicks } from '../routines/routineEditorModel'
import { drawMixRuns, drawHotCues } from '../routines/mixWave'
import type { Clip } from './model'
import type { HotCue } from '../types'
import { modulation } from './modulation'

export const Wave = memo(function Wave({
  c,
  offset: view,
  width: visiblePx,
  px,
  cues,
}: {
  c: Clip
  offset: number
  width: number
  px: number
  cues?: HotCue[]
}) {
  const { offset, width } = rasterWindow(view, visiblePx, px, c.length)
  const ref = useRef<HTMLCanvasElement>(null)
  const style = useStyleSlot('full')
  const { data } = useQuery({
    queryKey: ['waveform-blob', c.track],
    queryFn: async () => decodeWaveformBlob(await api.waveforms.getData(c.track)),
    staleTime: Infinity,
  })
  useLayoutEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !data) return
    const ratio = Math.min(devicePixelRatio, 2),
      waveH = 92
    canvas.width = Math.ceil(width * ratio)
    canvas.height = waveH * ratio
    ctx.scale(ratio, ratio)
    const xAt = (b: number) => (b - offset) * px,
      beatAt = (x: number) => offset + x / px
    const runs = c.runs.map(([b0, b1, ph0, ph1]) => ({ b0, b1, ph0, ph1, held: ph0 === ph1 }))
    {
      const grid = gridTicks(c.start + offset, c.start + offset + width / px, px)
      for (const { beat, tier } of grid.ticks) {
        const line = beatTierStyle(tier - grid.baseTier, BEAT_TIER_FULL)
        ctx.fillStyle = 'rgba(255,255,255,' + line.alpha + ')'
        ctx.fillRect(xAt(beat - c.start), 0, line.width, waveH)
      }
    }
    drawMixRuns(ctx, data, style.styleId, style.params, runs, (x) => modulation(c, beatAt(x)), {
      xAt,
      beatAt,
      width,
      waveH,
    })
    if (cues) drawHotCues(ctx, cues, runs, xAt, width, waveH)
  }, [c, data, cues, offset, width, px, style.styleId, style.params])
  return (
    <canvas
      ref={ref}
      style={{ position: 'absolute', left: (offset - view) * px, width, height: '100%', display: 'block' }}
    />
  )
})
