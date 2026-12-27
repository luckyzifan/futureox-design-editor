// Pure validation/merge helpers for interface and menu state IPC (#5258).
// Complete payloads are validated before main.mjs mutates state or rebuilds a
// menu, so a rejected field can never leave a half-applied layout switch.
import { isNativeShortcutCombo, isSketchCommandBarShortcut, shortcutComboSignature } from './keyboard-shortcuts.mjs'
import { SKETCH_MENU_CAPABILITIES } from './sketch-menu-gating.mjs'

export const DEFAULT_FIGMA_VIEW = Object.freeze({
  pixelGrid: false, layoutGrids: false, rulers: false, outlines: false,
  outlineHiddenLayers: true, outlineObjectBounds: false,
  pixelPreview: false, minimizeLeftNav: false, spellCheck: true,
  keepToolSelected: false, rightClickPan: false, invertZoom: false,
  keyboardZoomSelection: true, renameDuplicates: true, snapGeometry: true,
  snapObjects: true, flipResizing: true, highlightHover: true,
  showDimensions: true, hideUiChanges: false, smartQuotes: false,
  numberOpacity: true, oldOutlinesShortcut: false, arrowRotate: false,
})
export const DEFAULT_FIGMA_REVIEW = Object.freeze({
  comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true,
})

function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function stripLoneSurrogates(value) {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value.slice(i, i + 2)
        i += 1
      }
    } else if (code < 0xdc00 || code > 0xdfff) {
      out += value[i]
    }
  }
  return out
}

const cleanMenuText = (value, max = 120) => typeof value === 'string' && value.trim().length > 0 && value.length <= max &&
  !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value) && !hasLoneSurrogate(value)

function readMenuRecord(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) return null
  const copy = Object.create(null)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || (fields && !fields.includes(key)) || !descriptor?.enumerable || !('value' in descriptor)) {
      return null
    }
    copy[key] = descriptor.value
  }
  return copy
}

function readDataArray(value, max) {
  if (!Array.isArray(value) || value.length > max) return null
  const items = []
  for (let i = 0; i < value.length; i += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, i)
    if (!descriptor?.enumerable || !('value' in descriptor)) return null
    items.push(descriptor.value)
  }
  return items
}

function parseSketchTextFeatures(value) {
  const items = readDataArray(value, 128)
  if (!items) throw new TypeError('Unsupported Sketch text features')
  const seen = new Set()
  return items.map(raw => {
    const feature = readMenuRecord(raw, ['tag', 'zh', 'en', 'checked', 'defaultOn'])
    if (!feature ||
        typeof feature.tag !== 'string' ||
        !/^[A-Za-z0-9_]{1,4}$/.test(feature.tag) || seen.has(feature.tag) ||
        !cleanMenuText(feature.zh, 120) || !cleanMenuText(feature.en, 120) ||
        (feature.checked !== undefined && typeof feature.checked !== 'boolean') ||
        (feature.defaultOn !== undefined && typeof feature.defaultOn !== 'boolean'))
      throw new TypeError('Unsupported Sketch text feature')
    seen.add(feature.tag)
    return {
      tag: feature.tag, zh: feature.zh, en: feature.en,
      ...(feature.checked !== undefined ? { checked: feature.checked } : {}),
      ...(feature.defaultOn !== undefined ? { defaultOn: feature.defaultOn } : {}),
    }
  })
}

function parseSketchDataSources(value) {
  const items = readDataArray(value, 128)
  if (!items) throw new TypeError('Unsupported Sketch data sources')
  const seen = new Set()
  return items.map(raw => {
    const source = readMenuRecord(raw, ['id', 'name', 'kind', 'builtin'])
    if (!source ||
        !cleanMenuText(source.id, 256) || seen.has(source.id) ||
        !cleanMenuText(source.name, 200) || !['text', 'json', 'images'].includes(source.kind) ||
        (source.builtin !== undefined && typeof source.builtin !== 'boolean'))
      throw new TypeError('Unsupported Sketch data source')
    seen.add(source.id)
    return { id: source.id, name: source.name, kind: source.kind, ...(source.builtin ? { builtin: true } : {}) }
  })
}

