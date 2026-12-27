// Host-validated atomic writes for single-file Save dialogs and multi-asset
// folder exports. Rejects traversal, path separators, NUL/control characters,
// Windows reserved names, disallowed extensions, and symlink escapes before
// touching disk. Never exposes arbitrary paths back to the renderer.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { syncExportDirectory } from './product-export.mjs'
import { hostResourceLimits } from './resource-budget.mjs'
import {
  fileExtension,
  hasKnownFileExtension,
  isWindowsReservedFilename,
  truncateUtf8,
  utf8ByteLength,
  WINDOWS_INVALID_FILENAME_RE,
} from './save-filename.mjs'

const hostLimits = hostResourceLimits()
export const MAX_EXPORT_FILE_BYTES = hostLimits.maxExportFileBytes
export const MAX_ARCHIVE_EXPORT_FILE_BYTES = hostLimits.maxArchiveExportFileBytes
const ARCHIVE_EXPORT_EXTENSIONS = new Set(['fig', 'sketch'])

export function exportFileByteLimit(ext, documentByteLimit = MAX_EXPORT_FILE_BYTES) {
  if (!ARCHIVE_EXPORT_EXTENSIONS.has(String(ext || '').toLowerCase())) return MAX_EXPORT_FILE_BYTES
  const allowance = Number.isSafeInteger(documentByteLimit) && documentByteLimit > MAX_EXPORT_FILE_BYTES
    ? documentByteLimit
    : MAX_ARCHIVE_EXPORT_FILE_BYTES
  return Math.min(MAX_ARCHIVE_EXPORT_FILE_BYTES, allowance)
}
export const MAX_EXPORT_FOLDER_FILES = hostLimits.maxExportFolderFiles
export const MAX_EXPORT_FOLDER_TOTAL_BYTES = hostLimits.maxExportFolderTotalBytes
export const MAX_EXPORT_FOLDER_PATH_LENGTH = 200
export const MAX_DRAG_EXPORT_FILES = hostLimits.maxDragExportFiles
export const MAX_DRAG_EXPORT_TOTAL_BYTES = hostLimits.maxDragExportTotalBytes
export const MAX_DRAG_ICON_BYTES = Math.min(8 * 1024 * 1024, Math.max(2 * 1024 * 1024, Math.floor(hostLimits.maxExportFileBytes / 64)))
export const DRAG_EXPORT_DIR_NAME = 'futureox-drag-exports'
export const DRAG_EXPORT_BATCH_PREFIX = 'drag-export-batch-'
export const DEFAULT_MAX_DRAG_EXPORT_BATCHES = 8
export const ALLOWED_EXPORT_EXTENSIONS = Object.freeze([
  'png', 'jpg', 'jpeg', 'webp', 'avif', 'svg', 'svgz', 'pdf', 'eps', 'tiff', 'tif', 'heic', 'mp4', 'webm', 'fig', 'sketch', 'html', 'css', 'zip', 'sketchpalette',
])

const ALLOWED_SET = new Set(ALLOWED_EXPORT_EXTENSIONS)

function reject(reason, extra = {}) {
  throw Object.assign(new Error(reason), { code: 'EXPORT_SAVE_REJECTED', reason, ...extra })
}

