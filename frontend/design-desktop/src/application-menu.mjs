// Pure Electron application menu template builders extracted from main.mjs.
// Keep platform explicit via arguments so unit tests mocking process.platform
// inside main.mjs continue to exercise darwin, win32, and linux branches.

import { crossPlatformAccelerator, nativeAcceleratorFromShortcut, nativeMenuShortcut } from './keyboard-shortcuts.mjs'
import { pixelPreviewShortcut, sketchManifestAccelerator, sketchPluginAccelerator } from './shortcut-platform.mjs'
import { declaredPluginEcosystem, pluginEcosystemForInterfaceMode, pluginEcosystemMatchesLayout } from './plugin-ecosystem.mjs'
import { parseSketchManifestValue } from './sketch-manifest-admission.mjs'

function sendIfEnabled(sendCommand, command) {
  return function (menuItem) {
    if ((menuItem ?? this)?.enabled !== false) sendCommand(command)
  }
}

export const editorMenuCommands = Object.freeze([
  'undo', 'redo', 'cut', 'copy', 'delete', 'rename', 'group', 'ungroup', 'detach-instance', 'sketch-detach-all-contents',
  'copy-as-png', 'copy-as-svg', 'copy-as-css', 'copy-as-html', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose',
  'copy-properties', 'sketch-copy-css', 'split-vector', 'simplify-vector',
])
const editorMenuIds = new Map(editorMenuCommands.map(command =>
  [command === 'sketch-copy-css' ? command : `editor-${command}`, command]))

const CJK_DETAIL_RE = /[\u3400-\u9fff]/

/** Edit-menu history labels shared by the full template builder and the
 * in-place `set-edit-history` update. Keeping one formatter guarantees the
 * native macOS menu never diverges between a full rebuild and field mutation. */
export function editHistoryMenuLabels(interfaceLocale, editHistory) {
  const english = interfaceLocale === 'en'
  const label = (baseEn, baseZh, detail) => {
    if (detail && !(english && CJK_DETAIL_RE.test(detail))) return `${english ? baseEn : baseZh} ${detail}`
    return english ? baseEn : baseZh
  }
  return Object.freeze({
    undo: label('Undo', '撤销', editHistory?.undoLabel),
    redo: label('Redo', '重做', editHistory?.redoLabel),
  })
}

/** Update the already-indexed undo/redo native MenuItem labels without
 * rebuilding the application menu. Returns false when the indexed items are
 * absent (for example before the first window builds the menu), so the host
 * can fall back to a full rebuild. */
export function applyEditHistoryMenuLabels(editorMenuItems, interfaceLocale, editHistory) {
  const undo = editorMenuItems.find(entry => entry.command === 'undo')?.item
  const redo = editorMenuItems.find(entry => entry.command === 'redo')?.item
  if (!undo || !redo) return false
  const labels = editHistoryMenuLabels(interfaceLocale, editHistory)
  if (undo.label !== labels.undo) undo.label = labels.undo
  if (redo.label !== labels.redo) redo.label = labels.redo
  return true
}

export function indexEditorMenuItems(menu) {
  const found = []
  const visit = items => {
    for (const item of items) {
      const command = editorMenuIds.get(item.id)
      if (command) found.push({ item, command })
      if (item.submenu) visit(item.submenu.items ?? item.submenu)
    }
  }
  visit(menu.items ?? menu)
  return found
}

/** Update the sketch view/arrange checkbox and command states in place so
 * selecting layers does not synchronously rebuild every native menu. Returns
 * false when the live menu does not carry the expected items. */
export function applySketchMenuState(menu, state = {}) {
  if (!menu) return false
  const items = new Map()
  const visit = list => {
    for (const item of list ?? []) {
      if (item.id) items.set(item.id, item)
      if (item.submenu) visit(item.submenu.items ?? item.submenu)
    }
  }
  visit(menu.items ?? menu)
  if (!items.size) return false
  const view = state.sketchView ?? {}
  const checked = {
    'sketch-view-prototyping': !!view.prototyping,
    'sketch-view-selection': !!view.selection,
    'sketch-view-highlight': !!view.highlight,
    'sketch-view-guides': !!view.guides,
    'sketch-view-rulers': !!view.rulers,
    'sketch-view-grid': !!view.grid,
    'sketch-view-layout': !!view.layout,
    'sketch-view-minimap': !!view.minimap,
    'sketch-view-comments': !!view.comments,
    'sketch-view-resolved': !!view.resolved,
    'sketch-view-pixel-preview': !!view.pixelPreview,
    'sketch-view-pixel-fitting': !!view.pixelFitting,
    'sketch-set-thumbnail': !!state.sketchThumbnailChecked,
    'sketch-stack-direction-horizontal': state.sketchStackState?.direction === 'horizontal',
    'sketch-stack-direction-vertical': state.sketchStackState?.direction === 'vertical',
    'sketch-stack-justify-start': state.sketchStackState?.justify === 'start',
    'sketch-stack-justify-center': state.sketchStackState?.justify === 'center',
    'sketch-stack-justify-end': state.sketchStackState?.justify === 'end',
    'sketch-stack-justify-between': state.sketchStackState?.justify === 'space-between',
    'sketch-stack-justify-evenly': state.sketchStackState?.justify === 'space-evenly',
    'sketch-stack-justify-around': state.sketchStackState?.justify === 'space-around',
    'sketch-stack-align-start': state.sketchStackState?.align === 'start',
    'sketch-stack-align-center': state.sketchStackState?.align === 'center',
    'sketch-stack-align-end': state.sketchStackState?.align === 'end',
    'sketch-stack-align-stretch': state.sketchStackState?.align === 'stretch',
    'sketch-stack-wrap': !!state.sketchStackState?.wrap,
    'sketch-stack-wrap-start': state.sketchStackState?.wrapAlignment === 'start',
    'sketch-stack-wrap-center': state.sketchStackState?.wrapAlignment === 'center',
    'sketch-stack-wrap-end': state.sketchStackState?.wrapAlignment === 'end',
    'sketch-stack-wrap-between': state.sketchStackState?.wrapAlignment === 'space-between',
    'sketch-stack-wrap-evenly': state.sketchStackState?.wrapAlignment === 'space-evenly',
    'sketch-stack-wrap-around': state.sketchStackState?.wrapAlignment === 'space-around',
    'sketch-stack-include-borders': !!state.sketchStackState?.includeBorders,
    'sketch-stack-layering-first': state.sketchStackState?.layering === 'first-on-top',
    'sketch-stack-layering-last': state.sketchStackState?.layering === 'last-on-top',
    'sketch-shared-style-corners': !!state.sketchSharedStyleState?.includeCorners,
    'sketch-shared-style-color': state.sketchSharedStyleState?.includeColor !== false,
    'sketch-shared-style-alignment': state.sketchSharedStyleState?.includeAlignment !== false,
    ...(state.guidesLocked !== undefined ? { 'sketch-view-lock-guides': !!state.guidesLocked } : {}),
    ...(state.sketchSmartLayoutPause !== undefined ? { 'sketch-toggle-smart-layout-pause': state.sketchSmartLayoutPause === true } : {}),
  }
  let matched = 0
  for (const [id, value] of Object.entries(checked)) {
    const item = items.get(id)
    if (!item) continue
    matched++
    if (item.checked !== value) item.checked = value
  }
  const enabled = {
    'sketch-replace-selected-library': state.sketchLibrarySwap === 'selection',
    'sketch-replace-library': state.sketchLibrarySwap !== 'none' && state.sketchLibrarySwap !== undefined,
    'sketch-edit-source': state.sketchLibraryEdit !== 'unavailable' &&
      (state.sketchCapabilities ? state.sketchCapabilities.canEditSelection === true : true),
    'sketch-rename-last-format': !!view.renameFormat &&
      (state.sketchCapabilities ? state.sketchCapabilities.mutable === true : true),
    ...(state.sketchSmartLayoutPause !== undefined ? { 'sketch-toggle-smart-layout-pause': state.sketchSmartLayoutPause !== null } : {}),
  }
  for (const [id, value] of Object.entries(enabled)) {
    const item = items.get(id)
    if (!item) continue
    matched++
    if (item.enabled !== value) item.enabled = value
  }
  const locale = state.interfaceLocale === 'en' ? 'en' : 'zh-CN'
  const editSource = items.get('sketch-edit-source')
  if (editSource) {
    matched++
    const label = state.sketchLibraryEdit === 'none'
      ? ({ en: 'Edit', 'zh-CN': '编辑' })[locale]
      : ({ en: 'Edit in Library', 'zh-CN': '在组件库中编辑' })[locale]
    if (editSource.label !== label) editSource.label = label
  }
  const sharedStyleOpen = items.get('sketch-shared-style-open-assets')
  if (sharedStyleOpen) {
    matched++
    const label = state.sketchSharedStyleState?.library
      ? ({ en: 'Open in Library', 'zh-CN': '在组件库中打开' })[locale]
      : ({ en: 'Open in Assets View', 'zh-CN': '在资源视图中打开' })[locale]
    if (sharedStyleOpen.label !== label) sharedStyleOpen.label = label
  }
  const autoLink = items.get('sketch-auto-link-right')
  if (autoLink) {
    matched++
    const label = state.sketchFrameOrder === 'rtl'
      ? ({ en: 'Auto Link to Left Frame', 'zh-CN': '自动链接到左侧的画框' })[locale]
      : ({ en: 'Auto Link to Right Frame', 'zh-CN': '自动链接到右侧的画框' })[locale]
    if (autoLink.label !== label) autoLink.label = label
  }
  const commandBar = items.get('sketch-view-command-bar')
  if (commandBar && typeof view.commandBar === 'string') {
    matched++
    const accelerator = view.commandBar.replace('Mod+', 'CmdOrCtrl+')
    if (commandBar.accelerator !== accelerator) commandBar.accelerator = accelerator
  }
  return matched > 0
}

function sketchAlignments(platform = 'darwin') {
  return [
    ['Left', 'align-left', crossPlatformAccelerator('Control+Command+Left', 'Alt+A', platform)],
    ['Horizontally', 'align-horizontal-center', crossPlatformAccelerator('Control+Command+H', 'Alt+H', platform)],
    ['Right', 'align-right', crossPlatformAccelerator('Control+Command+Right', 'Alt+D', platform)],
    ['Top', 'align-top', crossPlatformAccelerator('Control+Command+Up', 'Alt+W', platform)],
    ['Vertically', 'align-vertical-center', crossPlatformAccelerator('Control+Command+V', 'Alt+V', platform)],
    ['Bottom', 'align-bottom', crossPlatformAccelerator('Control+Command+Down', 'Alt+S', platform)],
  ]
}

const FIGMA_PREFERENCE_MENU_SPECS = Object.freeze([
  ['figma-pref-keep-tool-selected', 'Keep Tool Selected After Use', 'keepToolSelected', 'toggle-keep-tool-selected', false],
  ['figma-pref-right-click-pan', 'Right-Click and Drag to Pan', 'rightClickPan', 'toggle-right-click-pan', false],
  ['figma-pref-invert-zoom', 'Invert Zoom Direction', 'invertZoom', 'toggle-figma-invert-zoom', false],
  ['figma-pref-keyboard-zoom-selection', 'Keyboard Zooms into Selection', 'keyboardZoomSelection', 'toggle-figma-keyboard-zoom-selection', true],
  null,
  ['figma-pref-snap-geometry', 'Snap to Geometry', 'snapGeometry', 'toggle-figma-snap-geometry', true],
  ['figma-pref-snap-objects', 'Snap to Objects', 'snapObjects', 'toggle-figma-snap-objects', true],
  ['figma-pref-highlight-hover', 'Highlight Layers on Hover', 'highlightHover', 'toggle-figma-highlight-hover', true],
  ['figma-pref-show-dimensions', 'Show Dimensions on Objects', 'showDimensions', 'toggle-figma-show-dimensions', true],
  ['figma-pref-hide-ui-changes', 'Hide Canvas UI During Changes', 'hideUiChanges', 'toggle-figma-hide-ui-changes', false],
  null,
  ['figma-pref-rename-duplicates', 'Rename Duplicated Layers', 'renameDuplicates', 'toggle-figma-rename-duplicates', true],
  ['figma-pref-flip-resizing', 'Flip Objects While Resizing', 'flipResizing', 'toggle-figma-flip-resizing', true],
  ['figma-pref-smart-quotes', 'Use Smart Quotes / Symbols', 'smartQuotes', 'toggle-figma-smart-quotes', false],
  ['figma-pref-number-opacity', 'Use Number Keys for Opacity', 'numberOpacity', 'toggle-figma-number-opacity', true],
  ['figma-pref-old-outlines-shortcut', 'Use Old Shortcuts for Outlines', 'oldOutlinesShortcut', 'toggle-figma-old-outlines-shortcut', false],
  ['figma-pref-arrow-rotate', 'Use ⌘⌥↑/↓ to Rotate Layers', 'arrowRotate', 'toggle-figma-arrow-rotate', false],
])