const STACK_ALIGN_VALUES = new Set(['start', 'center', 'end', 'stretch'])
const STACK_JUSTIFY_VALUES = new Set(['start', 'center', 'end', 'space-between', 'space-evenly', 'space-around'])
const STACK_WRAP_ALIGN_VALUES = new Set(['start', 'center', 'end', 'space-between', 'space-evenly', 'space-around'])

function parseStack(value) {
  if (value === null) return null
  const flags = ['wrap', 'includeBorders']
  const alignments = ['align', 'justify', 'wrapAlignment']
  const input = readMenuRecord(value, ['active', 'direction', 'layering', ...flags, ...alignments])
  if (!input ||
      typeof input.active !== 'boolean' ||
      ![undefined, 'horizontal', 'vertical'].includes(input.direction) ||
      ![undefined, 'first-on-top', 'last-on-top'].includes(input.layering) ||
      flags.some(key => input[key] !== undefined && typeof input[key] !== 'boolean') ||
      (input.align !== undefined && (typeof input.align !== 'string' || !STACK_ALIGN_VALUES.has(input.align))) ||
      (input.justify !== undefined && (typeof input.justify !== 'string' || !STACK_JUSTIFY_VALUES.has(input.justify))) ||
      (input.wrapAlignment !== undefined && (typeof input.wrapAlignment !== 'string' || !STACK_WRAP_ALIGN_VALUES.has(input.wrapAlignment))))
    throw new TypeError('Unsupported Sketch stack state')
  return { ...input }
}

function parseSharedStyle(value) {
  if (value === null) return null
  const flags = ['linked', 'library', 'overridden', 'includeCorners', 'includeColor', 'includeAlignment']
  const input = readMenuRecord(value, ['kind', ...flags])
  if (!input || !['none', 'layer', 'text'].includes(input.kind) ||
      flags.some(key => input[key] !== undefined && typeof input[key] !== 'boolean'))
    throw new TypeError('Unsupported Sketch shared style state')
  return { ...input }
}

