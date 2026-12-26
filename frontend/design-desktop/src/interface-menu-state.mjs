// Pure validation/merge helpers for interface and menu state IPC (#5258).
// Complete payloads are validated before main.mjs mutates state or rebuilds a
// menu, so a rejected field can never leave a half-applied layout switch.
import { isNativeShortcutCombo, isSketchCommandBarShortcut } from './keyboard-shortcuts.mjs'
import { record } from './security.mjs'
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

const cleanMenuText = (value, max = 120) => typeof value === 'string' && value.length > 0 && value.length <= max &&
  !/[\u0000-\u001f\u007f]/.test(value)

function parseSketchTextFeatures(value) {
  if (!Array.isArray(value) || value.length > 128) throw new TypeError('Unsupported Sketch text features')
  const seen = new Set()
  return value.map(feature => {
    if (!feature || typeof feature !== 'object' || Array.isArray(feature) ||
        !/^[A-Za-z0-9_]{1,4}$/.test(feature.tag ?? '') || seen.has(feature.tag) ||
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
  if (!Array.isArray(value) || value.length > 128) throw new TypeError('Unsupported Sketch data sources')
  const seen = new Set()
  return value.map(source => {
    if (!source || typeof source !== 'object' || Array.isArray(source) ||
        !cleanMenuText(source.id, 256) || seen.has(source.id) ||
        !cleanMenuText(source.name, 200) || !['text', 'json', 'images'].includes(source.kind) ||
        (source.builtin !== undefined && typeof source.builtin !== 'boolean'))
      throw new TypeError('Unsupported Sketch data source')
    seen.add(source.id)
    return { id: source.id, name: source.name, kind: source.kind, ...(source.builtin ? { builtin: true } : {}) }
  })
}

function menuRecord(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) return false
  return Reflect.ownKeys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return typeof key === 'string' && (!fields || fields.includes(key)) && descriptor.enumerable && 'value' in descriptor
  })
}

function parseStack(value) {
  if (value === null) return null
  const flags = ['wrap', 'includeBorders']
  const alignments = ['align', 'justify', 'wrapAlignment']
  if (!menuRecord(value, ['active', 'direction', 'layering', ...flags, ...alignments]) ||
      typeof value.active !== 'boolean' ||
      ![undefined, 'horizontal', 'vertical'].includes(value.direction) ||
      ![undefined, 'first-on-top', 'last-on-top'].includes(value.layering) ||
      flags.some(key => value[key] !== undefined && typeof value[key] !== 'boolean') ||
      alignments.some(key => value[key] !== undefined && !cleanMenuText(value[key], 32)))
    throw new TypeError('Unsupported Sketch stack state')
  return { ...value }
}

function parseSharedStyle(value) {
  if (value === null) return null
  const flags = ['linked', 'library', 'overridden', 'includeCorners', 'includeColor', 'includeAlignment']
  if (!menuRecord(value, ['kind', ...flags]) || !['none', 'layer', 'text'].includes(value.kind) ||
      flags.some(key => value[key] !== undefined && typeof value[key] !== 'boolean'))
    throw new TypeError('Unsupported Sketch shared style state')
  return { ...value }
}

