/**
 * Bounded, pure-local prompt attachments for the design assistant.
 *
 * Images keep the historical 4-file / 10 MiB admission boundary. Local PDFs,
 * Markdown/text/JSON/source files, and bounded video keyframes / audio
 * transcripts extend the prompt context without any network dependency.
 * Everything here is host-safe: bytes stay in the renderer, extracted text is
 * size-bounded, and unsupported/malformed files fail closed with structured
 * codes instead of being silently dropped.
 */
import { Inflate, Unzlib } from 'fflate'
import type { ToolExecutionImage } from './mcp-tool-bridge'
import { truncateText } from './text-bounds'

export type PromptAttachmentKind = 'image' | 'pdf' | 'text' | 'json' | 'code' | 'video' | 'audio'

export type PromptAttachmentErrorCode =
  | 'unsupported_attachment'
  | 'attachment_too_large'
  | 'attachment_limit'
  | 'attachment_read_failed'
  | 'attachment_binary_text'
  | 'attachment_pdf_invalid'
  | 'attachment_pdf_encrypted'
  | 'attachment_pdf_no_text'
  | 'video_extraction_unavailable'
  | 'video_extraction_failed'
  | 'audio_transcription_unavailable'
  | 'audio_transcription_failed'

export class PromptAttachmentError extends Error {
  readonly code: PromptAttachmentErrorCode
  constructor(code: PromptAttachmentErrorCode, message: string) {
    super(message)
    this.name = 'PromptAttachmentError'
    this.code = code
  }
}

export const MAX_IMAGE_ATTACHMENTS = 4
export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_DOCUMENT_ATTACHMENTS = 6
export const MAX_TEXT_ATTACHMENT_BYTES = 2 * 1024 * 1024
export const MAX_PDF_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_MEDIA_ATTACHMENTS = 2
export const MAX_VIDEO_ATTACHMENT_BYTES = 64 * 1024 * 1024
export const MAX_AUDIO_ATTACHMENT_BYTES = 32 * 1024 * 1024
export const MAX_PROMPT_ATTACHMENTS = 10
export const MAX_TEXT_ATTACHMENT_CHARS = 60_000
export const MAX_PDF_TEXT_CHARS = 60_000
export const MAX_VIDEO_FRAMES = 4
export const MAX_VIDEO_DURATION_SEC = 120
export const MAX_VIDEO_FRAME_WIDTH = 640
export const MAX_VIDEO_FRAME_HEIGHT = 480
export const MAX_AUDIO_TRANSCRIPT_CHARS = 40_000
export const MAX_ATTACHMENT_CONTEXT_CHARS = 80_000
const MAX_PDF_STREAMS = 256
const MAX_PDF_STREAM_BYTES = 2 * 1024 * 1024
const MAX_PDF_RAW_BYTES = 24 * 1024 * 1024

export type AttachmentCounts = {
  total: number
  images: number
  documents: number
  media: number
  visualSlots?: number
}

/** Side-channel map attaching exact visual slot counts (images + video keyframes)
 * to `countPromptAttachments()` results without adding enumerable keys. */
const COUNTS_VISUAL_SLOTS = new WeakMap<AttachmentCounts, number>()

export type PromptVideoFrame = {
  timestampSec: number
  dataUrl: string
}

export type PromptAttachmentBase = {
  id: string
  name: string
  mimeType: string
  bytes: number
  kind: PromptAttachmentKind
  createdAt: number
}

export type PromptImageAttachment = PromptAttachmentBase & {
  kind: 'image'
  data: string
}

export type PromptDocumentAttachment = PromptAttachmentBase & {
  kind: 'pdf' | 'text' | 'json' | 'code'
  text: string
  truncated: boolean
  pageCount?: number
  warning?: string
}

export type PromptVideoAttachment = PromptAttachmentBase & {
  kind: 'video'
  durationSec: number
  frames: PromptVideoFrame[]
  trimmed: boolean
  transcript?: string
  transcriptStatus?: 'transcribed' | 'unavailable'
}

export type PromptAudioAttachment = PromptAttachmentBase & {
  kind: 'audio'
  durationSec?: number
  transcript: string
  transcriptStatus: 'transcribed' | 'unavailable'
}

export type PromptAttachment =
  | PromptImageAttachment
  | PromptDocumentAttachment
  | PromptVideoAttachment
  | PromptAudioAttachment

export type PromptAttachmentMeta = {
  id: string
  name: string
  kind: PromptAttachmentKind
  label: string
  detail: string
  bytes: number
}

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'
export const PROMPT_ATTACHMENT_ACCEPT = [
  IMAGE_ACCEPT,
  'application/pdf,.pdf',
  '.md,.markdown,.txt,.json,.csv,.tsv,.js,.jsx,.ts,.tsx,.mjs,.cjs,.css,.scss,.less,.html,.htm,.vue,.svelte,.py,.rs,.go,.java,.kt,.swift,.xml,.yaml,.yml,.toml,.graphql,.sql,.sh',
  'video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm,.m4v',
  'audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/flac,audio/aac,.mp3,.wav,.m4a,.ogg,.oga,.flac,.aac,.opus',
].join(',')