export function buildFigmaPreferencesSubmenu(figmaView = {}, sendCommand) {
  const view = figmaView ?? {}
  return FIGMA_PREFERENCE_MENU_SPECS.map(spec => {
    if (!spec) return { type: 'separator' }
    const [id, label, key, command, defaultValue] = spec
    const checked = view[key] === undefined ? defaultValue : !!view[key]
    return {
      id,
      label,
      type: 'checkbox',
      checked,
      click: item => { if (item) item.checked = checked; sendCommand(command) },
    }
  })
}

function figmaOutlinesAccelerator(platform, oldOutlinesShortcut) {
  if (platform === 'darwin') return 'Command+Y'
  if (platform === 'win32') return oldOutlinesShortcut ? 'Control+Shift+3' : 'CmdOrCtrl+Shift+O'
  return 'Shift+O'
}

export function applyFigmaMenuState(menu, state = {}) {
  if (!menu) return false
  const items = new Map()
  const visit = list => {
    for (const item of list ?? []) {
      if (item.id) items.set(item.id, item)
      if (item.submenu) visit(item.submenu.items ?? item.submenu)
    }
  }
  visit(menu.items ?? menu)
  if (!items.size) return false
  const view = state.figmaView ?? {}
  const review = { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true, ...state.figmaReview }
  const checked = {
    'figma-view-pixel-grid': !!view.pixelGrid,
    'figma-view-layout-grids': !!view.layoutGrids,
    'figma-view-rulers': !!view.rulers,
    'figma-view-outlines': !!view.outlines,
    'figma-view-outline-hidden': view.outlineHiddenLayers !== false,
    'figma-view-outline-bounds': !!view.outlineObjectBounds,
    'figma-view-pixel-preview': !!view.pixelPreview,
    'figma-view-minimize-left-nav': !!view.minimizeLeftNav,
    'figma-text-spell-check': view.spellCheck !== false,
    'figma-review-comments': !!review.comments,
    'figma-review-annotations': !!review.annotations,
    'figma-review-mask-outlines': !!review.maskOutlines,
    'figma-review-frame-outlines': !!review.frameOutlines,
    'figma-review-show-slices': review.showSlices !== false,
    ...(state.guidesLocked !== undefined ? { 'figma-view-lock-guides': !!state.guidesLocked } : {}),
    ...(state.figmaPropertyLabels !== undefined ? { 'figma-view-property-labels': state.figmaPropertyLabels === true } : {}),
  }
  for (const spec of FIGMA_PREFERENCE_MENU_SPECS) {
    if (!spec) continue
    const [id, , key, , defaultValue] = spec
    checked[id] = view[key] === undefined ? defaultValue : !!view[key]
  }
  let matched = 0
  for (const [id, value] of Object.entries(checked)) {
    const item = items.get(id)
    if (!item) continue
    matched++
    if (item.checked !== value) item.checked = value
  }
  const outlinesItem = items.get('figma-view-outlines')
  if (outlinesItem && (state.figmaView !== undefined || state.platform !== undefined)) {
    const inferredPlatform = state.platform ?? (
      outlinesItem.accelerator === 'CmdOrCtrl+Shift+O' || outlinesItem.accelerator === 'Control+Shift+3'
        ? 'win32'
        : outlinesItem.accelerator === 'Command+Y'
          ? 'darwin'
          : outlinesItem.accelerator === 'Shift+O'
            ? 'linux'
            : process.platform
    )
    const accelerator = figmaOutlinesAccelerator(inferredPlatform, !!view.oldOutlinesShortcut)
    if (outlinesItem.accelerator !== accelerator) outlinesItem.accelerator = accelerator
  }
  return matched > 0
}