export function validateExportBytes(value, limit = MAX_EXPORT_FILE_BYTES) {
  const view = Buffer.isBuffer(value) || value instanceof Uint8Array ? value : null
  if (!view || Array.isArray(value)) reject('bytes')
  const size = view.byteLength
  if (!Number.isSafeInteger(size) || size < 1 || size > limit) reject('size')
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

// MP4 video brands: HEIC/HEIF, M4A audio and QuickTime (`qt  `) share the
// ftyp box but are not MP4 video exports. Mirrors the renderer local-video
// admission list so the host fails closed on renamed non-video content.
const MP4_VIDEO_BRANDS = new Set(['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'MSNV', 'M4V ', 'mmp4'])
const MP4_MEDIA_BOXES = new Set(['moov', 'mdat', 'moof'])
const MP4_TOP_LEVEL_BOXES = new Set(['moov', 'mdat', 'moof', 'free', 'skip', 'wide', 'meta', 'pdin', 'sidx', 'styp', 'mfra', 'uuid'])
const WEBM_DOCTYPE = Buffer.from('webm')
export const VIDEO_EXPORT_MIME_TYPES = Object.freeze({
  mp4: 'video/mp4',
  webm: 'video/webm',
})

const MAX_EBML_HEADER_BYTES = 4096

function readEbmlVintSize(bytes, offset, end, allowUnknown = false) {
  if (offset >= end) return null
  const first = bytes[offset]
  if (first === 0) return null
  const width = Math.clz32(first) - 24 + 1
  if (width < 1 || width > 8 || offset + width > end) return null
  const mask = 0xff >>> width
  let value = first & mask
  let allOnes = value === mask
  for (let i = 1; i < width; i += 1) {
    const next = bytes[offset + i]
    if (next !== 0xff) allOnes = false
    value = value * 256 + next
  }
  if (allOnes) return allowUnknown ? { width, value: null } : null
  if (!Number.isSafeInteger(value)) return null
  return { value, width }
}

function hasWebmEbmlDocType(bytes) {
  if (bytes.length < 12 ||
      bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) return false
  const headerSize = readEbmlVintSize(bytes, 4, bytes.length)
  if (!headerSize || headerSize.value < 6 || headerSize.value > MAX_EBML_HEADER_BYTES) return false
  const headerStart = 4 + headerSize.width
  const headerEnd = headerStart + headerSize.value
  if (headerEnd > bytes.length) return false
  let pos = headerStart
  let sawDocType = false
  let isWebm = false
  while (pos < headerEnd) {
    const idFirst = bytes[pos]
    if (idFirst === 0) return false
    const idWidth = Math.clz32(idFirst) - 24 + 1
    if (idWidth < 1 || idWidth > 4 || pos + idWidth > headerEnd) return false
    const isDocType = idWidth === 2 && bytes[pos] === 0x42 && bytes[pos + 1] === 0x82
    pos += idWidth
    const elemSize = readEbmlVintSize(bytes, pos, headerEnd)
    if (!elemSize) return false
    pos += elemSize.width
    if (pos + elemSize.value > headerEnd) return false
    if (isDocType) {
      if (sawDocType) return false
      sawDocType = true
      if (elemSize.value !== WEBM_DOCTYPE.length || !bytes.subarray(pos, pos + WEBM_DOCTYPE.length).equals(WEBM_DOCTYPE)) {
        return false
      }
      isWebm = true
    }
    pos += elemSize.value
  }
  if (!sawDocType || !isWebm) return false
  // Permit top-level Void padding, then require a nonempty Segment. Streaming
  // encoders may use an unknown length (including the eight-byte VINT).
  while (bytes[pos] === 0xec) {
    const padding = readEbmlVintSize(bytes, pos + 1, bytes.length)
    if (!padding || padding.value > bytes.length - pos - 1 - padding.width) return false
    pos += 1 + padding.width + padding.value
  }
  if (pos + 4 >= bytes.length || bytes.readUInt32BE(pos) !== 0x18538067) return false
  const segment = readEbmlVintSize(bytes, pos + 4, bytes.length, true)
  if (!segment) return false
  const available = bytes.length - pos - 4 - segment.width
  return available > 0 && (segment.value === null || (segment.value > 0 && segment.value <= available))
}

function hasValidMp4Container(bytes) {
  if (bytes.length < 24) return false
  if (bytes.toString('ascii', 4, 8) !== 'ftyp') return false
  const ftypSize = bytes.readUInt32BE(0)
  if (ftypSize < 16 || ftypSize >= bytes.length || (ftypSize & 3) !== 0) return false
  if (!MP4_VIDEO_BRANDS.has(bytes.toString('ascii', 8, 12))) return false
  let offset = ftypSize
  let sawMediaOrMetaBox = false
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return false
    const size32 = bytes.readUInt32BE(offset)
    const boxType = bytes.toString('ascii', offset + 4, offset + 8)
    if (!/^[\x20-\x7e]{4}$/.test(boxType)) return false
    let boxSize
    if (size32 === 0) {
      boxSize = bytes.length - offset
    } else if (size32 === 1) {
      if (offset + 16 > bytes.length) return false
      const large = bytes.readBigUInt64BE(offset + 8)
      if (large < 16n || large > BigInt(bytes.length - offset)) return false
      boxSize = Number(large)
    } else {
      if (size32 < 8 || offset + size32 > bytes.length) return false
      boxSize = size32
    }
    if (MP4_MEDIA_BOXES.has(boxType)) sawMediaOrMetaBox = true
    else if (!MP4_TOP_LEVEL_BOXES.has(boxType)) return false
    offset += boxSize
  }
  return sawMediaOrMetaBox && offset === bytes.length
}

function exportContentMatches(ext, bytes) {
  if (ext === 'mp4') {
    return hasValidMp4Container(bytes)
  }
  if (ext === 'webm') {
    // Parse the EBML Header element-by-element and require an exact DocType
    // element (0x42 0x82) equal to "webm" so Matroska (.mkv) payloads carrying
    // "webm" inside comments or void padding cannot masquerade as video/webm.
    return hasWebmEbmlDocType(bytes)
  }
  return true
}

export function validateExportContent(extension, value) {
  const ext = typeof extension === 'string' ? extension.trim().replace(/^\./, '').toLowerCase() : ''
  if (!ALLOWED_SET.has(ext)) reject('extension', { actual: ext ? `.${ext}` : '' })
  const bytes = Buffer.isBuffer(value) || value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : null
  if (!bytes) reject('bytes')
  if (Object.hasOwn(VIDEO_EXPORT_MIME_TYPES, ext) && !exportContentMatches(ext, bytes)) {
    reject('content', { actual: `.${ext}` })
  }
  return bytes
}

export function validateExportFilename(raw) {
  if (typeof raw !== 'string') reject('name')
  const name = raw.trim()
  if (!name || utf8ByteLength(name) > 180) reject('name')
  if (name === '.' || name === '..' || name.includes('..')) reject('name')
  if (WINDOWS_INVALID_FILENAME_RE.test(name)) reject('name')
  if (path.basename(name) !== name) reject('name')
  if (isWindowsReservedFilename(name)) reject('name')
  const ext = path.extname(name).slice(1).toLowerCase()
  if (!ext || !ALLOWED_SET.has(ext)) reject('extension', { actual: ext ? `.${ext}` : '' })
  return { name, ext }
}

function collapseRepeatedExtension(name, extension) {
  const ext = String(extension || '').replace(/^\./, '').toLowerCase()
  if (!ext) return name
  const suffix = `.${ext}`
  let next = name
  while (next.toLowerCase().endsWith(`${suffix}${suffix}`)) {
    next = next.slice(0, -suffix.length)
  }
  return next
}

function normalizeSvgFamilyName(name, defaultExt) {
  const ext = String(defaultExt || '').replace(/^\./, '').toLowerCase()
  if (ext !== 'svg' && ext !== 'svgz') return name
  const match = /((?:\.svgz?)+)$/i.exec(name)
  if (!match) return name
  const parts = match[1].match(/\.svgz?/gi) || []
  if (parts.length === 1 && parts[0].slice(1).toLowerCase() === ext) return name
  const stem = name.slice(0, match.index)
  return stem ? `${stem}.${ext}` : name
}

function normalizeExportBasename(name, defaultExt) {
  if (typeof name !== 'string') return name
  const currentExt = path.extname(name).slice(1).toLowerCase()
  if (!currentExt) return name
  return normalizeSvgFamilyName(collapseRepeatedExtension(name, currentExt), defaultExt)
}

export function sanitizeDefaultExportName(raw) {
  if (typeof raw !== 'string') reject('name')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('/') || trimmed.includes('\\')) reject('name')
  const ext = path.extname(trimmed).slice(1).toLowerCase()
  return validateExportFilename(ext ? normalizeExportBasename(trimmed, ext) : trimmed)
}

function sanitizeDesignCopyStem(raw) {
  if (typeof raw !== 'string') return ''
  let name = raw.trim()
  if (!name) return ''
  name = name
    .replace(/[\u0000-\u001f\u007f-\u009f\\/:*?"<>|]/g, ' ')
    // An existing extension names the source format, not the exported copy.
    .replace(/\.(?:fd|fig|sketch|jam|deck|pdf|svg|svgz|json)$/i, '')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
  name = truncateUtf8(name, 120).trim().replace(/[.\s]+$/, '')
  if (!name || name === '.' || name === '..' || name.includes('..')) return ''
  const candidate = `${name}-copy.fd`
  if (WINDOWS_INVALID_FILENAME_RE.test(candidate) || isWindowsReservedFilename(candidate)) return ''
  return name
}

/** Default filename shown by File > Export design copy (.fd)… (#3410).
 * A bound portable file keeps its `-copy.fd` sibling. Documents opened from
 * another format (for example an imported .fig file) have no .fd target path, so the
 * renderer-provided document name supplies the filename instead of the
 * misleading English "Untitled.fd" placeholder. Only a document without any
 * usable name falls back to "Untitled.fd". */
export function designCopyDefaultName({ targetPath, documentName } = {}) {
  if (typeof targetPath === 'string' && /\.fd$/i.test(targetPath) && !targetPath.includes('\0')) {
    const base = path.win32.basename(targetPath)
    if (base.length > 4) {
      const stem = sanitizeDesignCopyStem(base)
      if (stem) return `${stem}-copy.fd`
    }
  }
  const stem = sanitizeDesignCopyStem(documentName)
  if (!stem) return 'Untitled.fd'
  return `${stem}-copy.fd`
}

export function validateExportFilters(filters, defaultExt, fallbackLabel = 'Design Export') {
  if (!ALLOWED_SET.has(defaultExt)) reject('extension')
  if (filters === undefined) {
    return {
      filters: [{ name: fallbackLabel, extensions: [defaultExt] }],
      allowedExtensions: new Set([defaultExt]),
    }
  }
  if (!Array.isArray(filters) || !filters.length || filters.length > 16) reject('filters')
  const safeFilters = []
  const allowedExtensions = new Set([defaultExt])
  for (const entry of filters) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) reject('filters')
    const label = typeof entry.name === 'string'
      ? entry.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80)
      : ''
    if (!label || !Array.isArray(entry.extensions) || !entry.extensions.length || entry.extensions.length > 16) {
      reject('filters')
    }
    const extensions = []
    for (const rawExt of entry.extensions) {
      if (typeof rawExt !== 'string') reject('filters')
      const ext = rawExt.trim().replace(/^\./, '').toLowerCase()
      if (!ALLOWED_SET.has(ext)) reject('extension', { actual: ext ? `.${ext}` : '' })
      extensions.push(ext)
      allowedExtensions.add(ext)
    }
    safeFilters.push({ name: label, extensions })
  }
  return { filters: safeFilters, allowedExtensions }
}