export function parseSketchViewOptions(value, current, platform = process.platform) {
  const requiredBooleans = ['selection', 'highlight', 'guides', 'comments', 'resolved']
  const optionalBooleans = ['prototyping', 'renameFormat', 'grid', 'rulers', 'layout', 'minimap', 'pixelPreview']
  const input = readMenuRecord(value, [...requiredBooleans, ...optionalBooleans, 'commandBar', 'pixelFitting', 'thumbnail',
    'stack', 'sharedStyle', 'librarySwap', 'libraryEdit', 'frameOrder', 'textFeatures', 'dataSources'])
  if (!input ||
      typeof input.commandBar !== 'string' ||
      !isSketchCommandBarShortcut(input.commandBar, platform) ||
      !requiredBooleans.every(key => typeof input[key] === 'boolean') ||
      !optionalBooleans.every(key => input[key] === undefined || typeof input[key] === 'boolean'))
    throw new TypeError('Unsupported Sketch view options')
  if (input.pixelFitting !== undefined && typeof input.pixelFitting !== 'boolean')
    throw new TypeError('Unsupported Sketch pixel fitting state')
  if (input.thumbnail !== undefined && typeof input.thumbnail !== 'boolean')
    throw new TypeError('Unsupported Sketch thumbnail state')
  const librarySwap = input.librarySwap ?? 'none'
  if (!['none', 'all', 'selection'].includes(librarySwap)) throw new TypeError('Unsupported library scope')
  const libraryEdit = input.libraryEdit ?? 'none'
  if (!['none', 'available', 'unavailable'].includes(libraryEdit)) throw new TypeError('Unsupported library state')
  const sketchFrameOrder = input.frameOrder === undefined ? 'ltr' : input.frameOrder
  if (!['ltr', 'rtl'].includes(sketchFrameOrder)) throw new TypeError('Unsupported Sketch frame order')
  const prevState = current && typeof current === 'object' ? current : {}
  const previous = prevState.sketchView && typeof prevState.sketchView === 'object' ? prevState.sketchView : {}
  const prototyping = input.prototyping ?? previous.prototyping
  const sketchThumbnailChecked = input.thumbnail === undefined ? prevState.sketchThumbnailChecked : input.thumbnail
  const sketchStackState = input.stack === undefined ? prevState.sketchStackState : parseStack(input.stack)
  const sketchSharedStyleState = input.sharedStyle === undefined ? prevState.sketchSharedStyleState : parseSharedStyle(input.sharedStyle)
  const textFeatures = input.textFeatures === undefined ? previous.textFeatures : parseSketchTextFeatures(input.textFeatures)
  const dataSources = input.dataSources === undefined ? previous.dataSources : parseSketchDataSources(input.dataSources)
  const sketchView = {
    ...(textFeatures !== undefined ? { textFeatures } : {}),
    ...(dataSources !== undefined ? { dataSources } : {}),
    renameFormat: input.renameFormat ?? previous.renameFormat,
    commandBar: input.commandBar,
    selection: input.selection,
    highlight: input.highlight,
    guides: input.guides,
    comments: input.comments,
    resolved: input.resolved,
    prototyping,
    grid: input.grid ?? previous.grid,
    rulers: input.rulers ?? previous.rulers,
    layout: input.layout ?? previous.layout,
    minimap: input.minimap ?? previous.minimap,
    pixelFitting: input.pixelFitting === undefined ? previous.pixelFitting : input.pixelFitting,
    pixelPreview: input.pixelPreview ?? previous.pixelPreview,
  }
  const changed =
    prevState.sketchFrameOrder !== sketchFrameOrder ||
    prevState.sketchLibraryEdit !== libraryEdit ||
    prevState.sketchLibrarySwap !== librarySwap ||
    prevState.sketchThumbnailChecked !== sketchThumbnailChecked ||
    Object.keys(sketchView).some(key =>
      key === 'textFeatures' || key === 'dataSources'
        ? JSON.stringify(sketchView[key] ?? null) !== JSON.stringify(previous[key] ?? null)
        : sketchView[key] !== previous[key]) ||
    JSON.stringify(prevState.sketchStackState ?? null) !== JSON.stringify(sketchStackState ?? null) ||
    JSON.stringify(prevState.sketchSharedStyleState ?? null) !== JSON.stringify(sketchSharedStyleState ?? null)
  return {
    changed,
    pixelPreviewSpecified: input.pixelPreview !== undefined,
    state: {
      sketchView, sketchThumbnailChecked, sketchStackState, sketchSharedStyleState,
      sketchFrameOrder, sketchLibrarySwap: librarySwap, sketchLibraryEdit: libraryEdit,
    },
  }
}

export function parseFigmaViewOptions(value, current = DEFAULT_FIGMA_VIEW) {
  const keys = Object.keys(DEFAULT_FIGMA_VIEW)
  const input = readMenuRecord(value, keys)
  if (!input || !keys.every(key => input[key] === undefined || typeof input[key] === 'boolean'))
    throw new TypeError('Unsupported Figma view options')
  const next = { ...current }
  let changed = false
  for (const key of keys) {
    if (input[key] === undefined) continue
    if (next[key] !== input[key]) changed = true
    next[key] = input[key]
  }
  return { changed, state: next }
}

export function parseFigmaReviewVisibility(value, current = DEFAULT_FIGMA_REVIEW) {
  const input = readMenuRecord(value, ['comments', 'annotations', 'maskOutlines', 'frameOutlines', 'showSlices'])
  if (!input || typeof input.comments !== 'boolean' || typeof input.annotations !== 'boolean' ||
      ['maskOutlines', 'frameOutlines', 'showSlices'].some(key => input[key] !== undefined && typeof input[key] !== 'boolean'))
    throw new TypeError('Unsupported Figma review visibility')
  const next = {
    ...current,
    comments: input.comments,
    annotations: input.annotations,
    ...(input.maskOutlines !== undefined ? { maskOutlines: input.maskOutlines } : {}),
    ...(input.frameOutlines !== undefined ? { frameOutlines: input.frameOutlines } : {}),
    ...(input.showSlices !== undefined ? { showSlices: input.showSlices } : {}),
  }
  const changed = Object.keys(next).some(key => next[key] !== current[key])
  return { changed, state: next }
}

