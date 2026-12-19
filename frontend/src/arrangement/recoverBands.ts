import type { Project } from './model'

export function recoverBands(project: Project, pinned: Project, replace = false) {
  const byId = new Map(pinned.clips.map((c) => [c.id, c]))
  let count = 0
  const clips = project.clips.map((c) => {
    // Match appearances, not deck or track alone. Automation beats are
    // clip-local, so moving a clip in the draft doesn't shift its EQ.
    const source = byId.get(c.id)
    if (!source || source.track !== c.track) return c
    // Earlier imports stretched a shared routine exit over a silent tail.
    // Its original local EQ still fits when both fades end before that tail.
    if (Math.abs(source.length - c.length) > 1e-5) {
      const silentTail =
        c.length > source.length &&
        c.fader.at(-1)?.[1] === 0 &&
        c.fader.at(-1)![0] <= source.length &&
        source.fader.at(-1)?.[1] === 0 &&
        c.runs[0]?.[2] === source.runs[0]?.[2]
      if (!silentTail) return c
    }
    let next = c
    for (const key of ['eqLow', 'eqMid', 'eqHigh'] as const) {
      const curve = source[key]
      if ((!replace && c[key]?.length) || !curve?.length) continue
      next = { ...next, [key]: curve }
      count++
    }
    return next
  })
  return { count, updated: count ? { ...project, clips } : project }
}