export function normalizeSingleExportChoice(filePath, allowedExtensions, defaultExt) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0') || !path.isAbsolute(filePath)) {
    reject('path', { actual: '' })
  }
  let selected = filePath
  let appended = false
  let pathChanged = false
  const currentExt = fileExtension(selected)
  if (!currentExt || (!allowedExtensions.has(currentExt) && !hasKnownFileExtension(selected))) {
    selected += `.${defaultExt}`
    appended = true
    pathChanged = true
  } else {
    const directory = path.dirname(selected)
    const basename = normalizeExportBasename(path.basename(selected), defaultExt)
    if (basename !== path.basename(selected)) {
      selected = path.join(directory, basename)
      pathChanged = true
    }
  }
  const actualExt = path.extname(selected).slice(1).toLowerCase()
  if (!actualExt || !ALLOWED_SET.has(actualExt) || !allowedExtensions.has(actualExt)) {
    reject('extension', { actual: actualExt ? `.${actualExt}` : '' })
  }
  const basename = path.basename(selected)
  if (
    !basename ||
    basename === '.' ||
    basename === '..' ||
    basename.includes('..') ||
    utf8ByteLength(basename) > 200 ||
    /[. ]$/.test(basename) ||
    WINDOWS_INVALID_FILENAME_RE.test(basename) ||
    isWindowsReservedFilename(basename)
  ) {
    reject('name', { actual: `.${actualExt}` })
  }
  return { directory: path.dirname(selected), basename, appended, pathChanged, ext: actualExt }
}