export function parseSmartLayoutPause(value) {
  if (value !== null && typeof value !== 'boolean') throw new TypeError('Invalid Smart Layout pause state')
  return value
}

export function parseEditHistory(value) {
  const input = readMenuRecord(value, ['canUndo', 'canRedo', 'undoLabel', 'redoLabel'])
  if (!input ||
      typeof input.canUndo !== 'boolean' || typeof input.canRedo !== 'boolean' ||
      (input.undoLabel !== undefined && (typeof input.undoLabel !== 'string' || input.undoLabel.length > 200)) ||
      (input.redoLabel !== undefined && (typeof input.redoLabel !== 'string' || input.redoLabel.length > 200)))
    throw new TypeError('Unsupported edit history state')
  const label = (enabled, text) => {
    if (!enabled || text === undefined) return undefined
    const cleaned = stripLoneSurrogates(text.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '')).trim()
    return cleaned || undefined
  }
  return {
    canUndo: input.canUndo,
    canRedo: input.canRedo,
    undoLabel: label(input.canUndo, input.undoLabel),
    redoLabel: label(input.canRedo, input.redoLabel),
  }
}

export function sameEditHistory(a, b) {
  return a.canUndo === b.canUndo && a.canRedo === b.canRedo &&
    a.undoLabel === b.undoLabel && a.redoLabel === b.redoLabel
}

export function parseShortcutProfile(value) {
  if (value !== 'figma-like' && value !== 'sketch-like') throw new TypeError('Unsupported shortcut profile')
  return value
}

export function parseShortcutOverrides(value, platform = process.platform) {
  const input = readMenuRecord(value)
  if (!input) throw new TypeError('Unsupported shortcut overrides')
  const entries = Object.entries(input)
  if (entries.length > 128) throw new RangeError('Too many shortcut overrides')
  const next = {}
  const seenCombos = new Set()
  for (const [command, combo] of entries) {
    if (Object.hasOwn(Object.prototype, command) || command === 'prototype' || command === 'opacity-digit' ||
        !/^[a-z][a-z0-9-]{1,64}$/.test(command)) {
      throw new TypeError('Invalid shortcut override entry')
    }
    if (combo !== null && combo !== '') {
      if (!isNativeShortcutCombo(combo, platform)) throw new TypeError('Invalid shortcut override entry')
      const sig = shortcutComboSignature(combo, platform)
      if (!sig || seenCombos.has(sig)) throw new TypeError('Invalid shortcut override entry')
      seenCombos.add(sig)
    }
    next[command] = combo ?? ''
  }
  return next
}

function sameShortcutOverrides(left, right) {
  const a = left && typeof left === 'object' ? left : {}
  const b = right && typeof right === 'object' ? right : {}
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every(key => Object.hasOwn(b, key) && a[key] === b[key])
}

