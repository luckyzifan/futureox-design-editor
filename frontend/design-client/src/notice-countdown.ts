import { useEffect, useRef, useState } from 'react'

/** Ephemeral notice timers share one countdown so their visible progress and
 * auto-dismiss edge stay synchronized with the same clock. */
export function useNoticeCountdown(
  active: boolean,
  key: unknown,
  durationMs: number,
  onExpire: () => void,
) {
  const [remaining, setRemaining] = useState(durationMs)
  const expire = useRef(onExpire)
  expire.current = onExpire
  useEffect(() => {
    if (!active) {
      setRemaining(durationMs)
      return
    }
    const started = Date.now()
    let finished = false
    let timer = 0
    setRemaining(durationMs)
    const tick = () => {
      const left = Math.max(0, durationMs - (Date.now() - started))
      setRemaining(left)
      if (left <= 0 && !finished) {
        finished = true
        window.clearInterval(timer)
        expire.current()
      }
    }
    timer = window.setInterval(tick, 100)
    return () => window.clearInterval(timer)
  }, [active, key, durationMs])
  return remaining
}
