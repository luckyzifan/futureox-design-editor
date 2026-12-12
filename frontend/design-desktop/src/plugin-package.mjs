import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { constants, watch } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { compilePluginTypeScript, PLUGIN_SOURCE_BYTES } from './plugin-source.mjs'

export const PLUGIN_MANIFEST_BYTES = 64 * 1024
export const PLUGIN_FILE_BYTES = 1024 * 1024
export const PLUGIN_UI_BYTES = 512 * 1024
export const LOCAL_PLUGIN_SCAN_LIMIT = 64
export const LOCAL_PLUGIN_ENABLE_LIMIT = 32
const LOCAL_PLUGIN_WATCH_LIMIT = 128
// A folder whose watch failed is watched again by the first scan after this long.
const LOCAL_PLUGIN_WATCH_RETRY_MS = 5_000
const suffixes = new Set(['js', 'mjs', 'html', 'json', 'css', 'svg'])
const NAMED_UI_LIMIT = 16
const LOCAL_FOLDER_ID_PREFIX = 'futureox.local.folder:'

export function pluginRelativeParts(value, typeSource = false) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) throw new Error('Invalid plugin file')
  if (value.includes('\\') || value.includes('\0') || path.isAbsolute(value)) throw new Error('Invalid plugin file')
  const parts = value.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) throw new Error('Invalid plugin file')
  const suffix = parts.at(-1).split('.').pop().toLowerCase()
  if (!(suffixes.has(suffix) || typeSource && (suffix === 'ts' || suffix === 'tsx'))) throw new Error('Invalid plugin file')
  return parts
}

export function pluginFolderName(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= 64 && !name.startsWith('.') &&
    !name.includes('/') && !name.includes('\\') && !name.includes('\0') && !/[\u0000-\u001f\u007f]/.test(name)
}

function requiredText(value, max) {
  if (typeof value !== 'string') throw new Error('Invalid plugin manifest')
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) throw new Error('Invalid plugin manifest')
  return text
}

function uiPath(value) {
  const file = pluginRelativeParts(value).join('/')
  if (!file.endsWith('.html')) throw new Error('Invalid plugin UI file')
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

/** Same declaration rules as the client manifest parser. A valid manifest enables a plugin; it does not run it. */
export function parseDeclaredPluginManifest(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > PLUGIN_MANIFEST_BYTES) throw new Error('Invalid plugin manifest')
  let value
  try { value = JSON.parse(text) } catch { throw new Error('Invalid plugin manifest') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid plugin manifest')
  const name = requiredText(value.name, 64)
  const id = typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0
    ? String(value.id) : requiredText(value.id, 128)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) throw new Error('Invalid plugin manifest')
  requiredText(value.api, 32)
  const main = pluginRelativeParts(value.main, true).join('/')
  const uiFiles = namedUiFiles(value.ui)
  const ui = uiFiles ? uiFiles.main : value.ui === undefined ? undefined : uiPath(value.ui)
  const editorType = value.editorType === undefined ? ['figma'] : value.editorType
  // Figma accepts figma, figjam, dev, slides and buzz. A FigJam+Dev manifest is
  // invalid. Enabling a manifest is not the same as running it: the editor has no
  // FigJam, Slides or Buzz surface and reports that when the plugin launches.
  if (!Array.isArray(editorType) || editorType.length === 0 || editorType.some(item => typeof item !== 'string') ||
      editorType.some(item => !['figma', 'figjam', 'dev', 'slides', 'buzz'].includes(item)) ||
      editorType.includes('figjam') && editorType.includes('dev')) {
    throw new Error('Invalid plugin manifest')
  }
  return { id, name, main, ui, ...(uiFiles ? { uiFiles } : {}) }
}

async function readLocalPluginManifest(root) {
  const text = await readPluginFile(root, 'manifest.json')
  let manifest
  try { manifest = JSON.parse(text) } catch { return text }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return text
  if (typeof manifest.id === 'string' && manifest.id.trim().startsWith(LOCAL_FOLDER_ID_PREFIX)) throw new Error('Reserved local plugin id')
  if (Object.hasOwn(manifest, 'id')) return text
  const id = LOCAL_FOLDER_ID_PREFIX + createHash('sha256').update(root).digest('hex')
  return JSON.stringify({ ...manifest, id })
}

function limitOption(value, max) {
  if (value === undefined) return max
  if (!Number.isInteger(value) || value < 1 || value > max) throw new TypeError('Invalid plugin scan limit')
  return value
}

