import { useEffect, useState } from 'react'

// One clock per visible page, never one timer per card. Re-read the wall clock
// on resume instead of replaying missed ticks after sleep or tab suspension.
export function watchTaskClock(
  tick: (now: Date) => void,
  page: EventTarget & { readonly hidden: boolean } = document,
  host: EventTarget = window,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function refresh() {
    clearTimeout(timer)
    if (page.hidden) return
    const now = new Date()
    tick(now)
    timer = setTimeout(refresh, 60_000 - now.getTime() % 60_000)
  }
  refresh()
  page.addEventListener('visibilitychange', refresh)
  host.addEventListener('pageshow', refresh)
  host.addEventListener('focus', refresh)
  return () => {
    clearTimeout(timer)
    page.removeEventListener('visibilitychange', refresh)
    host.removeEventListener('pageshow', refresh)
    host.removeEventListener('focus', refresh)
  }
}

export function useTaskClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => watchTaskClock(setNow), [])
  return now
}