const IMAGE_MIME_RE = /^image\/(png|jpeg|webp|gif)$/i
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i
const PDF_EXT_RE = /\.pdf$/i
const VIDEO_MIME_RE = /^video\/(mp4|webm|quicktime|x-m4v|m4v)$/i
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v)$/i
const AUDIO_MIME_RE = /^audio\/(mpeg|mp3|wav|x-wav|wave|mp4|x-m4a|m4a|ogg|oga|flac|aac|opus)$/i
const AUDIO_EXT_RE = /\.(mp3|wav|m4a|aac|ogg|oga|flac|opus)$/i
const JSON_MIME_RE = /^application\/(json|[^;]+\+json)$/i
const JSON_EXT_RE = /\.(json|jsonc)$/i
const TEXT_MIME_RE = /^text\/(plain|markdown|csv|tab-separated-values|xml|yaml|yml|x-yaml)$/i
const CODE_EXT_RE = /\.(md|markdown|txt|csv|tsv|js|jsx|ts|tsx|mjs|cjs|css|scss|less|html|htm|vue|svelte|py|rs|go|java|kt|swift|xml|yaml|yml|toml|graphql|sql|sh)$/i
const TEXT_MIME_HINT_RE = /^text\/(?!html)/i
const CODE_MIME_RE = /^(application|text)\/(javascript|typescript|x-typescript|ecmascript|x-javascript|jsx|x-python|python|x-sh|x-shellscript|xml|yaml|toml|sql|graphql)$/i

function cleanName(name: string): string {
  return String(name || 'attachment')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim()
    .slice(0, 180) || 'attachment'
}

export function classifyPromptAttachmentFile(file: { type?: string; name?: string }): PromptAttachmentKind | 'unsupported' {
  const mime = typeof file.type === 'string' ? file.type.trim() : ''
  const name = typeof file.name === 'string' ? file.name.trim() : ''
  if (mime ? IMAGE_MIME_RE.test(mime) : IMAGE_EXT_RE.test(name)) return 'image'
  if (mime === 'application/pdf' || PDF_EXT_RE.test(name)) return 'pdf'
  if (VIDEO_MIME_RE.test(mime) || VIDEO_EXT_RE.test(name)) return 'video'
  if (AUDIO_MIME_RE.test(mime) || AUDIO_EXT_RE.test(name)) return 'audio'
  if (JSON_MIME_RE.test(mime) || JSON_EXT_RE.test(name)) return 'json'
  if (CODE_EXT_RE.test(name)) return /\.(md|markdown|txt|csv|tsv)$/i.test(name) ? 'text' : 'code'
  if (CODE_MIME_RE.test(mime)) return 'code'
  if (TEXT_MIME_HINT_RE.test(mime) || TEXT_MIME_RE.test(mime)) return 'text'
  return 'unsupported'
}

export function isDocumentPromptAttachment(attachment: PromptAttachment): attachment is PromptDocumentAttachment {
  return attachment.kind === 'pdf' || attachment.kind === 'text' || attachment.kind === 'json' || attachment.kind === 'code'
}

export function countPromptAttachments(attachments: readonly PromptAttachment[]): AttachmentCounts {
  let images = 0
  let documents = 0
  let media = 0
  for (const attachment of attachments) {
    if (attachment.kind === 'image') images += 1
    else if (attachment.kind === 'video' || attachment.kind === 'audio') media += 1
    else documents += 1
  }
  const counts: AttachmentCounts = { total: attachments.length, images, documents, media }
  COUNTS_VISUAL_SLOTS.set(counts, countVisualAttachmentSlots(attachments))
  return counts
}

/** Visual-channel slots used by images and extracted video keyframes (max 4). */
export function countVisualAttachmentSlots(attachments: readonly PromptAttachment[]): number {
  let slots = 0
  for (const attachment of attachments) {
    if (attachment.kind === 'image') slots += 1
    else if (attachment.kind === 'video') slots += attachment.frames.length
  }
  return slots
}

export function promptAttachmentByteLimit(kind: PromptAttachmentKind): number {
  if (kind === 'image') return MAX_IMAGE_ATTACHMENT_BYTES
  if (kind === 'pdf') return MAX_PDF_ATTACHMENT_BYTES
  if (kind === 'video') return MAX_VIDEO_ATTACHMENT_BYTES
  if (kind === 'audio') return MAX_AUDIO_ATTACHMENT_BYTES
  return MAX_TEXT_ATTACHMENT_BYTES
}

export type AttachmentAdmission =
  | { ok: true }
  | { ok: false; reason: 'unsupported' | 'too_large' | 'overflow' }

export function admitPromptAttachment(
  kind: PromptAttachmentKind | 'unsupported',
  size: number,
  existing: AttachmentCounts | readonly PromptAttachment[],
  visualSlots?: number,
): AttachmentAdmission {
  if (kind === 'unsupported') return { ok: false, reason: 'unsupported' }
  if (!Number.isFinite(size) || size < 0 || size > promptAttachmentByteLimit(kind)) {
    return { ok: false, reason: 'too_large' }
  }
  const counts = Array.isArray(existing) ? countPromptAttachments(existing) : (existing as AttachmentCounts)
  const rawVisualSlots = visualSlots ?? counts.visualSlots ?? COUNTS_VISUAL_SLOTS.get(counts) ?? counts.images
  const usedVisualSlots = Number.isFinite(rawVisualSlots)
    ? Math.max(counts.images, rawVisualSlots)
    : MAX_IMAGE_ATTACHMENTS
  if (counts.total >= MAX_PROMPT_ATTACHMENTS) return { ok: false, reason: 'overflow' }
  if (kind === 'image' && usedVisualSlots >= MAX_IMAGE_ATTACHMENTS) return { ok: false, reason: 'overflow' }
  if (kind === 'video' && usedVisualSlots >= MAX_IMAGE_ATTACHMENTS) return { ok: false, reason: 'overflow' }
  if ((kind === 'video' || kind === 'audio') && counts.media >= MAX_MEDIA_ATTACHMENTS) return { ok: false, reason: 'overflow' }
  if ((kind === 'pdf' || kind === 'text' || kind === 'json' || kind === 'code') && counts.documents >= MAX_DOCUMENT_ATTACHMENTS) {
    return { ok: false, reason: 'overflow' }
  }
  return { ok: true }
}

