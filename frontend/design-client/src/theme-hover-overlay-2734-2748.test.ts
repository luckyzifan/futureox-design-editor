import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { rotatedResizeCursor } from './rotated-cursor'

// Checked-out sources keep the platform line endings; these contracts are about the rules.
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const source = {
  fields: read('./fields.tsx'),
  keyboard: read('./modal-keyboard.ts'),
  prototypePlayer: read('./PrototypePlayer.tsx') + read('./PrototypeSketchFramePicker.tsx'),
  prototypeWindow: read('./PrototypeWindow.tsx'),
  glass: read('./GlassEffectPanel.tsx'),
  inspector: read('./Inspector.tsx'),
  layers: read('./Layers.tsx'),
  pageList: read('./PageList.tsx'),
  engine: read('./engine.ts') + read('./engine-types.ts'),
  canvas: read('./Canvas.tsx'),
  app: read('./App.tsx') + read('./app-status-chrome.tsx'),
  surface: read('./kernel/Surface.tsx'),
  editorChrome: read('./EditorChrome.tsx'),
  canvasHandles: read('./CanvasMaterialAndShapeHandlesSvg.tsx'),
  layoutHandles: read('./CanvasLayoutHandles.tsx'),
  annotations: read('./CanvasSceneAnnotationsSvg.tsx'),
  smartSelection: read('./CanvasSmartSelection.tsx'),
  geometry: read('./geometry.ts'),
  sharedTooltip: read('./shared-tooltip.tsx'),
  main: read('./main.tsx'),
  activity: read('./ActivityBanner.tsx'),
  assets: read('./AssetsPanel.tsx'),
  localHome: read('./LocalHome.tsx'),
  pluginPanel: read('./plugins/PluginPanel.tsx'),
  widgetCatalog: read('./plugins/WidgetCatalog.tsx'),
  actionMenu: read('./ActionContextMenu.tsx'),
  contextMenu: read('./CanvasContextMenu.tsx'),
  anchoredMenu: read('./anchored-menu.tsx'),
  spatial: read('./SpatialEffectsPanel.tsx'),
  animation: read('./AnimationPanel.tsx'),
  commandSearch: read('./CommandSearch.tsx'),
  specification: read('./SpecificationDialog.tsx'),
  sketchStyle: read('./SketchStyleSections.tsx'),
  variablesWorkspace: read('./VariablesWorkspace.tsx'),
}
const css = {
  styles: read('./styles.css'),
  sketch: read('./sketch-workspace.css'),
  prototyping: read('./sketch-prototyping.css'),
  chrome: read('./chrome-polish.css'),
  modal: read('./modal-system.css'),
  figma: read('./figma-editor-workspace.css'),
  localHome: read('./local-home.css'),
  checkDesigns: read('./check-designs.css'),
  grid: read('./sketch-grid-settings.css'),
  variables: read('./VariablesPanel.css'),
  plugin: read('./plugins/plugin-panel.css'),
}

test('#2739 NumberField scrub labels stay out of the tab order and canvas shortcuts guard them', () => {
  expect(source.fields).toContain('<span className="number-scrub" title={`${shownLabel}: ${scrubHelp}`} aria-disabled={disabled || undefined}')
  expect(source.fields).not.toContain('role="button" aria-disabled')
  expect(source.fields).toContain('input.current?.focus({ preventScroll: true })')
  expect(source.keyboard).toContain('[role="spinbutton"],.number-scrub')
  expect(source.inspector).toContain('className="number-scrub static"')
  expect(css.styles).toContain('.number-scrub.static { cursor: default; }')
})

test('#2734/#2735 Sketch preview folds narrow controls and unwinds Escape from the top layer', () => {
  expect(source.prototypePlayer).toContain('prototype-window-more')
  expect(source.prototypePlayer).toContain('prototype-narrow-toolbar')
  expect(source.prototypePlayer).toContain('当前页 · ')
  expect(source.prototypePlayer).toContain("'其他页面'")
  expect(source.prototypePlayer).toContain('prototype-frame-picker')
  expect(source.prototypePlayer).not.toContain('<optgroup')
  expect(css.prototyping).toContain('@media (max-width: 560px)')
  expect(css.prototyping).toContain('.prototype-native .prototype-player > header > .prototype-narrow-toolbar { display: none; }')
  expect(source.prototypeWindow).toContain(".prototype-player details[open]")
  expect(source.prototypeWindow).toContain('details.open = false')
  expect(source.prototypeWindow).toContain('hidePopover()')
})

