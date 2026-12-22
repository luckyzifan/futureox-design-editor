import { recordLocalError } from './local-diagnostics'
import { desktopBridge } from './desktop'

let activeProgressOwner = 0
let lastProgress = -1
let lastProgressAt = 0

/** Report bounded native window progress (0..1) on Electron desktop and always
 * reset (-1) in finally — safe no-op on Web or older preloads. Consecutive
 * fine-grained reports within 1% and 100ms coalesce into one IPC/document
 * progress update while 0/1 boundaries and resets always cross. */
export function reportDesktopProgress(ratio: number): void {
  const bridge = desktopBridge()
  if (!bridge?.setProgressBar) return
  if (ratio === -1) {
    lastProgress = -1
    lastProgressAt = 0
    void bridge.setProgressBar(-1).catch(error => { recordLocalError('desktop', error) })
    return
  }
  if (!Number.isFinite(ratio)) return
  const clamped = Math.max(0, Math.min(1, ratio))
  const now = typeof performance !== 'undefined' ? performance.now() : 0
  if (clamped === lastProgress) return
  if (clamped > 0 && clamped < 1 && lastProgress >= 0 && Math.abs(clamped - lastProgress) < 0.01 && now - lastProgressAt < 100) return
  lastProgress = clamped
  lastProgressAt = now
  void bridge.setProgressBar(clamped).catch(error => { recordLocalError('desktop', error) })
}

export async function withDesktopProgress<T>(
  task: (report: (ratio: number) => void) => Promise<T>,
  initial = 0.05,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    return await task(() => {})
  }
  const owner = ++activeProgressOwner
  let released = false
  const release = () => {
    if (released) return
    released = true
    if (activeProgressOwner === owner) {
      activeProgressOwner += 1
      reportDesktopProgress(-1)
    }
  }
  const report = (ratio: number) => {
    if (released || activeProgressOwner !== owner || signal?.aborted) return
    reportDesktopProgress(ratio)
  }
  reportDesktopProgress(initial)
  signal?.addEventListener('abort', release, { once: true })
  try {
    return await task(report)
  } finally {
    signal?.removeEventListener('abort', release)
    release()
  }
}
