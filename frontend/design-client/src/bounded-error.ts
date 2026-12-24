import { classifyDiagnostic } from '../../design-desktop/src/diagnostic-store.mjs'

/** Content-free client failure code. Raw error messages, stacks, paths, node
 * identifiers and payloads never enter console output or diagnostic records. */
const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/
const DEFAULT_FALLBACK = 'OPERATION_FAILED'

function boundedText(text: string, maxLength: number): string {
  const limit = Number.isSafeInteger(maxLength) && maxLength > 0 ? maxLength : 240
  if (text.length <= limit) return text
  if (limit === 1) return '…'
  let cut = text.slice(0, limit - 1)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}…`
}

export function boundedErrorCode(error: unknown, fallback = DEFAULT_FALLBACK): string {
  try {
    const classified = classifyDiagnostic(error)
    if (typeof classified === 'string' && SAFE_CODE.test(classified)) return classified
  } catch (failure) { void failure }
  return typeof fallback === 'string' && SAFE_CODE.test(fallback) ? fallback : DEFAULT_FALLBACK
}

export function boundedErrorSummary(error: unknown, fallback = DEFAULT_FALLBACK, maxLength = 240): string {
  return boundedText(boundedErrorCode(error, fallback), maxLength)
}

export type BoundedFailureReporterOptions = {
  label: string
  record?: (error: unknown) => unknown
  sink?: (line: string) => void
  windowMs?: number
  now?: () => number
  maxLength?: number
}

/** Rate-limit repeated failures per operation: one content-free code line (only
 * when an explicit sink opts console output in) and one local diagnostic record
 * per window, with a bounded suppressed count on the next emitted line. A
 * backward clock jump fails open so failures stay visible. */
export function createBoundedFailureReporter({
  label,
  record,
  sink,
  windowMs = 5000,
  now = Date.now,
  maxLength = 240,
}: BoundedFailureReporterOptions): (error: unknown) => void {
  const window = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : 5000
  let lastAt = Number.NEGATIVE_INFINITY
  let suppressed = 0
  return (error: unknown) => {
    let time
    try { time = now() } catch (failure) { void failure; time = Date.now() }
    if (!Number.isFinite(time)) time = Date.now()
    if (time >= lastAt && time - lastAt < window) {
      suppressed = Math.min(suppressed + 1, 9999)
      return
    }
    const count = suppressed
    suppressed = 0
    lastAt = time
    let requestId: unknown
    try { requestId = record?.(error) } catch (failure) { void failure }
    if (!sink) return
    const suffix = count ? ` (+${count})` : ''
    const correlation = typeof requestId === 'string' && /^diag-[a-f0-9]{16}-[0-9]{1,12}$/.test(requestId) ? ` [${requestId}]` : ''
    try { sink(`${label}: ${boundedErrorSummary(error, DEFAULT_FALLBACK, maxLength)}${suffix}${correlation}`) } catch (failure) { void failure }
  }
}
