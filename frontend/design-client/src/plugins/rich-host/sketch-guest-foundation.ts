/** Constant Sketch guest helpers; interpolated into the existing isolated runtime. */
export const SKETCH_GUEST_FOUNDATION = String.raw`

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

// Restricted os / node:os compatibility for local Sketch plugins. Only fixed
// virtual macOS Sketch platform values and EOL are exposed; no host paths,
// environment, process, network, memory, CPU, or user data is read.
function __createSketchOs() {
  const os = Object.create(null)
  os.EOL = '\n'
  os.platform = function () { return 'darwin' }
  os.type = function () { return 'Darwin' }
  os.arch = function () { return 'arm64' }
  os.release = function () { return '23.0.0' }
  return Object.freeze(os)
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
  function dictionaryKey(key) {
    const name = String(key)
    if (!name || name === '__proto__' || name === 'prototype' || name === 'constructor')
      throw new Error('invalid_value: Invalid dictionary key')
    return name
  }
  function putDictionaryValue(target, name, value) {
    Object.defineProperty(target, name, { value: value, writable: true, configurable: true, enumerable: true })
  }
  function makeDictionary() {
    return {
      setValue_forKeyPath: function (value, keyPath) {
        const parts = String(keyPath).split('.').map(dictionaryKey)
        let target = this
        for (let i = 0; i < parts.length - 1; i++) {
          const key = parts[i]
          if (!Object.prototype.hasOwnProperty.call(target, key) || !target[key] || typeof target[key] !== 'object')
            putDictionaryValue(target, key, Object.create(null))
          target = target[key]
        }
        putDictionaryValue(target, parts[parts.length - 1], value)
        return this
      },
      setObject_forKey: function (value, key) { putDictionaryValue(this, dictionaryKey(key), value); return this },
      objectForKey: function (key) { const name = String(key); return Object.prototype.hasOwnProperty.call(this, name) ? this[name] : null },
      valueForKey: function (key) { const name = String(key); return Object.prototype.hasOwnProperty.call(this, name) ? this[name] : null },
      allKeys: function () { return Object.keys(this) },
    }
  }
  globalThis.NSDictionary = {
    dictionaryWithDictionary: function (value) {
      const result = makeDictionary()
      if (value && typeof value === 'object') {
        Object.keys(value).forEach(function (key) { putDictionaryValue(result, dictionaryKey(key), value[key]) })
      }
      return result
    },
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
  globalThis.NSStringFromClass = function (value) {
    if (value && typeof value === 'object' && typeof value.__sketchClass === 'string') return value.__sketchClass
    return String(value == null ? '' : value)
  }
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
    // Virtual resource URL metadata; never used to load native frameworks (#5785).
    resourceURL: function () { return __makeSketchResourceUrl('Contents/Resources') },
    bundlePath: function () { return 'Contents' },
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
  if (typeof __installSketchBundleDataApis === 'function') {
    __installSketchBundleDataApis(host, textOf, makeData)
  }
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
    const bytes = base64 ? figma.base64Decode(base64) : new Uint8Array(0)
    if (encoding && encoding !== 'buffer') {
      const enc = String(encoding).toLowerCase()
      if (enc === 'base64') return base64
      if (enc === 'utf8' || enc === 'utf-8') {
        if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') return Buffer.from(bytes).toString('utf8')
        if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes)
        return utf8DecodeBytes(bytes)
      }
      let out = ''
      for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
      return out
    }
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
`
