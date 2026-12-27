// Explicit, user-invoked image jobs. Credentials and provider transport stay in
// the host; authored layers and history remain owned by the existing Editor.
import { canonicalBase64DecodedLength } from './canonical-base64.mjs'
import { probeLocalVisionAvailability, removeBackgroundWithLocalVision, validateVisionInputImage } from './vision-bg-remove.mjs'

const ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3/images/generations'
export const SEEDREAM_MODELS = Object.freeze({
  pro: 'doubao-seedream-5-0-pro-260628',
  flash: 'doubao-seedream-5-0-flash-260915',
})
export function supportsSequentialImageGeneration(modelId) {
  return typeof modelId === 'string' && !/seedream-5-0/i.test(modelId)
}
export const MAX_GENERATE_VARIANTS = 4
export const MAX_IMAGE_BYTES = 30 * 1024 ** 2
export const MAX_TOTAL_IMAGE_BYTES = 64 * 1024 ** 2
const MAX_RESPONSE_BYTES = 96 * 1024 ** 2
const ALLOWED_RUN_KEYS = new Set(['requestId', 'mode', 'model', 'prompt', 'size', 'count', 'image', 'provider'])
const ALLOWED_PROVIDERS = new Set(['auto', 'local', 'remote'])
const DEFAULT_REMOVE_BG_PROMPT = '去除背景：分离主体与背景，输出透明前景主体层与背景层，保持原构图、颜色与细节不变。'
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const fail = (code, message, extra) => Object.assign(new Error(message), { code, ...extra })
const invalid = message => fail('DESIGN_AI_INVALID', message)
const unsupported = (feature, message) => fail('unsupported_feature', message, { feature })
const integer = value => Number.isSafeInteger(value) && value >= 0

function normalizeCount(value, decomposition) {
  if (value === undefined) return 1
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_GENERATE_VARIANTS) {
    throw invalid(`生成数量必须是 1 到 ${MAX_GENERATE_VARIANTS} 之间的整数。`)
  }
  if (decomposition && value !== 1) {
    throw invalid('分层模式仅支持单张结果（count 必须为 1）。')
  }
  return value
}

function base64Bytes(value) {
  const decodedLength = typeof value === 'string' && value.length && value.length <= Math.ceil(MAX_IMAGE_BYTES / 3) * 4
    ? canonicalBase64DecodedLength(value) : -1
  if (decodedLength < 0 || decodedLength > MAX_IMAGE_BYTES)
    throw invalid('图片编码无效或超过 30 MiB。')
  return Buffer.from(value, 'base64')
}

function inputImage(value) {
  if (typeof value === 'string' && /^data:video\//i.test(value)) {
    throw unsupported('ai_video_reference', '当前宿主不支持附带 MP4 / 视频作为 AI 视觉参考，仅支持已嵌入文档的 PNG 或 JPEG 原图。')
  }
  const match = typeof value === 'string' && /^data:image\/(png|jpeg);base64,(.*)$/.exec(value)
  if (!match) throw invalid('请选择已嵌入文档的 PNG 或 JPEG 原图。')
  const bytes = base64Bytes(match[2])
  if (match[1] === 'png' ? !bytes.subarray(0, 8).equals(PNG) : !bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    throw invalid('参考图片格式与内容不一致。')
  return value
}

function dimensions(value) {
  const match = typeof value === 'string' && /^(\d+)x(\d+)$/.exec(value)
  const width = Number(match?.[1]), height = Number(match?.[2])
  if (!integer(width) || !integer(height) || !width || !height || width * height > 36_000_000)
    throw invalid('服务返回了无效的图片尺寸。')
  return { width, height }
}

function assertPngMatches(bytes, asset) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG) || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== asset.width || bytes.readUInt32BE(20) !== asset.height) {
    throw invalid('服务返回的 PNG 内容与尺寸不一致。')
  }
}

/** Ark returns cropped PNGs: size is the asset size, bounding_box is placement
 * in the output background's coordinates. Never stretch every layer to canvas.
 * Non-decompose generation accepts a host-bounded 1..=4 variant count and
 * enforces both per-image (30 MiB) and cumulative (64 MiB) byte budgets. */
