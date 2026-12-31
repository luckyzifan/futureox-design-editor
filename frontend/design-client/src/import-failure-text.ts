import type { InterfaceLocale } from './interface-preference'
import { ImportStage } from './import-diagnostics'
import { KERNEL_ERROR_CODES } from './kernel/error-codes'

/** Typed failures that cross the import worker or desktop host as one diagnostic string. */
export type ImportFailureKind =
  | 'sketch-archive-damaged'
  | 'sketch-archive-unsupported'
  | 'sketch-archive-legacy-limit'
  | 'import-string-length-limit'
  | 'import-wasm-trap'
  | 'document-resource-limit'
  | 'pdf-encrypted'
  | 'pdf-invalid'
  | 'raster-high-precision'
  | 'raster-icc-unsupported'
  | 'raster-multipage-tiff'
  | 'raster-bigtiff'
  | 'raster-type-mismatch'
  | 'raster-exif-invalid'
  | 'image-too-large'
  | 'unsupported-native-format'
  | 'native-path-invalid'
  | 'file-too-large'

const SKETCH_ARCHIVE = /\bSketch archive:\s+(Archive|Invalid|Unsupported|Ambiguous)\(/
const SKETCH_LEGACY_LIMIT = /\bSketch archive:\s+Limit\("legacy SQLite archive"\)$/
const UNSUPPORTED = /ZIP64|legacy SQLite|unsupported compression|not supported by this build/i
const PDF_ENCRYPTED = /\bencrypted pdf\b/i
const PDF_INVALID = /\b(?:malformed|unterminated|invalid|truncated|unexpected end of|cyclic)\s+pdf\b|\bpdf\s+(?:xref|trailer|catalog|has no pages|nesting too deep|object nesting|page tree|cross-reference)\b|\bunsupported pdf stream predictor\b/i
const RASTER_HIGH_PRECISION = /High-precision bitmap requires a color-managed document/i
const RASTER_ICC_UNSUPPORTED = /ICC source must be (?:RGB|CMYK)/i
const RASTER_MULTIPAGE_TIFF = /Multi-page TIFF/i
const RASTER_BIGTIFF = /BigTIFF is not a supported/i
const RASTER_TYPE_MISMATCH = /(?:GIF|TIFF|Image) bytes do not match the declared/i
const RASTER_EXIF_INVALID = /(?:Invalid|Truncated|Conflicting) EXIF|Image EXIF metadata/i
const IMAGE_TOO_LARGE = /^(?:Selected image exceeds the 8 MB import limit|The selected image exceeds the 8 MB import limit(?:\. The current canvas has been preserved\.)?)$/i
const UNSUPPORTED_NATIVE_FORMAT = /^(?:Unsupported native file format|Unsupported file format\. Choose a \.fd, \.sketch, \.fig, \.svg, \.pdf, \.json, or image file\.)$/i
const NATIVE_PATH_INVALID = /^(?:Selected path traverses a symbolic link|Symbolic links and non-regular files are not supported|Hidden files and directories cannot be opened directly|Application profile files cannot be opened directly|Selected file changed during admission|Selected path is not a regular file|Selected file is not readable|The selected file path is invalid or cannot be opened(?:\. The current canvas has been preserved\.)?)$/i
const FILE_TOO_LARGE = /^(?:Selected file exceeds the current working-memory allowance|This document exceeds the current working-memory allowance(?:\. Stored bytes and the current canvas are preserved\.)?)$/i
const IMPORT_STRING_LENGTH_LIMIT = /^(?:RangeError:\s*)?Invalid string length$/
const IMPORT_WASM_TRAP = /^(?:Uncaught\s+)?(?:(?:WebAssembly\.)?RuntimeError:\s*)?(?:unreachable|memory access out of bounds)$/
const DOCUMENT_RESOURCE_LIMIT_RE = new RegExp(`^${KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT}:\\s`)

const IMPORT_STAGE_LABELS: Readonly<Record<number, Record<InterfaceLocale, string>>> = {
  [ImportStage.read]: { 'zh-CN': '文件读取', en: 'file reading' },
  [ImportStage.worker]: { 'zh-CN': '独立导入进程', en: 'import worker execution' },
  [ImportStage.initialize]: { 'zh-CN': '内核初始化', en: 'kernel initialization' },
  [ImportStage.decode]: { 'zh-CN': '文件解码', en: 'file decoding' },
  [ImportStage.validate]: { 'zh-CN': '文档准备与校验', en: 'document preparation and validation' },
}
const DEFAULT_IMPORT_STAGE_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '导入解码与准备',
  en: 'import decoding and preparation',
}