test('#2736 docked Sketch prototyping, glass slider layout, dark tab and Figma rail slots', () => {
  expect(css.prototyping).toContain('.editor-shell[data-ui-mode="sketch"] .properties-content > .sketch-prototype-popup')
  expect(css.prototyping).toContain('position: static;')
  expect(read('./SketchPrototypePopup.tsx')).not.toContain('Close Prototyping')
  expect(css.styles).toContain('accent-color: var(--workspace-accent, #0d99ff);')
  expect(css.styles).toContain('.glass-settings-popover .number-field-with-slider > input[type="range"] { grid-row: 2; }')
  expect(source.glass).toContain('sliderResetValue={\'reset\' in setting ? setting.reset : undefined}')
  expect(source.glass).toContain('sliderScale={mode === \'sketch\' ? 0.1 : 1}')
  expect(source.fields).toContain('sliderScale = 1')
  expect(source.fields).toContain('sliderValue(min)')
  expect(css.sketch).toContain('.properties-tab-buttons > [role=tab][aria-selected=true]')
  expect(source.editorChrome).toContain('rail-slot-hidden')
  expect(css.styles).toContain('.workspace-rail button.rail-slot-hidden { visibility: hidden; pointer-events: none; }')
  expect(css.styles).toContain('.editor-shell[data-ui-mode="figma"] .brand > svg { display: inline-flex; }')
  expect(source.app).toContain('active: s.tool === item.id')
})

test('#2737 canvas HUD inset, toolbar tiers, floating agent and capped panel persistence', () => {
  expect(css.sketch).toContain('top: calc(var(--sketch-ruler-inset) + 28px);')
  expect(css.sketch).toContain('.canvas-ruler.vertical { top: 0; clip-path: inset(var(--sketch-ruler-inset) 0 0 0); }')
  expect(css.sketch).not.toContain('@container sketch-tools (max-width: 770px)')
  expect(css.sketch).toContain('.tool-popover:has(> button.sketch-tier-3)')
  expect(css.sketch).toContain('.editor-header .sketch-toolbar-notices { grid-column: 4;')
  expect(css.sketch).toContain('.editor-header .header-right { grid-column: 5; gap: 2px; min-width: 0; }')
  expect(css.sketch).toContain('.page-list-body { max-height: none; }')
  expect(css.sketch).toContain('.layers-pages { max-height: none; }')
  expect(source.app).toContain('const agentDockDocked = agentDock.open && !agentDock.floating')
  expect(source.app).toContain('${agentDockDocked ? \'design-agent-open\' : \'\'}')
  expect(read('./AdaptivePanels.tsx')).toContain('const actual = measured > 0 ? panelWidth(Math.round(Math.min(start.next, measured / start.scale)), side) : start.next')
})

test('#2738 crop/vector bars, minimap clearance, dev inspector width and LocalHome drag strip', () => {
  expect(css.styles).toMatch(/\.interactive-crop-bar \{[^}]*bottom: max\(82px, var\(--floating-toolbar-status-clearance, 82px\)\)/)
  expect(css.styles).toMatch(/\.vector-edit-bar \{[^}]*bottom: max\(82px, var\(--floating-toolbar-status-clearance, 82px\)\)/)
  expect(css.styles).not.toMatch(/\.editor-shell\[data-ui-mode="sketch"\] \.interactive-crop-bar,[\s\S]{0,80}var\(--editor-bottom-chrome/)
  expect(css.styles).toContain('.canvas-overview { position: absolute; z-index: 10; right: 56px;')
  expect(css.chrome).toMatch(/\.dev-inspector \{[^}]*width: 100%;[^}]*flex: 1;[^}]*min-width: 0;/)
  expect(css.localHome).toContain('position: fixed;')
  expect(css.localHome).toContain('backdrop-filter: saturate(150%) blur(14px);')
})