export function normalizeSeedreamResult(response, decomposition = false, requestedCount = 1) {
  const maxVariants = normalizeCount(requestedCount, decomposition)
  if (!response || !Array.isArray(response.data) || !response.data.length ||
      response.data.some(item => !item || item.error))
    throw invalid('服务没有返回完整图片结果。')
  if (!decomposition) {
    if (response.data.length > maxVariants) {
      throw invalid('服务返回的图片数量超出请求上限。')
    }
    if (response.data.length < maxVariants) {
      throw invalid(`请求生成 ${maxVariants} 张图片，但服务仅返回 ${response.data.length} 张。`)
    }
    let totalBytes = 0
    const variants = response.data.map((item, index) => {
      const asset = dimensions(item.size)
      const bytes = base64Bytes(item.b64_json)
      totalBytes += bytes.length
      if (totalBytes > MAX_TOTAL_IMAGE_BYTES) {
        throw invalid('本次生成的图片总量超过 64 MiB，请降低生成分辨率或减少生成张数。')
      }
      assertPngMatches(bytes, asset)
      const name = typeof item.name === 'string' && item.name.trim()
        ? item.name.slice(0, 200)
        : response.data.length > 1 ? `方案 ${index + 1}` : '底图'
      return {
        width: asset.width,
        height: asset.height,
        layers: [{
          name,
          zIndex: 0,
          x: 0,
          y: 0,
          width: asset.width,
          height: asset.height,
          imageWidth: asset.width,
          imageHeight: asset.height,
          uri: `data:image/png;base64,${item.b64_json}`,
        }],
      }
    })
    return { ...variants[0], variants }
  }
  if (response.data.length > 17) throw invalid('服务没有返回完整图片结果。')
  const items = response.data.map(item => ({ ...item, z_index: item.z_index }))
  if (items.some(item => !integer(item.z_index)) || new Set(items.map(item => item.z_index)).size !== items.length)
    throw invalid('服务返回的图层顺序无效。')
  items.sort((a, b) => a.z_index - b.z_index)
  if (items[0].z_index !== 0) throw invalid('分层结果缺少底图。')
  const canvas = dimensions(items[0].size)
  let totalBytes = 0
  const layers = items.map(item => {
    const asset = dimensions(item.size), bytes = base64Bytes(item.b64_json)
    totalBytes += bytes.length
    if (totalBytes > MAX_TOTAL_IMAGE_BYTES) throw invalid('本次生成的图片总量超过 64 MiB，请降低生成分辨率。')
    assertPngMatches(bytes, asset)
    let box = [0, 0, canvas.width, canvas.height]
    if (item.z_index > 0) {
      const absolute = item.bounding_box?.absolute, normalized = item.bounding_box?.normalized
      if (absolute !== undefined) box = absolute
      else if (Array.isArray(normalized) && normalized.length === 4 && normalized.every(v => integer(v) && v <= 1000))
        box = normalized.map((v, i) => v / 1000 * (i % 2 ? canvas.height : canvas.width))
      else throw invalid('分层结果缺少有效位置坐标。')
    }
    if (!Array.isArray(box) || box.length !== 4 || !box.every(v => Number.isFinite(v) && v >= 0) ||
        box[2] <= box[0] || box[3] <= box[1] || box[2] > canvas.width || box[3] > canvas.height)
      throw invalid('分层结果的位置超出画板。')
    return {
      name: typeof item.name === 'string' && item.name.trim() ? item.name.slice(0, 200) : item.z_index ? `图层 ${item.z_index}` : '底图',
      zIndex: item.z_index, x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1],
      imageWidth: asset.width, imageHeight: asset.height, uri: `data:image/png;base64,${item.b64_json}`,
    }
  })
  return { ...canvas, layers }
}

async function readJson(response, signal) {
  const reader = response.body?.getReader()
  if (!reader) throw invalid('图片服务返回了空响应。')
  const chunks = []; let bytes = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) throw invalid('本次生成结果过大，请降低生成分辨率。')
      chunks.push(Buffer.from(next.value))
    }
    signal.throwIfAborted()
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { throw invalid('图片服务返回了无效响应。') }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

