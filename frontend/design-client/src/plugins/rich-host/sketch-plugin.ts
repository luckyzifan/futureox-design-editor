import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import type { PluginBundle, PluginCommand, PluginManifest } from './manifest'

type SketchCommandSpec = {
  identifier: string
  name: string
  script: string
  handler: string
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
  commands: SketchCommandSpec[]
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PluginApiError('invalid_manifest', 'Sketch manifest.json must be an object')
  }
  const obj = raw as Record<string, unknown>
  const name = cleanText(obj.name, 'Sketch Plugin', 120)
  const id = cleanText(obj.identifier, `sketch.local.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, 160)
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
    commands.push({ identifier, name: cmdName, script, handler, ...(supplierActions?.Startup ? { supplierActions } : {}) })
  }
  if (!commands.length) {
    if (unsupportedSupplier) throw new PluginApiError('unsupported_api', 'Sketch data supplier needs a single supported Startup lifecycle')
    if (unsupportedSelectionAction) {
      throw new PluginApiError('unsupported_api', 'Sketch SelectionChanged action handlers are not supported as commands')
    }
    throw new PluginApiError('invalid_manifest', 'Sketch manifest has no runnable script commands')
  }
  return { name, id, commands }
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
    const findHandler = name => {
      const key = __hasOwn(__supplier, name) && __supplier[name]
      if (key) {
        const receiver = __cache[__selected.script].receiver
        const owner = __hasOwn(exports, key) ? exports : receiver
        const descriptor = __ownDescriptor(owner, key)
        if (descriptor && !__hasOwn(descriptor, 'value'))
          throw new Error('unsupported_api: Sketch data supplier ' + name + ' must be exported as a direct function')
        if (descriptor && __hasOwn(descriptor, 'value') && typeof descriptor.value === 'function')
          return owner === receiver ? arg => __apply(descriptor.value, receiver, [arg]) : descriptor.value
      }
      throw new Error('Sketch supplier action is not exported: ' + name)
    }
    await findHandler('Startup')(context)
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
function __createSketchRuntime(figma) {
  const appSettings = Object.create(null)
  const sketchArtboardIds = Object.create(null)
  const selectionLayerNodes = new WeakMap()
  const frameProxies = new WeakMap()
  const pendingSettingWrites = []
  const SETTING_PREFIX = 'sketchSetting:'
  let pendingPrompts = 0
  let onDrain = null

  function hasPendingWork() {
    return keepAliveCount > 0 || pendingPrompts > 0
  }

  function flushAndMaybeClose() {
    if (hasPendingWork()) return
    const writes = pendingSettingWrites.splice(0)
    if (!writes.length) {
      if (onDrain) { const cb = onDrain; onDrain = null; cb() }
      return
    }
    Promise.all(writes).then(function () {
      if (!hasPendingWork() && onDrain) { const cb = onDrain; onDrain = null; cb() }
    }, function () {
      if (!hasPendingWork() && onDrain) { const cb = onDrain; onDrain = null; cb() }
    })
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
      const resourcePrefix = 'sketch-bundle-resource:'
      if (trimmed.indexOf(resourcePrefix) === 0)
        return host('sketchResourceImage', { name: trimmed.slice(resourcePrefix.length) }).hash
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

  function makeStyleProxy(node) {
    return new Proxy({}, {
      get: function (_t, prop) {
        if (prop === 'opacity') return node.opacity
        if (prop === 'fills') return figmaFillsToSketch(node.fills)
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

  function wrapPage(pageNode) {
    return {
      _figmaNode: pageNode,
      get id() { return pageNode.id },
      get type() { return 'Page' },
      get name() { return pageNode.name },
      set name(v) { pageNode.name = String(v) },
      get layers() { return (pageNode.children || []).map(wrapLayer) },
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
      get layers() { return Array.isArray(node.children) ? node.children.map(wrapLayer) : [] },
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

  function legacyLayer(node) {
    return {
      _figmaNode: node,
      name: function () { return node.name },
      setName: function (value) { node.name = String(value); return this },
      id: function () { return node.id },
      type: function () { return sketchTypeOf(node) },
      remove: function () { node.remove() },
    }
  }

  function legacySelection() {
    const list = (figma.currentPage.selection || []).map(legacyLayer)
    Object.defineProperties(list, {
      count: { value: function () { return list.length } },
      firstObject: { value: function () { return list[0] || null } },
      lastObject: { value: function () { return list[list.length - 1] || null } },
      objectEnumerator: {
        value: function () {
          let index = 0
          return { nextObject: function () { return index < list.length ? list[index++] : null } }
        },
      },
    })
    return list
  }

  function makeDocument() {
    return {
      _figmaNode: figma.root,
      get id() { return figma.root.id || 'local-document' },
      get type() { return 'Document' },
      get pages() { return (figma.root.children || []).map(wrapPage) },
      get selectedPage() { return wrapPage(figma.currentPage) },
      set selectedPage(p) { if (p && p._figmaNode) figma.currentPage = p._figmaNode },
      get selectedLayers() { return makeSelection(figma.currentPage) },
      showMessage: function (message) { figma.notify(String(message ?? '')) },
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
    }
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
      if (typeof globalThis.__sketchPromptInput !== 'function') {
        const err = new Error('ui_input_unavailable: Interactive UI.getInputFromUser prompt is not available in this host')
        if (typeof callback === 'function') { callback(err, undefined); return undefined }
        throw err
      }
      pendingPrompts += 1
      return globalThis.__sketchPromptInput(String(msg ?? ''), options).then(function (value) {
        pendingPrompts = Math.max(0, pendingPrompts - 1)
        if (typeof callback === 'function') callback(null, value)
        flushAndMaybeClose()
        return value
      }, function (err) {
        pendingPrompts = Math.max(0, pendingPrompts - 1)
        if (typeof callback === 'function') {
          callback(err, undefined)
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


  const Document = {
    getSelectedDocument: makeDocument,
    getDocuments: function () { return [makeDocument()] },
  }

  const dom = {
    Document: Document,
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

  const sketch = Object.assign({}, dom, {
    dom: dom,
    UI: UI,
    Settings: Settings,
    async: Async,
    find: findLayers,
    export: exportLayers,
    version: { sketch: '101.0', api: '1.0.0' },
  })

  return {
    sketch: sketch,
    dom: dom,
    ui: UI,
    settings: Settings,
    async: Async,
    legacySelection: legacySelection,
    hydrateSettings: hydrateSettings,
    waitUntilDone: function () {
      return new Promise(function (resolve) {
        if (!hasPendingWork() && !pendingSettingWrites.length) { resolve(); return }
        onDrain = resolve
        flushAndMaybeClose()
      })
    },
  }
}
`

export function buildSketchPluginBundle(
  manifestRaw: unknown,
  scriptFiles: ReadonlyMap<string, string>,
): PluginBundle {
  const parsed = parseSketchManifest(manifestRaw)
  let totalBytes = 0
  for (const [path, code] of scriptFiles) {
    const size = new TextEncoder().encode(code).byteLength
    totalBytes += size
    if (size > PLUGIN_LIMITS.mainBytes || totalBytes > PLUGIN_LIMITS.mainBytes) {
      throw new PluginApiError('plugin_too_large', `${path} exceeds plugin script budget`)
    }
  }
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
      // Lexical exports take precedence over the selected script's receiver.
      // Never read arbitrary properties of the receiver during module initialization.
      const handlerHooks = parsed.commands
        .filter(c => c.script === relPath)
        .flatMap(c => c.supplierActions ? Object.values(c.supplierActions) : [c.handler])
        .filter((h, idx, arr) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(h) && arr.indexOf(h) === idx)
        .map(h => `if (typeof ${h} === 'function' && exports[${JSON.stringify(h)}] === undefined) { exports[${JSON.stringify(h)}] = ${h}; }`)
        .join('\n')
      moduleEntries.push(
        `${JSON.stringify(relPath)}: function(module, exports, require, context, log, print) {\n${source}\n${handlerHooks}\n}`,
      )
    }
  }

  const supplier = parsed.commands[0].supplierActions
  const commandsJson = JSON.stringify(parsed.commands)
  const main = `${SKETCH_RUNTIME_SHIM}
(async function() {
  const __rt = __createSketchRuntime(figma)
  await __rt.hydrateSettings()
  const __builtins = Object.assign(Object.create(null), {
    'sketch': __rt.sketch,
    'sketch/dom': __rt.dom,
    'sketch/ui': __rt.ui,
    'sketch/settings': __rt.settings,
    'sketch/async': __rt.async,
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

  const __commands = ${commandsJson}
  const __wanted = figma.command
  let __selected = __commands[0]
  if (__wanted) {
    for (let i = 0; i < __commands.length; i++) {
      if (__commands[i].identifier === __wanted) { __selected = __commands[i]; break }
    }
  }
  const __doc = __rt.dom.getSelectedDocument()
  const __legacyCommandValue = function(value) {
    const method = function() { return value }
    method.toString = function() { return value }
    method.valueOf = function() { return value }
    return method
  }
  const __context = {
    document: __doc,
    selection: __rt.legacySelection(),
    command: {
      identifier: __legacyCommandValue(__selected.identifier),
      name: __legacyCommandValue(__selected.name),
    },
    plugin: {
      urlForResourceNamed: function (name) {
        return host('sketchResourceUrl', { name: String(name) })
      },
    },
    scriptPath: 'Contents/Sketch/' + __selected.script,
    api: function() { return __rt.sketch },
  }
  globalThis.context = __context
  globalThis.log = function() { console.log.apply(console, arguments) }
  globalThis.print = globalThis.log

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
  figma.closePlugin()
})().catch(function(error) {
  const message = 'Sketch command failed: ' + (error && error.message ? error.message : String(error))
  try { figma.closePlugin(message) } catch (_) {}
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
  }
}