const ATTACHMENT_COPY = {
  'zh-CN': {
    unsupported: '不支持的附件类型；仅支持图片、PDF、文本/Markdown/JSON/代码、音频与视频。',
    tooLarge: (kind: PromptAttachmentKind, mib: number) => `${kind === 'image' ? '图片' : kind === 'pdf' ? 'PDF' : kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '文本'}附件不能超过 ${mib} MiB，超大的文件未添加。`,
    overflow: (kind: PromptAttachmentKind) => kind === 'image'
      ? `最多可附带 ${MAX_IMAGE_ATTACHMENTS} 张图片附件，超出的图片未添加。`
      : kind === 'video' || kind === 'audio'
        ? `最多可附带 ${MAX_MEDIA_ATTACHMENTS} 个音视频附件，超出的文件未添加。`
        : `最多可附带 ${MAX_DOCUMENT_ATTACHMENTS} 个文档/代码附件，超出的文件未添加。`,
    totalOverflow: `最多可附带 ${MAX_PROMPT_ATTACHMENTS} 个提示词附件，超出的文件未添加。`,
    readFailed: '无法读取该附件。',
    binaryText: '该文本/代码文件包含二进制内容，未添加。',
    pdfInvalid: 'PDF 文件结构无效或已损坏，未添加。',
    pdfEncrypted: '该 PDF 已加密，无法在本地提取文本，未添加。',
    pdfNoText: '未能从该 PDF 提取到可读文本（可能是扫描件），已保留页面信息但未加入正文。',
    videoUnavailable: '当前环境无法本地抽取视频关键帧，未添加该视频。',
    videoFailed: '视频关键帧提取失败，未添加该视频。',
    audioUnavailable: '本机未配置离线音频转写，已保留音频引用但不含转写文本。',
    audioFailed: '音频转写失败，已保留音频引用但不含转写文本。',
    removed: '已移除附件。',
  },
  en: {
    unsupported: 'Unsupported attachment type. Attach images, PDF, text/Markdown/JSON/code, audio, or video files.',
    tooLarge: (kind: PromptAttachmentKind, mib: number) => `${kind === 'image' ? 'Image' : kind === 'pdf' ? 'PDF' : kind === 'video' ? 'Video' : kind === 'audio' ? 'Audio' : 'Text'} attachments must be ${mib} MiB or smaller; oversized files were not added.`,
    overflow: (kind: PromptAttachmentKind) => kind === 'image'
      ? `Up to ${MAX_IMAGE_ATTACHMENTS} image attachments are supported; extra images were not added.`
      : kind === 'video' || kind === 'audio'
        ? `Up to ${MAX_MEDIA_ATTACHMENTS} audio/video attachments are supported; extra files were not added.`
        : `Up to ${MAX_DOCUMENT_ATTACHMENTS} document/code attachments are supported; extra files were not added.`,
    totalOverflow: `Up to ${MAX_PROMPT_ATTACHMENTS} prompt attachments are supported; extra files were not added.`,
    readFailed: 'Could not read the attachment.',
    binaryText: 'The text/code file contains binary content and was not added.',
    pdfInvalid: 'The PDF structure is invalid or corrupt; the file was not added.',
    pdfEncrypted: 'This PDF is encrypted and cannot be read locally; the file was not added.',
    pdfNoText: 'No readable text could be extracted from this PDF (it may be scanned). Page metadata was kept without text.',
    videoUnavailable: 'Video keyframe extraction is unavailable in this environment; the video was not added.',
    videoFailed: 'Video keyframe extraction failed; the video was not added.',
    audioUnavailable: 'Offline audio transcription is not configured on this computer. The audio reference was kept without a transcript.',
    audioFailed: 'Audio transcription failed. The audio reference was kept without a transcript.',
    removed: 'Attachment removed.',
  },
} as const

export type AttachmentLocale = keyof typeof ATTACHMENT_COPY

export function attachmentLocaleFor(locale: string): AttachmentLocale {
  if (locale === 'en') return 'en'
  return 'zh-CN'
}

export function attachmentCopy(locale: AttachmentLocale) {
  return ATTACHMENT_COPY[locale] ?? ATTACHMENT_COPY['zh-CN']
}

export function attachmentNotice(
  locale: AttachmentLocale,
  reason: 'unsupported' | 'too_large' | 'overflow',
  kind: PromptAttachmentKind | 'unsupported',
  size = 0,
  existing?: AttachmentCounts,
): string {
  const copy = attachmentCopy(locale)
  if (reason === 'unsupported' || kind === 'unsupported') return copy.unsupported
  if (reason === 'too_large') return copy.tooLarge(kind, Math.round(promptAttachmentByteLimit(kind) / (1024 * 1024)))
  if (existing && existing.total >= MAX_PROMPT_ATTACHMENTS) return copy.totalOverflow
  return copy.overflow(kind)
}

export function newAttachmentId(): string {
  return `att-${crypto.randomUUID()}`
}

/** Validate and decode a UTF-8 text/code/JSON attachment with explicit bounds. */
export function decodeTextAttachmentBytes(
  bytes: Uint8Array,
  maxChars = MAX_TEXT_ATTACHMENT_CHARS,
): { text: string; truncated: boolean } {
  if (bytes.byteLength > MAX_TEXT_ATTACHMENT_BYTES) {
    throw new PromptAttachmentError('attachment_too_large', 'Text attachment exceeds byte envelope')
  }
  if (bytes.includes(0)) throw new PromptAttachmentError('attachment_binary_text', 'Text attachment contains NUL bytes')
  let decoded: string
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new PromptAttachmentError('attachment_binary_text', 'Text attachment is not valid UTF-8')
  }
  const boundedMaxChars = Number.isFinite(maxChars)
    ? Math.max(1, Math.min(MAX_TEXT_ATTACHMENT_CHARS, Math.floor(maxChars)))
    : MAX_TEXT_ATTACHMENT_CHARS
  const text = decoded.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  return text.length > boundedMaxChars
    ? { text: truncateText(text, boundedMaxChars), truncated: true }
    : { text, truncated: false }
}