export function parseSketchViewOptions(value, current) {
  const requiredBooleans = ['selection', 'highlight', 'guides', 'comments', 'resolved']
  const optionalBooleans = ['prototyping', 'renameFormat', 'grid', 'rulers', 'layout', 'minimap', 'pixelPreview']
  if (!menuRecord(value, [...requiredBooleans, ...optionalBooleans, 'commandBar', 'pixelFitting', 'thumbnail',
        'stack', 'sharedStyle', 'librarySwap', 'libraryEdit', 'frameOrder', 'textFeatures', 'dataSources']) ||
      typeof value.commandBar !== 'string' ||
      !isSketchCommandBarShortcut(value.commandBar) ||
      !requiredBooleans.every(key => typeof value[key] === 'boolean') ||
      !optionalBooleans.every(key => value[key] === undefined || typeof value[key] === 'boolean'))
    throw new TypeError('Unsupported Sketch view options')
  if (value.pixelFitting !== undefined && typeof value.pixelFitting !== 'boolean')
    throw new TypeError('Unsupported Sketch pixel fitting state')
  if (value.thumbnail !== undefined && typeof value.thumbnail !== 'boolean')
    throw new TypeError('Unsupported Sketch thumbnail state')
  const librarySwap = value.librarySwap ?? 'none'
  if (!['none', 'all', 'selection'].includes(librarySwap)) throw new TypeError('Unsupported library scope')
  const libraryEdit = value.libraryEdit ?? 'none'
  if (!['none', 'available', 'unavailable'].includes(libraryEdit)) throw new TypeError('Unsupported library state')
  const sketchFrameOrder = value.frameOrder === undefined ? 'ltr' : value.frameOrder
  if (!['ltr', 'rtl'].includes(sketchFrameOrder)) throw new TypeError('Unsupported Sketch frame order')
  const previous = current.sketchView
  const prototyping = value.prototyping ?? previous.prototyping
  const sketchThumbnailChecked = value.thumbnail === undefined ? current.sketchThumbnailChecked : value.thumbnail
  const sketchStackState = value.stack === undefined ? current.sketchStackState : parseStack(value.stack)
  const sketchSharedStyleState = value.sharedStyle === undefined ? current.sketchSharedStyleState : parseSharedStyle(value.sharedStyle)
  const textFeatures = value.textFeatures === undefined ? previous.textFeatures : parseSketchTextFeatures(value.textFeatures)
  const dataSources = value.dataSources === undefined ? previous.dataSources : parseSketchDataSources(value.dataSources)
  const sketchView = {
    ...(textFeatures !== undefined ? { textFeatures } : {}),
    ...(dataSources !== undefined ? { dataSources } : {}),
    renameFormat: value.renameFormat ?? previous.renameFormat,
    commandBar: value.commandBar,
    selection: value.selection,
    highlight: value.highlight,
    guides: value.guides,
    comments: value.comments,
    resolved: value.resolved,
    prototyping,
    grid: value.grid ?? previous.grid,
    rulers: value.rulers ?? previous.rulers,
    layout: value.layout ?? previous.layout,
    minimap: value.minimap ?? previous.minimap,
    pixelFitting: value.pixelFitting === undefined ? previous.pixelFitting : value.pixelFitting,
    pixelPreview: value.pixelPreview ?? previous.pixelPreview,
  }
  const changed =
    current.sketchFrameOrder !== sketchFrameOrder ||
    current.sketchLibraryEdit !== libraryEdit ||
    current.sketchLibrarySwap !== librarySwap ||
    current.sketchThumbnailChecked !== sketchThumbnailChecked ||
    Object.keys(sketchView).some(key =>
      key === 'textFeatures' || key === 'dataSources'
        ? JSON.stringify(sketchView[key] ?? null) !== JSON.stringify(previous[key] ?? null)
        : sketchView[key] !== previous[key]) ||
    JSON.stringify(current.sketchStackState) !== JSON.stringify(sketchStackState) ||
    JSON.stringify(current.sketchSharedStyleState) !== JSON.stringify(sketchSharedStyleState)
  return {
    changed,
    pixelPreviewSpecified: value.pixelPreview !== undefined,
    state: {
      sketchView, sketchThumbnailChecked, sketchStackState, sketchSharedStyleState,
      sketchFrameOrder, sketchLibrarySwap: librarySwap, sketchLibraryEdit: libraryEdit,
    },
  }
}

export function parseFigmaViewOptions(value, current = DEFAULT_FIGMA_VIEW) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('Unsupported Figma view options')
  const keys = Object.keys(DEFAULT_FIGMA_VIEW)
  if (Object.keys(value).some(key => !keys.includes(key)) ||
      !keys.every(key => value[key] === undefined || typeof value[key] === 'boolean'))
    throw new TypeError('Unsupported Figma view options')
  const next = { ...current }
  let changed = false
  for (const key of keys) {
    if (value[key] === undefined) continue
    if (next[key] !== value[key]) changed = true
    next[key] = value[key]
  }
  return { changed, state: next }
}

export function parseFigmaReviewVisibility(value, current = DEFAULT_FIGMA_REVIEW) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.comments !== 'boolean' || typeof value.annotations !== 'boolean' ||
      Object.keys(value).some(key => !['comments', 'annotations', 'maskOutlines', 'frameOutlines', 'showSlices'].includes(key)) ||
      ['maskOutlines', 'frameOutlines', 'showSlices'].some(key => value[key] !== undefined && typeof value[key] !== 'boolean'))
    throw new TypeError('Unsupported Figma review visibility')
  const next = {
    ...current,
    comments: value.comments,
    annotations: value.annotations,
    ...(value.maskOutlines !== undefined ? { maskOutlines: value.maskOutlines } : {}),
    ...(value.frameOutlines !== undefined ? { frameOutlines: value.frameOutlines } : {}),
    ...(value.showSlices !== undefined ? { showSlices: value.showSlices } : {}),
  }
  const changed = Object.keys(next).some(key => next[key] !== current[key])
  return { changed, state: next }
}

export function parseSmartLayoutPause(value) {
  if (value !== null && typeof value !== 'boolean') throw new TypeError('Invalid Smart Layout pause state')
  return value
}

