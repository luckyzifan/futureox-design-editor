import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm } from 'node:fs/promises'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync, watch } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { crc32 as nodeCrc32, inflateRawSync } from 'node:zlib'
import { renameWithRetry } from './atomic-replace.mjs'
import { compilePluginTypeScript, PLUGIN_SOURCE_BYTES } from './plugin-source.mjs'
import {
  NATIVE_PLUGIN_EXECUTABLE_BYTES, isNativePluginManifestObject, nativePlatformKey, parseNativePluginManifestValue,
  resolveNativeFolderExecutable, runNativePlugin,
} from './native-plugin-host.mjs'
import {
  PLUGIN_UI_BYTES, PLUGIN_UI_ASSET_BYTES, PLUGIN_UI_ASSETS, PLUGIN_UI_DOCUMENT_BYTES,
  analyzePluginUiDocument, pluginUiDocumentFailure, findLocalPluginUiAssetReferences, inlinePluginUiAssets,
} from './plugin-ui-assets.mjs'

export {
  PLUGIN_UI_BYTES, PLUGIN_UI_ASSET_BYTES, PLUGIN_UI_ASSETS, PLUGIN_UI_DOCUMENT_BYTES,
}

export const PLUGIN_MANIFEST_BYTES = 64 * 1024
export const PLUGIN_FILE_BYTES = 1024 * 1024
export const PLUGIN_ZIP_BYTES = 16 * 1024 * 1024
export const PLUGIN_ZIP_UNCOMPRESSED_BYTES = 16 * 1024 * 1024
export const PLUGIN_ZIP_ENTRIES = 4096
export const PLUGIN_SKETCH_RESOURCES = 4096
export const PLUGIN_SKETCH_RESOURCE_BYTES = 16 * 1024 * 1024
export const PLUGIN_SKETCH_RESOURCE_FILE_BYTES = 8 * 1024 * 1024
export const PLUGIN_SKETCH_RUNTIME_RESOURCE_BYTES = 2 * 1024 * 1024
export const PLUGIN_SKETCH_RUNTIME_IMAGES = 32
export const PLUGIN_SKETCH_DEBUG_SOURCE_MAPS = 32
export const PLUGIN_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES = 2 * 1024 * 1024
export const PLUGIN_SKETCH_DEBUG_SOURCE_MAP_TOTAL_BYTES = 4 * 1024 * 1024
const SKETCH_DEBUG_SOURCE_MAP_LIMIT_MESSAGE =
  `Sketch plugin debug source maps are limited to ${PLUGIN_SKETCH_DEBUG_SOURCE_MAPS} files, 2 MiB each and 4 MiB total; ` +
  'Sketch plugin resources are limited to 32 images and 2 MiB total'
export const LOCAL_PLUGIN_SCAN_LIMIT = 64
export const LOCAL_PLUGIN_ENABLE_LIMIT = LOCAL_PLUGIN_SCAN_LIMIT
export const LOCAL_PLUGIN_INSTALL_FILES = 4096
export const LOCAL_PLUGIN_INSTALL_BYTES = 128 * 1024 * 1024
const LOCAL_PLUGIN_WATCH_LIMIT = 128
const LOCAL_PLUGIN_INSTALL_TEMP_PREFIX = '.plugin-install-'
const LOCAL_PLUGIN_INSTALL_BACKUP_PREFIX = '.plugin-install-backup-'
const LOCAL_PLUGIN_REMOVE_TEMP_PREFIX = '.plugin-remove-'
const LOCAL_PLUGIN_INSTALL_COPY_CHUNK = 64 * 1024
// A folder whose watch failed is watched again by the first scan after this long.
const LOCAL_PLUGIN_WATCH_RETRY_MS = 5_000
const suffixes = new Set(['js', 'mjs', 'html', 'json', 'css', 'svg'])
const sketchSuffixes = new Set(['js', 'mjs', 'cocoascript', 'sketchscript', 'json'])
const NAMED_UI_LIMIT = 16
const LOCAL_FOLDER_ID_PREFIX = 'futureox.local.folder:'
const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50


const SKETCH_RESOURCE_DIRECTORY = 'Contents/Resources/'
const SKETCH_RESOURCE_TOKEN = 'sketch-bundle-resource:'

function normalizeSketchResourceName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!name || name.length > 512 || name.startsWith('/') || name.includes(':') || /[\u0000-\u001f\u007f]/.test(name)) return null
  const parts = name.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part === '__MACOSX' || part.startsWith('._'))) return null
  return parts.join('/')
}

export function sketchBundleResourceName(manifestPath, filePath) {
  const manifest = String(manifestPath).replaceAll('\\', '/')
  const file = String(filePath).replaceAll('\\', '/')
  const bundleManifest = 'Contents/Sketch/manifest.json'
  if (!manifest.endsWith(bundleManifest)) return null
  const prefix = manifest.slice(0, -bundleManifest.length) + SKETCH_RESOURCE_DIRECTORY
  if (!file.startsWith(prefix)) return null
  return normalizeSketchResourceName(file.slice(prefix.length))
}

export function parseSketchResourceReference(raw) {
  if (typeof raw !== 'string') return null
  let value = raw.trim().replaceAll('\\', '/')
  if (value.startsWith(SKETCH_RESOURCE_TOKEN)) value = value.slice(SKETCH_RESOURCE_TOKEN.length)
  else if (value.startsWith('/' + SKETCH_RESOURCE_DIRECTORY)) value = value.slice(SKETCH_RESOURCE_DIRECTORY.length + 1)
  else if (value.startsWith(SKETCH_RESOURCE_DIRECTORY)) value = value.slice(SKETCH_RESOURCE_DIRECTORY.length)
  return normalizeSketchResourceName(value)
}

function resourceParts(name) {
  const normalized = normalizeSketchResourceName(name)
  if (!normalized) throw new Error('Invalid Sketch package resource path')
  return normalized.split('/')
}

function isSketchDebugSourceMapName(name) {
  return name.toLowerCase().endsWith('.js.map')
}

function assertSketchDebugSourceMapBounds(name, size, stats) {
  if (!isSketchDebugSourceMapName(name)) return
  if (
    !Number.isSafeInteger(size) || size <= 0 ||
    size > PLUGIN_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES ||
    stats.count >= PLUGIN_SKETCH_DEBUG_SOURCE_MAPS ||
    stats.bytes + size > PLUGIN_SKETCH_DEBUG_SOURCE_MAP_TOTAL_BYTES
  ) {
    throw new Error(SKETCH_DEBUG_SOURCE_MAP_LIMIT_MESSAGE)
  }
}

function consumeSketchDebugSourceMap(name, bytes, stats) {
  if (!isSketchDebugSourceMapName(name)) return false
  assertSketchDebugSourceMapBounds(name, bytes.byteLength, stats)
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    if (parsed.version !== 3 || typeof parsed.mappings !== 'string' || !Array.isArray(parsed.sources)) return false
  } catch {
    return false
  }
  stats.count += 1
  stats.bytes += bytes.byteLength
  return true
}

const sketchImageResource = /\.(?:png|jpe?g|webp|pdf)$/i

function admitSketchRuntimeResource(name, size, state) {
  if (
    !Number.isSafeInteger(size) || size <= 0 ||
    size > PLUGIN_SKETCH_RUNTIME_RESOURCE_BYTES ||
    state.bytes + size > PLUGIN_SKETCH_RUNTIME_RESOURCE_BYTES ||
    (sketchImageResource.test(name) && state.images >= PLUGIN_SKETCH_RUNTIME_IMAGES)
  ) {
    throw new Error('Sketch plugin resources are limited to 32 images and 2 MiB total')
  }
  state.bytes += size
  if (sketchImageResource.test(name)) state.images += 1
}

async function enumerateSketchFolderResources(root, manifestPath) {
  const resourceRoot = path.join(root, 'Contents', 'Resources')
  let rootStat
  try { rootStat = await lstat(resourceRoot) } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || await realpath(resourceRoot) !== resourceRoot) return []
  const found = []
  const debugMaps = { count: 0, bytes: 0 }
  const runtime = { bytes: 0, images: 0 }
  let totalBytes = 0
  let resourceCount = 0
  async function walk(directory, prefix) {
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name === '__MACOSX' || entry.name.startsWith('._')) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (await realpath(full) !== full) continue
        await walk(full, rel)
        continue
      }
      if (!entry.isFile()) continue
      const normalized = normalizeSketchResourceName(rel)
      if (!normalized) continue
      const stat = await lstat(full)
      if (stat.size > PLUGIN_SKETCH_RESOURCE_FILE_BYTES) throw new Error('Sketch plugin resource file is too large')
      resourceCount += 1
      if (resourceCount > PLUGIN_SKETCH_RESOURCES || totalBytes + stat.size > PLUGIN_SKETCH_RESOURCE_BYTES)
        throw new Error('Sketch plugin resources exceed the host limit')
      totalBytes += stat.size
      if (isSketchDebugSourceMapName(normalized)) {
        assertSketchDebugSourceMapBounds(normalized, stat.size, debugMaps)
        const data = await readSketchResourceBytes(resourceRoot, normalized, PLUGIN_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES)
        if (consumeSketchDebugSourceMap(normalized, data, debugMaps)) continue
        admitSketchRuntimeResource(normalized, data.byteLength, runtime)
        found.push(normalized)
        continue
      }
      admitSketchRuntimeResource(normalized, stat.size, runtime)
      found.push(normalized)
    }
  }
  await walk(resourceRoot, '')
  return found.sort((a, b) => a.localeCompare(b, 'en'))
}

async function readSketchResourceBytes(root, name, limit = PLUGIN_SKETCH_RESOURCE_FILE_BYTES) {
  const rootReal = await realpath(root)
  const candidate = path.resolve(rootReal, ...resourceParts(name))
  let fileReal
  try { fileReal = await realpath(candidate) } catch (error) {
    if (error?.code === 'ENOENT') throw Object.assign(new Error('Missing Sketch package resource'), { code: 'PLUGIN_FILE_MISSING' })
    throw error
  }
  const rel = path.relative(rootReal, fileReal)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Sketch resource escapes its folder')
  const stat = await lstat(fileReal)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Sketch resource is not a regular file')
  if (stat.size > limit) throw new Error('Sketch resource is too large')
  const file = await open(fileReal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const admitted = await file.stat()
    if (!admitted.isFile() || admitted.dev !== stat.dev || admitted.ino !== stat.ino || admitted.size > limit) throw new Error('Sketch resource changed while being read')
    const data = Buffer.allocUnsafe(admitted.size + 1)
    let size = 0
    while (size < data.length) {
      const read = await file.read(data, size, data.length - size, size)
      if (!read.bytesRead) break
      size += read.bytesRead
    }
    if (size > admitted.size) throw new Error('Sketch resource changed while being read')
    return data.subarray(0, size)
  } finally { await file.close() }
}