export function validateExportRelativePath(raw) {
  if (typeof raw !== 'string') reject('name')
  const relative = raw.trim()
  if (!relative || utf8ByteLength(relative) > MAX_EXPORT_FOLDER_PATH_LENGTH) reject('name')
  if (relative.includes('..') || /[\u0000-\u001f\u007f-\u009f\\:*?"<>|]/.test(relative)) reject('name')
  if (relative.startsWith('/') || relative.endsWith('/')) reject('name')
  const segments = relative.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.includes('..')) reject('name')
    if (utf8ByteLength(segment) > 180 || /[. ]$/.test(segment)) reject('name')
    if (WINDOWS_INVALID_FILENAME_RE.test(segment) || isWindowsReservedFilename(segment)) reject('name')
  }
  const leaf = segments[segments.length - 1]
  const { name, ext } = validateExportFilename(leaf)
  if (name !== leaf) reject('name')
  return { name: relative, ext }
}

export function validateFolderExportFiles(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_EXPORT_FOLDER_FILES) {
    reject('files')
  }
  const seenFiles = new Set()
  const seenDirectories = new Set()
  const validated = []
  let totalBytes = 0
  for (const entry of files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) reject('files')
    const { name, ext } = validateExportRelativePath(entry.relativeName)
    const parts = name.split('/')
    const keys = parts.map(part => part.normalize('NFC').toLowerCase())
    const folded = keys.join('/')
    if (seenFiles.has(folded) || seenDirectories.has(folded)) reject('duplicate', { name })
    let prefix = ''
    for (const key of keys.slice(0, -1)) {
      prefix = prefix ? `${prefix}/${key}` : key
      if (seenFiles.has(prefix)) reject('duplicate', { name })
    }
    seenFiles.add(folded)
    prefix = ''
    for (const key of keys.slice(0, -1)) {
      prefix = prefix ? `${prefix}/${key}` : key
      seenDirectories.add(prefix)
    }
    const bytes = validateExportContent(ext, validateExportBytes(entry.bytes, exportFileByteLimit(ext)))
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_EXPORT_FOLDER_TOTAL_BYTES) reject('size')
    validated.push({ name, ext, bytes })
  }
  return validated
}

