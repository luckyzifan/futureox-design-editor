/**
 * Explicit fail-closed structured diagnostics for out-of-scope AI capabilities.
 *
 * Host policy owns capability admission; unsupported video references and
 * object-selection local inpainting always fail closed with structured codes
 * instead of silently dropping attachments or guessing edits.
 */

export type DesignAiUnsupportedFeature =
  | 'ai_video_reference'
  | 'ai_object_select_inpaint'

export interface UnsupportedFeatureDiagnostic {
  readonly code: 'unsupported_feature'
  readonly feature: DesignAiUnsupportedFeature
  readonly supportedFormats: readonly string[]
  readonly message: string
  readonly messageEn: string
}

export const MAX_IMAGE_ATTACHMENTS = 4
export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024
const SUPPORTED_IMAGE_MIME_RE = /^image\/(png|jpeg|webp|gif)$/i
const SUPPORTED_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i
const VIDEO_MIME_RE = /^video\//i
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|mkv|avi)$/i

export function isVideoReferenceFile(file: { type?: string; name?: string }): boolean {
  const mime = typeof file.type === 'string' ? file.type.trim() : ''
  const name = typeof file.name === 'string' ? file.name.trim() : ''
  return VIDEO_MIME_RE.test(mime) || VIDEO_EXT_RE.test(name)
}

export function isSupportedImageAttachmentFile(file: { type?: string; name?: string }): boolean {
  const mime = typeof file.type === 'string' ? file.type.trim() : ''
  if (mime) return SUPPORTED_IMAGE_MIME_RE.test(mime)
  const name = typeof file.name === 'string' ? file.name.trim() : ''
  return SUPPORTED_IMAGE_EXT_RE.test(name)
}

/** Bound image references before FileReader reads them into memory. Returns the
 * accepted files plus explicit counts so callers can report rejected input. */
export function selectImageAttachmentFiles<T extends { size: number }>(files: readonly T[], existing: number) {
  const room = Math.max(0, MAX_IMAGE_ATTACHMENTS - existing)
  const sized = files.filter(file => file.size <= MAX_IMAGE_ATTACHMENT_BYTES)
  const accepted = sized.slice(0, room)
  return { accepted, tooLarge: files.length - sized.length, overflow: sized.length - accepted.length }
}

export function imageAttachmentLimitNotice(locale: 'zh-CN' | 'en', tooLarge: number, overflow: number): string {
  const parts: string[] = []
  if (tooLarge > 0) {
    if (locale === 'en') parts.push(`Image attachments must be ${MAX_IMAGE_ATTACHMENT_BYTES / (1024 * 1024)} MiB or smaller; oversized files were not added.`)
    else parts.push(`图片附件不能超过 ${MAX_IMAGE_ATTACHMENT_BYTES / (1024 * 1024)} MiB，超大的文件未添加。`)
  }
  if (overflow > 0) {
    if (locale === 'en') parts.push(`Up to ${MAX_IMAGE_ATTACHMENTS} image attachments are supported; extra images were not added.`)
    else parts.push(`最多可附带 ${MAX_IMAGE_ATTACHMENTS} 张图片附件，超出的图片未添加。`)
  }
  return parts.join(' ')
}

export function imageAttachmentReadError(locale: 'zh-CN' | 'en'): string {
  if (locale === 'en') return 'Could not read the image attachment.'
  return '无法读取图片附件。'
}

export function createUnsupportedFeatureDiagnostic(
  feature: DesignAiUnsupportedFeature,
): UnsupportedFeatureDiagnostic {
  if (feature === 'ai_video_reference') {
    return Object.freeze({
      code: 'unsupported_feature',
      feature: 'ai_video_reference',
      supportedFormats: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
      message:
        '当前宿主不支持附带 MP4 / 视频作为视觉参考（unsupported_feature: ai_video_reference）。目前支持最多 4 张静态图片附件（PNG / JPEG / WebP / GIF）。',
      messageEn:
        'MP4/video visual references are not supported by this host (unsupported_feature: ai_video_reference). Up to 4 static image attachments (PNG, JPEG, WebP, GIF) are supported.',
    })
  }
  return Object.freeze({
    code: 'unsupported_feature',
    feature: 'ai_object_select_inpaint',
    supportedFormats: Object.freeze(['generate', 'decompose', 'edit']),
    message:
      '当前宿主不支持擦除对象 / 对象点选局部重绘 / 生成式填充（unsupported_feature: ai_object_select_inpaint）。请使用整图生成、整图修改、分离主体（Isolate object）或图层分解；精确导出与软件参考渲染基线不受影响。',
    messageEn:
      'Object erase / object-selection local inpainting / generative fill is not supported by this host (unsupported_feature: ai_object_select_inpaint). Use whole-image generation, whole-image edit, Isolate object, or layer decomposition; exact export and software reference rendering baselines remain unaffected.',
  })
}