function readSketchResourceSync(root, name, limit = PLUGIN_SKETCH_RESOURCE_FILE_BYTES) {
  const rootReal = realpathSync(root)
  const candidate = path.resolve(rootReal, ...resourceParts(name))
  let fileReal
  try { fileReal = realpathSync(candidate) } catch (error) {
    if (error?.code === 'ENOENT') throw Object.assign(new Error('Missing Sketch package resource'), { code: 'PLUGIN_FILE_MISSING' })
    throw error
  }
  const rel = path.relative(rootReal, fileReal)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Sketch resource escapes its folder')
  const stat = lstatSync(fileReal)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Sketch resource is not a regular file')
  if (stat.size > limit) throw new Error('Sketch resource is too large')
  const fd = openSync(fileReal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const admitted = fstatSync(fd)
    if (!admitted.isFile() || admitted.dev !== stat.dev || admitted.ino !== stat.ino || admitted.size > limit) throw new Error('Sketch resource changed while being read')
    const data = Buffer.allocUnsafe(admitted.size + 1)
    let size = 0
    while (size < data.length) {
      const read = readSync(fd, data, size, data.length - size, size)
      if (!read) break
      size += read
    }
    if (size > admitted.size) throw new Error('Sketch resource changed while being read')
    return data.subarray(0, size)
  } finally { closeSync(fd) }
}



export function pluginRelativeParts(value, typeSource = false, sketchScript = false) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 180) throw new Error('Invalid plugin file')
  if (value.includes('\\') || value.includes('\0') || path.isAbsolute(value)) throw new Error('Invalid plugin file')
  const parts = value.split('/').filter(part => part !== '.')
  if (!parts.length || parts.some(part => part === '' || part === '..')) throw new Error('Invalid plugin file')
  const fileName = parts.at(-1)
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) throw new Error('Invalid plugin file')
  const suffix = fileName.slice(dot + 1).toLowerCase()
  const allowed = sketchScript
    ? sketchSuffixes.has(suffix)
    : suffixes.has(suffix) || (typeSource && (suffix === 'ts' || suffix === 'tsx'))
  if (!allowed) throw new Error('Invalid plugin file')
  return parts
}

export function pluginFolderName(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= 128 && !name.startsWith('.') &&
    !name.includes('/') && !name.includes('\\') && !name.includes('\0') && !/[\u0000-\u001f\u007f]/.test(name)
}

function requiredText(value, max) {
  if (typeof value !== 'string') throw new Error('Invalid plugin manifest')
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) throw new Error('Invalid plugin manifest')
  return text
}

// A single Figma UI can be a compiled script supplied to __html__ as text.
function uiPath(value, allowScript = false) {
  const file = pluginRelativeParts(value).join('/')
  if (!file.endsWith('.html') && !(allowScript && file.endsWith('.js'))) throw new Error('Invalid plugin UI file')
  return file
}

function namedUiFiles(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length === 0 || entries.length > NAMED_UI_LIMIT) throw new Error('Invalid plugin UI file count')
  return Object.fromEntries(entries.map(([name, file]) => {
    if (requiredText(name, 80) !== name) throw new Error('Invalid plugin UI name')
    return [name, uiPath(file)]
  }))
}

function parseManifestAllowedDomains(networkAccess) {
  if (networkAccess == null) return []
  if (typeof networkAccess !== 'object' || Array.isArray(networkAccess)) throw new Error('Invalid plugin manifest')
  const list = networkAccess.allowedDomains
  if (list == null) return []
  if (!Array.isArray(list) || list.length > 40 || list.some(item => typeof item !== 'string' || item.length > 200)) {
    throw new Error('Invalid plugin manifest')
  }
  return list.filter(item => item !== 'none')
}

export function isSketchPluginManifestObject(value, manifestPath = '') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (String(manifestPath).replaceAll('\\', '/').endsWith('Contents/Sketch/manifest.json')) return true
  return (
    value.api === undefined &&
    value.main === undefined &&
    Array.isArray(value.commands) &&
    value.commands.some(cmd => !!cmd && typeof cmd === 'object' && typeof cmd.script === 'string')
  )
}

