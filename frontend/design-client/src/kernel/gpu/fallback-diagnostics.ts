import { recordLocalError } from '../../local-diagnostics'

const MAX_MESSAGE_CHARS = 200
const MAX_DETAIL_CHARS = 160
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

function oneLine(value: string, max: number): string {
  return value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** One concise console line for optional-feature fallbacks. Stack traces and
 * multi-line validation payloads stay out of the terminal; the bounded local
 * diagnostic record carries the classified code and request id for tracking. */
export function optionalRenderFallbackMessage(message: string, error: unknown): string {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : ''
  const detail = oneLine((raw.split(/\r?\n/, 1)[0] ?? ''), MAX_DETAIL_CHARS)
  return `[render-fallback] ${oneLine(String(message), MAX_MESSAGE_CHARS)}${detail ? `: ${detail}` : ''}`
}

export function reportOptionalRenderFallback(message: string, error: unknown): void {
  try { recordLocalError('render', error, 'OPERATION_FAILED') } catch (failure) { void failure }
  try { console.warn(optionalRenderFallbackMessage(message, error)) } catch (failure) { void failure }
}
