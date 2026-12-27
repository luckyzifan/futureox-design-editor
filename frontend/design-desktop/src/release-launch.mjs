// Host launch policy for a packaged acceptance profile and for opening
// supported design paths (.fd, .fig, .sketch) that Linux/Windows put on argv.
// The renderer never chooses these paths.
import path from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'

const PROFILE_FLAG = '--desktop-acceptance-profile='
export const LAUNCH_FILE_EXTENSIONS = Object.freeze(new Set(['.fd', '.fig', '.sketch']))

function isWindowsUncOrDevicePath(value) {
  return typeof value === 'string' && /^[\\/]{2}/.test(value)
}

function normalizeForPlatformCompare(value, pathApi, platform) {
  const normalized = pathApi.normalize(value)
  const root = pathApi.parse(normalized).root
  const trimmed = normalized.length > root.length && normalized.endsWith(pathApi.sep)
    ? normalized.slice(0, -1)
    : normalized
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

function isFilesystemRoot(value, pathApi) {
  const normalized = pathApi.normalize(value)
  const root = pathApi.parse(normalized).root
  return Boolean(root) && normalized === root
}

export function isSupportedLaunchFilePath(value, platform = process.platform) {
  if (typeof value !== 'string' || value.startsWith('-')) return false
  if (value.length > 32 * 1024 || value.includes('\0')) return false
  if (platform === 'win32' && isWindowsUncOrDevicePath(value)) return false
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  if (!pathApi.isAbsolute(value)) return false
  return LAUNCH_FILE_EXTENSIONS.has(pathApi.extname(value).toLowerCase())
}

export function launchFilesFromArgv(argv, platform) {
  if (platform === 'darwin' || !Array.isArray(argv)) return []
  const files = []
  for (const value of argv) {
    if (!isSupportedLaunchFilePath(value, platform)) continue
    files.push(value)
  }
  return files
}

export function acceptanceProfileArgument(argv = [], env = {}, platform = process.platform) {
  const flags = Array.isArray(argv)
    ? argv.filter(value => typeof value === 'string' && value.startsWith(PROFILE_FLAG))
    : []
  const fromEnv = typeof env.FUTUREOX_ACCEPTANCE_PROFILE === 'string' ? env.FUTUREOX_ACCEPTANCE_PROFILE : ''
  if (flags.length > 1) throw new Error('--desktop-acceptance-profile must occur once')
  if (flags.length && fromEnv) throw new Error('Pass the acceptance profile with only one of --desktop-acceptance-profile and FUTUREOX_ACCEPTANCE_PROFILE')
  const raw = flags.length ? flags[0].slice(PROFILE_FLAG.length) : fromEnv
  if (!raw) return null
  if (platform === 'win32' && isWindowsUncOrDevicePath(raw)) {
    throw new Error('--desktop-acceptance-profile must not be a UNC network path')
  }
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  if (!pathApi.isAbsolute(raw) || raw.includes('\0')) throw new Error('--desktop-acceptance-profile must be an absolute path')
  return raw
}

export function resolveAcceptanceProfile(argv, { defaultUserData, home, env = {}, lstat = lstatSync, realpath = realpathSync, platform = process.platform } = {}) {
  const raw = acceptanceProfileArgument(argv, env, platform)
  if (!raw) return null
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  let info
  try {
    info = lstat(raw)
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error('--desktop-acceptance-profile directory is missing')
    throw error
  }
  if (typeof info.isDirectory !== 'function' || !info.isDirectory() || info.isSymbolicLink?.()) {
    throw new Error('--desktop-acceptance-profile must be a real directory')
  }
  // Windows reports synthetic permission bits (typically 0o40666) for every
  // directory, so the POSIX world-writable bit is meaningless there.
  if (platform !== 'win32' && (info.mode & 0o002) !== 0) throw new Error('--desktop-acceptance-profile must not be world-writable')
  const resolved = realpath(raw)
  if (platform === 'win32' && isWindowsUncOrDevicePath(resolved)) {
    throw new Error('--desktop-acceptance-profile must not be a UNC network path')
  }
  if (isFilesystemRoot(resolved, pathApi)) {
    throw new Error('--desktop-acceptance-profile must not be a filesystem root')
  }
  const canonical = value => {
    if (typeof value !== 'string' || !value) return null
    try { return realpath(value) }
    catch (error) {
      if (error?.code === 'ENOENT') return pathApi.resolve(value)
      throw error
    }
  }
  const resolvedCmp = normalizeForPlatformCompare(resolved, pathApi, platform)
  const defaultProfile = canonical(defaultUserData)
  if (defaultProfile) {
    const defaultCmp = normalizeForPlatformCompare(defaultProfile, pathApi, platform)
    const defaultPrefix = defaultCmp.endsWith(pathApi.sep) ? defaultCmp : `${defaultCmp}${pathApi.sep}`
    if (resolvedCmp === defaultCmp || resolvedCmp.startsWith(defaultPrefix)) {
      throw new Error('--desktop-acceptance-profile must not be the default user data directory')
    }
  }
  const homeProfile = canonical(home)
  if (homeProfile && resolvedCmp === normalizeForPlatformCompare(homeProfile, pathApi, platform)) {
    throw new Error('--desktop-acceptance-profile must not be the home directory')
  }
  return resolved
}

export function selectDesktopProfile({ smoke = false, guiTest = false, isolatedProfile = false, acceptanceProfile = null, createTemporary } = {}) {
  if (acceptanceProfile && (smoke || guiTest || isolatedProfile)) {
    throw new Error('--desktop-acceptance-profile cannot be combined with --desktop-smoke, --desktop-gui-test, or --desktop-isolated-profile')
  }
  if (!(smoke || guiTest || isolatedProfile || acceptanceProfile)) return null
  if (acceptanceProfile) return { isolated: true, profile: acceptanceProfile, source: 'acceptance-profile' }
  if (typeof createTemporary !== 'function') throw new Error('temporary profile directory is unavailable')
  return { isolated: true, profile: createTemporary(), source: 'temporary' }
}