export function parseInterfaceModeUpdate(value, current) {
  const base = current && typeof current === 'object' ? current : {}
  const currentMode = typeof base.mode === 'string'
    ? base.mode
    : (typeof base.interfaceMode === 'string' ? base.interfaceMode : undefined)
  if (typeof value === 'string') {
    if (value !== 'figma' && value !== 'sketch') throw new TypeError('Unsupported interface mode')
    return { mode: value, changed: currentMode !== undefined && currentMode !== value }
  }
  const input = readMenuRecord(value, ['mode', 'shortcutProfile', 'shortcutOverrides', 'sketchView', 'sketchPause', 'figmaView', 'figmaReview', 'editHistory'])
  if (!input || (input.mode !== 'figma' && input.mode !== 'sketch'))
    throw new TypeError('Unsupported interface mode')
  if (input.mode === 'figma' && (input.sketchView !== undefined || input.sketchPause !== undefined))
    throw new TypeError('Unsupported interface mode')
  if (input.mode === 'sketch' && (input.figmaView !== undefined || input.figmaReview !== undefined))
    throw new TypeError('Unsupported interface mode')
  const update = { mode: input.mode, changed: currentMode !== undefined && currentMode !== input.mode }
  if (input.shortcutProfile !== undefined) {
    update.shortcutProfile = parseShortcutProfile(input.shortcutProfile)
    if (update.shortcutProfile !== base.shortcutProfile) update.changed = true
  }
  if (input.shortcutOverrides !== undefined) {
    update.shortcutOverrides = parseShortcutOverrides(input.shortcutOverrides)
    if (!sameShortcutOverrides(update.shortcutOverrides, base.shortcutOverrides)) update.changed = true
  }
  if (input.sketchView !== undefined) {
    const parsed = parseSketchViewOptions(input.sketchView, {
      sketchView: base.sketchView,
      sketchThumbnailChecked: base.sketchThumbnailChecked,
      sketchStackState: base.sketchStackState,
      sketchSharedStyleState: base.sketchSharedStyleState,
      sketchFrameOrder: base.sketchFrameOrder,
      sketchLibrarySwap: base.sketchLibrarySwap,
      sketchLibraryEdit: base.sketchLibraryEdit,
    })
    update.sketch = parsed.state
    if (parsed.changed) update.changed = true
  }
  if (input.sketchPause !== undefined) {
    const sketchPause = parseSmartLayoutPause(input.sketchPause)
    update.sketchPause = sketchPause
    if (sketchPause !== base.sketchPause) update.changed = true
  }
  if (input.figmaView !== undefined) {
    const parsed = parseFigmaViewOptions(input.figmaView, base.figmaView)
    update.figmaView = parsed.state
    if (parsed.changed) update.changed = true
  }
  if (input.figmaReview !== undefined) {
    const parsed = parseFigmaReviewVisibility(input.figmaReview, base.figmaReview)
    update.figmaReview = parsed.state
    if (parsed.changed) update.changed = true
  }
  if (input.editHistory !== undefined) {
    const editHistory = parseEditHistory(input.editHistory)
    update.editHistory = editHistory
    if (!base.editHistory || !sameEditHistory(editHistory, base.editHistory)) update.changed = true
  }
  return update
}

export function parseEditorMenuState(value, editorMenuCommands) {
  const state = readMenuRecord(value, ['mode', 'enabled', 'sketchPathAction', 'sketchCapabilities'])
  if (!state) throw new TypeError('Invalid editor menu state')
  const enabledInput = readMenuRecord(state.enabled, editorMenuCommands)
  if (!enabledInput) throw new TypeError('Invalid editor menu state')
  const sketchPathAction = state.sketchPathAction ?? 'none'
  if ((state.mode !== 'figma' && state.mode !== 'sketch') ||
      !['none', 'close', 'open'].includes(sketchPathAction) || (state.mode !== 'sketch' && sketchPathAction !== 'none') ||
      !editorMenuCommands.every(command => Object.hasOwn(enabledInput, command) && typeof enabledInput[command] === 'boolean'))
    throw new TypeError('Invalid editor menu state')
  const enabled = { ...enabledInput }
  let sketchCapabilities
  if (state.sketchCapabilities !== undefined) {
    if (state.mode !== 'sketch') throw new TypeError('Invalid editor menu state')
    const caps = readMenuRecord(state.sketchCapabilities, SKETCH_MENU_CAPABILITIES)
    if (!caps || !SKETCH_MENU_CAPABILITIES.every(key => Object.hasOwn(caps, key) ? typeof caps[key] === 'boolean' : key === 'canInsert'))
      throw new TypeError('Invalid editor menu state')
    sketchCapabilities = { canInsert: false, ...caps }
  }
  return { mode: state.mode, enabled, sketchPathAction, ...(sketchCapabilities ? { sketchCapabilities } : {}) }
}