function hasMagic(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.byteLength < offset + signature.length) return false
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[offset + i] !== signature[i]) return false
  }
  return true
}

export function isPdfSignature(bytes: Uint8Array): boolean {
  return hasMagic(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]) // %PDF-
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)))
  }
  return out
}

function decodePdfLiteral(raw: string): string {
  const codes: number[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch !== '\\') {
      codes.push(raw.charCodeAt(i) & 0xff)
      continue
    }
    i += 1
    if (i >= raw.length) break
    const esc = raw[i]
    if (esc === 'n') codes.push(0x0a)
    else if (esc === 'r') codes.push(0x0d)
    else if (esc === 't') codes.push(0x09)
    else if (esc === 'b') codes.push(0x08)
    else if (esc === 'f') codes.push(0x0c)
    else if (esc === '(' || esc === ')' || esc === '\\') codes.push(esc.charCodeAt(0))
    else if (esc === '\r') {
      if (raw[i + 1] === '\n') i += 1
    } else if (esc === '\n') {
      // line continuation
    } else if (esc >= '0' && esc <= '7') {
      let oct = esc
      for (let j = 0; j < 2 && raw[i + 1] >= '0' && raw[i + 1] <= '7'; j += 1) {
        i += 1
        oct += raw[i]
      }
      codes.push(Number.parseInt(oct, 8) & 0xff)
    } else {
      codes.push(esc.charCodeAt(0) & 0xff)
    }
  }
  return decodePdfBytes(codes)
}

function decodePdfBytes(codes: readonly number[]): string {
  if (codes.length >= 2 && codes[0] === 0xfe && codes[1] === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < codes.length; i += 2) {
      const code = (codes[i] << 8) | codes[i + 1]
      if (code === 0) continue
      out += String.fromCharCode(code)
    }
    return out
  }
  if (codes.length >= 3 && codes[0] === 0xef && codes[1] === 0xbb && codes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(new Uint8Array(codes.slice(3)))
  }
  return codes.map(code => code >= 32 || code === 9 || code === 10 || code === 13 ? String.fromCharCode(code) : ' ').join('')
}

function decodePdfHex(hex: string): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '')
  const padded = clean.length % 2 ? `${clean}0` : clean
  const codes: number[] = []
  for (let i = 0; i < padded.length; i += 2) codes.push(Number.parseInt(padded.slice(i, i + 2), 16))
  return decodePdfBytes(codes)
}

const PDF_STREAM_DECODE_CHUNK_BYTES = 256

class PdfStreamBudgetExceeded extends Error {}

function decompressPdfStreamBounded(
  input: Uint8Array,
  mode: 'zlib' | 'raw',
  maxBytes: number,
): { ok: true; data: Uint8Array } | { ok: false; exceeded: boolean } {
  const chunks: Uint8Array[] = []
  let total = 0
  const onData = (chunk: Uint8Array) => {
    total += chunk.byteLength
    if (total > maxBytes) throw new PdfStreamBudgetExceeded()
    chunks.push(chunk.slice())
  }
  const decompressor = mode === 'zlib' ? new Unzlib(onData) : new Inflate(onData)
  try {
    for (let offset = 0; offset < input.byteLength; offset += PDF_STREAM_DECODE_CHUNK_BYTES) {
      const end = Math.min(input.byteLength, offset + PDF_STREAM_DECODE_CHUNK_BYTES)
      decompressor.push(input.subarray(offset, end), end === input.byteLength)
    }
    if (input.byteLength === 0) decompressor.push(input, true)
  } catch (error) {
    return { ok: false, exceeded: error instanceof PdfStreamBudgetExceeded }
  }
  const out = new Uint8Array(total)
  let writeAt = 0
  for (const chunk of chunks) {
    out.set(chunk, writeAt)
    writeAt += chunk.byteLength
  }
  return { ok: true, data: out }
}

/** Strip content stream payloads, comments, and balanced literal strings outside
 * streams so `/Encrypt` detection only matches real PDF trailer/object dictionaries. */
function pdfStructureWithoutStreamsOrStrings(raw: string): string {
  const out: string[] = []
  let i = 0
  while (i < raw.length) {
    if (raw.startsWith('stream', i)) {
      const prev = i > 0 ? raw[i - 1] : '\n'
      const after = i + 6
      const validBoundary = /[\s>\]/)]/.test(prev)
      if (validBoundary && (raw[after] === '\r' || raw[after] === '\n')) {
        const bodyStart = after + (raw[after] === '\r' && raw[after + 1] === '\n' ? 2 : 1)
        const endAt = raw.indexOf('endstream', bodyStart)
        if (endAt >= 0) {
          out.push('stream\nendstream')
          i = endAt + 9
          continue
        }
      }
    }
    const ch = raw[i]
    if (ch === '%') {
      while (i < raw.length && raw[i] !== '\n' && raw[i] !== '\r') i += 1
      continue
    }
    if (ch === '(') {
      let depth = 1
      let j = i + 1
      const scanLimit = Math.min(raw.length, i + 16_384)
      while (j < scanLimit && depth > 0) {
        if (raw[j] === '\\') { j += 2; continue }
        if (raw[j] === '(') depth += 1
        else if (raw[j] === ')') depth -= 1
        j += 1
      }
      if (depth === 0) {
        out.push('()')
        i = j
        continue
      }
    }
    out.push(ch)
    i += 1
  }
  return out.join('')
}

function hasPdfEncryptDictionary(raw: string): boolean {
  const structure = pdfStructureWithoutStreamsOrStrings(raw)
  return /\/Encrypt(?:\s+\d+\s+\d+\s+R|\s*<<)/.test(structure)
}

/** Extract visible text from PDF content streams. This intentionally covers
 * plain text operators (Tj/TJ/'/") in uncompressed or FlateDecode streams and
 * skips encrypted/scanned files fail-closed without pretending to OCR them. */
