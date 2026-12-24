import path from 'node:path'

const NATIVE_PENDING_IMPORT_EXTENSIONS = new Set(['.sketch', '.fig'])
export function isNativeOpenablePath(filePath) {
  if (typeof filePath !== 'string' || filePath.length > 32 * 1024 || filePath.includes('\0') || !path.isAbsolute(filePath)) return false
  const ext = path.extname(filePath).toLowerCase()
  return ext === '.fd' || NATIVE_PENDING_IMPORT_EXTENSIONS.has(ext)
}
