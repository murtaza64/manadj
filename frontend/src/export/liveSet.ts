import { DraftWriter } from '../arrangement/DraftWriter'
import { linkedBoard, type LinkedBoard } from '../arrangement/linkedBoard'
import { readArrangement } from '../arrangement/revisions'
import type { Project } from '../arrangement/model'
import type { ClipSpec } from './clipSpec'
import type { ClipNote } from './feedbackModel'

export async function loadLiveSet(id: number, status: (message: string) => void) {
  const { revision, document, draft, draft_token } = await readArrangement(id)
  if (!document) throw Error('Save the first Set version before opening its storyboard.')
  const writer = new DraftWriter('set:' + id, revision, document, draft, draft_token, status)
  const project = writer.project
  const board = linkedBoard(id, revision, document, project, 'live')
  return new LiveSet(project, writer, board)
}
export class LiveSet {
  readonly project: Project
  readonly writer: DraftWriter
  board: LinkedBoard
  constructor(project: Project, writer: DraftWriter, board: LinkedBoard) {
    this.project = project
    this.writer = writer
    this.board = board
  }
  edit(spec: ClipSpec, notes: ClipNote[]) {
    if (spec === this.board.spec && notes === this.board.notes) return
    this.board = { ...this.board, spec, notes }
    this.writer.edit({ ...this.project, storyboard: this.board })
  }
}