export function extractPdfText(bytes: Uint8Array, maxChars = MAX_PDF_TEXT_CHARS): {
  text: string
  pageCount: number
  truncated: boolean
  warning?: 'no_extractable_text'
} {
  if (!isPdfSignature(bytes)) throw new PromptAttachmentError('attachment_pdf_invalid', 'PDF signature missing')
  if (bytes.byteLength > MAX_PDF_RAW_BYTES) throw new PromptAttachmentError('attachment_too_large', 'PDF exceeds raw scan budget')
  const boundedMaxChars = Number.isFinite(maxChars)
    ? Math.max(1, Math.min(MAX_PDF_TEXT_CHARS, Math.floor(maxChars)))
    : MAX_PDF_TEXT_CHARS
  const raw = bytesToLatin1(bytes)
  if (hasPdfEncryptDictionary(raw)) {
    throw new PromptAttachmentError('attachment_pdf_encrypted', 'PDF is encrypted')
  }
  const pageCount = Math.max(1, (raw.match(/\/Type\s*\/Page\b(?!s)/g) || []).length)
  const pieces: string[] = []
  let scanned = 0
  let totalStreamBytes = 0
  let truncated = false
  let pos = 0
  while (scanned < MAX_PDF_STREAMS) {
    const streamAt = raw.indexOf('stream', pos)
    if (streamAt < 0) break
    const after = streamAt + 6
    if (raw[after] !== '\r' && raw[after] !== '\n') {
      pos = after
      continue
    }
    let start = after + (raw[after] === '\r' && raw[after + 1] === '\n' ? 2 : 1)
    const endAt = raw.indexOf('endstream', start)
    if (endAt < 0) break
    let end = endAt
    if (raw[end - 1] === '\n') end -= 1
    if (raw[end - 1] === '\r') end -= 1
    const dictionary = raw.slice(Math.max(0, streamAt - 600), streamAt)
    pos = endAt + 9
    if (dictionary.includes('/Subtype /Image') || dictionary.includes('/Subtype/Image')) continue
    scanned += 1
    if (end <= start || end - start > MAX_PDF_STREAM_BYTES || totalStreamBytes + (end - start) > MAX_PDF_RAW_BYTES * 2) {
      truncated = true
      continue
    }
    let data = bytes.subarray(start, end)
    if (dictionary.includes('/FlateDecode')) {
      const remainingBudget = Math.min(MAX_PDF_STREAM_BYTES, Math.max(0, MAX_PDF_RAW_BYTES * 2 - totalStreamBytes))
      const zlibRes = decompressPdfStreamBounded(data, 'zlib', remainingBudget)
      if (zlibRes.ok) {
        data = zlibRes.data
      } else if (zlibRes.exceeded) {
        truncated = true
        continue
      } else {
        const rawRes = decompressPdfStreamBounded(data, 'raw', remainingBudget)
        if (rawRes.ok) {
          data = rawRes.data
        } else {
          if (rawRes.exceeded) truncated = true
          continue
        }
      }
    } else if (dictionary.includes('/Filter') && !dictionary.includes('/ASCIIHexDecode') && !dictionary.includes('/ASCII85Decode')) {
      continue
    } else if (dictionary.includes('/ASCIIHexDecode')) {
      const text = bytesToLatin1(data).replace(/\s+/g, '').split('>')[0]
      try { data = Uint8Array.from(decodePdfHex(text), ch => ch.charCodeAt(0)) } catch { continue }
    }
    if (data.byteLength > MAX_PDF_STREAM_BYTES || totalStreamBytes + data.byteLength > MAX_PDF_RAW_BYTES * 2) {
      truncated = true
      continue
    }
    totalStreamBytes += data.byteLength
    if (data.includes(0)) {
      const text = bytesToLatin1(data)
      if (!/[()]/.test(text)) continue
    }
    const content = bytesToLatin1(data)
    const text = extractPdfContentText(content)
    if (text) pieces.push(text)
    if (pieces.join('\n').length >= boundedMaxChars) {
      truncated = true
      break
    }
  }
  const text = pieces.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) {
    return { text: '', pageCount, truncated, warning: 'no_extractable_text' }
  }
  if (text.length > boundedMaxChars) return { text: truncateText(text, boundedMaxChars), pageCount, truncated: true }
  return { text, pageCount, truncated }
}

