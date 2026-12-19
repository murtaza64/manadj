import type { SlotLadderMarks } from '../routines/routineEditorModel'
import { beatTierStyle, LADDER_GOLD_RGB, type BeatTierTable } from '../theme/markers'

export function drawGrid(
  ctx: CanvasRenderingContext2D,
  grid: SlotLadderMarks,
  xAt: (setBeat: number) => number,
  height: number,
  style: BeatTierTable,
) {
  for (const { beatR, tier, parenthetical } of grid.marks) {
    const line = beatTierStyle(tier - grid.baseTier, style)
    ctx.fillStyle = parenthetical ? `rgb(${LADDER_GOLD_RGB})` : `rgba(255,255,255,${line.alpha})`
    ctx.fillRect(xAt(beatR), 0, line.width, height)
  }
}
