import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync, watch } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { crc32 as nodeCrc32, inflateRawSync } from 'node:zlib'
import { validManifestDomain } from './plugin-ui-network.mjs'
import { renameWithRetry } from './atomic-replace.mjs'
import { declaredPluginEcosystem, parsedPluginEcosystem, pluginIdentityKey } from './plugin-ecosystem.mjs'
import { CATALOG_PLUGIN_FOLDER_PATTERN, PLUGIN_INSTALL_LAYOUT_MESSAGE, isPluginLayoutMismatch, validateExpectedLayout } from './plugin-install-layout.mjs'
import { bundlePluginSource, compilePluginTypeScript, PLUGIN_BUNDLE_INPUT_BYTES, PLUGIN_BUNDLE_MAX_FILES, PLUGIN_SOURCE_BYTES, validatePluginJavaScript } from './plugin-source.mjs'
import { NATIVE_PLUGIN_EXECUTABLE_BYTES, isNativePluginManifestObject, nativePlatformKey, parseNativePluginManifestValue, resolveNativeFolderExecutable, runNativePlugin } from './native-plugin-host.mjs'
import { createSketchDebugSourceMapBudget, PLUGIN_SKETCH_DEBUG_SOURCEMAP_FILE_BYTES } from './sketch-debug-sourcemap.mjs'
import { adaptInstalledSketchCatalogScript } from './sketch-catalog-adaptations.mjs'
import { readAdaptedFigmaCatalogFile } from './figma-catalog-adaptations.mjs'
import { adaptGlyphPaletteResourceBytes } from './glyph-palette-offline.mjs'
import { buildSketchManifestAdmission, SKETCH_MANIFEST_SCAN_BYTES } from './sketch-manifest-admission.mjs'

export const PLUGIN_MANIFEST_BYTES = 64 * 1024
export const PLUGIN_FILE_BYTES = 2 * 1024 * 1024
const PLUGIN_SKETCH_SCRIPT_BYTES = 1024 * 1024
export const PLUGIN_UI_BYTES = 512 * 1024
export const PLUGIN_SKETCH_UI_BYTES = 2 * 1024 * 1024
export const PLUGIN_CODEGEN_UI_BYTES = 2 * 1024 * 1024
export const PLUGIN_ZIP_BYTES = 16 * 1024 * 1024
export const PLUGIN_ZIP_UNCOMPRESSED_BYTES = 16 * 1024 * 1024
export const PLUGIN_ZIP_ENTRIES = 4096
export const PLUGIN_SKETCH_RESOURCES = 4096
export const PLUGIN_SKETCH_RESOURCE_BYTES = 16 * 1024 * 1024
export const PLUGIN_SKETCH_RESOURCE_FILE_BYTES = 8 * 1024 * 1024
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
const suffixes = new Set(['js', 'mjs', 'cjs', 'html', 'json', 'css', 'svg'])
const SKETCH_BUNDLE_MANIFEST_PATH = 'Contents/Sketch/manifest.json'

function isSketchBundleManifestPath(value) {
  const normalized = String(value).replaceAll('\\', '/')
  return normalized === SKETCH_BUNDLE_MANIFEST_PATH || normalized.endsWith(`/${SKETCH_BUNDLE_MANIFEST_PATH}`)
}

/** Select one plugin manifest from folder/archive paths. A unique built Sketch
 * bundle manifest wins over shallower source manifests; otherwise the single
 * unique outermost manifest wins. Multiple built bundles or tied outermost
 * manifests fail closed instead of guessing. */
export function selectOutermostManifest(paths) {
  const manifests = [...paths].filter(path => path === 'manifest.json' || path.endsWith('/manifest.json'))
    .sort((left, right) => left.split('/').length - right.split('/').length || left.localeCompare(right))
  if (!manifests.length) throw new Error('Plugin archive must contain one manifest.json')
  const builtSketch = manifests.filter(isSketchBundleManifestPath)
  if (builtSketch.length > 1) throw new Error('Plugin archive must contain one manifest.json')
  if (builtSketch.length === 1) return builtSketch[0]
  const depth = manifests[0].split('/').length
  const outermost = manifests.filter(path => path.split('/').length === depth)
  if (outermost.length !== 1) throw new Error('Plugin archive must contain one manifest.json')
  return outermost[0]
}

/** Package root directory for a selected manifest: a built Sketch bundle root
 * (the directory containing Contents/) or the directory holding manifest.json. */
function pluginRootForManifestPath(manifestPath) {
  const normalized = String(manifestPath).replaceAll('\\', '/')
  if (normalized === 'manifest.json' || normalized === SKETCH_BUNDLE_MANIFEST_PATH) return ''
  if (normalized.endsWith(`/${SKETCH_BUNDLE_MANIFEST_PATH}`))
    return normalized.slice(0, -(SKETCH_BUNDLE_MANIFEST_PATH.length + 1))
  if (normalized.endsWith('/manifest.json')) return normalized.slice(0, -'manifest.json'.length - 1)
  throw new Error('Invalid plugin manifest')
}

async function resolveSelectedPluginRoot(rootReal, rootRel) {
  if (!rootRel) return rootReal
  const selected = await realpath(path.join(rootReal, ...rootRel.split('/')))
  const rel = path.relative(rootReal, selected)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ||
      rel.split(path.sep).join('/') !== rootRel) {
    throw new Error('Plugin folder escapes its selected directory')
  }
  const stat = await lstat(selected)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid plugin folder')
  return selected
}

async function selectLocalPluginFolderRoot(rootReal) {
  const manifests = []
  let entriesSeen = 0
  async function walk(directory, prefix) {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))
    for (const entry of entries) {
      const name = entry.name
      if (!name || name === '.' || name === '..' || name === '__proto__' || name === '__MACOSX' || name.startsWith('._') ||
          /[\\/\u0000-\u001f\u007f]/.test(name)) continue
      const relative = prefix ? `${prefix}/${name}` : name
      if (relative.length > 512) throw new Error('Plugin folder contains an invalid path')
      entriesSeen += 1
      if (entriesSeen > LOCAL_PLUGIN_INSTALL_FILES) throw new Error('Plugin folder has too many files')
      const full = path.join(directory, name)
      const stat = await lstat(full)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        if (await realpath(full) !== full) continue
        await walk(full, relative)
        continue
      }
      if (!stat.isFile()) continue
      if (name === 'manifest.json') manifests.push(relative)
    }
  }
  await walk(rootReal, '')
  const manifestPath = selectOutermostManifest(manifests)
  return resolveSelectedPluginRoot(rootReal, pluginRootForManifestPath(manifestPath))
}
const sketchSuffixes = new Set(['js', 'mjs', 'cocoascript', 'sketchscript', 'json'])
const NAMED_UI_LIMIT = 16
const LOCAL_FOLDER_ID_PREFIX = 'futureox.local.folder:'
function checkSuppliedIdentity(manifest) {
  for (const id of [manifest?.id, manifest?.identifier]) {
    if (typeof id === 'string' && (id.trim().startsWith(LOCAL_FOLDER_ID_PREFIX) || id.trim().startsWith('local-folder:')))
      throw new Error('Reserved local plugin id')
  }
}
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

async function enumerateSketchFolderResources(root, manifestPath) {
  const resourceRoot = path.join(root, 'Contents', 'Resources')
  let rootStat
  try { rootStat = await lstat(resourceRoot) } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || await realpath(resourceRoot) !== resourceRoot) return []
  const found = []
  let totalBytes = 0
  const debugSourceMaps = createSketchDebugSourceMapBudget()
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
      if (debugSourceMaps.canConsider(normalized, stat.size)) {
        const bytes = await readSketchResourceBytes(resourceRoot, normalized, PLUGIN_SKETCH_DEBUG_SOURCEMAP_FILE_BYTES)
        if (debugSourceMaps.tryExclude(normalized, bytes)) continue
      }
      if (stat.size > PLUGIN_SKETCH_RESOURCE_FILE_BYTES) throw new Error('Sketch plugin resource file is too large')
      if (found.length >= PLUGIN_SKETCH_RESOURCES || totalBytes + stat.size > PLUGIN_SKETCH_RESOURCE_BYTES)
        throw new Error('Sketch plugin resources exceed the host limit')
      totalBytes += stat.size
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
    if (['__proto__', 'constructor', 'prototype'].includes(name) || requiredText(name, 80) !== name) throw new Error('Invalid plugin UI name')
    return [name, uiPath(file)]
  }))
}

function parseDomainArray(list) {
  if (list == null) return []
  if (!Array.isArray(list) || list.length > 40 || !list.every(validManifestDomain)) {
    throw new Error('Invalid plugin manifest')
  }
  return list.filter(item => item !== 'none')
}

function parseManifestNetworkDomains(networkAccess) {
  if (networkAccess == null) return { allowedDomains: [], devAllowedDomains: [] }
  if (typeof networkAccess !== 'object' || Array.isArray(networkAccess)) throw new Error('Invalid plugin manifest')
  const allowedDomains = parseDomainArray(networkAccess.allowedDomains)
  const devAllowedDomains = parseDomainArray(networkAccess.devAllowedDomains)
  if (allowedDomains.length + devAllowedDomains.length > 40) throw new Error('Invalid plugin manifest')
  return { allowedDomains, devAllowedDomains }
}

const VALID_FIGMA_CAPABILITIES = new Set(['textreview', 'codegen', 'inspect', 'vscode'])

function parseManifestCapabilities(value) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 8 || value.some(item => typeof item !== 'string' || !VALID_FIGMA_CAPABILITIES.has(item))) {
    throw new Error('Invalid plugin manifest')
  }
  return [...value]
}

export function declaredPluginUiLimitBytes(parsed) {
  if (parsed?.sketch === true) return PLUGIN_SKETCH_UI_BYTES
  return parsed?.offlineCodegenUi === true ? PLUGIN_CODEGEN_UI_BYTES : PLUGIN_UI_BYTES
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
  let runnableCount = 0
  let selectionFinishCount = 0
  let unsupportedSelectionOnly = false
  for (const item of value.commands) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid plugin manifest')
    if (item.script === undefined) continue
    const normalized = String(item.script).trim().replaceAll('\\', '/').replace(/^\.\//, '')
    const resolved = pluginRelativeParts(normalized, false, true).join('/')
    scripts.push(resolved)
    const hasManual = (typeof item.handler === 'string' && item.handler.trim().length > 0) ||
      (typeof item.handlers?.run === 'string' && item.handlers.run.trim().length > 0)
    const actionsObj = item.handlers && typeof item.handlers === 'object' && !Array.isArray(item.handlers) &&
      item.handlers.actions && typeof item.handlers.actions === 'object' && !Array.isArray(item.handlers.actions)
      ? item.handlers.actions
      : null
    if (!hasManual && actionsObj) {
      const actionEntries = Object.entries(actionsObj).filter(([, fn]) => typeof fn === 'string')
      if (actionEntries.length && actionEntries.every(([action]) => /^SelectionChanged(?:[.](?:begin|finish))?$/.test(action))) {
        const finish = actionEntries.find(([action]) => action === 'SelectionChanged.finish')?.[1]
        if (typeof finish === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(finish)) selectionFinishCount += 1
        else unsupportedSelectionOnly = true
        continue
      }
    }
    runnableCount += 1
  }
  if (!scripts.length) throw new Error('Invalid plugin manifest')
  const selectionActionOnly = runnableCount === 0 && !value.suppliesData && selectionFinishCount === 1 && !unsupportedSelectionOnly
  if (runnableCount === 0 && !selectionActionOnly) throw new Error('Invalid plugin manifest')
  return {
    id: rawId,
    name,
    sketch: true,
    ...(selectionActionOnly ? { selectionActionOnly: true } : {}),
    scripts: [...new Set(scripts)],
    allowedDomains: [],
  }
}

