import { encodeMotionExportSync } from './motion-export-codec'
import type { MotionExportRequest } from './motion-export-codec'

export type MotionExportReply = {
  protocol: 1
  id: string
  bytes?: ArrayBuffer
  mime?: string
  ext?: string
  error?: string
}

function clearRequestFrames(request: MotionExportRequest | undefined): void {
  if (!request || typeof request !== 'object') return
  if (Array.isArray(request.pngFrames)) {
    const frames = request.pngFrames as unknown as Array<Uint8Array | undefined>
    frames.fill(undefined)
  }
  if (Array.isArray(request.rgbaFrames)) {
    const frames = request.rgbaFrames as unknown as Array<{ rgba: Uint8Array; delayMs: number } | undefined>
    frames.fill(undefined)
  }
}

self.onmessage = (event: MessageEvent<MotionExportRequest>) => {
  const request = event.data
  const id = typeof request?.id === 'string' ? request.id : ''
  try {
    if (!request || request.protocol !== 1 || !id ||
        (request.format !== 'gif' && request.format !== 'apng' && request.format !== 'zip') ||
        !Array.isArray(request.pngFrames) || typeof request.name !== 'string' ||
        !Number.isFinite(request.fps) || typeof request.repeatOnce !== 'boolean') {
      throw new Error('Invalid motion export request')
    }
    const result = encodeMotionExportSync(request, { consume: true })
    const copy = result.bytes.byteOffset === 0 && result.bytes.byteLength === result.bytes.buffer.byteLength &&
      result.bytes.buffer instanceof ArrayBuffer ? result.bytes : result.bytes.slice()
    const reply: MotionExportReply = {
      protocol: 1, id, bytes: copy.buffer as ArrayBuffer, mime: result.mime, ext: result.ext,
    }
    clearRequestFrames(request)
    self.postMessage(reply, { transfer: [copy.buffer as ArrayBuffer] })
  } catch (error) {
    clearRequestFrames(request)
    const reply: MotionExportReply = {
      protocol: 1, id, error: error instanceof Error ? error.message : String(error),
    }
    self.postMessage(reply)
  }
}
