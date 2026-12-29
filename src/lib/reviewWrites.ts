// The v8 transaction is atomic, but earlier autosaves can still reach it after
// a later edit if their initial reads finish out of order. Queue by intent.
export function createReviewWrites() {
  let tail = Promise.resolve()
  return function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = tail.then(operation)
    tail = next.then(() => undefined, () => undefined)
    return next
  }
}
