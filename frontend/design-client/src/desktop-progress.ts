import { desktopBridge } from './desktop'

let activeProgressOwner = 0

/** Report bounded native window progress (0..1) on Electron desktop and always
 * reset (-1) in finally — safe no-op on Web or older preloads. */
export function reportDesktopProgress(ratio: number): void {
  const bridge = desktopBridge()
  if (!bridge?.setProgressBar) return
  if (ratio === -1) {
    void bridge.setProgressBar(-1).catch(() => {})
    return
  }
  if (!Number.isFinite(ratio)) return
  const clamped = Math.max(0, Math.min(1, ratio))
  void bridge.setProgressBar(clamped).catch(() => {})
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