export function createDesignAiHost({ fetchImpl = globalThis.fetch, env = process.env, timeoutMs = 180_000, localVision = null } = {}) {
  let sessionKey = '', active = null
  const key = () => sessionKey || env.ARK_API_KEY || ''
  const probeLocal = () => (localVision?.probe ? localVision.probe() : probeLocalVisionAvailability())
  const runLocalRemoveBg = (image, options) =>
    localVision?.removeBackground
      ? localVision.removeBackground(image, options)
      : removeBackgroundWithLocalVision(image, options)
  const errorResult = error => {
    if (error?.code === 'unsupported_feature') {
      return {
        status: 'error',
        code: 'unsupported_feature',
        ...(typeof error.feature === 'string' ? { feature: error.feature } : {}),
        message: error.message,
      }
    }
    const knownHostError =
      typeof error?.code === 'string' &&
      (error.code.startsWith('DESIGN_AI_') || error.code.startsWith('LOCAL_VISION_'))
    return {
      status: 'error',
      code: error?.code || 'DESIGN_AI_NETWORK',
      message: knownHostError ? error.message : '无法连接图片服务，请检查网络后重试。',
    }
  }
  return {
    status() {
      const local = probeLocal()
      return {
        status: 'ok',
        configured: !!key(),
        busy: !!active,
        models: SEEDREAM_MODELS,
        maxVariants: MAX_GENERATE_VARIANTS,
        localRemoveBackground: !!local?.available,
        ...(local?.available ? { localRemoveBackgroundEngine: local.engine || 'macos-vision' } : {}),
      }
    },
    configure(value) {
      if (active) return errorResult(fail('DESIGN_AI_BUSY', '请先等待或取消当前生成。'))
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        typeof value.apiKey !== 'string' ||
        value.apiKey.length > 512 ||
        /[\u0000-\u0020\u007f-\u009f]|[^\u0000-\u00ff]/.test(value.apiKey)
      )
        return errorResult(invalid('请输入有效的火山方舟 API Key。'))
      sessionKey = value.apiKey
      return this.status()
    },
    cancel(value) {
      if (active && active.id === value?.requestId) active.controller.abort()
      return { status: 'ok' }
    },
    dispose() { active?.controller.abort(); sessionKey = '' },
    async run(value) {
      if (active) return errorResult(fail('DESIGN_AI_BUSY', '已有图片任务正在进行。'))
      let job, timer
      try {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('图片任务参数无效。')
        if (value.video !== undefined || value.videoUrl !== undefined ||
            (typeof value.mediaType === 'string' && /^video\//i.test(value.mediaType)) ||
            (typeof value.image === 'string' && /^data:video\//i.test(value.image))) {
          throw unsupported('ai_video_reference', '当前宿主不支持附带 MP4 / 视频作为 AI 视觉参考，仅支持已嵌入文档的 PNG 或 JPEG 原图。')
        }
        if (value.mode === 'inpaint' || value.mode === 'object_edit' || value.mode === 'object-edit' ||
            value.mask !== undefined || value.selectionMask !== undefined || value.objectSelection !== undefined) {
          throw unsupported('ai_object_select_inpaint', '当前宿主不支持对象点选局部重绘 / 生成式填充，请使用整图修改或图层分解。')
        }
        for (const field of Object.keys(value)) {
          if (!ALLOWED_RUN_KEYS.has(field)) throw invalid(`不支持的图片任务参数：${field}。`)
        }
        const provider = value.provider === undefined ? 'auto' : value.provider
        if (typeof provider !== 'string' || !ALLOWED_PROVIDERS.has(provider)) {
          throw invalid('不支持的图片任务执行模式。')
        }
        if (typeof value.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(value.requestId) ||
            !['generate', 'decompose', 'remove-background'].includes(value.mode))
          throw invalid('图片任务参数无效。')

        if (value.mode === 'remove-background') {
          normalizeCount(value.count, true)
          if (value.model !== undefined && !Object.hasOwn(SEEDREAM_MODELS, value.model)) {
            throw invalid('图片任务参数无效。')
          }
          if (value.size !== undefined && !['1K', '1.5K', '2K'].includes(value.size)) {
            throw invalid('请选择有效分辨率。')
          }
          if (value.prompt !== undefined && (typeof value.prompt !== 'string' || value.prompt.length > 6000)) {
            throw invalid('请填写设计描述（最多 6000 字符）。')
          }
          if (!value.image) throw invalid('请先选择需要去除背景的图片。')
          const useLocal = provider === 'local' || (provider === 'auto' && !key())
          if (useLocal) {
            validateVisionInputImage(value.image)
            const local = probeLocal()
            if (!local?.available) {
              throw fail(
                'LOCAL_VISION_UNAVAILABLE',
                local?.reason || '当前系统不支持本机离线抠图。',
              )
            }
            job = { id: value.requestId, controller: new AbortController() }; active = job
            const localTimeout = Math.min(timeoutMs, 30_000)
            const out = await runLocalRemoveBg(value.image, {
              signal: job.controller.signal,
              timeoutMs: localTimeout,
            })
            job.controller.signal.throwIfAborted()
            return {
              status: 'ok',
              result: {
                width: out.width,
                height: out.height,
                layers: [{
                  name: '前景主体',
                  zIndex: 0,
                  x: 0,
                  y: 0,
                  width: out.width,
                  height: out.height,
                  imageWidth: out.width,
                  imageHeight: out.height,
                  uri: out.uri,
                }],
              },
            }
          }
          if (!key()) throw fail('DESIGN_AI_KEY', '请先连接火山方舟 API Key。')
          inputImage(value.image)
        } else {
          if (provider === 'local') throw invalid('仅去除背景模式支持本机离线执行。')
          if (!key()) throw fail('DESIGN_AI_KEY', '请先连接火山方舟 API Key。')
        }

        const isRemoveBgRemote = value.mode === 'remove-background'
        const resolvedModel = isRemoveBgRemote && value.model === undefined ? 'pro' : value.model
        const resolvedSize = isRemoveBgRemote && value.size === undefined ? '2K' : value.size
        const resolvedPrompt = isRemoveBgRemote && value.prompt === undefined ? DEFAULT_REMOVE_BG_PROMPT : value.prompt
        if (!Object.hasOwn(SEEDREAM_MODELS, resolvedModel)) throw invalid('图片任务参数无效。')
        const decomposition = value.mode === 'decompose' || isRemoveBgRemote
        const count = normalizeCount(value.count, decomposition)
        if (typeof resolvedPrompt !== 'string' || resolvedPrompt.length > 6000 || (!decomposition && !resolvedPrompt.trim()))
          throw invalid('请填写设计描述（最多 6000 字符）。')
        if (!['1K', '1.5K', '2K'].includes(resolvedSize)) throw invalid('请选择有效分辨率。')
        if (decomposition && !value.image) throw invalid('请先选择需要分层的图片。')
        const modelId = SEEDREAM_MODELS[resolvedModel]
        const useSequentialBatch = !decomposition && count > 1 && supportsSequentialImageGeneration(modelId)
        const baseBody = {
          model: modelId,
          prompt: resolvedPrompt,
          size: decomposition ? 'auto' : resolvedSize,
          response_format: 'b64_json',
          output_format: 'png',
          watermark: true,
          ...(value.image ? { image: inputImage(value.image) } : {}),
          ...(decomposition ? { layer_decomposition: true } : {}),
        }
        job = { id: value.requestId, controller: new AbortController() }; active = job
        timer = setTimeout(() => job.controller.abort(new DOMException('Timed out', 'TimeoutError')), timeoutMs)
        const sendRequest = async requestBody => {
          job.controller.signal.throwIfAborted()
          const response = await fetchImpl(ENDPOINT, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${key()}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody),
            signal: job.controller.signal,
            redirect: 'error',
          })
          if (!response.ok) {
            await response.body?.cancel()
            const message = [401, 403].includes(response.status) ? 'API Key 无效或尚未开通该模型。' :
              response.status === 429 ? '图片服务额度或并发已达上限，请稍后重试。' :
              response.status === 400 ? '图片服务拒绝了请求，请检查提示词、原图尺寸和模型权限。' : '图片服务暂时不可用，请稍后重试。'
            throw fail('DESIGN_AI_PROVIDER', message)
          }
          return readJson(response, job.controller.signal)
        }
        let result
        if (!decomposition && count > 1 && !useSequentialBatch) {
          // Seedream 5.0 Pro/Flash do not support Seedream 4.0's
          // `sequential_image_generation` fields. Run `count` bounded
          // single-image requests (max 4) and aggregate validated results.
          const collected = []
          for (let index = 0; index < count; index += 1) {
            const payload = await sendRequest(baseBody)
            if (!payload || !Array.isArray(payload.data) || payload.data.some(item => !item || item.error)) {
              throw invalid('服务没有返回完整图片结果。')
            }
            if (payload.data.length > 1) {
              throw invalid('服务返回的图片数量超出请求上限。')
            }
            if (payload.data.length === 0) break
            collected.push(payload.data[0])
          }
          result = normalizeSeedreamResult({ data: collected }, false, count)
        } else {
          const body = useSequentialBatch
            ? {
                ...baseBody,
                sequential_image_generation: 'auto',
                sequential_image_generation_options: { max_images: count },
              }
            : baseBody
          result = normalizeSeedreamResult(await sendRequest(body), decomposition, count)
        }
        job.controller.signal.throwIfAborted()
        return { status: 'ok', result }
      } catch (error) {
        if (job?.controller.signal.aborted) return job.controller.signal.reason?.name === 'TimeoutError'
          ? errorResult(fail('DESIGN_AI_TIMEOUT', '图片生成超时，服务端任务可能仍在运行；请确认后再重试。')) : { status: 'cancelled' }
        return errorResult(error)
      } finally { clearTimeout(timer); if (job && active === job) active = null }
    },
  }
}
