import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api } from '../api/client'
import { useSetPlanParts } from '../sets/useSetPlan'
import { planEntries } from './planEntries'
import { fromSet, fromSession, metadata } from './sources'
import { Editor } from './Editor'
import { readArrangement } from './revisions'
import type { ArrangementSource } from './open'
import './style.css'

export interface Navigation {
  source: ArrangementSource
  onOpen: (next: ArrangementSource) => void
  onClose: () => void
}
function Message({ nav, text }: { nav: Navigation; text: string }) {
  return (
    <div className="studio">
      <p>
        <button onClick={nav.onClose}>‹ Back</button> {text}
      </p>
    </div>
  )
}
function Session({ uuid, nav }: { uuid: string; nav: Navigation }) {
  const { data, error } = useQuery({
    queryKey: ['import', uuid],
    queryFn: () => fromSession(uuid),
    staleTime: Infinity,
  })
  return data ? (
    <Editor initial={data} name="Session draft" nav={nav} revision={0} />
  ) : (
    <Message nav={nav} text={error?.message || 'Reading recorded deck events…'} />
  )
}
function SetView({ id, nav }: { id: number; nav: Navigation }) {
  const { data, error } = useQuery({
    queryKey: ['arrangement', id],
    refetchOnWindowFocus: false,
    refetchOnMount: 'always',
    gcTime: 0,
    queryFn: async () => {
      const [set, current] = await Promise.all([api.sets.get(id), readArrangement(id)])
      if (current.document || (current.draft && !set.entries.length)) return { set, current }
      if (!set.entries.length) throw Error('Empty Set')
      const tracks = await metadata(set.entries.map((e) => e.track_id))
      const entries = planEntries(set)
      const names = new Map((await api.routines.list()).map((r) => [r.uuid, r.name ?? '']))
      return { set, current, tracks, entries, names }
    },
  })
  const { plan } = useSetPlanParts(
    data?.entries,
    data?.tracks,
    data ? { policy: data.set.tempo_policy, setTempoBpm: data.set.set_tempo_bpm } : undefined,
  )
  const initial = useMemo(
    () =>
      data?.current.document ??
      (data?.set.entries.length === 0 ? data?.current.draft : null) ??
      (data?.tracks && plan ? fromSet(plan, data.set, data.tracks, data.names) : null),
    [data, plan],
  )
  return initial && data ? (
    <Editor
      initial={initial}
      name={data.set.name}
      nav={nav}
      revision={data.current.revision}
      draft={data.current.draft}
      draftToken={data.current.draft_token}
    />
  ) : (
    <Message nav={nav} text={error?.message || 'Preparing four decks…'} />
  )
}
export default function Source(nav: Navigation) {
  const source = nav.source
  return 'setId' in source ? (
    <SetView key={source.setId} nav={nav} id={source.setId} />
  ) : (
    <Session key={source.sessionUuid} nav={nav} uuid={source.sessionUuid} />
  )
}