const EXPORT_READBACK_CHUNK_BYTES = 1024 * 1024

async function verifyStagedExport(temporary, payload) {
  if (payload.length <= EXPORT_READBACK_CHUNK_BYTES) {
    const staged = await readFile(temporary)
    if (!staged.equals(payload)) reject('write')
    return
  }
  // Retain exact verification without allocating a second full-file Buffer.
  const chunk = Buffer.alloc(EXPORT_READBACK_CHUNK_BYTES)
  const staged = await open(temporary, 'r')
  try {
    for (let offset = 0; offset < payload.length;) {
      const { bytesRead } = await staged.read(chunk, 0, Math.min(chunk.length, payload.length - offset), offset)
      if (!bytesRead || !chunk.subarray(0, bytesRead).equals(payload.subarray(offset, offset + bytesRead))) reject('write')
      offset += bytesRead
    }
    const { bytesRead } = await staged.read(chunk, 0, 1, payload.length)
    if (bytesRead) reject('write')
  } finally {
    await staged.close()
  }
}

async function writeAtomicExportFile(target, bytes, extension) {
  // Keep an independent snapshot through open, write, sync and readback.
  // A caller may reuse its view while the staging file is being opened.
  const payload = validateExportContent(extension, Buffer.from(bytes))
  const temporary = path.join(path.dirname(target), `.futureox-export-${randomUUID()}.tmp`)
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0)
  const handle = await open(temporary, flags, 0o644)
  try {
    await handle.writeFile(payload)
    await handle.sync()
    await handle.close()
    await verifyStagedExport(temporary, payload)
    await rename(temporary, target)
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

export async function publishSingleExportFile(choice, bytes, { confirmReplace } = {}) {
  if (
    !choice ||
    typeof choice.basename !== 'string' ||
    !choice.basename ||
    choice.basename === '.' ||
    choice.basename === '..' ||
    choice.basename.includes('..') ||
    utf8ByteLength(choice.basename) > 200 ||
    /[. ]$/.test(choice.basename) ||
    WINDOWS_INVALID_FILENAME_RE.test(choice.basename) ||
    isWindowsReservedFilename(choice.basename)
  ) {
    reject('name')
  }
  if (typeof choice.directory !== 'string' || !path.isAbsolute(choice.directory)) reject('path')
  const normalizedExt = typeof choice.ext === 'string'
    ? choice.ext.trim().replace(/^\./, '').toLowerCase()
    : ''
  const actualExt = path.extname(choice.basename).slice(1).toLowerCase()
  if (!normalizedExt || !ALLOWED_SET.has(normalizedExt) || !actualExt || actualExt !== normalizedExt) {
    reject('extension', { actual: actualExt ? `.${actualExt}` : '' })
  }
  validateExportContent(normalizedExt, validateExportBytes(bytes, exportFileByteLimit(normalizedExt)))
  const directory = await realpath(choice.directory)
  const directoryInfo = await lstat(directory)
  if (!directoryInfo.isDirectory()) reject('path')
  const target = path.resolve(directory, choice.basename)
  if (path.relative(directory, target) !== choice.basename) reject('path')
  let existing = null
  try { existing = await lstat(target) }
  catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) reject('path')
  if (existing && (choice.appended || choice.pathChanged)) {
    if (typeof confirmReplace !== 'function') reject('exists')
    if (!(await confirmReplace())) reject('cancelled')
    existing = null
    try { existing = await lstat(target) }
    catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) reject('path')
  }
  await writeAtomicExportFile(target, bytes, normalizedExt)
  await syncExportDirectory(directory)
  return target
}