export function buildViewMenu({ platform, guiTest, captureGuiScreenshot, figmaMenu, sketchMenu, sketchView, figmaView, figmaPropertyLabels, figmaReview = { comments: true, annotations: true }, guidesLocked = false, appearance = 'system', pixelPreview, shortcutOverrides = {}, sendCommand }) {
  const review = { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true, ...figmaReview }
  const figmaState = figmaView ?? {}
  const showPixels = pixelPreview ?? (figmaMenu && figmaView ? !!figmaState.pixelPreview : sketchView?.pixelPreview ?? false)
  // The Assets View tabs own their contextual keyboard shortcuts.
  const assetViewItems = sketchMenu ? [
    { label: 'Components', click: () => sendCommand('sketch-assets-symbols') },
    { label: 'Text Styles', click: () => sendCommand('sketch-assets-text') },
    { label: 'Layer Styles', click: () => sendCommand('sketch-assets-layer') },
    { label: 'Colors', click: () => sendCommand('sketch-assets-color') },
    { label: 'Frame Templates', accelerator: crossPlatformAccelerator('Command+5', 'CmdOrCtrl+5', platform), registerAccelerator: false, click: () => sendCommand('sketch-assets-frames') },
    { label: 'Graphic Templates', accelerator: crossPlatformAccelerator('Command+6', 'CmdOrCtrl+6', platform), registerAccelerator: false, click: () => sendCommand('sketch-assets-graphics') },
    { label: 'Show as Grid', click: () => sendCommand('sketch-assets-view-grid') },
    { label: 'Show as List', click: () => sendCommand('sketch-assets-view-list') },
  ] : []
  return {
    label: 'View',
    submenu: [
      ...(guiTest ? [{
        label: 'Capture GUI test screenshot',
        accelerator: 'CmdOrCtrl+Shift+9',
        click: captureGuiScreenshot,
      }, { type: 'separator' }] : []),
      ...(figmaMenu ? [
        { id: 'figma-view-pixel-grid', label: 'Pixel Grid', type: 'checkbox', checked: !!figmaState.pixelGrid, accelerator: "Shift+'", registerAccelerator: false, click: item => { if (item) item.checked = !!figmaState.pixelGrid; sendCommand('toggle-pixel-grid') } },
        { id: 'figma-view-layout-grids', label: 'Layout Grids', type: 'checkbox', checked: !!figmaState.layoutGrids, accelerator: 'Shift+G', registerAccelerator: false, click: item => { if (item) item.checked = !!figmaState.layoutGrids; sendCommand('toggle-layout-grids') } },
        { id: 'figma-view-rulers', label: 'Rulers', type: 'checkbox', checked: !!figmaState.rulers, accelerator: 'Shift+R', registerAccelerator: false, click: item => { if (item) item.checked = !!figmaState.rulers; sendCommand('toggle-rulers') } },
        { id: 'figma-view-lock-guides', label: 'Lock Guides', type: 'checkbox', checked: guidesLocked, click: item => { if (item) item.checked = guidesLocked; sendCommand('toggle-lock-guides') } },
        { label: 'Reset Ruler Origin', click: () => sendCommand('reset-ruler-origin') },
        { id: 'figma-review-comments', label: 'Show Comments', type: 'checkbox', checked: review.comments,
          click: item => { if (item) item.checked = review.comments; sendCommand('figma-show-comments') } },
        { id: 'figma-review-annotations', label: 'Show Annotations', type: 'checkbox', checked: review.annotations,
          click: item => { if (item) item.checked = review.annotations; sendCommand('figma-show-annotations') } },
        {
          label: 'Outlines',
          submenu: [
            { id: 'figma-view-outlines', label: 'Show Outlines', type: 'checkbox', checked: !!figmaState.outlines, accelerator: figmaOutlinesAccelerator(platform, !!figmaState.oldOutlinesShortcut), registerAccelerator: false, click: item => { if (item) item.checked = !!figmaState.outlines; sendCommand('toggle-outlines') } },
            { type: 'separator' },
            { id: 'figma-view-outline-hidden', label: 'Include Hidden Layers', type: 'checkbox', checked: figmaState.outlineHiddenLayers !== false, click: item => { if (item) item.checked = figmaState.outlineHiddenLayers !== false; sendCommand('toggle-outline-hidden-layers') } },
            { id: 'figma-view-outline-bounds', label: 'Include Object Bounds', type: 'checkbox', checked: !!figmaState.outlineObjectBounds, click: item => { if (item) item.checked = !!figmaState.outlineObjectBounds; sendCommand('toggle-outline-object-bounds') } },
          ],
        },
        { id: 'figma-review-mask-outlines', label: 'Mask Outlines', type: 'checkbox', checked: !!review.maskOutlines, click: item => { if (item) item.checked = !!review.maskOutlines; sendCommand('toggle-mask-outlines') } },
        { id: 'figma-review-frame-outlines', label: 'Frame Outlines', type: 'checkbox', checked: !!review.frameOutlines, click: item => { if (item) item.checked = !!review.frameOutlines; sendCommand('toggle-frame-outlines') } },
        { id: 'figma-review-show-slices', label: 'Show Slices', type: 'checkbox', checked: review.showSlices !== false, click: item => { if (item) item.checked = review.showSlices !== false; sendCommand('toggle-show-slices') } },
        { label: 'Accessibility Settings…', click: () => sendCommand('accessibility-settings') },
        { id: 'figma-view-property-labels', label: 'Additional labels', type: 'checkbox', checked: figmaPropertyLabels === true,
          click: item => { if (item) item.checked = figmaPropertyLabels === true; sendCommand('toggle-property-labels') } },
        {
          label: 'Panels',
          submenu: [
            { label: 'Open Layers Panel', accelerator: 'Alt+1', registerAccelerator: false, click: () => sendCommand('show-layers-panel') },
            { label: 'Open Assets Panel', accelerator: 'Alt+2', registerAccelerator: false, click: () => sendCommand('show-assets-panel') },
            { label: 'Open Design Panel', accelerator: 'Alt+8', registerAccelerator: false, click: () => sendCommand('show-design-panel') },
            { label: 'Open Prototype Panel', accelerator: 'Alt+9', registerAccelerator: false, click: () => sendCommand('show-prototype-panel') },
            { type: 'separator' },
            { label: 'Toggle Variables', click: () => sendCommand('toggle-variables-panel') },
          ],
        },
        { id: 'figma-view-minimize-left-nav', label: 'Minimize Left Navigation Bar', type: 'checkbox', checked: !!figmaState.minimizeLeftNav,
          click: item => { if (item) item.checked = !!figmaState.minimizeLeftNav; sendCommand('toggle-minimize-left-nav') } },
        { label: 'Show/Hide Sidebar', accelerator: 'CmdOrCtrl+Shift+\\', registerAccelerator: false, click: () => sendCommand('toggle-left-sidebar') },
        { label: 'Show/Hide Inspector', click: () => sendCommand('toggle-right-inspector') },
        { label: 'Show Minimap', click: () => sendCommand('toggle-overview') },
        { id: 'figma-view-pixel-preview', label: 'Show Pixels on Zoom', type: 'checkbox', checked: showPixels,
          ...nativeMenuShortcut('toggle-pixel-preview', nativeAcceleratorFromShortcut(pixelPreviewShortcut(platform, 'figma'), platform), { platform, shortcutOverrides, registerAccelerator: false }),
          click: item => { if (item) item.checked = showPixels; sendCommand('toggle-pixel-preview') } },
        { label: 'Show/Hide UI', accelerator: 'CmdOrCtrl+\\', registerAccelerator: false, click: () => sendCommand('toggle-ui') },
        { label: 'Minimize UI', accelerator: 'Shift+\\', registerAccelerator: false, click: () => sendCommand('minimize-ui') },
        { label: 'Switch to Dev Mode', accelerator: 'Shift+D', registerAccelerator: false, click: () => sendCommand('toggle-dev-mode') },
        { label: 'Memory Usage', click: () => sendCommand('toggle-memory-usage') },
        { type: 'separator' },
      ] : []),
      { label: 'Center Selection', ...(sketchMenu ? { accelerator: crossPlatformAccelerator('Command+3', 'CmdOrCtrl+3', platform), registerAccelerator: false } : {}), click: () => sendCommand('center-selection') },
      ...(sketchMenu ? [
        { label: 'Canvas', accelerator: 'Control+1', registerAccelerator: false, click: () => sendCommand('sketch-show-canvas') },
        { label: 'Assets', accelerator: 'Control+2', registerAccelerator: false, click: () => sendCommand('sketch-show-assets') },
        // Keep the native Linux dropdown short enough to open below the menu bar.
        ...(platform === 'linux' ? [{ label: 'Browse Assets', submenu: assetViewItems }] : assetViewItems),
        { id: 'sketch-view-prototyping', label: 'Show Prototyping', type: 'checkbox', checked: sketchView.prototyping, accelerator: crossPlatformAccelerator('Alt+Command+P', 'CmdOrCtrl+Alt+P', platform), registerAccelerator: false,
          click: item => { if (item) item.checked = sketchView.prototyping; sendCommand('sketch-show-prototyping') } },
        { label: 'Sidebar', submenu: [
          { label: 'Show/Hide Sidebar', accelerator: crossPlatformAccelerator('Alt+Command+1', 'CmdOrCtrl+Alt+1', platform), registerAccelerator: false, click: () => sendCommand('toggle-left-sidebar') },
          { label: 'Focus Layer List', accelerator: crossPlatformAccelerator('Control+F', 'Alt+Shift+F', platform), registerAccelerator: false, click: () => sendCommand('sketch-focus-layers') },
          { label: 'Collapse All Groups', accelerator: crossPlatformAccelerator('Control+Command+C', 'CmdOrCtrl+Alt+Shift+C', platform), registerAccelerator: false, click: () => sendCommand('sketch-collapse-layers') },
          { label: 'Reveal Selection in Layer List', accelerator: crossPlatformAccelerator('Shift+Command+J', 'CmdOrCtrl+Shift+J', platform), registerAccelerator: false, click: () => sendCommand('sketch-reveal-layer') },
        ] },
        { label: 'Canvas Display', submenu: [
          { id: 'sketch-view-selection', label: 'Layer Selection', type: 'checkbox', checked: sketchView.selection, click: item => { if (item) item.checked = sketchView.selection; sendCommand('sketch-show-selection') } },
          { id: 'sketch-view-highlight', label: 'Layer Highlight', type: 'checkbox', checked: sketchView.highlight, click: item => { if (item) item.checked = sketchView.highlight; sendCommand('sketch-show-highlight') } },
          { id: 'sketch-view-guides', label: 'All Guides', type: 'checkbox', checked: sketchView.guides, click: item => { if (item) item.checked = sketchView.guides; sendCommand('sketch-show-guides') } },
          { id: 'sketch-view-lock-guides', label: 'Lock Guides', type: 'checkbox', checked: guidesLocked, click: item => { if (item) item.checked = guidesLocked; sendCommand('toggle-lock-guides') } },
          { label: 'Reset Ruler Origin', click: () => sendCommand('reset-ruler-origin') },
          { type: 'separator' },
          { id: 'sketch-view-rulers', label: 'Rulers', type: 'checkbox', checked: !!sketchView.rulers, accelerator: crossPlatformAccelerator('Control+R', 'Alt+R', platform), registerAccelerator: false,
            click: item => { if (item) item.checked = !!sketchView.rulers; sendCommand('toggle-rulers') } },
          { id: 'sketch-view-grid', label: 'Show Grid', type: 'checkbox', checked: !!sketchView.grid, accelerator: crossPlatformAccelerator('Control+G', 'Alt+G', platform), registerAccelerator: false,
            click: item => { if (item) item.checked = !!sketchView.grid; sendCommand('toggle-grid') } },
          { label: 'Grid Settings…', accelerator: crossPlatformAccelerator('Control+Command+G', 'CmdOrCtrl+Alt+Shift+G', platform), registerAccelerator: false, click: () => sendCommand('sketch-grid-settings') },
          { id: 'sketch-view-layout', label: 'Show Layout', type: 'checkbox', checked: !!sketchView.layout, accelerator: crossPlatformAccelerator('Control+L', 'Alt+L', platform), registerAccelerator: false,
            click: item => { if (item) item.checked = !!sketchView.layout; sendCommand('toggle-layout-guides') } },
          { label: 'Layout Settings…', accelerator: crossPlatformAccelerator('Control+Command+L', 'CmdOrCtrl+Alt+Shift+P', platform), registerAccelerator: false, click: () => sendCommand('sketch-layout-settings') },
          { label: 'Hide All Grids and Layouts', click: () => sendCommand('sketch-hide-grids') },
          { id: 'sketch-view-minimap', label: 'Show Minimap', type: 'checkbox', checked: !!sketchView.minimap, accelerator: crossPlatformAccelerator('Control+M', 'Alt+M', platform), registerAccelerator: false,
            click: item => { if (item) item.checked = !!sketchView.minimap; sendCommand('toggle-overview') } },
        ] },
        { label: 'Comments', submenu: [
          { id: 'sketch-view-comments', label: 'Show Comments', type: 'checkbox', checked: sketchView.comments, accelerator: crossPlatformAccelerator('Control+N', 'Alt+N', platform), registerAccelerator: false,
            click: item => { if (item) item.checked = sketchView.comments; sendCommand('sketch-show-comments') } },
          { id: 'sketch-view-resolved', label: 'Include Resolved', type: 'checkbox', checked: sketchView.resolved, accelerator: crossPlatformAccelerator('Control+Shift+N', 'Alt+Shift+N', platform), registerAccelerator: false,
            click: item => { if (item) item.checked = sketchView.resolved; sendCommand('sketch-include-resolved') } },
        ] },
        { label: 'Show/Hide Inspector', accelerator: crossPlatformAccelerator('Alt+Command+2', 'CmdOrCtrl+Alt+2', platform), registerAccelerator: false, click: () => sendCommand('toggle-right-inspector') },
        // Chromium paints CmdOrCtrl+. as the English key name "Period" on Linux.
        // The renderer owns this chord, so the Chinese Linux menu shows the
        // literal punctuation beside the label instead (#3324).
        { label: 'Show/Hide UI', accelerator: crossPlatformAccelerator('Command+.', 'CmdOrCtrl+.', platform), registerAccelerator: false,
          ...(platform === 'linux' ? { inlineAccelerator: 'Ctrl+.' } : {}), click: () => sendCommand('toggle-ui') },
        { label: 'Previous Frame', accelerator: 'Home', registerAccelerator: false, click: () => sendCommand('zoom-previous-frame') },
        { label: 'Next Frame', accelerator: 'End', registerAccelerator: false, click: () => sendCommand('zoom-next-frame') },
        // Native Sketch switches pages with Fn↑/Fn↓; the renderer owns that
        // chord so the menu shows the key without a second native handler.
        { label: 'Previous Page', accelerator: 'PageUp', registerAccelerator: false, click: () => sendCommand('previous-page') },
        { label: 'Next Page', accelerator: 'PageDown', registerAccelerator: false, click: () => sendCommand('next-page') },
        { type: 'separator' },
        { label: 'Fit Canvas', accelerator: crossPlatformAccelerator('CmdOrCtrl+1', 'Shift+1', platform), registerAccelerator: false, click: () => sendCommand('zoom-fit') },
        { label: 'Zoom to Selection', accelerator: crossPlatformAccelerator('CmdOrCtrl+2', 'Shift+2', platform), registerAccelerator: false, click: () => sendCommand('zoom-selection') },
        { id: 'sketch-view-pixel-preview', label: 'Show Pixels on Zoom', type: 'checkbox', checked: showPixels,
          ...nativeMenuShortcut('toggle-pixel-preview', nativeAcceleratorFromShortcut(pixelPreviewShortcut(platform), platform), { platform, shortcutOverrides, registerAccelerator: false }),
          click: item => { if (item) item.checked = showPixels; sendCommand('toggle-pixel-preview') } },
        // Sketch 2026.4 Control+X is Cut on Linux and Windows, so the pixel grid
        // takes the Alt form there, which the renderer also binds.
        { label: 'Toggle Pixel Grid', accelerator: crossPlatformAccelerator('Control+X', 'Alt+X', platform), registerAccelerator: false, click: () => sendCommand('toggle-pixel-grid') },
        { label: 'Outlines', accelerator: 'Shift+O', registerAccelerator: false, click: () => sendCommand('toggle-outlines') },
        { type: 'separator' },
      ] : figmaMenu ? [
        { label: 'Zoom to Fit', accelerator: 'Shift+1', registerAccelerator: false, click: () => sendCommand('zoom-fit') },
        { label: 'Zoom to Selection', accelerator: 'Shift+2', registerAccelerator: false, click: () => sendCommand('zoom-selection') },
        { type: 'separator' },
        { label: 'Find Previous Frame', accelerator: 'Home', registerAccelerator: false, click: () => sendCommand('zoom-previous-frame') },
        { label: 'Find Next Frame', accelerator: 'End', registerAccelerator: false, click: () => sendCommand('zoom-next-frame') },
        { label: 'Previous Page', click: () => sendCommand('previous-page') },
        { label: 'Next Page', click: () => sendCommand('next-page') },
        { type: 'separator' },
      ] : []),
      { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => sendCommand('zoom100') },
      { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => sendCommand('zoomIn') },
      { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => sendCommand('zoomOut') },
      { type: 'separator' },
      {
        label: 'Appearance',
        submenu: [
          { id: 'appearance-system', label: 'System Default', type: 'radio', checked: appearance === 'system', click: () => sendCommand('appearance-system') },
          { id: 'appearance-light', label: 'Light', type: 'radio', checked: appearance === 'light', click: () => sendCommand('appearance-light') },
          { id: 'appearance-dark', label: 'Dark', type: 'radio', checked: appearance === 'dark', click: () => sendCommand('appearance-dark') },
        ],
      },
      {
        label: 'Interface Scale',
        submenu: [
          { label: 'Make Bigger', ...(figmaMenu ? { accelerator: crossPlatformAccelerator('Alt+Shift+Command+=', 'Ctrl+Shift+Alt+=', platform) } : {}), registerAccelerator: false, click: () => sendCommand('interface-scale-in') },
          { label: 'Make Smaller', ...(figmaMenu ? { accelerator: crossPlatformAccelerator('Alt+Shift+Command+-', 'Ctrl+Shift+Alt+-', platform) } : {}), registerAccelerator: false, click: () => sendCommand('interface-scale-out') },
          { id: 'interface-scale-reset', label: 'Reset to Default', ...(figmaMenu ? { accelerator: crossPlatformAccelerator('Alt+Shift+Command+0', 'Ctrl+Shift+Alt+0', platform) } : {}), registerAccelerator: false, click: () => sendCommand('interface-scale-reset') },
        ],
      },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  }
}

export function buildSketchSelectSubmenu(sendCommand, renameFormat = false, platform = 'darwin', shortcutOverrides = {}) {
  return [
    { label: 'Select', submenu: [
      { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => sendCommand('select-all') },
      { label: 'Select All Including Locked and Hidden', accelerator: crossPlatformAccelerator('Control+Command+A', 'CmdOrCtrl+Alt+Shift+A', platform), registerAccelerator: false, click: () => sendCommand('select-all-force') },
      { label: 'Select All Frames and Graphics', accelerator: crossPlatformAccelerator('Shift+Command+A', 'CmdOrCtrl+Shift+A', platform), registerAccelerator: false, click: () => sendCommand('select-all-top-level') },
      { label: 'Select Matching Layers', accelerator: 'CmdOrCtrl+Shift+M', registerAccelerator: false, click: () => sendCommand('select-matching') },
      { label: 'Select Next', accelerator: 'Tab', registerAccelerator: false, click: () => sendCommand('sketch-select-next') },
      { label: 'Select Previous', accelerator: 'Shift+Tab', registerAccelerator: false, click: () => sendCommand('sketch-select-previous') },
      { label: 'Select Children', accelerator: 'Return', registerAccelerator: false, click: () => sendCommand('select-children') },
      { label: 'Select Parent', accelerator: 'Escape', registerAccelerator: false, click: () => sendCommand('select-parent') },
      { label: 'Select Containing Component', accelerator: 'Shift+Escape', registerAccelerator: false, click: () => sendCommand('select-containing-symbol') },
      { label: 'Deselect', accelerator: 'Control+Escape', registerAccelerator: false, click: () => sendCommand('sketch-deselect') },
      { label: 'Marquee', accelerator: 'X', registerAccelerator: false, click: () => sendCommand('set-tool-marquee') },
      { label: 'Find Layer', accelerator: crossPlatformAccelerator('Alt+Command+F', 'CmdOrCtrl+Alt+F', platform), registerAccelerator: false, click: () => sendCommand('sketch-find-layer') },
    ] },
    { type: 'separator' },
    { id: 'editor-rename', label: 'Rename', ...nativeMenuShortcut('rename', 'CmdOrCtrl+R', { platform, shortcutOverrides, registerAccelerator: false }), click: sendIfEnabled(sendCommand, 'rename') },
    // Sketch 2026 opens the batch sheet for one or many layers.
    { label: 'Rename All…', click: () => sendCommand('rename-all') },
    { id: 'sketch-rename-last-format', label: 'Rename with Last Format', enabled: renameFormat, click: sendIfEnabled(sendCommand, 'rename-with-last-format') },
  ]
}

export function buildSketchMenus({
  platform = 'darwin',
  interfaceLocale,
  sketchPrototypeMenu,
  sketchLibraryEdit,
  sketchFrameOrder,
  sketchSmartLayoutPause,
  sketchPathAction = 'none',
  sketchView = {},
  sketchThumbnailChecked = false,
  sketchStackState = null,
  sketchSharedStyleState = null,
  shortcutOverrides = {},
  sendCommand,
}) {
  const english = interfaceLocale === 'en'
  const fallbackDataSources = [
    { id: 'builtin-names', name: english ? 'Names' : '姓名', kind: 'text' },
    { id: 'builtin-roles', name: english ? 'Roles' : '职位', kind: 'text' },
    { id: 'builtin-cities', name: english ? 'Cities' : '城市', kind: 'text' },
    { id: 'builtin-avatars', name: english ? 'Local Avatars' : '本地头像', kind: 'images' },
    { id: 'builtin-tile-patterns', name: english ? 'Tile Patterns' : '平铺图案', kind: 'images' },
    { id: 'builtin-team-json', name: english ? 'Team Member Cards (JSON)' : '团队成员卡片 (JSON)', kind: 'json' },
  ]
  const dataSources = Array.isArray(sketchView.dataSources) && sketchView.dataSources.length
    ? sketchView.dataSources : fallbackDataSources
  const insertDataItems = dataSources.map(source => ({
    id: `sketch-insert-data:${source.id}`,
    label: source.name,
    click: () => sendCommand(`sketch-insert-data:${source.id}`),
  }))
  const populateDataItems = dataSources.map(source => ({
    id: `sketch-populate-data:${source.id}`,
    label: source.name,
    click: () => sendCommand(`sketch-populate-data:${source.id}`),
  }))
  const featureOptions = Array.isArray(sketchView.textFeatures) ? sketchView.textFeatures : []
  const openTypeItems = featureOptions.length ? featureOptions.map(feature => ({
    id: `text-feature-${feature.tag}`,
    label: english ? feature.en : feature.zh,
    type: 'checkbox',
    checked: !!feature.checked,
    click: item => {
      if (item) item.checked = !item.checked
      sendCommand(`text-feature-${feature.tag}`)
    },
  })) : [
    { label: 'Standard Ligatures', click: () => sendCommand('text-feature-liga') },
    { label: 'Discretionary Ligatures', click: () => sendCommand('text-feature-dlig') },
    { label: 'Tabular Numbers', click: () => sendCommand('text-feature-tnum') },
  ]
  const prototypeItems = family => Object.entries(sketchPrototypeMenu)
    .filter(([, [group]]) => group === family)
    .map(([id, [, zh, en]]) => ({ id, label: interfaceLocale === 'en' ? en : zh, click: () => sendCommand(id) }))

  return [{
    label: 'Insert',
    submenu: [
      { label: 'Frame', accelerator: 'F', registerAccelerator: false, click: () => sendCommand('set-tool-frame') },
      { label: 'Section', accelerator: 'S', registerAccelerator: false, click: () => sendCommand('set-tool-section') },
      { label: 'Graphic', accelerator: 'G', registerAccelerator: false, click: () => sendCommand('set-tool-graphic') },
      { type: 'separator' },
      { label: 'Rectangle', accelerator: 'R', registerAccelerator: false, click: () => sendCommand('set-tool-rectangle') },
      { label: 'Rounded Rectangle', accelerator: 'U', registerAccelerator: false, click: () => sendCommand('insert-rounded-rectangle') },
      { label: 'Ellipse', accelerator: 'O', registerAccelerator: false, click: () => sendCommand('set-tool-ellipse') },
      { label: 'Triangle', click: () => sendCommand('insert-triangle') },
      { label: 'Polygon', click: () => sendCommand('set-tool-regular-polygon') },
      { label: 'Star', click: () => sendCommand('set-tool-star') },
      { label: 'Line', accelerator: 'L', registerAccelerator: false, click: () => sendCommand('set-tool-line') },
      { label: 'Arrow', click: () => sendCommand('set-tool-arrow') },
      { type: 'separator' },
      { label: 'Pen', accelerator: 'V', registerAccelerator: false, click: () => sendCommand('set-tool-pen') },
      { label: 'Pencil', accelerator: 'P', registerAccelerator: false, click: () => sendCommand('set-tool-pencil') },
      { label: 'Text', accelerator: 'T', registerAccelerator: false, click: () => sendCommand('set-tool-text') },
      { type: 'separator' },
      { label: 'Hotspot', click: () => sendCommand('set-tool-hotspot') },
      { label: 'Slice', accelerator: 'E', registerAccelerator: false, click: () => sendCommand('set-tool-slice') },
      { label: 'Image…', click: () => sendCommand('place-image') },
      { label: 'Data', submenu: insertDataItems },
      { type: 'separator' },
      { label: 'Text Style…', click: () => sendCommand('sketch-insert-text-style') },
      { label: 'Layer Style…', click: () => sendCommand('sketch-insert-layer-style') },
      { label: 'Frame Template…', click: () => sendCommand('sketch-insert-frame-template') },
      { label: 'Graphic Template…', click: () => sendCommand('sketch-insert-graphic-template') },
    ],
  }, {
    // Native Sketch order: Edit, Create Symbol, Transform/Path/Combine,
    // Mask and bitmap/outline conversion, then symbol selection.
    label: 'Layer',
    submenu: [
      { id: 'sketch-edit-source', label: sketchLibraryEdit === 'none' ? 'Edit' : 'Edit in Library',
        enabled: sketchLibraryEdit !== 'unavailable',
        ...nativeMenuShortcut('edit-selection', 'CmdOrCtrl+Enter', { platform, shortcutOverrides, registerAccelerator: false }),
        click: sendIfEnabled(sendCommand, 'edit-selection') },
      { label: 'Size to Fit', accelerator: 'CmdOrCtrl+Shift+F', registerAccelerator: false, click: () => sendCommand('fit-frame-content') },
      { label: 'Size to Fill', click: () => sendCommand('size-to-fill') },
      { label: 'Width', submenu: [
        { label: 'Fixed', click: () => sendCommand('sketch-width-fixed') },
        { label: 'Fit', click: () => sendCommand('sketch-width-fit') },
        { label: 'Fill', click: () => sendCommand('sketch-width-fill') },
        { label: 'Relative', click: () => sendCommand('sketch-width-relative') },
        { type: 'separator' },
        { label: 'Size to Fit', click: () => sendCommand('fit-frame-width') },
        { label: 'Size to Fill', click: () => sendCommand('size-to-fill-width') },
      ] },
      { label: 'Height', submenu: [
        { label: 'Fixed', click: () => sendCommand('sketch-height-fixed') },
        { label: 'Fit', click: () => sendCommand('sketch-height-fit') },
        { label: 'Fill', click: () => sendCommand('sketch-height-fill') },
        { label: 'Relative', click: () => sendCommand('sketch-height-relative') },
        { type: 'separator' },
        { label: 'Size to Fit', click: () => sendCommand('fit-frame-height') },
        { label: 'Size to Fill', click: () => sendCommand('size-to-fill-height') },
      ] },
      { label: 'Create Component', accelerator: crossPlatformAccelerator('CmdOrCtrl+Y', 'CmdOrCtrl+Alt+K', platform), registerAccelerator: false, click: () => sendCommand('create-component') },
      { label: 'Replace Component…', accelerator: crossPlatformAccelerator('Alt+Command+R', 'CmdOrCtrl+Alt+R', platform), registerAccelerator: false, click: () => sendCommand('sketch-replace-with-component') },
      { label: 'Replace Graphic Template…', click: () => sendCommand('sketch-replace-graphic-template') },
      { label: 'Component', submenu: [
        { id: 'sketch-send-components', label: 'Send to “Components” Page', click: () => sendCommand('sketch-send-components') },
        { id: 'sketch-show-in-assets', label: 'Show in Assets View', click: () => sendCommand('sketch-show-in-assets') },
        { id: 'sketch-reset-overrides', label: 'Reset Overrides', click: () => sendCommand('reset-instance') },
        { id: 'editor-detach-instance', label: 'Detach', accelerator: 'CmdOrCtrl+Shift+Y', registerAccelerator: false, click: sendIfEnabled(sendCommand, 'detach-instance') },
        { id: 'editor-sketch-detach-all-contents', label: 'Detach All Contents', accelerator: 'CmdOrCtrl+Alt+Shift+Y', registerAccelerator: false, click: sendIfEnabled(sendCommand, 'sketch-detach-all-contents') },
        { type: 'separator' },
        { id: 'sketch-unlink-from-library', label: 'Unlink from Library', click: () => sendCommand('sketch-unlink-from-library') },
        { id: 'sketch-view-external-components', label: 'View External Components…', click: () => sendCommand('sketch-view-external-components') },
      ] },
      { label: 'Style', submenu: [
        { label: 'Add Tint', click: () => sendCommand('style-add-tint') },
        { label: 'Add Fill', click: () => sendCommand('style-add-fill') },
        { label: 'Add Border', click: () => sendCommand('style-add-border') },
        { label: 'Add Shadow', click: () => sendCommand('style-add-shadow') },
        { label: 'Add Inner Shadow', click: () => sendCommand('style-add-inner-shadow') },
        { type: 'separator' },
        { label: 'Move Fills to Tints', click: () => sendCommand('style-move-fills-to-tints') },
        { label: 'Copy Fills to Tints', click: () => sendCommand('style-copy-fills-to-tints') },
        { label: 'Set as Default Style', click: () => sendCommand('style-set-default-style') },
        { type: 'separator' },
        { label: 'Add Glass', click: () => sendCommand('sketch-add-glass') },
        { label: 'Add Fade', click: () => sendCommand('sketch-add-fade') },
        { label: 'Add Layer Blur', click: () => sendCommand('sketch-add-layer-blur') },
        { label: 'Add Background Blur', click: () => sendCommand('sketch-add-background-blur') },
        { label: 'Add Motion & Zoom Blur', click: () => sendCommand('sketch-add-motion-zoom-blur') },
        { type: 'separator' },
        { label: 'Fill Rule', submenu: [
          { label: 'Even-Odd', click: () => sendCommand('fill-rule-evenodd') },
          { label: 'Non-Zero', click: () => sendCommand('fill-rule-nonzero') },
        ] },
        { label: 'Toggle Fills', accelerator: 'Shift+F', registerAccelerator: false, click: () => sendCommand('toggle-sketch-fills') },
        { label: 'Toggle Borders', accelerator: 'Shift+B', registerAccelerator: false, click: () => sendCommand('toggle-sketch-borders') },
        { label: 'Swap Fills and Borders', accelerator: 'Shift+X', registerAccelerator: false, click: () => sendCommand('swap-fills-and-strokes') },
        { label: 'Pick Color', accelerator: crossPlatformAccelerator('Control+C', 'Shift+I', platform), registerAccelerator: false, click: () => sendCommand('set-tool-eyedropper') },
        { label: 'Remove Unused Styles', click: () => sendCommand('sketch-remove-unused-styles') },
      ] },
      { label: 'Shared Style', submenu: [
        { label: 'Create Style', click: () => sendCommand('sketch-style-create') },
        { label: 'Rename Style', click: () => sendCommand('sketch-style-rename') },
        { label: 'Detach from Style', click: () => sendCommand('sketch-style-detach') },
        { label: 'Update Style', click: () => sendCommand('sketch-style-update') },
        { label: 'Reset Overrides', accelerator: crossPlatformAccelerator('Control+Alt+S', 'CmdOrCtrl+Alt+Shift+R', platform), registerAccelerator: false, click: () => sendCommand('sketch-style-reset') },
        { label: 'Unlink from Library', click: () => sendCommand('sketch-style-unlink') },
        { label: 'Unlink and Update Style', click: () => sendCommand('sketch-style-unlink-update') },
        { type: 'separator' },
        { id: 'sketch-shared-style-corners', label: 'Include Corners', type: 'checkbox', checked: !!sketchSharedStyleState?.includeCorners,
          click: item => { if (item) item.checked = !!sketchSharedStyleState?.includeCorners; sendCommand('sketch-style-include-corners') } },
        { id: 'sketch-shared-style-color', label: 'Include Color', type: 'checkbox', checked: sketchSharedStyleState?.includeColor !== false,
          click: item => { if (item) item.checked = sketchSharedStyleState?.includeColor !== false; sendCommand('sketch-style-include-color') } },
        { id: 'sketch-shared-style-alignment', label: 'Include Alignment', type: 'checkbox', checked: sketchSharedStyleState?.includeAlignment !== false,
          click: item => { if (item) item.checked = sketchSharedStyleState?.includeAlignment !== false; sendCommand('sketch-style-include-alignment') } },
        { type: 'separator' },
        { label: 'Select Layers Using Style', click: () => sendCommand('sketch-style-select-layers') },
        { id: 'sketch-shared-style-open-assets', label: sketchSharedStyleState?.library ? 'Open in Library' : 'Open in Assets View', click: () => sendCommand('sketch-style-open-assets') },
      ] },
      { label: 'Corners', submenu: [
        { label: 'Auto', click: () => sendCommand('sketch-corners-auto') },
        { label: 'Max', click: () => sendCommand('sketch-corners-max') },
        { label: 'Rounded', click: () => sendCommand('sketch-corners-rounded') },
        { label: 'Smooth', click: () => sendCommand('sketch-corners-smooth') },
        { label: 'Angled', click: () => sendCommand('sketch-corners-angled') },
        { label: 'Inside Square', click: () => sendCommand('sketch-corners-inside-square') },
        { label: 'Inside Arc', click: () => sendCommand('sketch-corners-inside-arc') },
        { type: 'separator' },
        { label: 'Reset to Default', click: () => sendCommand('sketch-corners-reset') },
      ] },
      { label: 'Image', submenu: [
        { label: 'Replace…', click: () => sendCommand('sketch-image-replace') },
        { type: 'separator' },
        { label: 'Remove Background from People', click: () => sendCommand('sketch-image-remove-bg-people') },
        { label: 'Remove Background from Object', click: () => sendCommand('sketch-image-remove-bg-object') },
        { type: 'separator' },
        { label: 'Trim Transparency', click: () => sendCommand('sketch-image-trim-transparency') },
        { label: 'Reduce Image Size…', click: () => sendCommand('sketch-image-reduce-size') },
        { label: 'Replace Image with Fill', click: () => sendCommand('sketch-image-replace-with-fill') },
      ] },
      { label: 'Data', submenu: [
        ...populateDataItems,
        { type: 'separator' },
        { label: 'Refresh Data', accelerator: crossPlatformAccelerator('Control+Shift+D', 'CmdOrCtrl+Alt+Shift+D', platform), registerAccelerator: false, click: () => sendCommand('sketch-refresh-data') },
        { label: 'Disconnect from Data Source', click: () => sendCommand('sketch-detach-data') },
        { label: 'Data Source…', click: () => sendCommand('sketch-data-populate') },
      ] },
      { type: 'separator' },
      { label: 'Edit Parent Component', accelerator: crossPlatformAccelerator('Shift+Command+Return', 'CmdOrCtrl+Shift+Enter', platform), registerAccelerator: false, click: () => sendCommand('edit-parent-component') },
      { label: 'Round to Pixel', accelerator: crossPlatformAccelerator('Shift+Command+P', 'CmdOrCtrl+Shift+P', platform), registerAccelerator: false, click: () => sendCommand('round-to-pixel') },
      { label: 'Pin', submenu: [
        { label: 'Auto Pin', accelerator: 'Shift+A', registerAccelerator: false, click: () => sendCommand('auto-pin-selection') },
        { label: 'Auto Pin Contents', accelerator: 'Alt+Shift+A', registerAccelerator: false, click: () => sendCommand('auto-pin-contents') },
        { type: 'separator' },
        { label: 'Pin to Left', click: () => sendCommand('pin-left') },
        { label: 'Pin to Right', click: () => sendCommand('pin-right') },
        { label: 'Pin to Top', click: () => sendCommand('pin-top') },
        { label: 'Pin to Bottom', click: () => sendCommand('pin-bottom') },
        { label: 'Pin to All', click: () => sendCommand('pin-all') },
        { label: 'Pin to None', click: () => sendCommand('pin-none') },
        { label: 'Reset Pins to Default', click: () => sendCommand('reset-pins') },
      ] },
      { label: 'Transform', submenu: [
        { label: 'Transform', accelerator: crossPlatformAccelerator('Control+Command+T', 'CmdOrCtrl+Alt+T', platform), registerAccelerator: false, click: () => sendCommand('sketch-transform') },
        { label: 'Rotate', accelerator: crossPlatformAccelerator('Control+Command+R', 'Alt+Shift+R', platform), registerAccelerator: false, click: () => sendCommand('toggle-rotation-origin') },
        { label: 'Rotate 90° Left', click: () => sendCommand('rotate-90-left') },
        { label: 'Rotate 90° Right', click: () => sendCommand('rotate-90-right') },
        { label: 'Scale…', accelerator: 'K', registerAccelerator: false, click: () => sendCommand('set-tool-scale') },
        { label: 'Flip Horizontal', accelerator: 'Shift+H', registerAccelerator: false, click: () => sendCommand('flip-horizontal') },
        { label: 'Flip Vertical', accelerator: 'Shift+V', registerAccelerator: false, click: () => sendCommand('flip-vertical') },
      ] },
      { label: 'Path', submenu: [
        { label: 'Join', click: () => sendCommand('join-paths') },
        { type: 'separator' },
        // Sketch 2026.4 gives Close Path no keyboard chord; Alt+Cmd+O belongs
        // to Convert to Outlines below.
        { label: sketchPathAction === 'open' ? 'Open Path' : 'Close Path',
          enabled: sketchPathAction !== 'none',
          registerAccelerator: false,
          click: sendIfEnabled(sendCommand, sketchPathAction === 'open' ? 'open-path' : 'close-path') },
        { label: 'Scissors', click: () => sendCommand('set-tool-cut') },
        { label: 'Offset…', click: () => sendCommand('set-tool-offset-path') },
        { label: 'Reverse Order', click: () => sendCommand('reverse-order') },
        { type: 'separator' },
        { label: 'Rotate Copies…', click: () => sendCommand('rotate-copies') },
      ] },
      { label: 'Combine', submenu: [
        { label: 'Add', accelerator: crossPlatformAccelerator('Alt+Command+A', 'CmdOrCtrl+Alt+A', platform), registerAccelerator: false, click: () => sendCommand('boolean-add') },
        { label: 'Union', accelerator: crossPlatformAccelerator('Alt+Command+U', 'CmdOrCtrl+Alt+U', platform), registerAccelerator: false, click: () => sendCommand('boolean-union') },
        { label: 'Subtract', accelerator: crossPlatformAccelerator('Alt+Command+S', 'CmdOrCtrl+Alt+S', platform), registerAccelerator: false, click: () => sendCommand('boolean-subtract') },
        { label: 'Intersect', accelerator: crossPlatformAccelerator('Alt+Command+I', 'CmdOrCtrl+Alt+I', platform), registerAccelerator: false, click: () => sendCommand('boolean-intersect') },
        { label: 'Exclude', accelerator: crossPlatformAccelerator('Alt+Command+X', 'CmdOrCtrl+Alt+X', platform), registerAccelerator: false, click: () => sendCommand('boolean-exclude') },
        { type: 'separator' },
        { label: 'Flatten', click: () => sendCommand('flatten') },
      ] },
      { type: 'separator' },
      { label: 'Mask', submenu: [
        { label: 'Use as Mask', accelerator: crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', platform), registerAccelerator: false, click: () => sendCommand('mask-selection') },
        { label: 'Mask Image', click: () => sendCommand('mask-image') },
        { label: 'Ignore Underlying Mask', click: () => sendCommand('ignore-underlying-mask') },
        { label: 'Mask Mode', submenu: [
          { label: 'Outline Mask', click: () => sendCommand('sketch-mask-outline') },
          { label: 'Alpha Mask', click: () => sendCommand('sketch-mask-alpha') },
        ] },
      ] },
      { label: 'Clip Content', click: () => sendCommand('sketch-clip-content') },
      // Linux draws an OS menu that cannot scroll. At 860 px the last five
      // Layer rows fell below the window, so group them behind one submenu
      // (#3025). macOS and Windows keep their flat rows.
      ...(platform === 'linux' ? [{
        label: 'Rasterize & Convert',
        submenu: [
          { label: 'Flatten Selection to Bitmap', click: () => sendCommand('flatten-to-bitmap') },
          { label: 'Resize to Original Size', click: () => sendCommand('resize-to-original-size') },
          { label: 'Edit Bitmap', click: () => sendCommand('edit-bitmap') },
          { type: 'separator' },
          // Sketch 2026.4 Layer > Convert to Outlines is Alt+Cmd+O on macOS.
          { label: 'Convert to Outlines', accelerator: crossPlatformAccelerator('Alt+Command+O', 'CmdOrCtrl+Alt+O', platform),
            registerAccelerator: false, click: () => sendCommand('outline-stroke') },
          { label: 'Convert to Vector', click: () => sendCommand('convert-vector') },
        ],
      }] : [
        { label: 'Flatten Selection to Bitmap', click: () => sendCommand('flatten-to-bitmap') },
        { label: 'Resize to Original Size', click: () => sendCommand('resize-to-original-size') },
        { label: 'Edit Bitmap', click: () => sendCommand('edit-bitmap') },
        { label: 'Convert to Outlines', accelerator: crossPlatformAccelerator('Alt+Command+O', 'CmdOrCtrl+Alt+O', platform),
          registerAccelerator: false, click: () => sendCommand('outline-stroke') },
        { label: 'Convert to Vector', click: () => sendCommand('convert-vector') },
      ]),
      { type: 'separator' },
      { label: 'Select Containing Component', click: () => sendCommand('select-containing-symbol') },
    ],
  }, {
    label: 'Text',
    submenu: [
      { label: 'Insert Text', click: () => sendCommand('set-tool-text') },
      { type: 'separator' },
      { label: 'Change Typeface…', accelerator: crossPlatformAccelerator('Command+T', 'CmdOrCtrl+T', platform), registerAccelerator: false, click: () => sendCommand('text-change-typeface') },
      { label: 'Bold', accelerator: crossPlatformAccelerator('Command+B', 'CmdOrCtrl+B', platform), registerAccelerator: false, click: () => sendCommand('text-bold') },
      { label: 'Italic', accelerator: crossPlatformAccelerator('Command+I', 'CmdOrCtrl+I', platform), registerAccelerator: false, click: () => sendCommand('text-italic') },
      { label: 'Underline', accelerator: crossPlatformAccelerator('Command+U', 'CmdOrCtrl+U', platform), registerAccelerator: false, click: () => sendCommand('text-underline') },
      { label: 'Strikethrough', accelerator: crossPlatformAccelerator('Shift+Command+X', 'CmdOrCtrl+Shift+X', platform), registerAccelerator: false, click: () => sendCommand('text-strikethrough') },
      { label: 'Bigger', accelerator: crossPlatformAccelerator('Alt+Command+=', 'CmdOrCtrl+Alt+=', platform), registerAccelerator: false, click: () => sendCommand('increase-font-size') },
      { label: 'Smaller', accelerator: crossPlatformAccelerator('Alt+Command+-', 'CmdOrCtrl+Alt+-', platform), registerAccelerator: false, click: () => sendCommand('decrease-font-size') },
      { label: 'Text on Path', click: () => sendCommand('sketch-text-on-path') },
      { label: 'Kern', submenu: [
        { label: 'Use Default', click: () => sendCommand('text-kern-default') },
        { label: 'Use None', click: () => sendCommand('text-kern-none') },
        { label: 'Tighten', accelerator: crossPlatformAccelerator('Control+Alt+T', 'CmdOrCtrl+Shift+Alt+T', platform), registerAccelerator: false, click: () => sendCommand('decrease-letter-spacing') },
        { label: 'Loosen', accelerator: crossPlatformAccelerator('Control+Alt+L', 'CmdOrCtrl+Shift+Alt+L', platform), registerAccelerator: false, click: () => sendCommand('increase-letter-spacing') },
      ] },
      { label: 'Ligature', submenu: [
        { label: 'Use Default', click: () => sendCommand('text-ligature-default') },
        { label: 'Use None', click: () => sendCommand('text-ligature-none') },
        { label: 'Use All', click: () => sendCommand('text-ligature-all') },
      ] },
      { label: 'Transformation', submenu: [
        { label: 'None', click: () => sendCommand('text-case-none') },
        { label: 'Uppercase', click: () => sendCommand('text-case-upper') },
        { label: 'Lowercase', click: () => sendCommand('text-case-lower') },
      ] },
      { label: 'List Type', submenu: [
        { label: 'None', click: () => sendCommand('text-list-none') },
        { label: 'Numbered', accelerator: crossPlatformAccelerator('Shift+Command+7', 'CmdOrCtrl+Shift+7', platform), registerAccelerator: false, click: () => sendCommand('text-numbered-list') },
        { label: 'Bullet', accelerator: crossPlatformAccelerator('Shift+Command+8', 'CmdOrCtrl+Shift+8', platform), registerAccelerator: false, click: () => sendCommand('text-bullet-list') },
        { label: 'List Options…', click: () => sendCommand('text-list-options') },
      ] },
      { label: 'Baseline', submenu: [
        { label: 'Use Default', click: () => sendCommand('text-baseline-default') },
        { label: 'Superscript', click: () => sendCommand('text-baseline-superscript') },
        { label: 'Subscript', click: () => sendCommand('text-baseline-subscript') },
        { label: 'Raise', click: () => sendCommand('text-baseline-raise') },
        { label: 'Lower', click: () => sendCommand('text-baseline-lower') },
      ] },
      { label: 'Align', submenu: [
        { label: 'Align Left', accelerator: crossPlatformAccelerator('Shift+Command+[', 'CmdOrCtrl+Shift+[', platform), registerAccelerator: false, click: () => sendCommand('text-align-left') },
        { label: 'Align Center', accelerator: crossPlatformAccelerator('Shift+Command+\\', 'CmdOrCtrl+Shift+\\', platform), registerAccelerator: false, click: () => sendCommand('text-align-center') },
        { label: 'Align Right', accelerator: crossPlatformAccelerator('Shift+Command+]', 'CmdOrCtrl+Shift+]', platform), registerAccelerator: false, click: () => sendCommand('text-align-right') },
        { label: 'Justify', click: () => sendCommand('text-align-justify') },
        { type: 'separator' },
        { label: 'Align Top', click: () => sendCommand('text-align-top') },
        { label: 'Align Middle', click: () => sendCommand('text-align-middle') },
        { label: 'Align Bottom', click: () => sendCommand('text-align-bottom') },
      ] },
      { label: 'OpenType Features', submenu: openTypeItems },
      { label: 'Reverse Writing Direction', click: () => sendCommand('toggle-text-direction') },
      { type: 'separator' },
      { label: 'Convert to Outlines', click: () => sendCommand('outline-stroke') },
    ],
  }, {
    label: 'Prototype',
    submenu: [
      { label: 'Preview Prototype…',
        ...nativeMenuShortcut('preview-prototype', 'CmdOrCtrl+P', { platform, shortcutOverrides, aliases: ['sketch-preview'], registerAccelerator: false }),
        click: () => sendCommand('preview-prototype') },
      { label: 'Interaction', submenu: [
        { label: 'Create Interaction', accelerator: 'I', registerAccelerator: false, click: () => sendCommand('sketch-create-interaction') },
        { label: 'Link to Previous Frame', click: () => sendCommand('sketch-link-back') },
        { id: 'sketch-auto-link-right', label: sketchFrameOrder === 'rtl' ? 'Auto Link to Left Frame' : 'Auto Link to Right Frame', click: () => sendCommand('sketch-auto-link-right') },
        { type: 'separator' },
        ...prototypeItems('trigger'),
        { label: interfaceLocale === 'en' ? 'Animation' : '动画', submenu: [
          ...prototypeItems('animation'),
          { label: interfaceLocale === 'en' ? 'Slide' : '滑动', submenu: prototypeItems('slide') },
        ] },
        { label: interfaceLocale === 'en' ? 'Easing' : '缓动', submenu: prototypeItems('easing') },
        ...prototypeItems('navigation'),
      ] },
      { label: interfaceLocale === 'en' ? 'Scrolling' : '滚动', submenu: [
        ...prototypeItems('scroll'),
        { label: interfaceLocale === 'en' ? 'Scroll Viewport' : '滚动视口', submenu: prototypeItems('viewport') },
        ...prototypeItems('fixed'),
      ] },
      { label: interfaceLocale === 'en' ? 'Visibility' : '可见性', submenu: [
        ...prototypeItems('visibility'), { type: 'separator' }, ...prototypeItems('visibilityTrigger'),
      ] },
      { type: 'separator' },
      { label: 'Use Frame as Start Point', click: () => sendCommand('set-prototype-start') },
      { label: 'Convert to Hotspot Layer', click: () => sendCommand('convert-to-hotspot') },
      ...prototypeItems('remove'),
      { label: 'Remove All Interactions', click: () => sendCommand('remove-prototype-links') },
    ],
  }, {
    label: 'Arrange',
    submenu: [
      { label: 'Move Forward', accelerator: crossPlatformAccelerator('Command+]', 'CmdOrCtrl+]', platform), registerAccelerator: false, click: () => sendCommand('bring-forward') },
      { label: 'Move to Front', accelerator: crossPlatformAccelerator('Alt+Command+]', 'CmdOrCtrl+Alt+]', platform), registerAccelerator: false, click: () => sendCommand('bring-to-front') },
      { label: 'Move Backward', accelerator: crossPlatformAccelerator('Command+[', 'CmdOrCtrl+[', platform), registerAccelerator: false, click: () => sendCommand('send-backward') },
      { label: 'Move to Back', accelerator: crossPlatformAccelerator('Alt+Command+[', 'CmdOrCtrl+Alt+[', platform), registerAccelerator: false, click: () => sendCommand('send-to-back') },
      { label: 'Move to Parent', accelerator: 'CmdOrCtrl+Alt+Shift+Up', registerAccelerator: false, click: () => sendCommand('sketch-move-up') },
      { label: 'Send To', submenu: [
        { id: 'sketch-send-to', label: 'Page or Section…', click: () => sendCommand('sketch-send-to') },
        { id: 'sketch-send-new-page', label: 'New Page…', click: () => sendCommand('sketch-send-new-page') },
      ] },
      { id: 'sketch-move-to-frame', label: 'Move to Frame', click: () => sendCommand('sketch-move-to-frame') },
      { label: 'Move to Canvas', click: () => sendCommand('sketch-move-to-top') },
      { type: 'separator' },
      { label: 'Stack', submenu: [
        { label: 'Add Stack Layout', accelerator: 'CmdOrCtrl+L', registerAccelerator: false, click: () => sendCommand('auto-layout') },
        { label: 'Direction', submenu: [
          { id: 'sketch-stack-direction-horizontal', label: 'Horizontal', type: 'checkbox', checked: sketchStackState?.direction === 'horizontal', click: item => { if (item) item.checked = sketchStackState?.direction === 'horizontal'; sendCommand('sketch-stack-horizontal') } },
          { id: 'sketch-stack-direction-vertical', label: 'Vertical', type: 'checkbox', checked: sketchStackState?.direction === 'vertical', click: item => { if (item) item.checked = sketchStackState?.direction === 'vertical'; sendCommand('sketch-stack-vertical') } },
        ] },
        { label: 'Align Main-Axis', submenu: [
          { id: 'sketch-stack-justify-start', label: 'Start', type: 'checkbox', checked: sketchStackState?.justify === 'start', click: item => { if (item) item.checked = sketchStackState?.justify === 'start'; sendCommand('sketch-stack-main-start') } },
          { id: 'sketch-stack-justify-center', label: 'Center', type: 'checkbox', checked: sketchStackState?.justify === 'center', click: item => { if (item) item.checked = sketchStackState?.justify === 'center'; sendCommand('sketch-stack-main-center') } },
          { id: 'sketch-stack-justify-end', label: 'End', type: 'checkbox', checked: sketchStackState?.justify === 'end', click: item => { if (item) item.checked = sketchStackState?.justify === 'end'; sendCommand('sketch-stack-main-end') } },
          { id: 'sketch-stack-justify-between', label: 'Space Between', type: 'checkbox', checked: sketchStackState?.justify === 'space-between', click: item => { if (item) item.checked = sketchStackState?.justify === 'space-between'; sendCommand('sketch-stack-main-between') } },
          { id: 'sketch-stack-justify-evenly', label: 'Space Evenly', type: 'checkbox', checked: sketchStackState?.justify === 'space-evenly', click: item => { if (item) item.checked = sketchStackState?.justify === 'space-evenly'; sendCommand('sketch-stack-main-evenly') } },
          { id: 'sketch-stack-justify-around', label: 'Space Around', type: 'checkbox', checked: sketchStackState?.justify === 'space-around', click: item => { if (item) item.checked = sketchStackState?.justify === 'space-around'; sendCommand('sketch-stack-main-around') } },
        ] },
        { label: 'Align Cross-Axis', submenu: [
          { id: 'sketch-stack-align-start', label: 'Start', type: 'checkbox', checked: sketchStackState?.align === 'start', click: item => { if (item) item.checked = sketchStackState?.align === 'start'; sendCommand('sketch-stack-cross-start') } },
          { id: 'sketch-stack-align-center', label: 'Center', type: 'checkbox', checked: sketchStackState?.align === 'center', click: item => { if (item) item.checked = sketchStackState?.align === 'center'; sendCommand('sketch-stack-cross-center') } },
          { id: 'sketch-stack-align-end', label: 'End', type: 'checkbox', checked: sketchStackState?.align === 'end', click: item => { if (item) item.checked = sketchStackState?.align === 'end'; sendCommand('sketch-stack-cross-end') } },
          { id: 'sketch-stack-align-stretch', label: 'Stretch', type: 'checkbox', checked: sketchStackState?.align === 'stretch', click: item => { if (item) item.checked = sketchStackState?.align === 'stretch'; sendCommand('sketch-stack-cross-stretch') } },
        ] },
        { id: 'sketch-stack-wrap', label: 'Wrap', type: 'checkbox', checked: !!sketchStackState?.wrap, click: item => { if (item) item.checked = !!sketchStackState?.wrap; sendCommand('sketch-stack-wrap') } },
        { label: 'Wrap Alignment', submenu: [
          { id: 'sketch-stack-wrap-start', label: 'Start', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'start', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'start'; sendCommand('sketch-stack-wrap-start') } },
          { id: 'sketch-stack-wrap-center', label: 'Center', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'center', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'center'; sendCommand('sketch-stack-wrap-center') } },
          { id: 'sketch-stack-wrap-end', label: 'End', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'end', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'end'; sendCommand('sketch-stack-wrap-end') } },
          { id: 'sketch-stack-wrap-between', label: 'Space Between', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'space-between', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'space-between'; sendCommand('sketch-stack-wrap-between') } },
          { id: 'sketch-stack-wrap-evenly', label: 'Space Evenly', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'space-evenly', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'space-evenly'; sendCommand('sketch-stack-wrap-evenly') } },
          { id: 'sketch-stack-wrap-around', label: 'Space Around', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'space-around', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'space-around'; sendCommand('sketch-stack-wrap-around') } },
        ] },
        { id: 'sketch-stack-include-borders', label: 'Include Borders', type: 'checkbox', checked: !!sketchStackState?.includeBorders, click: item => { if (item) item.checked = !!sketchStackState?.includeBorders; sendCommand('sketch-stack-include-borders') } },
        { label: 'Layering', submenu: [
          { id: 'sketch-stack-layering-first', label: 'First on top', type: 'checkbox', checked: sketchStackState?.layering === 'first-on-top', click: item => { if (item) item.checked = sketchStackState?.layering === 'first-on-top'; sendCommand('sketch-stack-layering-first') } },
          { id: 'sketch-stack-layering-last', label: 'Last on top', type: 'checkbox', checked: sketchStackState?.layering === 'last-on-top', click: item => { if (item) item.checked = sketchStackState?.layering === 'last-on-top'; sendCommand('sketch-stack-layering-last') } },
        ] },
        { label: 'Remove Stack Layout', accelerator: 'CmdOrCtrl+Alt+L', registerAccelerator: false, click: () => sendCommand('remove-auto-layout') },
      ] },
      { label: 'Smart Layout (Legacy)', submenu: [
        { label: 'No Layout', click: () => sendCommand('sketch-smart-none') },
        { type: 'separator' },
        { label: 'Top to Bottom', click: () => sendCommand('sketch-smart-ttb') },
        { label: 'Middle', click: () => sendCommand('sketch-smart-v-center') },
        { label: 'Bottom to Top', click: () => sendCommand('sketch-smart-btt') },
        { type: 'separator' },
        { label: 'Left to Right', click: () => sendCommand('sketch-smart-ltr') },
        { label: 'Center', click: () => sendCommand('sketch-smart-h-center') },
        { label: 'Right to Left', click: () => sendCommand('sketch-smart-rtl') },
        { type: 'separator' },
        { id: 'sketch-toggle-smart-layout-pause', label: 'Pause Smart Layout', type: 'checkbox', checked: sketchSmartLayoutPause === true,
          enabled: sketchSmartLayoutPause !== null, click: item => {
            // The renderer owns document switching, pending edits and the accepted state.
            if (item) item.checked = sketchSmartLayoutPause === true
            if (sketchSmartLayoutPause !== null) sendCommand('sketch-toggle-smart-layout-pause')
          } },
      ] },
      { label: 'Align', submenu: [
        ...sketchAlignments(platform).map(([label, command, accelerator]) => ({
          label, accelerator, registerAccelerator: false, click: () => sendCommand(command),
        })),
        { type: 'separator' },
        { label: 'Align in Frame', submenu: sketchAlignments(platform).map(([label, command]) => ({
          label: `${label} in Frame`, click: () => sendCommand(`${command}-in-frame`),
        })) },
      ] },
      { label: 'Distribute', submenu: [
        { label: 'Horizontally', click: () => sendCommand('distribute-horizontal') },
        { label: 'Vertically', click: () => sendCommand('distribute-vertical') },
      ] },
      { label: 'Tidy', click: () => sendCommand('tidy-up') },
      { label: 'Make Grid…', click: () => sendCommand('make-grid') },
      { type: 'separator' },
      { label: 'Hide/Show Layers', accelerator: 'CmdOrCtrl+Shift+H', registerAccelerator: false, click: () => sendCommand('toggle-visibility') },
      { label: 'Lock/Unlock Layers', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false, click: () => sendCommand('toggle-lock') },
      { label: 'Ignore Stack', accelerator: 'CmdOrCtrl+Shift+I', registerAccelerator: false, click: () => sendCommand('sketch-ignore-stack') },
      { label: 'Container', submenu: [
        { label: 'Frame', click: () => sendCommand('sketch-container-frame') },
        { label: 'Graphic', click: () => sendCommand('sketch-container-graphic') },
        { label: 'Group', click: () => sendCommand('sketch-container-group') },
        { label: 'Section', click: () => sendCommand('sketch-container-section') },
        { type: 'separator' },
        { label: 'Set as Template', click: () => sendCommand('sketch-toggle-template') },
        { id: 'sketch-set-thumbnail', label: 'Set as Thumbnail', type: 'checkbox', checked: sketchThumbnailChecked,
          click: item => { if (item) item.checked = sketchThumbnailChecked; sendCommand('sketch-set-thumbnail') } },
      ] },
      { id: 'sketch-view-pixel-fitting', label: 'Fit Layers to Pixel Bounds', type: 'checkbox', checked: !!sketchView?.pixelFitting,
        accelerator: crossPlatformAccelerator('Control+Command+X', 'CmdOrCtrl+Alt+Shift+X', platform), registerAccelerator: false,
        click: item => { if (item) item.checked = !!sketchView?.pixelFitting; sendCommand('toggle-pixel-snapping') } },
      { type: 'separator' },
      { id: 'editor-group', label: 'Group', accelerator: 'CmdOrCtrl+G', registerAccelerator: false, click: sendIfEnabled(sendCommand, 'group') },
      { label: 'Group as Frame', accelerator: 'CmdOrCtrl+F', registerAccelerator: false, click: () => sendCommand('frame-selection') },
      { label: 'Group as Graphic', click: () => sendCommand('graphic-selection') },
      { label: 'Group as Section', accelerator: crossPlatformAccelerator('Control+S', 'Alt+Shift+G', platform), registerAccelerator: false, click: () => sendCommand('section-selection') },
      { id: 'editor-ungroup', label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', registerAccelerator: false, click: sendIfEnabled(sendCommand, 'ungroup') },
    ],
  }]
}

