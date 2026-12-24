import { desktopPet } from './desktop-pet'
import { desktopBridge, type DesktopBridge } from './desktop'
import { createBoundedFailureReporter } from './bounded-error'
import { browserDiagnosticAdapter, classifyDiagnostic, createDiagnosticStore, installDiagnosticHooks, isCancelledDiagnostic, type DiagnosticAdapter } from '../../design-desktop/src/diagnostic-store.mjs'

// Identical schema/UI on both hosts; Electron uses a fixed app-owned local file.
const desktop: DesktopBridge['diagnostics'] | undefined = (typeof window === 'undefined' ? undefined : desktopBridge()?.diagnostics)
  ?? (globalThis as typeof globalThis & { coreDesktop?: { diagnostics?: DesktopBridge['diagnostics'] } }).coreDesktop?.diagnostics
const adapter: DiagnosticAdapter = desktop ? {
  async read() { const reply = await desktop.read(); if (!reply.ok) throw new Error('Diagnostic storage unavailable'); return reply.data ?? null },
  async write(value) {
    const reply = await desktop.write(value)
    if (!reply.ok) {
      const code = reply.error?.code === 'BUSY' ? 'BUSY' : 'STORAGE_ERROR'
      throw Object.assign(new Error('Diagnostic storage unavailable'), { code })
    }
  },
} : browserDiagnosticAdapter(() => localStorage)
export const localDiagnostics = createDiagnosticStore({adapter})
// React error boundaries and host callbacks can report the same Error instance
// through both paths. Weak identity keeps one diagnostic row and remains GC-safe.
const reportedErrors = new WeakSet<object>()
export function recordLocalError(component:string, error:unknown, fallback = 'OPERATION_FAILED') {
  if (isCancelledDiagnostic(error)) return undefined
  if (typeof error === 'object' && error !== null) {
    if (reportedErrors.has(error)) return undefined
    reportedErrors.add(error)
  }
  desktopPet.event('error')
  const classified = classifyDiagnostic(error)
  return localDiagnostics.record({component, code:classified === 'OPERATION_FAILED' ? fallback : classified})
}
export function startLocalDiagnostics() {
  const remove = installDiagnosticHooks(window, localDiagnostics)
  const removeDesktop = desktop?.onError?.(error => recordLocalError('desktop', error))
  const removeHostRecord = desktop?.onRecord?.(row => { localDiagnostics.record(row as Parameters<typeof localDiagnostics.record>[0]) })
  return () => { remove(); removeDesktop?.(); removeHostRecord?.() }
}

// Shared bounded reporters for startup and background failures: one concise
// console line per window and one deduplicated local diagnostic record.
export const reportStartupPreviewReadError = createBoundedFailureReporter({
  label: '[startup-preview] 读取预览失败',
  record: error => recordLocalError('storage', error, 'STORAGE_ERROR'),
})
export const reportStartupPreviewSaveError = createBoundedFailureReporter({
  label: '[startup-preview] 保存预览失败',
  record: error => recordLocalError('storage', error, 'STORAGE_ERROR'),
})
export const reportAutomationBootstrapFailure = createBoundedFailureReporter({
  label: 'Local automation bootstrap failed',
  record: error => recordLocalError('automation', error, 'OPERATION_FAILED'),
})
export const reportEditingHistoryWarmFailure = createBoundedFailureReporter({
  label: '[editing-history] 预热未完成',
  record: error => recordLocalError('workspace', error, 'OPERATION_FAILED'),
})
