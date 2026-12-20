import type { Project } from './model'
import { saveDraft } from './revisions'

// Keep just the newest edit while a full document is in flight. The recovery
// copy can match either side of a PUT interrupted by closing the window.
export class DraftWriter {
  private timer?: ReturnType<typeof setTimeout>
  private active?: Promise<void>
  private sending?: string
  private latest: Project
  private durable: Project
  private paused = false
  private stored?: string
  private conflict = false

  private source: string
  private revision: number
  private base: Project
  public token: string | undefined
  private status: (s: string) => void

  constructor(
    source: string,
    revision: number,
    base: Project,
    draft: Project | null | undefined,
    token: string | undefined,
    status: (s: string) => void,
  ) {
    this.source = source
    this.revision = revision
    this.base = base
    this.token = token
    this.status = status
    this.latest = this.durable = draft ?? base
    try {
      const raw = localStorage.getItem(this.key)
      if (!raw) return
      const data = JSON.parse(raw)
      // Hot reload or quit can interrupt the acknowledgement after a commit.
      if (draft && JSON.stringify(data.project ?? data) === JSON.stringify(draft)) {
        this.stored = raw
        return
      }
      // Older local-only drafts were raw Projects.
      if (data?.clips && !token) this.latest = data
      else if (data?.project?.clips && (data.token === token || (token && data.sending === token)))
        this.latest = data.reset ? base : data.project
      else {
        this.conflict = true
        return
      }
      this.stored = raw
    } catch {
      this.conflict = true
    }
  }
  private get key() {
    return 'manaDJ:arrangement:2:' + this.source + ':' + this.revision
  }
  get project() {
    return this.latest
  }
  private clear() {
    try {
      if (this.stored && localStorage.getItem(this.key) === this.stored) localStorage.removeItem(this.key)
      this.stored = undefined
    } catch {
      /* DB write succeeded */
    }
  }
  private cache() {
    try {
      const value = JSON.stringify({
        project: this.latest,
        reset: this.latest === this.base,
        token: this.token,
        sending: this.sending,
      })
      localStorage.setItem(this.key, value)
      this.stored = value
      return true
    } catch {
      return false
    }
  }
  edit(project: Project) {
    this.latest = project
    clearTimeout(this.timer)
    if (this.conflict) {
      if (project === this.durable) {
        this.status('Older local draft conflicts with database')
        return
      }
      try {
        const previous = localStorage.getItem(this.key)
        if (previous) localStorage.setItem(this.key + ':conflict:' + Date.now(), previous)
      } catch {
        /* Still attempt the database write if browser storage is unavailable. */
      }
      this.conflict = false
    }
    if (this.active || this.paused) return
    if (project === this.durable) {
      this.clear()
      this.status(project === this.base ? '' : 'Draft saved to database')
      return
    }
    this.status('Saving…')
    this.timer = setTimeout(() => this.flush(), 350)
  }
  flush() {
    clearTimeout(this.timer)
    if (this.conflict) return
    if (this.active || this.paused) {
      this.cache()
      return
    }
    if (this.latest === this.durable) return
    if (this.source.startsWith('session:')) {
      this.status(this.cache() ? 'Local Session draft' : 'Storage full · unsaved')
      return
    }
    const project = this.latest
    const next = crypto.randomUUID()
    this.sending = next
    this.cache()
    this.active = saveDraft(
      Number(this.source.slice(4)),
      this.revision,
      this.token,
      next,
      project === this.base ? null : project,
    ).then(
      ({ token }) => {
        this.token = token
        this.durable = project
        this.sending = undefined
        this.active = undefined
        if (this.latest === project) {
          this.clear()
          this.status(project === this.base ? '' : 'Draft saved to database')
        } else this.flush()
      },
      (err: Error) => {
        this.active = undefined
        const local = this.cache()
        this.status((local ? 'Local only' : 'Unsaved') + ' · ' + err.message)
      },
    )
  }
  async drain() {
    this.flush()
    while (this.active) await this.active
    if (this.conflict || this.latest !== this.durable)
      throw Error('Draft not synced. Check the database connection before switching editors.')
  }
  async pause() {
    this.paused = true
    clearTimeout(this.timer)
    if (!this.conflict) this.cache()
    await this.active
  }
  resume(checkpoint?: { revision: number; project: Project; previous?: Project }) {
    this.paused = false
    if (checkpoint) {
      this.clear()
      this.revision = checkpoint.revision
      if (this.latest === checkpoint.previous) this.latest = checkpoint.project
      this.base = this.durable = checkpoint.project
      this.token = undefined
      this.conflict = false
    }
    this.edit(this.latest)
  }
}
