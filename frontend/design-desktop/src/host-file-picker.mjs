// Host-owned generic bounded file picker. Only bounded bytes, display names,
// optional relative paths and opaque source/reveal tokens cross back to the renderer.
import { constants as fsConstants, existsSync } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const PICK_FILES_MAX_COUNT = 16
const PICK_FILES_MAX_TOTAL_BYTES = 128 * 1024 * 1024
const PICK_DIRECTORY_MAX_FILES = 128
const PICK_DIRECTORY_MAX_DEPTH = 4
const PICK_SOURCE_TOKEN_LIMIT = 256
const PICK_SOURCE_UNAVAILABLE_FALLBACK = Object.freeze({
  en: 'The local source file is no longer available.',
  'zh-CN': '本地源文件已不可用',
})
const pickedSourcePaths = new Map()

function rememberPickedSourcePath(filePath) {
  const token = randomUUID()
  if (pickedSourcePaths.size >= PICK_SOURCE_TOKEN_LIMIT) {
    const oldest = pickedSourcePaths.keys().next().value
    if (oldest !== undefined) pickedSourcePaths.delete(oldest)
  }
  pickedSourcePaths.set(token, filePath)
  return token
}

export function pickedSourcePath(token) {
  if (typeof token !== 'string' || !/^[0-9a-f-]{36}$/i.test(token)) return undefined
  return pickedSourcePaths.get(token)
}

