import { API_BASE } from '../api/client'
import type { Project } from './model'
import type { ArrangementSource } from './open'

export type Snapshot = { revision: number; document: Project | null }
async function checked<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(API_BASE + '/sets/' + path, init)
  if (!response.ok) {
    if (response.status === 409) throw Error('Newer revision exists. Your draft is still local.')
    throw Error('Arrangement request failed (' + response.status + ')')
  }
  return response.json()
}
export function readArrangement(id: number, revision?: number) {
  return checked<Snapshot>(id + '/arrangement' + (revision ? '?revision=' + revision : ''))
}
export function saveArrangement(source: ArrangementSource, base: number, project: Project, name: string) {
  const existing = 'setId' in source
  return checked<{ set_id: number; revision: number }>(
    existing ? source.setId + '/arrangement' : 'from-session/arrangement',
    {
      method: existing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        existing
          ? { base_revision: base, document: project }
          : { name, document: { ...project, session_uuid: source.sessionUuid } },
      ),
    },
  )
}
