import { initializeKernelModule, offerKernelModuleShare } from './kernel/module'
import { renderRegionPngSync } from './kernel/bitmap-codecs'
import { KERNEL_MODULE_SHARE_COMMAND } from './kernel/module-sharing'

export type HomeArtboardPreviewRequest = {
  protocol: 1
  id: string
  documentJson: string
  requestJson: string
  memoryBytes: number
}

export type HomeArtboardPreviewReply = {
  protocol: 1
  id: string
  bytes?: ArrayBuffer
  error?: string
}

// One-shot worker per Home thumbnail: the renderer never performs synchronous
// WASM rasterization of workspace documents on the main thread.
let accepted = false
self.onmessage = async event => {
  if (event.data?.command === KERNEL_MODULE_SHARE_COMMAND) {
    offerKernelModuleShare(event.data)
    return
  }
  if (accepted) return
  accepted = true
  const request = event.data as HomeArtboardPreviewRequest
  try {
    if (request?.protocol !== 1 || typeof request.id !== 'string' ||
        typeof request.documentJson !== 'string' || typeof request.requestJson !== 'string' ||
        !Number.isSafeInteger(request.memoryBytes)) {
      throw new Error('Invalid preview request')
    }
    await initializeKernelModule(undefined, request.memoryBytes)
    const rendered = renderRegionPngSync(request.documentJson, request.requestJson)
    const copy = rendered.slice()
    const reply: HomeArtboardPreviewReply = { protocol: 1, id: request.id, bytes: copy.buffer as ArrayBuffer }
    self.postMessage(reply, { transfer: [copy.buffer as ArrayBuffer] })
  } catch (error) {
    const reply: HomeArtboardPreviewReply = {
      protocol: 1,
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    }
    self.postMessage(reply)
  }
}

// Text documents need the bundled default face in the one-shot engine realm.
// Fetch/cache it before the original handler admits and renders the request;
// non-text documents keep the shape-only path without an extra font transfer.
const handlePreviewMessage = self.onmessage
self.onmessage = async event => {
  if (event.data?.protocol === 1 && typeof event.data.documentJson === 'string' &&
      event.data.documentJson.includes('"kind":"text"') && Number.isSafeInteger(event.data.memoryBytes)) {
    try {
      const { loadKernelResources } = await import('./kernel/kernel-resources')
      await loadKernelResources(() => initializeKernelModule(undefined, event.data.memoryBytes))
    } catch {
      // The original handler owns the authoritative error reply.
    }
  }
  return handlePreviewMessage?.call(self, event)
}