function extractPdfContentText(content: string): string {
  const tokens: Array<{ type: 'literal'; value: string } | { type: 'hex'; value: string } | { type: 'word'; value: string } | { type: 'number'; value: number } | { type: 'array-start' } | { type: 'array-end' }> = []
  let i = 0
  while (i < content.length && tokens.length < 200_000) {
    const ch = content[i]
    if (ch === '(') {
      let depth = 1
      let raw = ''
      i += 1
      while (i < content.length && depth > 0) {
        const c = content[i]
        if (c === '\\') {
          raw += c
          i += 1
          if (i < content.length) raw += content[i]
        } else if (c === '(') {
          depth += 1
          raw += c
        } else if (c === ')') {
          depth -= 1
          if (depth > 0) raw += c
        } else {
          raw += c
        }
        i += 1
      }
      tokens.push({ type: 'literal', value: decodePdfLiteral(raw) })
      continue
    }
    if (ch === '<' && content[i + 1] !== '<') {
      const end = content.indexOf('>', i + 1)
      if (end < 0) break
      tokens.push({ type: 'hex', value: decodePdfHex(content.slice(i + 1, end)) })
      i = end + 1
      continue
    }
    if (ch === '<' || ch === '>') {
      i += ch === '<' ? 2 : 2
      continue
    }
    if (ch === '[') {
      tokens.push({ type: 'array-start' })
      i += 1
      continue
    }
    if (ch === ']') {
      tokens.push({ type: 'array-end' })
      i += 1
      continue
    }
    if (ch === '/' ) {
      i += 1
      while (i < content.length && !/[\s<>\[\]()/]/.test(content[i])) i += 1
      continue
    }
    if (ch === '%') {
      while (i < content.length && content[i] !== '\n' && content[i] !== '\r') i += 1
      continue
    }
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    const number = /^[+-]?(?:\d+\.?\d*|\.\d+)/.exec(content.slice(i, i + 32))
    if (number) {
      tokens.push({ type: 'number', value: Number(number[0]) })
      i += number[0].length
      continue
    }
    const word = /^[^\s<>\[\]()/%]+/.exec(content.slice(i, i + 64))
    if (word) {
      tokens.push({ type: 'word', value: word[0] })
      i += word[0].length
      continue
    }
    i += 1
  }

  const out: string[] = []
  let operands: Array<typeof tokens[number]> = []
  let arrayDepth = 0
  for (const token of tokens) {
    if (token.type === 'array-start') {
      operands.push(token)
      arrayDepth += 1
      continue
    }
    if (token.type === 'array-end') {
      arrayDepth = Math.max(0, arrayDepth - 1)
      operands.push(token)
      continue
    }
    if (arrayDepth > 0) {
      operands.push(token)
      continue
    }
    if (token.type !== 'word') {
      operands.push(token)
      continue
    }
    const op = token.value
    if (op === 'Tj' || op === "'" || op === '"') {
      const last = [...operands].reverse().find(item => item.type === 'literal' || item.type === 'hex')
      if (last && (last.type === 'literal' || last.type === 'hex')) {
        if (op !== 'Tj') out.push('\n')
        out.push(last.value)
      }
      operands = []
    } else if (op === 'TJ') {
      let text = ''
      for (const item of operands) {
        if (item.type === 'literal' || item.type === 'hex') text += item.value
        else if (item.type === 'number' && item.value <= -180) text += ' '
      }
      if (text) out.push(text)
      operands = []
    } else if (op === 'T*' || op === 'Tm' || op === 'Td' || op === 'TD') {
      if (out.length && !out[out.length - 1].endsWith('\n')) out.push('\n')
      operands = []
    } else if (op === 'BT' || op === 'ET') {
      if (out.length && !out[out.length - 1].endsWith('\n')) out.push('\n')
      operands = []
    } else if (op === 'Tf' || op === 'Tc' || op === 'Tw' || op === 'Tz' || op === 'TL' || op === 'Tr' || op === 'Ts' || op === 'rg' || op === 'RG' || op === 'g' || op === 'G' || op === 'k' || op === 'K' || op === 'cm' || op === 're' || op === 'm' || op === 'l' || op === 'c' || op === 'v' || op === 'y' || op === 'h' || op === 'f' || op === 'S' || op === 'B' || op === 'W' || op === 'n' || op === 'q' || op === 'Q' || op === 'Do' || op === 'gs') {
      operands = []
    } else if (operands.length > 64) {
      operands = operands.slice(-8)
    }
  }
  return out.join('').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

export function selectVideoFrameTimestamps(durationSec: number, maxFrames = MAX_VIDEO_FRAMES, maxDurationSec = MAX_VIDEO_DURATION_SEC): number[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return []
  const count = Math.max(1, Math.min(MAX_VIDEO_FRAMES, Math.floor(maxFrames)))
  const effective = Math.min(durationSec, maxDurationSec)
  if (count === 1) return [Math.min(effective * 0.1, 0.5)]
  const start = effective * 0.05
  const span = Math.max(0, effective * 0.9)
  const out: number[] = []
  for (let i = 0; i < count; i += 1) {
    const t = start + (span * i) / (count - 1)
    out.push(Math.round(Math.min(Math.max(t, 0), Math.max(0, effective - 0.05)) * 100) / 100)
  }
  return out
}

export function canExtractVideoFrames(): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false
  if (typeof HTMLVideoElement === 'undefined') return false
  try {
    const video = document.createElement('video')
    if (typeof video.canPlayType !== 'function') return false
    if (!video.canPlayType('video/mp4') && !video.canPlayType('video/webm')) return false
    const canvas = document.createElement('canvas')
    return typeof canvas.getContext === 'function' && typeof canvas.toDataURL === 'function'
  } catch {
    return false
  }
}

export type ExtractedVideoFrames = {
  durationSec: number
  frames: PromptVideoFrame[]
  trimmed: boolean
}

/** Browser-local keyframe extraction. Never uploads bytes; bounded duration,
 * frame count, and output dimensions; always revokes its object URL. */
