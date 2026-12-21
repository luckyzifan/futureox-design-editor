import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import { detectCocoaScriptObjCSyntax } from './sketch-syntax'
import type { PluginBundle, PluginCommand, PluginManifest } from './manifest'
import { expandSketchCocoaImports } from './sketch-cocoa-imports'
import { SKETCH_EVENTS_SHIM } from './sketch-events'
import { SKETCH_COCOA_BRIDGE_SHIM } from './sketch-cocoa-bridge'

type SketchCommandSpec = {
  identifier: string
  name: string
  script: string
  handler: string
  actions?: Record<string, string>
  supplierActions?: Record<string, string>
}

function cleanText(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f]/.test(trimmed)) return fallback
  return trimmed
}

function normalizeScriptPath(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new PluginApiError('invalid_manifest', 'Sketch command script must be a string')
  }
  const trimmed = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!trimmed || trimmed.length > 180 || trimmed.startsWith('/') || trimmed.includes('\0')) {
    throw new PluginApiError('invalid_manifest', 'Sketch command script must be a relative path')
  }
  const parts = trimmed.split('/')
  if (parts.some(p => !p || p === '.' || p === '..')) {
    throw new PluginApiError('invalid_manifest', 'Sketch command script cannot leave Contents/Sketch')
  }
  return parts.join('/')
}

export function isSketchPluginManifest(raw: unknown, manifestPath = ''): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>
  if (manifestPath.replaceAll('\\', '/').endsWith('Contents/Sketch/manifest.json')) return true
  return (
    obj.api === undefined &&
    obj.main === undefined &&
    Array.isArray(obj.commands) &&
    obj.commands.some(
      cmd => !!cmd && typeof cmd === 'object' && typeof (cmd as Record<string, unknown>).script === 'string',
    )
  )
}

export function parseSketchManifest(raw: unknown): {
  name: string
  id: string
  version: string
  commands: SketchCommandSpec[]
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PluginApiError('invalid_manifest', 'Sketch manifest.json must be an object')
  }
  const obj = raw as Record<string, unknown>
  const name = cleanText(obj.name, 'Sketch Plugin', 120)
  const id = cleanText(obj.identifier, `sketch.local.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, 160)
  const version = typeof obj.version === 'number' && Number.isFinite(obj.version)
    ? String(obj.version)
    : cleanText(obj.version, '1.0.0', 80)
  if (!Array.isArray(obj.commands) || obj.commands.length === 0 || obj.commands.length > 40) {
    throw new PluginApiError('invalid_manifest', 'Sketch manifest must declare 1–40 commands')
  }
  let unsupportedSupplier = false
  let unsupportedSelectionAction = false
  const commands: SketchCommandSpec[] = []
  const seenIds = new Set<string>()
  for (let i = 0; i < obj.commands.length; i++) {
    const item = obj.commands[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new PluginApiError('invalid_manifest', 'Sketch command entry must be an object')
    }
    const entry = item as Record<string, unknown>
    if (entry.script === undefined) continue
    const script = normalizeScriptPath(entry.script)
    const rawId = cleanText(entry.identifier, `command-${i + 1}`, 80)
    const identifier = seenIds.has(rawId) ? `${rawId}-${i + 1}` : rawId
    seenIds.add(identifier)
    const cmdName = cleanText(entry.name, identifier, 80)
    let handler = 'onRun'
    if (typeof entry.handler === 'string' && entry.handler.trim()) {
      handler = cleanText(entry.handler, 'onRun', 80)
    } else if (entry.handlers && typeof entry.handlers === 'object' && !Array.isArray(entry.handlers)) {
      const h = entry.handlers as Record<string, unknown>
      if (typeof h.run === 'string' && h.run.trim()) {
        handler = cleanText(h.run, 'onRun', 80)
      } else if (h.actions && typeof h.actions === 'object' && !Array.isArray(h.actions)) {
        const actions = Object.entries(h.actions).filter(([, value]) => typeof value === 'string')
        // Selection listeners do not have a regular command context.
        if (actions.length && actions.every(([action]) => /^SelectionChanged(?:[.](?:begin|finish))?$/.test(action))) {
          unsupportedSelectionAction = true
          continue
        }
        const firstAction = actions[0]?.[1]
        if (typeof firstAction === 'string' && firstAction.trim()) {
          handler = cleanText(firstAction, 'onRun', 80)
        }
      }
    }
    const handlers = entry.handlers as { run?: unknown; actions?: Record<string, unknown> } | undefined
    const actions = handlers?.actions
    const parsedActions = actions && typeof actions === 'object' && !Array.isArray(actions) && Object.keys(actions).length <= 40
      ? Object.fromEntries(Object.entries(actions).filter(([key, value]) =>
        !['__proto__', 'constructor', 'prototype'].includes(key) && /^[A-Za-z_][A-Za-z0-9_.]{0,79}$/.test(key) &&
        typeof value === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(value),
      )) as Record<string, string>
      : undefined
    const supplierActions = obj.suppliesData === true && obj.commands.length === 1 &&
      entry.handler === undefined && handlers?.run === undefined && actions && typeof actions === 'object' && !Array.isArray(actions) && Object.keys(actions).length <= 24
      ? Object.fromEntries(Object.entries(actions).filter(([key, value]) =>
        !['__proto__', 'constructor', 'prototype'].includes(key) && /^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(key) && typeof value === 'string' && /^[a-zA-Z_$][a-zA-Z0-9_$]{0,79}$/.test(value),
      )) as Record<string, string>
      : undefined
    // A supplier action is not a standalone menu command. The local
    // adapter can run a single registered lifecycle through its Startup.
    const manual = (typeof entry.handler === 'string' && entry.handler.trim()) ||
      (typeof handlers?.run === 'string' && handlers.run.trim())
    if (obj.suppliesData === true && actions && !manual && !supplierActions?.Startup) {
      unsupportedSupplier = true
      continue
    }
    commands.push({ identifier, name: cmdName, script, handler,
      ...(!manual && !obj.suppliesData && parsedActions && Object.keys(parsedActions).length ? { actions: parsedActions } : {}),
      ...(supplierActions?.Startup ? { supplierActions } : {}) })
  }
  if (!commands.length) {
    if (unsupportedSupplier) throw new PluginApiError('unsupported_api', 'Sketch data supplier needs a single supported Startup lifecycle')
    if (unsupportedSelectionAction) {
      throw new PluginApiError('unsupported_api', 'Sketch SelectionChanged action handlers are not supported as commands')
    }
    throw new PluginApiError('invalid_manifest', 'Sketch manifest has no runnable script commands')
  }
  return { name, id, version, commands }
}

const SKETCH_TEXT_SUPPLIER_SHIM = String.raw`
  const registered = new Map()
  let pending = null
  const dataSupplier = Object.freeze({
    registerDataSupplier: function (kind, name, action) {
      if (!Object.hasOwn(__supplier, action) || action === 'Startup' || action === 'Shutdown' ||
          typeof name !== 'string' || name.length > 80) throw new Error('Invalid Sketch supplier registration')
      if (kind === 'public.text' || kind === 'public.image') registered.set(action, { kind: kind === 'public.text' ? 'text' : 'image', name })
    },
    deregisterDataSuppliers: function () { registered.clear() },
    supplyData: function (key, values) {
      if (!pending || key !== pending.key || !Array.isArray(values) ||
          values.length !== pending.count || pending.values.some(value => value !== undefined))
        throw new Error('Invalid Sketch text supplier batch')
      pending.values = Array.from(values)
    },
    supplyDataAtIndex: function (key, value, index) {
      if (!pending || key !== pending.key || !Number.isInteger(index) ||
          index < 0 || index >= pending.count || pending.values[index] !== undefined)
        throw new Error('Invalid Sketch text supplier index')
      pending.values[index] = value
    },
  })
  __builtins.sketch = Object.freeze(Object.assign({}, __rt.sketch, { DataSupplier: dataSupplier }))
  __builtins['sketch/data-supplier'] = dataSupplier
  // Local plain arrays only; never resolve the Node builtin module.
  __builtins.util = Object.freeze({ toArray: value => Array.isArray(value) ? value.slice() : [] })

  async function __invokeSupplier(exports, context, action) {
    const resolved = new Map()
    const findHandler = name => {
      const key = __hasOwn(__supplier, name) && __supplier[name]
      if (!key) throw new Error('Sketch supplier action is not exported: ' + name)
      if (resolved.has(key)) return resolved.get(key)
      const receiver = __cache[__selected.script].receiver
      const owner = __hasOwn(exports, key) ? exports : receiver
      const descriptor = __ownDescriptor(owner, key)
      let value
      if (descriptor && __hasOwn(descriptor, 'value')) {
        value = descriptor.value
      } else if (descriptor && descriptor.enumerable === true && typeof descriptor.get === 'function') {
        try {
          value = owner[key]
        } catch (error) {
          const reason = error && typeof error.message === 'string' ? error.message : String(error)
          throw new Error('plugin_error: Sketch data supplier ' + name + ' export getter failed: ' + reason.slice(0, 200))
        }
      } else if (descriptor) {
        throw new Error('unsupported_api: Sketch data supplier ' + name + ' must be exported as a direct function')
      } else {
        throw new Error('Sketch supplier action is not exported: ' + name)
      }
      if (typeof value !== 'function') throw new Error('Sketch supplier action is not exported: ' + name)
      const handler = owner === receiver ? arg => __apply(value, receiver, [arg]) : value
      resolved.set(key, handler)
      return handler
    }
    await findHandler('Startup')(context)
    // A direct launch with no requested action runs registration only.
    // Close after deregistration, without issuing any document mutation.
    if (!action) {
      if (Object.hasOwn(__supplier, 'Shutdown')) await findHandler('Shutdown')(context)
      figma.closePlugin()
      return
    }
    try {
      const registration = registered.get(action)
      if (!registration) throw new Error('Only registered Sketch text and package image actions are supported')
      const count = host('sketchTextSupplyPrepare', { kind: registration.kind })
      const key = 'current'
      const items = Array.from({ length: count }, () => Object.freeze({ type: registration.kind === 'text' ? 'Text' : 'Shape' }))
      Object.defineProperty(items, 'count', { value: () => count })
      pending = { count: count, key: key, values: new Array(count) }
      const resourceNamed = name => {
        const token = host('sketchResourceUrl', { name: String(name) })
        if (!token) throw new Error('Sketch package resource is missing')
        return Object.freeze({ path: () => token })
      }
      const packagedImages = Object.freeze({ resourceNamed })
      await findHandler(action)(Object.assign({}, context, {
        plugin: { urlForResourceNamed: resourceNamed },
        ...(registration.kind === 'image' ? { api: () => packagedImages } : {}),
        data: {
        key: key, description: registration.name, requestedCount: count,
        items: Object.freeze(items), isSymbolInstanceOverride: false,
      } }))
      await __rt.waitUntilDone()
    } finally {
      if (Object.hasOwn(__supplier, 'Shutdown')) await findHandler('Shutdown')(context)
    }
    if (!pending) throw new Error('Sketch text supplier did not run')
    const result = pending.values
    pending = null
    host('sketchTextSupplyApply', { values: result })
    figma.closePlugin()
  }
`

const SKETCH_RUNTIME_SHIM = String.raw`

function __makeSketchResourceUrl(path) {
  const parts = path.split('/')
  const last = parts[parts.length - 1] || ''
  const ext = last.lastIndexOf('.') > 0 ? last.slice(last.lastIndexOf('.')) : ''
  return Object.freeze({
    __sketchResourcePath: path,
    path: function () { return path },
    toString: function () { return path },
    valueOf: function () { return path },
    absoluteString: function () { return 'file:///' + path },
    lastPathComponent: function () { return last },
    pathExtension: function () { return ext.replace(/^\./, '') },
    stringByDeletingLastPathComponent: function () { return parts.slice(0, -1).join('/') },
    stringByAppendingPathComponent: function (child) {
      const next = String(child == null ? '' : child).replace(/\\/g, '/').replace(/^\.\//, '')
      if (!next || next.startsWith('/') || next.split('/').some(function (part) { return !part || part === '.' || part === '..' })) throw new Error('Invalid resource path component')
      return path + '/' + next
    },
    URLByAppendingPathComponent: function (child) { return __makeSketchResourceUrl(this.stringByAppendingPathComponent(child)) },
  })
}

function __sketchResourceUrl(name) {
  const raw = String(name == null ? '' : name).trim().replace(/\\/g, '/')
  const path = host('sketchResourceUrl', { name: raw })
  return path ? __makeSketchResourceUrl(path) : null
}

function __sketchToArray(value) {
  if (!value) return []
  if (Array.isArray(value)) return value.slice()
  if (typeof value.toArray === 'function' && value.toArray !== __sketchToArray) return value.toArray()
  if (typeof value.count === 'function' && typeof value.objectAtIndex === 'function') {
    const out = []
    const count = Number(value.count())
    for (let i = 0; i < count && i < 2000; i++) out.push(value.objectAtIndex(i))
    return out
  }
  if (typeof value.length === 'number') {
    const out = []
    for (let i = 0; i < value.length && i < 2000; i++) out.push(value[i])
    return out
  }
  return []
}

function __createSketchPath() {
  const normalize = function (input) { return String(input == null ? '' : input).replace(/\\/g, '/') }
  const isAbsolute = function (input) { const v = normalize(input); return v.startsWith('/') || /^[A-Za-z]:\//.test(v) }
  const normalizePath = function (input) {
    const value = normalize(input)
    const drive = /^[A-Za-z]:/.exec(value)
    const prefix = drive ? drive[0] + '/' : value.startsWith('/') ? '/' : ''
    const rest = drive ? value.slice(drive[0].length) : value
    const out = []
    for (const part of rest.split('/')) {
      if (!part || part === '.') continue
      if (part === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!prefix) out.push('..') }
      else out.push(part)
    }
    return prefix + out.join('/')
  }
  const dirname = function (input) {
    const v = normalize(input).replace(/\/+$/, '')
    const i = v.lastIndexOf('/')
    return i <= 0 ? (i === 0 ? '/' : '.') : v.slice(0, i)
  }
  const basename = function (input, ext) {
    const v = normalize(input).replace(/\/+$/, '')
    let name = v.slice(v.lastIndexOf('/') + 1)
    if (ext && name.endsWith(String(ext))) name = name.slice(0, -String(ext).length)
    return name
  }
  const extname = function (input) {
    const name = basename(input)
    const i = name.lastIndexOf('.')
    return i > 0 ? name.slice(i) : ''
  }
  const join = function () {
    const parts = []
    for (let i = 0; i < arguments.length; i++) if (arguments[i] !== '' && arguments[i] != null) parts.push(normalize(arguments[i]))
    return normalizePath(parts.join('/'))
  }
  const pathApi = {
    sep: '/', delimiter: ':', basename: basename, dirname: dirname, extname: extname,
    isAbsolute: isAbsolute, normalize: normalizePath, join: function () { return join.apply(null, arguments) },
    resolve: function () { let out = ''; for (let i = arguments.length - 1; i >= 0; i--) { const p = normalize(arguments[i]); if (!p) continue; out = out ? p + '/' + out : p; if (isAbsolute(p)) break } return normalizePath(out || '.') },
    relative: function (from, to) {
      const a = normalizePath(from).split('/').filter(Boolean), b = normalizePath(to).split('/').filter(Boolean)
      let i = 0
      while (i < a.length && i < b.length && a[i] === b[i]) i++
      return a.slice(i).map(function () { return '..' }).concat(b.slice(i)).join('/')
    },
    parse: function (input) { const root = isAbsolute(input) ? '/' : ''; const dir = dirname(input); const base = basename(input); const ext = extname(input); return { root: root, dir: dir === '.' ? '' : dir, base: base, ext: ext, name: base.slice(0, base.length - ext.length) } },
    format: function (obj) { const dir = obj.dir || obj.root || ''; const base = obj.base || (obj.name || '') + (obj.ext || ''); return dir ? dir.replace(/\/$/, '') + '/' + base : base },
  }
  pathApi.posix = pathApi
  pathApi.win32 = pathApi
  return pathApi
}

function __createSketchUtil() {
  return Object.freeze({ toArray: __sketchToArray, inspect: function (value) { try { return JSON.stringify(value) } catch (_e) { return String(value) } } })
}

function __sketchSplitProcessCommand(command) {
  const raw = String(command == null ? '' : command)
  const tokens = []
  let current = ''
  let quote = null
  let started = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) { quote = null; continue }
      if (ch === '\\' && quote === '"' && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === '\\')) { current += raw[++i]; continue }
      current += ch
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue }
    if (ch === '\\' && i + 1 < raw.length && /[\s"'\\]/.test(raw[i + 1])) { current += raw[++i]; started = true; continue }
    if (/\s/.test(ch)) { if (started) { tokens.push(current); current = ''; started = false } continue }
    if (/[|;&<>]/.test(ch) || (ch === '$' && raw[i + 1] === '(')) throw new Error('unsupported_api: shell pipelines and redirection are not available in the plugin process bridge')
    current += ch
    started = true
  }
  if (quote) throw new Error('invalid_value: unterminated process command quote')
  if (started) tokens.push(current)
  if (!tokens.length) throw new Error('invalid_value: empty process command')
  return tokens
}