async function inspectFolderExportParent(directory, segments) {
  let current = directory
  for (const segment of segments) {
    current = path.join(current, segment)
    let info = null
    try { info = await lstat(current) }
    catch (error) {
      if (error?.code === 'ENOENT') return { complete: false, directory: current }
      throw error
    }
    if (info.isSymbolicLink()) reject('symlink')
    if (!info.isDirectory()) reject('path')
    if (await realpath(current) !== current) reject('symlink')
  }
  return { complete: true, directory: current }
}

export async function inspectFolderExportTargets(dirPath, validatedFiles) {
  if (typeof dirPath !== 'string' || !dirPath || dirPath.includes('\0') || !path.isAbsolute(dirPath)) {
    reject('path')
  }
  const directory = await realpath(dirPath)
  const directoryInfo = await lstat(directory)
  if (!directoryInfo.isDirectory()) reject('path')
  const plan = []
  const existingNames = []
  for (const item of validatedFiles) {
    const { name, ext } = validateExportRelativePath(item.name)
    const segments = name.split('/')
    const target = path.resolve(directory, ...segments)
    if (path.relative(directory, target) !== segments.join(path.sep)) reject('path')
    const parent = await inspectFolderExportParent(directory, segments.slice(0, -1))
    let existing = null
    if (parent.complete) {
      try { existing = await lstat(target) }
      catch (error) { if (error?.code !== 'ENOENT') throw error }
    }
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isFile()) reject('symlink')
      existingNames.push(name)
    }
    plan.push({ name, target, bytes: item.bytes, ext })
  }
  return { directory, directoryName: path.basename(directory), plan, existingNames }
}

async function prepareFolderExportTarget(directory, item, createdDirectories) {
  const segments = item.name.split('/')
  let current = directory
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment)
    let info = null
    try { info = await lstat(current) }
    catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (!info) {
      try {
        await mkdir(current, { mode: 0o755 })
        createdDirectories.push(current)
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
      try { info = await lstat(current) } catch (error) { if (error?.code === 'ENOENT') reject('path'); throw error }
    }
    if (info.isSymbolicLink()) reject('symlink')
    if (!info.isDirectory()) reject('path')
    if (await realpath(current) !== current) reject('path')
  }
  const target = path.resolve(directory, ...segments)
  if (path.relative(directory, target) !== segments.join(path.sep)) reject('path')
  return target
}

