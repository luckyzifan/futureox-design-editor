// Host-owned, pure-local image segmentation (Sketch Remove Background).
// Capability and budgets come only from this trusted host module; renderer
// input can never select external providers or widen limits.
import { canonicalBase64DecodedLength } from './canonical-base64.mjs'
import { probeLocalVisionAvailability, removeBackgroundWithLocalVision } from './vision-bg-remove.mjs'

const MAX_ACTIVE_REQUESTS = 4
const MAX_IMAGE_DATA_URL_LENGTH = 32 * 1024 * 1024
const REQUEST_ID = /^[a-zA-Z0-9_-]{1,80}$/
const ALLOWED_RASTER_DATA_URL_PREFIX = /^data:image\/(?:png|jpeg|webp|heic|heif);base64,/
const ALLOWED_OUTPUT_PNG_PREFIX = 'data:image/png;base64,'
const ALLOWED_MODES = new Set(['people', 'object'])
const ALLOWED_REQUEST_KEYS = new Set(['requestId', 'mode', 'image'])
const ALLOWED_CANCEL_KEYS = new Set(['requestId'])


function requestError(code, message) {
  return { status: 'error', code, message }
}

function validRecord(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.keys(value).every(key => allowed.has(key))
}

function validRasterDataUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_IMAGE_DATA_URL_LENGTH) return false
  const match = ALLOWED_RASTER_DATA_URL_PREFIX.exec(value)
  if (!match) return false
  const payload = value.slice(match[0].length)
  return payload.length > 0 && canonicalBase64DecodedLength(payload) > 0
}

function validOutputPngDataUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_IMAGE_DATA_URL_LENGTH) return false
  if (!value.startsWith(ALLOWED_OUTPUT_PNG_PREFIX)) return false
  const payload = value.slice(ALLOWED_OUTPUT_PNG_PREFIX.length)
  return payload.length > 0 && canonicalBase64DecodedLength(payload) > 0
}

export function createImageSegmentationHost({
  probe = () => probeLocalVisionAvailability(),
  removeBackground = removeBackgroundWithLocalVision,
  timeoutMs = 30_000,
} = {}) {
  const active = new Map()
  let disposed = false

  return {
    status() {
      if (disposed) {
        return { status: 'ok', available: false, reason: '本机离线抠图宿主已释放。' }
      }
      const local = probe()
      if (!local?.available) {
        return {
          status: 'ok',
          available: false,
          ...(typeof local?.reason === 'string' ? { reason: local.reason } : {}),
        }
      }
      return {
        status: 'ok',
        available: true,
        provider: local.engine || 'macos-vision',
        modes: ['people', 'object'],
      }
    },

    async removeBackground(value) {
      if (disposed) {
        return requestError('LOCAL_VISION_UNAVAILABLE', '本机离线抠图宿主已释放。')
      }
      if (!validRecord(value, ALLOWED_REQUEST_KEYS) ||
          typeof value.requestId !== 'string' || !REQUEST_ID.test(value.requestId) ||
          !ALLOWED_MODES.has(value.mode) ||
          !validRasterDataUrl(value.image)) {
        return requestError('DESIGN_AI_INVALID', '背景移除请求参数无效。')
      }
      if (active.has(value.requestId)) {
        return requestError('IMAGE_SEGMENTATION_BUSY', '相同请求正在处理。')
      }
      if (active.size >= MAX_ACTIVE_REQUESTS) {
        return requestError('IMAGE_SEGMENTATION_BUSY', '同时进行的背景移除任务过多。')
      }
      const local = probe()
      if (!local?.available) {
        return requestError(
          'LOCAL_VISION_UNAVAILABLE',
          typeof local?.reason === 'string' ? local.reason : '本机离线抠图不可用。',
        )
      }
      const controller = new AbortController()
      active.set(value.requestId, controller)
      try {
        const out = await removeBackground(value.image, {
          mode: value.mode,
          signal: controller.signal,
          timeoutMs,
        })
        if (disposed || controller.signal.aborted) return { status: 'cancelled' }
        if (!validOutputPngDataUrl(out?.uri)) {
          return requestError('LOCAL_VISION_FAILED', '本机 Vision 未输出有效结果。')
        }
        return { status: 'ok', image: out.uri }
      } catch (error) {
        if (disposed || controller.signal.aborted || error?.name === 'AbortError') return { status: 'cancelled' }
        const code = typeof error?.code === 'string' &&
          (error.code.startsWith('LOCAL_VISION_') || error.code === 'DESIGN_AI_INVALID')
          ? error.code
          : 'LOCAL_VISION_FAILED'
        return requestError(
          code,
          code === 'LOCAL_VISION_FAILED'
            ? '本机 Vision 抠图执行失败，原图未改动。'
            : (typeof error?.message === 'string' ? error.message : '本机离线抠图失败。'),
        )
      } finally {
        if (active.get(value.requestId) === controller) active.delete(value.requestId)
      }
    },

    cancel(value) {
      if (!validRecord(value, ALLOWED_CANCEL_KEYS) ||
          typeof value.requestId !== 'string' || !REQUEST_ID.test(value.requestId)) {
        return requestError('DESIGN_AI_INVALID', '取消请求参数无效。')
      }
      active.get(value.requestId)?.abort()
      return { status: 'ok' }
    },

    dispose() {
      disposed = true
      for (const controller of active.values()) controller.abort()
      active.clear()
    },
  }
}

