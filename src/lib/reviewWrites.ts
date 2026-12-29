// The v8 transaction is atomic, but earlier autosaves can still reach it after
// a later edit if their initial reads finish out of order. Queue by intent.
export function createReviewWrites(page?: EventTarget) {
  let tail = Promise.resolve()
  let pending = 0
  // Ask the browser to warn only while a write is actually pending. Mobile
  // browsers can still terminate a page, so the archive also has a restore UI.
  const warn = (event: Event) => event.preventDefault()
  const settled = () => {
    if (--pending === 0) page?.removeEventListener('beforeunload', warn)
  }
  return function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    if (++pending === 1) page?.addEventListener('beforeunload', warn)
    const next = tail.then(operation)
    tail = next.then(settled, settled)
    return next
  }
}