export async function commitFolderExport(inspection) {
  if (!Array.isArray(inspection?.plan) || !inspection.plan.length || inspection.plan.length > MAX_EXPORT_FOLDER_FILES) reject('files')
  for (const item of inspection.plan) validateExportRelativePath(item.name)
  const writtenNames = []
  const targets = []
  const createdDirectories = []
  for (const item of inspection.plan) {
    let target = ''
    try {
      target = await prepareFolderExportTarget(inspection.directory, item, createdDirectories)
      if (path.resolve(target) !== path.resolve(item.target)) reject('path')
      // Re-verify right before write to reduce TOCTOU symlink risk.
      let existing = null
      try { existing = await lstat(target) }
      catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (existing && (existing.isSymbolicLink() || !existing.isFile())) reject('symlink')
      await writeAtomicExportFile(target, item.bytes, item.ext)
    } catch (error) {
      for (const directory of [...createdDirectories].reverse()) await rmdir(directory).catch(() => {})
      if (writtenNames.length === 0) throw error
      await syncExportDirectory(inspection.directory)
      throw Object.assign(new Error('Folder export stopped after writing some files.', { cause: error }), {
        code: 'EXPORT_FOLDER_PARTIAL',
        writtenNames,
        failedName: item.name,
      })
    }
    writtenNames.push(item.name)
    targets.push(target)
  }
  await syncExportDirectory(inspection.directory)
  return {
    directory: inspection.directory,
    directoryName: inspection.directoryName,
    writtenNames,
    targets,
  }
}

// 1x1 transparent PNG fallback so Electron `webContents.startDrag` always
// receives a valid nativeImage icon even when dragging PDFs or SVGs.
const FALLBACK_DRAG_ICON_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
)

export function validateDragExportFiles(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_DRAG_EXPORT_FILES) {
    reject('files')
  }
  const seen = new Set()
  const validated = []
  let totalBytes = 0
  for (const entry of files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) reject('files')
    const rawName = entry.filename ?? entry.relativeName
    const { name, ext } = validateExportFilename(rawName)
    const folded = name.normalize('NFC').toLowerCase()
    if (seen.has(folded)) reject('duplicate', { name })
    seen.add(folded)
    const bytes = validateExportContent(ext, validateExportBytes(entry.bytes, exportFileByteLimit(ext)))
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_DRAG_EXPORT_TOTAL_BYTES) reject('size')
    validated.push({ name, ext, bytes })
  }
  return validated
}

export function buildDragExportIcon(iconPng, nativeImage) {
  if (iconPng !== undefined) {
    const bytes = validateExportBytes(iconPng, MAX_DRAG_ICON_BYTES)
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      const candidate = nativeImage.createFromBuffer(bytes)
      if (!candidate.isEmpty()) {
        const { width, height } = candidate.getSize()
        if (width > 128 || height > 128) {
          return candidate.resize(width >= height ? { width: 128 } : { height: 128 })
        }
        return candidate
      }
    }
  }
  return nativeImage.createFromBuffer(FALLBACK_DRAG_ICON_PNG)
}

const DRAG_EXPORT_BATCH_DIR_RE = /^drag-export-batch-\d{15}-\d{8}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const dragExportRootQueues = new Map()
let lastDragBatchTimestamp = 0
let dragBatchSequence = 0

export function isManagedDragExportBatchName(name) {
  return typeof name === 'string' && DRAG_EXPORT_BATCH_DIR_RE.test(name)
}

function nextDragExportBatchName() {
  const now = Date.now()
  if (now > lastDragBatchTimestamp) {
    lastDragBatchTimestamp = now
    dragBatchSequence = 0
  } else {
    dragBatchSequence += 1
    if (dragBatchSequence > 99_999_999) {
      lastDragBatchTimestamp += 1
      dragBatchSequence = 0
    }
  }
  const timestampPart = String(lastDragBatchTimestamp).padStart(15, '0')
  const sequencePart = String(dragBatchSequence).padStart(8, '0')
  return `${DRAG_EXPORT_BATCH_PREFIX}${timestampPart}-${sequencePart}-${randomUUID()}`
}