test('#2740 native popovers, widget catalog backdrop and modal z-index ordering', () => {
  expect(css.modal).toContain('.sketch-grid-backdrop')
  expect(css.modal).toContain('.property-color-popover')
  expect(source.widgetCatalog).toContain('plugin-panel-backdrop is-modal')
  expect(css.plugin).toContain('.plugin-panel-backdrop.is-modal { pointer-events: auto;')
  expect(css.checkDesigns).toContain('z-index: 1200;')
  expect(css.grid).toContain('z-index: 1200;')
  expect(css.variables).toContain('z-index: 60;')
  expect(source.variablesWorkspace).toContain('const margin = 8 / scale')
  expect(source.variablesWorkspace).toContain('rawHeaderBottom / scale')
  expect(source.variablesWorkspace).toContain('const minTop = Math.max(margin, Math.ceil(headerBottom))')
})

test('#2741 inspector micro-layout and control hit targets', () => {
  expect(css.styles).toContain('.field-grid.figma-sizing-modes > .labeled-select { grid-column: auto; }')
  expect(css.figma).toContain('flex: 0 1 52px;')
  expect(source.spatial).not.toContain('`${Number(value.toFixed(6))}%`')
  expect(css.styles).toContain('.property-variable-field > button[aria-expanded]::before { content: "◈";')
  expect(css.styles).toContain('.property-variable-slot > .variable-picker {')
  expect(css.styles).toContain('.constraint-box:not(.sketch-constraint-box) .constraint-edge::before')
  // Selection persistence is exercised in sketch-ui-interactions-6065.test.tsx.
  expect(source.sketchStyle).toContain("onToggle={() => toggleSection('shadows')}")
  expect(source.sketchStyle).toContain('sliderResetValue={1}')
  expect(css.figma).toContain('left: 2px;')
})

test('#2742 menus, anchored portals, modal focus and slider resets', () => {
  expect(source.contextMenu).toContain('rect.right - 1')
  expect(source.actionMenu).toContain("['ArrowUp', 'ArrowDown', 'Home', 'End']")
  expect(source.actionMenu).toContain('onPointerMove={event => {')
  expect(source.anchoredMenu).toContain("document.addEventListener('scroll', place, true)")
  expect(source.spatial).toContain('window.addEventListener(\'keydown\', escape, true)')
  expect(source.animation).toContain('useModalOwnership(modal, modal)')
  expect(source.animation).toContain('if (event.target !== event.currentTarget) return')
  expect(source.commandSearch).toContain('tabIndex={-1}')
  expect(source.specification).toContain('dismissModalBackdrop(event, requestClose, pointerDismissed)')
  expect(source.specification).toContain('className="dialog-close-btn"')
  expect(css.sketch).toContain('width: 140px; height: 7px;')
})

test('#2743/#2744 canvas handles stay reachable, locked nodes stay closed, hover layers clean up', () => {
  expect(source.canvasHandles).toContain('showEllipseHandles(closed, hovered, draggingShape)')
  expect(source.canvasHandles).toContain('showPolygonStarHandles(hovered, draggingShape)')
  expect(source.canvasHandles).toContain('data-shape-handle-hit')
  expect(source.canvas).toContain('smartHandleHoverBuffer')
  expect(source.canvas).toContain('buffer.force || !hit || hit === buffer.id')
  expect(source.canvasHandles).toContain('rotatedResizeCursor(0, 1, chromeSelected[0].matrix)')
  expect(source.layoutHandles).toContain('if (n.locked) return null')
  expect(source.layoutHandles).toContain('if (panel.doc.nodes[parent]?.locked) return null')
  expect(source.layoutHandles).toContain('const cursorFor=(axis')
  expect(source.layoutHandles).toContain('setHoverKey(null)')
  expect(source.engine).toContain('clearForeign = false')
  expect(source.canvas).toContain("editor.hoverLayer(null, 'canvas', true)")
  expect(source.canvas).toContain("closest('[data-frame-title]')")
  expect(source.layers).toContain("window.addEventListener('blur', clear)")
  expect(source.layers).toContain("onPointerLeave={() => { if (editor.state.hoverSource === 'layers')")
  expect(source.annotations).toContain('const authored = ')
  expect(source.annotations).toContain('MASK_OUTLINE_GREEN')
  expect(source.annotations).toContain("node.kind === 'text'")
  expect(read('./CanvasSmartSelection.tsx')).toContain('setHover(false)')
  expect(read('./VectorEditOverlay.tsx')).toContain("window.addEventListener('blur', clear)")
})