/**
 * Scan one plugins directory. Each real child folder with a valid manifest and
 * its declared main/ui files is enabled. Symlinks, hidden folders, invalid
 * editorType lists, and files that leave the folder are not enabled. Nothing is
 * executed. A FigJam, Slides or Buzz-only manifest is valid and enabled; the
 * editor reports its missing surface when one is launched.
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
      const manifestText = await readLocalPluginManifest(folderReal)
      const manifest = parseDeclaredPluginManifest(manifestText)
      if (seen.has(manifest.id)) { skipped += 1; continue }
      if (options.watchFolders) {
        for (const file of [manifest.main, ...Object.values(manifest.uiFiles ?? (manifest.ui ? { main: manifest.ui } : {}))]) {
          await watchSourceParent(folderReal, file, options.watchFolders, file === manifest.main)
        }
      }
      await readPluginEntry(folderReal, manifest.main, false)
      const uiFiles = manifest.uiFiles ? Object.values(manifest.uiFiles) : manifest.ui ? [manifest.ui] : []
      let remaining = PLUGIN_UI_BYTES
      for (const ui of uiFiles) {
        remaining -= Buffer.byteLength(await readPluginUiEntry(folderReal, ui), 'utf8')
        if (remaining < 0) throw new Error('Plugin UI is too large')
      }
      seen.add(manifest.id)
      plugins.push({ id: manifest.id, name: manifest.name, manifestText, root: folderReal })
    } catch { skipped += 1 }
  }
  return { plugins, skipped, truncated: names.length > scanLimit }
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

async function readFirstPluginFile(root, paths, typeSource) {
  let missing
  for (const candidate of paths) {
    try { return await readPackageFile(root, candidate, typeSource) }
    catch (error) {
      if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
      missing ??= error
    }
  }
  throw missing
}

async function readPluginEntry(root, main, compile) {
  if (entryFlavor(main) !== 'javascript') {
    const source = await readPackageFile(root, main, true)
    if (entryFlavor(main) === 'tsx') {
      if (!compile) return source
      throw Object.assign(new Error(`${main} uses TSX/JSX, which the bounded type stripper cannot load`), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
    }
    return compile ? compilePluginTypeScript(source) : source
  }
  try { return await readPluginFile(root, main) }
  catch (error) {
    if (error?.code !== 'PLUGIN_FILE_MISSING') throw error
    for (const candidate of pluginEntrySourcePaths(main)) {
      if (candidate === main) continue
      let source
      try { source = await readPackageFile(root, candidate, entryFlavor(candidate) !== 'javascript') }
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

async function readPluginUiEntry(root, ui) {
  return readFirstPluginFile(root, pluginUiSourcePaths(ui), false)
}

export function readPluginFile(root, relative) {
  return readPackageFile(root, relative, false)
}

async function readPackageFile(root, relative, typeSource) {
  const rootReal = await realpath(root)
  const rootStat = await lstat(rootReal)
  if (!rootStat.isDirectory()) throw new Error('Plugin folder is not a directory')
  const candidate = path.resolve(rootReal, ...pluginRelativeParts(relative, typeSource))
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
  const limit = typeSource ? PLUGIN_SOURCE_BYTES
    : relative === 'manifest.json' ? PLUGIN_MANIFEST_BYTES : relative.endsWith('.html') ? PLUGIN_UI_BYTES : PLUGIN_FILE_BYTES
  if (stat.size > limit) throw new Error('Plugin file is too large')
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

export function createPluginDirectoryHost() {
  const grants = new Map()
  let declared = new Map()
  let picked = null
  return {
    async take(root) {
      const id = randomUUID()
      const rootReal = await realpath(root)
      const manifestText = await readLocalPluginManifest(rootReal)
      if (picked) grants.delete(picked)
      picked = id
      grants.set(id, { root: rootReal, manifestText })
      return { grant: id, manifestText, displayName: path.basename(rootReal) }
    },
    /** Refresh declarations and retain grants for unchanged packages and the picked folder. */
    enableDeclared(plugins) {
      const enabled = []
      const next = new Map()
      for (const plugin of Array.isArray(plugins) ? plugins : []) {
        if (enabled.length >= LOCAL_PLUGIN_ENABLE_LIMIT) break
        if (!plugin || typeof plugin.root !== 'string' || typeof plugin.id !== 'string' || typeof plugin.name !== 'string' || typeof plugin.manifestText !== 'string') continue
        if (next.has(plugin.id)) continue
        const previous = declared.get(plugin.id)
        const unchanged = previous?.root === plugin.root && previous.manifestText === plugin.manifestText
        const grant = unchanged ? previous.grant : randomUUID()
        if (!unchanged) grants.set(grant, { root: plugin.root, manifestText: plugin.manifestText })
        next.set(plugin.id, { grant, root: plugin.root, manifestText: plugin.manifestText })
        enabled.push({ grant, id: plugin.id, name: plugin.name, displayName: plugin.name, manifestText: plugin.manifestText })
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
      if (!Array.isArray(paths) || paths.length < 1 || paths.length > 2) throw new Error('Invalid plugin read')
      let main
      try { main = parseDeclaredPluginManifest(entry.manifestText).main } catch { /* Existing file reads still validate paths. */ }
      const files = {}
      for (const relative of paths) files[relative] = relative === main
        ? await readPluginEntry(entry.root, relative, true)
        : relative.endsWith('.html')
          ? await readPluginUiEntry(entry.root, relative)
          : await readPluginFile(entry.root, relative)
      if (grants.get(id) !== entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      return { files }
    },
    storageScope(id) {
      const entry = grants.get(id)
      if (!entry) throw Object.assign(new Error('Plugin folder is no longer authorized'), { code: 'PLUGIN_GRANT' })
      const plugin = parseDeclaredPluginManifest(entry.manifestText)
      return createHash('sha256').update('folder-plugin\0').update(entry.root).update('\0').update(plugin.id).digest('hex')
    },
    clear() {
      if (!picked) return
      grants.delete(picked)
      picked = null
    },
  }
}