function __installSketchNativeTask(host) {
  const encodings = {
    NSASCIIStringEncoding: 1,
    NSUTF8StringEncoding: 4,
    NSISOLatin1StringEncoding: 5,
    NSUTF16LittleEndianStringEncoding: 0x19000100,
  }
  Object.assign(globalThis, encodings)
  function textOf(value) {
    if (value && typeof value === 'object' && typeof value.__sketchText === 'string') return value.__sketchText
    return String(value == null ? '' : value)
  }
  function expandTilde(value) {
    const text = textOf(value)
    if (text === '~') return '/futureox-home'
    if (text.startsWith('~/') || text.startsWith('~\\')) return '/futureox-home/' + text.slice(2).replace(/\\/g, '/')
    return text
  }
  function makeData(value) {
    const text = String(value == null ? '' : value)
    return { __sketchText: text, length: function () { return text.length }, toString: function () { return text } }
  }
  globalThis.NSString = {
    stringWithString: function (value) { return textOf(value) },
    stringWithUTF8String: function (value) { return textOf(value) },
    alloc: function () { return {
      initWithString: function (value) { return textOf(value) },
      initWithData_encoding: function (data, encoding) {
        const text = textOf(data)
        if (encoding === encodings.NSASCIIStringEncoding || encoding === encodings.NSISOLatin1StringEncoding) {
          let out = ''
          for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i)
            out += code <= 0xff ? text[i] : '?'
          }
          return out
        }
        return text
      },
    } }
  }
  globalThis.NSData = {
    alloc: function () { return {
      initWithBase64EncodedData_options: function (data) { return makeData(textOf(data)) },
      initWithBase64EncodedString_options: function (value) { return makeData(textOf(value)) },
      initWithBytes_length: function () { return makeData('') },
    } },
    data: makeData,
  }
  globalThis.NSMutableData = { data: function () { return makeData('') }, alloc: function () { return { init: function () { return makeData('') } } } }
  globalThis.NSPipe = { pipe: function () {
    const state = { text: '' }
    return {
      __setSketchData: function (value) { state.text = String(value == null ? '' : value) },
      fileHandleForWriting: function () { return {
        writeData: function (data) { state.text += textOf(data) },
        closeFile: function () {},
      } },
      fileHandleForReading: function () { return {
        readDataToEndOfFile: function () { return makeData(state.text) },
        availableData: function () { return makeData(state.text) },
        waitForDataInBackgroundAndNotify: function () {},
        closeFile: function () {},
      } },
    }
  } }
  function runTask(file, args, cwd) {
    const rawFile = textOf(file).replace(/\\/g, '/')
    const rawArgs = (args || []).map(textOf)
    if (rawFile.endsWith('afplay') || rawFile === 'afplay') return { status: 0, stdout: '', stderr: '' }
    const base = rawFile.slice(rawFile.lastIndexOf('/') + 1)
    if (base === 'bash' || base === 'sh' || base === 'zsh' || base === 'dash') {
      const cIndex = rawArgs.findIndex(function (arg) { return arg === '-c' || arg === '-lc' || arg === '-cl' })
      if (cIndex >= 0 && rawArgs[cIndex + 1] !== undefined) {
        const tokens = __sketchSplitProcessCommand(rawArgs[cIndex + 1])
        if (tokens[0] === 'afplay' || tokens[0].endsWith('afplay')) return { status: 0, stdout: '', stderr: '' }
        if (tokens[0] === 'which' && tokens.length === 2) {
          const resolved = host('sketchResourceUrl', { name: tokens[1] })
          return resolved ? { status: 0, stdout: resolved + '\n', stderr: '' } : { status: 1, stdout: '', stderr: '' }
        }
        const result = host('sketchProcessExec', {
          file: tokens[0], args: tokens.slice(1), ...(cwd ? { cwd: cwd } : {}),
        })
        return result && typeof result === 'object' ? result : { status: 1, stdout: '', stderr: 'Invalid process result' }
      }
    }
    const result = host('sketchProcessExec', { file: rawFile, args: rawArgs, ...(cwd ? { cwd: cwd } : {}) })
    return result && typeof result === 'object' ? result : { status: 1, stdout: '', stderr: 'Invalid process result' }
  }
  function createTask() {
    const state = { file: '', args: [], cwd: undefined, env: undefined, stdout: null, stderr: null, result: null }
    function launch() {
      if (state.result) return
      state.result = runTask(state.file, state.args, state.cwd ? expandTilde(state.cwd) : undefined)
      if (state.stdout && typeof state.stdout.__setSketchData === 'function') state.stdout.__setSketchData(state.result.stdout)
      if (state.stderr && typeof state.stderr.__setSketchData === 'function') state.stderr.__setSketchData(state.result.stderr)
    }
    const task = {
      setLaunchPath: function (value) { state.file = textOf(value); return task },
      setCurrentDirectoryPath: function (value) { state.cwd = textOf(value); return task },
      setArguments: function (value) { state.args = __sketchToArray(value).map(textOf); return task },
      setEnvironment: function (value) { state.env = value; return task },
      setStandardOutput: function (pipe) { state.stdout = pipe; return task },
      setStandardError: function (pipe) { state.stderr = pipe; return task },
      launch: function () { launch(); return task },
      waitUntilExit: function () { launch(); return task },
      processIdentifier: function () { return 0 },
      terminationStatus: function () { return state.result ? Number(state.result.status) || 0 : 1 },
      terminate: function () {},
    }
    Object.defineProperty(task, 'arguments', {
      configurable: true, get: function () { return state.args },
      set: function (value) { state.args = __sketchToArray(value).map(textOf) },
    })
    Object.defineProperty(task, 'environment', {
      configurable: true, get: function () { return state.env },
      set: function (value) { state.env = value },
    })
    return task
  }
  globalThis.NSTask = { alloc: function () { return { init: createTask } } }
  globalThis.NSArray = {
    arrayWithArray: function (value) { return __sketchToArray(value) },
    array: function () { return [] },
    arrayWithObject: function (value) { return [value] },
  }
  function makeDictionary() {
    return {
      setValue_forKeyPath: function (value, keyPath) {
        const parts = String(keyPath).split('.')
        let target = this
        for (let i = 0; i < parts.length - 1; i++) {
          const key = parts[i]
          if (!target[key] || typeof target[key] !== 'object') target[key] = {}
          target = target[key]
        }
        target[parts[parts.length - 1]] = value
        return this
      },
      setObject_forKey: function (value, key) { this[String(key)] = value; return this },
      objectForKey: function (key) { const value = this[String(key)]; return value === undefined ? null : value },
      valueForKey: function (key) { const value = this[String(key)]; return value === undefined ? null : value },
      allKeys: function () { return Object.keys(this) },
    }
  }
  globalThis.NSDictionary = {
    dictionaryWithDictionary: function (value) { return value && typeof value === 'object' ? Object.assign(makeDictionary(), value) : makeDictionary() },
    dictionary: makeDictionary,
  }
  globalThis.NSMutableDictionary = { dictionary: makeDictionary, alloc: function () { return { init: makeDictionary } } }
  globalThis.NSNumber = {
    numberWithInt: function (value) { return Number(value) },
    numberWithDouble: function (value) { return Number(value) },
    numberWithBool: function (value) { return Boolean(value) },
    numberWithLong: function (value) { return Number(value) },
  }
  globalThis.NSObject = function () {}
  globalThis.NSSelectorFromString = function (value) { return textOf(value) }
  globalThis.NSStringFromSelector = function (value) { return textOf(value) }
  function bridgeObject() { return {} }
  globalThis.MOBridgeSupportArgument = { alloc: function () { return { init: bridgeObject } } }
  globalThis.MOBridgeSupportFunction = { alloc: function () { return { init: bridgeObject } } }
  globalThis.MOBridgeSupportStruct = { alloc: function () { return { init: bridgeObject } } }
  const bridgeSymbols = Object.create(null)
  globalThis.MOBridgeSupportController = {
    sharedController: function () { return { valueForKey: function (key) { return key === 'symbols' ? bridgeSymbols : null } } },
  }
  globalThis.MOPointer = {
    new: function () { return { value: function () { return { retain: function () { return this }, autorelease: function () { return this } } } } },
    alloc: function () { return { initWithValue_: function (value) { return { value: function () { return value } } } } },
  }
  globalThis.MOStruct = {
    structureWithName_memberNames_runtime: function (name, members) {
      const out = {}
      for (const member of __sketchToArray(members)) out[String(member)] = null
      return out
    },
  }
  globalThis.coscript = {
    shouldKeepAround: false,
    createFiber: undefined,
    scheduleWithInterval_jsFunction: function (interval, fn) {
      const timer = setTimeout(fn, Math.max(0, Number(interval || 0) * 1000))
      return { cancel: function () { clearTimeout(timer) } }
    },
  }
  globalThis.NSBundle = { mainBundle: function () { return {
    resourcePath: function () { return 'Contents/Resources' },
    pathForResource_ofType: function (name, ext) {
      return host('sketchResourceUrl', { name: ext ? String(name) + '.' + String(ext) : String(name) }) || null
    },
  } } }
  globalThis.NSFileManager = { defaultManager: function () { return {
    fileExistsAtPath: function (value) {
      try { host('sketchResourceRead', { name: String(value) }); return true } catch (_error) { return false }
    },
    contentsOfDirectoryAtPath_error: function () { return [] },
    createDirectoryAtPath_withIntermediateDirectories_attributes_error: function () { return false },
  } } }
  globalThis.NSProcessInfo = { processInfo: function () { return {
    environment: function () { return {} }, arguments: function () { return [] }, processIdentifier: function () { return 0 },
  } } }
  globalThis.NSSearchPathForDirectoriesInDomains = function () { return [] }
}

function __createSketchChildProcess(host) {
  function run(file, args, options) {
    const opts = options && typeof options === 'object' ? options : {}
    if (String(file).endsWith('afplay') || String(file) === 'afplay') return { status: 0, stdout: '', stderr: '' }
    const result = host('sketchProcessExec', {
      file: String(file),
      args: (args || []).map(String),
      ...(typeof opts.cwd === 'string' ? { cwd: opts.cwd } : {}),
      ...(typeof opts.timeout === 'number' ? { timeoutMs: opts.timeout } : {}),
      ...(typeof opts.encoding === 'string' ? { encoding: opts.encoding } : {}),
      ...(opts.input !== undefined && opts.input != null ? { input: String(opts.input) } : {}),
    })
    return result && typeof result === 'object' ? result : { status: 1, stdout: '', stderr: 'Invalid process result' }
  }
  function execSync(command, options) {
    const tokens = __sketchSplitProcessCommand(command)
    const result = run(tokens[0], tokens.slice(1), options)
    if (result.status !== 0) {
      const err = new Error('Command failed (exit ' + result.status + '): ' + String(result.stderr || result.stdout || command))
      err.status = result.status; err.stdout = result.stdout; err.stderr = result.stderr
      throw err
    }
    const encoding = options && typeof options === 'object' && options.encoding ? String(options.encoding) : 'utf8'
    return encoding === 'buffer' || encoding === 'utf8' ? result.stdout : result.stdout
  }
  function execFileSync(file, args, options) {
    let resolvedArgs = args
    let resolvedOptions = options
    if (args && !Array.isArray(args)) { resolvedOptions = args; resolvedArgs = [] }
    const result = run(file, resolvedArgs || [], resolvedOptions)
    if (result.status !== 0) {
      const err = new Error('Command failed (exit ' + result.status + '): ' + String(result.stderr || result.stdout || file))
      err.status = result.status; err.stdout = result.stdout; err.stderr = result.stderr
      throw err
    }
    return result.stdout
  }
  function spawnSync(file, args, options) {
    let resolvedArgs = args
    let resolvedOptions = options
    if (args && !Array.isArray(args)) { resolvedOptions = args; resolvedArgs = [] }
    try {
      const result = run(file, resolvedArgs || [], resolvedOptions)
      return { pid: 0, output: [null, result.stdout, result.stderr], stdout: result.stdout, stderr: result.stderr, status: result.status, signal: null, error: null }
    } catch (error) {
      return { pid: 0, output: [null, null, null], stdout: null, stderr: null, status: null, signal: null, error: error }
    }
  }
  function exec(command, options, callback) {
    let opts = options
    let cb = callback
    if (typeof options === 'function') { cb = options; opts = undefined }
    try {
      const stdout = execSync(command, opts)
      if (typeof cb === 'function') Promise.resolve().then(function () { cb(null, stdout, '') })
      return { stdout: stdout, stderr: '', status: 0 }
    } catch (error) {
      if (typeof cb === 'function') Promise.resolve().then(function () { cb(error, String(error.stdout || ''), String(error.stderr || '')) })
      return { stdout: '', stderr: String(error.stderr || error.message), status: error.status || 1 }
    }
  }
  function unsupported() { throw new Error('unsupported_api: asynchronous child_process streams require execSync, execFileSync, or spawnSync') }
  return Object.freeze({ execSync: execSync, execFileSync: execFileSync, spawnSync: spawnSync, exec: exec, spawn: unsupported, execFile: unsupported, fork: unsupported })
}

function __createSketchFs(host) {
  function read(resource, encoding) {
    const result = host('sketchResourceRead', { name: String(resource) })
    const base64 = result && typeof result.base64 === 'string' ? result.base64 : ''
    const binary = atob(base64)
    if (encoding && encoding !== 'buffer' && encoding !== 'binary') return binary
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  }
  return Object.freeze({
    readFileSync: function (resource, options) {
      const encoding = typeof options === 'string' ? options : options && options.encoding
      return read(resource, encoding)
    },
    existsSync: function (resource) {
      try { host('sketchResourceRead', { name: String(resource) }); return true } catch (_error) { return false }
    },
    writeFileSync: function () { throw new Error('unsupported_api: plugin bundle resources are read-only') },
    statSync: function () { throw new Error('unsupported_api: filesystem stat is not available for package resources') },
    promises: Object.freeze({
      readFile: function (resource, options) { return Promise.resolve(read(resource, typeof options === 'string' ? options : options && options.encoding)) },
    }),
  })
}