function readImportStageLabel(error: unknown, locale: InterfaceLocale): string {
  if (error && typeof error === 'object') {
    const rawStage = Object.getOwnPropertyDescriptor(error, 'importStage')?.value
    if (typeof rawStage === 'number' && Object.hasOwn(IMPORT_STAGE_LABELS, rawStage)) {
      return IMPORT_STAGE_LABELS[rawStage][locale]
    }
  }
  return DEFAULT_IMPORT_STAGE_LABEL[locale]
}

/** Classify only stable kernel/host error surfaces. Arbitrary errors keep
 * their existing handling and are never reworded or interpreted as corruption. */
export function importFailureKind(error: unknown): ImportFailureKind | undefined {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (SKETCH_LEGACY_LIMIT.test(text)) return 'sketch-archive-legacy-limit'
  const failure = SKETCH_ARCHIVE.exec(text)?.[1]
  if (failure) {
    // Unsupported(...) is a format/feature statement, except the non-ZIP32
    // trailer check which describes an unreadable, likely damaged container.
    if (failure === 'Unsupported' && !/non-ZIP32/i.test(text)) return 'sketch-archive-unsupported'
    return UNSUPPORTED.test(text) ? 'sketch-archive-unsupported' : 'sketch-archive-damaged'
  }
  if (PDF_ENCRYPTED.test(text)) return 'pdf-encrypted'
  if (PDF_INVALID.test(text)) return 'pdf-invalid'
  if (RASTER_HIGH_PRECISION.test(text)) return 'raster-high-precision'
  if (RASTER_ICC_UNSUPPORTED.test(text)) return 'raster-icc-unsupported'
  if (RASTER_MULTIPAGE_TIFF.test(text)) return 'raster-multipage-tiff'
  if (RASTER_BIGTIFF.test(text)) return 'raster-bigtiff'
  if (RASTER_TYPE_MISMATCH.test(text)) return 'raster-type-mismatch'
  if (RASTER_EXIF_INVALID.test(text)) return 'raster-exif-invalid'
  if (IMAGE_TOO_LARGE.test(text)) return 'image-too-large'
  if (UNSUPPORTED_NATIVE_FORMAT.test(text)) return 'unsupported-native-format'
  if (NATIVE_PATH_INVALID.test(text)) return 'native-path-invalid'
  if (FILE_TOO_LARGE.test(text)) return 'file-too-large'
  if (IMPORT_STRING_LENGTH_LIMIT.test(text)) return 'import-string-length-limit'
  if (IMPORT_WASM_TRAP.test(text)) return 'import-wasm-trap'
  if (DOCUMENT_RESOURCE_LIMIT_RE.test(text)) return 'document-resource-limit'
  return undefined
}

