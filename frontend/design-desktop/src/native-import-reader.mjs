import path from 'node:path'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES, useFileBackedSource } from './document-capacity.mjs'
import { applyWindowProgress } from './window-integration.mjs'
export function createNativeImportReader({ app, workspaceRoots, largeDocuments, IMPORT_INPUT_MAX_BYTES, IMPORT_IMAGE_EXTENSIONS, IMPORT_DESIGN_EXTENSIONS, RASTER_IMPORT_BYTE_LIMIT, SVG_IMPORT_BYTE_LIMIT, IMPORT_FONT_EXTENSIONS, IMPORT_FONT_BYTE_LIMIT, getWindow, profileRoots }) {
  async function assertNoAncestorSymlinks(targetDir) {
    let current = path.resolve(targetDir)
    for (let depth = 0; ; depth++) {
      const parent = path.dirname(current)
      if (parent === current) return
      if (depth >= 128) throw Object.assign(new Error('Selected path is too deep'), { code: 'INVALID_PATH' })
      const allowMacOsRootSymlink = process.platform === 'darwin' && (current === '/var' || current === '/tmp')
      if (!allowMacOsRootSymlink) {
        const info = await lstat(current)
        if (info.isSymbolicLink() || !info.isDirectory()) {
          throw Object.assign(new Error('Selected path traverses a symbolic link'), { code: 'INVALID_PATH' })
        }
      }
      current = parent
    }
  }
  function hasHiddenPathSegment(targetPath) {
    const parsed = path.parse(targetPath)
    const rest = targetPath.slice(parsed.root.length)
    return rest.split(/[\\/]+/).some(segment => segment.startsWith('.'))
  }
  function isInsideDirectory(candidate, dir) {
    if (!dir) return false
    const rel = path.relative(dir, candidate)
    return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
  }
  async function admitPickedFilePath(rawPath, allowedExtensions, { allowAncestorSymlinks = false } = {}) {
    if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > 32768 || rawPath.includes('\0') || !path.isAbsolute(rawPath)) {
      throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
    }
    const ext = path.extname(rawPath).toLowerCase()
    if (!allowedExtensions.has(ext)) {
      throw Object.assign(new Error('Unsupported native file format'), { code: 'UNSUPPORTED_FORMAT' })
    }
    const leafInfo = await lstat(rawPath, { bigint: true }).catch(error => {
      if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected file not found'), { code: 'NOT_FOUND' })
      throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
    })
    if (leafInfo.isSymbolicLink() || !leafInfo.isFile()) {
      throw Object.assign(new Error('Symbolic links and non-regular files are not supported'), { code: 'INVALID_PATH' })
    }
    if (!allowAncestorSymlinks) {
      await assertNoAncestorSymlinks(path.dirname(rawPath))
    }
    const resolvedParent = await realpath(path.dirname(rawPath)).catch(error => {
      if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected file not found'), { code: 'NOT_FOUND' })
      throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
    })
    const parentInfo = await lstat(resolvedParent).catch(() => null)
    if (!parentInfo || parentInfo.isSymbolicLink() || !parentInfo.isDirectory()) {
      throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
    }
    const resolved = path.join(resolvedParent, path.basename(rawPath))
    const recheck = await lstat(resolved, { bigint: true })
    if (recheck.isSymbolicLink() || !recheck.isFile() || recheck.dev !== leafInfo.dev || recheck.ino !== leafInfo.ino) {
      throw Object.assign(new Error('Selected file changed during admission'), { code: 'INVALID_PATH' })
    }
    if (hasHiddenPathSegment(rawPath) || hasHiddenPathSegment(resolved)) {
      throw Object.assign(new Error('Hidden files and directories cannot be opened directly'), { code: 'INVALID_PATH' })
    }
    const privateRoots = new Set()
    for (const candidate of [app.getPath('userData'), ...profileRoots(), workspaceRoots.current?.storagePath]) {
      if (typeof candidate === 'string' && candidate) {
        privateRoots.add(await realpath(candidate).catch(() => path.resolve(candidate)))
      }
    }
    for (const dir of privateRoots) {
      if (isInsideDirectory(resolved, dir)) {
        throw Object.assign(new Error('Application profile files cannot be opened directly'), { code: 'INVALID_PATH' })
      }
    }
    return resolved
  }

  async function readNativeImport(selected, { allowAncestorSymlinks = false, imageBytesRemaining = IMPORT_INPUT_MAX_BYTES } = {}) {
    const extension = path.extname(typeof selected === 'string' ? selected : '').toLowerCase()
    const isImage = IMPORT_IMAGE_EXTENSIONS.has(extension)
    const allowedExtensions = isImage ? IMPORT_IMAGE_EXTENSIONS : IMPORT_DESIGN_EXTENSIONS
    const verified = await admitPickedFilePath(selected, allowedExtensions, { allowAncestorSymlinks })
    const info = await lstat(verified, { bigint: true })
    if (info.isSymbolicLink() || !info.isFile()) {
      throw Object.assign(new Error('Selected path is not a regular file'), { code: 'INVALID_PATH' })
    }
    const fileSize = Number(info.size)
    if (!Number.isSafeInteger(fileSize) || fileSize < 0) {
      throw Object.assign(new Error('Invalid file size'), { code: 'INVALID_PATH' })
    }
    if (useFileBackedSource(extension, fileSize)) {
      const opened = await largeDocuments.open(undefined, verified)
      if (opened?.status === 'ok') return { status: 'ok', kind: 'large', displayName: path.basename(verified), large: opened, resolvedPath: verified }
      return opened
    }
    const limit = isImage
      ? RASTER_IMPORT_BYTE_LIMIT
      : extension === '.svg' || extension === '.svgz'
        ? SVG_IMPORT_BYTE_LIMIT
        : extension === '.fig' || extension === '.jam' || extension === '.deck' || extension === '.pdf'
          ? Math.min(IMPORT_INPUT_MAX_BYTES, DOCUMENT_MEMORY_BYTES)
          : DOCUMENT_BYTE_LIMIT
    if (fileSize > limit) {
      if (isImage) {
        const size = limit % (1024 * 1024) === 0 ? `${limit / (1024 * 1024)} MB` : `${limit} bytes`
        throw Object.assign(new Error(`Selected image exceeds the ${size} import limit`), { code: 'IMAGE_TOO_LARGE' })
      }
      throw Object.assign(new Error('Selected file exceeds the current working-memory allowance'), { code: 'DOCUMENT_TOO_LARGE' })
    }
    if (isImage && fileSize > imageBytesRemaining) {
      throw Object.assign(new Error('Selected images exceed the total import limit'), { code: 'IMPORT_INPUT_LIMIT' })
    }
    const openFlags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0))
    const file = await open(verified, openFlags).catch(error => {
      if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected file not found'), { code: 'NOT_FOUND' })
      if (error?.code === 'EACCES' || error?.code === 'EPERM') throw Object.assign(new Error('Selected file is not readable'), { code: 'EACCES' })
      throw error
    })
    const changed = () => Object.assign(new Error('Selected file changed while opening'), { code: 'FILE_CHANGED' })
    const trackProgress = fileSize >= 1024 * 1024
    if (trackProgress) applyWindowProgress(getWindow(), 0.05)
    try {
      const sameFile = current => current.isFile() && current.dev === info.dev && current.ino === info.ino &&
        current.size === info.size && current.mtimeNs === info.mtimeNs
      if (!sameFile(await file.stat({ bigint: true }))) throw changed()
      const bytes = fileSize === 0 ? new Uint8Array(0) : new Uint8Array(Buffer.allocUnsafeSlow(fileSize).buffer, 0, fileSize)
      let offset = 0
      while (offset < bytes.byteLength) {
        const { bytesRead } = await file.read(bytes, offset, bytes.byteLength - offset, offset)
        if (!bytesRead) throw changed()
        offset += bytesRead
        if (trackProgress && bytes.byteLength > 0) {
          applyWindowProgress(getWindow(), Math.min(1, offset / bytes.byteLength))
        }
      }
      if (!sameFile(await file.stat({ bigint: true }))) throw changed()
      return {
        status: 'ok',
        kind: isImage ? 'image' : 'import',
        displayName: path.basename(verified),
        bytes,
        resolvedPath: verified,
      }
    } finally {
      if (trackProgress) applyWindowProgress(getWindow(), -1)
      await file.close()
    }
  }
  async function readPickedFontFile(selected) {
    const verified = await admitPickedFilePath(selected, IMPORT_FONT_EXTENSIONS, { allowAncestorSymlinks: true })
    const info = await lstat(verified, { bigint: true })
    if (info.isSymbolicLink() || !info.isFile()) {
      throw Object.assign(new Error('Selected font path is not a regular file'), { code: 'INVALID_PATH' })
    }
    const fileSize = Number(info.size)
    if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
      throw Object.assign(new Error('Invalid font file size'), { code: 'INVALID_PATH' })
    }
    if (fileSize > IMPORT_FONT_BYTE_LIMIT) {
      throw Object.assign(new Error(`Selected font exceeds the ${Math.round(IMPORT_FONT_BYTE_LIMIT / 1024 / 1024)} MB import limit`), { code: 'FONT_TOO_LARGE' })
    }
    const openFlags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0))
    const file = await open(verified, openFlags).catch(error => {
      if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected font file not found'), { code: 'NOT_FOUND' })
      if (error?.code === 'EACCES' || error?.code === 'EPERM') throw Object.assign(new Error('Selected font file is not readable'), { code: 'EACCES' })
      throw error
    })
    const changed = () => Object.assign(new Error('Selected font file changed while opening'), { code: 'FILE_CHANGED' })
    try {
      const sameFile = current => current.isFile() && current.dev === info.dev && current.ino === info.ino &&
        current.size === info.size && current.mtimeNs === info.mtimeNs
      if (!sameFile(await file.stat({ bigint: true }))) throw changed()
      const bytes = fileSize === 0 ? new Uint8Array(0) : new Uint8Array(Buffer.allocUnsafeSlow(fileSize).buffer, 0, fileSize)
      let offset = 0
      while (offset < bytes.byteLength) {
        const { bytesRead } = await file.read(bytes, offset, bytes.byteLength - offset, offset)
        if (!bytesRead) throw changed()
        offset += bytesRead
      }
      if (!sameFile(await file.stat({ bigint: true }))) throw changed()
      return { displayName: path.basename(verified), bytes }
    } finally {
      await file.close()
    }
  }

  return { admitPickedFilePath, readNativeImport, readPickedFontFile }
}