export function buildFigmaSecondaryMenus(sendCommand, platform, figmaView = {}) {
  const spellChecked = figmaView?.spellCheck !== false
  return [{
    label: 'Text',
    submenu: [
      { label: 'Bold', accelerator: 'CmdOrCtrl+B', registerAccelerator: false, click: () => sendCommand('text-bold') },
      { label: 'Italic', accelerator: 'CmdOrCtrl+I', registerAccelerator: false, click: () => sendCommand('text-italic') },
      { label: 'Underline', accelerator: 'CmdOrCtrl+U', registerAccelerator: false, click: () => sendCommand('text-underline') },
      { label: 'Strikethrough', accelerator: 'CmdOrCtrl+Shift+X', registerAccelerator: false, click: () => sendCommand('text-strikethrough') },
      { label: 'Create Link', click: () => sendCommand('text-create-link') },
      { type: 'separator' },
      { label: 'List Type: None', click: () => sendCommand('text-list-none') },
      { label: 'Bulleted List', accelerator: 'CmdOrCtrl+Shift+8', registerAccelerator: false, click: () => sendCommand('text-bullet-list') },
      { label: 'Numbered List', accelerator: 'CmdOrCtrl+Shift+7', registerAccelerator: false, click: () => sendCommand('text-numbered-list') },
      { type: 'separator' },
      { label: 'Text Align Left', click: () => sendCommand('text-align-left') },
      { label: 'Text Align Center', click: () => sendCommand('text-align-center') },
      { label: 'Text Align Right', click: () => sendCommand('text-align-right') },
      { label: 'Text Align Justified', click: () => sendCommand('text-align-justify') },
      { type: 'separator' },
      { label: 'Text Align Top', click: () => sendCommand('text-align-top') },
      { label: 'Text Align Middle', click: () => sendCommand('text-align-middle') },
      { label: 'Text Align Bottom', click: () => sendCommand('text-align-bottom') },
      { type: 'separator' },
      { label: 'Case', submenu: [
        { label: 'Original', click: () => sendCommand('text-case-none') },
        { label: 'Uppercase', click: () => sendCommand('text-case-upper') },
        { label: 'Lowercase', click: () => sendCommand('text-case-lower') },
      ] },
      { label: 'Adjust', submenu: [
        { label: 'Increase Font Size', accelerator: 'CmdOrCtrl+Shift+.', registerAccelerator: false, click: () => sendCommand('increase-font-size') },
        { label: 'Decrease Font Size', accelerator: 'CmdOrCtrl+Shift+,', registerAccelerator: false, click: () => sendCommand('decrease-font-size') },
        { type: 'separator' },
        { label: 'Increase Font Weight', click: () => sendCommand('increase-font-weight') },
        { label: 'Decrease Font Weight', click: () => sendCommand('decrease-font-weight') },
        { type: 'separator' },
        { label: 'Increase Line Height', click: () => sendCommand('increase-line-height') },
        { label: 'Decrease Line Height', click: () => sendCommand('decrease-line-height') },
        { type: 'separator' },
        { label: 'Kern: Use Default', click: () => sendCommand('text-kern-default') },
        { label: 'Increase Letter Spacing', click: () => sendCommand('increase-letter-spacing') },
        { label: 'Decrease Letter Spacing', click: () => sendCommand('decrease-letter-spacing') },
        { type: 'separator' },
        { label: 'Increase Indentation', accelerator: 'CmdOrCtrl+]', registerAccelerator: false, click: () => sendCommand('increase-text-indentation') },
        { label: 'Decrease Indentation', accelerator: 'CmdOrCtrl+[', registerAccelerator: false, click: () => sendCommand('decrease-text-indentation') },
      ] },
      { label: 'Text Direction', submenu: [
        { label: 'Left to Right', click: () => sendCommand('text-direction-ltr') },
        { label: 'Right to Left', click: () => sendCommand('text-direction-rtl') },
      ] },
      { label: 'Reverse Writing Direction', click: () => sendCommand('toggle-text-direction') },
      { type: 'separator' },
      { id: 'figma-text-spell-check', label: 'Spell Check', type: 'checkbox', checked: spellChecked,
        click: item => { if (item) item.checked = spellChecked; sendCommand('toggle-spell-check') } },
    ],
  }, {
    label: 'Arrange',
    submenu: [
      { label: 'Round to Pixel', click: () => sendCommand('round-to-pixel') },
      { type: 'separator' },
      { label: 'Bring to Front', accelerator: ']', registerAccelerator: false, click: () => sendCommand('bring-to-front') },
      { label: 'Bring Forward', accelerator: 'CmdOrCtrl+]', registerAccelerator: false, click: () => sendCommand('bring-forward') },
      { label: 'Send Backward', accelerator: 'CmdOrCtrl+[', registerAccelerator: false, click: () => sendCommand('send-backward') },
      { label: 'Send to Back', accelerator: '[', registerAccelerator: false, click: () => sendCommand('send-to-back') },
      { type: 'separator' },
      { label: 'Align Left', accelerator: 'Alt+A', registerAccelerator: false, click: () => sendCommand('align-left') },
      { label: 'Align Horizontal Centers', accelerator: 'Alt+H', registerAccelerator: false, click: () => sendCommand('align-horizontal-center') },
      { label: 'Align Right', accelerator: 'Alt+D', registerAccelerator: false, click: () => sendCommand('align-right') },
      { label: 'Align Top', accelerator: 'Alt+W', registerAccelerator: false, click: () => sendCommand('align-top') },
      { label: 'Align Vertical Centers', accelerator: 'Alt+V', registerAccelerator: false, click: () => sendCommand('align-vertical-center') },
      { label: 'Align Bottom', accelerator: 'Alt+S', registerAccelerator: false, click: () => sendCommand('align-bottom') },
      { type: 'separator' },
      { label: 'Tidy Up', click: () => sendCommand('tidy-up') },
      { label: 'Pack Horizontal', click: () => sendCommand('pack-horizontal') },
      { label: 'Pack Vertical', click: () => sendCommand('pack-vertical') },
      { type: 'separator' },
      { label: 'Distribute Horizontal Spacing', click: () => sendCommand('distribute-horizontal') },
      { label: 'Distribute Vertical Spacing', click: () => sendCommand('distribute-vertical') },
      { label: 'Distribute Left', click: () => sendCommand('distribute-left') },
      { label: 'Distribute Horizontal Centers', click: () => sendCommand('distribute-horizontal-centers') },
      { label: 'Distribute Right', click: () => sendCommand('distribute-right') },
      { label: 'Distribute Top', click: () => sendCommand('distribute-top') },
      { label: 'Distribute Vertical Centers', click: () => sendCommand('distribute-vertical-centers') },
      { label: 'Distribute Bottom', click: () => sendCommand('distribute-bottom') },
    ],
  }, {
    label: 'Vector',
    submenu: [
      { label: 'Flatten', accelerator: 'CmdOrCtrl+E', registerAccelerator: false, click: () => sendCommand('flatten') },
      { type: 'separator' },
      { label: 'Join Selection', accelerator: 'CmdOrCtrl+J', registerAccelerator: false, click: () => sendCommand('join-paths') },
      { label: 'Smooth Join Selection', accelerator: crossPlatformAccelerator('Shift+Command+J', 'CmdOrCtrl+Shift+J', platform), registerAccelerator: false, click: () => sendCommand('smooth-join') },
      { label: 'Delete and Heal Selection', accelerator: platform === 'darwin' ? 'Shift+Backspace' : 'Shift+Delete', registerAccelerator: false, click: () => sendCommand('delete-and-heal') },
      { id: 'editor-split-vector', label: 'Split Vector', click: sendIfEnabled(sendCommand, 'split-vector') },
      { type: 'separator' },
      { label: 'Close Path', click: () => sendCommand('close-path') },
      { id: 'editor-simplify-vector', label: 'Simplify Vector', click: sendIfEnabled(sendCommand, 'simplify-vector') },
      { label: 'Offset Vector', click: () => sendCommand('offset-vector') },
      { type: 'separator' },
      { label: 'Outline Stroke', click: () => sendCommand('outline-stroke') },
    ],
  }]
}

