import { useQueries } from '@tanstack/react-query'
import { useMemo } from 'react'
import { beatgridQueryOptions } from '../hooks/useBeatgridData'
import { metricLadderQueryOptions } from '../hooks/useMetricLadderData'
import { buildTrackMeter, type TrackMeter } from '../routines/routineEditorModel'
import type { Clip } from './model'

export function useMeters(clips: Clip[]) {
  const idsKey = [...new Set(clips.map((c) => c.track))].sort((a, b) => a - b).join(',')
  const ids = useMemo(() => idsKey.split(',').map(Number), [idsKey])
  const grids = useQueries({ queries: useMemo(() => ids.map(beatgridQueryOptions), [ids]) })
  const ladders = useQueries({ queries: useMemo(() => ids.map(metricLadderQueryOptions), [ids]) })
  const stamp = [...grids, ...ladders].map((q) => q.dataUpdatedAt).join(',')
  return useMemo(() => {
    const map = new Map<number, TrackMeter>()
    ids.forEach((id, i) => {
      const meter = buildTrackMeter(grids[i].data?.data ?? null, ladders[i].data ?? null)
      if (meter) map.set(id, meter)
    })
    return map
    // Query result wrappers change on every frame. Only project new data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, stamp])
}