export async function extractVideoFrames(
  file: Blob,
  options: { maxFrames?: number; maxDurationSec?: number; maxWidth?: number; maxHeight?: number } = {},
): Promise<ExtractedVideoFrames> {
  if (!canExtractVideoFrames()) {
    throw new PromptAttachmentError('video_extraction_unavailable', 'Video keyframe extraction is unavailable')
  }
  const maxFrames = Math.max(1, Math.min(MAX_VIDEO_FRAMES, Math.floor(options.maxFrames ?? MAX_VIDEO_FRAMES)))
  const maxDurationSec = Math.max(1, Math.min(MAX_VIDEO_DURATION_SEC, options.maxDurationSec ?? MAX_VIDEO_DURATION_SEC))
  const maxWidth = Math.max(64, Math.min(MAX_VIDEO_FRAME_WIDTH, options.maxWidth ?? MAX_VIDEO_FRAME_WIDTH))
  const maxHeight = Math.max(64, Math.min(MAX_VIDEO_FRAME_HEIGHT, options.maxHeight ?? MAX_VIDEO_FRAME_HEIGHT))
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  video.playsInline = true
  video.src = url
  const cleanup = () => {
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
  try {
    const metadata = await new Promise<{ duration: number; width: number; height: number }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new PromptAttachmentError('video_extraction_failed', 'Video metadata timed out')), 10_000)
      const done = () => {
        clearTimeout(timer)
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
        if (!duration || !video.videoWidth || !video.videoHeight) {
          reject(new PromptAttachmentError('video_extraction_failed', 'Video metadata is missing'))
          return
        }
        resolve({ duration, width: video.videoWidth, height: video.videoHeight })
      }
      video.addEventListener('loadedmetadata', done, { once: true })
      video.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new PromptAttachmentError('video_extraction_failed', 'Video could not be decoded'))
      }, { once: true })
    })
    const trimmed = metadata.duration > maxDurationSec
    const effectiveDuration = Math.min(metadata.duration, maxDurationSec)
    const timestamps = selectVideoFrameTimestamps(effectiveDuration, maxFrames, maxDurationSec)
    const scale = Math.min(1, maxWidth / metadata.width, maxHeight / metadata.height)
    const width = Math.max(1, Math.round(metadata.width * scale))
    const height = Math.max(1, Math.round(metadata.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new PromptAttachmentError('video_extraction_failed', 'Canvas is unavailable')
    const frames: PromptVideoFrame[] = []
    for (const timestampSec of timestamps) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new PromptAttachmentError('video_extraction_failed', 'Video seek timed out')), 10_000)
        const onSeeked = () => {
          clearTimeout(timer)
          resolve()
        }
        video.addEventListener('seeked', onSeeked, { once: true })
        video.addEventListener('error', () => {
          clearTimeout(timer)
          reject(new PromptAttachmentError('video_extraction_failed', 'Video frame could not be decoded'))
        }, { once: true })
        try {
          video.currentTime = timestampSec
        } catch {
          clearTimeout(timer)
          reject(new PromptAttachmentError('video_extraction_failed', 'Video seek is unsupported'))
        }
      })
      context.drawImage(video, 0, 0, width, height)
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78)
      if (!dataUrl.startsWith('data:image/')) throw new PromptAttachmentError('video_extraction_failed', 'Frame encoding failed')
      frames.push({ timestampSec, dataUrl })
    }
    return { durationSec: Math.round(metadata.duration * 100) / 100, frames, trimmed }
  } catch (error) {
    if (error instanceof PromptAttachmentError) throw error
    throw new PromptAttachmentError('video_extraction_failed', error instanceof Error ? error.message : 'Video extraction failed')
  } finally {
    cleanup()
  }
}

export function formatAttachmentTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const mins = Math.floor(safe / 60)
  const secs = safe - mins * 60
  return `${mins}:${secs.toFixed(1).padStart(4, '0')}`
}

export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

export function promptAttachmentDetail(attachment: PromptAttachment, locale: AttachmentLocale = 'zh-CN'): string {
  if (attachment.kind === 'image') return formatAttachmentBytes(attachment.bytes)
  if (attachment.kind === 'pdf') {
    const en = locale === 'en'
    const pages = attachment.pageCount ? (en ? `${attachment.pageCount}p` : `${attachment.pageCount}页`) : ''
    return [pages, attachment.truncated ? (en ? 'truncated' : '已截断') : ''].filter(Boolean).join(' · ') || formatAttachmentBytes(attachment.bytes)
  }
  if (attachment.kind === 'video') {
    const en = locale === 'en'
    return `${formatAttachmentTimestamp(attachment.durationSec)} · ${attachment.frames.length} ${en ? 'frames' : '帧'}${attachment.trimmed ? (en ? ' · trimmed' : ' · 已截断') : ''}`
  }
  if (attachment.kind === 'audio') {
    const en = locale === 'en'
    return attachment.transcriptStatus === 'transcribed'
      ? (en ? `${attachment.transcript.length} chars transcript` : `转写 ${attachment.transcript.length} 字`)
      : (en ? 'transcript unavailable' : '暂无转写')
  }
  const en = locale === 'en'
  return `${en ? `${attachment.text.length} chars` : `${attachment.text.length} 字`}${attachment.truncated ? (en ? ' · truncated' : ' · 已截断') : ''}`
}

export function promptAttachmentMeta(attachment: PromptAttachment, locale: AttachmentLocale = 'zh-CN'): PromptAttachmentMeta {
  const detail = promptAttachmentDetail(attachment, locale)
  return {
    id: attachment.id,
    name: attachment.name,
    kind: attachment.kind,
    label: promptAttachmentKindLabel(attachment.kind, locale),
    detail,
    bytes: attachment.bytes,
  }
}

export function promptAttachmentKindLabel(kind: PromptAttachmentKind, locale: AttachmentLocale = 'zh-CN'): string {
  if (locale === 'en') {
    if (kind === 'pdf') return 'PDF'
    if (kind === 'text') return 'Text'
    if (kind === 'json') return 'JSON'
    if (kind === 'code') return 'Code'
    if (kind === 'video') return 'Video'
    if (kind === 'audio') return 'Audio'
    return 'Image'
  }
  if (kind === 'pdf') return 'PDF'
  if (kind === 'text') return '文本'
  if (kind === 'json') return 'JSON'
  if (kind === 'code') return '代码'
  if (kind === 'video') return '视频'
  if (kind === 'audio') return '音频'
  return '图片'
}

/** Images and extracted video keyframes are the only payloads sent on the
 * existing visual message channel; text/code/PDF/transcripts stay text-only. */
export function attachmentToToolImages(attachments: readonly PromptAttachment[]): ToolExecutionImage[] {
  const out: ToolExecutionImage[] = []
  for (const attachment of attachments) {
    if (attachment.kind === 'image') {
      out.push({ mimeType: attachment.mimeType || 'image/png', data: attachment.data })
    } else if (attachment.kind === 'video') {
      for (const frame of attachment.frames) {
        out.push({ mimeType: 'image/jpeg', data: frame.dataUrl })
      }
    }
    if (out.length >= MAX_IMAGE_ATTACHMENTS) break
  }
  return out.slice(0, MAX_IMAGE_ATTACHMENTS)
}

