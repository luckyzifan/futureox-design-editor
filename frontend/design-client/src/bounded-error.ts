/** Content-free console summaries for client failures. The original Error stays
 * available to local diagnostics; console output is one bounded line without
 * stacks, control/bidi characters, or host-looking absolute paths. */
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const HOST_PATH = /(?:[A-Za-z]:[\\/]|\/(?:Users|home|private|var|tmp|opt|etc|usr)\/)[^\s"'`<>()]+/g
const DEFAULT_FALLBACK = '操作失败'

function safeMessage(error: unknown): string {
  try {
    if (typeof error === 'string') return error
    if (error instanceof Error) return typeof error.message === 'string' ? error.message : ''
    if (error && typeof error === 'object') {
      const descriptor = Object.getOwnPropertyDescriptor(error, 'message')
      if (descriptor && typeof descriptor.value === 'string') return descriptor.value
    }
  } catch (failure) { void failure }
  return ''
}

function boundedText(text: string, maxLength: number): string {
  const limit = Number.isSafeInteger(maxLength) && maxLength > 0 ? maxLength : 240
  if (text.length <= limit) return text
  if (limit === 1) return '…'
  let cut = text.slice(0, limit - 1)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}…`
}

export function boundedErrorSummary(error: unknown, fallback = DEFAULT_FALLBACK, maxLength = 240): string {
  let text = safeMessage(error)
  try {
    text = text
      .replace(UNSAFE_CHARACTERS, ' ')
      .replace(HOST_PATH, '<path>')
      .replace(/\s+/g, ' ')
      .trim()
  } catch (failure) { void failure; text = '' }
  if (!text) text = fallback
  return boundedText(text, maxLength)
}

export type BoundedFailureReporterOptions = {
  label: string
  record?: (error: unknown) => unknown
  sink?: (line: string) => void
  windowMs?: number
  now?: () => number
  maxLength?: number
}

/** Rate-limit repeated failures per operation: one concise console line and one
 * local diagnostic record per window, with a bounded suppressed count on the
 * next emitted line. A backward clock jump fails open so failures stay visible. */
export function createBoundedFailureReporter({
  label,
  record,
  sink = line => console.warn(line),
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
    const suffix = count ? ` (+${count})` : ''
    const correlation = typeof requestId === 'string' && /^diag-[a-f0-9]{16}-[0-9]{1,12}$/.test(requestId) ? ` [${requestId}]` : ''
    try { sink(`${label}: ${boundedErrorSummary(error, DEFAULT_FALLBACK, maxLength)}${suffix}${correlation}`) } catch (failure) { void failure }
  }
}
