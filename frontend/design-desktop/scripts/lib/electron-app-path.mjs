// fileURLToPath() of a directory URL keeps the trailing separator. On Windows,
// Playwright quotes that app path and the final backslash escapes the closing
// quote, so the desktop process never reaches its main module. path.resolve
// drops a non-root trailing separator. A root such as C:\ still ends in a
// separator and cannot be quoted, so it is refused.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function pathApi(platformPath) {
  if (
    !platformPath ||
    typeof platformPath.isAbsolute !== 'function' ||
    typeof platformPath.parse !== 'function' ||
    typeof platformPath.resolve !== 'function'
  ) throw new TypeError('Electron app path requires a path implementation')
  return platformPath
}

export function normalizeElectronAppPath(input, platformPath = path) {
  const api = pathApi(platformPath)
  if (typeof input !== 'string' || input.length === 0 || input.includes('\0')) {
    throw new TypeError('Electron app path must be a non-empty string')
  }
  if (!api.isAbsolute(input)) throw new Error('Electron app path must be absolute')
  const resolved = api.resolve(input)
  if (resolved === api.parse(resolved).root || /[\\/]$/.test(resolved)) {
    throw new Error('Electron app path cannot keep a trailing separator')
  }
  return resolved
}

export function electronAppDirectory(moduleUrl, relative = '..') {
  if (typeof relative !== 'string' || relative.length === 0 || relative.includes('\0')) {
    throw new TypeError('Electron app directory relative must be a non-empty string')
  }
  return normalizeElectronAppPath(fileURLToPath(new URL(relative, moduleUrl)))
}

export function electronLaunchArgs(appPath, extraArgs = [], platformPath = path) {
  if (!Array.isArray(extraArgs)) throw new TypeError('Electron launch flags must be an array')
  for (const flag of extraArgs) {
    if (typeof flag !== 'string' || flag.includes('\0')) throw new TypeError('Electron launch flags must be strings')
  }
  return [normalizeElectronAppPath(appPath, platformPath), ...extraArgs]
}
