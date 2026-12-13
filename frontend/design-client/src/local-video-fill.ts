import { base64ToBytes } from './shared/encoding'

const maxVideoBytes = 8 * 1024 * 1024
const maxPosterLength = 12 * 1024 * 1024
const webm = 'video/webm', mp4 = 'video/mp4'
const prefixes = [`data:${webm};base64,`, `data:${mp4};base64,`]
export const LOCAL_VIDEO_ACCEPT = 'video/webm,video/mp4,.webm,.mp4'

/** MP4 brands that denote a playable video file. HEIC/HEIF, M4A audio and
 * QuickTime (`qt  `) share the `ftyp` box but are not browser-playable MP4
 * video fills and must fail closed. */
const MP4_VIDEO_BRANDS = new Set(['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'MSNV', 'M4V ', 'mmp4'])
const ascii = (bytes: Uint8Array, start: number, end: number) =>
  start >= 0 && end <= bytes.length ? String.fromCharCode(...bytes.subarray(start, end)) : ''

function container(bytes: Uint8Array) {
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    // EBML alone also identifies Matroska. Require the WebM DocType within the
    // EBML header window so MKV files cannot masquerade as video/webm.
    return ascii(bytes, 4, Math.min(bytes.length, 64)).includes('webm') ? webm : undefined
  }
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    // `ftyp` + major brand + minor version. A 9-byte payload cannot carry a
    // brand and is rejected instead of being accepted by the box type alone.
    return MP4_VIDEO_BRANDS.has(ascii(bytes, 8, 12)) ? mp4 : undefined
  }
  return undefined
}

const BASE64_BODY_RE = /^[A-Za-z0-9+/]+$/
const BASE64_PAD1_VALID = new Set('AEIMQUYcgkosw048')
const BASE64_PAD2_VALID = new Set('AQgw')

function canonicalBase64DecodedLen(payload: string): number | undefined {
  const len = payload.length
  if (len < 4 || len % 4 !== 0) return undefined
  let pad = 0
  if (payload.charCodeAt(len - 1) === 0x3d) {
    pad = payload.charCodeAt(len - 2) === 0x3d ? 2 : 1
  }
  const bodyLen = len - pad
  if (bodyLen < 2 || !BASE64_BODY_RE.test(payload.slice(0, bodyLen))) return undefined
  if (pad === 1 && !BASE64_PAD1_VALID.has(payload[len - 2])) return undefined
  if (pad === 2 && !BASE64_PAD2_VALID.has(payload[len - 3])) return undefined
  return (len / 4) * 3 - pad
}

export function isLocalVideoData(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const prefix = prefixes.find(prefix => value.startsWith(prefix))
  if (!prefix) return false
  const payload = value.slice(prefix.length)
  if (payload.length < 12 || payload.length > Math.ceil(maxVideoBytes / 3) * 4) return false
  const decodedLen = canonicalBase64DecodedLen(payload)
  if (decodedLen === undefined || decodedLen > maxVideoBytes) return false
  try {
    // Header window must include the ftyp major brand (offset 8..12) and the
    // EBML DocType text for WebM detection.
    const header = base64ToBytes(payload.slice(0, Math.min(payload.length, 88)))
    return prefix === `data:${container(header)};base64,`
  } catch { return false }
}

export function localVideoObjectUrl(data: string) {
  if (!isLocalVideoData(data)) throw new Error('无效的本地视频填充')
  const comma = data.indexOf(',')
  const bytes = base64ToBytes(data.slice(comma + 1))
  if (bytes.length > maxVideoBytes) throw new Error('视频填充超过 8 MiB')
  return URL.createObjectURL(new Blob([bytes], { type: data.slice(5, comma - ';base64'.length) }))
}

export async function readLocalVideoFill(file: File, maxPixels: number, signal: AbortSignal) {
  if (!file.size || file.size > maxVideoBytes) throw new Error('请选择不超过 8 MiB 的 WebM 或 MP4')
  const original = await file.arrayBuffer()
  const mime = container(new Uint8Array(original, 0, Math.min(original.byteLength, 64)))
  if (!mime) throw new Error('请选择有效的 WebM 或 MP4 视频')
  signal.throwIfAborted()
  const blob = new Blob([original], { type: mime })
  const url = URL.createObjectURL(blob), video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () => finish(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      const finish = (error?: unknown) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        video.onloadeddata = null
        video.onerror = null
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(() => finish(new Error('解码视频首帧超时')), 15000)
      signal.addEventListener('abort', abort, { once: true })
      video.onloadeddata = () => finish()
      video.onerror = () => finish(new Error('当前浏览器无法解码此视频'))
      video.src = url
    })
    const width = video.videoWidth, height = video.videoHeight
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > maxPixels ||
        !Number.isFinite(video.duration) || video.duration <= 0) throw new Error('视频尺寸或播放时长超出填充支持范围')
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法生成视频首帧')
    context.drawImage(video, 0, 0)
    const poster = canvas.toDataURL('image/png')
    if (!poster.startsWith('data:image/png;base64,') || poster.length > maxPosterLength)
      throw new Error('视频首帧超过 12 MiB 图片上限')
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => isLocalVideoData(reader.result) ? resolve(reader.result) : reject(new Error('无效的视频原始数据'))
      reader.onerror = () => reject(reader.error ?? new Error('无法读取视频原始数据'))
      reader.readAsDataURL(blob)
    })
    signal.throwIfAborted()
    return { video: data, image: poster, width, height }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