test('#2745 tooltip cleanup, space pan priority, cursors and disabled states', () => {
  expect(source.editorChrome).toContain('new MutationObserver(dismiss)')
  expect(source.editorChrome).toContain('if (!immediate && hint) immediate = true')
  expect(source.canvas).toContain('const hidePanChrome = spaceHeld &&')
  expect(source.canvas).not.toContain("const hidePanChrome = uiMode === 'sketch' && spaceHeld")
  expect(css.styles).toContain('.canvas.canvas-zoom.canvas-space-held,')
  expect(css.styles).toContain('.canvas-paint-bucket,')
  expect(css.styles).toContain('button:disabled {\n  pointer-events: none;')
  expect(css.styles).toContain('.editor-shell .floating-toolbar > .tool-group > button:not(:disabled):active')
  expect(read('./rotated-cursor.ts')).toContain('rotatedResizeCursor')
  expect(read('./ImageCropAndPlaceOverlay.tsx')).toContain('rotatedResizeCursor(handle.rx - 0.5, handle.ry - 0.5, cursorMatrix)')
  expect(read('./TextPathOverlay.tsx')).toContain('rotatedResizeCursor(1, 0, matrix)')
})

test('#2746 page actions, hidden-button traps, drag feedback and Sketch disclosure width', () => {
  expect(css.sketch).toContain('.layers-pages .page { padding: 0 54px 0 8px;')
  expect(css.sketch).toContain('opacity: 0; pointer-events: none; background: var(--workspace-panel);')
  expect(css.sketch).toContain('.page-row:is(:hover,:focus-within) :is(.page-ai,.page-options) { opacity: 1; pointer-events: auto; }')
  expect(source.pageList).toContain('setPageDrop({ id: page.id, after:')
  expect(source.pageList).toContain("data-page-drop={pageDrop?.id === page.id")
  expect(css.sketch).toContain('.layers-pages .page-row[data-page-drop]::after')
  expect(css.chrome).toContain('.editor-shell .layers-panel .layer-row[data-dragging="true"] { opacity: .55; cursor: grabbing; }')
  expect(source.layers).toContain('layer-drop-bottom')
  expect(css.sketch).toContain('.layer-row .disclosure { width: 14px; min-width: 14px;')
})

test('#2747/#2748 dark canvas tokens, alert contrast, glass/transparency, toasts and portal tokens', () => {
  expect(css.sketch).toContain('--workspace-canvas: #1e1e1f;')
  expect(css.sketch).toContain('background: #3b1619; border-color: #7f2a2f; color: #ffb4b4;')
  expect(source.surface).toContain("backgroundColor: 'var(--workspace-canvas, #f5f5f5)'")
  expect(css.sketch).toContain('--workspace-bg: var(--sketch-panel);')
  expect(css.sketch).toContain('.variables-panel aside,')
  expect(css.sketch).toContain('.rich-text-toolbar, .pen-hint, .pencil-controls, .comment-popover, .canvas-text-error,')
  expect(css.styles).toContain('@media (prefers-reduced-transparency: reduce)')
  expect(css.sketch).toContain('backdrop-filter: none;')
  expect(css.sketch).toContain('background: #1a1a1ae6;')
  expect(source.app).toContain('`sketch-status-${s.messageSerial}-${s.message}`')
  expect(source.engine).toContain('messageSerial: number')
  expect(source.engine).toContain('next.messageSerial = (this.state.messageSerial ?? 0) + 1')
  expect(source.app).toContain('className="footer-notice-dismiss"')
  expect(css.styles).toContain('.editor-shell > footer[data-dismiss="true"]:hover { animation-play-state: paused; }')
  expect(css.styles).toContain('html[data-reduced-motion="true"] :is(')
  expect(css.figma).toContain('--workspace-accent: #0b74d1;')
  expect(css.styles).toContain('--workspace-surface: var(--workspace-panel);')
})

