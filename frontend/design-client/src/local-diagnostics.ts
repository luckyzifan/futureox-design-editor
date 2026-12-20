import { desktopPet } from './desktop-pet'
import { browserDiagnosticAdapter, classifyDiagnostic, createDiagnosticStore, installDiagnosticHooks, isCancelledDiagnostic, type DiagnosticAdapter } from '../../design-desktop/src/diagnostic-store.mjs'

// Identical schema/UI on both hosts; Electron uses a fixed app-owned local file.
const desktop = (globalThis as typeof globalThis & {coreDesktop?:{diagnostics?:{onError?(callback:(error:unknown)=>void):()=>void; read():Promise<{ok:boolean; data?:string|null}>; write(value:string):Promise<{ok:boolean}>}}}).coreDesktop?.diagnostics
const adapter: DiagnosticAdapter = desktop ? {
  async read() { const reply = await desktop.read(); if (!reply.ok) throw new Error('Diagnostic storage unavailable'); return reply.data ?? null },
  async write(value) { if (!(await desktop.write(value)).ok) throw new Error('Diagnostic storage unavailable') },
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
  return () => { remove(); removeDesktop?.() }
}