export function pickedSourceExists(token) {
  const target = pickedSourcePath(token)
  if (!target) return false
  try { return existsSync(target) } catch { return false }
}
function normalizePickFilters(value, text) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 8) throw new Error('Invalid file picker filters')
  const filters = []
  let total = 0
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).some(key => key !== 'name' && key !== 'extensions')) {
      throw new Error('Invalid file picker filters')
    }
    if (!Array.isArray(entry.extensions) || entry.extensions.length === 0 || entry.extensions.length > 64) {
      throw new Error('Invalid file picker filters')
    }
    const extensions = []
    for (const extension of entry.extensions) {
      if (typeof extension !== 'string' || !/^(?:\*|[A-Za-z0-9][A-Za-z0-9.+_-]{0,31})$/.test(extension)) {
        throw new Error('Invalid file picker filters')
      }
      if (extension === '*' && entry.extensions.length !== 1) throw new Error('Invalid file picker filters')
      if (!extensions.includes(extension)) extensions.push(extension)
    }
    total += extensions.length
    if (total > 128) throw new Error('Invalid file picker filters')
    const name = typeof entry.name === 'string'
      ? entry.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80)
      : ''
    filters.push({ name: name || text.allFilesFilter, extensions })
  }
  return filters
}
async function readPickedGenericFile(admitPickedFilePath, rawPath, remainingBytes, allowedExtensions = null) {
  if (remainingBytes <= 0) throw Object.assign(new Error('Selected files exceed the import limit'), { code: 'IMPORT_INPUT_LIMIT' })
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 32768 || rawPath.includes('\0') || !path.isAbsolute(rawPath)) {
    throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
  }
  const extension = path.extname(rawPath).toLowerCase()
  const restricted = allowedExtensions && !allowedExtensions.has('*')
  if (restricted) {
    const bareExtension = extension.slice(1)
    if (!bareExtension || !allowedExtensions.has(bareExtension)) {
      throw Object.assign(new Error('Selected file extension is not allowed'), { code: 'INVALID_FILE_TYPE' })
    }
  }
  const admittedExtensions = restricted
    ? new Set([...allowedExtensions].map(ext => `.${ext}`))
    : new Set([extension])
  const verified = await admitPickedFilePath(rawPath, admittedExtensions, { allowAncestorSymlinks: true })
  const info = await lstat(verified, { bigint: true })
  if (info.isSymbolicLink() || !info.isFile()) {
    throw Object.assign(new Error('Selected path is not a regular file'), { code: 'INVALID_PATH' })
  }
  const size = Number(info.size)
  if (!Number.isSafeInteger(size) || size < 0 || size > remainingBytes) {
    throw Object.assign(new Error('Selected files exceed the import limit'), { code: 'IMPORT_INPUT_LIMIT' })
  }
  const openFlags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0))
  const file = await open(verified, openFlags)
  const changed = () => Object.assign(new Error('Selected file changed while reading'), { code: 'FILE_CHANGED' })
  try {
    const sameFile = current => current.isFile() && current.dev === info.dev && current.ino === info.ino &&
      current.size === info.size && current.mtimeNs === info.mtimeNs
    if (!sameFile(await file.stat({ bigint: true }))) throw changed()
    const bytes = new Uint8Array(size)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesRead } = await file.read(bytes, offset, bytes.byteLength - offset, offset)
      if (!bytesRead) throw changed()
      offset += bytesRead
    }
    if (!sameFile(await file.stat({ bigint: true }))) throw changed()
    return { displayName: path.basename(verified), bytes, sourcePath: verified }
  } finally {
    await file.close()
  }
}
async function readPickedDirectoryFiles(admitPickedFilePath, selected, filters) {
  if (typeof selected !== 'string' || !selected || selected.length > 32768 || selected.includes('\0') || !path.isAbsolute(selected)) {
    throw Object.assign(new Error('Invalid selected folder'), { code: 'INVALID_PATH' })
  }
  let root
  try { root = await realpath(selected) } catch { throw Object.assign(new Error('Selected folder was not found'), { code: 'NOT_FOUND' }) }
  const rootInfo = await lstat(root)
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw Object.assign(new Error('Selected path is not a folder'), { code: 'INVALID_PATH' })
  }
  const allowed = filters.length ? new Set(filters.flatMap(filter => filter.extensions.map(ext => ext.toLowerCase()))) : null
  const files = []
  let remaining = PICK_FILES_MAX_TOTAL_BYTES
  async function walk(directory, prefix, depth) {
    if (files.length >= PICK_DIRECTORY_MAX_FILES || depth > PICK_DIRECTORY_MAX_DEPTH) return
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (files.length >= PICK_DIRECTORY_MAX_FILES) return
      if (!entry.name || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = path.join(directory, entry.name)
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const info = await lstat(full)
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        await walk(full, relative, depth + 1)
        continue
      }
      if (!info.isFile()) continue
      const extension = path.extname(entry.name).toLowerCase().slice(1)
      if (allowed && !allowed.has('*') && !allowed.has(extension)) continue
      const read = await readPickedGenericFile(admitPickedFilePath, full, remaining, allowed)
      remaining -= read.bytes.byteLength
      const { sourcePath: _sourcePath, ...portableRead } = read
      files.push({ ...portableRead, relativePath: relative, sourcePath: full })
    }
  }
  await walk(root, '', 0)
  return { status: 'ok', files }
}
export function registerHostFilePicker({
  register, fileDialog, getWindow, getLocale, getText, record, cancelled, admitPickedFilePath, shell,
}) {
  const portable = file => {
    const { sourcePath, ...rest } = file
    if (!sourcePath) return rest
    const token = rememberPickedSourcePath(sourcePath)
    return { ...rest, sourceToken: token, revealToken: token }
  }
  const reveal = async token => {
    const target = pickedSourcePath(token)
    const locale = getLocale()
    const text = getText(locale)
    const fallbackMessage = PICK_SOURCE_UNAVAILABLE_FALLBACK[locale] ?? PICK_SOURCE_UNAVAILABLE_FALLBACK['zh-CN']
    const message = typeof text?.pickSourceUnavailable === 'string' && text.pickSourceUnavailable
      ? text.pickSourceUnavailable
      : fallbackMessage
    if (!target || typeof shell?.showItemInFolder !== 'function') {
      return { status: 'error', code: 'PICKED_SOURCE_UNAVAILABLE', message }
    }
    try { await shell.showItemInFolder(target) }
    catch { return { status: 'error', code: 'PICKED_SOURCE_REVEAL_FAILED', message } }
    return { status: 'ok' }
  }
  register('reveal-picked-file', value => reveal(record(value, ['token']).token), false)
  register('picked-file-exists', async (value) => {
    const { token } = record(value, ['token'])
    return { status: 'ok', exists: pickedSourceExists(token) }
  }, false)
  register('picked-file-reveal', async value => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => k !== 'token') ||
        typeof value.token !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.token)) throw new Error('Invalid reveal token')
    return reveal(value.token)
  })
  register('pick-files', async (value) => {
    const params = value === undefined ? {} : record(value, ['filters', 'multiple', 'directory'])
    const text = getText(getLocale())
    const filters = normalizePickFilters(params.filters, text)
    if (params.multiple !== undefined && typeof params.multiple !== 'boolean') throw new Error('Invalid file picker options')
    if (params.directory !== undefined && typeof params.directory !== 'boolean') throw new Error('Invalid file picker options')
    const directory = params.directory === true
    const multiple = directory || params.multiple === true
    const selection = await fileDialog.showOpenDialog(getWindow(), {
      title: directory ? text.chooseFolderTitle : multiple ? text.chooseFilesTitle : text.chooseFileTitle,
      buttonLabel: directory ? text.chooseFolderAction : multiple ? text.chooseFilesAction : text.chooseFileAction,
      properties: directory ? ['openDirectory'] : ['openFile', ...(multiple ? ['multiSelections'] : [])],
      ...(filters.length ? { filters } : {}),
    })
    if (selection.canceled || !selection.filePaths?.length) return cancelled()
    if (directory) {
      const result = await readPickedDirectoryFiles(admitPickedFilePath, selection.filePaths[0], filters)
      return result.status === 'ok' ? { ...result, files: result.files.map(portable) } : result
    }
    if (!multiple && selection.filePaths.length > 1) throw new Error('Only one file may be selected')
    if (selection.filePaths.length > PICK_FILES_MAX_COUNT) {
      throw Object.assign(new Error('Too many files selected'), { code: 'IMPORT_COUNT_LIMIT' })
    }
    const allowed = filters.length ? new Set(filters.flatMap(filter => filter.extensions.map(ext => ext.toLowerCase()))) : null
    const files = []
    let remaining = PICK_FILES_MAX_TOTAL_BYTES
    for (const selected of selection.filePaths) {
      const read = await readPickedGenericFile(admitPickedFilePath, selected, remaining, allowed)
      remaining -= read.bytes.byteLength
      files.push(portable(read))
    }
    return { status: 'ok', files }
  })
}
