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
    const result = encodeMotionExportSync(request)
    const copy = result.bytes.byteOffset === 0 && result.bytes.byteLength === result.bytes.buffer.byteLength &&
      result.bytes.buffer instanceof ArrayBuffer ? result.bytes : result.bytes.slice()
    const reply: MotionExportReply = {
      protocol: 1, id, bytes: copy.buffer as ArrayBuffer, mime: result.mime, ext: result.ext,
    }
    self.postMessage(reply, { transfer: [copy.buffer as ArrayBuffer] })
  } catch (error) {
    const reply: MotionExportReply = {
      protocol: 1, id, error: error instanceof Error ? error.message : String(error),
    }
    self.postMessage(reply)
  }
}