function runSerializedDragExportTask(dragRoot, task) {
  const previous = dragExportRootQueues.get(dragRoot) ?? Promise.resolve()
  const result = previous.then(task, task)
  const cleanup = () => {
    if (dragExportRootQueues.get(dragRoot) === settled) {
      dragExportRootQueues.delete(dragRoot)
    }
  }
  const settled = result.then(cleanup, cleanup)
  dragExportRootQueues.set(dragRoot, settled)
  return result
}

async function ensureDragExportRoot(dragRoot) {
  let rootInfo = null
  try {
    rootInfo = await lstat(dragRoot)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (!rootInfo) {
    try {
      await mkdir(dragRoot, { mode: 0o700 })
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
    rootInfo = await lstat(dragRoot)
  }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) reject('symlink')
}

async function pruneManagedDragExportBatches(dragRoot, maxRetainedBatches, protectedBatchName) {
  const entries = await readdir(dragRoot, { withFileTypes: true })
  const managedDirs = entries
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && isManagedDragExportBatchName(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const excess = managedDirs.length - maxRetainedBatches
  if (excess <= 0) return
  let removed = 0
  for (const name of managedDirs) {
    if (removed >= excess) break
    if (name === protectedBatchName) continue
    const candidate = path.resolve(dragRoot, name)
    if (path.relative(dragRoot, candidate) !== name) continue
    try {
      const info = await lstat(candidate)
      if (info.isSymbolicLink() || !info.isDirectory()) continue
      await rm(candidate, { recursive: true, force: true })
      removed += 1
    } catch {
      // Best-effort bounded pruning; continue scanning older managed batches.
    }
  }
}

/** Stage validated export files in an isolated host-owned temp directory for
 * Electron `webContents.startDrag`. Never exposes host paths to the renderer. */
export async function stageDragExportFiles(
  baseTempDir,
  files,
  maxRetainedBatches = DEFAULT_MAX_DRAG_EXPORT_BATCHES,
) {
  const validated = validateDragExportFiles(files)
  if (!Number.isSafeInteger(maxRetainedBatches) || maxRetainedBatches < 1) {
    reject('limit')
  }
  if (typeof baseTempDir !== 'string' || !baseTempDir || baseTempDir.includes('\0') || !path.isAbsolute(baseTempDir)) {
    reject('path')
  }
  const rootParent = await realpath(baseTempDir)
  const rootParentInfo = await lstat(rootParent)
  if (!rootParentInfo.isDirectory()) reject('path')
  const dragRoot = path.join(rootParent, DRAG_EXPORT_DIR_NAME)

  return runSerializedDragExportTask(dragRoot, async () => {
    await ensureDragExportRoot(dragRoot)
    const batchName = nextDragExportBatchName()
    const batchDir = path.join(dragRoot, batchName)
    await mkdir(batchDir, { mode: 0o700 })
    const stagedPaths = []
    const names = []
    try {
      for (const item of validated) {
        const target = path.resolve(batchDir, item.name)
        if (path.relative(batchDir, target) !== item.name) reject('path')
        await writeAtomicExportFile(target, item.bytes, item.ext)
        stagedPaths.push(target)
        names.push(item.name)
      }
    } catch (error) {
      await rm(batchDir, { recursive: true, force: true }).catch(() => {})
      throw error
    }
    try {
      await pruneManagedDragExportBatches(dragRoot, maxRetainedBatches, batchName)
    } catch { /* best-effort bounded pruning */ }
    return { batchDir, paths: stagedPaths, names }
  })
}

export function startValidatedExportDrag(webContents, staged, icon) {
  const payload = staged.paths.length === 1
    ? { file: staged.paths[0], icon }
    : { file: staged.paths[0], files: staged.paths, icon }
  webContents.startDrag(payload)
  return { fileCount: staged.paths.length, names: staged.names }
}

export function folderExportFailure(error, text) {
  if (error?.code === 'EXPORT_FOLDER_PARTIAL') {
    return {
      status: 'error',
      code: 'EXPORT_FOLDER_PARTIAL',
      message: text.exportFolderPartial(error.writtenNames, error.failedName),
      writtenFiles: error.writtenNames,
      failedFile: error.failedName,
    }
  }
  if (error?.code === 'EXPORT_SAVE_REJECTED') {
    return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message: text.exportSaveRejected }
  }
  throw error
}
