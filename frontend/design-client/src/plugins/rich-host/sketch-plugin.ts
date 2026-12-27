import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import { translateCocoaScriptObjCSyntax, type CocoaScriptObjCSyntax } from './sketch-syntax'
import type { PluginBundle, PluginCommand, PluginManifest } from './manifest'
import { expandSketchCocoaImports } from './sketch-cocoa-imports'
import { SKETCH_EVENTS_SHIM } from './sketch-events'
import { SKETCH_TEXT_SUPPLIER_SHIM } from './sketch-text-supplier'
import { SKETCH_BUFFER_SHIM } from './sketch-buffer'
import { SKETCH_QUERYSTRING_SHIM } from './sketch-querystring'
import { SKETCH_COCOA_BRIDGE_SHIM } from './sketch-cocoa-bridge'
import { SKETCH_COCOA_DIALOG_SHIM } from './sketch-cocoa-dialog'
import { SKETCH_COCOA_PANEL_SHIM } from './sketch-cocoa-panel'
import { SKETCH_LEGACY_COMMAND_COMPAT_SOURCE } from './sketch-legacy-command-compat'
import { SKETCH_LEGACY_FRAME_RESIZE_SOURCE } from './sketch-legacy-frame-resize'
import { buildSketchBundleFileMap, SKETCH_BUNDLE_DATA_SHIM } from './sketch-bundle-files'
import { SKETCH_LEGACY_TOP_LEVEL_HELPER } from './sketch-legacy-entry'
import { resolveSketchScriptPaths, type SketchCaseRepairOptions } from './sketch-script-case-repair'
import { utf8ByteLength } from '../../shared/encoding'
import {
  buildSketchManifestAdmission, isSketchManifestObject, parseSketchManifestValue, validateSketchCommandIndex,
  validateSketchManifestSubset, type SketchCommandIndex, type SketchCommandSpec, type SketchManifestSubsetInfo,
} from '../../../../design-desktop/src/sketch-manifest-admission.mjs'
import { adaptOriginalSketchPalettesFiles } from './sketch-palettes'
import { adaptOriginalPaddySpacing } from './sketch-paddy-spacing'
import { adaptGlyphPaletteResourceBytes, GLYPH_PALETTE_RESOURCE } from '../../../../design-desktop/src/glyph-palette-offline.mjs'
import { adaptAutomateCharacterCount } from './sketch-automate-character-count'
import { SKETCH_PALETTE_SHIM } from './sketch-palette-shim'

export type { SketchCommandIndex, SketchCommandSpec, SketchManifestSubsetInfo }

export function isSketchPluginManifest(raw: unknown, manifestPath = ''): boolean {
  return isSketchManifestObject(raw, manifestPath)
}

export function isSketchBundleSourceFile(path: string): boolean {
  return /\.(?:m?js|cocoascript|sketchscript|json)$/i.test(path)
}

export function parseSketchManifest(raw: unknown): {
  name: string
  id: string
  version: string
  commands: SketchCommandSpec[]
  selectionFinished?: SketchCommandSpec
  selectionActionOnly?: true
} {
  const result = parseSketchManifestValue(raw)
  if (!result.ok) throw new PluginApiError(result.code, result.message)
  return result.parsed
}

import { SKETCH_RUNTIME_SHIM } from './sketch-runtime-shim'

const NATIVE_COCOA_SELECTOR_CLASSES = new Set([
  'NSOpenPanel', 'NSSavePanel', 'NSPanel', 'NSWindow', 'WKWebView', 'WKWebViewConfiguration',
  'WKUserContentController', 'NSPopUpButton', 'NSMenuItem', 'NSSlider', 'NSTextView', 'NSURL',
  'NSURLRequest', 'NSURLSession', 'NSURLConnection', 'NSWorkspace', 'NSApplication', 'NSFileHandle',
  'NSPasteboard',
])