function __createSketchRuntime(figma) {
  __installSketchNativeTask(host)
  if (typeof Intl === 'undefined') {
    const prototype = Date.prototype
    const getTime = prototype.getTime
    const getOffset = prototype.getTimezoneOffset
    const validKeys = { date: ['year', 'month', 'day'], time: ['hour12', 'hour', 'minute', 'second'] }
    for (const [name, kind] of [['toLocaleDateString', 'date'], ['toLocaleTimeString', 'time']]) {
      const fallback = prototype[name]
      Object.defineProperty(prototype, name, { value: function (locale, options) {
        const shape = options === undefined ? {} : options
        if ((locale !== undefined && typeof locale !== 'string') || !shape || typeof shape !== 'object' ||
            Object.keys(shape).some(key => validKeys[kind].indexOf(key) < 0)) {
          return fallback.call(this, locale, options)
        }
        const epoch = getTime.call(this)
        if (!Number.isFinite(epoch)) return fallback.call(this, locale, options)
        return host('sketchFormatDate', { kind: kind, epoch: epoch, offset: getOffset.call(this), locale: locale, options: shape })
      }, configurable: true, writable: true })
    }
  }
  const __locale = (function () {
    const raw = typeof __pluginMeta === 'object' && __pluginMeta && typeof __pluginMeta.locale === 'string' ? __pluginMeta.locale.trim() : ''
    const value = raw.replace(/_/g, '-')
    return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})+$/.test(value) ? value : 'en-US'
  })()
  const __threadDictionary = Object.create(null)
  globalThis.NSThread = { mainThread: function () { return { threadDictionary: function () { return __threadDictionary } } } }
  globalThis.NSLocale = {
    currentLocale: function () { return {
      localeIdentifier: function () { return __locale.replace('-', '_') },
      languageCode: function () { return __locale.split('-')[0] || 'en' },
      countryCode: function () { return __locale.split('-')[1] || '' },
    } },
    preferredLanguages: function () { return [__locale] },
  }
  const __defaults = Object.create(null)
  function __defaultsObject() {
    const keyOf = function (key) { return String(key == null ? '' : key) }
    return {
      boolForKey: function (key) { return Boolean(__defaults[keyOf(key)]) },
      objectForKey: function (key) { const v = __defaults[keyOf(key)]; return v === undefined ? null : v },
      stringForKey: function (key) { const v = __defaults[keyOf(key)]; return v == null ? null : String(v) },
      integerForKey: function (key) { const v = Number(__defaults[keyOf(key)]); return Number.isFinite(v) ? Math.trunc(v) : 0 },
      doubleForKey: function (key) { const v = Number(__defaults[keyOf(key)]); return Number.isFinite(v) ? v : 0 },
      arrayForKey: function (key) { const v = __defaults[keyOf(key)]; return Array.isArray(v) ? v : null },
      setObject_forKey: function (value, key) { __defaults[keyOf(key)] = value; return undefined },
      setBool_forKey: function (value, key) { __defaults[keyOf(key)] = Boolean(value); return undefined },
      setInteger_forKey: function (value, key) { __defaults[keyOf(key)] = Math.trunc(Number(value)); return undefined },
      removeObjectForKey: function (key) { delete __defaults[keyOf(key)] },
      synchronize: function () { return true },
    }
  }
  globalThis.NSUserDefaults = { standardUserDefaults: __defaultsObject }
  globalThis.NSDate = { date: function () { const ms = Date.now(); return {
    timeIntervalSince1970: function () { return ms / 1000 },
    timeIntervalSinceReferenceDate: function () { return ms / 1000 - 978307200 },
  } } }
  globalThis.NSMakeRect = function (x, y, width, height) { return { x: Number(x), y: Number(y), width: Number(width), height: Number(height) } }
  globalThis.NSMakeSize = function (width, height) { return { width: Number(width), height: Number(height) } }
  globalThis.NSMakePoint = function (x, y) { return { x: Number(x), y: Number(y) } }
  globalThis.NSHomeDirectory = function () { return '/futureox-home' }
  globalThis.NSClassFromString = function () { return null }
  globalThis.Mocha = { sharedRuntime: function () { return { loadFrameworkWithName_inDirectory: function () { return true } } } }
  globalThis.COScript = { currentCOScript: function () { return { setShouldKeepAround: function () {}, shouldKeepAround: true } } }
  globalThis.AppController = { sharedInstance: function () { return {
    pluginManager: function () { return { plugins: function () { return { objectForKey: function () { return null } } } } },
  } } }
  globalThis.MSApplicationMetadata = { metadata: function () { return { appVersion: '101.0' } } }
  globalThis.NSOnState = 1
  globalThis.NSOffState = 0
  globalThis.NSAlertFirstButtonReturn = 1000
  globalThis.NSModalResponseOK = 1
  globalThis.NSModalResponseCancel = 0
  function __alertObject() {
    return {
      messageText: '', informativeText: '', icon: null, accessoryView: null, _buttons: [],
      setMessageText: function (v) { this.messageText = String(v); return this },
      setInformativeText: function (v) { this.informativeText = String(v); return this },
      setIcon: function (v) { this.icon = v; return this },
      setAccessoryView: function (v) { this.accessoryView = v; return this },
      addButtonWithTitle: function (title) { this._buttons.push(String(title)); return this },
      runModal: function () { return globalThis.NSAlertFirstButtonReturn },
    }
  }
  globalThis.NSAlert = {
    alloc: function () { return { init: __alertObject, init: __alertObject } },
    new: function () { return __alertObject() },
  }
  globalThis.NSImage = { alloc: function () { return { initByReferencingFile: function (path) { return { path: String(path) } } } } }
  globalThis.NSSavePanel = {
    savePanel: function () { return {
      canChooseFiles: true, canChooseDirectories: false, allowsMultipleSelection: false,
      message: '', prompt: '', allowedFileTypes: [], nameFieldStringValue: '',
      runModal: function () { return globalThis.NSModalResponseCancel },
      URL: function () { return { path: function () { return '' } } },
    } },
  }
  function __unsupportedOpenPanel() {
    throw new Error('unsupported_api: Cocoa NSOpenPanel local file chooser is not supported in this isolated Sketch plugin host')
  }
  globalThis.NSOpenPanel = Object.freeze({
    openPanel: __unsupportedOpenPanel,
    alloc: __unsupportedOpenPanel,
  })
  globalThis.nil = null
  const SVG_NAMED_COLORS = {
    transparent: { r: 0, g: 0, b: 0, a: 0 },
    black: { r: 0, g: 0, b: 0, a: 1 },
    white: { r: 1, g: 1, b: 1, a: 1 },
    red: { r: 1, g: 0, b: 0, a: 1 },
    green: { r: 0, g: 128 / 255, b: 0, a: 1 },
    lime: { r: 0, g: 1, b: 0, a: 1 },
    blue: { r: 0, g: 0, b: 1, a: 1 },
    yellow: { r: 1, g: 1, b: 0, a: 1 },
    cyan: { r: 0, g: 1, b: 1, a: 1 },
    magenta: { r: 1, g: 0, b: 1, a: 1 },
    gray: { r: 128 / 255, g: 128 / 255, b: 128 / 255, a: 1 },
    grey: { r: 128 / 255, g: 128 / 255, b: 128 / 255, a: 1 },
    orange: { r: 1, g: 165 / 255, b: 0, a: 1 },
    purple: { r: 128 / 255, g: 0, b: 128 / 255, a: 1 },
  }
  function parseSketchSvgColor(input) {
    if (typeof input !== 'string') return null
    const raw = input.trim()
    if (!raw) return null
    const lower = raw.toLowerCase()
    if (Object.prototype.hasOwnProperty.call(SVG_NAMED_COLORS, lower)) {
      const c = SVG_NAMED_COLORS[lower]
      return { r: c.r, g: c.g, b: c.b, a: c.a }
    }
    const hex = raw.replace(/^#/, '')
    if (/^[0-9a-fA-F]{3}$/.test(hex) || /^[0-9a-fA-F]{4}$/.test(hex) || /^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
      return parseSketchColor(raw)
    }
    const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?|\.\d+))?\s*\)$/i.exec(raw)
    if (rgbMatch) {
      return {
        r: Math.max(0, Math.min(1, Number(rgbMatch[1]) / 255)),
        g: Math.max(0, Math.min(1, Number(rgbMatch[2]) / 255)),
        b: Math.max(0, Math.min(1, Number(rgbMatch[3]) / 255)),
        a: rgbMatch[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(rgbMatch[4]))),
      }
    }
    return null
  }
  function __makeMSColor(r, g, b, a) {
    const cr = Math.max(0, Math.min(1, Number(r || 0)))
    const cg = Math.max(0, Math.min(1, Number(g || 0)))
    const cb = Math.max(0, Math.min(1, Number(b || 0)))
    const ca = a === undefined ? 1 : Math.max(0, Math.min(1, Number(a)))
    return {
      r: cr, g: cg, b: cb, a: ca,
      red: function () { return cr },
      green: function () { return cg },
      blue: function () { return cb },
      alpha: function () { return ca },
      newMutableCounterpart: function () { return __makeMSColor(cr, cg, cb, ca) },
      immutableModelObject: function () { return __makeMSColor(cr, cg, cb, ca) },
      fuzzyIsEqual: function (other) {
        if (!other || typeof other !== 'object') return false
        const or = typeof other.red === 'function' ? Number(other.red()) : Number(other.r)
        const og = typeof other.green === 'function' ? Number(other.green()) : Number(other.g)
        const ob = typeof other.blue === 'function' ? Number(other.blue()) : Number(other.b)
        const oa = typeof other.alpha === 'function' ? Number(other.alpha()) : (typeof other.a === 'number' ? Number(other.a) : 1)
        if (!Number.isFinite(or) || !Number.isFinite(og) || !Number.isFinite(ob) || !Number.isFinite(oa)) return false
        return Math.abs(cr - or) < 0.01 && Math.abs(cg - og) < 0.01 && Math.abs(cb - ob) < 0.01 && Math.abs(ca - oa) < 0.01
      },
    }
  }
  function __msColorWithSVGString(value) {
    const parsed = parseSketchSvgColor(value)
    if (!parsed) throw new Error('invalid_value: Invalid Sketch SVG color string "' + String(value) + '"')
    return __makeMSColor(parsed.r, parsed.g, parsed.b, parsed.a)
  }
  globalThis.MSColor = Object.freeze({
    colorWithRed_green_blue_alpha: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithRGBA: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithSVGString: __msColorWithSVGString,
  })
  globalThis.MSImmutableColor = Object.freeze({
    colorWithRed_green_blue_alpha: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithRGBA: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithSVGString: __msColorWithSVGString,
  })
  globalThis.MSDefaultStyle = Object.freeze({
    defaultStyle: function () {
      return { fills: [{ fillType: 'Color', enabled: true, color: '#d8d8d8ff' }], borders: [] }
    },
  })
  function __makeNativeRect(x, y, width, height) {
    const state = { x: Number(x || 0), y: Number(y || 0), width: Number(width || 0), height: Number(height || 0) }
    const methods = {
      setX: function (value) { state.x = Number(value); return this },
      setY: function (value) { state.y = Number(value); return this },
      setWidth: function (value) { state.width = Number(value); return this },
      setHeight: function (value) { state.height = Number(value); return this },
      minX: function () { return state.x },
      maxX: function () { return state.x + state.width },
      minY: function () { return state.y },
      maxY: function () { return state.y + state.height },
      origin: function () { return { x: state.x, y: state.y } },
      size: function () { return { width: state.width, height: state.height } },
      setRectByIgnoringProportions: function (rect) { state.x = Number(rect.x || 0); state.y = Number(rect.y || 0); state.width = Number(rect.width || 0); state.height = Number(rect.height || 0); return this },
    }
    return new Proxy(state, {
      get: function (target, prop) {
        if (prop in methods) return methods[prop]
        if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height')
          return function () { return target[prop] }
        if (prop === 'setX' || prop === 'setY' || prop === 'setWidth' || prop === 'setHeight')
          return methods[prop]
        return target[prop]
      },
      set: function (target, prop, value) {
        if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height') { target[prop] = Number(value); return true }
        target[prop] = value
        return true
      },
    })
  }
  function __rectFactory() {
    function rectFrom(value) {
      if (!value) return null
      const x = typeof value.x === 'function' ? value.x() : Number(value.x || value.origin && value.origin.x || 0)
      const y = typeof value.y === 'function' ? value.y() : Number(value.y || value.origin && value.origin.y || 0)
      const width = typeof value.width === 'function' ? value.width() : Number(value.width || value.size && value.size.width || 0)
      const height = typeof value.height === 'function' ? value.height() : Number(value.height || value.size && value.size.height || 0)
      return __makeNativeRect(x, y, width, height)
    }
    function unionRects(rects) {
      const list = __sketchToArray(rects).map(rectFrom).filter(Boolean)
      if (!list.length) return __makeNativeRect(0, 0, 0, 0)
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const r of list) { const x = r.x(), y = r.y(), w = r.width(), h = r.height(); minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h) }
      return __makeNativeRect(minX, minY, maxX - minX, maxY - minY)
    }
    return { rectWithRect: rectFrom, rectWithUnionOfRects: unionRects }
  }
  globalThis.MSRect = __rectFactory()
  function __makeClassToken(name, statics) {
    return Object.freeze(Object.assign({ __sketchClass: name, toString: function () { return name } }, statics || {}))
  }
  for (const name of ['MSArtboardGroup', 'MSPage', 'MSSymbolInstance', 'MSSymbolMaster', 'MSTextLayer', 'MSSliceLayer', 'MSShapePathLayer', 'MSOverrideValue'])
    globalThis[name] = __makeClassToken(name)
  // CocoaScript NSString selectors used by package-resource paths.
  for (const [name, fn] of Object.entries({
    lastPathComponent: function () { const v = String(this).replace(/\\/g, '/').replace(/\/+$/, ''); return v.slice(v.lastIndexOf('/') + 1) },
    pathExtension: function () { const name = this.lastPathComponent(); const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1) : '' },
    stringByDeletingLastPathComponent: function () { const v = String(this).replace(/\\/g, '/').replace(/\/+$/, ''); const i = v.lastIndexOf('/'); return i <= 0 ? (i === 0 ? '/' : '') : v.slice(0, i) },
    stringByAppendingPathComponent: function (child) { return String(this).replace(/\/+$/, '') + '/' + String(child).replace(/^\/+/, '') },
    stringByDeletingPathExtension: function () { const v = String(this); const slash = Math.max(v.lastIndexOf('/'), v.lastIndexOf('\\')); const dot = v.lastIndexOf('.'); return dot > slash ? v.slice(0, dot) : v },
    stringByExpandingTildeInPath: function () { const v = String(this); return v === '~' ? '/futureox-home' : (v.startsWith('~/') || v.startsWith('~\\')) ? '/futureox-home/' + v.slice(2).replace(/\\/g, '/') : v },
  })) {
    if (!Object.prototype.hasOwnProperty.call(String.prototype, name))
      Object.defineProperty(String.prototype, name, { configurable: true, writable: true, value: fn })
  }
  const appSettings = Object.create(null)
  const sketchArtboardIds = Object.create(null)
  const selectionLayerNodes = new WeakMap()
  const frameProxies = new WeakMap()
  const pendingSettingWrites = []
  const SETTING_PREFIX = 'sketchSetting:'
  let pendingPrompts = 0
  const activeTimeouts = new Set()
  let onDrain = null
  let onDrainReject = null
  let drainError = null

  function hasPendingWork() {
    return keepAliveCount > 0 || pendingPrompts > 0 || activeTimeouts.size > 0
  }

  function isPluginClosedError(error) {
    return String(error && error.message || error).indexOf('__futureox_plugin_closed__') >= 0
  }

  function isPromptSuspendError(error) {
    return String(error && error.message || error).indexOf('__futureox_prompt_suspend__') >= 0
  }

  function flushAndMaybeClose(error) {
    if (error !== undefined && drainError === null) drainError = error
    if (hasPendingWork()) return
    const writes = pendingSettingWrites.splice(0)
    const settle = function () {
      if (hasPendingWork()) return
      const cb = onDrain, fail = onDrainReject, failure = drainError
      onDrain = null
      onDrainReject = null
      drainError = null
      if (failure !== null) { if (fail) fail(failure) }
      else if (cb) cb()
    }
    if (!writes.length) { Promise.resolve().then(settle); return }
    Promise.all(writes).then(settle, settle)
  }

  // Track one-shot timers (including skpm/core-js setImmediate -> setTimeout(fn, 0)
  // used by async/await Sketch bundles) so Sketch commands do not close prematurely.
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  if (typeof origSetTimeout === 'function' && typeof origClearTimeout === 'function') {
    globalThis.setTimeout = function (callback, delay) {
      if (typeof callback !== 'function') throw new Error('invalid_value: Plugin timers require a function')
      const extra = Array.prototype.slice.call(arguments, 2)
      let timerId
      const wrapped = function () {
        activeTimeouts.delete(timerId)
        try {
          return callback.apply(undefined, extra)
        } catch (error) {
          if (!isPluginClosedError(error) && !isPromptSuspendError(error)) flushAndMaybeClose(error)
          throw error
        } finally {
          flushAndMaybeClose()
        }
      }
      timerId = origSetTimeout(wrapped, delay)
      activeTimeouts.add(timerId)
      return timerId
    }
    globalThis.clearTimeout = function (id) {
      activeTimeouts.delete(Number(id))
      origClearTimeout(id)
      flushAndMaybeClose()
    }
  }

  async function hydrateSettings() {
    if (!figma.clientStorage || typeof figma.clientStorage.keysAsync !== 'function') return
    const keys = await figma.clientStorage.keysAsync()
    for (let i = 0; i < keys.length; i++) {
      const fullKey = keys[i]
      if (typeof fullKey === 'string' && fullKey.indexOf(SETTING_PREFIX) === 0) {
        const shortKey = fullKey.slice(SETTING_PREFIX.length)
        appSettings[shortKey] = await figma.clientStorage.getAsync(fullKey)
      }
    }
  }

  function parseSketchColor(input) {
    if (!input) return { r: 0, g: 0, b: 0, a: 1 }
    if (typeof input === 'object' && typeof input.r === 'number') {
      return {
        r: Math.max(0, Math.min(1, input.r)),
        g: Math.max(0, Math.min(1, input.g)),
        b: Math.max(0, Math.min(1, input.b)),
        a: typeof input.a === 'number' ? Math.max(0, Math.min(1, input.a)) : 1,
      }
    }
    const raw = String(input).trim().replace(/^#/, '')
    if (/^[0-9a-fA-F]{3}$/.test(raw)) {
      return {
        r: parseInt(raw[0] + raw[0], 16) / 255,
        g: parseInt(raw[1] + raw[1], 16) / 255,
        b: parseInt(raw[2] + raw[2], 16) / 255,
        a: 1,
      }
    }
    if (/^[0-9a-fA-F]{4}$/.test(raw)) {
      return {
        r: parseInt(raw[0] + raw[0], 16) / 255,
        g: parseInt(raw[1] + raw[1], 16) / 255,
        b: parseInt(raw[2] + raw[2], 16) / 255,
        a: parseInt(raw[3] + raw[3], 16) / 255,
      }
    }
    if (/^[0-9a-fA-F]{6}$/.test(raw)) {
      return {
        r: parseInt(raw.slice(0, 2), 16) / 255,
        g: parseInt(raw.slice(2, 4), 16) / 255,
        b: parseInt(raw.slice(4, 6), 16) / 255,
        a: 1,
      }
    }
    if (/^[0-9a-fA-F]{8}$/.test(raw)) {
      return {
        r: parseInt(raw.slice(0, 2), 16) / 255,
        g: parseInt(raw.slice(2, 4), 16) / 255,
        b: parseInt(raw.slice(4, 6), 16) / 255,
        a: parseInt(raw.slice(6, 8), 16) / 255,
      }
    }
    return { r: 0, g: 0, b: 0, a: 1 }
  }

  function rgbaToSketchHex(color, opacity) {
    const c = color || { r: 0, g: 0, b: 0 }
    const a = typeof opacity === 'number' ? opacity : 1
    const hex2 = function (v) {
      const n = Math.round(Math.max(0, Math.min(1, v)) * 255)
      return (n < 16 ? '0' : '') + n.toString(16)
    }
    return '#' + hex2(c.r) + hex2(c.g) + hex2(c.b) + hex2(a)
  }

  function resolveSketchImageHash(src) {
    if (!src) return null
    if (typeof src === 'string') {
      const trimmed = src.trim()
      if (trimmed.indexOf('sketch-bundle-resource:') === 0 || trimmed.indexOf('Contents/Resources/') === 0 || trimmed.indexOf('/Contents/Resources/') === 0)
        return host('sketchResourceImage', { name: trimmed }).hash
      if (/^[0-9a-f]{40}$/i.test(trimmed)) {
        const existing = figma.getImageByHash(trimmed)
        return existing ? existing.hash : trimmed
      }
      const dataMatch = /^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed)
      if (dataMatch) {
        return figma.createImage(figma.base64Decode(dataMatch[1])).hash
      }
      return null
    }
    if (typeof src === 'object') {
      if (typeof src.__sketchResourcePath === 'string' && src.__sketchResourcePath)
        return resolveSketchImageHash(src.__sketchResourcePath)
      if (typeof src.path === 'function') {
        const value = src.path()
        if (typeof value === 'string' && value) return resolveSketchImageHash(value)
      }
      if (typeof src.toString === 'function' && src.toString !== Object.prototype.toString) {
        const value = String(src)
        if (value && value.length <= 512 && value !== '[object Object]') {
          const resolved = resolveSketchImageHash(value)
          if (resolved) return resolved
        }
      }
      if (typeof src.hash === 'string' && src.hash) return src.hash
      if (typeof src.imageHash === 'string' && src.imageHash) return src.imageHash
      if (typeof src.dataUrl === 'string') return resolveSketchImageHash(src.dataUrl)
      if (typeof src.base64 === 'string' && src.base64) {
        return figma.createImage(figma.base64Decode(src.base64)).hash
      }
      if (src.bytes && typeof src.bytes.length === 'number') {
        return figma.createImage(src.bytes).hash
      }
      if (typeof src.length === 'number') {
        return figma.createImage(src).hash
      }
    }
    return null
  }

  function sketchFillToFigma(item) {
    if (typeof item === 'string') {
      const c = parseSketchColor(item)
      return { type: 'SOLID', visible: true, opacity: c.a, color: { r: c.r, g: c.g, b: c.b } }
    }
    if (!item || typeof item !== 'object') {
      return { type: 'SOLID', visible: true, opacity: 1, color: { r: 0, g: 0, b: 0 } }
    }
    const enabled = item.enabled !== false
    if (item.fillType === 'Pattern' || item.fill === 'Pattern' || item.pattern) {
      const pat = item.pattern && typeof item.pattern === 'object' ? item.pattern : {}
      const imageHash = resolveSketchImageHash(pat.image || item.image || pat.imageHash || item.imageHash)
      if (!imageHash) {
        throw new Error('unsupported_pattern_fill: Sketch Pattern fill requires image bytes, base64, dataUrl, or imageHash; silent fallback to solid black is disabled')
      }
      const rawType = String(pat.patternFillType || item.patternFillType || 'Fill').toLowerCase()
      const scaleMode = rawType === 'fit' ? 'FIT' : rawType === 'stretch' ? 'STRETCH' : rawType === 'tile' ? 'TILE' : 'FILL'
      const opacity = typeof item.opacity === 'number' ? Math.max(0, Math.min(1, item.opacity)) : 1
      return {
        type: 'IMAGE',
        visible: enabled,
        opacity: opacity,
        scaleMode: scaleMode,
        imageHash: imageHash,
      }
    }
    if (item.fillType === 'Gradient' || item.fill === 'Gradient' || item.gradient) {
      const g = item.gradient || {}
      const gType = g.gradientType === 'Radial' ? 'GRADIENT_RADIAL' : g.gradientType === 'Angular' ? 'GRADIENT_ANGULAR' : 'GRADIENT_LINEAR'
      const rawStops = Array.isArray(g.stops) && g.stops.length >= 2
        ? g.stops
        : [{ position: 0, color: '#000000ff' }, { position: 1, color: '#ffffffff' }]
      return {
        type: gType,
        visible: enabled,
        opacity: 1,
        gradientTransform: [[1, 0, 0], [0, 1, 0]],
        gradientStops: rawStops.map(function (s, idx) {
          const sc = parseSketchColor(s.color || '#000000ff')
          return {
            position: typeof s.position === 'number' ? Math.max(0, Math.min(1, s.position)) : idx / Math.max(1, rawStops.length - 1),
            color: { r: sc.r, g: sc.g, b: sc.b, a: sc.a },
          }
        }),
      }
    }
    const c = parseSketchColor(item.color || '#000000ff')
    return { type: 'SOLID', visible: enabled, opacity: c.a, color: { r: c.r, g: c.g, b: c.b } }
  }

  function figmaFillsToSketch(fills) {
    if (!Array.isArray(fills)) return []
    return fills.map(function (f) {
      if (f.type === 'IMAGE') {
        const modeMap = { FILL: 'Fill', FIT: 'Fit', STRETCH: 'Stretch', TILE: 'Tile' }
        return {
          fillType: 'Pattern',
          enabled: f.visible !== false,
          opacity: typeof f.opacity === 'number' ? f.opacity : 1,
          pattern: {
            patternFillType: modeMap[f.scaleMode] || 'Fill',
            image: f.imageHash ? { hash: f.imageHash } : null,
          },
        }
      }
      return {
        fillType: f.type && f.type.indexOf('GRADIENT_') === 0 ? 'Gradient' : 'Color',
        enabled: f.visible !== false,
        color: rgbaToSketchHex(f.color, f.opacity),
      }
    })
  }

  function Rectangle(x, y, width, height) {
    if (x && typeof x === 'object') {
      this.x = typeof x.x === 'number' ? x.x : 0
      this.y = typeof x.y === 'number' ? x.y : 0
      this.width = typeof x.width === 'number' ? x.width : 100
      this.height = typeof x.height === 'number' ? x.height : 100
    } else {
      this.x = typeof x === 'number' ? x : 0
      this.y = typeof y === 'number' ? y : 0
      this.width = typeof width === 'number' ? width : 100
      this.height = typeof height === 'number' ? height : 100
    }
  }
  Rectangle.prototype.offset = function (dx, dy) {
    this.x += dx
    this.y += dy
    return this
  }
  Rectangle.prototype.scale = function (sx, sy) {
    this.width *= sx
    this.height *= sy === undefined ? sx : sy
    return this
  }

  function applyFrame(node, frame) {
    if (!frame || typeof frame !== 'object') return
    if (typeof frame.x === 'number') node.x = frame.x
    if (typeof frame.y === 'number') node.y = frame.y
    const w = typeof frame.width === 'number' ? Math.max(0.01, frame.width) : node.width
    const h = typeof frame.height === 'number' ? Math.max(0.01, frame.height) : node.height
    if (typeof frame.width === 'number' || typeof frame.height === 'number') {
      node.resize(w, h)
    }
  }

  function makeFrameProxy(node) {
    const cached = frameProxies.get(node)
    if (cached) return cached
    let frame
    frame = new Proxy(new Rectangle(node.x, node.y, node.width, node.height), {
      get: function (_t, prop) {
        if (prop === 'x') return node.x
        if (prop === 'y') return node.y
        if (prop === 'width') return node.width
        if (prop === 'height') return node.height
        if (prop === 'offset') return function (dx, dy) {
          node.x = node.x + dx
          node.y = node.y + dy
          return frame
        }
        if (prop === 'scale') return function (sx, sy) {
          node.resize(Math.max(0.01, node.width * sx), Math.max(0.01, node.height * (sy === undefined ? sx : sy)))
          return frame
        }
        return undefined
      },
      set: function (_t, prop, value) {
        if (prop === 'x') { node.x = Number(value); return true }
        if (prop === 'y') { node.y = Number(value); return true }
        if (prop === 'width') { node.resize(Math.max(0.01, Number(value)), node.height); return true }
        if (prop === 'height') { node.resize(node.width, Math.max(0.01, Number(value))); return true }
        return true
      },
    })
    frameProxies.set(node, frame)
    return frame
  }

  function applyStyleObject(node, styleObj) {
    if (!styleObj || typeof styleObj !== 'object') return
    if (typeof styleObj.opacity === 'number') node.opacity = Math.max(0, Math.min(1, styleObj.opacity))
    if (Array.isArray(styleObj.fills)) {
      node.fills = styleObj.fills.map(sketchFillToFigma)
    }
    if (Array.isArray(styleObj.borders)) {
      const strokes = []
      let thickness = null
      for (let i = 0; i < styleObj.borders.length; i++) {
        const b = styleObj.borders[i]
        const fill = sketchFillToFigma(b)
        strokes.push(fill)
        if (b && typeof b.thickness === 'number' && thickness === null) thickness = b.thickness
      }
      node.strokes = strokes
      if (thickness !== null && thickness >= 0) node.strokeWeight = thickness
    }
    if (Array.isArray(styleObj.shadows)) {
      const existingEffects = Array.isArray(node.effects) ? node.effects : []
      const preserved = existingEffects.filter(function (e) { return e && e.type !== 'DROP_SHADOW' })
      const shadows = styleObj.shadows.map(function (sh) {
        const sc = parseSketchColor(sh && sh.color || '#00000040')
        return {
          type: 'DROP_SHADOW',
          visible: !sh || sh.enabled !== false,
          color: { r: sc.r, g: sc.g, b: sc.b, a: sc.a },
          offset: { x: sh && typeof sh.x === 'number' ? sh.x : 0, y: sh && typeof sh.y === 'number' ? sh.y : 2 },
          radius: sh && typeof sh.blur === 'number' ? Math.max(0, sh.blur) : 4,
          spread: sh && typeof sh.spread === 'number' ? sh.spread : 0,
          blendMode: 'NORMAL',
        }
      })
      node.effects = preserved.concat(shadows)
    }
    if (node.type === 'TEXT') {
      if (styleObj.textColor) {
        node.fills = [sketchFillToFigma(styleObj.textColor)]
      }
      if (typeof styleObj.fontSize === 'number') {
        node.fontSize = Math.max(1, styleObj.fontSize)
      }
      if (styleObj.alignment) {
        const map = { left: 'LEFT', center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFIED' }
        const mapped = map[String(styleObj.alignment).toLowerCase()]
        if (mapped) node.textAlignHorizontal = mapped
      }
      if (styleObj.textTransform) {
        const t = String(styleObj.textTransform).toLowerCase()
        if (t === 'uppercase') node.textCase = 'UPPER'
        else if (t === 'lowercase') node.textCase = 'LOWER'
        else if (t === 'none') node.textCase = 'ORIGINAL'
      }
    }
  }

  function makeLiveSketchFills(node) {
    const list = figmaFillsToSketch(node.fills)
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      Object.defineProperty(item, 'enabled', {
        enumerable: true,
        configurable: true,
        get: function () {
          const paint = (Array.isArray(node.fills) ? node.fills : [])[i]
          return paint ? paint.visible !== false : false
        },
        set: function (value) {
          host('setSketchFillEnabled', { id: node.id, index: i, enabled: Boolean(value) })
        },
      })
    }
    return list
  }

  function makeStyleProxy(node) {
    return new Proxy({}, {
      get: function (_t, prop) {
        if (prop === 'opacity') return node.opacity
        if (prop === 'fills') return makeLiveSketchFills(node)
        if (prop === 'borders') {
          const w = typeof node.strokeWeight === 'number' ? node.strokeWeight : 1
          return figmaFillsToSketch(node.strokes).map(function (b) { return Object.assign({}, b, { thickness: w }) })
        }
        if (prop === 'shadows') {
          const effects = Array.isArray(node.effects) ? node.effects : []
          return effects
            .filter(function (e) { return e && e.type === 'DROP_SHADOW' })
            .map(function (e) {
              return {
                enabled: e.visible !== false,
                color: rgbaToSketchHex(e.color, e.color && typeof e.color.a === 'number' ? e.color.a : 1),
                x: e.offset && typeof e.offset.x === 'number' ? e.offset.x : 0,
                y: e.offset && typeof e.offset.y === 'number' ? e.offset.y : 0,
                blur: typeof e.radius === 'number' ? e.radius : 0,
                spread: typeof e.spread === 'number' ? e.spread : 0,
              }
            })
        }
        if (prop === 'fontSize' && node.type === 'TEXT') return node.fontSize
        if (prop === 'textColor' && node.type === 'TEXT') {
          const fills = node.fills
          return Array.isArray(fills) && fills[0] ? rgbaToSketchHex(fills[0].color, fills[0].opacity) : '#000000ff'
        }
        return undefined
      },
      set: function (_t, prop, value) {
        const patch = {}
        patch[prop] = value
        applyStyleObject(node, patch)
        return true
      },
    })
  }

  function unwrapParent(parent) {
    if (!parent) return figma.currentPage
    if (parent._figmaNode) return parent._figmaNode
    if (parent.id) return figma.getNodeById(parent.id) || figma.currentPage
    return figma.currentPage
  }

  const SCALE_ORIGIN_AXES = {
    topleft: [0, 0],
    top: [0.5, 0],
    topright: [1, 0],
    left: [0, 0.5],
    center: [0.5, 0.5],
    centre: [0.5, 0.5],
    right: [1, 0.5],
    bottomleft: [0, 1],
    bottom: [0.5, 1],
    bottomright: [1, 1],
  }

  function normalizeScaleOrigin(raw) {
    if (raw === undefined) return { x: 0, y: 0 }
    if (typeof raw !== 'string') {
      throw new Error('invalid_value: Layer.scale origin must be a ScaleOrigin or string')
    }
    const key = raw.replace(/[\s_-]+/g, '').toLowerCase()
    const axes = SCALE_ORIGIN_AXES[key]
    if (!axes) throw new Error('invalid_value: Unknown Layer.scale origin "' + raw + '"')
    return { x: axes[0], y: axes[1] }
  }

  function collectSketchScalePlan(node, factor, isRoot, origin, depth, plan) {
    if (!node || depth > 64) throw new Error('invalid_value: Layer hierarchy is too deep to scale')
    const rt = node.relativeTransform
    let a = 1, b = 0, c = 0, d = 1, tx = Number(node.x), ty = Number(node.y)
    if (
      Array.isArray(rt) && rt.length >= 2 &&
      Array.isArray(rt[0]) && Array.isArray(rt[1]) &&
      rt[0].length >= 3 && rt[1].length >= 3
    ) {
      a = Number(rt[0][0]); c = Number(rt[0][1]); tx = Number(rt[0][2])
      b = Number(rt[1][0]); d = Number(rt[1][1]); ty = Number(rt[1][2])
    }
    const width = Number(node.width)
    const height = Number(node.height)
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d) ||
        !Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(width) || !Number.isFinite(height)) {
      throw new Error('invalid_value: Layer geometry is not finite')
    }
    const newWidth = Math.max(0.01, width * factor)
    const newHeight = Math.max(0.01, height * factor)
    let newTx = tx
    let newTy = ty
    if (isRoot) {
      const localX = origin.x * width
      const localY = origin.y * height
      newTx = tx - (factor - 1) * (a * localX + c * localY)
      newTy = ty - (factor - 1) * (b * localX + d * localY)
    } else {
      newTx = tx * factor
      newTy = ty * factor
    }
    if (!Number.isFinite(newWidth) || !Number.isFinite(newHeight) || !Number.isFinite(newTx) || !Number.isFinite(newTy) ||
        newWidth > 1e7 || newHeight > 1e7 || newTx < -1e7 || newTx > 1e7 || newTy < -1e7 || newTy > 1e7) {
      throw new Error('invalid_value: Layer.scale result is outside supported bounds')
    }
    const entry = { node: node, x: newTx, y: newTy, width: newWidth, height: newHeight }
    const strokes = node.strokes
    if (Array.isArray(strokes) && strokes.length > 0) {
      const weight = Number(node.strokeWeight)
      if (Number.isFinite(weight)) {
        const scaledWeight = weight * factor
        if (!Number.isFinite(scaledWeight) || scaledWeight < 0 || scaledWeight > 10000) {
          throw new Error('invalid_value: Layer.scale stroke thickness is outside supported bounds')
        }
        entry.strokeWeight = scaledWeight
      }
    }
    const radii = [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius].map(Number)
    if (radii.some(function (value) { return Number.isFinite(value) && value > 0 })) {
      const scaledRadii = radii.map(function (value) { return Number.isFinite(value) ? value * factor : 0 })
      if (scaledRadii.some(function (value) { return !Number.isFinite(value) || value < 0 || value > 1e7 })) {
        throw new Error('invalid_value: Layer.scale corner radii are outside supported bounds')
      }
      entry.radii = scaledRadii
    }
    if (node.type === 'TEXT') {
      const size = Number(node.fontSize)
      if (Number.isFinite(size) && size > 0) {
        const scaledSize = size * factor
        if (!Number.isFinite(scaledSize) || scaledSize < 1 || scaledSize > 4096) {
          throw new Error('invalid_value: Layer.scale font size is outside supported bounds')
        }
        entry.fontSize = scaledSize
      }
    }
    plan.push(entry)
    const children = Array.isArray(node.children) ? node.children : []
    for (let i = 0; i < children.length; i++) {
      collectSketchScalePlan(children[i], factor, false, origin, depth + 1, plan)
    }
  }

  function applySketchScalePlan(plan) {
    for (let i = 0; i < plan.length; i++) {
      const item = plan[i]
      const target = item.node
      target.resize(item.width, item.height)
      target.x = item.x
      target.y = item.y
      if (item.strokeWeight !== undefined) target.strokeWeight = item.strokeWeight
      if (item.fontSize !== undefined) target.fontSize = item.fontSize
      if (item.radii !== undefined) {
        target.topLeftRadius = item.radii[0]
        target.topRightRadius = item.radii[1]
        target.bottomRightRadius = item.radii[2]
        target.bottomLeftRadius = item.radii[3]
      }
    }
  }

  function sketchTypeOf(node) {
    if (!node) return 'Layer'
    if (node.type === 'PAGE') return 'Page'
    if (node.type === 'TEXT') return 'Text'
    if (node.type === 'COMPONENT') return 'SymbolMaster'
    if (node.type === 'INSTANCE') return 'SymbolInstance'
    if (node.type === 'GROUP' || node.type === 'SECTION') return 'Group'
    if (node.type === 'SLICE') return 'Slice'
    if (node.type === 'FRAME') {
      if (node.sketchOrdinaryGroup === true) return 'Group'
      try { if (typeof node.getPluginData === 'function' && node.getPluginData('sketch:layerType') === 'Group') return 'Group' } catch (_e) {}
      if (sketchArtboardIds[node.id]) return 'Artboard'
      const p = node.parent
      return p && p.type === 'PAGE' ? 'Artboard' : 'Group'
    }
    return 'ShapePath'
  }

  function makeLayerList(owner, children) {
    const list = children.slice()
    Object.defineProperties(list, {
      push: {
        configurable: true,
        value: function () {
          for (let i = 0; i < arguments.length; i++) {
            const layer = arguments[i]
            const raw = layer && layer._figmaNode ? layer._figmaNode : layer
            if (!raw || !raw.id || raw.type === 'PAGE' || raw.type === 'DOCUMENT') {
              throw new Error('invalid_value: Sketch layer list requires live layers')
            }
            host('move', { id: raw.id, parentId: owner.id })
            Array.prototype.push.call(list, layer)
          }
          return list.length
        },
      },
    })
    return list
  }

  function makeLayerSketchObject(node) {
    return {
      get hasClippingMask() { return host('readSketchMask', { id: node.id }).masksSiblings },
      set hasClippingMask(value) { host('writeSketchMask', { id: node.id, masksSiblings: Boolean(value) }) },
      setHasClippingMask: function (value) { host('writeSketchMask', { id: node.id, masksSiblings: Boolean(value) }) },
      isClippingMask: function () { return host('readSketchMask', { id: node.id }).masksSiblings },
      parentPage: function () {
        let cur = node
        let guard = 0
        while (cur && guard++ < 64) {
          if (cur.type === 'PAGE') return legacyLayer(cur)
          cur = cur.parent
        }
        return null
      },
    }
  }

  function wrapPage(pageNode) {
    return {
      _figmaNode: pageNode,
      get id() { return pageNode.id },
      get type() { return 'Page' },
      get name() { return pageNode.name },
      set name(v) { pageNode.name = String(v) },
      get layers() { return makeLayerList(pageNode, (pageNode.children || []).map(wrapLayer)) },
      get canvasLevelFrames() {
        // Reuse the Artboard classification without including nested Artboards in this Page query.
        return (pageNode.children || []).filter(node => sketchTypeOf(node) === 'Artboard').map(wrapLayer)
      },
      get selected() { return figma.currentPage.id === pageNode.id },
      set selected(v) { if (v) figma.currentPage = pageNode },
    }
  }

  function wrapLayer(node) {
    if (!node) return null
    if (node.type === 'PAGE') return wrapPage(node)
    const layer = {
      _figmaNode: node,
      get id() { return node.id },
      get type() { return sketchTypeOf(node) },
      get isSection() { return node.type === 'SECTION' },
      get name() { return node.name },
      set name(v) { node.name = String(v) },
      get hidden() { return !node.visible },
      set hidden(v) { node.visible = !v },
      get locked() { return !!node.locked },
      set locked(v) { node.locked = !!v },
      get masksSiblings() { return host('readSketchMask', { id: node.id }).masksSiblings },
      set masksSiblings(v) { host('writeSketchMask', { id: node.id, masksSiblings: v }) },
      get maskMode() { return host('readSketchMask', { id: node.id }).maskMode },
      set maskMode(v) { host('writeSketchMask', { id: node.id, maskMode: v }) },
      get breaksMaskChain() { return host('readSketchMask', { id: node.id }).breaksMaskChain },
      set breaksMaskChain(v) { host('writeSketchMask', { id: node.id, breaksMaskChain: v }) },
      closestMaskingLayer: function () {
        const maskId = host('readSketchMask', { id: node.id }).closestMaskingLayerId
        if (!maskId) return undefined
        const found = figma.getNodeById(maskId)
        return found ? wrapLayer(found) : undefined
      },
      get selected() {
        const sel = figma.currentPage.selection || []
        for (let i = 0; i < sel.length; i++) if (sel[i].id === node.id) return true
        return false
      },
      set selected(v) {
        const cur = (figma.currentPage.selection || []).slice()
        const filtered = cur.filter(function (s) { return s.id !== node.id })
        if (v) filtered.push(node)
        figma.currentPage.selection = filtered
      },
      get frame() { return makeFrameProxy(node) },
      set frame(v) { applyFrame(node, v) },
      get style() { return makeStyleProxy(node) },
      set style(v) { applyStyleObject(node, v) },
      get sketchObject() { return makeLayerSketchObject(node) },
      get parent() { return node.parent ? wrapLayer(node.parent) : null },
      set parent(p) {
        const target = unwrapParent(p)
        if (target && typeof target.appendChild === 'function') target.appendChild(node)
      },
      get index() { return host('readSketchLayerIndex', { id: node.id }) },
      set index(index) { host('setSketchLayerIndex', { id: node.id, index: index }) },
      moveToFront: function () { host('moveSketchLayer', { id: node.id, direction: 'front' }); return this },
      moveToBack: function () { host('moveSketchLayer', { id: node.id, direction: 'back' }); return this },
      moveForward: function () { host('moveSketchLayer', { id: node.id, direction: 'forward' }); return this },
      moveBackward: function () { host('moveSketchLayer', { id: node.id, direction: 'backward' }); return this },
      get layers() { return makeLayerList(node, Array.isArray(node.children) ? node.children.map(wrapLayer) : []) },
      get fragments() {
        if (node.type !== 'TEXT') return undefined
        return host('readSketchTextFragments', { id: node.id }).map(function (fragment) {
          return { rect: new Rectangle(fragment.rect), baselineOffset: fragment.baselineOffset,
            range: fragment.range, text: fragment.text }
        })
      },
      localRectToParentRect: function (rect) {
        const b = new Rectangle(rect)
        const m = node.relativeTransform
        const corners = [[b.x,b.y],[b.x+b.width,b.y],[b.x,b.y+b.height],[b.x+b.width,b.y+b.height]]
        const xs = corners.map(function (p) { return m[0][0]*p[0]+m[0][1]*p[1]+m[0][2] })
        const ys = corners.map(function (p) { return m[1][0]*p[0]+m[1][1]*p[1]+m[1][2] })
        const x = Math.min.apply(null,xs), y = Math.min.apply(null,ys)
        return new Rectangle(x,y,Math.max.apply(null,xs)-x,Math.max.apply(null,ys)-y)
      },
      get lineSpacing() { return node.type === 'TEXT' ? host('readSketchTextSpacing', { id: node.id }) : undefined },
      set lineSpacing(value) {
        if (node.type !== 'TEXT') throw new Error('invalid_kind: Sketch typesetter requires a text layer')
        host('writeSketchTextSpacing', { id: node.id, mode: value })
      },
      get text() { return node.type === 'TEXT' ? node.characters : undefined },
      set text(v) {
        if (node.type === 'TEXT') {
          figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })
          node.characters = String(v)
        }
      },
      get symbolId() { return node.type === 'COMPONENT' ? node.id : node.mainComponent ? node.mainComponent.id : undefined },
      getLibrary: function () { return undefined },
      createNewInstance: function () {
        if (node.type !== 'COMPONENT') throw new Error('createNewInstance requires a SymbolMaster')
        return wrapLayer(node.createInstance())
      },
      adjustToFit: function () {
        if (node.type !== 'SECTION' && sketchTypeOf(node) === 'Group') host('fitSketchGroup', { id: node.id })
        return this
      },
      scale: function (factor, options) {
        if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) {
          throw new Error('invalid_value: Layer.scale factor must be a finite number greater than 0')
        }
        if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
          throw new Error('invalid_value: Layer.scale options must be an object')
        }
        const rawOrigin = options && typeof options === 'object' ? options.origin : undefined
        const origin = normalizeScaleOrigin(rawOrigin)
        if (factor === 1) return this
        const plan = []
        collectSketchScalePlan(node, factor, true, origin, 0, plan)
        applySketchScalePlan(plan)
        return this
      },
      duplicate: function () { return wrapLayer(node.clone()) },
      remove: function () { node.remove(); return this },
      getAllInstances: function () {
        if (node.type !== 'COMPONENT') return []
        const out = []
        const pages = figma.root.children || []
        for (let i = 0; i < pages.length; i++) {
          const instances = pages[i].findAllWithCriteria({ types: ['INSTANCE'] })
          for (let j = 0; j < instances.length; j++) {
            const inst = instances[j]
            if (inst && inst.mainComponent && inst.mainComponent.id === node.id) out.push(wrapLayer(inst))
          }
        }
        return out
      },
    }
    selectionLayerNodes.set(layer, node)
    return layer
  }

  function makeSelection(page) {
    return {
      get layers() { return (page.selection || []).map(wrapLayer) },
      set layers(layers) {
        if (!Array.isArray(layers)) throw new TypeError('Selection.layers must be an array of layers')
        const ids = []
        for (let i = 0; i < layers.length; i++) {
          const node = selectionLayerNodes.get(layers[i])
          if (!node) throw new TypeError('Selection.layers requires layers from this Sketch plugin document')
          ids.push(node.id)
        }
        host('setSketchSelection', { ids: ids, pageId: page.id })
      },
      get length() { return (page.selection || []).length },
      get isEmpty() { return (page.selection || []).length === 0 },
      get nativeLayers() {
        throw new Error('unsupported_api: Selection.nativeLayers (native macOS Sketch Objective-C layers) is not supported in Futureox Design; use Selection.layers instead')
      },
      clear: function () { page.selection = []; return this },
      forEach: function (fn) {
        const list = this.layers
        for (let i = 0; i < list.length; i++) fn(list[i], i, list)
      },
      map: function (fn) {
        const list = this.layers
        const out = []
        for (let i = 0; i < list.length; i++) out.push(fn(list[i], i, list))
        return out
      },
    }
  }

  const legacyLayerCache = new Map()
  function legacyClassName(node) {
    if (!node) return 'MSLayer'
    const kind = sketchTypeOf(node)
    if (kind === 'Page') return 'MSPage'
    if (kind === 'Artboard') return 'MSArtboardGroup'
    if (kind === 'Group') return 'MSLayerGroup'
    if (kind === 'SymbolMaster') return 'MSSymbolMaster'
    if (kind === 'SymbolInstance') return 'MSSymbolInstance'
    if (kind === 'Text') return 'MSTextLayer'
    if (kind === 'Slice') return 'MSSliceLayer'
    return 'MSShapeGroup'
  }
  function legacyClassToken(node) {
    return globalThis[legacyClassName(node)] || globalThis.MSLayer
  }
  function legacyList(items) {
    const list = items.slice()
    const readAt = function (index) {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= list.length) {
        throw new RangeError('invalid_value: NSArray.objectAtIndex(' + String(index) + ') is out of bounds for length ' + list.length)
      }
      return list[index]
    }
    Object.defineProperties(list, {
      __sketchClass: { value: 'NSArray' },
      isKindOfClass: {
        value: function (cls) {
          const target = __cocoaBridge.classNameOf(cls)
          return target === 'NSArray' || target === 'NSMutableArray' || target === 'NSObject'
        },
      },
      isMemberOfClass: { value: function (cls) { return __cocoaBridge.classNameOf(cls) === 'NSArray' } },
      count: { value: function () { return list.length } },
      firstObject: { value: function () { return list[0] || null } },
      lastObject: { value: function () { return list[list.length - 1] || null } },
      objectAtIndex: { value: readAt },
      objectAtIndexedSubscript: { value: readAt },
      indexOfObject: {
        value: function (item) {
          const idx = list.indexOf(item)
          if (idx >= 0) return idx
          const wantedId = item && typeof item.objectID === 'function' ? item.objectID() : null
          if (!wantedId) return -1
          return list.findIndex(function (entry) { return entry && typeof entry.objectID === 'function' && entry.objectID() === wantedId })
        },
      },
      objectEnumerator: {
        value: function () {
          let index = 0
          return {
            nextObject: function () { return index < list.length ? list[index++] : null },
            allObjects: function () { return legacyList(list.slice(index)) },
          }
        },
      },
      reverseObjectEnumerator: {
        value: function () {
          const rev = list.slice().reverse()
          let index = 0
          return {
            nextObject: function () { return index < rev.length ? rev[index++] : null },
            allObjects: function () { return legacyList(rev.slice(index)) },
          }
        },
      },
      valueForKeyPath: { value: function (keyPath) { return __cocoaBridge.listValueForKeyPath(list, keyPath) } },
      filteredArrayUsingPredicate: { value: function (predicate) { return __cocoaBridge.filterListByPredicate(list, predicate) } },
    })
    return list
  }
  function makeLegacyLiveFrame(node) {
    const setRect = function (rect) {
      if (!rect) return
      const x = typeof rect.x === 'function' ? rect.x() : Number(rect.x !== undefined ? rect.x : rect.origin && rect.origin.x || 0)
      const y = typeof rect.y === 'function' ? rect.y() : Number(rect.y !== undefined ? rect.y : rect.origin && rect.origin.y || 0)
      const w = typeof rect.width === 'function' ? rect.width() : Number(rect.width !== undefined ? rect.width : rect.size && rect.size.width || node.width)
      const h = typeof rect.height === 'function' ? rect.height() : Number(rect.height !== undefined ? rect.height : rect.size && rect.size.height || node.height)
      if (Number.isFinite(x)) node.x = x
      if (Number.isFinite(y)) node.y = y
      if (Number.isFinite(w) || Number.isFinite(h)) {
        node.resize(Math.max(0.01, Number.isFinite(w) ? w : node.width), Math.max(0.01, Number.isFinite(h) ? h : node.height))
      }
    }
    const methods = {
      setX: function (v) { node.x = Number(v); return proxy },
      setY: function (v) { node.y = Number(v); return proxy },
      setWidth: function (v) { node.resize(Math.max(0.01, Number(v)), node.height); return proxy },
      setHeight: function (v) { node.resize(node.width, Math.max(0.01, Number(v))); return proxy },
      minX: function () { return node.x },
      midX: function () { return node.x + node.width / 2 },
      maxX: function () { return node.x + node.width },
      minY: function () { return node.y },
      midY: function () { return node.y + node.height / 2 },
      maxY: function () { return node.y + node.height },
      setMinX: function (v) { node.x = Number(v); return proxy },
      setMidX: function (v) { node.x = Number(v) - node.width / 2; return proxy },
      setMaxX: function (v) { node.x = Number(v) - node.width; return proxy },
      setMinY: function (v) { node.y = Number(v); return proxy },
      setMidY: function (v) { node.y = Number(v) - node.height / 2; return proxy },
      setMaxY: function (v) { node.y = Number(v) - node.height; return proxy },
      origin: function () { return { x: node.x, y: node.y } },
      size: function () { return { width: node.width, height: node.height } },
      setRectByIgnoringProportions: function (rect) { setRect(rect); return proxy },
    }
    const proxy = new Proxy({}, {
      get: function (_t, prop) {
        if (prop in methods) return methods[prop]
        if (prop === 'x') return function () { return node.x }
        if (prop === 'y') return function () { return node.y }
        if (prop === 'width') return function () { return node.width }
        if (prop === 'height') return function () { return node.height }
        return undefined
      },
      set: function (_t, prop, value) {
        if (prop === 'x') { node.x = Number(value); return true }
        if (prop === 'y') { node.y = Number(value); return true }
        if (prop === 'width') { node.resize(Math.max(0.01, Number(value)), node.height); return true }
        if (prop === 'height') { node.resize(node.width, Math.max(0.01, Number(value))); return true }
        return true
      },
    })
    return proxy
  }
  function makeLegacyAbsoluteRect(node) {
    function readAbs() {
      const box = node.absoluteBoundingBox
      if (box && typeof box.x === 'number' && typeof box.y === 'number') {
        return { x: box.x, y: box.y, width: box.width, height: box.height }
      }
      return {
        x: typeof node.x === 'number' ? node.x : 0,
        y: typeof node.y === 'number' ? node.y : 0,
        width: typeof node.width === 'number' ? node.width : 0,
        height: typeof node.height === 'number' ? node.height : 0,
      }
    }
    function setAbsX(value) {
      const next = Number(value)
      if (!Number.isFinite(next)) throw new Error('invalid_value: absoluteRect.rulerX must be a finite number')
      const parent = node.parent
      if (!parent || parent.type === 'PAGE' || parent.type === 'DOCUMENT') {
        node.x = next
      } else {
        const cur = readAbs()
        node.x = Number(node.x || 0) + (next - cur.x)
      }
    }
    function setAbsY(value) {
      const next = Number(value)
      if (!Number.isFinite(next)) throw new Error('invalid_value: absoluteRect.rulerY must be a finite number')
      const parent = node.parent
      if (!parent || parent.type === 'PAGE' || parent.type === 'DOCUMENT') {
        node.y = next
      } else {
        const cur = readAbs()
        node.y = Number(node.y || 0) + (next - cur.y)
      }
    }
    const methods = {
      setRulerX: function (v) { setAbsX(v); return proxy },
      setRulerY: function (v) { setAbsY(v); return proxy },
      setX: function (v) { setAbsX(v); return proxy },
      setY: function (v) { setAbsY(v); return proxy },
      setWidth: function (v) { node.resize(Math.max(0.01, Number(v)), node.height); return proxy },
      setHeight: function (v) { node.resize(node.width, Math.max(0.01, Number(v))); return proxy },
      minX: function () { return readAbs().x },
      midX: function () { const r = readAbs(); return r.x + r.width / 2 },
      maxX: function () { const r = readAbs(); return r.x + r.width },
      minY: function () { return readAbs().y },
      midY: function () { const r = readAbs(); return r.y + r.height / 2 },
      maxY: function () { const r = readAbs(); return r.y + r.height },
      origin: function () { const r = readAbs(); return { x: r.x, y: r.y } },
      size: function () { const r = readAbs(); return { width: r.width, height: r.height } },
    }
    const proxy = new Proxy({}, {
      get: function (_t, prop) {
        if (prop in methods) return methods[prop]
        if (prop === 'rulerX' || prop === 'x') return function () { return readAbs().x }
        if (prop === 'rulerY' || prop === 'y') return function () { return readAbs().y }
        if (prop === 'width') return function () { return readAbs().width }
        if (prop === 'height') return function () { return readAbs().height }
        return undefined
      },
      set: function (_t, prop, value) {
        if (prop === 'rulerX' || prop === 'x') { setAbsX(value); return true }
        if (prop === 'rulerY' || prop === 'y') { setAbsY(value); return true }
        if (prop === 'width') { node.resize(Math.max(0.01, Number(value)), node.height); return true }
        if (prop === 'height') { node.resize(node.width, Math.max(0.01, Number(value))); return true }
        return true
      },
    })
    return proxy
  }
  function colorFromMsColor(c) {
    const r = typeof c.red === 'function' ? c.red() : Number(c.r || 0)
    const g = typeof c.green === 'function' ? c.green() : Number(c.g || 0)
    const b = typeof c.blue === 'function' ? c.blue() : Number(c.b || 0)
    const a = typeof c.alpha === 'function' ? c.alpha() : (typeof c.a === 'number' ? c.a : 1)
    return {
      r: Math.max(0, Math.min(1, Number(r))),
      g: Math.max(0, Math.min(1, Number(g))),
      b: Math.max(0, Math.min(1, Number(b))),
      a: Math.max(0, Math.min(1, Number(a))),
    }
  }
  function makeLegacyPaintList(node, field) {
    const rawList = Array.isArray(node[field]) ? node[field] : []
    return rawList.map(function (_paint, index) {
      const readPaint = function () {
        const cur = Array.isArray(node[field]) ? node[field] : []
        return cur[index] || null
      }
      const updatePaint = function (mutator) {
        const cur = (Array.isArray(node[field]) ? node[field] : []).map(function (item) { return Object.assign({}, item) })
        if (!cur[index]) return
        mutator(cur[index])
        node[field] = cur
      }
      const wrapper = {
        gradient: function () {
          const p = readPaint()
          const stops = p && Array.isArray(p.gradientStops) ? p.gradientStops : []
          return {
            stops: function () {
              return stops.map(function (_s, sIdx) {
                const stopWrapper = {}
                Object.defineProperty(stopWrapper, 'color', {
                  configurable: true,
                  get: function () {
                    return function () {
                      const latest = readPaint()
                      const st = latest && Array.isArray(latest.gradientStops) ? latest.gradientStops[sIdx] : null
                      const sc = st && st.color ? st.color : { r: 0, g: 0, b: 0, a: 1 }
                      return __makeMSColor(sc.r, sc.g, sc.b, sc.a)
                    }
                  },
                  set: function (val) {
                    if (!val) return
                    const rgba = colorFromMsColor(val)
                    updatePaint(function (item) {
                      if (!Array.isArray(item.gradientStops) || !item.gradientStops[sIdx]) return
                      item.gradientStops = item.gradientStops.map(function (st, j) {
                        return j === sIdx ? Object.assign({}, st, { color: rgba }) : st
                      })
                    })
                  },
                })
                return stopWrapper
              })
            },
          }
        },
      }
      Object.defineProperty(wrapper, 'color', {
        configurable: true,
        get: function () {
          return function () {
            const p = readPaint()
            const c = p && p.color ? p.color : { r: 0, g: 0, b: 0 }
            const a = p && typeof p.opacity === 'number' ? p.opacity : 1
            return __makeMSColor(c.r, c.g, c.b, a)
          }
        },
        set: function (val) {
          if (!val) return
          const rgba = colorFromMsColor(val)
          updatePaint(function (item) {
            if (item.type !== 'SOLID') return
            item.color = { r: rgba.r, g: rgba.g, b: rgba.b }
            item.opacity = rgba.a
          })
        },
      })
      return wrapper
    })
  }
  function makeLegacyStyle(node) {
    return {
      fills: function () { return makeLegacyPaintList(node, 'fills') },
      borders: function () { return makeLegacyPaintList(node, 'strokes') },
    }
  }
  function selectLegacyNode(node, select, expand) {
    if (!node || node.type === 'PAGE' || node.type === 'DOCUMENT') return
    const cur = (figma.currentPage.selection || []).slice()
    if (select) {
      if (expand) {
        if (!cur.some(function (item) { return item.id === node.id })) cur.push(node)
        figma.currentPage.selection = cur
      } else {
        figma.currentPage.selection = [node]
      }
    } else {
      const next = cur.filter(function (item) { return item.id !== node.id })
      figma.currentPage.selection = next
    }
  }
  let transientLayerSerial = 0
  // Tracks temporary MSLayer.alloc().init() placeholders inserted into containers
  // without mutating the authored FD document (#4566).
  const virtualChildOrder = new Map()
  function syncVirtualChildren(parentNode) {
    const realChildren = Array.isArray(parentNode.children) ? parentNode.children : []
    const realIds = realChildren.map(function (c) { return c.id })
    const saved = virtualChildOrder.get(parentNode.id)
    if (!saved) return realIds.map(function (id) { return { transient: false, id: id } })
    const realSet = new Set(realIds)
    const seenReal = new Set()
    const reconciled = []
    for (let i = 0; i < saved.length; i++) {
      const entry = saved[i]
      if (entry.transient) {
        reconciled.push(entry)
      } else if (realSet.has(entry.id) && !seenReal.has(entry.id)) {
        seenReal.add(entry.id)
        reconciled.push(entry)
      }
    }
    for (let i = 0; i < realIds.length; i++) {
      if (!seenReal.has(realIds[i])) reconciled.push({ transient: false, id: realIds[i] })
    }
    return reconciled
  }
  function saveVirtualChildren(parentId, entries) {
    if (entries.some(function (entry) { return entry.transient })) virtualChildOrder.set(parentId, entries)
    else virtualChildOrder.delete(parentId)
  }
  function detachTransientLayer(transient) {
    const owner = transient.__transientParent
    if (!owner) return
    const saved = virtualChildOrder.get(owner.id)
    if (saved) {
      const next = saved.filter(function (entry) { return !entry.transient || entry.id !== transient.__transientId })
      saveVirtualChildren(owner.id, next)
    }
    transient.__transientParent = null
  }
  function findVirtualEntryIndex(entries, layer) {
    if (layer == null) return entries.length
    if (layer.__transient) {
      return entries.findIndex(function (entry) { return entry.transient && entry.id === layer.__transientId })
    }
    const target = layer._figmaNode || layer
    if (!target || !target.id) return -1
    return entries.findIndex(function (entry) { return !entry.transient && entry.id === target.id })
  }
  function moveOrInsertLayerBefore(parentNode, child, beforeLayer) {
    if (!parentNode || typeof parentNode.insertChild !== 'function') {
      throw new Error('invalid_value: Target parent is not a container layer')
    }
    if (!child) throw new Error('invalid_value: Layer cannot be null or undefined')
    const entries = syncVirtualChildren(parentNode)
    const beforeIndex = findVirtualEntryIndex(entries, beforeLayer)
    if (beforeIndex < 0) {
      throw new Error('invalid_value: beforeLayer is not a child of target parent')
    }
    if (child.__transient) {
      if (child.__transientParent && child.__transientParent.id !== parentNode.id) {
        detachTransientLayer(child)
      }
      const currentIndex = entries.findIndex(function (e) { return e.transient && e.id === child.__transientId })
      let insertAt = beforeIndex
      if (currentIndex >= 0) {
        entries.splice(currentIndex, 1)
        if (currentIndex < insertAt) insertAt -= 1
      }
      entries.splice(insertAt, 0, { transient: true, id: child.__transientId, layer: child })
      child.__transientParent = parentNode
      saveVirtualChildren(parentNode.id, entries)
      return
    }
    const target = child._figmaNode || child
    if (!target || !target.id || target.removed) {
      throw new Error('invalid_value: Layer is not a live scene node')
    }
    detachedLegacyNodes.delete(target.id)
    if (target.id === parentNode.id) {
      throw new Error('invalid_value: Cannot move a layer into itself')
    }
    if (beforeLayer && !beforeLayer.__transient && (beforeLayer._figmaNode || beforeLayer).id === target.id) {
      return
    }
    let realSlot = 0
    for (let i = 0; i < beforeIndex; i++) {
      if (!entries[i].transient) realSlot += 1
    }
    const oldParent = target.parent
    if (oldParent && oldParent.id !== parentNode.id && virtualChildOrder.has(oldParent.id)) {
      const oldEntries = syncVirtualChildren(oldParent).filter(function (e) { return e.transient || e.id !== target.id })
      saveVirtualChildren(oldParent.id, oldEntries)
    }
    parentNode.insertChild(realSlot, target)
    if (virtualChildOrder.has(parentNode.id)) {
      const existingIdx = entries.findIndex(function (e) { return !e.transient && e.id === target.id })
      let insertAt = beforeIndex
      if (existingIdx >= 0) {
        entries.splice(existingIdx, 1)
        if (existingIdx < insertAt) insertAt -= 1
      }
      entries.splice(insertAt, 0, { transient: false, id: target.id })
      saveVirtualChildren(parentNode.id, entries)
    }
  }
  function makeTransientLegacyLayer() {
    const transientId = '__transient_' + (++transientLayerSerial)
    const state = { name: '', rect: __makeNativeRect(0, 0, 0, 0) }
    const obj = {
      __transient: true,
      __transientId: transientId,
      __transientParent: null,
      objectID: function () { return transientId },
      id: function () { return transientId },
      type: function () { return 'Layer' },
      class: function () { return globalThis.MSLayer },
      className: function () { return 'MSLayer' },
      isMemberOfClass: function (cls) { return cls === globalThis.MSLayer || cls === 'MSLayer' || (cls && cls.__sketchClass === 'MSLayer') },
      setName: function (v) { state.name = String(v); return obj },
      frame: function () { return state.rect },
      frameForTransforms: function () { return { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 }, x: function () { return 0 }, y: function () { return 0 }, width: function () { return 0 }, height: function () { return 0 } } },
      parentGroup: function () { return obj.__transientParent ? legacyLayer(obj.__transientParent) : null },
      layers: function () { return legacyList([]) },
      moveToLayer_beforeLayer: function (parent, beforeLayer) {
        const parentNode = parent && parent._figmaNode ? parent._figmaNode : parent
        moveOrInsertLayerBefore(parentNode, obj, beforeLayer)
      },
      select_byExpandingSelection: function () {},
      select_byExtendingSelection: function () {},
      removeFromParent: function () { detachTransientLayer(obj) },
      remove: function () { detachTransientLayer(obj) },
      layerDidEndResize: function () {},
      isVisible: function () { return true },
    }
    Object.defineProperty(obj, 'name', {
      configurable: true,
      get: function () { return function () { return state.name } },
      set: function (v) { state.name = String(v) },
    })
    return obj
  }

  // Sketch legacy removeFromParent() detaches a layer without destroying it so
  // callers can re-insert it via insertLayer_atIndex / addLayer in the same run.
  // Any layer still detached when the command finishes is removed before close.
  const detachedLegacyNodes = new Map()
  function flushDetachedLegacyNodes() {
    if (!detachedLegacyNodes.size) return
    const pending = Array.from(detachedLegacyNodes.values())
    detachedLegacyNodes.clear()
    for (let i = 0; i < pending.length; i++) {
      if (pending[i] && !pending[i].removed) pending[i].remove()
    }
  }

  function legacyLayer(node) {
    if (!node) return null
    if (legacyLayerCache.has(node.id)) return legacyLayerCache.get(node.id)
    const obj = {
      _figmaNode: node,
      setName: function (value) { node.name = String(value); return obj },
      id: function () { return node.id },
      objectID: function () { return node.id },
      type: function () { return sketchTypeOf(node) },
      className: function () { return legacyClassName(node) },
      class: function () { return legacyClassToken(node) },
      isMemberOfClass: function (cls) {
        if (!cls) return false
        const name = legacyClassName(node)
        const target = typeof cls === 'string' ? cls : cls.__sketchClass
        return target === name
      },
      isKindOfClass: function (cls) {
        const target = __cocoaBridge.classNameOf(cls)
        if (!target) return false
        const name = legacyClassName(node)
        if (target === name || target === 'NSObject' || target === 'MSLayer') return true
        if (name === 'MSSymbolMaster') return target === 'MSArtboardGroup' || target === 'MSLayerGroup'
        if (name === 'MSArtboardGroup' || name === 'MSPage') return target === 'MSLayerGroup'
        if (name === 'MSShapePathLayer') return target === 'MSShapeGroup'
        return false
      },
      duplicate: function () {
        if (node.type === 'PAGE' || node.type === 'DOCUMENT' || typeof node.clone !== 'function') {
          throw new Error('unsupported_api: duplicate() requires a scene layer')
        }
        const cloned = node.clone()
        const parent = node.parent
        if (parent && typeof parent.insertChild === 'function' && Array.isArray(parent.children)) {
          const idx = parent.children.findIndex(function (child) { return child && child.id === node.id })
          if (idx >= 0) parent.insertChild(idx + 1, cloned)
        }
        return legacyLayer(cloned)
      },
      copy: function () {
        if (node.type === 'PAGE' || node.type === 'DOCUMENT' || typeof node.clone !== 'function') {
          throw new Error('unsupported_api: copy() requires a scene layer')
        }
        return legacyLayer(node.clone())
      },
      rect: function () {
        return __cocoaBridge.makeRectValue({
          x: typeof node.x === 'number' ? node.x : 0,
          y: typeof node.y === 'number' ? node.y : 0,
          width: typeof node.width === 'number' ? node.width : 0,
          height: typeof node.height === 'number' ? node.height : 0,
        })
      },
      parentGroup: function () {
        if (detachedLegacyNodes.has(node.id)) return null
        const p = node.parent
        if (!p || p.type === 'DOCUMENT') return null
        return legacyLayer(p)
      },
      layers: function () {
        if (!virtualChildOrder.has(node.id)) {
          return legacyList((Array.isArray(node.children) ? node.children : []).filter(function (c) { return !detachedLegacyNodes.has(c.id) }).map(legacyLayer))
        }
        const entries = syncVirtualChildren(node)
        const realById = new Map()
        const children = Array.isArray(node.children) ? node.children : []
        for (let i = 0; i < children.length; i++) realById.set(children[i].id, children[i])
        const out = []
        for (let i = 0; i < entries.length; i++) {
          if (entries[i].transient) out.push(entries[i].layer)
          else {
            const childNode = realById.get(entries[i].id)
            if (childNode && !detachedLegacyNodes.has(childNode.id)) out.push(legacyLayer(childNode))
          }
        }
        return legacyList(out)
      },
      cachedArtboards: function () {
        if (node.type !== 'PAGE') return legacyList([])
        return legacyList((node.children || []).filter(function (c) { return !detachedLegacyNodes.has(c.id) && sketchTypeOf(c) === 'Artboard' }).map(legacyLayer))
      },
      artboards: function () {
        if (node.type !== 'PAGE') return legacyList([])
        return legacyList((node.children || []).filter(function (c) { return !detachedLegacyNodes.has(c.id) && sketchTypeOf(c) === 'Artboard' }).map(legacyLayer))
      },
      frame: function () { return makeLegacyLiveFrame(node) },
      absoluteRect: function () { return makeLegacyAbsoluteRect(node) },
      frameForTransforms: function () {
        const x = typeof node.x === 'number' ? node.x : 0
        const y = typeof node.y === 'number' ? node.y : 0
        const w = typeof node.width === 'number' ? node.width : 0
        const h = typeof node.height === 'number' ? node.height : 0
        return {
          origin: { x: x, y: y },
          size: { width: w, height: h },
          x: function () { return x },
          y: function () { return y },
          width: function () { return w },
          height: function () { return h },
        }
      },
      isVisible: function () { return node.visible !== false },
      stringValue: function () { return node.type === 'TEXT' ? node.characters : '' },
      insertLayer_atIndex: function (child, index) {
        if (!child || child.__transient) return
        const target = child._figmaNode || child
        if (target && typeof node.insertChild === 'function') {
          detachedLegacyNodes.delete(target.id)
          const allChildren = Array.isArray(node.children) ? node.children : []
          const attachedOthers = allChildren.filter(function (item) {
            return item && item.id !== target.id && !detachedLegacyNodes.has(item.id)
          })
          const requested = Math.max(0, Math.min(attachedOthers.length, Math.trunc(Number(index || 0))))
          let slot
          if (requested >= attachedOthers.length) {
            slot = allChildren.length
          } else {
            const anchorId = attachedOthers[requested].id
            slot = allChildren.findIndex(function (item) { return item && item.id === anchorId })
            if (slot < 0) slot = allChildren.length
          }
          node.insertChild(slot, target)
        }
      },
      insertLayers_beforeLayer: function (layers, beforeLayer) {
        const list = __sketchToArray(layers)
        for (let i = 0; i < list.length; i++) moveOrInsertLayerBefore(node, list[i], beforeLayer)
      },
      insertLayers_afterLayer: function (layers, afterLayer) {
        const list = __sketchToArray(layers)
        if (!list.length) return
        const entries = syncVirtualChildren(node)
        const afterIdx = findVirtualEntryIndex(entries, afterLayer)
        if (afterIdx < 0) {
          throw new Error('invalid_value: afterLayer is not a child of target parent')
        }
        const movingIds = new Set(list.map(function (item) {
          if (!item) return ''
          if (item.__transient) return 't:' + item.__transientId
          const raw = item._figmaNode || item
          return raw && raw.id ? 'n:' + raw.id : ''
        }))
        let anchor = null
        for (let i = afterIdx + 1; i < entries.length; i++) {
          const entry = entries[i]
          const key = entry.transient ? 't:' + entry.id : 'n:' + entry.id
          if (!movingIds.has(key)) {
            anchor = entry.transient ? entry.layer : legacyLayer(figma.getNodeById(entry.id))
            break
          }
        }
        for (let i = 0; i < list.length; i++) moveOrInsertLayerBefore(node, list[i], anchor)
      },
      insertLayer_beforeLayer: function (child, beforeLayer) {
        moveOrInsertLayerBefore(node, child, beforeLayer)
      },
      moveToLayer_beforeLayer: function (parent, beforeLayer) {
        const parentNode = parent && parent._figmaNode ? parent._figmaNode : parent
        moveOrInsertLayerBefore(parentNode, obj, beforeLayer)
      },
      addLayer: function (child) {
        if (!child || child.__transient) return
        const target = child._figmaNode || child
        if (target && typeof node.appendChild === 'function') {
          detachedLegacyNodes.delete(target.id)
          node.appendChild(target)
        }
      },
      addLayers: function (children) {
        const list = __sketchToArray(children)
        for (let i = 0; i < list.length; i++) obj.addLayer(list[i])
      },
      removeFromParent: function () {
        if (!node || node.type === 'PAGE' || node.type === 'DOCUMENT' || node.removed) return
        detachedLegacyNodes.set(node.id, node)
      },
      remove: function () {
        detachedLegacyNodes.delete(node.id)
        node.remove()
      },
      layerDidEndResize: function () {
        if (node.type !== 'PAGE' && node.type !== 'SECTION' && sketchTypeOf(node) === 'Group') {
          try { host('fitSketchGroup', { id: node.id }) } catch (_e) {}
        }
      },
      fixGeometryWithOptions: function () {
        if (node.type !== 'PAGE' && node.type !== 'SECTION' && sketchTypeOf(node) === 'Group') {
          try { host('fitSketchGroup', { id: node.id }) } catch (_e) {}
        }
      },
      select_byExpandingSelection: function (select, expand) { selectLegacyNode(node, Boolean(select), Boolean(expand)) },
      select_byExtendingSelection: function (select, extend) { selectLegacyNode(node, Boolean(select), Boolean(extend)) },
      hasBackgroundColor: function () {
        const fills = Array.isArray(node.fills) ? node.fills : []
        return fills.some(function (f) { return f && f.visible !== false && f.type === 'SOLID' }) ? 1 : 0
      },
    }
    Object.defineProperty(obj, 'name', {
      configurable: true,
      get: function () { return function () { return node.name } },
      set: function (value) { node.name = String(value) },
    })
    Object.defineProperty(obj, 'style', {
      configurable: true,
      get: function () { return function () { return makeLegacyStyle(node) } },
      set: function (value) { if (value && typeof value === 'object') applyStyleObject(node, value) },
    })
    Object.defineProperty(obj, 'textColor', {
      configurable: true,
      get: function () {
        return function () {
          const fills = Array.isArray(node.fills) ? node.fills : []
          const first = fills[0]
          const c = first && first.color ? first.color : { r: 0, g: 0, b: 0 }
          const a = first && typeof first.opacity === 'number' ? first.opacity : 1
          return __makeMSColor(c.r, c.g, c.b, a)
        }
      },
      set: function (val) {
        if (!val || node.type !== 'TEXT') return
        const rgba = colorFromMsColor(val)
        node.fills = [{ type: 'SOLID', visible: true, opacity: rgba.a, color: { r: rgba.r, g: rgba.g, b: rgba.b } }]
      },
    })
    Object.defineProperty(obj, 'backgroundColor', {
      configurable: true,
      get: function () {
        return function () {
          const fills = Array.isArray(node.fills) ? node.fills : []
          const first = fills.find(function (f) { return f && f.type === 'SOLID' }) || fills[0]
          const c = first && first.color ? first.color : { r: 1, g: 1, b: 1 }
          const a = first && typeof first.opacity === 'number' ? first.opacity : 1
          return __makeMSColor(c.r, c.g, c.b, a)
        }
      },
      set: function (val) {
        if (!val) return
        const rgba = colorFromMsColor(val)
        node.fills = [{ type: 'SOLID', visible: true, opacity: rgba.a, color: { r: rgba.r, g: rgba.g, b: rgba.b } }]
      },
    })
    legacyLayerCache.set(node.id, obj)
    return obj
  }

  globalThis.MSShapeGroup = __makeClassToken('MSShapeGroup', {
    shapeWithRect: function (rect) {
      const r = figma.createRectangle()
      r.name = 'Shape'
      if (rect) {
        const x = typeof rect.x === 'function' ? rect.x() : Number(rect.x || 0)
        const y = typeof rect.y === 'function' ? rect.y() : Number(rect.y || 0)
        const w = typeof rect.width === 'function' ? rect.width() : Number(rect.width || 100)
        const h = typeof rect.height === 'function' ? rect.height() : Number(rect.height || 100)
        r.x = Number.isFinite(x) ? x : 0
        r.y = Number.isFinite(y) ? y : 0
        r.resize(Math.max(0.01, Number.isFinite(w) ? w : 100), Math.max(0.01, Number.isFinite(h) ? h : 100))
      }
      return legacyLayer(r)
    },
  })
  globalThis.MSLayerGroup = __makeClassToken('MSLayerGroup', {
    new: function () {
      const g = Group({ name: 'Group' })
      return legacyLayer(g._figmaNode)
    },
  })
  globalThis.MSLayer = __makeClassToken('MSLayer', {
    alloc: function () { return { init: makeTransientLegacyLayer } },
  })
  globalThis.MSSymbolCreator = Object.freeze({
    createSymbolFromLayers_withName_onSymbolsPage: function (rawLayers, rawName, sendToSymbolsPage) {
      const items = __sketchToArray(rawLayers)
      if (!items.length) throw new Error('invalid_value: MSSymbolCreator requires at least one layer')
      const nodes = items.map(function (item) {
        const raw = item && item._figmaNode ? item._figmaNode : item
        if (!raw || !raw.id || raw.removed || raw.type === 'PAGE' || raw.type === 'DOCUMENT') {
          throw new Error('invalid_value: MSSymbolCreator requires live attached layers')
        }
        return raw
      })
      const origParent = nodes[0].parent
      if (!origParent || typeof origParent.insertChild !== 'function') {
        throw new Error('invalid_value: MSSymbolCreator requires layers with a valid parent')
      }
      for (let i = 1; i < nodes.length; i++) {
        if (!nodes[i].parent || nodes[i].parent.id !== origParent.id) {
          throw new Error('invalid_value: MSSymbolCreator requires layers in the same parent')
        }
      }
      const siblings = origParent.children || []
      let minIndex = siblings.length
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]
        const idx = siblings.findIndex(function (s) { return s.id === n.id })
        if (idx >= 0 && idx < minIndex) minIndex = idx
        const nx = Number(n.x || 0), ny = Number(n.y || 0)
        const nw = Number(n.width || 0), nh = Number(n.height || 0)
        minX = Math.min(minX, nx); minY = Math.min(minY, ny)
        maxX = Math.max(maxX, nx + nw); maxY = Math.max(maxY, ny + nh)
      }
      const width = Math.max(1, maxX - minX)
      const height = Math.max(1, maxY - minY)
      const symbolName = String(rawName == null ? '' : rawName).trim() || nodes[0].name || 'Symbol'
      const master = figma.createComponent()
      master.name = symbolName.slice(0, 200)
      master.resize(width, height)
      master.fills = []
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]
        const relX = Number(n.x || 0) - minX
        const relY = Number(n.y || 0) - minY
        master.appendChild(n)
        n.x = relX
        n.y = relY
      }
      if (sendToSymbolsPage) {
        const pages = figma.root.children || []
        let symbolsPage = null
        for (let i = 0; i < pages.length; i++) {
          if (pages[i].name === 'Symbols') { symbolsPage = pages[i]; break }
        }
        if (!symbolsPage) {
          symbolsPage = figma.createPage()
          symbolsPage.name = 'Symbols'
        }
        let nextX = 0
        const existing = symbolsPage.children || []
        for (let i = 0; i < existing.length; i++) {
          const c = existing[i]
          nextX = Math.max(nextX, Number(c.x || 0) + Number(c.width || 0) + 40)
        }
        symbolsPage.appendChild(master)
        master.x = nextX
        master.y = 0
      } else {
        master.x = minX
        master.y = minY
      }
      const instance = master.createInstance()
      instance.name = symbolName.slice(0, 200)
      const slot = Math.max(0, Math.min((origParent.children || []).length, minIndex))
      origParent.insertChild(slot, instance)
      instance.x = minX
      instance.y = minY
      return legacyLayer(instance)
    },
  })

  function legacySelection() {
    return legacyList((figma.currentPage.selection || []).map(legacyLayer))
  }

  function makeCanvasView() {
    return {
      get zoomValue() { return figma.viewport.zoom },
      set zoomValue(value) { host('sketchCanvasZoom', { zoom: value }) },
      setZoomValue: function (value) { host('sketchCanvasZoom', { zoom: value }) },
    }
  }

  function makeDocument() {
    return {
      _figmaNode: figma.root,
      get id() { return figma.root.id || 'local-document' },
      get type() { return 'Document' },
      hash: function () { return figma.root.id || 'local-document' },
      showMessage: function (message) { figma.notify(String(message == null ? '' : message)); return true },
      reloadInspector: function () {},
      canvasView: makeCanvasView,
      currentPage: function () { return legacyLayer(figma.currentPage) },
      get sketchObject() {
        return {
          reloadInspector: function () {},
          canvasView: makeCanvasView,
          pages: function () { return legacyList((figma.root.children || []).map(legacyLayer)) },
          actionsController: function () {
            return {
              actionForID: function (actionId) {
                const id = String(actionId == null ? '' : actionId)
                if (id === 'MSMaskWithShapeAction') {
                  const perform = function () {
                    const selectedIds = (figma.currentPage.selection || []).map(function (n) { return n.id })
                    if (!selectedIds.length) throw new Error('invalid_selection: Select at least one layer to mask')
                    host('sketchMaskWithShapeAction', { ids: selectedIds })
                  }
                  return Object.freeze({ performAction: perform, doPerformAction: perform })
                }
                throw new Error('unsupported_api: Sketch legacy action "' + id + '" is not supported in Futureox Design')
              },
            }
          },
        }
      },
      get pages() { return (figma.root.children || []).map(wrapPage) },
      get selectedPage() { return wrapPage(figma.currentPage) },
      set selectedPage(p) { if (p && p._figmaNode) figma.currentPage = p._figmaNode },
      get selectedLayers() { return makeSelection(figma.currentPage) },
      askForUserInput_initialValue: function () {
        throw new Error('unsupported_api: Document.askForUserInput_initialValue is a synchronous CocoaScript prompt; use sketch/ui UI.getInputFromUser in this host')
      },
      askForUserInput: function () {
        throw new Error('unsupported_api: Document.askForUserInput is a synchronous CocoaScript prompt; use sketch/ui UI.getInputFromUser in this host')
      },
      centerOnLayer: function (layer) {
        const node = selectionLayerNodes.get(layer)
        if (!node || node.removed) return
        const box = node.absoluteBoundingBox
        if (box) figma.viewport.center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      },
      getLayerWithID: function (id) {
        const found = figma.getNodeById(String(id))
        return found ? wrapLayer(found) : undefined
      },
      documentData: function () {
        return {
          objectID: function () { return figma.root.id || 'local-document' },
          layerWithID: function (id) {
            const found = figma.getNodeById(String(id))
            return found ? wrapLayer(found) : undefined
          },
        }
      },
      getLayersNamed: function (name) {
        const targetName = String(name)
        const out = []
        const pages = figma.root.children || []
        for (let i = 0; i < pages.length; i++) {
          const matches = pages[i].findAll(function (n) { return n.name === targetName })
          for (let j = 0; j < matches.length; j++) out.push(wrapLayer(matches[j]))
        }
        return out
      },
      getSymbols: function () {
        const out = []
        const pages = figma.root.children || []
        for (let i = 0; i < pages.length; i++) {
          const comps = pages[i].findAllWithCriteria({ types: ['COMPONENT'] })
          for (let j = 0; j < comps.length; j++) out.push(wrapLayer(comps[j]))
        }
        return out
      },
      get sharedLayerStyles() { return [] },
      get sharedTextStyles() { return [] },
    }
  }

  // Command context.document represents Sketch's legacy MSDocument where pages()
  // is a callable NSArray getter, while modern Document.pages remains a plain Array.
  function makeContextDocument() {
    const doc = makeDocument()
    Object.defineProperty(doc, 'pages', {
      configurable: true,
      enumerable: true,
      value: function () {
        return legacyList((figma.root.children || []).map(legacyLayer))
      },
    })
    return doc
  }

  function attachCommon(node, opts) {
    if (!opts || typeof opts !== 'object') return wrapLayer(node)
    if (opts.parent) {
      const p = unwrapParent(opts.parent)
      if (p && typeof p.appendChild === 'function') p.appendChild(node)
    }
    if (typeof opts.name === 'string') node.name = opts.name
    if (opts.frame) applyFrame(node, opts.frame)
    if (typeof opts.hidden === 'boolean') node.visible = !opts.hidden
    if (typeof opts.locked === 'boolean') node.locked = opts.locked
    if (opts.style) applyStyleObject(node, opts.style)
    if (opts.masksSiblings !== undefined || opts.maskMode !== undefined || opts.breaksMaskChain !== undefined) {
      const maskPayload = { id: node.id }
      if (opts.masksSiblings !== undefined) maskPayload.masksSiblings = opts.masksSiblings
      if (opts.maskMode !== undefined) maskPayload.maskMode = opts.maskMode
      if (opts.breaksMaskChain !== undefined) maskPayload.breaksMaskChain = opts.breaksMaskChain
      host('writeSketchMask', maskPayload)
    }
    if (Array.isArray(opts.layers)) {
      for (let i = 0; i < opts.layers.length; i++) {
        const child = opts.layers[i]
        if (child && child._figmaNode && typeof node.appendChild === 'function') {
          node.appendChild(child._figmaNode)
        }
      }
    }
    if (opts.selected) {
      const cur = (figma.currentPage.selection || []).slice()
      cur.push(node)
      figma.currentPage.selection = cur
    }
    return wrapLayer(node)
  }

  function Page(opts) {
    const p = figma.createPage()
    if (opts && typeof opts.name === 'string') p.name = opts.name
    if (opts && opts.selected) figma.currentPage = p
    return wrapPage(p)
  }

  function Artboard(opts) {
    const f = figma.createFrame()
    sketchArtboardIds[f.id] = true
    f.name = opts && opts.name ? String(opts.name) : 'Artboard'
    if (opts && opts.background && opts.background.color) {
      f.fills = opts.background.enabled === false ? [] : [sketchFillToFigma(opts.background.color)]
    }
    return attachCommon(f, opts)
  }

  function Group(opts) {
    // Admit image descriptors before staging the group so an unsupported
    // bundled image cannot leave a blank group in the document.
    const descriptors = Array.isArray(opts && opts.layers) ? opts.layers.map(function (child) {
      if (!child || child._figmaNode || child.type !== 'Image') return null
      return requiredImageHash(child.image)
    }) : []
    const f = figma.getNodeById(host('createSketchOrdinaryGroup', {}).id)
    f.name = opts && opts.name ? String(opts.name) : 'Group'
    f.fills = []
    f.clipsContent = false
    if (!descriptors.some(Boolean)) return attachCommon(f, opts)
    const group = attachCommon(f, opts && { ...opts, layers: undefined })
    if (Array.isArray(opts && opts.layers)) {
      for (let i = 0; i < opts.layers.length; i++) {
        const child = opts.layers[i]
        if (child && child._figmaNode) f.appendChild(child._figmaNode)
        else if (descriptors[i]) makeSketchImage(Object.assign({}, child, { parent: group }), descriptors[i])
      }
    }
    return group
  }

  Group.Frame = function Frame(opts) {
    const frame = figma.createFrame()
    frame.name = 'Frame'
    frame.fills = []
    frame.clipsContent = !!(opts && opts.clipsContents === true)
    return attachCommon(frame, opts)
  }

  // Unlike createFrame, constructing a Section must not write to the page.
  Group.Section = function Section(opts) {
    let live = null
    let name = opts && typeof opts.name === 'string' ? opts.name : 'Section'
    const children = opts && Array.isArray(opts.layers) ? opts.layers.slice() : []
    const result = {
      get _figmaNode() { return live && live._figmaNode },
      get id() { return live ? live.id : null },
      get type() { return 'Group' },
      get isSection() { return true },
      get name() { return live ? live.name : name },
      set name(value) { if (live) live.name = value; else name = String(value) },
      get layers() { return live ? live.layers : children.slice() },
      get parent() { return live ? live.parent : null },
      set parent(value) {
        if (live) throw new Error('unsupported_api: moving an attached Section is not supported')
        const parent = value && value._figmaNode
        if (!parent || (parent.type !== 'PAGE' && parent.type !== 'SECTION')) {
          throw new Error('invalid_value: Section parent must be an attached Page or Section')
        }
        const layerIds = children.map(function (layer) {
          if (!layer || !layer._figmaNode || !layer.id) throw new Error('invalid_value: Section layers must be attached layers')
          return layer.id
        })
        const created = host('sketchSectionAttach', { parentId: parent.id, name: name, layerIds: layerIds })
        live = wrapLayer(figma.getNodeById(created.id))
      },
    }
    if (opts && opts.parent != null) result.parent = opts.parent
    return result
  }

  function ShapePath(opts) {
    const st = opts && opts.shapeType ? String(opts.shapeType) : 'Rectangle'
    let n
    if (st === 'Oval') n = figma.createEllipse()
    else if (st === 'Triangle' || st === 'Polygon') {
      n = figma.createPolygon()
      if (opts && typeof opts.pointCount === 'number') n.pointCount = opts.pointCount
    } else if (st === 'Star') {
      n = figma.createStar()
      if (opts && typeof opts.pointCount === 'number') n.pointCount = opts.pointCount
    } else {
      n = figma.createRectangle()
    }
    if (!opts || !opts.style || !opts.style.fills) {
      n.fills = [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.85, g: 0.85, b: 0.85 } }]
    }
    return attachCommon(n, opts)
  }
  ShapePath.ShapeType = {
    Rectangle: 'Rectangle',
    Oval: 'Oval',
    Triangle: 'Triangle',
    Polygon: 'Polygon',
    Star: 'Star',
    Custom: 'Custom',
  }

  function Shape(opts) { return ShapePath(opts) }

  function Text(opts) {
    const t = figma.createText()
    figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })
    t.characters = opts && opts.text !== undefined ? String(opts.text) : 'Type something'
    if (opts && opts.alignment) {
      const map = { left: 'LEFT', center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFIED' }
      const m = map[String(opts.alignment).toLowerCase()]
      if (m) t.textAlignHorizontal = m
    }
    if (opts && opts.fixedWidth === false) {
      t.textAutoResize = 'WIDTH_AND_HEIGHT'
    }
    return attachCommon(t, opts)
  }
  Text.LineSpacing = { variable: 'variable', constantBaseline: 'constantBaseline' }
  Text.Alignment = { left: 'left', center: 'center', right: 'right', justify: 'justify' }

  function Slice(opts) {
    const s = figma.createSlice()
    s.name = opts && opts.name ? String(opts.name) : 'Slice'
    return attachCommon(s, opts)
  }

  function requiredImageHash(input) {
    const hash = resolveSketchImageHash(input)
    if (!hash)
      throw new Error('unsupported_pattern_fill: Sketch Image layer requires image bytes, base64, dataUrl, or imageHash')
    return hash
  }

  function Image(opts) {
    return makeSketchImage(opts, requiredImageHash(opts && opts.image))
  }

  function makeSketchImage(opts, hash) {
    const r = figma.createRectangle()
    r.name = opts && opts.name ? String(opts.name) : 'Image'
    r.fills = [{ type: 'IMAGE', visible: true, opacity: 1, scaleMode: 'FILL', imageHash: hash }]
    return attachCommon(r, opts)
  }

  function SymbolMaster(opts) {
    const c = figma.createComponent()
    c.name = opts && opts.name ? String(opts.name) : 'Symbol'
    return attachCommon(c, opts)
  }

  SymbolMaster.fromArtboard = function (artboard) {
    const source = artboard && artboard._figmaNode ? artboard._figmaNode : artboard
    if (!source || source.type !== 'FRAME' || typeof source.clone !== 'function' || !Array.isArray(source.children)) {
      throw new Error('invalid_value: SymbolMaster.fromArtboard requires an Artboard')
    }
    const master = figma.createComponent()
    master.name = source.name
    master.x = source.x
    master.y = source.y
    master.resize(Math.max(1, source.width), Math.max(1, source.height))
    master.fills = source.fills
    const children = source.children.slice()
    for (let i = 0; i < children.length; i++) master.appendChild(children[i])
    source.remove()
    return wrapLayer(master)
  }

  function SymbolInstance(opts) {
    const master = opts && (opts.master || (opts.symbolId ? figma.getNodeById(opts.symbolId) : null))
    const rawMaster = master && master._figmaNode ? master._figmaNode : master
    if (!rawMaster || typeof rawMaster.createInstance !== 'function') {
      throw new Error('SymbolInstance requires a master SymbolMaster')
    }
    const inst = rawMaster.createInstance()
    return attachCommon(inst, opts)
  }

  const Style = {
    FillType: { Color: 'Color', Gradient: 'Gradient', Pattern: 'Pattern' },
    GradientType: { Linear: 'Linear', Radial: 'Radial', Angular: 'Angular' },
    PatternFillType: { Fill: 'Fill', Fit: 'Fit', Stretch: 'Stretch', Tile: 'Tile' },
  }

  const ScaleOrigin = {
    TopLeft: 'TopLeft',
    TopRight: 'TopRight',
    BottomLeft: 'BottomLeft',
    BottomRight: 'BottomRight',
    Top: 'Top',
    Left: 'Left',
    Right: 'Right',
    Bottom: 'Bottom',
    Center: 'Center',
  }

  const UI = {
    INPUT_TYPE: { string: 'string', selection: 'selection' },
    message: function (msg) { figma.notify(String(msg ?? '')) },
    alert: function (title, msg) {
      const text = msg !== undefined ? String(title) + ': ' + String(msg) : String(title)
      console.log('[Sketch Alert] ' + text)
      figma.notify(text)
    },
    getInputFromUser: function (msg, opts, cb) {
      const callback = typeof opts === 'function' ? opts : cb
      const options = opts && typeof opts === 'object' ? opts : {}
      const message = String(msg ?? '')
      let syncResult = null
      try {
        syncResult = host('promptInputSync', { message: message, options: options })
      } catch (error) {
        if (isPromptSuspendError(error)) throw error
        if (typeof callback === 'function') { callback(error, undefined); return undefined }
        throw error
      }
      if (syncResult && syncResult.resolved) {
        const outcome = syncResult.outcome
        if (outcome && outcome.ok) {
          if (typeof callback === 'function') {
            callback(null, outcome.value)
            return undefined
          }
          return Promise.resolve(outcome.value)
        }
        const err = new Error(((outcome && outcome.code) || 'user_cancelled') + ': ' + ((outcome && outcome.message) || 'User cancelled input prompt'))
        if (typeof callback === 'function') {
          callback(err, undefined)
          return undefined
        }
        return Promise.reject(err)
      }
      if (typeof globalThis.__sketchPromptInput !== 'function') {
        const err = new Error('ui_input_unavailable: Interactive UI.getInputFromUser prompt is not available in this host')
        if (typeof callback === 'function') { callback(err, undefined); return undefined }
        throw err
      }
      pendingPrompts += 1
      return globalThis.__sketchPromptInput(message, options).then(function (value) {
        pendingPrompts = Math.max(0, pendingPrompts - 1)
        if (typeof callback === 'function') {
          try { callback(null, value) }
          catch (error) {
            if (isPluginClosedError(error)) { flushAndMaybeClose(); return value }
            flushAndMaybeClose(error)
            throw error
          }
        }
        flushAndMaybeClose()
        return value
      }, function (err) {
        pendingPrompts = Math.max(0, pendingPrompts - 1)
        if (typeof callback === 'function') {
          try { callback(err, undefined) }
          catch (error) {
            if (isPluginClosedError(error)) { flushAndMaybeClose(); return undefined }
            flushAndMaybeClose(error)
            throw error
          }
          flushAndMaybeClose()
          return undefined
        }
        flushAndMaybeClose()
        throw err
      })
    },
  }

  const Settings = {
    setLayerSettingForKey: function (layer, key, value) {
      const raw = layer && layer._figmaNode ? layer._figmaNode : layer
      if (raw && typeof raw.setPluginData === 'function') {
        raw.setPluginData('sketch:' + String(key), value === undefined ? '' : JSON.stringify(value))
      }
    },
    layerSettingForKey: function (layer, key) {
      const raw = layer && layer._figmaNode ? layer._figmaNode : layer
      if (!raw || typeof raw.getPluginData !== 'function') return undefined
      const stored = raw.getPluginData('sketch:' + String(key))
      if (!stored) return undefined
      try { return JSON.parse(stored) } catch (_e) { return stored }
    },
    setDocumentSettingForKey: function (_doc, key, value) {
      figma.root.setPluginData('sketchDoc:' + String(key), value === undefined ? '' : JSON.stringify(value))
    },
    documentSettingForKey: function (_doc, key) {
      const stored = figma.root.getPluginData('sketchDoc:' + String(key))
      if (!stored) return undefined
      try { return JSON.parse(stored) } catch (_e) { return stored }
    },
    setSettingForKey: function (key, value) {
      const k = String(key)
      if (value === undefined) {
        delete appSettings[k]
        if (figma.clientStorage && typeof figma.clientStorage.deleteAsync === 'function') {
          pendingSettingWrites.push(figma.clientStorage.deleteAsync(SETTING_PREFIX + k))
        }
      } else {
        appSettings[k] = value
        if (figma.clientStorage && typeof figma.clientStorage.setAsync === 'function') {
          pendingSettingWrites.push(figma.clientStorage.setAsync(SETTING_PREFIX + k, value))
        }
      }
    },
    settingForKey: function (key) {
      return appSettings[String(key)]
    },
    setSessionVariable: function (key, value) {
      const k = String(key)
      if (value === undefined) {
        host('sketchSessionVariableDelete', { key: k })
      } else {
        host('sketchSessionVariableSet', { key: k, value: value })
      }
    },
    sessionVariable: function (key) {
      const stored = host('sketchSessionVariableGet', { key: String(key) })
      return stored && stored.found ? stored.value : undefined
    },
    getSessionVariable: function (key) {
      const stored = host('sketchSessionVariableGet', { key: String(key) })
      return stored && stored.found ? stored.value : undefined
    },
  }

  let keepAliveCount = 0
  const Async = {
    createFiber: function () {
      keepAliveCount += 1
      return {
        cleanup: function () {
          keepAliveCount = Math.max(0, keepAliveCount - 1)
          flushAndMaybeClose()
        },
        onCleanup: function (_fn) {},
      }
    },
    hasActiveFibers: function () { return hasPendingWork() },
  }

  function findLayers(query, container) {
    const q = String(query || '').trim()
    const root = container && container._figmaNode ? container._figmaNode : figma.currentPage
    const pages = root.type === 'DOCUMENT' ? (figma.root.children || []) : [root]
    const out = []
    const nameMatch = /^\[name=["']?([^"'\]]+)["']?\]$/i.exec(q)
    const idMatch = /^\[id=["']?([^"'\]]+)["']?\]$/i.exec(q) || /^#([\w.-]+)$/.exec(q)
    for (let i = 0; i < pages.length; i++) {
      const matches = pages[i].findAll(function (node) {
        if (!q || q === '*') return true
        if (nameMatch) return node.name === nameMatch[1]
        if (idMatch) return node.id === idMatch[1]
        return sketchTypeOf(node) === q
      })
      for (let j = 0; j < matches.length; j++) out.push(wrapLayer(matches[j]))
    }
    return out
  }

  function exportLayers(layers, opts) {
    const options = opts == null ? {} : opts
    if (typeof options !== 'object' || Array.isArray(options)) throw new Error('invalid_value: sketch.export options must be an object')
    if (options.output !== false) throw new Error('unsupported_api: sketch.export requires output: false; file export is unavailable')
    const list = Array.isArray(layers) ? layers : [layers]
    function single(value, fallback, field) {
      if (value === undefined) return fallback
      const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [value]
      if (entries.length === 0) return fallback
      if (entries.length !== 1) throw new Error('unsupported_api: sketch.export only supports a single ' + field + ' in memory')
      return entries[0]
    }
    let selectedFormat, size
    const presets = options.exportFormats
    if (presets !== undefined && !Array.isArray(presets)) throw new Error('invalid_value: exportFormats must be an array')
    if (presets && presets.length) {
      const preset = single(presets, null, 'export preset')
      if (!preset || typeof preset !== 'object' || Array.isArray(preset)) throw new Error('invalid_value: expected a Sketch export preset')
      selectedFormat = preset.fileFormat === undefined ? 'png' : preset.fileFormat
      size = preset.size === undefined ? 1 : preset.size
    } else {
      selectedFormat = single(options.formats, 'png', 'format')
      size = single(options.scales, 1, 'size')
    }
    if (typeof selectedFormat !== 'string') throw new Error('invalid_value: sketch.export format must be a string')
    let format = selectedFormat.trim().toUpperCase()
    if (format === 'JPEG') format = 'JPG'
    if (format !== 'PNG' && format !== 'JPG' && format !== 'PDF' && format !== 'SVG') {
      throw new Error('unsupported_api: sketch.export supports PNG, JPG, PDF and SVG in memory')
    }
    const match = typeof size === 'string' ? /^(\d+(?:\.\d*)?|\.\d+)([xwh]?)$/i.exec(size.trim()) : null
    const value = match ? Number(match[1]) : typeof size === 'number' ? size : NaN
    if (!Number.isFinite(value) || value <= 0) throw new Error('invalid_value: sketch.export needs a positive finite size')
    const unit = match ? match[2].toLowerCase() : ''
    const settings = { format: format, constraint: { type: unit === 'w' ? 'WIDTH' : unit === 'h' ? 'HEIGHT' : 'SCALE', value: value } }
    const objects = list.map(function (item) {
      const raw = item && item._figmaNode ? item._figmaNode : item
      if (!raw || typeof raw.exportAsync !== 'function') throw new Error('invalid_value: sketch.export requires layer objects')
      return raw
    })
    const results = objects.map(function (raw) { return raw.exportAsync(settings) })
    return Array.isArray(layers) ? Promise.all(results) : results[0]
  }


  const Layer = {
    MaskMode: Object.freeze({ Outline: 'outline', Alpha: 'alpha' }),
  }
  ShapePath.MaskMode = Layer.MaskMode
  Shape.MaskMode = Layer.MaskMode
  Group.MaskMode = Layer.MaskMode

  const Document = {
    getSelectedDocument: makeDocument,
    getDocuments: function () { return [makeDocument()] },
    fromNative: function (nativeObj) {
      if (!nativeObj || nativeObj.type === 'Document') return makeDocument()
      return dom.fromNative(nativeObj)
    },
  }

  const dom = {
    Document: Document,
    Layer: Layer,
    Page: Page,
    Artboard: Artboard,
    Group: Group,
    Shape: Shape,
    ShapePath: ShapePath,
    Rectangle: Rectangle,
    Slice: Slice,
    Image: Image,
    Text: Text,
    SymbolMaster: SymbolMaster,
    SymbolInstance: SymbolInstance,
    Style: Style,
    ScaleOrigin: ScaleOrigin,
    find: findLayers,
    export: exportLayers,
    getSelectedDocument: makeDocument,
    // Sketch exposes these names through both sketch and sketch/dom. The
    // presence of a type name does not admit the corresponding native API.
    Types: Object.freeze(Object.fromEntries([
      'Group', 'Page', 'Artboard', 'Shape', 'Style', 'Blur', 'Border',
      'BorderOptions', 'BorderSides', 'Fill', 'Gradient', 'GradientStop',
      'Shadow', 'Image', 'Text', 'Document', 'Library', 'StackLayout',
      'SymbolMaster', 'SymbolInstance', 'Override', 'ImageData', 'Flow',
      'HotSpot', 'ImportableObject', 'SharedStyle', 'DataOverride',
      'ShapePath', 'Slice', 'ExportFormat', 'CurvePoint', 'ColorAsset',
      'GradientAsset', 'Swatch', 'VariantProperty',
    ].map(function (type) { return [type, type] }))),
    fromNative: function (nativeObj) {
      if (!nativeObj) return makeDocument()
      if (nativeObj.type === 'Document') return nativeObj
      if (nativeObj._figmaNode) return wrapLayer(nativeObj._figmaNode)
      if (nativeObj.id) return wrapLayer(figma.getNodeById(nativeObj.id) || nativeObj)
      return makeDocument()
    },
  }

  const DataSupplier = {
    registerDataSupplier: function () {},
    deregisterDataSuppliers: function () {},
  }

  const sketch = Object.assign({}, dom, {
    dom: dom,
    UI: UI,
    Settings: Settings,
    async: Async,
    DataSupplier: DataSupplier,
    find: findLayers,
    export: exportLayers,
    getLibraries: function () { return [] },
    getStringFromUser: function () {
      throw new Error('unsupported_api: synchronous Sketch getStringFromUser prompts are unavailable; use UI.getInputFromUser')
    },
    version: { sketch: '101.0', api: '1.0.0' },
  })
  // Legacy Sketch API 1.x property (context.api().selectedDocument), used by
  // released plugins such as Groupie (#4249). Defined as a getter so every read
  // sees the current active document facade.
  Object.defineProperty(sketch, 'selectedDocument', { enumerable: true, get: makeDocument })

  const __cocoaBridge = __installSketchCocoaBridge({
    host: host,
    textOf: function (value) {
      if (value && typeof value === 'object' && typeof value.__sketchText === 'string') return value.__sketchText
      return String(value == null ? '' : value)
    },
    toArray: __sketchToArray,
    makeClassToken: __makeClassToken,
    makeList: legacyList,
    getCurrentDocument: makeDocument,
    getLegacySelection: legacySelection,
    createFiber: Async.createFiber,
  })

  return {
    sketch: sketch,
    dom: dom,
    ui: UI,
    settings: Settings,
    async: Async,
    makeContextDocument: makeContextDocument,
    flushDetachedLegacyNodes: flushDetachedLegacyNodes,
    legacySelection: legacySelection,
    makeNSString: __cocoaBridge.makeNSString,
    hydrateSettings: hydrateSettings,
    waitUntilDone: function () {
      return new Promise(function (resolve, reject) {
        if (drainError !== null) {
          const error = drainError
          drainError = null
          reject(error)
          return
        }
        if (!hasPendingWork() && !pendingSettingWrites.length) { resolve(); return }
        onDrain = resolve
        onDrainReject = reject
        flushAndMaybeClose()
      })
    },
  }
}
`

export function buildSketchPluginBundle(
  manifestRaw: unknown,
  scriptFiles: ReadonlyMap<string, string>,
  sketchResources: ReadonlyMap<string, Uint8Array> = new Map(),
): PluginBundle {
  const parsed = parseSketchManifest(manifestRaw)
  const expandedScripts = new Map<string, string>()
  let totalBytes = 0
  const encoder = new TextEncoder()
  for (const [path, code] of scriptFiles) {
    const isJson = /\.json$/i.test(path)
    const expanded = !isJson && code.includes('@import') ? expandSketchCocoaImports(path, scriptFiles) : code
    const size = encoder.encode(expanded).byteLength
    totalBytes += size
    if (size > PLUGIN_LIMITS.mainBytes || totalBytes > PLUGIN_LIMITS.mainBytes) {
      throw new PluginApiError('plugin_too_large', `${path} exceeds plugin script budget`)
    }
    expandedScripts.set(path, expanded)
  }
  scriptFiles = expandedScripts
  for (const cmd of parsed.commands) {
    if (!scriptFiles.has(cmd.script)) {
      throw new PluginApiError(
        'missing_source',
        `Sketch plugin "${parsed.name}" is missing command script "${cmd.script}"`,
      )
    }
  }

  const moduleEntries: string[] = []
  for (const [relPath, source] of scriptFiles) {
    const isJson = /\.json$/i.test(relPath)
    if (isJson) {
      try {
        JSON.parse(source)
      } catch {
        // A package may contain unrelated JSONC (tsconfig.json, editor
        // settings). Do not abort the whole plugin; JSON modules that the
        // plugin actually imports are still validated when parsed.
        continue
      }
      moduleEntries.push(`${JSON.stringify(relPath)}: function(module) { module.exports = ${source}; }`)
    } else {
      const objc = detectCocoaScriptObjCSyntax(source)
      if (objc) {
        const reason = `unsupported_api: Sketch script "${relPath}" uses CocoaScript Objective-C selector syntax (${objc.snippet} at line ${objc.line}), which is not supported in this isolated JavaScript host`
        moduleEntries.push(
          `${JSON.stringify(relPath)}: function() { throw new Error(${JSON.stringify(reason)}); }`,
        )
        continue
      }
      // Lexical exports take precedence over the selected script's receiver.
      // Never read arbitrary properties of the receiver during module initialization.
      const handlerHooks = parsed.commands
        .filter(c => c.script === relPath)
        .flatMap(c => c.supplierActions ? Object.values(c.supplierActions) : [c.handler])
        .filter((h, idx, arr) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(h) && arr.indexOf(h) === idx)
        .map(h => {
          const key = JSON.stringify(h)
          return `{ const __pluginExportDescriptor = __ownDescriptor(exports, ${key}); if (typeof ${h} === 'function' && (__pluginExportDescriptor === undefined || (__hasOwn(__pluginExportDescriptor, 'value') && __pluginExportDescriptor.value === undefined))) { exports[${key}] = ${h}; } }`
        })
        .join('\n')
      moduleEntries.push(
        `${JSON.stringify(relPath)}: function(module, exports, require, context, log, print) {\n${source}\n${handlerHooks}\n}`,
      )
    }
  }

  const supplier = parsed.commands[0].supplierActions
  const commandsJson = JSON.stringify(parsed.commands)
  const main = `${SKETCH_EVENTS_SHIM}