test('#2743/#2744 Smart Selection gap preview and authored hover contours', () => {
  expect(source.smartSelection).toContain('smart-gap-preview-')
  expect(source.smartSelection).toContain('setHoverAxis')
  expect(source.smartSelection).toContain('gapBands(hoverAxis, true)')
  expect(source.smartSelection).toContain('gapBands(dragAxis, false)')
  expect(source.geometry).toContain('export function authoredContours')
  expect(source.annotations).toContain('authoredContours(node)')
  expect(source.annotations).toContain("node.kind === 'rectangle'")
  expect(source.annotations).toContain('node.booleanOperation')
  expect(source.smartSelection).toContain('setHoverAxis(null)')
})

test('#2745 shared tooltip host upgrades native titles with warm handoff and kbd capsules', () => {
  expect(source.sharedTooltip).toContain('export function SharedTooltipHost')
  expect(source.sharedTooltip).toContain('function tooltipParts')
  expect(source.sharedTooltip).toContain('<kbd>{shortcut}</kbd>')
  expect(source.sharedTooltip).toContain('new MutationObserver(dismiss)')
  expect(source.sharedTooltip).toContain('sharedTooltipTitle')
  expect(source.sharedTooltip).toContain('present(anchor, immediate')
  expect(source.sharedTooltip).toContain('present(target, true)')
  expect(source.main).toContain('<SharedTooltipHost />')
  expect(source.editorChrome).toContain('<TooltipBubble')
  expect(css.styles).toContain('.toolbar-tooltip kbd')
})

test('#2748 per-component badge palettes and five empty-state CTAs', () => {
  expect(css.styles).toContain('--badge-danger-fg')
  expect(css.styles).toContain('.settings-dialog [role="alert"]')
  expect(css.styles).toContain('.shape-builder-dialog [role="alert"]')
  expect(css.styles).toContain('.color-picker-popover [role="alert"]')
  expect(css.styles).toContain('.sketch-edit-variants [role="alert"]')
  expect(css.styles).toContain('.design-agent-dock .nomi-badge-danger')
  expect(source.activity).toContain('className="canvas-empty-action"')
  expect(source.app).toContain("action={{ label: activityText[locale].emptyAction")
  expect(source.assets).toContain('assets-empty-actions')
  expect(source.localHome).toContain('local-home-empty-actions')
  expect(source.pluginPanel).toContain('plugin-empty-actions')
  expect(source.widgetCatalog).toContain('plugin-empty-actions')
})

test('rotatedResizeCursor follows the transformed axis and flips diagonal semantics', () => {
  expect(rotatedResizeCursor(1, 0, [1, 0, 0, 1, 0, 0] as const)).toBe('ew-resize')
  expect(rotatedResizeCursor(0, 1, [1, 0, 0, 1, 0, 0] as const)).toBe('ns-resize')
  expect(rotatedResizeCursor(1, 0, [0, 1, -1, 0, 0, 0] as const)).toBe('ns-resize')
  expect(rotatedResizeCursor(1, 0, [1, 1, -1, 1, 0, 0] as const)).toBe('nwse-resize')
  expect(rotatedResizeCursor(0, 0, [1, 0, 0, 1, 0, 0] as const)).toBe('default')
})

test('Figma floating toolbar keeps overflow:visible so above-toolbar zoom controls are never clipped', () => {
  expect(css.figma).toMatch(/\.figma-workspace-tools\.floating-toolbar\s*\{\s*flex-wrap:\s*nowrap;\s*overflow:\s*visible;/)
  expect(css.figma).toMatch(/\.figma-workspace-tools\.floating-toolbar\s*>\s*\.tool-group\s*\{[^}]*overflow-x:\s*auto;/)
})
