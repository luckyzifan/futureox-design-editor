// Host-validated atomic writes for single-file Save dialogs and multi-asset
// folder exports. Rejects traversal, path separators, NUL/control characters,
// Windows reserved names, disallowed extensions, and symlink escapes before
// touching disk. Never exposes arbitrary paths back to the renderer.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { syncExportDirectory } from './product-export.mjs'

export const MAX_EXPORT_FILE_BYTES = 64 * 1024 * 1024
export const MAX_EXPORT_FOLDER_FILES = 256
export const MAX_EXPORT_FOLDER_TOTAL_BYTES = 128 * 1024 * 1024
export const MAX_DRAG_EXPORT_FILES = 16
export const MAX_DRAG_EXPORT_TOTAL_BYTES = 64 * 1024 * 1024
export const MAX_DRAG_ICON_BYTES = 2 * 1024 * 1024
export const DRAG_EXPORT_DIR_NAME = 'futureox-drag-exports'
export const ALLOWED_EXPORT_EXTENSIONS = Object.freeze([
  'png', 'jpg', 'jpeg', 'webp', 'svg', 'svgz', 'pdf', 'tiff', 'tif', 'heic', 'fig', 'sketch', 'html', 'css', 'zip',
])

const ALLOWED_SET = new Set(ALLOWED_EXPORT_EXTENSIONS)
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i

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

export function validateExportFilename(raw) {
  if (typeof raw !== 'string') reject('name')
  const name = raw.trim()
  if (!name || name.length > 180) reject('name')
  if (name === '.' || name === '..' || name.includes('..')) reject('name')
  if (/[\u0000-\u001f\u007f\\/:*?"<>|]/.test(name)) reject('name')
  if (path.basename(name) !== name) reject('name')
  if (WINDOWS_RESERVED_RE.test(name)) reject('name')
  const ext = path.extname(name).slice(1).toLowerCase()
  if (!ext || !ALLOWED_SET.has(ext)) reject('extension', { actual: ext ? `.${ext}` : '' })
  return { name, ext }
}

export function sanitizeDefaultExportName(raw) {
  if (typeof raw !== 'string') reject('name')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('/') || trimmed.includes('\\')) reject('name')
  return validateExportFilename(trimmed)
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
  if (!path.extname(selected)) {
    selected += `.${defaultExt}`
    appended = true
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
    basename.length > 200 ||
    /[\u0000-\u001f\u007f\\/]/.test(basename) ||
    WINDOWS_RESERVED_RE.test(basename)
  ) {
    reject('name', { actual: `.${actualExt}` })
  }
  return { directory: path.dirname(selected), basename, appended, ext: actualExt }
}

export function validateFolderExportFiles(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_EXPORT_FOLDER_FILES) {
    reject('files')
  }
  const seen = new Set()
  const validated = []
  let totalBytes = 0
  for (const entry of files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) reject('files')
    const { name, ext } = validateExportFilename(entry.relativeName)
    const folded = name.normalize('NFC').toLowerCase()
    if (seen.has(folded)) reject('duplicate', { name })
    seen.add(folded)
    const bytes = validateExportBytes(entry.bytes, MAX_EXPORT_FILE_BYTES)
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_EXPORT_FOLDER_TOTAL_BYTES) reject('size')
    validated.push({ name, ext, bytes })
  }
  return validated
}

async function writeAtomicExportFile(target, bytes) {
  const payload = Buffer.from(bytes)
  const temporary = path.join(path.dirname(target), `.futureox-export-${randomUUID()}.tmp`)
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0)
  const handle = await open(temporary, flags, 0o644)
  try {
    await handle.writeFile(payload)
    await handle.sync()
    await handle.close()
    const staged = await readFile(temporary)
    if (!staged.equals(payload)) reject('write')
    await rename(temporary, target)
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

export async function publishSingleExportFile(choice, bytes) {
  const directory = await realpath(choice.directory)
  const directoryInfo = await lstat(directory)
  if (!directoryInfo.isDirectory()) reject('path')
  const target = path.resolve(directory, choice.basename)
  if (path.relative(directory, target) !== choice.basename) reject('path')
  let existing = null
  try { existing = await lstat(target) }
  catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) reject('path')
  if (existing && choice.appended) reject('exists')
  await writeAtomicExportFile(target, bytes)
  await syncExportDirectory(directory)
  return target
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
    const target = path.resolve(directory, item.name)
    if (path.relative(directory, target) !== item.name) reject('path')
    let existing = null
    try { existing = await lstat(target) }
    catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isFile()) reject('symlink')
      existingNames.push(item.name)
    }
    plan.push({ name: item.name, target, bytes: item.bytes })
  }
  return { directory, directoryName: path.basename(directory), plan, existingNames }
}

export async function commitFolderExport(inspection) {
  const writtenNames = []
  const targets = []
  for (const item of inspection.plan) {
    // Re-verify right before write to reduce TOCTOU symlink risk.
    let existing = null
    try { existing = await lstat(item.target) }
    catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) reject('symlink')
    await writeAtomicExportFile(item.target, item.bytes)
    writtenNames.push(item.name)
    targets.push(item.target)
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
    const bytes = validateExportBytes(entry.bytes, MAX_EXPORT_FILE_BYTES)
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

/** Stage validated export files in an isolated host-owned temp directory for
 * Electron `webContents.startDrag`. Never exposes host paths to the renderer. */
export async function stageDragExportFiles(baseTempDir, files, maxRetainedBatches = 8) {
  const validated = validateDragExportFiles(files)
  if (typeof baseTempDir !== 'string' || !baseTempDir || !path.isAbsolute(baseTempDir)) {
    reject('path')
  }
  const rootParent = await realpath(baseTempDir)
  const dragRoot = path.join(rootParent, DRAG_EXPORT_DIR_NAME)
  await mkdir(dragRoot, { recursive: true, mode: 0o700 })
  const rootInfo = await lstat(dragRoot)
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) reject('symlink')
  // Prune oldest staging batches beyond the bounded retention window.
  try {
    const entries = await readdir(dragRoot, { withFileTypes: true })
    const dirs = entries.filter(e => e.isDirectory()).map(e => e.name).sort()
    while (dirs.length >= maxRetainedBatches) {
      const oldest = dirs.shift()
      if (oldest) await rm(path.join(dragRoot, oldest), { recursive: true, force: true }).catch(() => {})
    }
  } catch { /* best-effort bounded pruning */ }
  const batchName = `${String(Date.now()).padStart(15, '0')}-${randomUUID()}`
  const batchDir = path.join(dragRoot, batchName)
  await mkdir(batchDir, { mode: 0o700 })
  const stagedPaths = []
  const names = []
  try {
    for (const item of validated) {
      const target = path.resolve(batchDir, item.name)
      if (path.relative(batchDir, target) !== item.name) reject('path')
      await writeAtomicExportFile(target, item.bytes)
      stagedPaths.push(target)
      names.push(item.name)
    }
  } catch (error) {
    await rm(batchDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return { batchDir, paths: stagedPaths, names }
}

export function startValidatedExportDrag(webContents, staged, icon) {
  const payload = staged.paths.length === 1
    ? { file: staged.paths[0], icon }
    : { file: staged.paths[0], files: staged.paths, icon }
  webContents.startDrag(payload)
  return { fileCount: staged.paths.length, names: staged.names }
}
