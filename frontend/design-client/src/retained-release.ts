import type { DesktopStatus } from './desktop-session'

/** A save or a workspace commit that is still in flight makes the session refuse
 * the release. Nothing re-runs the caller while the home stays put, so the same
 * release is tried again instead of being dropped for the rest of the stay. */
export const RETAINED_DOCUMENT_RELEASE_ATTEMPTS = 8

/** One home idle release. Answers whether the session still holds its codec
 * mirror back; the component mirror is released whenever the session is not busy. */
export function releaseRetainedHomeMemory(
  session: { status: Pick<DesktopStatus, 'busy' | 'transitioning'>; releaseRetainedDocumentMemory(): boolean } | undefined,
  releaseComponents: () => void,
): () => boolean {
  return () => {
    if (session?.status.busy || session?.status.transitioning) return false
    const released = session?.releaseRetainedDocumentMemory()
    releaseComponents()
    return released !== false
  }
}

/** Runs `release` once the caller has been idle for `delayMs`. While `release`
 * answers false the same call is tried again after another idle, `attempts`
 * times in all. Returns the function that drops whatever is still pending. */
export function scheduleRetainedRelease(
  release: () => boolean,
  {
    delayMs, attempts = RETAINED_DOCUMENT_RELEASE_ATTEMPTS, setTimer, clearTimer,
  }: {
    delayMs: number
    attempts?: number
    setTimer: (run: () => void, delayMs: number) => number
    clearTimer: (timer: number) => void
  },
): () => void {
  let timer: number | undefined, tries = 0
  const attempt = () => {
    timer = undefined
    tries++
    if (!release() && tries < attempts) timer = setTimer(attempt, delayMs)
  }
  timer = setTimer(attempt, delayMs)
  return () => {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
  }
}