function normalizeSketchManifestScriptPath(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized || normalized.length > 180 || normalized.startsWith('/') || normalized.includes('\0')) return null
  try { return pluginRelativeParts(normalized, false, true).join('/') } catch { return null }
}

function diagnoseSketchCasePlan(manifestText, manifestPath, availableFiles) {
  let rawManifest
  try { rawManifest = JSON.parse(manifestText) } catch { return null }
  if (!isSketchPluginManifestObject(rawManifest, manifestPath)) return null
  let parsed
  try { parsed = parseDeclaredPluginManifest(manifestText, { manifestPath }) } catch { return null }
  if (!parsed.sketch) return null
  const candidates = new Set()
  for (const file of availableFiles) {
    if (typeof file === 'string' && normalizeSketchManifestScriptPath(file) === file) candidates.add(file)
  }
  const byFold = new Map()
  for (const candidate of candidates) {
    const key = candidate.toLowerCase()
    const entries = byFold.get(key)
    if (entries) entries.push(candidate)
    else byFold.set(key, [candidate])
  }
  const repairs = []
  const missing = []
  const ambiguous = []
  for (const declared of parsed.scripts) {
    if (candidates.has(declared)) continue
    const matches = [...(byFold.get(declared.toLowerCase()) ?? [])].sort()
    if (matches.length === 1) repairs.push({ declared, resolved: matches[0] })
    else if (matches.length > 1) ambiguous.push({ declared, matches })
    else missing.push(declared)
  }
  return { rawManifest, repairs, missing, ambiguous }
}

function ambiguityError(pluginName, ambiguity) {
  const listed = ambiguity.matches.slice(0, 4).map(match => `"${match}"`).join(', ')
  const extra = ambiguity.matches.length > 4 ? ` (+${ambiguity.matches.length - 4} more)` : ''
  return `Sketch plugin "${pluginName}" has ambiguous case-insensitive script path "${ambiguity.declared}" matching ${listed}${extra}`
}

function rewriteSketchManifestCase(manifestText, repairs) {
  let raw
  try { raw = JSON.parse(manifestText) } catch { return manifestText }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.commands)) return manifestText
  const resolvedByDeclared = new Map(repairs.map(item => [item.declared, item.resolved]))
  let changed = false
  for (const item of raw.commands) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.script !== 'string') continue
    const normalized = normalizeSketchManifestScriptPath(item.script)
    const resolved = normalized ? resolvedByDeclared.get(normalized) : undefined
    if (resolved && item.script !== resolved) {
      item.script = resolved
      changed = true
    }
  }
  return changed ? `${JSON.stringify(raw, null, 2)}\n` : manifestText
}

function sketchCaseInstallError(code, message, repairs) {
  const error = pluginFolderInstallError(code, message)
  if (Array.isArray(repairs) && repairs.length) error.repairs = repairs.map(({ declared, resolved }) => ({ declared, resolved }))
  return error
}

function sketchCaseRepairRequested(options) {
  if (options === undefined) return false
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => key !== 'repairSketchCase') ||
      (options.repairSketchCase !== undefined && typeof options.repairSketchCase !== 'boolean')) {
    throw new TypeError('Invalid plugin repair option')
  }
  return options.repairSketchCase === true
}

const PLUGIN_SKETCH_CASE_REPAIR_MESSAGE = 'The Sketch plugin manifest has case-mismatched script paths. Confirm repair to import a corrected copy; the original package is not modified.'
const PLUGIN_SKETCH_CASE_AMBIGUOUS_MESSAGE = 'The Sketch plugin contains ambiguous script paths that differ only by letter case. Import was refused.'

async function prepareStagedSketchInstall(stagedFolder, repairSketchCase) {
  const stagedReal = await resolvePackageRoot(stagedFolder)
  const descriptor = await readLocalManifestDescriptor(stagedReal)
  let parsed
  try { parsed = parseDeclaredPluginManifest(descriptor.manifestText, { manifestPath: descriptor.manifestPath }) } catch { return }
  if (!parsed.sketch) return
  const sketchRoot = descriptor.sketchPrefix ? path.join(stagedReal, descriptor.sketchPrefix) : stagedReal
  const available = await enumerateSketchFolderFiles(await resolvePackageRoot(sketchRoot))
  const diagnosis = diagnoseSketchCasePlan(descriptor.manifestText, descriptor.manifestPath, available)
  if (!diagnosis) return
  if (diagnosis.ambiguous.length) {
    throw sketchCaseInstallError('PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS', ambiguityError(parsed.name, diagnosis.ambiguous[0]))
  }
  if (diagnosis.missing.length || !diagnosis.repairs.length) return
  if (!repairSketchCase) {
    throw sketchCaseInstallError('PLUGIN_INSTALL_SKETCH_CASE_REPAIR', PLUGIN_SKETCH_CASE_REPAIR_MESSAGE, diagnosis.repairs)
  }
  const target = path.join(stagedReal, ...descriptor.manifestPath.split('/'))
  await writeFile(target, rewriteSketchManifestCase(descriptor.manifestText, diagnosis.repairs), { mode: 0o600 })
}

function admitSketchDeclaredManifest(value, originalManifestBytes, resolveScript) {
  const admission = buildSketchManifestAdmission(value, {
    manifestBytes: PLUGIN_MANIFEST_BYTES,
    scanBytes: SKETCH_MANIFEST_SCAN_BYTES,
    originalManifestBytes,
    desktopMessages: true,
    ...(resolveScript ? { resolveScript } : {}),
  })
  if (!admission.ok) {
    throw new Error(admission.desktopMessage || 'Invalid plugin manifest')
  }
  const parsed = parseSketchDeclaredManifest(admission.manifest)
  const scripts = new Set(parsed.scripts)
  for (const command of admission.index.commands) {
    scripts.add(pluginRelativeParts(command.script, false, true).join('/'))
  }
  return {
    manifestText: admission.manifestText,
    sketchCommandIndex: admission.index,
    sketchCommandSubset: admission.subset,
    parsed: { ...parsed, scripts: [...scripts] },
  }
}

/** Same declaration rules as the client manifest parser. A valid manifest enables a plugin; it does not run it. */
export function parseDeclaredPluginManifest(text, { manifestPath = 'manifest.json', archive = false } = {}) {
  if (typeof text !== 'string') throw new Error('Invalid plugin manifest')
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > SKETCH_MANIFEST_SCAN_BYTES) throw new Error('Invalid plugin manifest')
  const normalizedText = text.replace(/^\uFEFF/, '')
  let value
  try { value = JSON.parse(normalizedText) } catch { throw new Error('Invalid plugin manifest') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid plugin manifest')
  if (archive) checkSuppliedIdentity(value)
  if (isNativePluginManifestObject(value)) {
    return parseNativePluginManifestValue(value)
  }
  if (isSketchPluginManifestObject(value, manifestPath)) {
    const rawCommandCount = Array.isArray(value.commands) ? value.commands.length : 0
    if (bytes > PLUGIN_MANIFEST_BYTES || rawCommandCount > 40) {
      const admitted = admitSketchDeclaredManifest(value, bytes)
      return {
        ...admitted.parsed,
        sketchCommandIndex: admitted.sketchCommandIndex,
        sketchCommandSubset: admitted.sketchCommandSubset,
      }
    }
    return parseSketchDeclaredManifest(value)
  }
  if (bytes > PLUGIN_MANIFEST_BYTES) throw new Error('Invalid plugin manifest')
  const name = requiredText(value.name, 80)
  const id = value.id === undefined || value.id === null || value.id === ''
    ? LOCAL_FOLDER_ID_PREFIX + createHash('sha256').update(normalizedText).digest('hex')
    : typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0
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
  const capabilities = parseManifestCapabilities(value.capabilities)
  const { allowedDomains, devAllowedDomains } = parseManifestNetworkDomains(value.networkAccess)
  const offlineCodegenUi =
    editorType.length === 1 && editorType[0] === 'dev' &&
    capabilities.length === 1 && capabilities[0] === 'codegen' &&
    allowedDomains.length === 0 && devAllowedDomains.length === 0
  return {
    id, name, main, ui,
    ...(uiFiles ? { uiFiles } : {}),
    allowedDomains,
    ...(offlineCodegenUi ? { offlineCodegenUi: true } : {}),
  }
}

async function readLocalManifestDescriptor(rootReal) {
  let manifestPath = 'manifest.json'
  let sketchPrefix = ''
  let text
  try {
    text = await readResolvedPackageFile(rootReal, 'manifest.json', false, false, PLUGIN_UI_BYTES, SKETCH_MANIFEST_SCAN_BYTES)
  } catch (error) {
    if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
    text = await readResolvedPackageFile(rootReal, 'Contents/Sketch/manifest.json', false, false, PLUGIN_UI_BYTES, SKETCH_MANIFEST_SCAN_BYTES)
    manifestPath = 'Contents/Sketch/manifest.json'
    sketchPrefix = 'Contents/Sketch'
  }
  let manifest
  const rawManifestText = text.replace(/^\uFEFF/, '')
  const rawManifestBytes = Buffer.byteLength(rawManifestText, 'utf8')
  try { manifest = JSON.parse(rawManifestText) } catch { return { manifestText: rawManifestText, rawManifestText, manifestPath, sketchPrefix } }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { manifestText: text, rawManifestText, manifestPath, sketchPrefix }
  }
  checkSuppliedIdentity(manifest)
  if (isNativePluginManifestObject(manifest)) {
    return { manifestText: rawManifestText, rawManifestText, manifestPath, sketchPrefix }
  }
  if (isSketchPluginManifestObject(manifest, manifestPath)) {
    let resolved = manifest
    let resolvedText = rawManifestText
    let resolvedBytes = rawManifestBytes
    if (!Object.hasOwn(manifest, 'identifier') || !String(manifest.identifier ?? '').trim()) {
      const identifier = LOCAL_FOLDER_ID_PREFIX + createHash('sha256').update(rootReal).digest('hex')
      resolved = { ...manifest, identifier }
      resolvedText = JSON.stringify(resolved)
      resolvedBytes = Buffer.byteLength(resolvedText, 'utf8')
    }
    const rawCommandCount = Array.isArray(resolved.commands) ? resolved.commands.length : 0
    if (resolvedBytes > PLUGIN_MANIFEST_BYTES || rawCommandCount > 40) {
      const sketchRoot = sketchPrefix ? path.join(rootReal, sketchPrefix) : rootReal
      const sketchFiles = await enumerateSketchFolderFiles(sketchRoot)
      const exact = new Set(sketchFiles)
      const byLowercase = new Map()
      for (const file of sketchFiles) {
        const lower = file.toLowerCase()
        byLowercase.set(lower, byLowercase.has(lower) ? null : file)
      }
      const resolveScript = script => exact.has(script) ? script : byLowercase.get(script.toLowerCase()) ?? undefined
      const admitted = admitSketchDeclaredManifest(resolved, resolvedBytes, resolveScript)
      return {
        manifestText: admitted.manifestText,
        rawManifestText,
        manifestPath,
        sketchPrefix,
        sketchCommandIndex: admitted.sketchCommandIndex,
        sketchCommandSubset: admitted.sketchCommandSubset,
      }
    }
    return { manifestText: resolvedText, rawManifestText, manifestPath, sketchPrefix }
  }
  if (rawManifestBytes > PLUGIN_MANIFEST_BYTES) {
    throw Object.assign(new Error('Plugin manifest exceeds the 64 KiB size limit'), { code: 'PLUGIN_MANIFEST_TOO_LARGE' })
  }
  if (Object.hasOwn(manifest, 'id') && String(manifest.id ?? '').trim()) {
    return { manifestText: rawManifestText, rawManifestText, manifestPath, sketchPrefix }
  }
  const id = LOCAL_FOLDER_ID_PREFIX + createHash('sha256').update(rootReal).digest('hex')
  return { manifestText: JSON.stringify({ ...manifest, id }), rawManifestText, manifestPath, sketchPrefix }
}

