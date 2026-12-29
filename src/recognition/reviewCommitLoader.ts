type ReviewCommit = typeof import('./reviewCommit')

// A failed preload must leave drafts in the inbox. The panel boundary
// can reload the app if the browser also cached a module fetch failure.
export function createReviewCommitLoader(load: () => Promise<ReviewCommit> = () => import('./reviewCommit')) {
  let pending: Promise<ReviewCommit | null> | undefined
  return () => pending ??= load().catch(() => {
    pending = undefined
    return null
  })
}