export function parseEditHistory(value) {
  if (!menuRecord(value, ['canUndo', 'canRedo', 'undoLabel', 'redoLabel']) ||
      typeof value.canUndo !== 'boolean' || typeof value.canRedo !== 'boolean' ||
      (value.undoLabel !== undefined && (typeof value.undoLabel !== 'string' || value.undoLabel.length > 200)) ||
      (value.redoLabel !== undefined && (typeof value.redoLabel !== 'string' || value.redoLabel.length > 200)))
    throw new TypeError('Unsupported edit history state')
  const label = text => text?.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '') || undefined
  return {
    canUndo: value.canUndo,
    canRedo: value.canRedo,
    undoLabel: label(value.undoLabel),
    redoLabel: label(value.redoLabel),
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

export function parseShortcutOverrides(value) {
  if (!menuRecord(value)) throw new TypeError('Unsupported shortcut overrides')
  const entries = Object.entries(value)
  if (entries.length > 128) throw new RangeError('Too many shortcut overrides')
  const next = {}
  for (const [command, combo] of entries) {
    if (Object.hasOwn(Object.prototype, command) || command === 'prototype' ||
        !/^[a-z][a-z0-9-]{1,64}$/.test(command) || (combo !== null && combo !== '' && !isNativeShortcutCombo(combo))) {
      throw new TypeError('Invalid shortcut override entry')
    }
    next[command] = combo ?? ''
  }
  return next
}

export function parseInterfaceModeUpdate(value, current) {
  if (typeof value === 'string') {
    if (value !== 'figma' && value !== 'sketch') throw new TypeError('Unsupported interface mode')
    return { mode: value, changed: false }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (value.mode !== 'figma' && value.mode !== 'sketch') ||
      Object.keys(value).some(key => !['mode', 'shortcutProfile', 'shortcutOverrides', 'sketchView', 'sketchPause', 'figmaView', 'figmaReview', 'editHistory'].includes(key)))
    throw new TypeError('Unsupported interface mode')
  const update = { mode: value.mode, changed: false }
  if (value.shortcutProfile !== undefined) update.shortcutProfile = parseShortcutProfile(value.shortcutProfile)
  if (value.shortcutOverrides !== undefined) {
    update.shortcutOverrides = parseShortcutOverrides(value.shortcutOverrides)
    if (JSON.stringify(update.shortcutOverrides) !== JSON.stringify(current.shortcutOverrides ?? {})) update.changed = true
  }
  if (value.sketchView !== undefined) {
    const parsed = parseSketchViewOptions(value.sketchView, {
      sketchView: current.sketchView,
      sketchThumbnailChecked: current.sketchThumbnailChecked,
      sketchStackState: current.sketchStackState,
      sketchSharedStyleState: current.sketchSharedStyleState,
      sketchFrameOrder: current.sketchFrameOrder,
      sketchLibrarySwap: current.sketchLibrarySwap,
      sketchLibraryEdit: current.sketchLibraryEdit,
    })
    update.sketch = parsed.state
    if (parsed.changed) update.changed = true
  }
  if (value.sketchPause !== undefined) {
    const sketchPause = parseSmartLayoutPause(value.sketchPause)
    update.sketchPause = sketchPause
    if (sketchPause !== current.sketchPause) update.changed = true
  }
  if (value.figmaView !== undefined) {
    const parsed = parseFigmaViewOptions(value.figmaView, current.figmaView)
    update.figmaView = parsed.state
    if (parsed.changed) update.changed = true
  }
  if (value.figmaReview !== undefined) {
    const parsed = parseFigmaReviewVisibility(value.figmaReview, current.figmaReview)
    update.figmaReview = parsed.state
    if (parsed.changed) update.changed = true
  }
  if (value.editHistory !== undefined) {
    const editHistory = parseEditHistory(value.editHistory)
    update.editHistory = editHistory
    if (!sameEditHistory(editHistory, current.editHistory)) update.changed = true
  }
  return update
}

export function parseEditorMenuState(value, editorMenuCommands) {
  const state = record(value, ['mode', 'enabled', 'sketchPathAction', 'sketchCapabilities'])
  const enabled = record(state.enabled, editorMenuCommands)
  const sketchPathAction = state.sketchPathAction ?? 'none'
  if ((state.mode !== 'figma' && state.mode !== 'sketch') ||
      !['none', 'close', 'open'].includes(sketchPathAction) || (state.mode !== 'sketch' && sketchPathAction !== 'none') ||
      !editorMenuCommands.every(command => Object.hasOwn(enabled, command) && typeof enabled[command] === 'boolean'))
    throw new TypeError('Invalid editor menu state')
  let sketchCapabilities
  if (state.sketchCapabilities !== undefined) {
    if (state.mode !== 'sketch') throw new TypeError('Invalid editor menu state')
    const caps = record(state.sketchCapabilities, SKETCH_MENU_CAPABILITIES)
    if (!SKETCH_MENU_CAPABILITIES.every(key => Object.hasOwn(caps, key) ? typeof caps[key] === 'boolean' : key === 'canInsert'))
      throw new TypeError('Invalid editor menu state')
    sketchCapabilities = { canInsert: false, ...caps }
  }
  return { mode: state.mode, enabled, sketchPathAction, ...(sketchCapabilities ? { sketchCapabilities } : {}) }
}
