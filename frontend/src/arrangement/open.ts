export type ArrangementSource = { setId: number } | { sessionUuid: string }
export const OPEN_ARRANGEMENT = 'manadj:open-arrangement'
export function openArrangement(source: ArrangementSource) {
  window.dispatchEvent(new CustomEvent(OPEN_ARRANGEMENT, { detail: source }))
}