function sketchPluginMenuDescriptor(plugin) {
  if (!plugin || typeof plugin.manifestText !== 'string') return null
  let raw
  try { raw = JSON.parse(plugin.manifestText) } catch { return null }
  const parsedResult = parseSketchManifestValue(raw)
  if (!parsedResult.ok) return null
  const commands = new Map()
  for (const command of plugin.sketchCommandIndex?.commands ?? []) commands.set(command.identifier, command)
  for (const command of parsedResult.parsed.commands) {
    const existing = commands.get(command.identifier)
    commands.set(command.identifier, { ...(existing ?? {}), ...command })
  }
  const menu = parsedResult.parsed.menu
  const hasMenuItems = Array.isArray(menu?.items) && menu.items.length > 0
  return {
    title: menu?.title || parsedResult.parsed.name || plugin.name,
    menu: hasMenuItems ? menu : null,
    commands,
  }
}

function buildSketchPluginMenuItems(plugin, descriptor, platform, launchDeclaredPlugin, depth = 0) {
  if (!descriptor || !Array.isArray(descriptor.menu?.items) || depth > 4) return []
  const items = []
  for (const item of descriptor.menu.items) {
    if (item.type === 'separator') {
      if (items.length && items.at(-1)?.type !== 'separator') items.push({ type: 'separator' })
      continue
    }
    if (item.type === 'command') {
      const command = descriptor.commands.get(item.identifier)
      if (!command) continue
      const accelerator = sketchManifestAccelerator(platform, command.shortcut)
      items.push({
        label: command.name || command.identifier,
        preserveLabel: true,
        ...(accelerator ? { accelerator } : {}),
        click: () => launchDeclaredPlugin(plugin.grant, command.identifier),
      })
      continue
    }
    if (item.type === 'submenu' && Array.isArray(item.items)) {
      const submenu = buildSketchPluginMenuItems(plugin, { ...descriptor, menu: { items: item.items } }, platform, launchDeclaredPlugin, depth + 1)
      if (submenu.some(entry => entry.type !== 'separator')) items.push({ label: item.title, preserveLabel: true, submenu })
    }
  }
  while (items[0]?.type === 'separator') items.shift()
  while (items.at(-1)?.type === 'separator') items.pop()
  return items
}