function cocoaScriptCompatibilityReason(relPath: string, objc: CocoaScriptObjCSyntax) {
  const base = `unsupported_api: Original Sketch CocoaScript package is not compatible with this isolated JavaScript host: script "${relPath}" uses CocoaScript Objective-C selector syntax (${objc.snippet} at line ${objc.line})`
  if (!objc.receiver || !NATIVE_COCOA_SELECTOR_CLASSES.has(objc.receiver)) return base
  const detail = objc.receiver === 'NSOpenPanel'
    ? 'Cocoa NSOpenPanel local file chooser is not supported in this isolated Sketch plugin host'
    : objc.receiver === 'NSSavePanel'
      ? 'Cocoa NSSavePanel local save panel is not supported in this isolated Sketch plugin host'
      : `Native macOS Cocoa class ${objc.receiver} is not supported in this isolated Sketch plugin host`
  return `${base}; ${detail}. Use the document Export panel or a restricted local JavaScript adaptation instead.`
}

export type SketchBundleBuildOptions = SketchCaseRepairOptions & {
  /** Original manifest bytes before JSON parsing, used only for the bounded scan budget. */
  originalManifestBytes?: number
  sketchCommandPage?: number
  sketchCommandSelection?: readonly string[]
  sketchCommandIndex?: SketchCommandIndex
  sketchCommandSubset?: SketchManifestSubsetInfo
}

export type SketchBundleLoadOptions = Pick<SketchBundleBuildOptions, 'sketchCommandPage' | 'sketchCommandSelection' | 'repairSketchCase'>