async function enumerateSketchFolderFiles(sketchRoot, maxFiles = 4096) {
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
  if (options.repairSketchCase !== undefined && typeof options.repairSketchCase !== 'boolean') {
    throw new TypeError('Invalid plugin repair option')
  }
  const repairSketchCase = options.repairSketchCase === true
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
      const {
        manifestText, manifestPath, sketchPrefix, sketchCommandIndex, sketchCommandSubset,
      } = await readLocalManifestDescriptor(folderReal)
      const manifest = parseDeclaredPluginManifest(manifestText, { manifestPath })
      const ecosystem = parsedPluginEcosystem(manifest)
      const identityKey = pluginIdentityKey(ecosystem, manifest.id)
      if (seen.has(identityKey)) { skipped += 1; continue }
      if (manifest.native) {
        const platformKey = nativePlatformKey()
        if (!platformKey) throw new Error('Native plugin platform is unsupported')
        resolveNativeFolderExecutable(folderReal, manifest, platformKey, { readBytes: false })
        seen.add(identityKey)
        plugins.push({
          id: manifest.id,
          name: manifest.name,
          ecosystem,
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
        const sketchFiles = await enumerateSketchFolderFiles(sketchRoot)
        let effectiveManifestText = manifestText
        let effectiveManifest = manifest
        if (repairSketchCase) {
          const diagnosis = diagnoseSketchCasePlan(manifestText, manifestPath, sketchFiles)
          if (diagnosis && !diagnosis.ambiguous.length && !diagnosis.missing.length && diagnosis.repairs.length) {
            effectiveManifestText = rewriteSketchManifestCase(manifestText, diagnosis.repairs)
            effectiveManifest = parseDeclaredPluginManifest(effectiveManifestText, { manifestPath })
          }
        }
        const declaredScripts = new Set(effectiveManifest.scripts)
        for (const command of sketchCommandIndex?.commands ?? []) declaredScripts.add(command.script)
        let remaining = PLUGIN_SKETCH_SCRIPT_BYTES
        for (const script of declaredScripts) {
          const { stat } = await resolvePackageFile(sketchRootReal, script, false, true)
          remaining -= stat.size
          if (remaining < 0) throw new Error('Sketch plugin scripts are too large')
        }
        if (sketchCommandIndex) {
          // Keep the aggregate script budget host-owned across every indexed file.
          let totalScriptBytes = 0
          for (const script of sketchFiles) {
            const { stat } = await resolvePackageFile(sketchRootReal, script, false, true)
            totalScriptBytes += stat.size
            if (totalScriptBytes > PLUGIN_SKETCH_SCRIPT_BYTES) throw new Error('Sketch plugin scripts are too large')
          }
        }
        const sketchResources = await enumerateSketchFolderResources(folderReal, manifestPath)
        const effectiveKey = pluginIdentityKey('sketch', effectiveManifest.id)
        if (seen.has(effectiveKey)) { skipped += 1; continue }
        seen.add(effectiveKey)
        plugins.push({
          id: effectiveManifest.id,
          name: effectiveManifest.name,
          ecosystem: 'sketch',
          manifestText: effectiveManifestText,
          manifestPath,
          sketchPrefix,
          sketchFiles,
          sketchResources,
          ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
          ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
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
        const uiLimit = declaredPluginUiLimitBytes(manifest)
        let remaining = uiLimit
        for (const ui of uiFiles) {
          remaining -= (await probePluginUiEntry(folderReal, ui, uiLimit)).stat.size
          if (remaining < 0) throw Object.assign(new Error('Plugin UI is too large'), { code: 'PLUGIN_UI_TOO_LARGE' })
        }
        seen.add(identityKey)
        plugins.push({ id: manifest.id, name: manifest.name, ecosystem: 'figma', manifestText, manifestPath, root: folderReal })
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
const PLUGIN_FOLDER_INSTALL_PLATFORM_MESSAGE = 'This native plugin does not include an executable for this platform and architecture. No plugin was installed and existing plugins were kept.'

function assertNativeImportPlatform(manifest) {
  const platformKey = nativePlatformKey()
  if (!platformKey || !manifest.executables?.[platformKey]) {
    throw pluginFolderInstallError('PLUGIN_INSTALL_PLATFORM_UNSUPPORTED', PLUGIN_FOLDER_INSTALL_PLATFORM_MESSAGE)
  }
}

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
  const rawText = descriptor.rawManifestText ?? await readResolvedPackageFile(rootReal, descriptor.manifestPath, false, false, PLUGIN_UI_BYTES, SKETCH_MANIFEST_SCAN_BYTES)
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
  return { manifestText: descriptor.manifestText, manifestPath: descriptor.manifestPath, parsed, ecosystem: parsedPluginEcosystem(parsed), explicitId, name: parsed.name }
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
  if (!info?.usable || info.ecosystem !== identity.ecosystem) return false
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
export async function installLocalPluginFolder(sourcePath, {
  profileRoot,
  repairSketchCase = false,
  expectedLayout = null,
  beforeCommit = null,
} = {}) {
  const requiredLayout = validateExpectedLayout(expectedLayout)
  if (beforeCommit !== null && typeof beforeCommit !== 'function') throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
  if (typeof sourcePath !== 'string' || !sourcePath || typeof profileRoot !== 'string' || !profileRoot.trim() ||
      typeof repairSketchCase !== 'boolean') {
    throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
  }
  const root = path.resolve(profileRoot)
  const pluginsDir = path.join(root, 'plugins')
  let stagingRoot = null
  try {
    let identity
    let sourceRoot
    let files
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
      const allFiles = await collectPluginInstallFiles(rootReal)
      const manifestPath = selectOutermostManifest(
        allFiles.map(file => file.relative)
          .filter(relative => !relative.split('/').some(part => part === '__MACOSX' || part.startsWith('._'))),
      )
      const pluginRootRel = pluginRootForManifestPath(manifestPath)
      const pluginRoot = await resolveSelectedPluginRoot(rootReal, pluginRootRel)
      identity = await readPluginFolderManifestIdentity(pluginRoot)
      if (identity.parsed.native) assertNativeImportPlatform(identity.parsed)
      if (isPluginLayoutMismatch(identity.parsed, requiredLayout)) throw pluginFolderInstallError('PLUGIN_INSTALL_LAYOUT_MISMATCH', PLUGIN_INSTALL_LAYOUT_MESSAGE)
      const prefix = pluginRootRel ? `${pluginRootRel}/` : ''
      files = prefix
        ? allFiles.filter(file => file.relative.startsWith(prefix))
          .map(file => ({ ...file, relative: file.relative.slice(prefix.length) }))
        : allFiles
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
    let existingPlugin = null
    if (identity.explicitId) {
      const found = existing.plugins.find(plugin => plugin.id === identity.explicitId && declaredPluginEcosystem(plugin) === identity.ecosystem)
      if (found) {
        existingPlugin = found
        updateExisting = true
      }
    } else {
      // Renamed no-id packages keep their manifest name as identity; search
      // every installed implicit-id package, not only a folder named after
      // the new source directory.
      for (const plugin of existing.plugins) {
        const info = await inspectInstalledPluginFolder(plugin.root)
        if (existingPluginMatchesIdentity(info, identity)) {
          existingPlugin = plugin
          updateExisting = true
          break
        }
      }
    }
    let oldCatalogRoot = null
    if (existingPlugin) {
      const existingName = path.basename(existingPlugin.root)
      // A user overwrite leaves the catalog repair namespace so a host-owned catalog refresh cannot replace it.
      if (CATALOG_PLUGIN_FOLDER_PATTERN.test(existingName)) oldCatalogRoot = existingPlugin.root
      else targetName = existingName
    }
    if (!targetName) {
      const base = safePluginInstallBaseName(sourceRoot, identity)
      const localBase = CATALOG_PLUGIN_FOLDER_PATTERN.test(base) ? `local-${base}` : base
      for (let index = 1; index <= 1000; index++) {
        const candidate = pluginInstallCandidateName(localBase, index)
        const info = await inspectInstalledPluginFolder(path.join(pluginsDir, candidate))
        if (!info) {
          targetName = candidate
          updateExisting = Boolean(existingPlugin)
          break
        }
        if (!existingPlugin && existingPluginMatchesIdentity(info, identity)) {
          targetName = candidate
          updateExisting = true
          existingPlugin = existing.plugins.find(plugin => path.basename(plugin.root) === candidate) ?? { root: path.join(pluginsDir, candidate), id: info.parsed.id }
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
      await prepareStagedSketchInstall(stagedFolder, repairSketchCase)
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
    if (typeof beforeCommit === 'function') {
      await beforeCommit({ pluginId: identity.explicitId ?? existingPlugin?.id ?? scanned.plugins[0].id, ecosystem: identity.ecosystem, previousId: existingPlugin?.id ?? null, previousRoot: existingPlugin?.root ?? null, folderName: targetName, name: scanned.plugins[0].name, replaced: Boolean(existingPlugin) })
    }
    let backupPath = null
    let movedOld = false
    let oldCatalogBackupPath = null
    try {
      await mkdir(pluginsDir, { recursive: true, mode: 0o700 })
      if (oldCatalogRoot) {
        oldCatalogBackupPath = path.join(pluginsDir, `${LOCAL_PLUGIN_INSTALL_BACKUP_PREFIX}${randomUUID()}`); await renameWithRetry(oldCatalogRoot, oldCatalogBackupPath)
      }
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
        if (oldCatalogBackupPath) { try { await renameWithRetry(oldCatalogBackupPath, oldCatalogRoot); oldCatalogBackupPath = null } catch {} }
        if (movedOld && backupPath) {
          try {
            await renameWithRetry(backupPath, targetPath)
            movedOld = false
          } catch { /* Keep the hidden backup for recovery if rollback fails. */ }
        }
        throw error
      }
      if (oldCatalogBackupPath) { await rm(oldCatalogBackupPath, { recursive: true, force: true }).catch(() => {}); oldCatalogBackupPath = null }
      if (movedOld && backupPath) {
        await rm(backupPath, { recursive: true, force: true }).catch(() => {})
        movedOld = false
      }
    } catch (error) {
      if (oldCatalogBackupPath) { try { await renameWithRetry(oldCatalogBackupPath, oldCatalogRoot) } catch {} }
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
      ecosystem: installedManifest.ecosystem,
      name: installedManifest.name,
      replaced: updateExisting,
    }
  } finally {
    if (stagingRoot) await rm(stagingRoot, { recursive: true, force: true }).catch(() => {})
  }
}

const ARCHIVE_INSTALL_EXTENSION_RE = /\.(?:zip|figma)$/i

function safeArchiveInstallPath(relative) {
  if (typeof relative !== 'string' || relative.length < 1 || relative.length > 512 ||
      relative.includes('\\') || /[\u0000-\u001f\u007f]/.test(relative)) {
    throw new Error('Invalid plugin archive path')
  }
  const parts = relative.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part === '__proto__')) {
    throw new Error('Invalid plugin archive path')
  }
  return parts.join('/')
}

function addArchiveInstallFile(files, relative, bytes, executable = false) {
  const safe = safeArchiveInstallPath(relative)
  if (files.has(safe)) throw new Error('Duplicate plugin archive path')
  files.set(safe, { bytes: Buffer.from(bytes), executable })
}

function prepareLocalArchiveInstall(entries, repairSketchCase = false) {
  const manifestPath = selectOutermostManifest(entries.keys())
  const manifestBuf = entries.get(manifestPath)
  if (manifestBuf.length > SKETCH_MANIFEST_SCAN_BYTES || manifestBuf.includes(0)) throw new Error('Invalid plugin manifest')
  let manifestText = manifestBuf.toString('utf8')
  let parsed = parseDeclaredPluginManifest(manifestText, { manifestPath, archive: true })
  if (!parsed.sketch && manifestBuf.length > PLUGIN_MANIFEST_BYTES) throw new Error('Invalid plugin manifest')
  const archiveRoot = manifestPath.slice(0, -'manifest.json'.length)
  const sketchBundle = parsed.sketch && isSketchBundleManifestPath(manifestPath)
  const manifestKey = sketchBundle ? 'Contents/Sketch/manifest.json' : 'manifest.json'
  const files = new Map()
  addArchiveInstallFile(files, manifestKey, manifestBuf)
  if (parsed.native) {
    const declaredPaths = new Set(Object.values(parsed.executables))
    for (const [fullPath, buf] of entries) {
      if (!fullPath.startsWith(archiveRoot) || fullPath === manifestPath) continue
      const rel = fullPath.slice(archiveRoot.length)
      if (!declaredPaths.has(rel)) continue
      if (files.has(rel) || buf.length <= 0 || buf.length > NATIVE_PLUGIN_EXECUTABLE_BYTES) {
        throw new Error('Invalid native plugin executable')
      }
      addArchiveInstallFile(files, rel, buf, true)
    }
    for (const rel of declaredPaths) {
      if (!files.has(rel)) throw new Error('Native plugin archive is missing a declared executable')
    }
  } else if (parsed.sketch) {
    const sketchPrefix = sketchBundle ? manifestPath.slice(0, -'manifest.json'.length) : archiveRoot
    const debugSourceMaps = createSketchDebugSourceMapBudget()
    let resourceCount = 0
    let resourceBytes = 0
    const availableScripts = []
    for (const [fullPath, buf] of entries) {
      if (fullPath === manifestPath) continue
      const resource = sketchBundleResourceName(manifestPath, fullPath)
      if (resource) {
        if (debugSourceMaps.tryExclude(resource, buf)) continue
        if (files.has(`Contents/Resources/${resource}`) || buf.length > PLUGIN_SKETCH_RESOURCE_FILE_BYTES) {
          throw new Error('Invalid Sketch plugin resource')
        }
        if (resourceCount >= PLUGIN_SKETCH_RESOURCES || resourceBytes + buf.length > PLUGIN_SKETCH_RESOURCE_BYTES) {
          throw new Error('Sketch plugin resources exceed the host limit')
        }
        resourceCount += 1
        resourceBytes += buf.length
        addArchiveInstallFile(files, `Contents/Resources/${resource}`, buf)
        continue
      }
      if (!fullPath.startsWith(sketchPrefix) || buf.includes(0)) continue
      const rel = fullPath.slice(sketchPrefix.length)
      let normalized
      try { normalized = pluginRelativeParts(rel, false, true).join('/') } catch { continue }
      availableScripts.push(normalized)
      addArchiveInstallFile(files, `${sketchBundle ? 'Contents/Sketch/' : ''}${normalized}`, buf)
    }
    let rawManifestValue = null
    try { rawManifestValue = JSON.parse(manifestText) } catch { /* validated above */ }
    const rawCommandCount = Array.isArray(rawManifestValue?.commands) ? rawManifestValue.commands.length : 0
    const usesLargeManifestSubset = manifestBuf.length > PLUGIN_MANIFEST_BYTES || rawCommandCount > 40
    if (!usesLargeManifestSubset) {
      const diagnosis = diagnoseSketchCasePlan(manifestText, manifestPath, availableScripts)
      if (diagnosis?.ambiguous.length) {
        throw sketchCaseInstallError('PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS', ambiguityError(parsed.name, diagnosis.ambiguous[0]))
      }
      if (diagnosis && !diagnosis.missing.length && diagnosis.repairs.length) {
        if (!repairSketchCase) {
          throw sketchCaseInstallError('PLUGIN_INSTALL_SKETCH_CASE_REPAIR', PLUGIN_SKETCH_CASE_REPAIR_MESSAGE, diagnosis.repairs)
        }
        manifestText = rewriteSketchManifestCase(manifestText, diagnosis.repairs)
        parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
        files.set(manifestKey, { bytes: Buffer.from(manifestText), executable: false })
      }
    }
  } else {
    for (const [fullPath, buf] of entries) {
      if (fullPath === manifestPath || !fullPath.startsWith(archiveRoot)) continue
      const rel = fullPath.slice(archiveRoot.length)
      if (!rel) continue
      addArchiveInstallFile(files, rel, buf)
    }
  }
  if (files.size > LOCAL_PLUGIN_INSTALL_FILES) throw new Error('Plugin archive has too many files')
  let totalBytes = 0
  for (const file of files.values()) {
    totalBytes += file.bytes.length
    if (totalBytes > LOCAL_PLUGIN_INSTALL_BYTES) throw new Error('Plugin archive is too large')
  }
  return { parsed, files }
}

/**
 * Extract one user-selected plugin archive into `<profileRoot>/plugins`
 * atomically. The archive is validated and materialized into a bounded staging
 * folder before the same install/update commit path used by folder installs.
 */
export async function installLocalPluginArchive(sourcePath, {
  profileRoot,
  repairSketchCase = false,
  expectedLayout = null,
  beforeCommit = null,
} = {}) {
  const requiredLayout = validateExpectedLayout(expectedLayout)
  if (beforeCommit !== null && typeof beforeCommit !== 'function') throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
  if (typeof sourcePath !== 'string' || !sourcePath || typeof profileRoot !== 'string' || !profileRoot.trim() ||
      typeof repairSketchCase !== 'boolean') {
    throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
  }
  const root = path.resolve(profileRoot)
  let stageRoot = null
  try {
    let real
    let prepared
    try {
      const archive = await readArchiveFileBytes(sourcePath)
      real = archive.real
      prepared = prepareLocalArchiveInstall(extractPluginEntries(archive.bytes, true), repairSketchCase)
      if (isPluginLayoutMismatch(prepared.parsed, requiredLayout)) throw pluginFolderInstallError('PLUGIN_INSTALL_LAYOUT_MISMATCH', PLUGIN_INSTALL_LAYOUT_MESSAGE)
    } catch (error) {
      if (isPluginFolderInstallError(error)) throw error
      throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
    }
    const strippedName = path.basename(real).replace(ARCHIVE_INSTALL_EXTENSION_RE, '')
    const sourceBase = safePluginInstallBaseName(
      path.join(path.dirname(real), strippedName || path.basename(real)),
      { explicitId: prepared.parsed.id, name: prepared.parsed.name },
    )
    try {
      await mkdir(root, { recursive: true, mode: 0o700 })
      stageRoot = await mkdtemp(path.join(root, LOCAL_PLUGIN_INSTALL_TEMP_PREFIX))
      const sourceFolder = path.join(stageRoot, sourceBase)
      await mkdir(sourceFolder, { recursive: true, mode: 0o700 })
      for (const [relative, file] of prepared.files) {
        const destination = path.join(sourceFolder, ...relative.split('/'))
        const rel = path.relative(sourceFolder, destination)
        if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
          throw pluginFolderInstallError('PLUGIN_INSTALL_INVALID', PLUGIN_FOLDER_INSTALL_INVALID_MESSAGE)
        }
        await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
        await writeFile(destination, file.bytes, { flag: 'wx', mode: file.executable ? 0o700 : 0o600 })
      }
      return await installLocalPluginFolder(sourceFolder, { profileRoot, repairSketchCase: false, ...(requiredLayout ? { expectedLayout: requiredLayout } : {}), ...(beforeCommit ? { beforeCommit } : {}) })
    } catch (error) {
      if (isPluginFolderInstallError(error)) throw error
      throw pluginFolderInstallError('PLUGIN_INSTALL_FAILED', PLUGIN_FOLDER_INSTALL_FAILED_MESSAGE)
    }
  } finally {
    if (stageRoot) await rm(stageRoot, { recursive: true, force: true }).catch(() => {})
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
export async function removeLocalPluginFolder(targetRoot, { profileRoot, expectedId, expectedEcosystem = null } = {}) {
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
  if ((typeof expectedId === 'string' && expectedId) || expectedEcosystem) {
    let info
    try { info = await readPluginFolderManifestIdentity(targetReal) } catch { info = null }
    if (!info || (expectedId && info.parsed.id !== expectedId) || (expectedEcosystem && info.ecosystem !== expectedEcosystem)) {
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
  // Windows handles on descendants block renaming an entire plugin during
  // replacement or removal. Watch the catalog once and filter notifications
  // to the same bounded set of directories as other platforms.
  const catalog = normalizeWatchedPath(path.join(profile, 'plugins'))
  let watchedParents = new Set()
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
      const selected = ordered.slice(0, LOCAL_PLUGIN_WATCH_LIMIT)
      const subtree = process.platform === 'win32' && selected.find(folder => normalizeWatchedPath(folder) === catalog)
      watchedParents = new Set(subtree ? selected.map(folder => normalizeWatchedPath(folder)) : [])
      const next = new Set([profile, ...(subtree ? [subtree] : selected)])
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
          const recursive = folder === subtree
          const watcher = watchDirectory(folder, { persistent: false, recursive }, (event, name) => {
            if (closed || watchers.get(folder) !== watcher) return
            if (folder !== profile && event === 'rename' && isWatchedFolderSelfRename(folder, name)) {
              watchers.delete(folder)
              watcher.close()
            } else if (recursive && name != null) {
              const parent = path.dirname(path.resolve(folder, String(name)))
              if (!watchedParents.has(normalizeWatchedPath(parent))) return
            }
            const isPluginsDir = name == null || (process.platform === 'win32'
              ? String(name).toLowerCase() === 'plugins'
              : String(name) === 'plugins')
            if (folder !== profile || isPluginsDir || /^plugin-disabled-[a-f0-9]{64}$/.test(String(name))) changed()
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
  return base.replace(/\.(?:[cm]?js|tsx?)$/, '')
}
function entryDir(relative) {
  const index = relative.lastIndexOf('/')
  return index < 0 ? '' : relative.slice(0, index + 1)
}
const SOURCE_DIRS = ['src/', 'plugin-src/', 'source/']
const UI_SOURCE_DIRS = ['src/', 'ui-src/', 'plugin-src/', 'source/', 'ui/', 'src/ui/']
const BUILD_OUTPUT_DIR = /^(?:dist|build|out)\//
const GENERIC_ENTRY_STEMS = new Set(['code', 'main', 'bundle', 'index', 'app', 'plugin'])
const ENTRY_STEM_ALIASES = ['plugin', 'main', 'code', 'index', 'app', 'entry']
function logicalSourceFile(relative) {
  const dir = entryDir(relative), base = relative.slice(relative.lastIndexOf('/') + 1)
  return BUILD_OUTPUT_DIR.test(dir) ? `${dir.replace(BUILD_OUTPUT_DIR, '')}${base}` : base
}
/** Bounded source names for an unbuilt official sample. Nothing outside these is read. */
export function pluginEntrySourcePaths(main) {
  if (entryFlavor(main) !== 'javascript') return [main]
  const stem = entryStem(main), dir = entryDir(main)
  const paths = [`${dir}${stem}.ts`, `${dir}${stem}.tsx`]
  if (dir) paths.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.js`)
  const logical = BUILD_OUTPUT_DIR.test(dir) ? `${dir.replace(BUILD_OUTPUT_DIR, '')}${stem}` : stem
  const names = [logical]
  if (GENERIC_ENTRY_STEMS.has(stem.toLowerCase())) {
    const logicalDir = logical.slice(0, logical.lastIndexOf('/') + 1)
    for (const alias of ENTRY_STEM_ALIASES) {
      const name = `${logicalDir}${alias}`
      if (!names.includes(name)) names.push(name)
    }
  }
  if (logical !== stem && !names.includes(stem)) names.push(stem)
  for (const source of SOURCE_DIRS) {
    for (const name of names) {
      paths.push(`${source}${name}.ts`, `${source}${name}.tsx`, `${source}${name}.js`)
      paths.push(`${source}${name}/index.ts`, `${source}${name}/index.tsx`, `${source}${name}/index.js`)
    }
  }
  return [...new Set(paths)]
}
export function pluginUiSourcePaths(ui) {
  const base = ui.slice(ui.lastIndexOf('/') + 1)
  const dir = entryDir(ui)
  const paths = [ui]
  if (dir) paths.push(base)
  const logical = logicalSourceFile(ui)
  const names = [logical]
  if (logical !== base) names.push(base)
  for (const source of UI_SOURCE_DIRS) {
    for (const name of names) paths.push(`${source}${name}`)
  }
  return [...new Set(paths)]
}

async function resolvePackageRoot(root) {
  const rootReal = await realpath(root)
  const rootStat = await lstat(rootReal)
  if (!rootStat.isDirectory()) throw new Error('Plugin folder is not a directory')
  return rootReal
}

function packageFileLimit(relative, typeSource, uiLimit = PLUGIN_UI_BYTES, sketchScript = false, manifestLimit = PLUGIN_MANIFEST_BYTES, typeSourceLimit = PLUGIN_SOURCE_BYTES) {
  return sketchScript ? PLUGIN_SKETCH_SCRIPT_BYTES
    : typeSource ? typeSourceLimit
      : relative === 'manifest.json' || relative === 'Contents/Sketch/manifest.json'
        ? manifestLimit
        : relative.endsWith('.html') ? uiLimit : PLUGIN_FILE_BYTES
}

function packageSizeLimitError(relative, typeSource, limit, manifestLimit = PLUGIN_MANIFEST_BYTES) {
  if (typeSource) return Object.assign(new Error('Plugin source file exceeds the size limit'), { code: 'PLUGIN_SOURCE_LIMIT' })
  if (limit === manifestLimit && limit !== PLUGIN_CODEGEN_UI_BYTES && limit !== PLUGIN_SKETCH_UI_BYTES && limit !== PLUGIN_UI_BYTES) {
    return Object.assign(new Error(limit === PLUGIN_MANIFEST_BYTES
      ? 'Plugin manifest exceeds the 64 KiB size limit'
      : 'Plugin manifest exceeds the 256 KiB scan limit'), { code: 'PLUGIN_MANIFEST_TOO_LARGE' })
  }
  if (limit === PLUGIN_CODEGEN_UI_BYTES) return Object.assign(new Error('Offline codegen plugin UI exceeds the 2 MiB size limit'), { code: 'PLUGIN_UI_TOO_LARGE' })
  if (limit === PLUGIN_SKETCH_UI_BYTES) return Object.assign(new Error('Sketch panel UI exceeds the 2 MiB size limit'), { code: 'PLUGIN_UI_TOO_LARGE' })
  if (limit === PLUGIN_UI_BYTES || relative.endsWith('.html')) return Object.assign(new Error('Plugin UI exceeds the 512 KiB size limit'), { code: 'PLUGIN_UI_TOO_LARGE' })
  return Object.assign(new Error('Plugin file is too large'), { code: 'PLUGIN_FILE_TOO_LARGE' })
}

/** Metadata-only resolution of a declared file: canonical path, containment, lstat and size limit. */
async function resolvePackageFile(rootReal, relative, typeSource, sketchScript, uiLimit = PLUGIN_UI_BYTES, manifestLimit = PLUGIN_MANIFEST_BYTES, typeSourceLimit = PLUGIN_SOURCE_BYTES) {
  const candidate = path.resolve(rootReal, ...pluginRelativeParts(relative, typeSource, sketchScript))
  let fileReal
  try { fileReal = await realpath(candidate) }
  catch (error) {
    if (error?.code !== 'ENOENT') throw error
    const compiled = /\.(?:[cm]?js)$/i.test(relative)
    throw Object.assign(new Error(compiled
      ? `Missing built plugin entry ${relative}. Build the plugin to generate the JavaScript named by main.`
      : `Missing plugin file ${relative}`), { code: 'PLUGIN_FILE_MISSING' })
  }
  const rel = path.relative(rootReal, fileReal)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Plugin file escapes its folder')
  const stat = await lstat(fileReal)
  if (!stat.isFile()) throw new Error('Plugin file is not a file')
  const limit = packageFileLimit(relative, typeSource, uiLimit, sketchScript, manifestLimit, typeSourceLimit)
  if (stat.size > limit) throw packageSizeLimitError(relative, typeSource, limit, manifestLimit)
  return { fileReal, stat, limit }
}

async function probeFirstPluginFile(rootReal, paths, typeSource, uiLimit = PLUGIN_UI_BYTES) {
  let missing
  for (const candidate of paths) {
    try { return await resolvePackageFile(rootReal, candidate, typeSource, false, uiLimit) }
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

async function probePluginUiEntry(rootReal, ui, uiLimit = PLUGIN_UI_BYTES) {
  return probeFirstPluginFile(rootReal, pluginUiSourcePaths(ui), false, uiLimit)
}

async function readFirstPluginFile(rootReal, paths, typeSource, uiLimit = PLUGIN_UI_BYTES) {
  let missing
  for (const candidate of paths) {
    try { return await readResolvedPackageFile(rootReal, candidate, typeSource, false, uiLimit) }
    catch (error) {
      if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
      missing ??= error
    }
  }
  throw missing
}

async function readPluginEntry(rootReal, main, compile) {
  if (entryFlavor(main) !== 'javascript') {
    const source = await readResolvedPackageFile(rootReal, main, true, false)
    return resolveCompiledSourceEntry({
      sourcePath: main, source, compile,
      bundleFiles: () => collectBoundedFolderSourceFiles(rootReal),
    })
  }
  try { return await readResolvedPackageFile(rootReal, main, false, false) }
  catch (error) {
    if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
    for (const candidate of pluginEntrySourcePaths(main)) {
      if (candidate === main) continue
      let source
      try { source = await readResolvedPackageFile(rootReal, candidate, entryFlavor(candidate) !== 'javascript', false) }
      catch (candidateError) { if (candidateError?.code !== 'PLUGIN_FILE_MISSING') throw candidateError; continue }
      return resolveCompiledSourceEntry({
        sourcePath: candidate, source, compile,
        bundleFiles: () => collectBoundedFolderSourceFiles(rootReal),
      })
    }
    throw error
  }
}

const BUNDLE_SOURCE_FILE = /\.(?:ts|tsx|js|mjs|cjs|json|css)$/i
const LOCK_SOURCE_FILE = /(?:^|\/)(?:package-lock|pnpm-lock)\.json$/i

function bundleSourceFileName(name) {
  if (typeof name !== 'string' || !BUNDLE_SOURCE_FILE.test(name) || LOCK_SOURCE_FILE.test(name) || name.includes('node_modules/')) return false
  if (name.length > 180 || name.includes('\\') || name.startsWith('/') || name.includes(':')) return false
  const parts = name.split('/').filter(part => part !== '.')
  return parts.length > 0 && !parts.some(part => !part || part === '..' || /[\u0000-\u001f\u007f]/.test(part))
}

function bundleFilesFromMap(contentMap) {
  const files = {}
  for (const [rawName, value] of contentMap) {
    if (typeof rawName !== 'string') continue
    let name
    try { name = pluginRelativeParts(rawName, true).join('/') } catch { continue }
    if (!bundleSourceFileName(name)) continue
    let text
    if (typeof value === 'string') {
      if (value.includes('\0')) continue
      text = value
    } else if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      const bytes = Buffer.from(value)
      if (bytes.includes(0)) continue
      text = bytes.toString('utf8')
    } else continue
    files[name] = text
  }
  return files
}

async function readBoundedBundleText(rootReal, relative, limit) {
  const { fileReal, stat } = await resolvePackageFile(rootReal, relative, true, false, PLUGIN_UI_BYTES, PLUGIN_MANIFEST_BYTES, limit)
  if (stat.size > limit) throw Object.assign(new Error('Plugin source file exceeds the size limit'), { code: 'PLUGIN_SOURCE_LIMIT' })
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
    return data.toString('utf8', 0, size).replace(/^\uFEFF/, '')
  } finally { await file.close() }
}

function pluginAssetRelativeParts(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 180) return null
  if (value.includes('\\') || value.includes('\0') || path.isAbsolute(value)) return null
  const parts = value.split('/').filter(part => part !== '.')
  if (!parts.length || parts.some(part => !part || part === '..')) return null
  const fileName = parts.at(-1)
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = `.${fileName.slice(dot + 1).toLowerCase()}`
  if (!Object.hasOwn(ASSET_MIME, ext)) return null
  return parts.join('/')
}

async function collectBoundedFolderAssets(rootReal) {
  const assets = new Map()
  let count = 0
  let total = 0
  const limit = PLUGIN_ZIP_UNCOMPRESSED_BYTES
  async function walk(directory, prefix, depth) {
    if (depth > 8) return
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__MACOSX') continue
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) { await walk(full, relative, depth + 1); continue }
      if (!entry.isFile()) continue
      const normalized = pluginAssetRelativeParts(relative)
      if (!normalized) continue
      if (count >= PLUGIN_ZIP_ENTRIES) continue
      const stat = await lstat(full)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
      if (stat.size > PLUGIN_FILE_BYTES || total + stat.size > limit) continue
      let bytes
      try { bytes = await readBoundedBundleTextBytes(full, PLUGIN_FILE_BYTES) } catch { continue }
      if (!bytes) continue
      total += bytes.length
      count += 1
      assets.set(normalized, bytes)
    }
  }
  await walk(rootReal, '', 0)
  return assets
}
async function readBoundedBundleTextBytes(filePath, limit) {
  const file = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > limit) return null
    const data = Buffer.allocUnsafe(stat.size + 1)
    let size = 0
    while (size < data.length) {
      const read = await file.read(data, size, data.length - size, size)
      if (!read.bytesRead) break
      size += read.bytesRead
    }
    if (size > stat.size) throw new Error('Plugin file changed while being read')
    return data.subarray(0, size)
  } finally { await file.close() }
}
function archiveUiAssets(archiveFiles) {
  const assets = new Map()
  if (!archiveFiles) return assets
  for (const [name, value] of archiveFiles) {
    const bytes = assetBuffer(value)
    if (bytes) assets.set(name, bytes)
  }
  return assets
}

async function collectBoundedFolderSourceFiles(rootReal) {
  const files = {}
  let count = 0
  let total = 0
  async function walk(directory, prefix, depth) {
    if (depth > 8) return
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__MACOSX') continue
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(full, relative, depth + 1)
        continue
      }
      if (!entry.isFile() || !bundleSourceFileName(relative)) continue
      if (count >= PLUGIN_BUNDLE_MAX_FILES) {
        throw Object.assign(new Error('Plugin source bundle exceeds the file count limit'), { code: 'PLUGIN_SOURCE_LIMIT' })
      }
      const stat = await lstat(full)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
      if (stat.size > PLUGIN_BUNDLE_INPUT_BYTES) {
        throw Object.assign(new Error('Plugin source file exceeds the size limit'), { code: 'PLUGIN_SOURCE_LIMIT' })
      }
      const text = await readBoundedBundleText(rootReal, relative, PLUGIN_BUNDLE_INPUT_BYTES)
      if (text.includes('\0')) continue
      total += stat.size
      if (total > PLUGIN_BUNDLE_INPUT_BYTES) {
        throw Object.assign(new Error('Plugin source bundle exceeds the input size limit'), { code: 'PLUGIN_SOURCE_LIMIT' })
      }
      files[relative] = text
      count++
    }
  }
  await walk(rootReal, '', 0)
  return files
}

function htmlAttribute(attributes, name) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i').exec(attributes)
  return match ? match[1] ?? match[2] ?? match[3] ?? '' : null
}

function resolveHtmlScriptPath(htmlPath, source) {
  if (typeof source !== 'string' || !source.trim()) return null
  const trimmed = source.trim()
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(trimmed)) return null
  const clean = trimmed.split(/[?#]/)[0]
  if (!clean || clean.includes('\\') || clean.includes(':')) {
    throw Object.assign(new Error('Plugin UI script must stay inside the package'), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'path' })
  }
  const parts = htmlPath.split('/').slice(0, -1)
  for (const segment of clean.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (!parts.length) throw Object.assign(new Error('Plugin UI script escapes its package'), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'path' })
      parts.pop()
    } else {
      if (/[\u0000-\u001f\u007f]/.test(segment)) {
        throw Object.assign(new Error('Plugin UI script path contains control characters'), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'path' })
      }
      parts.push(segment)
    }
  }
  if (!parts.length) throw Object.assign(new Error('Plugin UI script path is empty'), { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: 'path' })
  return parts.join('/')
}

function escapeInlineScript(script) {
  return script.replace(/<\/script/gi, '<\\/script')
}
function escapeInlineStyle(style) {
  return style.replace(/<\/style/gi, '<\\/style')
}

const ASSET_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.avif': 'image/avif', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css',
}
function assetMime(name, value) {
  const dot = name.lastIndexOf('.')
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : ''
  if (ASSET_MIME[ext]) return ASSET_MIME[ext]
  return typeof value === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream'
}
function assetBuffer(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8')
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value)
  return null
}
function lookupAsset(assets, name) {
  if (!assets) return null
  if (assets instanceof Map) return assets.get(name) ?? null
  return Object.hasOwn(assets, name) ? assets[name] : null
}
function probeAssetPath(files, assets, candidate) {
  if (Object.hasOwn(files, candidate)) return { path: candidate, value: files[candidate] }
  const direct = lookupAsset(assets, candidate)
  if (direct !== null) return { path: candidate, value: direct }
  if (!/\.[a-z0-9]+$/i.test(candidate)) {
    for (const ext of ['.css', '.js', '.mjs', '.cjs', '.png', '.jpg', '.svg', '.woff2']) {
      const path = `${candidate}${ext}`
      if (Object.hasOwn(files, path)) return { path, value: files[path] }
      const asset = lookupAsset(assets, path)
      if (asset !== null) return { path, value: asset }
    }
  }
  return null
}
function inlineCssUrls(css, cssPath, files, assets) {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, quote, raw) => {
    if (/^(?:data:|https?:|blob:|\/\/|#)/i.test(raw.trim())) return whole
    let resolved
    try { resolved = resolveHtmlScriptPath(cssPath, raw) } catch { return whole }
    if (!resolved) return whole
    const found = probeAssetPath(files, assets, resolved)
    if (!found) return whole
    const bytes = assetBuffer(found.value)
    if (!bytes) return whole
    return `url("data:${assetMime(found.path, found.value)};base64,${bytes.toString('base64')}")`
  })
}
function applyHtmlReplacements(html, replacements) {
  const ordered = [...replacements].sort((a, b) => a.start - b.start)
  let output = ''
  let cursor = 0
  for (const entry of ordered) {
    if (entry.start < cursor) continue
    output += html.slice(cursor, entry.start) + entry.replacement
    cursor = entry.end
  }
  return output + html.slice(cursor)
}
function probeUiScriptPath(files, candidate) {
  const options = [candidate]
  if (!/\.[a-z0-9]+$/i.test(candidate)) {
    for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) options.push(`${candidate}${ext}`)
    for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) options.push(`${candidate}/index${ext}`)
  }
  return options.find(option => Object.hasOwn(files, option)) ?? null
}

function siblingUiScriptPaths(htmlPath) {
  const index = htmlPath.lastIndexOf('/')
  const dir = index < 0 ? '' : htmlPath.slice(0, index + 1)
  const base = htmlPath.slice(index + 1)
  const stem = base.replace(/\.html?$/i, '')
  const paths = []
  if (stem && stem !== 'index') {
    for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) paths.push(`${dir}${stem}${ext}`)
  }
  for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) paths.push(`${dir}index${ext}`)
  return paths
}

async function processPluginUiHtml({ html, htmlPath, files, assets = null, uiLimit }) {
  if (typeof html !== 'string' || Buffer.byteLength(html, 'utf8') > uiLimit) {
    throw packageSizeLimitError(htmlPath, false, uiLimit)
  }
  if (html.trim() === '') {
    const sibling = siblingUiScriptPaths(htmlPath).find(candidate => Object.hasOwn(files, candidate))
    if (!sibling) return html
    try {
      const script = await bundlePluginSource({ entry: sibling, files, maxBytes: uiLimit })
      return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<script>${escapeInlineScript(script)}</script>\n</body>\n</html>\n`
    } catch (error) {
      if (error?.reason === 'path' || error?.code === 'PLUGIN_SOURCE_LIMIT') throw error
      return html
    }
  }
  const replacements = []
  const tagRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let match
  while ((match = tagRe.exec(html))) {
    const source = htmlAttribute(match[1], 'src')
    if (!source) continue
    const scriptPath = resolveHtmlScriptPath(htmlPath, source)
    if (!scriptPath) continue
    const found = probeUiScriptPath(files, scriptPath)
    if (!found) continue
    try {
      const script = await bundlePluginSource({ entry: found, files, maxBytes: uiLimit })
      replacements.push({ start: match.index, end: match.index + match[0].length, replacement: `<script>${escapeInlineScript(script)}</script>` })
    } catch (error) {
      if (error?.reason === 'path' || error?.code === 'PLUGIN_SOURCE_LIMIT') throw error
    }
  }
  const linkRe = /<link\b([^>]*?)\/?>/gi
  while ((match = linkRe.exec(html))) {
    const rel = htmlAttribute(match[1], 'rel') || ''
    const href = htmlAttribute(match[1], 'href')
    if (!href || !/\bstylesheet\b/i.test(rel)) continue
    const stylePath = resolveHtmlScriptPath(htmlPath, href)
    if (!stylePath) continue
    const found = probeAssetPath(files, assets, stylePath)
    if (!found) continue
    let css = assetBuffer(found.value)?.toString('utf8')
    if (css === undefined) continue
    css = inlineCssUrls(css, found.path, files, assets)
    replacements.push({ start: match.index, end: match.index + match[0].length, replacement: `<style>${escapeInlineStyle(css)}</style>` })
  }
  const imageRe = /<img\b([^>]*)>/gi
  while ((match = imageRe.exec(html))) {
    const src = htmlAttribute(match[1], 'src')
    if (!src) continue
    const assetPath = resolveHtmlScriptPath(htmlPath, src)
    if (!assetPath) continue
    const found = probeAssetPath(files, assets, assetPath)
    if (!found) continue
    const bytes = assetBuffer(found.value)
    if (!bytes) continue
    const dataUrl = `data:${assetMime(found.path, found.value)};base64,${bytes.toString('base64')}`
    const attributes = match[1].replace(/(\bsrc\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/i, `$1"${dataUrl}"`)
    replacements.push({ start: match.index, end: match.index + match[0].length, replacement: `<img${attributes}>` })
  }
  if (!replacements.length) return html
  const output = applyHtmlReplacements(html, replacements)
  if (Buffer.byteLength(output, 'utf8') > uiLimit) throw packageSizeLimitError(htmlPath, false, uiLimit)
  return output
}

async function resolveCompiledSourceEntry({ sourcePath, source, compile, bundleFiles }) {
  const flavor = entryFlavor(sourcePath)
  if (flavor === 'tsx') {
    if (!compile) return source
    throw Object.assign(new Error(`${sourcePath} uses TSX/JSX, which the bounded type stripper cannot load`), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
  }
  if (!compile) return source
  try {
    return flavor === 'typescript' ? await compilePluginTypeScript(source) : await validatePluginJavaScript(source)
  } catch (error) {
    if (error?.code !== 'PLUGIN_SOURCE_UNSUPPORTED') throw error
  }
  const files = typeof bundleFiles === 'function' ? await bundleFiles() : bundleFiles
  try {
    return await bundlePluginSource({ entry: sourcePath, files, maxBytes: PLUGIN_FILE_BYTES })
  } catch (error) {
    if (error?.code === 'PLUGIN_SOURCE_LIMIT') throw error
    throw Object.assign(
      new Error('Plugin source entry needs a built JavaScript bundle; its runtime modules cannot be resolved in the bounded package'),
      { code: 'PLUGIN_SOURCE_UNSUPPORTED', reason: error?.reason || 'unresolved' },
    )
  }
}

/**
 * Materialize declared build outputs into a catalog package's file map before
 * staging/scanning. Source fallback files stay in place; only requested build
 * paths are added. Fail-closed malformed/path-escaping main sources throw so
 * the catalog installer rejects the package. Unresolvable external main
 * dependencies keep the bounded source fallback behavior.
 */
export async function materializePluginSourceFallback(parsed, files) {
  if (!parsed || parsed.sketch || parsed.native || !(files instanceof Map)) return
  if (!files.has(parsed.main)) {
    const sourceEntry = pluginEntrySourcePaths(parsed.main).find(candidate => files.has(candidate))
    let classic = false
    if (sourceEntry && entryFlavor(sourceEntry) === 'javascript') {
      const value = files.get(sourceEntry)
      const source = typeof value === 'string' ? value : Buffer.isBuffer(value) || value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : null
      if (source !== null && !source.includes('\0')) {
        try {
          // A bounded classic JavaScript fallback already runs directly; leave
          // the source archive untouched like the existing loader did.
          await validatePluginJavaScript(source)
          classic = true
        } catch { /* Runtime modules still need the bounded bundle below. */ }
      }
    }
    if (!classic && sourceEntry && entryFlavor(sourceEntry) !== 'tsx') {
      const sourceFiles = bundleFilesFromMap(files)
      try {
        const script = await bundlePluginSource({ entry: sourceEntry, files: sourceFiles, maxBytes: PLUGIN_FILE_BYTES })
        files.set(parsed.main, Buffer.from(script, 'utf8'))
      } catch (error) {
        if (error?.reason === 'syntax' || error?.reason === 'path' || error?.code === 'PLUGIN_SOURCE_LIMIT') throw error
      }
    }
  }
  if (parsed.uiFiles || parsed.ui) {
    const uiLimit = declaredPluginUiLimitBytes(parsed)
    const uiPaths = parsed.uiFiles ? [...new Set(Object.values(parsed.uiFiles))] : [parsed.ui]
    for (const uiPath of uiPaths) {
      if (files.has(uiPath)) continue
      const sourceUi = pluginUiSourcePaths(uiPath).find(candidate => files.has(candidate))
      if (!sourceUi) continue
      const value = files.get(sourceUi)
      const html = typeof value === 'string' ? value.replace(/^\uFEFF/, '') : Buffer.isBuffer(value) || value instanceof Uint8Array ? Buffer.from(value).toString('utf8').replace(/^\uFEFF/, '') : null
      if (html === null || html.includes('\0')) continue
      const processed = await processPluginUiHtml({ html, htmlPath: sourceUi, files: bundleFilesFromMap(files), assets: archiveUiAssets(files), uiLimit })
      if (processed.trim() !== '') files.set(uiPath, Buffer.from(processed, 'utf8'))
    }
  }
}

async function readPluginUiEntry(rootReal, ui, uiLimit = PLUGIN_UI_BYTES) {
  const paths = pluginUiSourcePaths(ui)
  let missing
  for (const candidate of paths) {
    let content
    try {
      content = await readResolvedPackageFile(rootReal, candidate, false, false, uiLimit)
    } catch (error) {
      if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
      missing ??= error
      continue
    }
    try {
      const files = await collectBoundedFolderSourceFiles(rootReal)
      const assets = await collectBoundedFolderAssets(rootReal)
      return await processPluginUiHtml({ html: content, htmlPath: candidate, files, assets, uiLimit })
    } catch (error) {
      if (error?.reason === 'path' || error?.code === 'PLUGIN_SOURCE_LIMIT' || error?.code === 'PLUGIN_UI_TOO_LARGE') throw error
      if (candidate === ui) return content
    }
  }
  throw missing
}

export function readPluginFile(root, relative) {
  return readPackageFile(root, relative, false, false)
}

async function readPackageFile(root, relative, typeSource, sketchScript) {
  return readResolvedPackageFile(await resolvePackageRoot(root), relative, typeSource, sketchScript)
}

async function readResolvedPackageFile(rootReal, relative, typeSource, sketchScript, uiLimit = PLUGIN_UI_BYTES, manifestLimit = PLUGIN_MANIFEST_BYTES) {
  const { fileReal, stat, limit } = await resolvePackageFile(rootReal, relative, typeSource, sketchScript, uiLimit, manifestLimit)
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
    return data.toString('utf8', 0, size).replace(/^\uFEFF/, '')
  } finally { await file.close() }
}

function safeZipEntryPath(name) {
  const cleaned = String(name).replaceAll('\\', '/').replace(/^\.\//, '')
  if (!cleaned || cleaned.startsWith('/') || /[\p{Cc}\p{Bidi_Control}]/u.test(cleaned)) return null
  const parts = cleaned.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part === '__proto__')) return null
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
    const normalizedRaw = rawName.replaceAll('\\', '/')
    if (normalizedRaw.endsWith('/')) continue
    if (normalizedRaw.split('/').some(part => part === '__MACOSX' || part.startsWith('._'))) continue
    if ((flags & 1) !== 0 || compSize === 0xffffffff || origSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('Plugin archive format is unsupported')
    }
    const rel = safeZipEntryPath(normalizedRaw)
    if (!rel || files.has(rel)) throw new Error('Plugin archive contains an unsafe or duplicate path')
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

export function createPluginDirectoryHost({ nativePolicyPath = null, nativeStoragePath = null, runSketchResource, isDisabled = () => false } = {}) {
  const grants = new Map()
  let declared = new Map()
  let picked = null
  function assertEnabled(entry) {
    if (entry && isDisabled(entry.parsed.id, parsedPluginEcosystem(entry.parsed))) {
      throw Object.assign(new Error('This plugin is disabled.'), { code: 'PLUGIN_DISABLED' })
    }
  }
  return {
    assertEnabled(id) { assertEnabled(grants.get(id)) },
    pluginId(grant) { return grants.get(grant)?.parsed.id },
    grantEcosystem(grant) { const entry = grants.get(grant); return entry ? parsedPluginEcosystem(entry.parsed) : null },
    async take(root, options) {
      const repairSketchCase = sketchCaseRepairRequested(options)
      const id = randomUUID()
      const rootReal = await selectLocalPluginFolderRoot(await resolvePackageRoot(root))
      const descriptor = await readLocalManifestDescriptor(rootReal)
      const { manifestPath, sketchPrefix, sketchCommandIndex, sketchCommandSubset } = descriptor
      let manifestText = descriptor.manifestText
      let parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
      if (parsed.native) {
        const platformKey = nativePlatformKey()
        if (!platformKey) throw Object.assign(new Error('Native plugins are unsupported on this platform'), { code: 'NATIVE_PLATFORM_UNSUPPORTED' })
        resolveNativeFolderExecutable(rootReal, parsed, platformKey, { readBytes: false })
      }
      const sketchRoot = sketchPrefix ? path.join(rootReal, sketchPrefix) : rootReal
      const sketchFiles = parsed.sketch ? await enumerateSketchFolderFiles(sketchRoot) : undefined
      if (parsed.sketch && sketchFiles && repairSketchCase) {
        const diagnosis = diagnoseSketchCasePlan(manifestText, manifestPath, sketchFiles)
        if (diagnosis?.ambiguous.length) {
          throw sketchCaseInstallError('PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS', ambiguityError(parsed.name, diagnosis.ambiguous[0]))
        }
        if (diagnosis && !diagnosis.missing.length && diagnosis.repairs.length) {
          manifestText = rewriteSketchManifestCase(manifestText, diagnosis.repairs)
          parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
        }
      }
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
        ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
        ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
        ...meta,
      })
      return {
        grant: id,
        manifestText,
        displayName: path.basename(rootReal),
        ...(sketchFiles ? { sketchFiles, manifestPath } : {}),
        ...(sketchResources ? { sketchResources } : {}),
        ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
        ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
        ...(parsed.native ? { manifestPath, native: true, nativePlatforms: Object.keys(parsed.executables) } : {}),
      }
    },
    /** Admit a user-picked .zip / .figma / .sketchplugin archive directly in main process.
     * Storage scope binds to canonical archive path + manifest.id (not archive byte digest),
     * so 1-byte plugin upgrades preserve user data while distinct archive files stay isolated. */
    async takeArchive(filePath, options) {
      const repairSketchCase = sketchCaseRepairRequested(options)
      const id = randomUUID()
      const { real, bytes } = await readArchiveFileBytes(filePath)
      const entries = extractPluginEntries(bytes, true)
      const manifestPath = selectOutermostManifest(entries.keys())
      const manifestBuf = entries.get(manifestPath)
      if (manifestBuf.length > SKETCH_MANIFEST_SCAN_BYTES || manifestBuf.includes(0)) throw new Error('Invalid plugin manifest')
      const rawManifestText = manifestBuf.toString('utf8').replace(/^\uFEFF/, '')
      let rawManifestValue
      try { rawManifestValue = JSON.parse(rawManifestText) } catch { throw new Error('Invalid plugin manifest') }
      checkSuppliedIdentity(rawManifestValue)
      let manifestText = rawManifestText
      let parsed
      let sketchCommandIndex
      let sketchCommandSubset
      if (isSketchPluginManifestObject(rawManifestValue, manifestPath)) {
        const rawCommandCount = Array.isArray(rawManifestValue.commands) ? rawManifestValue.commands.length : 0
        const sketchPrefix = manifestPath.slice(0, -'manifest.json'.length)
        const sketchFiles = []
        for (const [fullPath, buf] of entries) {
          if (fullPath === manifestPath || !fullPath.startsWith(sketchPrefix) || buf.includes(0)) continue
          try { sketchFiles.push(pluginRelativeParts(fullPath.slice(sketchPrefix.length), false, true).join('/')) } catch { /* ignore non-script archive entries */ }
        }
        if (manifestBuf.length > PLUGIN_MANIFEST_BYTES || rawCommandCount > 40) {
          const exact = new Set(sketchFiles)
          const byLowercase = new Map()
          for (const file of sketchFiles) {
            const lower = file.toLowerCase()
            byLowercase.set(lower, byLowercase.has(lower) ? null : file)
          }
          const resolveScript = script => exact.has(script) ? script : byLowercase.get(script.toLowerCase()) ?? undefined
          const admitted = admitSketchDeclaredManifest(rawManifestValue, manifestBuf.length, resolveScript)
          manifestText = admitted.manifestText
          parsed = admitted.parsed
          sketchCommandIndex = admitted.sketchCommandIndex
          sketchCommandSubset = admitted.sketchCommandSubset
        } else {
          parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
        }
        if (parsed.sketch && repairSketchCase) {
          const diagnosis = diagnoseSketchCasePlan(manifestText, manifestPath, sketchFiles)
          if (diagnosis?.ambiguous.length) {
            throw sketchCaseInstallError('PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS', ambiguityError(parsed.name, diagnosis.ambiguous[0]))
          }
          if (diagnosis && !diagnosis.missing.length && diagnosis.repairs.length) {
            manifestText = rewriteSketchManifestCase(manifestText, diagnosis.repairs)
            parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
          }
        }
      } else {
        if (manifestBuf.length > PLUGIN_MANIFEST_BYTES) throw new Error('Invalid plugin manifest')
        parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
        if (!parsed.native && rawManifestValue && typeof rawManifestValue === 'object' && !Array.isArray(rawManifestValue) &&
            !(Object.hasOwn(rawManifestValue, 'id') && String(rawManifestValue.id ?? '').trim())) {
          manifestText = JSON.stringify({ ...rawManifestValue, id: parsed.id })
          parsed = parseDeclaredPluginManifest(manifestText, { manifestPath })
        }
      }
      if (parsed.native) {
        const platformKey = nativePlatformKey()
        if (!platformKey || !parsed.executables[platformKey]) {
          throw Object.assign(new Error('Native plugin has no executable for this platform'), { code: 'NATIVE_PLATFORM_UNSUPPORTED' })
        }
      }
      const archiveRoot = manifestPath.slice(0, -'manifest.json'.length)
      const archiveFiles = new Map()
      const archiveAssets = new Map()
      const sketchFiles = parsed.sketch ? [] : undefined
      const sketchResources = parsed.sketch ? [] : undefined
      const resourceFiles = parsed.sketch ? new Map() : undefined
      const nativeFiles = parsed.native ? new Map() : undefined
      const debugSourceMaps = parsed.sketch ? createSketchDebugSourceMapBudget() : null
      let resourceBytes = 0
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
            if (debugSourceMaps.tryExclude(resource, buf)) continue
            if (resourceFiles.has(resource) || buf.length > PLUGIN_SKETCH_RESOURCE_FILE_BYTES)
              throw new Error('Invalid Sketch plugin resource')
            if (sketchResources.length >= PLUGIN_SKETCH_RESOURCES || resourceBytes + buf.length > PLUGIN_SKETCH_RESOURCE_BYTES)
              throw new Error('Sketch plugin resources exceed the host limit')
            resourceBytes += buf.length
            resourceFiles.set(resource, Buffer.from(buf))
            sketchResources.push(resource)
            continue
          }
        }
        if (!fullPath.startsWith(archiveRoot) || fullPath === manifestPath) continue
        const rel = fullPath.slice(archiveRoot.length)
        if (parsed.sketch) {
          if (buf.includes(0)) continue
          try {
            const norm = pluginRelativeParts(rel, false, true).join('/')
            archiveFiles.set(norm, buf.toString('utf8').replace(/^\uFEFF/, ''))
            sketchFiles.push(norm)
          } catch { /* ignore non-script assets */ }
        } else {
          archiveAssets.set(rel, Buffer.from(buf))
          if (!buf.includes(0)) archiveFiles.set(rel, buf.toString('utf8').replace(/^\uFEFF/, ''))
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
        archiveAssets,
        ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
        ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
        ...meta,
      })
      return {
        grant: id,
        manifestText,
        displayName: path.basename(real),
        ...(sketchFiles ? { sketchFiles, manifestPath } : {}),
        ...(sketchResources ? { sketchResources } : {}),
        ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
        ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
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
        const manifestPath = typeof plugin.manifestPath === 'string' ? plugin.manifestPath : 'manifest.json'
        const sketchPrefix = typeof plugin.sketchPrefix === 'string' ? plugin.sketchPrefix : ''
        const sketchFiles = Array.isArray(plugin.sketchFiles) ? plugin.sketchFiles : undefined
        const sketchResources = Array.isArray(plugin.sketchResources) ? plugin.sketchResources : undefined
        const sketchCommandIndex = plugin.sketchCommandIndex
        const sketchCommandSubset = plugin.sketchCommandSubset
        let meta
        try { meta = buildGrantMetadata(plugin.manifestText, manifestPath, sketchFiles ?? [], sketchResources ?? []) } catch { continue }
        const ecosystem = parsedPluginEcosystem(meta.parsed)
        const key = pluginIdentityKey(ecosystem, plugin.id)
        if (next.has(key)) continue
        const previous = declared.get(key)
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
            ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
            ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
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
            if (sketchCommandIndex) existing.sketchCommandIndex = sketchCommandIndex
            if (sketchCommandSubset) existing.sketchCommandSubset = sketchCommandSubset
          }
        }
        next.set(key, { grant, root: plugin.root, manifestText: plugin.manifestText, manifestPath })
        const nativeMeta = meta.parsed.native ? { manifestPath, native: true, nativePlatforms: Object.keys(meta.parsed.executables) } : {}
        enabled.push({
          grant, id: plugin.id, name: plugin.name, displayName: plugin.name, manifestText: plugin.manifestText,
          ecosystem, pluginLayout: ecosystem,
          ...(sketchFiles ? { sketchFiles, manifestPath } : {}),
          ...(sketchResources ? { sketchResources } : {}),
          ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
          ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
          ...nativeMeta,
        })
      }
      for (const [key, entry] of declared) {
        if (next.get(key)?.grant !== entry.grant) grants.delete(entry.grant)
      }
      declared = next
      return enabled
    },
    async legacyFigmaCatalogRepairCandidate(id, pluginsRoot) {
      const entry = grants.get(id)
      if (!entry || entry.kind !== 'folder' || entry.parsed?.sketch || entry.parsed?.native) return null
      if (typeof pluginsRoot !== 'string' || !pluginsRoot) return null
      let pluginsDirReal
      try { pluginsDirReal = await realpath(pluginsRoot) } catch { return null }
      if (path.dirname(entry.root) !== pluginsDirReal) return null
      const match = /^catalog-figma-([0-9a-f]{16})$/.exec(path.basename(entry.root))
      if (!match) return null
      const required = [entry.parsed.main]
      if (entry.parsed.uiFiles) required.push(...Object.values(entry.parsed.uiFiles))
      else if (entry.parsed.ui) required.push(entry.parsed.ui)
      let missingDeclared = false
      for (const relative of required) {
        try {
          await resolvePackageFile(entry.root, relative, false, false, declaredPluginUiLimitBytes(entry.parsed))
        } catch (error) {
          if (error?.code === 'PLUGIN_FILE_MISSING') {
            missingDeclared = true
            break
          }
          return null
        }
      }
      if (!missingDeclared) return null
      return {
        catalogId: `figma:${match[1]}`,
        expectedManifestId: entry.parsed.id,
        root: entry.root,
      }
    },
    async legacySketchCatalogRepairCandidate(id, pluginsRoot) {
      const entry = grants.get(id)
      if (!entry || entry.kind !== 'folder' || !entry.parsed?.sketch) return null
      if (Array.isArray(entry.sketchResources) && entry.sketchResources.length > 0) return null
      if (typeof pluginsRoot !== 'string' || !pluginsRoot) return null
      let pluginsDirReal
      try { pluginsDirReal = await realpath(pluginsRoot) } catch { return null }
      if (path.dirname(entry.root) !== pluginsDirReal) return null
      const match = /^catalog-sketch-([0-9a-f]{16})$/.exec(path.basename(entry.root))
      if (!match) return null
      try {
        await lstat(entry.sketchResourceRoot)
        // Contents/Resources already exists on disk (even if empty); do not re-fetch.
        return null
      } catch (error) {
        if (error?.code !== 'ENOENT') return null
      }
      let expectsResources = false
      try {
        const raw = JSON.parse(entry.manifestText)
        if (typeof raw?.icon === 'string' && raw.icon.trim()) expectsResources = true
      } catch { /* ignore malformed metadata */ }
      if (!expectsResources) {
        const readRoot = entry.sketchPrefix ? path.join(entry.root, entry.sketchPrefix) : entry.root
        try {
          const rootReal = await resolvePackageRoot(readRoot)
          for (const script of entry.parsed.scripts ?? []) {
            const text = await readResolvedPackageFile(rootReal, script, false, true)
            if (/Contents\/Resources|urlForResourceNamed|WKWebView|NSPanel|BrowserWindow|_webpack_resources/.test(text)) {
              expectsResources = true
              break
            }
          }
        } catch { return null }
      }
      if (!expectsResources) return null
      return {
        catalogId: `sketch:${match[1]}`,
        expectedManifestId: entry.parsed.id,
        root: entry.root,
      }
    },
    refreshDeclaredGrantInPlace(id, plugin) {
      const entry = grants.get(id)
      if (!entry || entry.kind !== 'folder' || !plugin || entry.root !== plugin.root || entry.parsed?.id !== plugin.id) {
        return null
      }
      const manifestPath = typeof plugin.manifestPath === 'string' ? plugin.manifestPath : entry.manifestPath
      const sketchPrefix = typeof plugin.sketchPrefix === 'string' ? plugin.sketchPrefix : entry.sketchPrefix
      const sketchFiles = Array.isArray(plugin.sketchFiles) ? plugin.sketchFiles : entry.sketchFiles
      const sketchResources = Array.isArray(plugin.sketchResources) ? plugin.sketchResources : entry.sketchResources
      const meta = buildGrantMetadata(plugin.manifestText, manifestPath, sketchFiles ?? [], sketchResources ?? [])
      entry.manifestText = plugin.manifestText
      entry.manifestPath = manifestPath
      entry.sketchPrefix = sketchPrefix
      entry.sketchFiles = sketchFiles
      entry.sketchResources = sketchResources
      entry.parsed = meta.parsed
      entry.declaredFiles = meta.declaredFiles
      entry.sketchResourceSet = meta.sketchResourceSet
      entry.allowedDomains = meta.allowedDomains
      if (plugin.sketchCommandIndex) entry.sketchCommandIndex = plugin.sketchCommandIndex
      if (plugin.sketchCommandSubset) entry.sketchCommandSubset = plugin.sketchCommandSubset
      const key = pluginIdentityKey(parsedPluginEcosystem(meta.parsed), plugin.id)
      const prev = declared.get(key)
      if (prev && prev.grant === id && prev.root === plugin.root) {
        declared.set(key, { grant: id, root: plugin.root, manifestText: plugin.manifestText, manifestPath })
      }
      return {
        manifestText: plugin.manifestText,
        sketchFiles,
        sketchResources,
        ...(entry.sketchCommandIndex ? { sketchCommandIndex: entry.sketchCommandIndex } : {}),
        ...(entry.sketchCommandSubset ? { sketchCommandSubset: entry.sketchCommandSubset } : {}),
      }
    },
    async read(id, paths) {
      const entry = grants.get(id)
      assertEnabled(entry)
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
          const content = await readResolvedPackageFile(await resolvedRoot(), relative, false, true)
          files[relative] = adaptInstalledSketchCatalogScript({
            root: entry.root,
            pluginId: entry.parsed.id,
            relativePath: relative,
            source: content,
          })
        } else {
          const folderReal = await resolvedRoot()
          const uiLimit = declaredPluginUiLimitBytes(entry.parsed)
          const adapted = await readAdaptedFigmaCatalogFile(entry, folderReal, relative)
          if (adapted !== null) {
            files[relative] = adapted
          } else {
            files[relative] = relative === entry.parsed.main
              ? await readPluginEntry(folderReal, relative, true)
              : relative.endsWith('.html')
                ? await readPluginUiEntry(folderReal, relative, uiLimit)
                : await readResolvedPackageFile(folderReal, relative, false, false, uiLimit)
          }
        }
      }
      assertEnabled(entry)
      if (grants.get(id) !== entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return { files }
    },
    /** Invalidate one declared plugin so the next scan rotates its grant even
     * when the on-disk manifest text did not change (for example script-only
     * overwrites). Runtime sessions must be stopped by the caller first. */
    invalidateDeclared(id, ecosystem = null) {
      if (typeof id !== 'string' || !id) return false
      let changed = false
      for (const eco of ecosystem ? [ecosystem] : ['figma', 'sketch', 'native']) {
        if (declared.delete(pluginIdentityKey(eco, id))) changed = true
      }
      for (const [grant, entry] of [...grants]) {
        if (entry?.parsed?.id === id && (!ecosystem || parsedPluginEcosystem(entry.parsed) === ecosystem)) {
          grants.delete(grant); changed = true
        }
      }
      return changed
    },
    async readResources(id, paths) {
      const entry = grants.get(id)
      assertEnabled(entry)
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
        const output = adaptGlyphPaletteResourceBytes(entry.parsed.id, name, bytes) ?? bytes
        total += output.length
        if (total > PLUGIN_SKETCH_RESOURCE_BYTES) throw new Error('Plugin resource response is too large')
        files[name] = Buffer.from(output).toString('base64')
      }
      assertEnabled(entry)
      if (grants.get(id) !== entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return { files }
    },
    // A package read grant cannot authorize a process. Only a runner supplied
    // by the trusted desktop host can approve the exact bytes and arguments.
    exec(id, request) {
      const entry = grants.get(id)
      assertEnabled(entry)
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
      assertEnabled(entry)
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
        signal: services.signal ?? null,
      })
    },
    /** Host-owned network allowlist derived strictly from the admitted manifest. */
    allowedDomains(id) {
      const entry = grants.get(id)
      assertEnabled(entry)
      if (!entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return [...entry.allowedDomains]
    },
    /** Host-owned UI byte limit derived strictly from the admitted manifest (#5136). */
    uiLimitBytes(id) {
      const entry = grants.get(id)
      assertEnabled(entry)
      if (!entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return declaredPluginUiLimitBytes(entry.parsed)
    },
    declaredRemovalTarget(id) {
      const entry = grants.get(id)
      if (!entry || entry.kind !== 'folder') {
        throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
      }
      const ecosystem = parsedPluginEcosystem(entry.parsed)
      const activeDeclared = declared.get(pluginIdentityKey(ecosystem, entry.parsed.id))
      if (!activeDeclared || activeDeclared.grant !== id || activeDeclared.root !== entry.root) {
        throw pluginRemoveError('PLUGIN_REMOVE_NOT_FOUND', PLUGIN_REMOVE_NOT_FOUND_MESSAGE)
      }
      return { id: entry.parsed.id, ecosystem, name: entry.parsed.name, root: entry.root, storageScope: this.storageScope(id) }
    },
    storageScope(id) {
      const entry = grants.get(id)
      if (!entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      const prefix = entry.kind === 'archive' ? 'archive-plugin\0' : 'folder-plugin\0'
      return createHash('sha256').update(prefix).update(entry.root).update('\0').update(entry.parsed.id).digest('hex')
    },
    grantInstallIdentity(id) {
      const entry = grants.get(id)
      return entry ? { pluginId: entry.parsed.id, ecosystem: parsedPluginEcosystem(entry.parsed), root: entry.root, kind: entry.kind } : null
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
      return flavor === 'typescript' ? compilePluginTypeScript(content) : validatePluginJavaScript(content)
    }
    for (const candidate of pluginEntrySourcePaths(relative)) {
      if (!archiveFiles.has(candidate)) continue
      const content = archiveFiles.get(candidate)
      return resolveCompiledSourceEntry({
        sourcePath: candidate, source: content, compile: true,
        bundleFiles: () => bundleFilesFromMap(archiveFiles),
      })
    }
    throw Object.assign(new Error(`Missing built plugin entry ${relative}. Build the plugin to generate the JavaScript named by main.`), { code: 'PLUGIN_FILE_MISSING' })
  }
  if (relative.endsWith('.html')) {
    const uiLimit = declaredPluginUiLimitBytes(entry.parsed)
    for (const candidate of pluginUiSourcePaths(relative)) {
      if (archiveFiles.has(candidate)) {
        const content = archiveFiles.get(candidate)
        if (Buffer.byteLength(content, 'utf8') > uiLimit) {
          throw packageSizeLimitError(candidate, false, uiLimit)
        }
        try {
          return await processPluginUiHtml({
            html: content, htmlPath: candidate, files: bundleFilesFromMap(archiveFiles),
            assets: archiveUiAssets(entry.archiveAssets), uiLimit,
          })
        } catch (error) {
          if (error?.reason === 'path' || error?.code === 'PLUGIN_SOURCE_LIMIT' || error?.code === 'PLUGIN_UI_TOO_LARGE') throw error
          return content
        }
      }
    }
    throw Object.assign(new Error(`Missing plugin file ${relative}`), { code: 'PLUGIN_FILE_MISSING' })
  }
  const content = archiveFiles.get(relative)
  if (content === undefined) throw Object.assign(new Error(`Missing plugin file ${relative}`), { code: 'PLUGIN_FILE_MISSING' })
  return content
}