export function buildTrailingMenus({ platform, figmaMenu, sketchMenu, viewMenu, localPlugins = [], launchDeclaredPlugin, automationMenu, shortcutOverrides = {}, sendCommand }) {
  const ecosystem = pluginEcosystemForInterfaceMode(sketchMenu ? 'sketch' : 'figma')
  const visiblePlugins = localPlugins.filter(plugin => !plugin.disabled && pluginEcosystemMatchesLayout(plugin.pluginLayout ?? declaredPluginEcosystem(plugin), ecosystem))
  const localPluginItems = visiblePlugins.length ? [
    { type: 'separator' },
    ...visiblePlugins.flatMap(plugin => {
      if (sketchMenu && !plugin.native) {
        const descriptor = sketchPluginMenuDescriptor(plugin)
        if (descriptor?.menu) {
          const submenu = buildSketchPluginMenuItems(plugin, descriptor, platform, launchDeclaredPlugin)
          if (submenu.some(entry => entry.type !== 'separator')) {
            return [{ label: descriptor.title, preserveLabel: true, submenu }]
          }
        }
        const commands = [...(descriptor?.commands.values() ?? [])]
        if (commands.length === 1) {
          const command = commands[0]
          const accelerator = sketchManifestAccelerator(platform, command.shortcut)
          return [{
            label: plugin.name,
            preserveLabel: true,
            ...(accelerator ? { accelerator } : {}),
            click: () => launchDeclaredPlugin(plugin.grant, command.identifier),
          }]
        }
      }
      return [{
        label: plugin.name,
        preserveLabel: true,
        click: () => launchDeclaredPlugin(plugin.grant),
      }]
    }),
  ] : []
  const pluginsMenu = sketchMenu ? {
    label: 'Plugins',
    submenu: [
      { label: 'Run Script…', ...nativeMenuShortcut('sketch-run-script', sketchPluginAccelerator(platform, 'sketch-run-script'), { platform, shortcutOverrides }), click: () => sendCommand('sketch-run-script') },
      { label: 'Run Last Plugin', ...nativeMenuShortcut('sketch-run-last-plugin', sketchPluginAccelerator(platform, 'sketch-run-last-plugin'), { platform, shortcutOverrides }), click: () => sendCommand('sketch-run-last-plugin') },
      { type: 'separator' },
      { label: 'Manage Plugins…', click: () => sendCommand('plugins') },
      { label: 'Show Plugins Folder', click: () => sendCommand('sketch-show-plugins-folder') },
      ...localPluginItems,
      { type: 'separator' },
      { label: 'MCP', submenu: [
        { label: 'Start MCP Server', click: () => sendCommand('sketch-start-mcp-server') },
        ...(automationMenu && Array.isArray(automationMenu.submenu) && automationMenu.submenu.length
          ? [{ type: 'separator' }, ...automationMenu.submenu]
          : []),
      ] },
      { label: 'Developer', submenu: [
        { label: 'Copy Layer ID', click: () => sendCommand('sketch-copy-layer-id') },
      ] },
    ],
  } : {
    label: 'Plugins',
    submenu: [
      { label: 'Open plugin host…', click: () => sendCommand('plugins') },
      { label: 'Run Last Plugin',
        ...nativeMenuShortcut('figma-run-last-plugin', crossPlatformAccelerator('Alt+Command+P', 'Alt+Ctrl+P', platform), { platform, shortcutOverrides, registerAccelerator: false }),
        click: () => sendCommand('figma-run-last-plugin') },
      { label: 'Show Plugins Folder', click: () => sendCommand('figma-show-plugins-folder') },
      { label: 'Code Connect…', click: () => sendCommand('figma-code-connect') },
      ...localPluginItems,
      { type: 'separator' },
      { label: 'Development', submenu: [
        { label: 'Import plugin from manifest…', click: () => sendCommand('figma-import-plugin') },
        { label: 'Hot reload plugin', click: () => sendCommand('figma-hot-reload-plugin') },
        { label: 'Show/Hide console', click: () => sendCommand('figma-toggle-plugin-console') },
      ] },
    ],
  }
  const widgetsMenu = figmaMenu ? {
    label: 'Widgets',
    submenu: [
      { label: 'Import widget from manifest…', click: () => sendCommand('figma-import-widget') },
      { label: 'Manage widgets…', click: () => sendCommand('figma-manage-widgets') },
      { label: 'Select all widgets', click: () => sendCommand('figma-select-all-widgets') },
    ],
  } : null
  return [
    pluginsMenu,
    ...(widgetsMenu ? [widgetsMenu] : []),
    ...(!figmaMenu ? [viewMenu] : []),
    ...(sketchMenu ? [] : [automationMenu]),
    ...(platform === 'darwin' ? [{
      role: 'windowMenu',
      submenu: [
        { label: 'Minimize', role: 'minimize' },
        { label: 'Zoom', role: 'zoom' },
        { type: 'separator' },
        { label: 'Move Tab to New Window', click: () => sendCommand('detach-tab-window') },
        { label: 'Merge All Windows', click: () => sendCommand('merge-all-windows') },
        { type: 'separator' },
        { label: 'Bring All to Front', role: 'front' },
      ],
    }] : []),
    ...(sketchMenu ? [{
      label: 'Help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: 'Control+Shift+/', registerAccelerator: false, click: () => sendCommand('shortcut-reference') },
        // File > Command Bar already displays the configured ⌘K accelerator in Sketch mode.
        { label: 'Run Command…', click: () => sendCommand('command-search') },
      ],
    }] : figmaMenu ? [{
      label: 'Help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: 'Control+Shift+/', registerAccelerator: false, click: () => sendCommand('shortcut-reference') },
        { label: 'Run Command…', accelerator: 'CmdOrCtrl+K', registerAccelerator: false, click: () => sendCommand('command-search') },
      ],
    }] : []),
  ]
}
