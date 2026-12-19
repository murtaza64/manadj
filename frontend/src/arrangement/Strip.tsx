import { rasterWindow } from './raster'
import { memo, useMemo, useRef, useLayoutEffect } from 'react'
import { LaneCanvas } from '../editor/LaneCanvas'
import { gridTicks, trimLaneAverage } from '../routines/routineEditorModel'
import { offsetTrim, clamp, envelope, valueAt, type Clip, type Control, type Point } from './model'

import { CONTROL_LANE_ID, drawLaneSteps, sizedCtx, STRIP_H } from '../routines/laneDrawing'
import { beatTierStyle, BEAT_TIER_DIM, WAVE_BG_COLOR } from '../theme/markers'

type View = { clip: Clip; lane: Control; px: number; start: number; end: number; color: string }

// Only rasterize the part on screen. A deck can host several different
// appearances, each with its own saved automation and source timing.
export const CompactStrip = memo(function CompactStrip({ clip, lane, px, start, end, color }: View) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { offset, width } = rasterWindow(start - clip.start, (end - start) * px, px, clip.length)
  const left = clip.start + offset
  const right = left + width / px
  useLayoutEffect(() => {
    if (!canvas.current || width <= 0) return
    const ctx = sizedCtx(canvas.current, width, STRIP_H, window.devicePixelRatio || 1)
    if (!ctx) return
    ctx.fillStyle = WAVE_BG_COLOR
    ctx.fillRect(0, 0, width, STRIP_H)
    const grid = gridTicks(left, right, px)
    for (const { beat, tier } of grid.ticks) {
      const line = beatTierStyle(tier - grid.baseTier, BEAT_TIER_DIM)
      ctx.fillStyle = 'rgba(255,255,255,' + line.alpha + ')'
      ctx.fillRect((beat - left) * px, 0, line.width, STRIP_H)
    }
    const pts = envelope(clip, lane)
    drawLaneSteps(
      ctx,
      (b) => {
        const v = valueAt(pts, b)
        if (lane === 'trim') return offsetTrim(clip, v)
        return lane === 'filter' ? 2 * v - 1 : v
      },
      !!clip[lane],
      lane,
      color,
      {
        width,
        stripH: STRIP_H,
        scrollBeat: left - clip.start,
        pxPerBeat: px,
        startBeat: 0,
        endBeat: clip.length,
        trimCenter:
          lane === 'trim'
            ? trimLaneAverage(
                pts.map(([beat, value]) => ({ beat, value })),
                clip.length,
                0.5,
                { linear: true, offset: (clip.trimKnob ?? 0.5) - 0.5 },
              )
            : undefined,
      },
    )
  }, [clip, lane, color, left, right, px, width])
  return (
    <canvas
      ref={canvas}
      style={{ position: 'absolute', left: (left - start) * px, width, height: STRIP_H }}
    />
  )
})

export const Strip = memo(function Strip({
  clip,
  lane,
  px,
  start,
  end,
  color,
  onEdit,
  selected,
  select,
}: View & {
  selected: number[]
  select: (indices: number[]) => void
  onEdit: (points: Point[], begin: boolean) => void
}) {
  const begin = useRef(true)
  const { length, start: at } = clip
  const guides = useMemo(() => {
    const grid = gridTicks(at, at + length, px)
    return grid.ticks
      .filter((t) => t.beat >= at)
      .map((t) => ({
        x: (t.beat - at) / length,
        strong: t.tier > grid.baseTier,
        tier: t.tier > grid.baseTier ? t.tier - grid.baseTier - 1 : undefined,
      }))
  }, [at, length, px])
  const points = useMemo(
    () => envelope(clip, lane).map(([b, y]) => ({ x: b / length, y })),
    [clip, lane, length],
  )
  return (
    <div
      className="rt-lanewindow"
      style={{ left: (at - start) * px, width: length * px }}
      onPointerDownCapture={() => {
        begin.current = true
      }}
      onDoubleClickCapture={() => {
        begin.current = true
      }}
    >
      <LaneCanvas
        visible
        id={CONTROL_LANE_ID[lane]}
        kind={lane === 'trim' ? 'trim' : undefined}
        color={color}
        widthPx={length * px}
        points={points}
        guides={guides}
        chopWall={0.1 / length}
        windowLeftPx={at * px}
        registerScrollDraw={(_, draw) => draw?.(start * px, end * px)}
        selected={selected}
        onSelectedChange={select}
        onChange={(next) => {
          if (!next.length) return
          onEdit(
            next.map((pt) => [clamp(pt.x, 0, 1) * length, clamp(pt.y, 0, 1)]),
            begin.current,
          )
          begin.current = false
        }}
      />
    </div>
  )
})