function parseSketchDeclaredManifest(value) {
  const name = typeof value.name === 'string' && value.name.trim()
    ? requiredText(value.name, 120)
    : 'Sketch Plugin'
  const rawId = typeof value.identifier === 'string' && value.identifier.trim()
    ? requiredText(value.identifier, 160)
    : `sketch.local.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  if (!Array.isArray(value.commands) || value.commands.length === 0 || value.commands.length > 40) {
    throw new Error('Invalid plugin manifest')
  }
  const scripts = []
  for (const item of value.commands) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid plugin manifest')
    if (item.script === undefined) continue
    const normalized = String(item.script).trim().replaceAll('\\', '/').replace(/^\.\//, '')
    scripts.push(pluginRelativeParts(normalized, false, true).join('/'))
  }
  if (!scripts.length) throw new Error('Invalid plugin manifest')
  return {
    id: rawId,
    name,
    sketch: true,
    scripts: [...new Set(scripts)],
    allowedDomains: [],
  }
}

/** Same declaration rules as the client manifest parser. A valid manifest enables a plugin; it does not run it. */
export function parseDeclaredPluginManifest(text, { manifestPath = 'manifest.json' } = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > PLUGIN_MANIFEST_BYTES) throw new Error('Invalid plugin manifest')
  let value
  try { value = JSON.parse(text) } catch { throw new Error('Invalid plugin manifest') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid plugin manifest')
  if (isNativePluginManifestObject(value)) {
    return parseNativePluginManifestValue(value)
  }
  if (isSketchPluginManifestObject(value, manifestPath)) {
    return parseSketchDeclaredManifest(value)
  }
  const name = requiredText(value.name, 80)
  const id = typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0
    ? String(value.id) : requiredText(value.id, 128)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) throw new Error('Invalid plugin manifest')
  if (value.api !== '1.0.0') throw new Error('Invalid plugin manifest')
  const main = pluginRelativeParts(value.main, true).join('/')
  const uiFiles = namedUiFiles(value.ui)
  const ui = uiFiles ? uiFiles.main : value.ui === undefined ? undefined : uiPath(value.ui, true)
  const editorType = value.editorType === undefined ? ['figma'] : value.editorType
  // Figma accepts figma, figjam, dev, slides and buzz. A FigJam+Dev manifest is
  // invalid. Enabling a manifest is not the same as running it: the editor has no
  // FigJam, Slides or Buzz surface and reports that when the plugin launches.
  if (!Array.isArray(editorType) || editorType.length === 0 || editorType.some(item => typeof item !== 'string') ||
      editorType.some(item => !['figma', 'figjam', 'dev', 'slides', 'buzz'].includes(item)) ||
      editorType.includes('figjam') && editorType.includes('dev')) {
    throw new Error('Invalid plugin manifest')
  }
  const allowedDomains = parseManifestAllowedDomains(value.networkAccess)
  return { id, name, main, ui, ...(uiFiles ? { uiFiles } : {}), allowedDomains }
}

async function readLocalManifestDescriptor(rootReal) {
  let manifestPath = 'manifest.json'
  let sketchPrefix = ''
  let text
  try {
    text = await readResolvedPackageFile(rootReal, 'manifest.json', false, false)
  } catch (error) {
    if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
    text = await readResolvedPackageFile(rootReal, 'Contents/Sketch/manifest.json', false, false)
    manifestPath = 'Contents/Sketch/manifest.json'
    sketchPrefix = 'Contents/Sketch'
  }
  let manifest
  try { manifest = JSON.parse(text) } catch { return { manifestText: text, manifestPath, sketchPrefix } }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { manifestText: text, manifestPath, sketchPrefix }
  }
  if (isNativePluginManifestObject(manifest)) {
    if (typeof manifest.id === 'string' && manifest.id.trim().startsWith(LOCAL_FOLDER_ID_PREFIX)) {
      throw new Error('Reserved local plugin id')
    }
    return { manifestText: text, manifestPath, sketchPrefix }
  }
  if (isSketchPluginManifestObject(manifest, manifestPath)) {
    if (typeof manifest.identifier === 'string' && manifest.identifier.trim().startsWith(LOCAL_FOLDER_ID_PREFIX)) {
      throw new Error('Reserved local plugin id')
    }
    if (!Object.hasOwn(manifest, 'identifier') || !String(manifest.identifier ?? '').trim()) {
      const identifier = LOCAL_FOLDER_ID_PREFIX + createHash('sha256').update(rootReal).digest('hex')
      text = JSON.stringify({ ...manifest, identifier })
    }
    return { manifestText: text, manifestPath, sketchPrefix }
  }
  if (typeof manifest.id === 'string' && manifest.id.trim().startsWith(LOCAL_FOLDER_ID_PREFIX)) throw new Error('Reserved local plugin id')
  if (Object.hasOwn(manifest, 'id')) return { manifestText: text, manifestPath, sketchPrefix }
  const id = LOCAL_FOLDER_ID_PREFIX + createHash('sha256').update(rootReal).digest('hex')
  return { manifestText: JSON.stringify({ ...manifest, id }), manifestPath, sketchPrefix }
}

async function enumerateSketchFolderFiles(sketchRoot, maxFiles = 64) {
  const found = []
  async function walk(dir, relPrefix) {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (found.length >= maxFiles) return
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        const real = await realpath(full)
        if (real !== full) continue
        await walk(full, rel)
      } else if (entry.isFile()) {
        if (rel === 'manifest.json') continue
        try {
          const normalized = pluginRelativeParts(rel, false, true).join('/')
          found.push(normalized)
        } catch { /* Ignore non-script assets. */ }
      }
    }
  }
  await walk(sketchRoot, '')
  return found.sort((a, b) => a.localeCompare(b, 'en'))
}

function limitOption(value, max) {
  if (value === undefined) return max
  if (!Number.isInteger(value) || value < 1 || value > max) throw new TypeError('Invalid plugin scan limit')
  return value
}

/**
 * Scan one plugins directory. Each real child folder with a valid manifest and
 * its declared main/ui (or Sketch Contents/Sketch) files is enabled. Symlinks,
 * hidden folders, invalid editorType lists, and files that leave the folder are
 * not enabled. Nothing is executed. A FigJam, Slides or Buzz-only manifest is
 * valid and enabled; the editor reports its missing surface when one is launched.
 */
export async function scanDeclaredPlugins(root, options = {}) {
  const scanLimit = limitOption(options.scanLimit, LOCAL_PLUGIN_SCAN_LIMIT)
  const enableLimit = limitOption(options.enableLimit, LOCAL_PLUGIN_ENABLE_LIMIT)
  const empty = { plugins: [], skipped: 0, truncated: false }
  if (typeof root !== 'string' || root.length < 1) return empty
  let rootReal
  try { rootReal = await realpath(root) } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' || error?.code === 'ELOOP') return empty
    throw error
  }
  const rootStat = await lstat(rootReal)
  if (!rootStat.isDirectory()) return empty
  options.watchFolders?.add(rootReal)
  const entries = await readdir(rootReal, { withFileTypes: true })
  const names = entries
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && pluginFolderName(entry.name))
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right, 'en'))
  const plugins = []
  let skipped = 0
  const seen = new Set()
  for (const name of names.slice(0, scanLimit)) {
    try {
      const listed = path.join(rootReal, name)
      const stat = await lstat(listed)
      if (!stat.isDirectory() || stat.isSymbolicLink()) { skipped += 1; continue }
      const folderReal = await realpath(listed)
      const rel = path.relative(rootReal, folderReal)
      if (rel !== name || path.isAbsolute(rel)) { skipped += 1; continue }
      options.watchFolders?.add(folderReal)
      if (plugins.length >= enableLimit) { skipped += 1; continue }
      const { manifestText, manifestPath, sketchPrefix } = await readLocalManifestDescriptor(folderReal)
      const manifest = parseDeclaredPluginManifest(manifestText, { manifestPath })
      if (seen.has(manifest.id)) { skipped += 1; continue }
      if (manifest.native) {
        const platformKey = nativePlatformKey()
        if (!platformKey) throw new Error('Native plugin platform is unsupported')
        resolveNativeFolderExecutable(folderReal, manifest, platformKey, { readBytes: false })
        seen.add(manifest.id)
        plugins.push({
          id: manifest.id,
          name: manifest.name,
          manifestText,
          manifestPath,
          root: folderReal,
          native: true,
          nativePlatforms: Object.keys(manifest.executables),
        })
      } else if (manifest.sketch) {
        const sketchRoot = sketchPrefix ? path.join(folderReal, sketchPrefix) : folderReal
        if (options.watchFolders && sketchPrefix) {
          await watchSourceParent(folderReal, manifestPath, options.watchFolders, false)
        }
        const sketchRootReal = sketchPrefix ? await resolvePackageRoot(sketchRoot) : folderReal
        let remaining = PLUGIN_FILE_BYTES
        for (const script of manifest.scripts) {
          const { stat } = await resolvePackageFile(sketchRootReal, script, false, true)
          remaining -= stat.size
          if (remaining < 0) throw new Error('Sketch plugin scripts are too large')
        }
        const sketchFiles = await enumerateSketchFolderFiles(sketchRoot)
        const sketchResources = await enumerateSketchFolderResources(folderReal, manifestPath)
        seen.add(manifest.id)
        plugins.push({
          id: manifest.id,
          name: manifest.name,
          manifestText,
          manifestPath,
          sketchPrefix,
          sketchFiles,
          sketchResources,
          root: folderReal,
        })
      } else {
        const uiFiles = manifest.uiFiles
          ? [...new Set(Object.values(manifest.uiFiles))]
          : manifest.ui ? [manifest.ui] : []
        if (options.watchFolders) {
          for (const file of [manifest.main, ...uiFiles]) {
            await watchSourceParent(folderReal, file, options.watchFolders, file === manifest.main)
          }
        }
        await probePluginEntry(folderReal, manifest.main)
        let uiMarkupBytes = 0
        let uiAssetBytes = 0
        let uiAssetCount = 0
        for (const ui of uiFiles) {
          const probed = await probePluginUiEntry(folderReal, ui)
          if (probed.stats) {
            uiMarkupBytes += probed.stats.markupBytes
            uiAssetBytes += probed.stats.assetBytes
            uiAssetCount += probed.stats.assetCount
          } else {
            uiMarkupBytes += probed.stat.size
          }
          if (uiMarkupBytes > PLUGIN_UI_BYTES || uiAssetBytes > PLUGIN_UI_ASSET_BYTES || uiAssetCount > PLUGIN_UI_ASSETS) {
            throw Object.assign(new Error('Plugin UI is too large'), { code: 'PLUGIN_UI_TOO_LARGE' })
          }
        }
        seen.add(manifest.id)
        plugins.push({ id: manifest.id, name: manifest.name, manifestText, manifestPath, root: folderReal })
      }
    } catch { skipped += 1 }
  }
  return { plugins, skipped, truncated: names.length > scanLimit }
}

function pluginFolderInstallError(code, message) {
  return Object.assign(new Error(message), { code })
}

const PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE = 'The selected folder is not a valid plugin. No plugin was installed and existing plugins were kept.'
const PLUGIN_FOLDER_INSTALL_LIMIT_MESSAGE = 'The local plugin limit has been reached. Remove a plugin before loading another.'
const PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE = 'Could not install the local plugin. Existing plugins were kept.'

function isPluginFolderInstallError(error) {
  return typeof error?.code === 'string' && error.code.startsWith('PLUGIN_INSTALL_')
}

function safePluginInstallBaseName(sourceRoot, identity) {
  const rawBase = path.basename(sourceRoot)
  let base = typeof rawBase === 'string'
    ? rawBase.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, '-').replace(/[<>:"/\\|?*]/g, '-').trim()
    : ''
  base = base.replace(/^[.\s]+|[.\s]+$/g, '')
  if (base.length > 100) base = base.slice(0, 100).trim()
  if (!base || !pluginFolderName(base) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) {
    const digest = createHash('sha256').update(identity.explicitId || `${sourceRoot}\0${identity.name}`).digest('hex').slice(0, 12)
    base = `plugin-${digest}`
  }
  return base
}

function pluginInstallCandidateName(base, index) {
  if (index === 1) return base
  const suffix = `-${index}`
  return `${base.slice(0, 128 - suffix.length)}${suffix}`
}

async function readPluginFolderManifestIdentity(root) {
  const rootReal = await realpath(root)
  const descriptor = await readLocalManifestDescriptor(rootReal)
  const parsed = parseDeclaredPluginManifest(descriptor.manifestText, { manifestPath: descriptor.manifestPath })
  const rawText = await readResolvedPackageFile(rootReal, descriptor.manifestPath, false, false)
  const raw = JSON.parse(rawText)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
  }
  let explicitId = null
  if (parsed.native) {
    if (typeof raw.id === 'string' && raw.id.trim()) explicitId = parsed.id
  } else if (parsed.sketch) {
    if (typeof raw.identifier === 'string' && raw.identifier.trim()) explicitId = parsed.id
  } else if (Object.hasOwn(raw, 'id') && (typeof raw.id === 'string' || typeof raw.id === 'number') && String(raw.id).trim()) {
    explicitId = parsed.id
  }
  return { manifestText: descriptor.manifestText, manifestPath: descriptor.manifestPath, parsed, explicitId, name: parsed.name }
}

async function inspectInstalledPluginFolder(folderPath) {
  let stat
  try {
    stat = await lstat(folderPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return { usable: false }
  try {
    const folderReal = await realpath(folderPath)
    return { usable: true, ...await readPluginFolderManifestIdentity(folderReal) }
  } catch {
    return { usable: false }
  }
}

function existingPluginMatchesIdentity(info, identity) {
  if (!info?.usable) return false
  if (identity.explicitId) return info.explicitId === identity.explicitId
  return info.explicitId === null && info.name === identity.name
}

async function collectPluginInstallFiles(sourceRoot) {
  const files = []
  let count = 0
  let totalBytes = 0
  async function walk(directory, prefix) {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))
    for (const entry of entries) {
      const name = entry.name
      if (!name || name === '.' || name === '..' || name === '__proto__' || /[\\/\u0000-\u001f\u007f]/.test(name)) {
        throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      }
      const relative = prefix ? `${prefix}/${name}` : name
      if (relative.length > 512) throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      const full = path.join(directory, name)
      const stat = await lstat(full)
      if (stat.isSymbolicLink()) throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      if (stat.isDirectory()) {
        if (await realpath(full) !== full) throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
        await walk(full, relative)
        continue
      }
      if (!stat.isFile()) throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      count += 1
      totalBytes += stat.size
      if (count > LOCAL_PLUGIN_INSTALL_FILES || totalBytes > LOCAL_PLUGIN_INSTALL_BYTES) {
        throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      }
      files.push({ relative, full, size: stat.size, mode: stat.mode, dev: stat.dev, ino: stat.ino })
    }
  }
  await walk(sourceRoot, '')
  if (!files.length) throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
  return files
}

async function copyPluginInstallFile(source, destination) {
  const sourceHandle = await open(source.full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  let destinationHandle = null
  try {
    const admitted = await sourceHandle.stat()
    if (!admitted.isFile() || admitted.dev !== source.dev || admitted.ino !== source.ino || admitted.size !== source.size) {
      throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
    }
    const mode = (source.mode & 0o111) ? 0o700 : 0o600
    destinationHandle = await open(
      destination,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      mode,
    )
    const buffer = Buffer.allocUnsafe(LOCAL_PLUGIN_INSTALL_COPY_CHUNK)
    let copied = 0
    while (true) {
      const read = await sourceHandle.read(buffer, 0, buffer.length, null)
      if (!read.bytesRead) break
      copied += read.bytesRead
      if (copied > source.size || copied > LOCAL_PLUGIN_INSTALL_BYTES) {
        throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      }
      let offset = 0
      while (offset < read.bytesRead) {
        const written = await destinationHandle.write(buffer, offset, read.bytesRead - offset, null)
        if (!written.bytesWritten) {
          throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
        }
        offset += written.bytesWritten
      }
    }
    if (copied !== source.size) {
      throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
    }
    await destinationHandle.close()
    destinationHandle = null
  } finally {
    await sourceHandle.close().catch(() => {})
    if (destinationHandle) await destinationHandle.close().catch(() => {})
  }
}

/**
 * Copy one user-selected local plugin folder into the profile plugins directory
 * atomically. The source is validated before commit; duplicate identities update
 * their existing installed folder, while unrelated folders with the same name
 * receive a new suffix. Paths never leave the host.
 */
export async function installLocalPluginFolder(sourcePath, { profileRoot } = {}) {
  if (typeof sourcePath !== 'string' || !sourcePath || typeof profileRoot !== 'string' || !profileRoot.trim()) {
    throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
  }
  const root = path.resolve(profileRoot)
  const pluginsDir = path.join(root, 'plugins')
  let stagingRoot = null
  try {
    let identity
    let sourceRoot
    try {
      const selectedStat = await lstat(sourcePath)
      if (selectedStat.isSymbolicLink() || !selectedStat.isDirectory()) {
        throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      }
      const rootReal = await realpath(sourcePath)
      const rootStat = await lstat(rootReal)
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
      }
      sourceRoot = rootReal
      identity = await readPluginFolderManifestIdentity(rootReal)
    } catch (error) {
      if (isPluginFolderInstallError(error)) throw error
      throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
    }
    let pluginsDirStat = null
    try { pluginsDirStat = await lstat(pluginsDir) } catch (error) {
      if (error?.code !== 'ENOENT') throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
    if (pluginsDirStat && (pluginsDirStat.isSymbolicLink() || !pluginsDirStat.isDirectory())) {
      throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
    let existing = { plugins: [], skipped: 0, truncated: false }
    try {
      existing = await scanDeclaredPlugins(pluginsDir)
    } catch {
      throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
    let targetName = null
    let updateExisting = false
    if (identity.explicitId) {
      const found = existing.plugins.find(plugin => plugin.id === identity.explicitId)
      if (found) {
        targetName = path.basename(found.root)
        updateExisting = true
      }
    }
    if (!targetName) {
      const base = safePluginInstallBaseName(sourceRoot, identity)
      for (let index = 1; index <= 1000; index++) {
        const candidate = pluginInstallCandidateName(base, index)
        const info = await inspectInstalledPluginFolder(path.join(pluginsDir, candidate))
        if (!info) {
          targetName = candidate
          updateExisting = false
          break
        }
        if (existingPluginMatchesIdentity(info, identity)) {
          targetName = candidate
          updateExisting = true
          break
        }
      }
      if (!targetName) throw pluginFolderInstallError('PLUGIN_INSTALL_LIMIT', PLUGIN_FOLDER_INSTALL_LIMIT_MESSAGE)
    }
    if (!updateExisting && existing.plugins.length >= LOCAL_PLUGIN_ENABLE_LIMIT) {
      throw pluginFolderInstallError('PLUGIN_INSTALL_LIMIT', PLUGIN_FOLDER_INSTALL_LIMIT_MESSAGE)
    }
    if (!pluginFolderName(targetName) || path.basename(targetName) !== targetName) {
      throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
    let files
    try {
      files = await collectPluginInstallFiles(sourceRoot)
    } catch (error) {
      if (isPluginFolderInstallError(error)) throw error
      throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
    }
    try {
      await mkdir(root, { recursive: true, mode: 0o700 })
      stagingRoot = await mkdtemp(path.join(root, LOCAL_PLUGIN_INSTALL_TEMP_PREFIX))
      const stagedFolder = path.join(stagingRoot, targetName)
      await mkdir(stagedFolder, { recursive: true, mode: 0o700 })
      for (const file of files) {
        const destination = path.join(stagedFolder, ...file.relative.split('/'))
        const relative = path.relative(stagedFolder, destination)
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
          throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
        }
        await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
        await copyPluginInstallFile(file, destination)
      }
    } catch (error) {
      if (isPluginFolderInstallError(error)) throw error
      throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
    let scanned
    try {
      scanned = await scanDeclaredPlugins(stagingRoot, { scanLimit: 1, enableLimit: 1 })
    } catch {
      throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
    }
    if (!scanned || scanned.truncated || scanned.plugins.length !== 1 ||
        path.basename(scanned.plugins[0].root) !== targetName ||
        (identity.explicitId && scanned.plugins[0].id !== identity.explicitId)) {
      throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
    }
    const targetPath = path.join(pluginsDir, targetName)
    let backupPath = null
    let movedOld = false
    try {
      await mkdir(pluginsDir, { recursive: true, mode: 0o700 })
      const currentTarget = await inspectInstalledPluginFolder(targetPath)
      if (currentTarget) {
        if (!existingPluginMatchesIdentity(currentTarget, identity)) {
          throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
        }
        backupPath = path.join(pluginsDir, `${LOCAL_PLUGIN_INSTALL_BACKUP_PREFIX}${randomUUID()}`)
        await renameWithRetry(targetPath, backupPath)
        movedOld = true
      }
      try {
        await renameWithRetry(path.join(stagingRoot, targetName), targetPath)
      } catch (error) {
        if (movedOld && backupPath) {
          try {
            await renameWithRetry(backupPath, targetPath)
            movedOld = false
          } catch { /* Keep the hidden backup for recovery if rollback fails. */ }
        }
        throw error
      }
      if (movedOld && backupPath) {
        await rm(backupPath, { recursive: true, force: true }).catch(() => {})
        movedOld = false
      }
    } catch (error) {
      if (isPluginFolderInstallError(error)) throw error
      throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
    let installedManifest
    try {
      installedManifest = await readPluginFolderManifestIdentity(path.join(pluginsDir, targetName))
    } catch {
      throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
    return {
      folderName: targetName,
      pluginId: installedManifest.parsed.id,
      name: installedManifest.name,
      replaced: updateExisting,
    }
  } finally {
    if (stagingRoot) await rm(stagingRoot, { recursive: true, force: true }).catch(() => {})
  }
}

const PLUGIN_REMOVE_INVALID_MESSAGE = 'The selected plugin cannot be removed.'
const PLUGIN_REMOVE_NOT_FOUND_MESSAGE = 'The plugin is no longer installed.'
const PLUGIN_REMOVE_FAILED_MESSAGE = 'Could not remove the local plugin.'

function pluginRemoveError(code, message) {
  return Object.assign(new Error(message), { code })
}

function isPluginRemoveError(error) {
  return typeof error?.code === 'string' && error.code.startsWith('PLUGIN_REMOVE_')
}

/**
 * Atomically remove one installed local plugin folder inside `<profileRoot>/plugins`.
 * Verifies canonical containment, rejects symlinks/path traversal, and checks manifest
 * identity before moving the folder out of the active plugins directory and deleting it.
 */
export async function removeLocalPluginFolder(targetRoot, { profileRoot, expectedId } = {}) {
  if (typeof targetRoot !== 'string' || !targetRoot || typeof profileRoot !== 'string' || !profileRoot.trim()) {
    throw pluginRemoveError('PLUGIN_REMOVE_INVALID', PLUGIN_REMOVE_INVALID_MESSAGE)
  }
  const pluginsDir = path.join(path.resolve(profileRoot), 'plugins')
  let pluginsDirReal
  try {
    const dirStat = await lstat(pluginsDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw pluginRemoveError('PLUGIN_REMOVE_INVALID', PLUGIN_REMOVE_INVALID_MESSAGE)
    }
    pluginsDirReal = await realpath(pluginsDir)
  } catch (error) {
    if (isPluginRemoveError(error)) throw error
    if (error?.code === 'ENOENT') throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
    throw pluginRemoveError('PLUGIN_REMOVE_FAILED', PLUGIN_REMOVE_FAILED_MESSAGE)
  }
  const rel = path.relative(pluginsDirReal, targetRoot)
  if (!rel || path.isAbsolute(rel) || path.basename(rel) !== rel || !pluginFolderName(rel)) {
    throw pluginRemoveError('PLUGIN_REMOVE_INVALID', PLUGIN_REMOVE_INVALID_MESSAGE)
  }
  const targetPath = path.join(pluginsDirReal, rel)
  let targetReal
  try {
    const targetStat = await lstat(targetPath)
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      throw pluginRemoveError('PLUGIN_REMOVE_INVALID', PLUGIN_REMOVE_INVALID_MESSAGE)
    }
    targetReal = await realpath(targetPath)
  } catch (error) {
    if (isPluginRemoveError(error)) throw error
    if (error?.code === 'ENOENT') throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
    throw pluginRemoveError('PLUGIN_REMOVE_FAILED', PLUGIN_REMOVE_FAILED_MESSAGE)
  }
  if (targetReal !== targetRoot || path.dirname(targetReal) !== pluginsDirReal) {
    throw pluginRemoveError('PLUGIN_REMOVE_INVALID', PLUGIN_REMOVE_INVALID_MESSAGE)
  }
  if (typeof expectedId === 'string' && expectedId) {
    let info
    try { info = await readPluginFolderManifestIdentity(targetReal) } catch { info = null }
    if (!info || info.parsed.id !== expectedId) {
      throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
    }
  }
  const trashPath = path.join(pluginsDirReal, `${LOCAL_PLUGIN_REMOVE_TEMP_PREFIX}${randomUUID()}`)
  try {
    await renameWithRetry(targetPath, trashPath)
  } catch (error) {
    if (error?.code === 'ENOENT') throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
    throw pluginRemoveError('PLUGIN_REMOVE_FAILED', PLUGIN_REMOVE_FAILED_MESSAGE)
  }
  await rm(trashPath, { recursive: true, force: true }).catch(() => {})
  return { folderName: rel }
}

async function watchSourceParent(folder, relative, folders, typeSource = false) {
  if (folders.size >= LOCAL_PLUGIN_WATCH_LIMIT) return
  let parent = path.dirname(path.resolve(folder, ...pluginRelativeParts(relative, typeSource)))
  while (parent !== folder) {
    try {
      const stat = await lstat(parent)
      if (stat.isDirectory() && !stat.isSymbolicLink() && await realpath(parent) === parent) folders.add(parent)
      return
    } catch (error) {
      if (error?.code !== 'ENOENT') return
    }
    parent = path.dirname(parent)
  }
}

function normalizeWatchedPath(value, platform = process.platform) {
  let candidate = String(value)
  if (platform === 'win32') {
    if (/^\\\\\?\\UNC\\/i.test(candidate)) candidate = `\\\\${candidate.slice(8)}`
    else if (candidate.startsWith('\\\\?\\')) candidate = candidate.slice(4)
    return path.win32.resolve(candidate).toLowerCase()
  }
  return path.resolve(candidate)
}

/** True when a rename event names the watched directory itself (including
 * Windows extended-length \\?\ full paths emitted by libuv on deletion). */
export function isWatchedFolderSelfRename(folder, name, platform = process.platform) {
  if (name == null) return true
  const raw = String(name)
  if (raw === path.basename(folder)) return true
  if (platform !== 'win32') return false
  if (!raw.startsWith('\\\\?\\') && !path.win32.isAbsolute(raw)) return false
  return normalizeWatchedPath(raw, platform) === normalizeWatchedPath(folder, platform)
}

/** Reconcile live directory watches from the same bounded catalog scan. */
export function createPluginCatalogWatcher(profile, refresh, watchDirectory = watch) {
  const watchers = new Map()
  // A watch that survived reconciliation can be replaced once immediately.
  // Repeated failures, including errors emitted just after fs.watch returns,
  // wait for a later catalog scan after the cooldown.
  const confirmed = new WeakSet()
  const failed = new Map()
  let timer
  let closed = false
  function changed() {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => { if (!closed) void refresh() }, 125)
    timer.unref?.()
  }
  return {
    update(folders) {
      if (closed) return
      // The profile watch sees creation/removal of the plugins directory itself.
      const ordered = [...folders].sort((left, right) => left.split(path.sep).length - right.split(path.sep).length)
      const next = new Set([profile, ...ordered.slice(0, LOCAL_PLUGIN_WATCH_LIMIT)])
      for (const [folder, watcher] of watchers) {
        if (next.has(folder)) confirmed.add(watcher)
        else { watchers.delete(folder); watcher.close() }
      }
      const now = Date.now()
      for (const [folder, failure] of failed) {
        if (!next.has(folder) || now >= failure.retryAt) failed.delete(folder)
      }
      let added = false
      for (const folder of next) {
        if (watchers.has(folder)) continue
        const failure = failed.get(folder)
        if (failure && !failure.retryOnce) continue
        if (failure) failure.retryOnce = false
        try {
          const watcher = watchDirectory(folder, { persistent: false }, (event, name) => {
            if (closed || watchers.get(folder) !== watcher) return
            if (folder !== profile && event === 'rename' && isWatchedFolderSelfRename(folder, name)) {
              watchers.delete(folder)
              watcher.close()
            }
            const isPluginsDir = name == null || (process.platform === 'win32'
              ? String(name).toLowerCase() === 'plugins'
              : String(name) === 'plugins')
            if (folder !== profile || isPluginsDir) changed()
          })
          watchers.set(folder, watcher)
          added = true
          watcher.on('error', () => {
            if (watchers.get(folder) !== watcher) return
            watchers.delete(folder)
            watcher.close()
            const now = Date.now()
            const cooled = now >= (failed.get(folder)?.retryAt ?? 0)
            failed.set(folder, { retryAt: now + LOCAL_PLUGIN_WATCH_RETRY_MS, retryOnce: confirmed.has(watcher) && cooled })
            changed()
          })
        } catch {
          failed.set(folder, { retryAt: now + LOCAL_PLUGIN_WATCH_RETRY_MS, retryOnce: false })
        }
      }
      // fs.watch delivers nothing until the event loop has started the watch, so a
      // change made right after this call reports nowhere by itself. One debounced
      // rescan closes that gap and settles on its own: an unchanged catalog adds no
      // watch and therefore schedules nothing further.
      if (added) changed()
    },
    close() {
      closed = true
      clearTimeout(timer)
      failed.clear()
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
    },
  }
}

function entryFlavor(relative) {
  return /\.tsx$/.test(relative) ? 'tsx' : /\.ts$/.test(relative) ? 'typescript' : 'javascript'
}
function entryStem(relative) {
  const base = relative.slice(relative.lastIndexOf('/') + 1)
  return base.replace(/\.(?:m?js|tsx?)$/, '')
}
function entryDir(relative) {
  const index = relative.lastIndexOf('/')
  return index < 0 ? '' : relative.slice(0, index + 1)
}
/** Bounded source names for an unbuilt official sample. Nothing outside these is read. */
export function pluginEntrySourcePaths(main) {
  if (entryFlavor(main) !== 'javascript') return [main]
  const stem = entryStem(main), dir = entryDir(main)
  const paths = [`${dir}${stem}.ts`, `${dir}${stem}.tsx`]
  if (dir) paths.push(`${stem}.ts`, `${stem}.tsx`)
  for (const source of ['src/', 'plugin-src/', 'source/'])
    paths.push(`${source}${stem}.ts`, `${source}${stem}.tsx`, `${source}${stem}.js`)
  return [...new Set(paths)]
}
export function pluginUiSourcePaths(ui) {
  const base = ui.slice(ui.lastIndexOf('/') + 1)
  const paths = [ui]
  if (entryDir(ui)) paths.push(base)
  for (const source of ['src/', 'ui-src/', 'plugin-src/', 'source/']) paths.push(`${source}${base}`)
  return [...new Set(paths)]
}

async function resolvePackageRoot(root) {
  const rootReal = await realpath(root)
  const rootStat = await lstat(rootReal)
  if (!rootStat.isDirectory()) throw new Error('Plugin folder is not a directory')
  return rootReal
}

function packageFileLimit(relative, typeSource) {
  return typeSource ? PLUGIN_SOURCE_BYTES
    : relative === 'manifest.json' || relative === 'Contents/Sketch/manifest.json'
      ? PLUGIN_MANIFEST_BYTES
      : relative.endsWith('.html') ? PLUGIN_UI_DOCUMENT_BYTES : PLUGIN_FILE_BYTES
}

function packageSizeLimitError(relative, typeSource, limit) {
  if (typeSource) return Object.assign(new Error('Plugin source file exceeds the size limit'), { code: 'PLUGIN_SOURCE_LIMIT' })
  if (limit === PLUGIN_MANIFEST_BYTES) return Object.assign(new Error('Plugin manifest exceeds the 64 KiB size limit'), { code: 'PLUGIN_MANIFEST_TOO_LARGE' })
  if (limit === PLUGIN_UI_BYTES || limit === PLUGIN_UI_ASSET_BYTES || limit === PLUGIN_UI_DOCUMENT_BYTES || relative.endsWith('.html')) {
    const message = limit === PLUGIN_UI_ASSET_BYTES
      ? 'Plugin UI local assets exceed the 2 MiB size limit'
      : limit === PLUGIN_UI_DOCUMENT_BYTES
        ? 'Plugin UI exceeds the bounded local UI size limit'
        : 'Plugin UI exceeds the 512 KiB size limit'
    return Object.assign(new Error(message), { code: 'PLUGIN_UI_TOO_LARGE' })
  }
  return Object.assign(new Error('Plugin file is too large'), { code: 'PLUGIN_FILE_TOO_LARGE' })
}

function pluginUiLimitError(reason, stats) {
  const message = reason === 'count'
    ? `Plugin UI has too many local assets (limit is ${PLUGIN_UI_ASSETS})`
    : reason === 'assets'
      ? `Plugin UI local assets exceed the 2 MiB size limit (${stats.assetBytes} bytes)`
      : `Plugin UI exceeds the 512 KiB size limit (${stats.markupBytes ?? stats.totalBytes} bytes)`
  return Object.assign(new Error(message), { code: 'PLUGIN_UI_TOO_LARGE' })
}

/** Metadata-only resolution of a declared file: canonical path, containment, lstat and size limit. */
async function resolvePackageFile(rootReal, relative, typeSource, sketchScript, limitOverride) {
  const candidate = path.resolve(rootReal, ...pluginRelativeParts(relative, typeSource, sketchScript))
  let fileReal
  try { fileReal = await realpath(candidate) }
  catch (error) {
    if (error?.code !== 'ENOENT') throw error
    const compiled = /\.m?js$/i.test(relative)
    throw Object.assign(new Error(compiled
      ? `Missing built plugin entry ${relative}. Build the plugin to generate the JavaScript named by main.`
      : `Missing plugin file ${relative}`), { code: 'PLUGIN_FILE_MISSING' })
  }
  const rel = path.relative(rootReal, fileReal)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Plugin file escapes its folder')
  const stat = await lstat(fileReal)
  if (!stat.isFile()) throw new Error('Plugin file is not a file')
  const limit = limitOverride ?? packageFileLimit(relative, typeSource)
  if (stat.size > limit) throw packageSizeLimitError(relative, typeSource, limit)
  return { fileReal, stat, limit }
}

async function probeFirstPluginFile(rootReal, paths, typeSource, limitOverride) {
  let missing
  for (const candidate of paths) {
    try { return { ...(await resolvePackageFile(rootReal, candidate, typeSource, false, limitOverride)), relative: candidate } }
    catch (error) {
      if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
      missing ??= error
    }
  }
  throw missing
}

async function probePluginEntry(rootReal, main) {
  if (entryFlavor(main) !== 'javascript') {
    return resolvePackageFile(rootReal, main, true, false)
  }
  try { return await resolvePackageFile(rootReal, main, false, false) }
  catch (error) {
    if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
    for (const candidate of pluginEntrySourcePaths(main)) {
      if (candidate === main) continue
      try { return await resolvePackageFile(rootReal, candidate, entryFlavor(candidate) !== 'javascript', false) }
      catch (candidateError) {
        if (candidateError?.code !== 'PLUGIN_FILE_MISSING') throw candidateError
      }
    }
    throw error
  }
}

async function probePluginUiEntry(rootReal, ui) {
  const resolved = await probeFirstPluginFile(rootReal, pluginUiSourcePaths(ui), false, PLUGIN_UI_DOCUMENT_BYTES)
  if (resolved.stat.size <= PLUGIN_UI_BYTES) return resolved
  const kind = /\.m?js$/i.test(resolved.relative) ? 'script' : 'html'
  const content = await readResolvedPackageFile(rootReal, resolved.relative, false, false, PLUGIN_UI_DOCUMENT_BYTES)
  const stats = analyzePluginUiDocument(content, kind)
  const failure = pluginUiDocumentFailure(stats)
  if (failure) throw pluginUiLimitError(failure, stats)
  return { ...resolved, stats }
}

function finalizePluginUiDocument(content, kind) {
  const stats = analyzePluginUiDocument(content, kind)
  const failure = pluginUiDocumentFailure(stats)
  if (failure) throw pluginUiLimitError(failure, stats)
  return content
}

async function readPluginEntry(rootReal, main, compile) {
  if (entryFlavor(main) !== 'javascript') {
    const source = await readResolvedPackageFile(rootReal, main, true, false)
    if (entryFlavor(main) === 'tsx') {
      if (!compile) return source
      throw Object.assign(new Error(`${main} uses TSX/JSX, which the bounded type stripper cannot load`), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
    }
    return compile ? compilePluginTypeScript(source) : source
  }
  try { return await readResolvedPackageFile(rootReal, main, false, false) }
  catch (error) {
    if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
    for (const candidate of pluginEntrySourcePaths(main)) {
      if (candidate === main) continue
      let source
      try { source = await readResolvedPackageFile(rootReal, candidate, entryFlavor(candidate) !== 'javascript', false) }
      catch (candidateError) { if (candidateError?.code !== 'PLUGIN_FILE_MISSING') throw candidateError; continue }
      if (entryFlavor(candidate) === 'tsx') {
        if (!compile) return source
        throw Object.assign(new Error(`${candidate} uses TSX/JSX, which the bounded type stripper cannot load`), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
      }
      return compile && entryFlavor(candidate) === 'typescript' ? compilePluginTypeScript(source) : source
    }
    throw error
  }
}

async function readPluginUiEntry(rootReal, ui) {
  const paths = pluginUiSourcePaths(ui)
  let resolved
  let missing
  for (const candidate of paths) {
    try {
      resolved = { ...(await resolvePackageFile(rootReal, candidate, false, false, PLUGIN_UI_DOCUMENT_BYTES)), relative: candidate }
      break
    } catch (error) {
      if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
      missing ??= error
    }
  }
  if (!resolved) throw missing
  const kind = /\.m?js$/i.test(resolved.relative) ? 'script' : 'html'
  let content = await readResolvedPackageFile(rootReal, resolved.relative, false, false, PLUGIN_UI_DOCUMENT_BYTES)
  if (kind === 'html') {
    const references = findLocalPluginUiAssetReferences(content, resolved.relative)
    if (references.length) {
      const contents = new Map()
      for (const reference of references) {
        if (contents.has(reference.assetPath)) continue
        let asset
        try {
          asset = await readResolvedPackageFile(rootReal, reference.assetPath, false, false, PLUGIN_UI_ASSET_BYTES)
        } catch (error) {
          if (error?.code === 'PLUGIN_FILE_MISSING') {
            throw Object.assign(new Error(`Missing plugin UI asset ${reference.assetPath}`), { code: 'PLUGIN_FILE_MISSING' })
          }
          throw error
        }
        if (Buffer.byteLength(asset, 'utf8') > PLUGIN_UI_ASSET_BYTES) {
          throw pluginUiLimitError('assets', { assetBytes: Buffer.byteLength(asset, 'utf8') })
        }
        contents.set(reference.assetPath, asset)
      }
      content = inlinePluginUiAssets(content, references, contents)
    }
  }
  return finalizePluginUiDocument(content, kind)
}

export function readPluginFile(root, relative) {
  return readPackageFile(root, relative, false, false)
}

async function readPackageFile(root, relative, typeSource, sketchScript) {
  return readResolvedPackageFile(await resolvePackageRoot(root), relative, typeSource, sketchScript)
}

async function readResolvedPackageFile(rootReal, relative, typeSource, sketchScript, limitOverride) {
  const { fileReal, stat, limit } = await resolvePackageFile(rootReal, relative, typeSource, sketchScript, limitOverride)
  const file = await open(fileReal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const admitted = await file.stat()
    if (!admitted.isFile() || admitted.dev !== stat.dev || admitted.ino !== stat.ino || admitted.size > limit)
      throw new Error('Plugin file changed while being read')
    const data = Buffer.allocUnsafe(admitted.size + 1)
    let size = 0
    while (size < data.length) {
      const read = await file.read(data, size, data.length - size, size)
      if (!read.bytesRead) break
      size += read.bytesRead
    }
    if (size > admitted.size) throw new Error('Plugin file changed while being read')
    return data.toString('utf8', 0, size)
  } finally { await file.close() }
}

function safeZipEntryPath(name) {
  const cleaned = String(name).replaceAll('\\', '/').replace(/^\.\//, '')
  if (!cleaned || cleaned.startsWith('/') || cleaned.includes('\0')) return null
  const parts = cleaned.split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) return null
  return parts.join('/')
}

/** Host-side bounded ZIP extraction that never trusts header originalSize. */
export function extractPluginArchiveBytes(bytes) {
  return extractPluginEntries(bytes, false)
}

// The file reader owns a private snapshot. Public callers retain their input
// and may mutate it immediately after validation returns.
function extractPluginEntries(bytes, owned) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22) throw new Error('Plugin archive is not a valid zip')
  if (bytes.byteLength > PLUGIN_ZIP_BYTES) throw new Error('Plugin archive is too large')
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  const minOff = Math.max(0, buf.length - 65557)
  for (let off = buf.length - 22; off >= minOff; off--) {
    if (buf.readUInt32LE(off) !== EOCD_SIG) continue
    if (off + 22 + buf.readUInt16LE(off + 20) === buf.length) { eocd = off; break }
  }
  if (eocd < 0) throw new Error('Plugin archive is not a valid zip')
  const diskNo = buf.readUInt16LE(eocd + 4)
  const cdDisk = buf.readUInt16LE(eocd + 6)
  const entryCount = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (diskNo !== 0 || cdDisk !== 0 || entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff || cdOffset + cdSize > eocd) {
    throw new Error('Plugin archive format is unsupported')
  }
  const files = new Map()
  let cursor = cdOffset
  const cdEnd = cdOffset + cdSize
  let totalUncompressed = 0
  let count = 0
  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > cdEnd || buf.readUInt32LE(cursor) !== CD_SIG) throw new Error('Plugin archive is not a valid zip')
    const flags = buf.readUInt16LE(cursor + 8)
    const method = buf.readUInt16LE(cursor + 10)
    const crc = buf.readUInt32LE(cursor + 16)
    const compSize = buf.readUInt32LE(cursor + 20)
    const origSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localOffset = buf.readUInt32LE(cursor + 42)
    if (cursor + 46 + nameLen + extraLen + commentLen > cdEnd) throw new Error('Plugin archive is not a valid zip')
    const rawName = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen)
    cursor += 46 + nameLen + extraLen + commentLen
    if (rawName.endsWith('/')) continue
    if ((flags & 1) !== 0 || compSize === 0xffffffff || origSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('Plugin archive format is unsupported')
    }
    const rel = safeZipEntryPath(rawName)
    if (!rel || rel === '__proto__' || files.has(rel)) throw new Error('Plugin archive contains an unsafe or duplicate path')
    count += 1
    if (count > PLUGIN_ZIP_ENTRIES) throw new Error('Plugin archive has too many files')
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== LFH_SIG) throw new Error('Plugin archive is not a valid zip')
    const lfhNameLen = buf.readUInt16LE(localOffset + 26)
    const lfhExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen
    const dataEnd = dataStart + compSize
    if (dataStart > cdOffset || dataEnd > cdOffset || dataEnd < dataStart) throw new Error('Plugin archive is not a valid zip')
    const remaining = PLUGIN_ZIP_UNCOMPRESSED_BYTES - totalUncompressed
    const payload = buf.subarray(dataStart, dataEnd)
    let inflated
    if (method === 0) {
      if (compSize > remaining) throw new Error('Plugin archive expands too far')
      if (origSize !== compSize) throw new Error('Plugin archive header size mismatch')
      if (nodeCrc32(payload) !== crc) throw new Error('Plugin archive checksum mismatch')
      inflated = owned ? payload : Buffer.from(payload)
    } else if (method === 8) {
      try {
        inflated = inflateRawSync(payload, { maxOutputLength: remaining })
      } catch (error) {
        if (error?.code === 'ERR_BUFFER_TOO_LARGE' || /Cannot create a Buffer|maxOutputLength/i.test(String(error?.message))) {
          throw new Error('Plugin archive expands too far')
        }
        throw new Error('Plugin archive is not a valid zip')
      }
      if (inflated.length !== origSize) throw new Error('Plugin archive size mismatch')
      if (nodeCrc32(inflated) !== crc) throw new Error('Plugin archive checksum mismatch')
    } else {
      throw new Error('Plugin archive uses an unsupported compression method')
    }
    totalUncompressed += inflated.length
    if (totalUncompressed > PLUGIN_ZIP_UNCOMPRESSED_BYTES) throw new Error('Plugin archive expands too far')
    files.set(rel, inflated)
  }
  return files
}

async function readArchiveFileBytes(filePath) {
  const real = await realpath(filePath)
  const stat = await lstat(real)
  if (!stat.isFile()) throw new Error('Plugin archive is not a regular file')
  if (stat.size < 22 || stat.size > PLUGIN_ZIP_BYTES) throw new Error('Plugin archive is too large or invalid')
  const fh = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const admitted = await fh.stat()
    if (!admitted.isFile() || admitted.dev !== stat.dev || admitted.ino !== stat.ino || admitted.size > PLUGIN_ZIP_BYTES) {
      throw new Error('Plugin archive changed while being read')
    }
    const buf = Buffer.allocUnsafe(admitted.size + 1)
    let size = 0
    while (size < buf.length) {
      const res = await fh.read(buf, size, buf.length - size, size)
      if (!res.bytesRead) break
      size += res.bytesRead
    }
    if (size > admitted.size) throw new Error('Plugin archive changed while being read')
    return { real, bytes: buf.subarray(0, size) }
  } finally { await fh.close() }
}

function buildGrantMetadata(manifestText, manifestPath, sketchFiles = [], sketchResources = []) {
  const parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
  const declaredFiles = new Set()
  if (parsed.native) {
    // Native plugins execute only through runNative() and never expose script files.
  } else if (parsed.sketch) {
    for (const s of parsed.scripts) declaredFiles.add(s)
    for (const s of sketchFiles) declaredFiles.add(s)
    if (sketchResources.length > PLUGIN_SKETCH_RESOURCES) throw new Error('Sketch plugin resources exceed the host limit')
  } else {
    declaredFiles.add(parsed.main)
    if (parsed.uiFiles) {
      for (const file of Object.values(parsed.uiFiles)) declaredFiles.add(file)
    } else if (parsed.ui) {
      declaredFiles.add(parsed.ui)
    }
  }
  return {
    parsed,
    declaredFiles,
    sketchResourceSet: new Set(parsed.sketch ? sketchResources : []),
    allowedDomains: [...(parsed.allowedDomains ?? [])],
  }
}

export function createPluginDirectoryHost({ nativePolicyPath = null, nativeStoragePath = null, runSketchResource } = {}) {
  const grants = new Map()
  let declared = new Map()
  let picked = null
  return {
    async take(root) {
      const id = randomUUID()
      const rootReal = await resolvePackageRoot(root)
      const { manifestText, manifestPath, sketchPrefix } = await readLocalManifestDescriptor(rootReal)
      const parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
      if (parsed.native) {
        const platformKey = nativePlatformKey()
        if (!platformKey) throw Object.assign(new Error('Native plugins are unsupported on this platform'), { code: 'NATIVE_PLATFORM_UNSUPPORTED' })
        resolveNativeFolderExecutable(rootReal, parsed, platformKey, { readBytes: false })
      }
      const sketchRoot = sketchPrefix ? path.join(rootReal, sketchPrefix) : rootReal
      const sketchFiles = parsed.sketch ? await enumerateSketchFolderFiles(sketchRoot) : undefined
      const sketchResources = parsed.sketch ? await enumerateSketchFolderResources(rootReal, manifestPath) : undefined
      const meta = buildGrantMetadata(manifestText, manifestPath, sketchFiles ?? [], sketchResources ?? [])
      if (picked) grants.delete(picked)
      picked = id
      grants.set(id, {
        kind: 'folder',
        root: rootReal,
        manifestText,
        manifestPath,
        sketchPrefix,
        sketchFiles,
        sketchResources,
        sketchResourceRoot: path.join(rootReal, 'Contents', 'Resources'),
        ...meta,
      })
      return {
        grant: id,
        manifestText,
        displayName: path.basename(rootReal),
        ...(sketchFiles ? { sketchFiles, manifestPath } : {}),
        ...(sketchResources ? { sketchResources } : {}),
        ...(parsed.native ? { manifestPath, native: true, nativePlatforms: Object.keys(parsed.executables) } : {}),
      }
    },
    /** Admit a user-picked .zip / .figma / .sketchplugin archive directly in main process.
     * Storage scope binds to canonical archive path + manifest.id (not archive byte digest),
     * so 1-byte plugin upgrades preserve user data while distinct archive files stay isolated. */
    async takeArchive(filePath) {
      const id = randomUUID()
      const { real, bytes } = await readArchiveFileBytes(filePath)
      const entries = extractPluginEntries(bytes, true)
      const manifests = [...entries.keys()].filter(p => p === 'manifest.json' || p.endsWith('/manifest.json'))
      if (manifests.length !== 1) throw new Error('Plugin archive must contain one manifest.json')
      const manifestPath = manifests[0]
      const manifestBuf = entries.get(manifestPath)
      if (manifestBuf.length > PLUGIN_MANIFEST_BYTES || manifestBuf.includes(0)) throw new Error('Invalid plugin manifest')
      const manifestText = manifestBuf.toString('utf8')
      const parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
      const archiveRoot = manifestPath.slice(0, -'manifest.json'.length)
      const archiveFiles = new Map()
      const sketchFiles = parsed.sketch ? [] : undefined
      const sketchResources = parsed.sketch ? [] : undefined
      const resourceFiles = parsed.sketch ? new Map() : undefined
      const nativeFiles = parsed.native ? new Map() : undefined
      let resourceBytes = 0
      let outerResourceCount = 0
      const debugMaps = { count: 0, bytes: 0 }
      const runtimeResources = { bytes: 0, images: 0 }
      if (parsed.native) {
        const declaredPaths = new Set(Object.values(parsed.executables))
        for (const [fullPath, buf] of entries) {
          if (!fullPath.startsWith(archiveRoot) || fullPath === manifestPath) continue
          const rel = fullPath.slice(archiveRoot.length)
          if (!declaredPaths.has(rel)) continue
          if (nativeFiles.has(rel) || buf.length <= 0 || buf.length > NATIVE_PLUGIN_EXECUTABLE_BYTES) {
            throw new Error('Invalid native plugin executable')
          }
          nativeFiles.set(rel, Buffer.from(buf))
        }
        for (const rel of declaredPaths) {
          if (!nativeFiles.has(rel)) throw new Error('Native plugin archive is missing a declared executable')
        }
      }
      for (const [fullPath, buf] of parsed.native ? [] : entries) {
        if (parsed.sketch) {
          const resource = sketchBundleResourceName(manifestPath, fullPath)
          if (resource) {
            if (resourceFiles.has(resource) || buf.length > PLUGIN_SKETCH_RESOURCE_FILE_BYTES)
              throw new Error('Invalid Sketch plugin resource')
            outerResourceCount += 1
            if (outerResourceCount > PLUGIN_SKETCH_RESOURCES || resourceBytes + buf.length > PLUGIN_SKETCH_RESOURCE_BYTES)
              throw new Error('Sketch plugin resources exceed the host limit')
            resourceBytes += buf.length
            if (isSketchDebugSourceMapName(resource)) {
              assertSketchDebugSourceMapBounds(resource, buf.length, debugMaps)
              if (consumeSketchDebugSourceMap(resource, buf, debugMaps)) continue
            }
            admitSketchRuntimeResource(resource, buf.length, runtimeResources)
            resourceFiles.set(resource, Buffer.from(buf))
            sketchResources.push(resource)
            continue
          }
        }
        if (!fullPath.startsWith(archiveRoot) || fullPath === manifestPath) continue
        const rel = fullPath.slice(archiveRoot.length)
        if (buf.includes(0)) continue
        if (parsed.sketch) {
          try {
            const norm = pluginRelativeParts(rel, false, true).join('/')
            archiveFiles.set(norm, buf.toString('utf8'))
            sketchFiles.push(norm)
          } catch { /* ignore non-script assets */ }
        } else {
          archiveFiles.set(rel, buf.toString('utf8'))
        }
      }
      if (sketchResources) sketchResources.sort((a, b) => a.localeCompare(b, 'en'))
      const meta = buildGrantMetadata(manifestText, manifestPath, sketchFiles ?? [], sketchResources ?? [])
      if (picked) grants.delete(picked)
      picked = id
      grants.set(id, {
        kind: 'archive',
        root: real,
        manifestText,
        manifestPath,
        sketchPrefix: '',
        sketchFiles,
        sketchResources,
        resourceFiles,
        nativeFiles,
        archiveFiles,
        ...meta,
      })
      return {
        grant: id,
        manifestText,
        displayName: path.basename(real),
        ...(sketchFiles ? { sketchFiles, manifestPath } : {}),
        ...(sketchResources ? { sketchResources } : {}),
        ...(parsed.native ? { manifestPath, native: true, nativePlatforms: Object.keys(parsed.executables) } : {}),
      }
    },
    /** Refresh declarations and retain grants for unchanged packages and the picked folder. */
    enableDeclared(plugins) {
      const enabled = []
      const next = new Map()
      for (const plugin of Array.isArray(plugins) ? plugins : []) {
        if (enabled.length >= LOCAL_PLUGIN_ENABLE_LIMIT) break
        if (!plugin || typeof plugin.root !== 'string' || typeof plugin.id !== 'string' || typeof plugin.name !== 'string' || typeof plugin.manifestText !== 'string') continue
        if (next.has(plugin.id)) continue
        const manifestPath = typeof plugin.manifestPath === 'string' ? plugin.manifestPath : 'manifest.json'
        const sketchPrefix = typeof plugin.sketchPrefix === 'string' ? plugin.sketchPrefix : ''
        const sketchFiles = Array.isArray(plugin.sketchFiles) ? plugin.sketchFiles : undefined
        const sketchResources = Array.isArray(plugin.sketchResources) ? plugin.sketchResources : undefined
        let meta
        try { meta = buildGrantMetadata(plugin.manifestText, manifestPath, sketchFiles ?? [], sketchResources ?? []) } catch { continue }
        const previous = declared.get(plugin.id)
        const unchanged = previous?.root === plugin.root && previous.manifestText === plugin.manifestText && previous.manifestPath === manifestPath
        const grant = unchanged ? previous.grant : randomUUID()
        if (!unchanged) {
          grants.set(grant, {
            kind: 'folder',
            root: plugin.root,
            manifestText: plugin.manifestText,
            manifestPath,
            sketchPrefix,
            sketchFiles,
            sketchResources,
            sketchResourceRoot: path.join(plugin.root, 'Contents', 'Resources'),
            ...meta,
          })
        } else {
          // Keep sketch file and resource lists fresh if package files were added.
          const existing = grants.get(grant)
          if (existing && sketchFiles) {
            existing.sketchFiles = sketchFiles
            existing.sketchResources = sketchResources
            existing.sketchResourceSet = meta.sketchResourceSet
            existing.declaredFiles = meta.declaredFiles
          }
        }
        next.set(plugin.id, { grant, root: plugin.root, manifestText: plugin.manifestText, manifestPath })
        const nativeMeta = meta.parsed.native
          ? { manifestPath, native: true, nativePlatforms: Object.keys(meta.parsed.executables) }
          : {}
        enabled.push({
          grant,
          id: plugin.id,
          name: plugin.name,
          displayName: plugin.name,
          manifestText: plugin.manifestText,
          ...(sketchFiles ? { sketchFiles, manifestPath } : {}),
          ...(sketchResources ? { sketchResources } : {}),
          ...nativeMeta,
        })
      }
      for (const [id, entry] of declared) {
        if (next.get(id)?.grant !== entry.grant) grants.delete(entry.grant)
      }
      declared = next
      return enabled
    },
    async read(id, paths) {
      const entry = grants.get(id)
      if (!entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      if (!Array.isArray(paths) || paths.length < 1 || paths.length > NAMED_UI_LIMIT + 1) throw new Error('Invalid plugin read')
      const files = {}
      const readRoot = entry.sketchPrefix ? path.join(entry.root, entry.sketchPrefix) : entry.root
      let rootReal
      const resolvedRoot = async () => {
        if (rootReal === undefined) rootReal = await resolvePackageRoot(readRoot)
        return rootReal
      }
      for (const relative of paths) {
        if (typeof relative !== 'string' || !entry.declaredFiles.has(relative)) {
          throw new Error('Plugin file is not declared in manifest')
        }
        if (entry.kind === 'archive') {
          const text = await readArchiveEntry(entry, relative)
          files[relative] = text
        } else if (entry.parsed.sketch) {
          files[relative] = await readResolvedPackageFile(await resolvedRoot(), relative, false, true)
        } else {
          const folderReal = await resolvedRoot()
          const isUi = relative === entry.parsed.ui ||
            Object.values(entry.parsed.uiFiles ?? {}).includes(relative)
          files[relative] = relative === entry.parsed.main
            ? await readPluginEntry(folderReal, relative, true)
            : isUi
              ? await readPluginUiEntry(folderReal, relative)
              : await readResolvedPackageFile(folderReal, relative, false, false)
        }
      }
      if (grants.get(id) !== entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return { files }
    },
    async readResources(id, paths) {
      const entry = grants.get(id)
      if (!entry || !entry.parsed.sketch) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      if (!Array.isArray(paths) || paths.length < 1 || paths.length > 64) throw new Error('Invalid plugin resource read')
      const files = {}
      let total = 0
      for (const name of paths) {
        if (typeof name !== 'string' || !entry.sketchResourceSet?.has(name)) throw new Error('Plugin resource is not part of this package')
        const bytes = entry.kind === 'archive'
          ? entry.resourceFiles?.get(name)
          : await readSketchResourceBytes(entry.sketchResourceRoot, name)
        if (!bytes) throw Object.assign(new Error(`Missing plugin resource ${name}`), { code: 'PLUGIN_FILE_MISSING' })
        total += bytes.length
        if (total > PLUGIN_SKETCH_RESOURCE_BYTES) throw new Error('Plugin resource response is too large')
        files[name] = Buffer.from(bytes).toString('base64')
      }
      if (grants.get(id) !== entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return { files }
    },
    // A package read grant cannot authorize a process. Only a runner supplied
    // by the trusted desktop host can approve the exact bytes and arguments.
    exec(id, request) {
      const entry = grants.get(id)
      const deny = () => { throw Object.assign(new Error('Plugin tool not authorized'), { code: 'PLUGIN_PROCESS_DENIED' }) }
      if (!entry?.parsed.sketch)
        throw Object.assign(new Error('A Sketch resource grant is required'), { code: 'PLUGIN_GRANT' })
      if (typeof runSketchResource !== 'function') return deny()
      const name = parseSketchResourceReference(request?.file)
      if (!name || !entry.sketchResourceSet?.has(name) || request.cwd !== undefined) return deny()
      const args = request.args ?? []
      if (!Array.isArray(args) || args.length > 128 || args.some(a => typeof a !== 'string' || a.includes('\0')) ||
          args.reduce((n, arg) => n + Buffer.byteLength(arg), 0) > 16_384)
        throw new Error('Plugin process arguments exceed the host limit')
      if (request.input !== undefined && (typeof request.input !== 'string' || Buffer.byteLength(request.input) > 1024 * 1024))
        return deny()
      const bytes = entry.kind === 'archive' ? entry.resourceFiles?.get(name) : readSketchResourceSync(entry.sketchResourceRoot, name)
      if (!bytes?.length || grants.get(id) !== entry) return deny()
      const result = runSketchResource({ name, bytes: Buffer.from(bytes), args: [...args], input: request.input })
      if (!result || !Number.isSafeInteger(result.status) ||
          typeof result.stdout !== 'string' || typeof result.stderr !== 'string' ||
          Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > 1024 * 1024) return deny()
      return { status: result.status, stdout: result.stdout, stderr: result.stderr }
    },
    /** Execute one host-authorized native CLI plugin. Execution is always
     * re-authorized from the host policy file and the exact executable bytes. */
    async runNative(id, input, services = {}) {
      const entry = grants.get(id)
      if (!entry || !entry.parsed.native) throw Object.assign(new Error('Plugin is not an authorized native plugin'), { code: 'PLUGIN_GRANT' })
      const platformKey = nativePlatformKey()
      if (!platformKey) throw Object.assign(new Error('Native plugins are unsupported on this platform'), { code: 'NATIVE_PLATFORM_UNSUPPORTED' })
      const relative = entry.parsed.executables[platformKey]
      if (!relative) throw Object.assign(new Error(`Native plugin has no executable for ${platformKey}`), { code: 'NATIVE_PLATFORM_UNSUPPORTED' })
      let executableBytes, executableName
      if (entry.kind === 'archive') {
        executableBytes = entry.nativeFiles?.get(relative)
        if (!executableBytes) throw Object.assign(new Error('Native plugin executable is missing'), { code: 'NATIVE_EXECUTABLE_MISSING' })
        executableName = path.basename(relative)
      } else {
        const resolved = resolveNativeFolderExecutable(entry.root, entry.parsed, platformKey)
        executableBytes = resolved.bytes
        executableName = resolved.basename
      }
      if (grants.get(id) !== entry) throw Object.assign(new Error('Plugin is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return await runNativePlugin({
        manifest: entry.parsed, platformKey, executableBytes, executableName,
        policyPath: nativePolicyPath, input,
        services: { storagePath: nativeStoragePath, ...services },
      })
    },
    /** Host-owned network allowlist derived strictly from the admitted manifest. */
    allowedDomains(id) {
      const entry = grants.get(id)
      if (!entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return [...entry.allowedDomains]
    },
    declaredRemovalTarget(id) {
      const entry = grants.get(id)
      if (!entry || entry.kind !== 'folder') {
        throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
      }
      const activeDeclared = declared.get(entry.parsed.id)
      if (!activeDeclared || activeDeclared.grant !== id || activeDeclared.root !== entry.root) {
        throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
      }
      return {
        id: entry.parsed.id,
        name: entry.parsed.name,
        root: entry.root,
        storageScope: this.storageScope(id),
      }
    },
    storageScope(id) {
      const entry = grants.get(id)
      if (!entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      const prefix = entry.kind === 'archive' ? 'archive-plugin\0' : 'folder-plugin\0'
      return createHash('sha256').update(prefix).update(entry.root).update('\0').update(entry.parsed.id).digest('hex')
    },
    clear() {
      if (!picked) return
      grants.delete(picked)
      picked = null
    },
  }
}

async function readArchiveEntry(entry, relative) {
  const archiveFiles = entry.archiveFiles
  if (entry.parsed.sketch) {
    const content = archiveFiles.get(relative)
    if (content === undefined) throw Object.assign(new Error(`Missing plugin file ${relative}`), { code: 'PLUGIN_FILE_MISSING' })
    return content
  }
  if (relative === entry.parsed.main) {
    if (archiveFiles.has(relative)) {
      const content = archiveFiles.get(relative)
      const flavor = entryFlavor(relative)
      if (flavor === 'tsx') throw Object.assign(new Error(`${relative} uses TSX/JSX, which the bounded type stripper cannot load`), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
      return flavor === 'typescript' ? compilePluginTypeScript(content) : content
    }
    for (const candidate of pluginEntrySourcePaths(relative)) {
      if (!archiveFiles.has(candidate)) continue
      const content = archiveFiles.get(candidate)
      const flavor = entryFlavor(candidate)
      if (flavor === 'tsx') throw Object.assign(new Error(`${candidate} uses TSX/JSX, which the bounded type stripper cannot load`), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
      return flavor === 'typescript' ? compilePluginTypeScript(content) : content
    }
    throw Object.assign(new Error(`Missing built plugin entry ${relative}. Build the plugin to generate the JavaScript named by main.`), { code: 'PLUGIN_FILE_MISSING' })
  }
  const isUi = relative === entry.parsed.ui ||
    Object.values(entry.parsed.uiFiles ?? {}).includes(relative)
  if (isUi) {
    for (const candidate of pluginUiSourcePaths(relative)) {
      if (archiveFiles.has(candidate)) {
        const kind = /\.m?js$/i.test(candidate) ? 'script' : 'html'
        let content = archiveFiles.get(candidate)
        if (Buffer.byteLength(content, 'utf8') > PLUGIN_UI_DOCUMENT_BYTES) {
          throw packageSizeLimitError(candidate, false, PLUGIN_UI_DOCUMENT_BYTES)
        }
        if (kind === 'html') {
          const references = findLocalPluginUiAssetReferences(content, candidate)
          if (references.length) {
            const contents = new Map()
            for (const reference of references) {
              if (contents.has(reference.assetPath)) continue
              const asset = archiveFiles.get(reference.assetPath)
              if (asset === undefined) {
                throw Object.assign(new Error(`Missing plugin UI asset ${reference.assetPath}`), { code: 'PLUGIN_FILE_MISSING' })
              }
              if (Buffer.byteLength(asset, 'utf8') > PLUGIN_UI_ASSET_BYTES) {
                throw pluginUiLimitError('assets', { assetBytes: Buffer.byteLength(asset, 'utf8') })
              }
              contents.set(reference.assetPath, asset)
            }
            content = inlinePluginUiAssets(content, references, contents)
          }
        }
        return finalizePluginUiDocument(content, kind)
      }
    }
    throw Object.assign(new Error(`Missing plugin file ${relative}`), { code: 'PLUGIN_FILE_MISSING' })
  }
  const content = archiveFiles.get(relative)
  if (content === undefined) throw Object.assign(new Error(`Missing plugin file ${relative}`), { code: 'PLUGIN_FILE_MISSING' })
  return content
}