const messages: Record<ImportFailureKind, Record<InterfaceLocale, { home: string; canvas: string }>> = {
  'sketch-archive-damaged': {
    'zh-CN': {
      home: '此 Sketch 文件不完整或已损坏，无法打开。请重新下载，或从 Sketch 中另存副本后再试。',
      canvas: '此 Sketch 文件不完整或已损坏，无法打开。当前画布中的编辑已保留；请重新下载，或从 Sketch 中另存副本后再试。',
    },
    en: {
      home: 'This Sketch file is incomplete or damaged and cannot be opened. Download it again, or save a new copy from Sketch and try again.',
      canvas: 'This Sketch file is incomplete or damaged and cannot be opened. Your current edits are retained; download it again, or save a new copy from Sketch and try again.',
    },
  },
  'sketch-archive-unsupported': {
    'zh-CN': {
      home: '当前版本无法读取此 Sketch 文件，它可能是更新的格式。请从 Sketch 中另存为兼容副本后再试。',
      canvas: '当前版本无法读取此 Sketch 文件，它可能是更新的格式。当前画布中的编辑已保留；请从 Sketch 中另存为兼容副本后再试。',
    },
    en: {
      home: 'This version cannot read this Sketch file; it may use a newer format. Save a compatible copy from Sketch and try again.',
      canvas: 'This version cannot read this Sketch file; it may use a newer format. Your current edits are retained; save a compatible copy from Sketch and try again.',
    },
  },
  'sketch-archive-legacy-limit': {
    'zh-CN': {
      home: '此旧版 Sketch 文件超过安全导入上限，无法打开。请从 Sketch 中另存为较新的 .sketch 格式后再试。',
      canvas: '此旧版 Sketch 文件超过安全导入上限，无法打开。当前画布中的编辑已保留；请从 Sketch 中另存为较新的 .sketch 格式后再试。',
    },
    en: {
      home: 'This legacy Sketch file exceeds the safe import limit and cannot be opened. Save a newer .sketch copy from Sketch and try again.',
      canvas: 'This legacy Sketch file exceeds the safe import limit and cannot be opened. Your current edits are retained; save a newer .sketch copy from Sketch and try again.',
    },
  },
  'pdf-encrypted': {
    'zh-CN': {
      home: '暂不支持导入加密或受密码保护的 PDF 文件。请先解除密码保护后再试。',
      canvas: '暂不支持导入加密或受密码保护的 PDF 文件。当前画布中的编辑已保留；请先解除密码保护后再试。',
    },
    en: {
      home: 'Encrypted or password-protected PDF files are not supported. Remove password protection and try again.',
      canvas: 'Encrypted or password-protected PDF files are not supported. Your current edits are retained; remove password protection and try again.',
    },
  },
  'pdf-invalid': {
    'zh-CN': {
      home: '此 PDF 文件结构不完整或暂不支持，无法导入。请重新导出标准 PDF 后再试。',
      canvas: '此 PDF 文件结构不完整或暂不支持，无法导入。当前画布中的编辑已保留；请重新导出标准 PDF 后再试。',
    },
    en: {
      home: 'This PDF file is malformed or unsupported and cannot be imported. Re-export a standard PDF and try again.',
      canvas: 'This PDF file is malformed or unsupported and cannot be imported. Your current edits are retained; re-export a standard PDF and try again.',
    },
  },
  'raster-high-precision': {
    'zh-CN': {
      home: '高精度位图（如 16 位图片）需要开启色彩管理的文档；原图字节未修改。',
      canvas: '高精度位图（如 16 位图片）需要开启色彩管理的文档，当前画布已保留；原图字节未修改。',
    },
    en: {
      home: 'High-precision bitmaps require a color-managed document; source image bytes were kept unmodified.',
      canvas: 'High-precision bitmaps require a color-managed document. Your current edits are retained; source image bytes were kept unmodified.',
    },
  },
  'raster-icc-unsupported': {
    'zh-CN': {
      home: '暂不支持非 RGB/灰度（如 CMYK）ICC 色彩配置的图片；请先转换为 sRGB 或 Display P3 后再导入。',
      canvas: '暂不支持非 RGB/灰度（如 CMYK）ICC 色彩配置的图片；请先转换为 sRGB 或 Display P3 后再导入。',
    },
    en: {
      home: 'Images with non-RGB/Gray (such as CMYK) ICC color profiles are not supported. Convert to sRGB or Display P3 before importing.',
      canvas: 'Images with non-RGB/Gray (such as CMYK) ICC color profiles are not supported. Convert to sRGB or Display P3 before importing.',
    },
  },
  'raster-multipage-tiff': {
    'zh-CN': {
      home: '暂不支持导入多页 TIFF 图片，仅支持单页 TIFF。',
      canvas: '暂不支持导入多页 TIFF 图片，仅支持单页 TIFF。',
    },
    en: {
      home: 'Multi-page TIFF files are not supported; only single-page TIFF images can be imported.',
      canvas: 'Multi-page TIFF files are not supported; only single-page TIFF images can be imported.',
    },
  },
  'raster-bigtiff': {
    'zh-CN': {
      home: '暂不支持 BigTIFF 格式，仅支持标准单页 TIFF 图片。',
      canvas: '暂不支持 BigTIFF 格式，仅支持标准单页 TIFF 图片。',
    },
    en: {
      home: 'BigTIFF is not supported; only standard single-page TIFF images can be imported.',
      canvas: 'BigTIFF is not supported; only standard single-page TIFF images can be imported.',
    },
  },
  'raster-type-mismatch': {
    'zh-CN': {
      home: '图片文件内容与声明的格式不匹配，无法导入。',
      canvas: '图片文件内容与声明的格式不匹配，无法导入。',
    },
    en: {
      home: 'The image file contents do not match its declared format and cannot be imported.',
      canvas: 'The image file contents do not match its declared format and cannot be imported.',
    },
  },
  'raster-exif-invalid': {
    'zh-CN': {
      home: '图片的 EXIF 方向或元数据无效，为避免静默失真已拒绝导入。',
      canvas: '图片的 EXIF 方向或元数据无效，为避免静默失真已拒绝导入。',
    },
    en: {
      home: 'The image contains invalid or conflicting EXIF metadata and was rejected to avoid silent distortion.',
      canvas: 'The image contains invalid or conflicting EXIF metadata and was rejected to avoid silent distortion.',
    },
  },
  'image-too-large': {
    'zh-CN': {
      home: '请使用不超过 8 MB 的 PNG、JPEG、WebP、GIF 或 TIFF 图片。',
      canvas: '请使用不超过 8 MB 的 PNG、JPEG、WebP、GIF 或 TIFF 图片。',
    },
    en: {
      home: 'Use a PNG, JPEG, WebP, GIF, or TIFF image that is 8 MB or smaller.',
      canvas: 'Use a PNG, JPEG, WebP, GIF, or TIFF image that is 8 MB or smaller.',
    },
  },
  'unsupported-native-format': {
    'zh-CN': {
      home: '不支持的文件格式；支持 .fd、.sketch、.fig、.svg、.svgz、.pdf、.json 以及 PNG、JPEG、WebP、GIF、TIFF 图片。',
      canvas: '不支持的文件格式；支持 .fd、.sketch、.fig、.svg、.svgz、.pdf、.json 以及 PNG、JPEG、WebP、GIF、TIFF 图片。',
    },
    en: {
      home: 'Unsupported file format. Supported formats: .fd, .sketch, .fig, .svg, .svgz, .pdf, .json, and PNG, JPEG, WebP, GIF, TIFF images.',
      canvas: 'Unsupported file format. Supported formats: .fd, .sketch, .fig, .svg, .svgz, .pdf, .json, and PNG, JPEG, WebP, GIF, TIFF images.',
    },
  },
  'native-path-invalid': {
    'zh-CN': {
      home: '无法直接打开该路径（不支持符号链接、隐藏目录或应用内部数据目录中的文件）。',
      canvas: '无法直接打开该路径（不支持符号链接、隐藏目录或应用内部数据目录中的文件）。当前画布中的编辑已保留。',
    },
    en: {
      home: 'Cannot open this path directly (symbolic links, hidden paths, and application profile directories are not allowed).',
      canvas: 'Cannot open this path directly (symbolic links, hidden paths, and application profile directories are not allowed). Your current edits are retained.',
    },
  },
  'import-string-length-limit': {
    'zh-CN': {
      home: '导入文件在导入解码与准备阶段超出文本序列化长度限制，未能打开。请拆分文件或压缩内嵌大图后再试；当前工作区保持可用。',
      canvas: '导入文件在导入解码与准备阶段超出文本序列化长度限制，未能打开。当前画布中的编辑已保留；请拆分文件或压缩内嵌大图后再试。',
    },
    en: {
      home: 'The file exceeded the serialized text length limit during import decoding and preparation and could not be opened. Split the file or reduce embedded large images and try again; your workspace remains available.',
      canvas: 'The file exceeded the serialized text length limit during import decoding and preparation and could not be opened. Your current edits are retained; split the file or reduce embedded large images and try again.',
    },
  },
  'import-wasm-trap': {
    'zh-CN': {
      home: '导入文件在导入解码与准备阶段触发内核内存或执行限制（解析已中止），未能打开。请拆分文件或精简复杂资源后再试；当前工作区保持可用。',
      canvas: '导入文件在导入解码与准备阶段触发内核内存或执行限制（解析已中止），未能打开。当前画布中的编辑已保留；请拆分文件或精简复杂资源后再试。',
    },
    en: {
      home: 'The file hit a kernel memory or execution limit during import decoding and preparation and could not be opened. Split the file or simplify heavy assets and try again; your workspace remains available.',
      canvas: 'The file hit a kernel memory or execution limit during import decoding and preparation and could not be opened. Your current edits are retained; split the file or simplify heavy assets and try again.',
    },
  },
  'document-resource-limit': {
    'zh-CN': {
      home: '导入文件在导入解码与准备阶段超过当前会话的内存与文档容量上限，未能打开。请拆分文件或精简内嵌资源后再试；当前工作区保持可用。',
      canvas: '导入文件在导入解码与准备阶段超过当前会话的内存与文档容量上限，未能打开。当前画布中的编辑已保留；请拆分文件或精简内嵌资源后再试。',
    },
    en: {
      home: 'The file exceeded this session\'s memory and document capacity limit during import decoding and preparation and could not be opened. Split the file or reduce embedded assets and try again; your workspace remains available.',
      canvas: 'The file exceeded this session\'s memory and document capacity limit during import decoding and preparation and could not be opened. Your current edits are retained; split the file or reduce embedded assets and try again.',
    },
  },
  'file-too-large': {
    'zh-CN': {
      home: '所选文件超过当前工作内存配额，无法直接打开。',
      canvas: '所选文件超过当前工作内存配额，无法直接打开。当前画布中的编辑已保留。',
    },
    en: {
      home: 'The selected file exceeds the current working-memory allowance and cannot be opened directly.',
      canvas: 'The selected file exceeds the current working-memory allowance and cannot be opened directly. Your current edits are retained.',
    },
  },
}

