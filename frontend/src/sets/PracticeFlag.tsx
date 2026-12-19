import { useSyncExternalStore } from 'react'

const changed = 'manadj:practice-flags'
function subscribe(update: () => void) {
  window.addEventListener(changed, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', update)
  }
}

// Match the Set's ordered pair, including across Take promotion and deck changes.
export function PracticeFlag({
  setId,
  a,
  b,
  toggle = false,
}: {
  setId: number
  a: number
  b: number
  toggle?: boolean
}) {
  const key = 'manaDJ:practice:' + [setId, a, b].join(':')
  const note = useSyncExternalStore(subscribe, () => window.localStorage?.getItem(key))
  if (!toggle)
    return note ? (
      <span title={note} style={{ color: '#ffd454' }}>
        ⚑{' '}
      </span>
    ) : null
  return (
    <button
      className="btn btn-mini"
      title={note ? note + ' · Click to mark done' : 'Click to mark this transition as needing work'}
      aria-pressed={!!note}
      style={{ color: note ? '#ffd454' : 'var(--green)', whiteSpace: 'nowrap' }}
      onClick={(e) => {
        e.stopPropagation()
        if (note) localStorage.removeItem(key)
        else localStorage.setItem(key, 'Revisit on decks')
        window.dispatchEvent(new Event(changed))
      }}
    >
      {note ? '⚑ Needs work' : '✓ Done'}
    </button>
  )
}