function sanitizeContextText(text: string): string {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/<\s*\/\s*prompt_attachments\s*>/gi, '<\\/prompt_attachments>')
    .trim()
}

function codeFenceFor(text: string): string {
  let longest = 2
  const matches = text.match(/`+/g)
  if (matches) {
    for (const run of matches) {
      if (run.length > longest) longest = Math.min(32, run.length)
    }
  }
  return '`'.repeat(longest + 1)
}

/** Serialize non-image prompt attachments into a bounded context block. */
export function buildAttachmentContext(
  attachments: readonly PromptAttachment[],
  maxChars: number = MAX_ATTACHMENT_CONTEXT_CHARS,
): string {
  const budget = Number.isFinite(maxChars)
    ? Math.max(1, Math.min(MAX_ATTACHMENT_CONTEXT_CHARS, Math.floor(maxChars)))
    : MAX_ATTACHMENT_CONTEXT_CHARS
  const wrapperOverhead = '<prompt_attachments>'.length + '\n</prompt_attachments>'.length
  const innerBudget = Math.max(1, budget - wrapperOverhead)
  const sections: string[] = []
  let used = 0
  const push = (section: string) => {
    if (!section || used >= innerBudget) return
    const sep = sections.length > 0 ? 1 : 0
    const remaining = innerBudget - used - sep
    if (remaining <= 0) return
    const bounded = section.length > remaining ? truncateText(section, remaining) : section
    sections.push(bounded)
    used += sep + bounded.length
  }
  const pushFenced = (header: string, text: string) => {
    if (used >= innerBudget) return
    const sep = sections.length > 0 ? 1 : 0
    const remaining = innerBudget - used - sep
    if (remaining <= 0) return
    const fence = codeFenceFor(text)
    const prefix = `${header}\n${fence}\n`
    const suffix = `\n${fence}`
    if (prefix.length + text.length + suffix.length <= remaining) {
      push(`${prefix}${text}${suffix}`)
      return
    }
    const bodyRoom = remaining - prefix.length - suffix.length
    if (bodyRoom > 0) {
      const safeBody = truncateText(text, bodyRoom)
      const safeFence = codeFenceFor(safeBody)
      push(`${header}\n${safeFence}\n${safeBody}\n${safeFence}`)
      return
    }
    push(header)
  }
  for (const attachment of attachments) {
    if (attachment.kind === 'image') continue
    if (isDocumentPromptAttachment(attachment)) {
      const text = sanitizeContextText(attachment.text)
      if (!text) {
        if (attachment.kind === 'pdf') {
          push(`\n### Attached PDF: ${cleanName(attachment.name)} (${attachment.pageCount ?? 1} pages, no extractable text)`)
        }
        continue
      }
      const header = attachment.kind === 'pdf'
        ? `\n### Attached PDF: ${cleanName(attachment.name)} (${attachment.pageCount ?? 1} pages${attachment.truncated ? ', truncated' : ''})`
        : `\n### Attached ${promptAttachmentKindLabel(attachment.kind, 'en')} file: ${cleanName(attachment.name)}${attachment.truncated ? ' (truncated)' : ''}`
      pushFenced(header, text)
      continue
    }
    if (attachment.kind === 'video') {
      const stamps = attachment.frames.map(frame => formatAttachmentTimestamp(frame.timestampSec)).join(', ')
      const lines = [
        `\n### Attached video: ${cleanName(attachment.name)} (${attachment.durationSec}s, ${attachment.frames.length} keyframes at ${stamps}${attachment.trimmed ? ', trimmed to bound' : ''})`,
      ]
      if (attachment.transcript) lines.push(`Transcript:\n${sanitizeContextText(attachment.transcript)}`)
      if (attachment.frames.length > 0) lines.push('Keyframe images are attached on the visual channel with the timestamps above.')
      push(lines.join('\n'))
      continue
    }
    if (attachment.kind === 'audio') {
      const lines = [`\n### Attached audio: ${cleanName(attachment.name)}${attachment.durationSec ? ` (${attachment.durationSec}s)` : ''}`]
      if (attachment.transcriptStatus === 'transcribed' && attachment.transcript) {
        lines.push(`Transcript:\n${sanitizeContextText(attachment.transcript)}`)
      } else {
        lines.push('No local transcript is available for this audio reference.')
      }
      push(lines.join('\n'))
    }
  }
  if (!sections.length) return ''
  return `<prompt_attachments>${sections.join('\n')}\n</prompt_attachments>`
}

export function isSupportedImageAttachmentFile(file: { type?: string; name?: string }): boolean {
  const mime = typeof file.type === 'string' ? file.type.trim() : ''
  if (mime) return IMAGE_MIME_RE.test(mime)
  const name = typeof file.name === 'string' ? file.name.trim() : ''
  return IMAGE_EXT_RE.test(name)
}

export function selectImageAttachmentFiles<T extends { size: number }>(files: readonly T[], existing: number) {
  const safeExisting = Number.isFinite(existing) ? Math.max(0, Math.floor(existing)) : MAX_IMAGE_ATTACHMENTS
  const room = Math.max(0, MAX_IMAGE_ATTACHMENTS - safeExisting)
  const sized = files.filter(file => Number.isFinite(file.size) && file.size >= 0 && file.size <= MAX_IMAGE_ATTACHMENT_BYTES)
  const accepted = sized.slice(0, room)
  return { accepted, tooLarge: files.length - sized.length, overflow: sized.length - accepted.length }
}

export function imageAttachmentLimitNotice(locale: AttachmentLocale, tooLarge: number, overflow: number): string {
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

export function imageAttachmentReadError(locale: AttachmentLocale): string {
  if (locale === 'en') return 'Could not read the image attachment.'
  return '无法读取图片附件。'
}
