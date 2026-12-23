import { initializeKernelModule, offerKernelModuleShare } from './kernel/module'
import { renderRegionPngSync } from './kernel/bitmap-codecs'
import { readKernelAsset } from './kernel/initialization'
import { KERNEL_MODULE_SHARE_COMMAND } from './kernel/module-sharing'
import { ownedTileBuffer } from './kernel/tile-readback-transfer'

export type HomeArtboardPreviewRequest = {
  protocol: 1
  id: string
  documentJson: string
  requestJson: string
  memoryBytes: number
  needsDefaultFont: boolean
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
        !Number.isSafeInteger(request.memoryBytes) || typeof request.needsDefaultFont !== 'boolean') {
      throw new Error('Invalid preview request')
    }
    const [, font] = await Promise.all([
      initializeKernelModule(undefined, request.memoryBytes),
      request.needsDefaultFont
        ? readKernelAsset('/fonts/NotoSansSC.ttf', 32 * 1024 * 1024, AbortSignal.timeout(30_000))
        : undefined,
    ])
    const rendered = renderRegionPngSync(request.documentJson, request.requestJson, font)
    // renderRegionPngSync already returns an owning full Uint8Array; transfer it
    // without a redundant slice when it owns its whole ArrayBuffer.
    const buffer = ownedTileBuffer(rendered)
    const reply: HomeArtboardPreviewReply = { protocol: 1, id: request.id, bytes: buffer }
    self.postMessage(reply, { transfer: [buffer] })
  } catch (error) {
    const reply: HomeArtboardPreviewReply = {
      protocol: 1,
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    }
    self.postMessage(reply)
  }
}