export function buildSketchPluginBundle(
  manifestRaw: unknown,
  scriptFiles: ReadonlyMap<string, string>,
  sketchResources: ReadonlyMap<string, Uint8Array> = new Map(),
  options: SketchBundleBuildOptions = {},
): PluginBundle {
  let manifestForRuntime = manifestRaw
  let sketchCommandIndex: SketchCommandIndex | undefined
  let sketchCommandSubset: SketchManifestSubsetInfo | undefined
  if (isSketchPluginManifest(manifestRaw)) {
    const record = manifestRaw as Record<string, unknown>
    const rawCommandCount = Array.isArray(record.commands) ? record.commands.length : 0
    let originalBytes = options.originalManifestBytes
    if (originalBytes === undefined) {
      try {
        originalBytes = utf8ByteLength(JSON.stringify(manifestRaw))
      } catch {
        originalBytes = Number.POSITIVE_INFINITY
      }
    }
    if (options.sketchCommandIndex) {
      const validated = validateSketchCommandIndex(options.sketchCommandIndex)
      if (!validated.ok) throw new PluginApiError(validated.code, validated.message)
      sketchCommandIndex = validated.value
      sketchCommandSubset = validateSketchManifestSubset(options.sketchCommandSubset) ?? undefined
    } else if (originalBytes > PLUGIN_LIMITS.manifestBytes || rawCommandCount > PLUGIN_LIMITS.sketchManifestCommands) {
      const byLowercase = new Map<string, string | null>()
      for (const path of scriptFiles.keys()) {
        const lower = path.toLowerCase()
        byLowercase.set(lower, byLowercase.has(lower) ? null : path)
      }
      const admitted = buildSketchManifestAdmission(manifestRaw, {
        manifestBytes: PLUGIN_LIMITS.manifestBytes,
        scanBytes: PLUGIN_LIMITS.sketchManifestScanBytes,
        maxCommands: PLUGIN_LIMITS.sketchManifestCommands,
        maxIndexEntries: PLUGIN_LIMITS.sketchManifestIndexEntries,
        maxIndexBytes: PLUGIN_LIMITS.sketchManifestIndexBytes,
        originalManifestBytes: originalBytes,
        resolveScript: script => scriptFiles.has(script) ? script : byLowercase.get(script.toLowerCase()) ?? undefined,
        ...(options.sketchCommandPage === undefined ? {} : { page: options.sketchCommandPage }),
        ...(options.sketchCommandSelection === undefined ? {} : { selection: options.sketchCommandSelection }),
      })
      if (!admitted.ok) throw new PluginApiError(admitted.code, admitted.message)
      manifestForRuntime = admitted.manifest
      sketchCommandIndex = admitted.index
      sketchCommandSubset = admitted.subset
    } else if (originalBytes > PLUGIN_LIMITS.sketchManifestScanBytes) {
      throw new PluginApiError('plugin_too_large', 'Sketch manifest exceeds the local manifest scan limit')
    }
  }
  const parsedInput = parseSketchManifest(manifestForRuntime)
  const glyphHtml = sketchResources.get(GLYPH_PALETTE_RESOURCE)
  if (glyphHtml) {
    const adapted = adaptGlyphPaletteResourceBytes(parsedInput.id, GLYPH_PALETTE_RESOURCE, glyphHtml)
    if (adapted) sketchResources = new Map(sketchResources).set(GLYPH_PALETTE_RESOURCE, adapted)
  }
  scriptFiles = adaptOriginalSketchPalettesFiles(manifestForRuntime, scriptFiles) ?? scriptFiles
  scriptFiles = adaptOriginalPaddySpacing(manifestForRuntime, scriptFiles) ?? scriptFiles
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
  const resolved = resolveSketchScriptPaths(parsedInput, scriptFiles, options.repairSketchCase === true)
  const parsed = resolved.parsed
  const runtimeCommands = sketchCommandIndex?.commands ?? parsed.commands
  for (const cmd of runtimeCommands) {
    if (!scriptFiles.has(cmd.script)) {
      throw new PluginApiError(
        'missing_source',
        `Sketch plugin "${parsed.name}" is missing command script "${cmd.script}"`,
      )
    }
  }
  const selectionSpec = parsed.selectionFinished ?? null

  const moduleEntries: string[] = []
  const lazyModules: string[] = []
  for (const [relPath, scriptSource] of scriptFiles) {
    const isJson = /\.json$/i.test(relPath)
    if (isJson) {
      try {
        JSON.parse(scriptSource)
      } catch {
        // A package may contain unrelated JSONC (tsconfig.json, editor
        // settings). Do not abort the whole plugin; JSON modules that the
        // plugin actually imports are still validated when parsed.
        continue
      }
      const jsonLiteral = JSON.stringify(scriptSource).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
      moduleEntries.push(`${JSON.stringify(relPath)}: function(module) { module.exports = __jsonParse(${jsonLiteral}); }`)
    } else {
      const translation = translateCocoaScriptObjCSyntax(adaptAutomateCharacterCount(parsed.id, parsed.version, relPath, scriptSource))
      if (!translation.ok) {
        const reason = cocoaScriptCompatibilityReason(relPath, translation.unsupported)
        moduleEntries.push(
          `${JSON.stringify(relPath)}: function() { throw new Error(${JSON.stringify(reason)}); }`,
        )
        continue
      }
      const source = translation.code
      // Lexical exports take precedence over the selected script's receiver.
      // Never read arbitrary properties of the receiver during module initialization.
      const handlerNames = runtimeCommands
        .filter(c => c.script === relPath)
        .flatMap(c => c.supplierActions ? Object.values(c.supplierActions) : [c.handler, ...(c.setUp ? [c.setUp] : []), ...(c.tearDown ? [c.tearDown] : []), ...Object.values(c.actions ?? {})])
      if (selectionSpec?.script === relPath) handlerNames.push(selectionSpec.handler)
      const handlerHooks = handlerNames
        .filter((h, idx, arr) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(h) && !Object.hasOwn(Object.prototype, h) && h !== '__proto__' && h !== 'prototype' && arr.indexOf(h) === idx)
        .map(h => {
          const key = JSON.stringify(h)
          return `{ const __pluginExportDescriptor = __futureoxOwnDescriptor(exports, ${key}); if (typeof ${h} === 'function' && ${h} !== globalThis[${key}] && (__pluginExportDescriptor === undefined || (__futureoxHasOwn(__pluginExportDescriptor, 'value') && __pluginExportDescriptor.value === undefined))) { exports[${key}] = ${h}; } else if (typeof ${h} !== 'undefined' && typeof ${h} !== 'function' && __futureoxSelectedHandler === ${key}) { __futureoxMarkNonFunction(); } }`
        })
        .join('\n')
      // Unrequired sibling scripts must not parse-fail the whole package when
      // one unrelated legacy file has malformed syntax. Each module factory is
      // compiled lazily on require inside the same QuickJS sandbox.
      lazyModules.push(`${JSON.stringify(relPath)}: ${JSON.stringify(`${source}\n${handlerHooks}\n`)}`)
    }
  }

  const sketchBundleFiles = buildSketchBundleFileMap(manifestForRuntime, scriptFiles)
  const supplier = runtimeCommands.find(c => c.supplierActions)?.supplierActions
  const commandsJson = JSON.stringify(runtimeCommands)
  const sketchMetaJson = JSON.stringify({ name: parsed.name, id: parsed.id, version: parsed.version })
  const main = `${SKETCH_EVENTS_SHIM}
${SKETCH_BUFFER_SHIM}
${SKETCH_QUERYSTRING_SHIM}
${SKETCH_COCOA_BRIDGE_SHIM}
${SKETCH_COCOA_DIALOG_SHIM}
${SKETCH_COCOA_PANEL_SHIM}
${SKETCH_LEGACY_COMMAND_COMPAT_SOURCE}
${SKETCH_BUNDLE_DATA_SHIM}
${SKETCH_LEGACY_TOP_LEVEL_HELPER}
${SKETCH_PALETTE_SHIM}
${SKETCH_RUNTIME_SHIM}
${SKETCH_LEGACY_FRAME_RESIZE_SOURCE}
(async function() {
  let __entryTracker = null
  const __rt = __createSketchRuntime(figma, function () { if (__entryTracker) __entryTracker.markApiActivity() }, ${sketchMetaJson})
  const __sketchCocoaSend = __rt.cocoaSendSelector
  await __rt.hydrateSettings()
  const __childProcess = __createSketchChildProcess(host)
  const __fs = __createSketchFs(host)
  const __events = __createSketchEvents()
  const __buffer = __createSketchBuffer()
  const __querystring = __createSketchQuerystring()
  const __os = __createSketchOs()
  if (typeof globalThis.Buffer === 'undefined') globalThis.Buffer = __buffer.Buffer
  const __builtins = Object.assign(Object.create(null), {
    'sketch': __rt.sketch,
    'sketch/dom': __rt.dom,
    'sketch/ui': __rt.ui,
    'sketch/settings': __rt.settings,
    'sketch/async': __rt.async,
    'events': __events,
    'node:events': __events,
    'buffer': __buffer,
    'node:buffer': __buffer,
    'querystring': __querystring,
    'node:querystring': __querystring,
    'os': __os,
    'node:os': __os,
    'util': __createSketchUtil(),
    'path': __createSketchPath(),
    '@skpm/child_process': __childProcess,
    'child_process': __childProcess,
    '@skpm/fs': __fs,
    'fs': __fs,
    '@skpm/dialog': Object.freeze({ showMessageBox: function (options) { __rt.ui.message(options && options.message ? options.message : ''); return { response: 0 } } }),
    'futureox/palette': __rt.palette,
  })
  const __jsonParse = JSON.parse
  const __modules = Object.assign(Object.create(null), {
    ${moduleEntries.join(',\n    ')}
  })
  const __lazyModules = Object.assign(Object.create(null), {
    ${lazyModules.join(',\n    ')}
  })
  const __moduleFactories = Object.create(null)
  const __cache = Object.create(null)
  ${supplier ? 'const __supplier = ' + JSON.stringify(supplier) + ';' + SKETCH_TEXT_SUPPLIER_SHIM : ''}
  const __apply = Reflect.apply
  const __Function = Function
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
        if (Object.prototype.hasOwnProperty.call(__modules, candidates[i]) || Object.prototype.hasOwnProperty.call(__lazyModules, candidates[i])) { resolved = candidates[i]; break }
      }
      if (!resolved) throw new Error('Cannot find Sketch module "' + key + '"')
      if (Object.prototype.hasOwnProperty.call(__cache, resolved)) return __cache[resolved].module.exports
      const mod = { exports: {} }
      const initialExports = mod.exports
      // skpm uses the script's top-level receiver for declared entry points.
      // Do not give a command or dependency the shared module table as "this".
      const receiver = Object.create(null)
      __cache[resolved] = { module: mod, receiver, initialExports }
      const logFn = function() { console.log.apply(console, arguments) }
      const requireFn = __makeRequire(resolved, context)
      Object.assign(receiver, { exports: mod.exports, module: mod, require: requireFn, context })
      if (__entryTracker) __entryTracker.enterModule(resolved)
      try {
        if (Object.prototype.hasOwnProperty.call(__lazyModules, resolved)) {
          let factory = __moduleFactories[resolved]
          if (!factory) {
            try {
              factory = __Function(
                'module', 'exports', 'require', 'context', 'log', 'print', '__sketchCocoaSend',
                '__futureoxOwnDescriptor', '__futureoxHasOwn', '__futureoxSelectedHandler', '__futureoxMarkNonFunction',
                __lazyModules[resolved],
              )
            } catch (error) {
              throw new Error('invalid_plugin: Sketch script "' + resolved + '" is not valid JavaScript: ' + String(error && error.message || error))
            }
            __moduleFactories[resolved] = factory
          }
          __apply(factory, receiver, [mod, mod.exports, requireFn, context, logFn, logFn, __sketchCocoaSend,
            __ownDescriptor, __hasOwn, __selected && __selected.handler, __futureoxMarkNonFunction])
        } else {
          __apply(__modules[resolved], receiver, [mod, mod.exports, requireFn, context, logFn, logFn])
        }
      } finally {
        if (__entryTracker) __entryTracker.leaveModule()
      }
      return mod.exports
    }
  }

  const __sketchMeta = ${sketchMetaJson}
  const __commands = ${commandsJson}
  const __wanted = figma.command
  const __selectionEvent = typeof __pluginMeta === 'object' && __pluginMeta && __pluginMeta.sketchSelection
  const __selectionHandler = ${JSON.stringify(selectionSpec)}
  let __selected = __commands[0] || null
  if (__selectionEvent) {
    if (!__selectionHandler) throw new Error('unsupported_api: No local Sketch selection handler is available')
    __selected = __selectionHandler
  } else if (!__selected) {
    throw new Error('unsupported_api: Sketch SelectionChanged action handlers are not supported as commands')
  } else if (__wanted) {
    let matched = false
    for (let i = 0; i < __commands.length; i++) {
      if (__commands[i].identifier === __wanted) { __selected = __commands[i]; matched = true; break }
    }
    if (!matched) {
      for (let i = 0; i < __commands.length; i++) {
        const actions = __commands[i].actions
        if (actions && typeof actions === 'object' && __hasOwn(actions, __wanted) && typeof actions[__wanted] === 'string') {
          __selected = Object.assign({}, __commands[i], { handler: actions[__wanted], defaultRunHandler: false })
          matched = true
          break
        }
      }
    }
    if (!matched && ${supplier ? 'false' : 'true'}) throw new Error('unsupported_api: Sketch command or action "' + __wanted + '" is not declared by this plugin')
  }
  const __doc = __rt.makeContextDocument()
  const __actionContext = (function () {
    const raw = typeof __pluginMeta === 'object' && __pluginMeta && __pluginMeta.actionContext && typeof __pluginMeta.actionContext === 'object'
      ? Object.assign({}, __pluginMeta.actionContext) : null
    if (__selectionEvent) {
      // Native Sketch selection actions use objectID(), but keep the existing
      // modern wrappers/ids so mixed legacy and DOM plugins remain compatible.
      const actionLayer = function (layer) {
        if (layer && typeof layer.objectID !== 'function') {
          Object.defineProperty(layer, 'objectID', { value: function () { return layer.id } })
        }
        return layer
      }
      return {
        document: __doc,
        oldSelection: __rt.makeList(__selectionEvent.oldIds.map(id => __doc.getLayerWithID(id)).filter(Boolean).map(actionLayer)),
        newSelection: __rt.makeList(__doc.selectedLayers.layers.map(actionLayer)),
      }
    }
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
  const __initialSelection = __rt.legacySelection()
  const __context = {
    document: __doc,
    get selection() { if (__entryTracker) __entryTracker.markApiActivity(); return __initialSelection },
    command: Object.assign({
      identifier: __legacyCommandValue(__selected.identifier),
      name: __legacyCommandValue(__selected.name),
    }, __rt.legacyCommandMethods()),
    actionContext: __actionContext,
    plugin: {
      identifier: function () { return __sketchMeta.id },
      name: function () { return __sketchMeta.name },
      version: function () { return __sketchMeta.version },
      // Virtual bundle-root URL metadata only; nothing is loaded from it (#5785).
      url: function () { return __makeSketchResourceUrl('Contents') },
      urlForResourceNamed: function (name) { return __sketchResourceUrl(name) },
      alertIcon: function () { return null },
    },
    scriptPath: 'Contents/Sketch/' + __selected.script,
    api: function() { return __rt.legacyContextApi },
  }
  globalThis.context = __context
  // CocoaScript's scriptURL is bundle-relative metadata, not an OS path.
  // Reuse the selected command's validated virtual path and the existing URL object.
  globalThis.coscript.env = function () {
    return Object.freeze({ scriptURL: __makeSketchResourceUrl('Contents/Sketch/' + __selected.script) })
  }
  globalThis.log = function() { console.log.apply(console, arguments) }
  globalThis.print = globalThis.log
  globalThis.__command = {
    identifier: function () { return __legacyCommandValue(__selected.identifier) },
    name: function () { return __legacyCommandValue(__selected.name) },
    pluginBundle: function () {
      return {
        identifier: function () { return __sketchMeta.id },
        name: function () { return __sketchMeta.name },
        version: function () { return __sketchMeta.version },
        icon: function () { return null },
        alertIcon: function () { return null },
        urlForResourceNamed: function (name) {
          const resource = __sketchResourceUrl(name)
          return resource || { path: function () { return '' }, toString: function () { return '' } }
        },
      }
    },
  }
  globalThis.__deliverSketchAction = async function (action, commandId, actionContext) {
    if (typeof action !== 'string' || typeof commandId !== 'string') throw new Error('invalid_value: Sketch action parameters are invalid')
    let target = null
    for (let i = 0; i < __commands.length; i++) {
      const command = __commands[i]
      if (command && command.identifier === commandId && command.actions && __hasOwn(command.actions, action)) {
        target = command
        break
      }
    }
    if (!target) throw new Error('unsupported_api: Sketch action "' + action + '" for command "' + commandId + '" is not declared by this plugin')
    const handlerName = target.actions[action]
    if (typeof handlerName !== 'string' || !handlerName) throw new Error('unsupported_api: Sketch action handler is not declared by ' + target.script)
    const context = Object.assign({}, __context, { actionContext: actionContext && typeof actionContext === 'object' ? actionContext : {} })
    if (!__hasOwn(__cache, target.script)) __makeRequire('', context)(target.script)
    const entry = __hasOwn(__cache, target.script) ? __cache[target.script] : null
    const exportsObj = entry && entry.module ? entry.module.exports : null
    const exportsDescriptor = exportsObj && (typeof exportsObj === 'object' || typeof exportsObj === 'function')
      ? __ownDescriptor(exportsObj, handlerName) : undefined
    let handler = null
    let handlerReceiver = exportsObj
    if (exportsDescriptor && __hasOwn(exportsDescriptor, 'value') && typeof exportsDescriptor.value === 'function') {
      handler = exportsDescriptor.value
    } else if (entry && entry.receiver) {
      const receiverDescriptor = __ownDescriptor(entry.receiver, handlerName)
      if (receiverDescriptor && __hasOwn(receiverDescriptor, 'value') && typeof receiverDescriptor.value === 'function') {
        handler = receiverDescriptor.value
        handlerReceiver = entry.receiver
      }
    }
    if (typeof handler !== 'function') throw new Error('unsupported_api: Sketch action handler "' + handlerName + '" is not exported by ' + target.script)
    const result = __apply(handler, handlerReceiver, [context])
    if (result && typeof result.then === 'function') await result
    __rt.flushDetachedLegacyNodes()
  }
  // Call-time Cocoa bridge stub (#4281): preserves empty-selection early exits
  // while resolving bounded dynamic delegates registered by the panel shim.
  // Local Sketch model class names (#5773) resolve to inert comparison tokens
  // without granting any native Objective-C access.
  const __sketchModelClassNames = ['MSPage', 'MSArtboardGroup', 'MSLayerGroup', 'MSSymbolMaster', 'MSSymbolInstance', 'MSTextLayer', 'MSSliceLayer', 'MSBitmapLayer', 'MSShapePathLayer', 'MSShapeGroup', 'MSLayer']
  globalThis.NSClassFromString = function(className) {
    const name = String(className || '')
    const dynamic = __rt.resolveDynamicClass(name)
    if (dynamic) return dynamic
    if (__sketchModelClassNames.indexOf(name) >= 0 && globalThis[name]) return globalThis[name]
    throw new Error('unsupported_api: Native macOS Cocoa class "' + name + '" via NSClassFromString is not supported in Futureox Design')
  }

  __entryTracker = __createSketchEntryActivityTracker(__selected.script)
  let __nonFunctionHandler = false
  const __futureoxMarkNonFunction = function () { __nonFunctionHandler = true }
  const __exported = __makeRequire('', __context)(__selected.script)
  ${supplier ? 'return __invokeSupplier(__exported, __context, __wanted)' : ''}
  let __fn = null
  let __fnReceiver
  if (!__selectionEvent && typeof __exported === 'function') __fn = __exported
  else if (__exported && typeof __exported[__selected.handler] === 'function') __fn = __exported[__selected.handler]
  else if (!__selectionEvent && __exported && typeof __exported.default === 'function') __fn = __exported.default
  else if (!__selectionEvent && __exported && typeof __exported.onRun === 'function') __fn = __exported.onRun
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
  let __ranTopLevel = false
  if (!__fn) {
    const entry = __cache[__selected.script]
    if (__entryTracker.canCompleteTopLevel({
      selected: __selected,
      selectionEvent: __selectionEvent,
      exported: __exported,
      initialExports: entry.initialExports,
      receiver: entry.receiver,
      nonFunctionHandlerDefined: __nonFunctionHandler,
    })) {
      __ranTopLevel = true
    } else {
      throw new Error('Sketch command handler "' + __selected.handler + '" was not exported by ' + __selected.script)
    }
  }
  // Resolve only own data-function exports/receivers before any lifecycle edits.
  // No implicit hook names, prototype handlers, or getters participate.
  function __resolveLifecycle(name) {
    if (!name || __selectionEvent) return null
    const entry = __cache[__selected.script]
    const exportsDescriptor = __exported && __ownDescriptor(__exported, name)
    if (exportsDescriptor && __hasOwn(exportsDescriptor, 'value') && typeof exportsDescriptor.value === 'function')
      return { fn: exportsDescriptor.value, receiver: undefined }
    const receiver = entry.receiver
    const descriptor = __ownDescriptor(receiver, name)
    if (descriptor && __hasOwn(descriptor, 'value') && typeof descriptor.value === 'function')
      return { fn: descriptor.value, receiver: receiver }
    throw new Error('Sketch lifecycle handler "' + name + '" was not exported by ' + __selected.script)
  }
  const __setup = __resolveLifecycle(__selected.setUp)
  const __teardown = __resolveLifecycle(__selected.tearDown)
  if (__ranTopLevel && (__setup || __teardown)) throw new Error('Sketch lifecycle requires an exported run handler')
  async function __invokeLifecycle(hook) {
    if (hook) await __apply(hook.fn, hook.receiver, [__context])
  }
  if (!__ranTopLevel) {
    if (__setup) await __invokeLifecycle(__setup)
    const __ret = __fnReceiver ? __apply(__fn, __fnReceiver, [__context]) : __fn(__context)
    if (__ret && typeof __ret.then === 'function') {
      await __ret
    }
  }
  await __rt.waitUntilDone()
  if (__teardown) {
    await __invokeLifecycle(__teardown)
    await __rt.waitUntilDone()
  }
  __rt.flushDetachedLegacyNodes()
  figma.closePlugin()
})().catch(function(error) {
  throw error
});
`

  const manifestCommands: PluginCommand[] = supplier
    ? Object.keys(supplier).filter(action => action !== 'Startup' && action !== 'Shutdown')
      .map(action => ({ name: action.replace(/([a-z])([A-Z])/g, '$1 $2'), command: action }))
    : parsed.commands.length > 1 || selectionSpec || (sketchCommandIndex !== undefined && sketchCommandIndex.total > 1)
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
    ...(selectionSpec ? {
      sketchSelectionFinished: parsed.commands.filter(c => c.script === selectionSpec.script).map(c => c.identifier),
      ...(parsed.selectionActionOnly ? { sketchSelectionActionOnly: true as const } : {}),
    } : {}),
    ...(sketchResources.size ? { sketchResources } : {}),
    ...(resolved.repairs.length ? { sketchScriptCaseRepairs: resolved.repairs } : {}),
    sketchBundleFiles,
    ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
    ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
  }
}