const STAGE_AWARE_LIMIT_MESSAGES: Partial<Record<ImportFailureKind, Record<InterfaceLocale, { home: (stage: string) => string; canvas: (stage: string) => string }>>> = {
  'import-string-length-limit': {
    'zh-CN': {
      home: stage => `导入文件在${stage}阶段超出文本序列化长度限制，未能打开。请拆分文件或压缩内嵌大图后再试；当前工作区保持可用。`,
      canvas: stage => `导入文件在${stage}阶段超出文本序列化长度限制，未能打开。当前画布中的编辑已保留；请拆分文件或压缩内嵌大图后再试。`,
    },
    en: {
      home: stage => `The file exceeded the serialized text length limit during ${stage} and could not be opened. Split the file or reduce embedded large images and try again; your workspace remains available.`,
      canvas: stage => `The file exceeded the serialized text length limit during ${stage} and could not be opened. Your current edits are retained; split the file or reduce embedded large images and try again.`,
    },
  },
  'import-wasm-trap': {
    'zh-CN': {
      home: stage => `导入文件在${stage}阶段触发内核内存或执行限制（解析已中止），未能打开。请拆分文件或精简复杂资源后再试；当前工作区保持可用。`,
      canvas: stage => `导入文件在${stage}阶段触发内核内存或执行限制（解析已中止），未能打开。当前画布中的编辑已保留；请拆分文件或精简复杂资源后再试。`,
    },
    en: {
      home: stage => `The file hit a kernel memory or execution limit during ${stage} and could not be opened. Split the file or simplify heavy assets and try again; your workspace remains available.`,
      canvas: stage => `The file hit a kernel memory or execution limit during ${stage} and could not be opened. Your current edits are retained; split the file or simplify heavy assets and try again.`,
    },
  },
  'document-resource-limit': {
    'zh-CN': {
      home: stage => `导入文件在${stage}阶段超过当前会话的内存与文档容量上限，未能打开。请拆分文件或精简内嵌资源后再试；当前工作区保持可用。`,
      canvas: stage => `导入文件在${stage}阶段超过当前会话的内存与文档容量上限，未能打开。当前画布中的编辑已保留；请拆分文件或精简内嵌资源后再试。`,
    },
    en: {
      home: stage => `The file exceeded this session's memory and document capacity limit during ${stage} and could not be opened. Split the file or reduce embedded assets and try again; your workspace remains available.`,
      canvas: stage => `The file exceeded this session's memory and document capacity limit during ${stage} and could not be opened. Your current edits are retained; split the file or reduce embedded assets and try again.`,
    },
  },
}

/** Localized, content-free guidance for a classified import failure. */
export function importFailureText(error: unknown, locale: InterfaceLocale, retained: boolean): string | undefined {
  const kind = importFailureKind(error)
  if (!kind) return undefined
  const staged = STAGE_AWARE_LIMIT_MESSAGES[kind]
  if (staged) {
    const stage = readImportStageLabel(error, locale)
    return staged[locale][retained ? 'canvas' : 'home'](stage)
  }
  return messages[kind][locale][retained ? 'canvas' : 'home']
}
