import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import { useSetPlanParts } from '../sets/useSetPlan'
import { fromSet, metadata } from './sources'
import { planEntries } from './planEntries'
import { recoverBands } from './recoverBands'
import type { Project } from './model'

type Props = { id: number; project: Project; disabled: boolean; apply: (next: Project) => void }

export function RecoverEq({ id, project, disabled, apply }: Props) {
  const { data, error } = useQuery({
    queryKey: ['arrangement-eq', id],
    queryFn: async () => {
      const set = await api.sets.get(id)
      const entries = planEntries(set)
      const tracks = await metadata(entries.map((e) => e.trackId))
      return { set, entries, tracks }
    },
    staleTime: Infinity,
    gcTime: 0,
  })
  const { plan } = useSetPlanParts(
    data?.entries,
    data?.tracks,
    data ? { policy: data.set.tempo_policy, setTempoBpm: data.set.set_tempo_bpm } : undefined,
  )
  const pinned = useMemo(() => {
    if (!data || !plan || !plan.entries.length || plan.warnings.some((w) => w.severity === 'error'))
      return null
    return fromSet(plan, data.set, data.tracks, new Map())
  }, [plan, data])
  if (error) return <small>EQ source unavailable</small>
  if (!pinned) return null
  const { count, updated } = recoverBands(project, pinned)
  if (!count) return null
  const all = recoverBands(project, pinned, true)
  if (all.count > count)
    return (
      <select
        aria-label="Restore EQ from Set pins"
        disabled={disabled}
        value=""
        onChange={(e) => apply(e.target.value === 'all' ? all.updated : updated)}
      >
        <option value="" disabled>
          Restore EQ
        </option>
        <option value="missing">Fill {count} missing lanes only</option>
        <option value="all">Restore all {all.count} lanes including edits</option>
      </select>
    )
  return (
    <button
      className="btn btn-mini"
      disabled={disabled}
      title={`Restore ${count} missing EQ lanes from Set pins. Keeps existing edits and stops playback.`}
      onClick={() => apply(updated)}
    >
      Restore missing EQ
    </button>
  )
}
