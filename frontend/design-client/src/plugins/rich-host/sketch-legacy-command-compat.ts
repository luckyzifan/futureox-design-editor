/**
 * Bounded guest-side compatibility for legacy Sketch Mocha/CocoaScript command
 * data, layer userInfo, local text styles, and MSTextLayer construction (#5577).
 *
 * All persistent values ride the existing host-owned plugin-data extension
 * (scoped to the current plugin identity and the active Editor transaction), so
 * they remain undoable, atomic, bounded, and survive a cold FD reopen. Nothing
 * here executes native AppKit code or widens network/file access.
 */
export const SKETCH_LEGACY_COMMAND_COMPAT_SOURCE = String.raw`
function __installSketchLegacyCommandCompat(options) {
  const host = options.host
  const textOf = options.textOf
  const makeClassToken = options.makeClassToken
  const makeList = options.makeList
  const meta = options.meta && typeof options.meta === 'object' ? options.meta : { id: 'sketch.plugin', name: 'Sketch Plugin' }
  const figma = options.figma
  const legacyLayer = options.legacyLayer
  const makeNSString = options.makeNSString || function (value) { return String(value == null ? '' : value) }
  const LEGACY_COMMAND_PREFIX = 'sketch.command:'
  const MAX_KEYS = 64
  const MAX_VALUE_CHARS = 8000
  const MAX_STYLE_NAME = 200
  const MAX_FONT_NAME = 120

  function fail(code, message) {
    throw new Error(code + ': ' + message)
  }

  function targetOf(layer) {
    if (!layer || typeof layer !== 'object') fail('invalid_value', 'Legacy Sketch layer target is invalid')
    if (layer.__sketchLegacyDocumentData === true) {
      return { scope: 'root', id: (figma && figma.root && figma.root.id) || 'local-document' }
    }
    const raw = layer._figmaNode && typeof layer._figmaNode === 'object' ? layer._figmaNode : layer
    if (raw && raw.type === 'DOCUMENT') {
      return { scope: 'root', id: raw.id || (figma && figma.root && figma.root.id) || 'local-document' }
    }
    if (!raw || typeof raw.id !== 'string' || !raw.id) {
      fail('invalid_value', 'Legacy Sketch layer target has no identity')
    }
    if (raw.type === 'PAGE') return { scope: 'page', id: raw.id }
    return { scope: 'node', id: raw.id }
  }

  function dataKey(key) {
    const name = String(key == null ? '' : key)
    if (!name || name.length > 80 || /[\u0000-\u001f]/.test(name)) {
      fail('invalid_value', 'Legacy Sketch command data key is invalid')
    }
    return LEGACY_COMMAND_PREFIX + name
  }

  function encodeValue(value) {
    if (value === undefined) return ''
    if (typeof value === 'number' && !Number.isFinite(value)) {
      fail('invalid_value', 'Legacy Sketch command data numbers must be finite')
    }
    let text
    try {
      text = JSON.stringify(value)
    } catch (_error) {
      fail('invalid_value', 'Legacy Sketch command data value must be JSON serializable')
    }
    if (typeof text !== 'string') fail('invalid_value', 'Legacy Sketch command data value must be JSON serializable')
    if (text.length > MAX_VALUE_CHARS) fail('plugin_limit', 'Legacy Sketch command data value exceeds the host limit')
    return text
  }

  function decodeValue(text) {
    if (text === '') return undefined
    try {
      return JSON.parse(text)
    } catch (_error) {
      return text
    }
  }

  function readBucket(scope, id) {
    const keys = host('pluginDataKeys', { scope: scope, id: id })
    const bucket = Object.create(null)
    let count = 0
    for (let i = 0; i < keys.length && count < MAX_KEYS; i++) {
      const full = String(keys[i])
      if (full.indexOf(LEGACY_COMMAND_PREFIX) !== 0) continue
      const key = full.slice(LEGACY_COMMAND_PREFIX.length)
      if (!key) continue
      bucket[key] = decodeValue(host('pluginDataGet', { scope: scope, id: id, key: full }))
      count++
    }
    return bucket
  }

  function setCommandValue(value, key, layer) {
    const target = targetOf(layer)
    const encoded = encodeValue(value)
    host('pluginDataSet', { scope: target.scope, id: target.id, key: dataKey(key), value: encoded })
  }

  function getCommandValue(key, layer) {
    const target = targetOf(layer)
    const text = host('pluginDataGet', { scope: target.scope, id: target.id, key: dataKey(key) })
    if (text === '') return null
    const value = decodeValue(text)
    return value === undefined ? null : value
  }

  function requireCurrentPluginIdentifier(identifier) {
    const value = textOf(identifier)
    if (value !== meta.id) {
      fail('unsupported_api', 'Legacy Sketch command data is restricted to the current plugin identifier')
    }
  }

  function commandMethods() {
    return {
      setValue_forKey_onLayer: function (value, key, layer) {
        setCommandValue(value, key, layer)
      },
      valueForKey_onLayer: function (key, layer) {
        return getCommandValue(key, layer)
      },
      setValue_forKey_onLayer_forPluginIdentifier: function (value, key, layer, identifier) {
        requireCurrentPluginIdentifier(identifier)
        setCommandValue(value, key, layer)
      },
      valueForKey_onLayer_forPluginIdentifier: function (key, layer, identifier) {
        requireCurrentPluginIdentifier(identifier)
        return getCommandValue(key, layer)
      },
    }
  }

  function makeUserInfo(scope, id) {
    const bucket = readBucket(scope, id)
    const keys = Object.keys(bucket)
    if (!keys.length) return null
    const pluginDictionary = Object.create(null)
    for (let i = 0; i < keys.length; i++) pluginDictionary[keys[i]] = bucket[keys[i]]
    const userInfo = {
      __sketchClass: 'NSDictionary',
      isKindOfClass: function (cls) {
        const target = typeof cls === 'string' ? cls : cls && cls.__sketchClass
        return target === 'NSDictionary' || target === 'NSMutableDictionary' || target === 'NSObject'
      },
      isMemberOfClass: function (cls) {
        const target = typeof cls === 'string' ? cls : cls && cls.__sketchClass
        return target === 'NSDictionary' || target === 'NSMutableDictionary'
      },
      valueForKey: function (key) {
        const name = textOf(key)
        if (name === meta.id) return pluginDictionary
        if (Object.prototype.hasOwnProperty.call(pluginDictionary, name)) return pluginDictionary[name]
        return null
      },
      objectForKey: function (key) { return this.valueForKey(key) },
      valueForKeyPath: function (path) {
        const raw = textOf(path)
        if (raw === meta.id) return pluginDictionary
        if (raw.indexOf(meta.id + '.') === 0) {
          let current = pluginDictionary
          const parts = raw.slice(meta.id.length + 1).split('.')
          for (let i = 0; i < parts.length; i++) {
            if (current == null || typeof current !== 'object') return null
            current = Object.prototype.hasOwnProperty.call(current, parts[i]) ? current[parts[i]] : null
          }
          return current === undefined ? null : current
        }
        const parts = raw.split('.')
        let current = this.valueForKey(parts[0])
        for (let i = 1; i < parts.length; i++) {
          if (current == null || typeof current !== 'object') return null
          current = Object.prototype.hasOwnProperty.call(current, parts[i]) ? current[parts[i]] : null
        }
        return current === undefined ? null : current
      },
      allKeys: function () {
        return makeList(Object.keys(pluginDictionary).map(function (key) { return makeNSString(key) }))
      },
    }
    Object.defineProperty(userInfo, meta.id, { value: pluginDictionary, enumerable: true })
    return userInfo
  }

  function userInfoForLayer(layer) {
    const target = targetOf(layer)
    return makeUserInfo(target.scope, target.id)
  }

  function legacyFontStyle(postscriptName) {
    const raw = String(postscriptName == null ? '' : postscriptName).toLowerCase()
    let style = 'Regular'
    if (raw.indexOf('extrabold') >= 0 || raw.indexOf('ultrabold') >= 0) style = 'Extra Bold'
    else if (raw.indexOf('semibold') >= 0 || raw.indexOf('demibold') >= 0) style = 'Semi Bold'
    else if (raw.indexOf('black') >= 0 || raw.indexOf('heavy') >= 0) style = 'Black'
    else if (raw.indexOf('bold') >= 0) style = 'Bold'
    else if (raw.indexOf('medium') >= 0) style = 'Medium'
    else if (raw.indexOf('light') >= 0) style = 'Light'
    else if (raw.indexOf('thin') >= 0) style = 'Thin'
    if (/italic|oblique/.test(raw)) style = style === 'Regular' ? 'Italic' : style + ' Italic'
    return style
  }

  function legacyTextAlignment(value) {
    const n = Number(value)
    if (!Number.isFinite(n)) fail('invalid_value', 'Legacy Sketch text alignment must be a finite number')
    switch (Math.trunc(n)) {
      case 0: return 'LEFT'
      case 1: return 'RIGHT'
      case 2: return 'CENTER'
      case 3: return 'JUSTIFIED'
      case 4: return 'LEFT'
      default: fail('unsupported_api', 'Legacy Sketch text alignment ' + String(value) + ' is not supported')
    }
  }

  function applyLegacyTextStyle(node, style) {
    if (!node || node.type !== 'TEXT') fail('invalid_kind', 'Legacy Sketch text style requires a text layer')
    if (!style || typeof style !== 'object') fail('invalid_value', 'Legacy Sketch text style is invalid')
    const sharedId = style.__sketchLegacySharedStyleId || style.__sketchLegacyStyleId || null
    if (typeof sharedId === 'string' && sharedId) {
      host('patch', { id: node.id, props: { textStyleId: sharedId } })
      return
    }
    if (style.__sketchLegacyTextStyle === true) {
      const props = {}
      if (typeof style.fontSize === 'number' && Number.isFinite(style.fontSize)) props.fontSize = style.fontSize
      if (typeof style.lineHeight === 'number' && Number.isFinite(style.lineHeight) && style.lineHeight > 0) {
        props.lineHeight = { unit: 'PIXELS', value: style.lineHeight }
      }
      if (style.textAlignment !== undefined) props.textAlignHorizontal = legacyTextAlignment(style.textAlignment)
      if (style.fontPostscriptName) {
        props.fontName = { family: 'Noto Sans SC', style: legacyFontStyle(style.fontPostscriptName) }
      }
      if (Object.keys(props).length) host('patch', { id: node.id, props: props })
      return
    }
    fail('unsupported_api', 'Legacy Sketch text style descriptor is not supported')
  }

  globalThis.__applySketchLegacyTextStyle = applyLegacyTextStyle

  function makeSharedStyle(id, name) {
    const boxedName = makeNSString(name)
    return {
      __sketchLegacySharedStyleId: id,
      __sketchLegacyStyleName: name,
      objectID: function () { return id },
      name: function () { return boxedName },
      styleType: function () { return 'Text' },
      newInstance: function () { return { __sketchLegacySharedStyleId: id } },
    }
  }

  function createTextStyle(rawName, descriptor) {
    const name = textOf(rawName).trim()
    if (!name || name.length > MAX_STYLE_NAME || /[\u0000-\u001f]/.test(name)) {
      fail('invalid_value', 'Legacy Sketch text style name must be 1-' + MAX_STYLE_NAME + ' characters')
    }
    const created = host('styleCreate', { kind: 'text' })
    const id = created && typeof created.id === 'string' ? created.id : ''
    if (!id) fail('plugin_failed', 'Sketch text style creation failed')
    const patch = { id: id, name: name }
    if (descriptor && typeof descriptor === 'object') {
      if (typeof descriptor.fontSize === 'number' && Number.isFinite(descriptor.fontSize)) {
        patch.fontSize = Math.max(1, Math.min(4096, descriptor.fontSize))
      }
      if (typeof descriptor.lineHeight === 'number' && Number.isFinite(descriptor.lineHeight) && descriptor.lineHeight > 0) {
        patch.lineHeight = { unit: 'PIXELS', value: descriptor.lineHeight }
      }
      if (descriptor.textAlignment !== undefined) patch.textAlignHorizontal = legacyTextAlignment(descriptor.textAlignment)
      if (descriptor.fontPostscriptName) {
        patch.fontName = { family: 'Noto Sans SC', style: legacyFontStyle(String(descriptor.fontPostscriptName).slice(0, MAX_FONT_NAME)) }
      }
    }
    host('stylePatch', patch)
    return makeSharedStyle(id, name)
  }

  function legacyStyleList() {
    const rows = host('readSketchLegacyTextStyles', {})
    return makeList(rows.map(function (row) { return makeSharedStyle(row.id, row.name) }))
  }

  function layerTextStyles() {
    return {
      sharedStyles: function () { return legacyStyleList() },
      objects: function () { return legacyStyleList() },
      addSharedStyleWithName_firstInstance: function (name, style) {
        return createTextStyle(name, style)
      },
      addSharedObject: function (style) {
        if (style && typeof style === 'object' && typeof style.__sketchLegacySharedStyleId === 'string') return style
        fail('invalid_value', 'Legacy Sketch shared style is invalid')
      },
    }
  }

  function makeTransientTextLayer(frame) {
    const frameState = { x: 0, y: 0, width: 0, height: 0 }
    if (frame && typeof frame === 'object') {
      const read = function (value, fallback) { const n = Number(value); return Number.isFinite(n) ? n : fallback }
      frameState.x = read(frame.x, 0)
      frameState.y = read(frame.y, 0)
      frameState.width = read(frame.width, 0)
      frameState.height = read(frame.height, 0)
      if (frame.origin) {
        frameState.x = read(frame.origin.x, frameState.x)
        frameState.y = read(frame.origin.y, frameState.y)
      }
      if (frame.size) {
        frameState.width = read(frame.size.width, frameState.width)
        frameState.height = read(frame.size.height, frameState.height)
      }
    }
    const frameProxy = {
      setX: function (value) { const n = Number(value); if (!Number.isFinite(n)) fail('invalid_value', 'Frame x must be finite'); frameState.x = n; return frameProxy },
      setY: function (value) { const n = Number(value); if (!Number.isFinite(n)) fail('invalid_value', 'Frame y must be finite'); frameState.y = n; return frameProxy },
      setWidth: function (value) { const n = Number(value); if (!Number.isFinite(n)) fail('invalid_value', 'Frame width must be finite'); frameState.width = Math.max(0.01, n); return frameProxy },
      setHeight: function (value) { const n = Number(value); if (!Number.isFinite(n)) fail('invalid_value', 'Frame height must be finite'); frameState.height = Math.max(0.01, n); return frameProxy },
      x: function () { return frameState.x },
      y: function () { return frameState.y },
      width: function () { return frameState.width },
      height: function () { return frameState.height },
      origin: function () { return { x: frameState.x, y: frameState.y } },
      size: function () { return { width: frameState.width, height: frameState.height } },
    }
    const state = { name: '', stringValue: '', fontSize: 12, lineHeight: null, textAlignment: 0, fontPostscriptName: '' }
    const obj = {
      __sketchClass: 'MSTextLayer',
      __transientTextStyleLayer: true,
      setName: function (value) { state.name = String(value == null ? '' : value); return obj },
      name: function () { return state.name },
      setStringValue: function (value) { state.stringValue = String(value == null ? '' : value); return obj },
      stringValue: function () { return state.stringValue },
      setFontSize: function (value) {
        const n = Number(value)
        if (!Number.isFinite(n) || n < 1 || n > 4096) fail('invalid_value', 'Legacy Sketch font size must be within 1-4096')
        state.fontSize = n
        return obj
      },
      setLineHeight: function (value) {
        const n = Number(value)
        if (!Number.isFinite(n) || n <= 0 || n > 40960) fail('invalid_value', 'Legacy Sketch line height must be positive and finite')
        state.lineHeight = n
        return obj
      },
      setTextAlignment: function (value) {
        legacyTextAlignment(value)
        state.textAlignment = Math.trunc(Number(value))
        return obj
      },
      setFontPostscriptName: function (value) {
        state.fontPostscriptName = String(value == null ? '' : value).slice(0, MAX_FONT_NAME)
        return obj
      },
      frame: function () { return frameProxy },
      style: function () {
        return {
          __sketchLegacyTextStyle: true,
          fontSize: state.fontSize,
          ...(state.lineHeight !== null ? { lineHeight: state.lineHeight } : {}),
          textAlignment: state.textAlignment,
          fontPostscriptName: state.fontPostscriptName,
        }
      },
    }
    return obj
  }

  function createTextLayer() {
    if (!figma || typeof figma.createText !== 'function') {
      fail('unsupported_api', 'Sketch MSTextLayer.new() requires a local text host')
    }
    const created = figma.createText()
    if (typeof legacyLayer !== 'function') fail('unsupported_api', 'Sketch legacy text layer wrapper is unavailable')
    return legacyLayer(created)
  }

  globalThis.MSTextLayer = makeClassToken('MSTextLayer', {
    new: function () { return createTextLayer() },
    alloc: function () {
      return {
        init: function () { return makeTransientTextLayer(null) },
        initWithFrame: function (frame) { return makeTransientTextLayer(frame) },
      }
    },
  })
  globalThis.MSSharedStyle = makeClassToken('MSSharedStyle', {
    alloc: function () {
      return {
        initWithName_firstInstance: function (name, style) { return createTextStyle(name, style) },
        initWithName_style: function (name, style) { return createTextStyle(name, style) },
      }
    },
  })

  // Fire-and-forget legacy analytics uses NSURLSession. Network access is not
  // granted to local Sketch plugins; the session denies every task without I/O
  // and records one bounded diagnostic instead of aborting the local command.
  let networkDeniedLogged = false
  function denyLegacyNetworkRequest() {
    if (networkDeniedLogged) return
    networkDeniedLogged = true
    console.log('unsupported_api: Legacy NSURLSession network requests are blocked in this isolated Sketch plugin host')
  }
  function makeNetworkTask() {
    return {
      resume: function () { denyLegacyNetworkRequest() },
      suspend: function () {},
      cancel: function () {},
      state: function () { return 0 },
      taskIdentifier: function () { return 0 },
    }
  }
  globalThis.NSURLSession = makeClassToken('NSURLSession', {
    sharedSession: function () {
      return {
        dataTaskWithURL: function () { return makeNetworkTask() },
        dataTaskWithRequest: function () { return makeNetworkTask() },
      }
    },
  })

  const clickThrough = Object.create(null)
  const legacyLockState = Object.create(null)
  let lockDegradationLogged = false
  function noteLegacyLockDegradation() {
    if (lockDegradationLogged) return
    lockDegradationLogged = true
    console.log('unsupported_api: Legacy Sketch setIsLocked is kept as guest metadata so later plugin runs can replace their layers after FD reopen')
  }

  function installLayer(obj, node) {
    if (!obj || typeof obj !== 'object' || !node) return obj
    if (typeof obj.userInfo !== 'function') {
      obj.userInfo = function () { return userInfoForLayer(obj) }
    }
    if (typeof obj.setStringValue !== 'function') {
      obj.setStringValue = function (value) {
        if (!node || node.type !== 'TEXT') fail('invalid_kind', 'setStringValue requires a Sketch text layer')
        host('sketchLegacySetStringValue', { id: node.id, value: String(value == null ? '' : textOf(value)) })
        return obj
      }
    }
    if (node.type === 'TEXT' && typeof obj.adjustFrameToFit !== 'function') {
      obj.adjustFrameToFit = function () { host('fitSketchText', { id: node.id }); return obj }
    }
    // The legacy dictionary view is limited to explicit editable text values.
    // Other override types, defaults and disabled values are not deleted or rewritten.
    if (node.type === 'INSTANCE' && !Object.prototype.hasOwnProperty.call(obj, 'overrides')) {
      function editableTextOverrides() {
        return host('listSketchInstanceOverrides', { id: node.id }).filter(function (row) {
          return row.property === 'stringValue' && row.editable && !row.isDefault
        })
      }
      Object.defineProperty(obj, 'overrides', {
        configurable: true,
        get: function () { return function () {
          const values = Object.create(null)
          for (const row of editableTextOverrides()) values[row.id] = makeNSString(row.value)
          return NSDictionary.dictionaryWithDictionary(values)
        } },
        set: function (next) {
          if (!next || typeof next !== 'object' || Array.isArray(next)) fail('invalid_value', 'Symbol overrides requires a local text dictionary')
          const rows = editableTextOverrides(), known = new Map(rows.map(function (row) { return [row.id, row] }))
          const changes = []
          for (const key of Object.keys(next)) {
            const row = known.get(key)
            if (!row) fail('unsupported_api', 'Legacy dictionary only supports explicit editable text overrides')
            const value = next[key]
            if (value == null && row.value === '') continue
            if (typeof value !== 'string' && !(value && value.__sketchClass === 'NSString')) fail('invalid_value', 'Legacy text override requires a string')
            const text = textOf(value)
            if (text.length > 100_000 || /[\uD800-\uDFFF]/u.test(text)) fail('invalid_value', 'Legacy text override requires bounded valid UTF-16')
            if (text !== row.value) changes.push([row.id, text])
          }
          if (Object.keys(next).length !== rows.length) fail('unsupported_api', 'Deleting existing overrides through the legacy dictionary is not supported')
          for (const change of changes) host('writeSketchInstanceOverride', { id: node.id, overrideId: change[0], value: change[1] })
        },
      })
    }
    if (typeof obj.setSharedStyle !== 'function') {
      obj.setSharedStyle = function (style) {
        applyLegacyTextStyle(node, style)
        return obj
      }
    }
    if (typeof obj.setIsLocked !== 'function') {
      obj.setIsLocked = function (value) {
        if (node.type === 'PAGE' || node.type === 'DOCUMENT') fail('invalid_kind', 'Page and document layers cannot be locked')
        const flag = typeof value === 'string' ? value.trim().toLowerCase() : value
        const requested = flag === true || flag === 1 || flag === '1' || flag === 'true'
        if (!requested && flag !== false && flag !== 0 && flag !== '0' && flag !== 'false')
          fail('invalid_value', 'setIsLocked requires a boolean or 0/1')
        if (!requested) {
          legacyLockState[node.id] = false
          if (node.locked) node.locked = false
          return obj
        }
        noteLegacyLockDegradation()
        legacyLockState[node.id] = true
        return obj
      }
      obj.isLocked = function () { return Boolean(node.locked) || legacyLockState[node.id] === true }
    }
    if (typeof obj.setHasClickThrough !== 'function') {
      obj.setHasClickThrough = function (value) {
        clickThrough[node.id] = Boolean(value)
        return obj
      }
      obj.hasClickThrough = function () { return clickThrough[node.id] === true }
    }
    return obj
  }

  return {
    installLayer: installLayer,
    layerTextStyles: layerTextStyles,
    commandMethods: commandMethods,
  }
}
`
