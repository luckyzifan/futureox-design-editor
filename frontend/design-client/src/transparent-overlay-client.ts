import { KernelClient } from './kernel/client'

const SHARED_CLIENT_IDLE_MS = 15_000
let sharedOverlayClient: KernelClient | null = null
let sharedOverlayRetainers = 0
let sharedOverlayIdleTimer: ReturnType<typeof setTimeout> | null = null

function clearIdleDisposeTimer() {
  if (sharedOverlayIdleTimer !== null) {
    clearTimeout(sharedOverlayIdleTimer)
    sharedOverlayIdleTimer = null
  }
}

export function getSharedOverlayClient(): KernelClient {
  clearIdleDisposeTimer()
  if (sharedOverlayClient && !sharedOverlayClient.fatalError) {
    return sharedOverlayClient
  }
  sharedOverlayClient?.dispose()
  sharedOverlayClient = new KernelClient()
  return sharedOverlayClient
}

export function invalidateSharedOverlayClient(client: KernelClient): void {
  if (sharedOverlayClient !== client) return
  client.dispose()
  sharedOverlayClient = null
}

function releaseRetainer(disposeNow = false) {
  sharedOverlayRetainers = Math.max(0, sharedOverlayRetainers - 1)
  if (sharedOverlayRetainers > 0) return
  clearIdleDisposeTimer()
  if (disposeNow) {
    sharedOverlayClient?.dispose()
    sharedOverlayClient = null
    return
  }
  sharedOverlayIdleTimer = setTimeout(() => {
    sharedOverlayIdleTimer = null
    if (sharedOverlayRetainers === 0 && sharedOverlayClient) {
      sharedOverlayClient.dispose()
      sharedOverlayClient = null
    }
  }, SHARED_CLIENT_IDLE_MS)
}

/** Retain the shared overlay render worker for the lifetime of a mounted
 * `TransparentOverlay` consumer. */
export function retainSharedOverlayClient(): () => void {
  sharedOverlayRetainers += 1
  clearIdleDisposeTimer()
  let released = false
  return () => {
    if (released) return
    released = true
    releaseRetainer(false)
  }
}

/** Pre-warm and retain the shared CPU render worker when a prototype player
 * mounts in environments with Web Workers, so rounded/translucent overlays do
 * not pay a 400-600ms Worker + WASM cold start during their enter transition. */
export function warmTransparentOverlayClient(): () => void {
  if (typeof Worker === 'undefined') return () => {}
  sharedOverlayRetainers += 1
  getSharedOverlayClient()
  let released = false
  return () => {
    if (released) return
    released = true
    releaseRetainer(false)
  }
}

/** Test helper to dispose the shared warm client deterministically. */
export function resetSharedTransparentOverlayClientForTest(): void {
  clearIdleDisposeTimer()
  sharedOverlayRetainers = 0
  sharedOverlayClient?.dispose()
  sharedOverlayClient = null
}