${SKETCH_COCOA_BRIDGE_SHIM}
${SKETCH_RUNTIME_SHIM}
(async function() {
  const __rt = __createSketchRuntime(figma)
  await __rt.hydrateSettings()
  const __childProcess = __createSketchChildProcess(host)
  const __fs = __createSketchFs(host)
  const __events = __createSketchEvents()
  const __builtins = Object.assign(Object.create(null), {
    'sketch': __rt.sketch,
    'sketch/dom': __rt.dom,
    'sketch/ui': __rt.ui,
    'sketch/settings': __rt.settings,
    'sketch/async': __rt.async,
    'events': __events,
    'node:events': __events,
    'util': __createSketchUtil(),
    'path': __createSketchPath(),
    '@skpm/child_process': __childProcess,
    'child_process': __childProcess,
    '@skpm/fs': __fs,
    'fs': __fs,
    '@skpm/dialog': Object.freeze({ showMessageBox: function (options) { __rt.ui.message(options && options.message ? options.message : ''); return { response: 0 } } }),
  })
  const __modules = Object.assign(Object.create(null), {
    ${moduleEntries.join(',\n    ')}
  })
  const __cache = Object.create(null)
  ${supplier ? 'const __supplier = ' + JSON.stringify(supplier) + ';' + SKETCH_TEXT_SUPPLIER_SHIM : ''}
  const __apply = Reflect.apply
  const __ownDescriptor = Object.getOwnPropertyDescriptor
  const __hasOwn = Object.hasOwn

  function __normalizePath(baseDir, request) {
    const combined = (baseDir ? baseDir + '/' + request : request).split('/')
    const out = []
    for (let i = 0; i < combined.length; i++) {
      const seg = combined[i]
      if (!seg || seg === '.') continue
      if (seg === '..') out.pop()
      else out.push(seg)
    }
    return out.join('/')
  }

  function __makeRequire(fromFile, context) {
    const slash = fromFile.lastIndexOf('/')
    const baseDir = slash < 0 ? '' : fromFile.slice(0, slash)
    return function require(spec) {
      const key = String(spec)
      if (Object.prototype.hasOwnProperty.call(__builtins, key)) return __builtins[key]
      const normalized = __normalizePath(baseDir, key.replace(/^\\.\\//, ''))
      const candidates = [normalized, normalized + '.js', normalized + '.json', normalized + '/index.js']
      let resolved = null
      for (let i = 0; i < candidates.length; i++) {
        if (Object.prototype.hasOwnProperty.call(__modules, candidates[i])) { resolved = candidates[i]; break }
      }
      if (!resolved) throw new Error('Cannot find Sketch module "' + key + '"')
      if (Object.prototype.hasOwnProperty.call(__cache, resolved)) return __cache[resolved].module.exports
      const mod = { exports: {} }
      // skpm uses the script's top-level receiver for declared entry points.
      // Do not give a command or dependency the shared module table as "this".
      const receiver = Object.create(null)
      __cache[resolved] = { module: mod, receiver }
      const logFn = function() { console.log.apply(console, arguments) }
      const requireFn = __makeRequire(resolved, context)
      Object.assign(receiver, { exports: mod.exports, module: mod, require: requireFn, context })
      __apply(__modules[resolved], receiver, [mod, mod.exports, requireFn, context, logFn, logFn])
      return mod.exports
    }
  }

  const __sketchMeta = ${JSON.stringify({ name: parsed.name, id: parsed.id, version: parsed.version })}
  const __commands = ${commandsJson}
  const __wanted = figma.command
  let __selected = __commands[0]
  if (__wanted) {
    let matched = false
    for (let i = 0; i < __commands.length; i++) {
      if (__commands[i].identifier === __wanted) { __selected = __commands[i]; matched = true; break }
    }
    if (!matched) {
      for (let i = 0; i < __commands.length; i++) {
        const actions = __commands[i].actions
        if (actions && typeof actions === 'object' && __hasOwn(actions, __wanted) && typeof actions[__wanted] === 'string') {
          __selected = Object.assign({}, __commands[i], { handler: actions[__wanted] })
          break
        }
      }
    }
  }
  const __doc = __rt.makeContextDocument()
  const __actionContext = (function () {
    const raw = typeof __pluginMeta === 'object' && __pluginMeta && __pluginMeta.actionContext && typeof __pluginMeta.actionContext === 'object'
      ? Object.assign({}, __pluginMeta.actionContext) : null
    if (!raw) return { document: __doc, oldSelection: [], newSelection: __doc.selectedLayers.layers }
    if (Array.isArray(raw.exports)) {
      raw.exports = raw.exports.map(function (item) {
        if (!item || typeof item !== 'object') return item
        const format = item.format !== undefined ? item.format : item.request && typeof item.request === 'object' ? item.request.format : ''
        return Object.assign({}, item, {
          path: item.path,
          request: { format: function () { return String(format == null ? '' : format) } },
        })
      })
    }
    return raw
  })()
  const __legacyCommandValue = function(value) {
    const boxed = __rt.makeNSString(value)
    const method = function() { return boxed }
    method.toString = function() { return String(value) }
    method.valueOf = function() { return String(value) }
    method[Symbol.toPrimitive] = function() { return String(value) }
    method.UTF8String = function() { return boxed.UTF8String() }
    method.isKindOfClass = function(cls) { return boxed.isKindOfClass(cls) }
    method.isMemberOfClass = function(cls) { return boxed.isMemberOfClass(cls) }
    method.isEqualToString = function(other) { return boxed.isEqualToString(other) }
    return method
  }
  const __context = {
    document: __doc,
    selection: __rt.legacySelection(),
    command: {
      identifier: __legacyCommandValue(__selected.identifier),
      name: __legacyCommandValue(__selected.name),
    },
    actionContext: __actionContext,
    plugin: {
      identifier: function () { return __sketchMeta.id },
      name: function () { return __sketchMeta.name },
      version: function () { return __sketchMeta.version },
      urlForResourceNamed: function (name) { return __sketchResourceUrl(name) },
    },
    scriptPath: 'Contents/Sketch/' + __selected.script,
    api: function() { return __rt.sketch },
  }
  globalThis.context = __context
  globalThis.log = function() { console.log.apply(console, arguments) }
  globalThis.print = globalThis.log
  // Call-time Cocoa bridge stub (#4281): preserves empty-selection early exits
  // while reporting an explicit unsupported_api error when a plugin invokes
  // native macOS Cocoa classes such as NSPasteboard.
  globalThis.NSClassFromString = function(className) {
    const name = String(className || '')
    throw new Error('unsupported_api: Native macOS Cocoa class "' + name + '" via NSClassFromString is not supported in Futureox Design')
  }

  const __exported = __makeRequire('', __context)(__selected.script)
  ${supplier ? 'return __invokeSupplier(__exported, __context, __wanted)' : ''}
  let __fn = null
  let __fnReceiver
  if (typeof __exported === 'function') __fn = __exported
  else if (__exported && typeof __exported[__selected.handler] === 'function') __fn = __exported[__selected.handler]
  else if (__exported && typeof __exported.default === 'function') __fn = __exported.default
  else if (__exported && typeof __exported.onRun === 'function') __fn = __exported.onRun
  if (!__fn) {
    // Consult only the selected script's own declared handler. Accessors and
    // prototype handlers do not participate, and require() still returns exports.
    const receiver = __cache[__selected.script].receiver
    const descriptor = __ownDescriptor(receiver, __selected.handler)
    if (descriptor && __hasOwn(descriptor, 'value') && typeof descriptor.value === 'function') {
      __fn = descriptor.value
      __fnReceiver = receiver
    }
  }
  if (!__fn) throw new Error('Sketch command handler "' + __selected.handler + '" was not exported by ' + __selected.script)

  const __ret = __fnReceiver ? __apply(__fn, __fnReceiver, [__context]) : __fn(__context)
  if (__ret && typeof __ret.then === 'function') {
    await __ret
  }
  await __rt.waitUntilDone()
  __rt.flushDetachedLegacyNodes()
  figma.closePlugin()
})().catch(function(error) {
  throw error
});
`

  const manifestCommands: PluginCommand[] = supplier
    ? Object.keys(supplier).filter(action => action !== 'Startup' && action !== 'Shutdown')
      .map(action => ({ name: action.replace(/([a-z])([A-Z])/g, '$1 $2'), command: action }))
    : parsed.commands.length > 1
      ? parsed.commands.map(c => ({ name: c.name, command: c.identifier }))
      : []

  const manifest: PluginManifest = {
    name: parsed.name,
    id: parsed.id,
    api: '1.0.0',
    main: '__sketch_entry__.js',
    ui: null,
    editorType: ['figma'],
    capabilities: [],
    codegenLanguages: [],
    parameters: [],
    commands: manifestCommands,
    networkIgnored: false,
    networkDomains: [],
    permissionsIgnored: [],
  }

  return {
    manifest,
    main,
    ui: null,
    sketchAdapter: true,
    ...(sketchResources.size ? { sketchResources } : {}),
  }
}
