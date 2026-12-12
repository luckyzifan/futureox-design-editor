export const MAX_EXPORT_STEM_LENGTH = 180
const MAX_ASSET_PATH_LENGTH = 200
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?= *(?:\.|$))/i
const WINDOWS_INVALID = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/

export function sanitizeWindowsReservedFilename(name: string) {
  return name.replace(WINDOWS_RESERVED, '$1_')
}

export function filename(name: string) {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, MAX_EXPORT_STEM_LENGTH)
  return sanitizeWindowsReservedFilename(cleaned || 'design').slice(0, MAX_EXPORT_STEM_LENGTH)
}

export function assetPathSegments(name: string): string[] {
  return name.normalize('NFC').split('/')
    .map(segment => segment.trim())
    .filter(segment => segment.length > 0 && !/^\.+$/.test(segment))
    .map(segment => filename(segment.replace(/[\u007f-\u009f]/g, '_'))
      .replace(/[\ud800-\udbff]$/, '').replace(/[. ]+$/g, '') || 'design')
}

export function assetPathKey(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

export function safeAssetRelativePath(path: string): boolean {
  if (!path || path.length > MAX_ASSET_PATH_LENGTH) return false
  const segments = path.split('/')
  return assetPathKey(segments[0]) !== 'manifest.json' && segments.every(segment =>
    !!segment && !/[. ]$/.test(segment) && !WINDOWS_INVALID.test(segment) && !WINDOWS_RESERVED.test(segment))
}

export function conflictingAssetPaths(paths: readonly string[]): Set<string> {
  const files = new Map<string, number>()
  const directories = new Map<string, string>()
  const conflicted = new Set<string>()
  for (const path of paths) {
    const name = path.normalize('NFC')
    const file = assetPathKey(name)
    files.set(file, (files.get(file) ?? 0) + 1)
    for (let slash = name.indexOf('/'); slash >= 0; slash = name.indexOf('/', slash + 1)) {
      const directory = name.slice(0, slash)
      const key = assetPathKey(directory)
      const previous = directories.get(key)
      if (previous !== undefined && previous !== directory) conflicted.add(key)
      directories.set(key, directory)
    }
  }
  for (const [file, count] of files) {
    if (count > 1 || directories.has(file)) conflicted.add(file)
  }
  const blocked = new Set<string>()
  for (const file of files.keys()) {
    if (conflicted.has(file)) blocked.add(file)
    for (let slash = file.indexOf('/'); slash >= 0; slash = file.indexOf('/', slash + 1)) {
      if (conflicted.has(file.slice(0, slash))) blocked.add(file)
    }
  }
  return blocked
}
