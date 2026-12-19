import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { vectorizeTake } from '../capture/vectorize'
import { normalizePairWindow, pairAuthoringTransition, pairBounds } from '../editor/pairBounds'
import { incomingRate } from '../editor/pairSlotTranslation'
import { reconcilePairFromServer } from '../editor/pairStore'
import { trackEffectiveBpm } from '../sets/planner'
import { repointTakePinsLocal } from '../sets/setStore'
import type { Block, Project } from './model'

type Props = {
  setId: number
  project: Project
  block: Block
  rename: (name: string) => void
  promoted: (name: string) => void
}

export function TakeActions({ setId, project, block, rename, promoted }: Props) {
  const [name, edit] = useState(block.name)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const client = useQueryClient()
  const retry = useRef('')
  const title = name.trim()
  async function promote() {
    if (!title || busy) return
    wait(true)
    fail('')
    try {
      const [i, j] = block.members
      const { entries } = await api.sets.get(setId)
      const left = entries[i],
        right = entries[j]
      if (
        !left ||
        !right ||
        j !== i + 1 ||
        left.pin_kind !== 'take' ||
        !left.pin_uuid ||
        left.track_id !== project.clips.find((c) => c.id === i)?.track ||
        right.track_id !== project.clips.find((c) => c.id === j)?.track
      )
        throw Error('Take pin changed. Check the pair in the Library.')
      const take = await api.takes.get(left.pin_uuid)
      const aId = left.track_id,
        bId = right.track_id
      if (take.a_track_id !== aId || take.b_track_id !== bId || take.promoted_transition_uuid)
        throw Error('Take no longer matches this pair or was already promoted.')
      const [a, b] = await Promise.all([api.tracks.getById(aId), api.tracks.getById(bId)])
      const bpmA = trackEffectiveBpm(a),
        bpmB = trackEffectiveBpm(b)
      const seed = vectorizeTake(
        {
          events: take.events,
          windowStartS: take.window_start_s,
          windowEndS: take.window_end_s,
        },
        { bpmA, bpmB },
      )
      if (!seed) throw Error('This Take cannot be converted to a Transition.')
      const rate = incomingRate(seed.transition, bpmA, bpmB)
      const authored = pairAuthoringTransition(seed.transition, rate)
      const bounds = pairBounds(authored, { a: a.duration_secs ?? 0, b: b.duration_secs ?? 0 }, rate)
      if (!bounds.handover) throw Error('The incoming track must survive the outgoing track.')
      const data = normalizePairWindow(authored, bounds, rate)
      const uuid = (retry.current ||= crypto.randomUUID())
      const items = (await api.transitions.list())
        .filter((t) => t.a_track_id === aId && t.b_track_id === bId && t.uuid !== uuid)
        .sort((x, y) => x.position - y.position)
        .map(({ uuid, name, favorite, data }) => ({ uuid, name, favorite, data }))
      items.push({ uuid, name: title, favorite: false, data: { ...data } })
      const rows = await api.transitions.replacePair(aId, bId, items)
      reconcilePairFromServer(aId + ':' + bId, rows)
      await api.takes.setPromoted(take.uuid, uuid)
      repointTakePinsLocal(take.uuid, uuid)
      for (const key of ['takes', 'transitions', 'arrangement-eq']) {
        void client.invalidateQueries({ queryKey: [key] })
      }
      promoted(title)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Promotion failed')
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <input
        aria-label="Take name"
        value={name}
        disabled={busy}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && title && title !== block.name) rename(title)
        }}
      />
      <button
        className="btn btn-mini"
        disabled={!title || busy || title === block.name}
        title="Name this Take in the Set draft"
        onClick={() => rename(title)}
      >
        Name
      </button>
      <button
        className="btn btn-mini re-promote"
        disabled={!title || busy}
        title="Save the recorded Take as a named Transition and update all its Set pins. Local arrangement edits stay in this Set."
        onClick={() => void promote()}
      >
        {busy ? 'Promoting…' : '↑ Promote Take'}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  )
}
