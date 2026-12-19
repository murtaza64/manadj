// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { DraftWriter } from './DraftWriter'
import { saveDraft } from './revisions'
import type { Project } from './model'
vi.mock('./revisions', () => ({ saveDraft: vi.fn() }))
const write = vi.mocked(saveDraft)
const project = (bpm: number) => ({ clips: [], blocks: [], tempo: [[0, bpm]] }) as Project
const base = project(120),
  a = project(121),
  b = project(122)
const key = 'manaDJ:arrangement:2:set:6:1'
const status = vi.fn()
function open(draft?: Project, token?: string) {
  return new DraftWriter('set:6', 1, base, draft, token, status)
}
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  write.mockReset().mockImplementation(async (_id, _rev, _old, token) => ({ token }))
})
afterEach(() => {
  vi.useRealTimers()
})
it('resumes the database draft without resaving it and persists a reset', async () => {
  const w = open(a, 'one')
  expect(w.project).toBe(a)
  w.edit(a)
  w.flush()
  expect(write).not.toHaveBeenCalled()
  w.edit(base)
  w.flush()
  expect(write).toHaveBeenCalledWith(6, 1, 'one', expect.any(String), null)
})
it('coalesces gestures and saves a newer edit after the first acknowledgement', async () => {
  const w = open()
  let done!: (v: { token: string }) => void
  write.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve
      }),
  )
  w.edit(b)
  w.edit(a)
  await vi.advanceTimersByTimeAsync(350)
  expect(write).toHaveBeenCalledTimes(1)
  w.edit(b)
  w.flush()
  expect(open(a, write.mock.calls[0][3]).project).toEqual(b)
  done({ token: 'first' })
  await vi.advanceTimersByTimeAsync(1)
  expect(write).toHaveBeenLastCalledWith(6, 1, 'first', expect.any(String), b)
  expect(localStorage.getItem(key)).toBeNull()
})
it('keeps the local edit on failure and never applies it over a different writer', async () => {
  write.mockRejectedValueOnce(Error('offline'))
  const w = open()
  w.edit(a)
  w.flush()
  await vi.advanceTimersByTimeAsync(1)
  expect(open().project).toEqual(a)
  expect(open(b, 'other').project).toBe(b)
  expect(status).toHaveBeenLastCalledWith('Local only · offline')
})
it('moves edits during explicit save to the next revision', async () => {
  const w = open(a, 'old')
  await w.pause()
  w.edit(b)
  w.resume({ project: a, revision: 2 })
  await vi.advanceTimersByTimeAsync(350)
  expect(write).toHaveBeenCalledWith(6, 2, undefined, expect.any(String), b)
})
it('recovers a legacy draft and flushes immediately on close', () => {
  localStorage.setItem(key, JSON.stringify(a))
  const w = open()
  w.edit(w.project)
  w.flush()
  expect(write).toHaveBeenCalledWith(6, 1, undefined, expect.any(String), a)
})
