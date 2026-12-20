// A fallback is a continuation of the accepted ordered synchronization, not a
// replay. Bound its lifetime and keep it independent of preview cancellation.
export const documentFallbacks = new Map<number, { resolve: (fallback: { document: string; localFonts?: string }) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
export function capturedDocumentFallback(id: number): Promise<{ document: string; localFonts?: string }> {
  if (documentFallbacks.size >= 8) return Promise.reject(Error('DERIVATION_FALLBACK_BUDGET'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { documentFallbacks.delete(id); reject(Error('DERIVATION_FALLBACK_TIMEOUT')) }, 15000)
    documentFallbacks.set(id, { resolve, reject, timer })
    self.postMessage({ id, documentFallback: true })
  })
}
