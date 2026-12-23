import { recordLocalError } from '../../local-diagnostics'
import { gpuDiagnosticsEnabled } from '../../../../design-desktop/src/render-terminal-diagnostics.mjs'

const MAX_MESSAGE_CHARS = 200
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

function oneLine(value: string, max: number): string {
  return value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function renderDiagnosticsEnabled(): boolean {
  try {
    const host = (globalThis as typeof globalThis & { coreDesktop?: { renderDiagnostics?: unknown } }).coreDesktop
    if (host?.renderDiagnostics === true) return true
    if (typeof window !== 'undefined' &&
        (window as typeof window & { coreDesktop?: { renderDiagnostics?: unknown } }).coreDesktop?.renderDiagnostics === true) return true
    return gpuDiagnosticsEnabled()
  } catch {
    return false
  }
}

/** Content-free, bounded console line for opt-in diagnostics. Raw error text,
 * stack traces, paths, node identifiers and validation payloads never enter
 * the terminal; the local diagnostic record carries only the classified code. */
export function optionalRenderFallbackMessage(message: string, _error?: unknown): string {
  return `[render-fallback] ${oneLine(String(message), MAX_MESSAGE_CHARS)}`
}

export function reportOptionalRenderFallback(message: string, error: unknown): void {
  try { recordLocalError('render', error, 'OPERATION_FAILED') } catch (failure) { void failure }
  // Default off: only the host's explicit render-diagnostics switch enables
  // terminal output. The bounded local diagnostic store still records the
  // classified failure without document/path/error content.
  if (!renderDiagnosticsEnabled()) return
  try { console.warn(optionalRenderFallbackMessage(message)) } catch (failure) { void failure }
}
