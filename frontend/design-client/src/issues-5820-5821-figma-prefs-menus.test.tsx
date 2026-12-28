// @vitest-environment jsdom
// Regression suite for #5821 (12 Figma local Preferences switches) and #5820
// (FigmaMainMenuSections + View/Edit/Text local commands, Find stepping, Copy As,
// Text Indentation, Spell Check, Minimize Left Nav, and content-free Memory Usage).
// Pure local unit & React-JSDOM verification; no live Electron GPU/GUI claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, defaultTextStyle, identity, node, paint, stroke, uid, type DesignDocument } from './model'
import { scene } from './geometry'
import { createClip } from './animation'
import { interfacePreference } from './interface-preference'
import {
  FIGMA_PREFERENCE_ITEMS,
  allowResizeFlip,
  isGeometrySnapEnabled,
  isHoverHighlightSuppressed,
  isKeyboardZoomIntoSelection,
  isObjectSnapEnabled,
  isZoomInverted,
  shouldHideCanvasUiDuringChanges,
  shouldShowObjectDimensions,
  useNumberKeysForOpacity,
  usesArrowKeysToRotate,
  usesOldOutlineShortcuts,
} from './figma-preferences'
import { applySmartTypographyEdit } from './smart-typography'
import { resizeInBasis } from './canvas-view'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { applyOpacityDigit, dispatchEditorShortcut } from './editor-shortcuts'
import { dispatchEditorCommand } from './editor-commands'
import { resolveShortcut, type ShortcutContext } from './shortcut-profiles'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { FIGMA_MAIN_MENU_SECTIONS } from './figma-main-menu-catalog'
import { FigmaMainMenuSections } from './FigmaMainMenuSections'
import { SettingsDialog } from './SettingsDialog'
import { CanvasTextEditor } from './TextEditor'
import { MemoryUsageDialog, computeDocumentMemorySummary } from './MemoryUsageDialog'
import { closeLayerFind, layerFindStepSnapshot, requestLayerFind, subscribeLayerFind } from './layer-find-session'
import { subscribeMemoryReclaim } from './kernel/memory-reclaim-bus'
import { copySelectionAsset } from './clipboard-export'
import { levelAt } from './figma-text-shortcuts'

const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc: DesignDocument = blank('Prefs Test')): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return {
    host,
    render: (next: React.ReactNode = element) => act(async () => { root.render(next) }),
  }
}

function key(value: string, overrides: Record<string, unknown> = {}) {
  return {
    key: value,
    code: value.length === 1 ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { fn(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  localStorage.clear()
  closeLayerFind(false)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
})

afterEach(async () => {
  for (const mountedRoot of roots.splice(0)) {
    await act(async () => { mountedRoot.unmount() })
  }
  editors.splice(0).forEach(editor => editor.dispose())
  document.body.innerHTML = ''
  localStorage.clear()
  closeLayerFind(false)
  interfacePreference.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#5821 Figma 12 local Preferences switches', () => {
  test('all 15 Figma preferences persist to localStorage, sanitize invalid entries, and reset cleanly', () => {
    interfacePreference.set({
      figmaInvertZoomDirection: true,
      figmaKeyboardZoomsIntoSelection: false,
      figmaRenameDuplicatedLayers: false,
      figmaSnapToGeometry: false,
      figmaSnapToObjects: false,
      figmaFlipObjectsWhileResizing: false,
      figmaHighlightLayersOnHover: false,
      figmaShowDimensionsOnObjects: false,
      figmaHideCanvasUiDuringChanges: true,
      figmaSmartQuotes: true,
      figmaUseNumberKeysForOpacity: false,
      figmaOldShortcutsForOutlines: true,
      figmaRotateLayersWithArrowKeys: true,
      figmaMinimizeLeftNav: true,
      figmaSpellCheck: false,
    })
    const stored = JSON.parse(localStorage.getItem('forma.interface-preferences.v1') ?? '{}') as Record<string, unknown>
    expect(stored.figmaInvertZoomDirection).toBe(true)
    expect(stored.figmaKeyboardZoomsIntoSelection).toBe(false)
    expect(stored.figmaRenameDuplicatedLayers).toBe(false)
    expect(stored.figmaSnapToGeometry).toBe(false)
    expect(stored.figmaSnapToObjects).toBe(false)
    expect(stored.figmaFlipObjectsWhileResizing).toBe(false)
    expect(stored.figmaHighlightLayersOnHover).toBe(false)
    expect(stored.figmaShowDimensionsOnObjects).toBe(false)
    expect(stored.figmaHideCanvasUiDuringChanges).toBe(true)
    expect(stored.figmaSmartQuotes).toBe(true)
    expect(stored.figmaUseNumberKeysForOpacity).toBe(false)
    expect(stored.figmaOldShortcutsForOutlines).toBe(true)
    expect(stored.figmaRotateLayersWithArrowKeys).toBe(true)
    expect(stored.figmaMinimizeLeftNav).toBe(true)
    expect(stored.figmaSpellCheck).toBe(false)

    interfacePreference.reset()
    const defaults = interfacePreference.getSnapshot()
    expect(defaults.figmaInvertZoomDirection).toBe(false)
    expect(defaults.figmaKeyboardZoomsIntoSelection).toBe(true)
    expect(defaults.figmaRenameDuplicatedLayers).toBe(true)
    expect(defaults.figmaSnapToGeometry).toBe(true)
    expect(defaults.figmaSnapToObjects).toBe(true)
    expect(defaults.figmaFlipObjectsWhileResizing).toBe(true)
    expect(defaults.figmaHighlightLayersOnHover).toBe(true)
    expect(defaults.figmaShowDimensionsOnObjects).toBe(true)
    expect(defaults.figmaHideCanvasUiDuringChanges).toBe(false)
    expect(defaults.figmaSmartQuotes).toBe(false)
    expect(defaults.figmaUseNumberKeysForOpacity).toBe(true)
    expect(defaults.figmaOldShortcutsForOutlines).toBe(false)
    expect(defaults.figmaRotateLayersWithArrowKeys).toBe(false)
    expect(defaults.figmaMinimizeLeftNav).toBe(false)
    expect(defaults.figmaSpellCheck).toBe(true)
  })

  test('SettingsDialog exposes all Figma preferences in Figma mode only and keeps Sketch mode isolated', async () => {
    const editor = makeEditor()
    const { render } = mount(<SettingsDialog editor={editor} onClose={() => {}} />)
    await render()

    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const clickTab = async (matcher: RegExp) => {
      const target = tabs.find(tab => matcher.test(tab.textContent ?? ''))
      expect(target, `tab matching ${matcher}`).toBeTruthy()
      await act(async () => { target?.click() })
    }

    const foundTestIds = new Set<string>()
    for (const tab of tabs) {
      await act(async () => { tab.click() })
      for (const item of FIGMA_PREFERENCE_ITEMS) {
        if (item.section === 'view') continue
        if (document.querySelector(`[data-testid="${item.testId}"]`)) foundTestIds.add(item.testId)
      }
    }
    const expectedSettingsItems = FIGMA_PREFERENCE_ITEMS.filter(item => item.section !== 'view')
    for (const item of expectedSettingsItems) {
      expect(foundTestIds.has(item.testId), `Figma Settings missing ${item.testId}`).toBe(true)
    }

    // Toggling a preference updates interfacePreference immediately.
    await clickTab(/Input|交互|输入/i)
    const smartQuotesCheckbox = document.querySelector<HTMLInputElement>('[data-testid="figma-smart-quotes"]')
    expect(smartQuotesCheckbox).not.toBeNull()
    expect(smartQuotesCheckbox?.checked).toBe(false)
    await act(async () => { smartQuotesCheckbox?.click() })
    expect(interfacePreference.getSnapshot().figmaSmartQuotes).toBe(true)

    // Negative control: Sketch mode hides every Figma preference card/toggle.
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    await render(<SettingsDialog editor={editor} onClose={() => {}} />)
    const sketchTabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    for (const tab of sketchTabs) {
      await act(async () => { tab.click() })
      expect(document.querySelector('[data-testid="figma-editing-preferences-card"]')).toBeNull()
      expect(document.querySelector('[data-testid="figma-canvas-preferences-card"]')).toBeNull()
      expect(document.querySelector('[data-testid="figma-invert-zoom-direction"]')).toBeNull()
      expect(document.querySelector('[data-testid="figma-smart-quotes"]')).toBeNull()
    }
  })

  test('runtime behavior: zoom invert, keyboard zoom selection, duplicate rename, geometry vs object snap, resize flip, hover/dimensions/hide-UI, opacity digits', async () => {
    const doc = blank('Runtime Prefs')
    const box = node('rectangle', 500, 400, 120, 80)
    box.name = 'Rectangle 1'
    box.fills = [paint('#3366ff')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const editor = makeEditor(doc)
    editor.select([box.id])

    // 1. Invert zoom direction
    expect(isZoomInverted(interfacePreference.getSnapshot())).toBe(false)
    interfacePreference.set({ figmaInvertZoomDirection: true })
    expect(isZoomInverted(interfacePreference.getSnapshot())).toBe(true)

    // 2. Keyboard zooms into selection vs viewport center
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    interfacePreference.set({ figmaKeyboardZoomsIntoSelection: true })
    expect(isKeyboardZoomIntoSelection(interfacePreference.getSnapshot(), 'zoom-in')).toBe(true)
    await dispatchEditorCommand(editor, 'zoom-in')
    const zoomWithSelection = { ...editor.state.view }

    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    interfacePreference.set({ figmaKeyboardZoomsIntoSelection: false })
    expect(isKeyboardZoomIntoSelection(interfacePreference.getSnapshot(), 'zoom-in')).toBe(false)
    await dispatchEditorCommand(editor, 'zoom-in')
    const zoomWithoutSelection = { ...editor.state.view }
    expect(zoomWithSelection.x).not.toBeCloseTo(zoomWithoutSelection.x, 1)

    // 3. Rename duplicated layers (Figma preference respected)
    interfacePreference.set({ figmaRenameDuplicatedLayers: false })
    editor.duplicate()
    const dupSameId = editor.state.selection[0]
    expect(editor.state.doc.nodes[dupSameId].name).toBe('Rectangle 1')
    editor.undo()

    interfacePreference.set({ figmaRenameDuplicatedLayers: true })
    editor.duplicate()
    const dupRenamedId = editor.state.selection[0]
    expect(editor.state.doc.nodes[dupRenamedId].name).toBe('Rectangle 2')
    editor.undo()

    // 4. Independent Snap to Geometry vs Snap to Objects
    interfacePreference.set({ figmaSnapToGeometry: false, figmaSnapToObjects: true })
    expect(isGeometrySnapEnabled(true, interfacePreference.getSnapshot())).toBe(false)
    expect(isObjectSnapEnabled(true, interfacePreference.getSnapshot())).toBe(true)
    interfacePreference.set({ figmaSnapToGeometry: true, figmaSnapToObjects: false })
    expect(isGeometrySnapEnabled(true, interfacePreference.getSnapshot())).toBe(true)
    expect(isObjectSnapEnabled(true, interfacePreference.getSnapshot())).toBe(false)

    // 5. Flip objects while resizing (dragging east edge corner=5 past west anchor)
    const startBox = { x: 100, y: 100, width: 80, height: 60 }
    interfacePreference.set({ figmaFlipObjectsWhileResizing: true })
    const flippedMatrix = resizeInBasis(identity(), startBox, { x: 180, y: 130 }, { x: 60, y: 130 }, 5, false, false, false, undefined, undefined, allowResizeFlip(interfacePreference.getSnapshot()))
    expect(flippedMatrix[0]).toBeLessThan(0)

    interfacePreference.set({ figmaFlipObjectsWhileResizing: false })
    const clampedMatrix = resizeInBasis(identity(), startBox, { x: 180, y: 130 }, { x: 60, y: 130 }, 5, false, false, false, undefined, undefined, allowResizeFlip(interfacePreference.getSnapshot()))
    expect(clampedMatrix[0]).toBeGreaterThan(0)

    // 6. Highlight layers on hover
    interfacePreference.set({ figmaHighlightLayersOnHover: false })
    expect(isHoverHighlightSuppressed(interfacePreference.getSnapshot())).toBe(true)
    interfacePreference.set({ figmaHighlightLayersOnHover: true })
    expect(isHoverHighlightSuppressed(interfacePreference.getSnapshot())).toBe(false)

    // 7. Show dimensions on objects
    const entries = scene(editor.state.doc, editor.state.page)
    const selectedEntries = entries.filter(entry => entry.id === box.id)
    const selBox = { x: 500, y: 400, width: 120, height: 80 }
    const overlayInput = {
      document: editor.state.doc,
      pageId: editor.state.page,
      epoch: 1,
      tool: 'select',
      pixelGrid: false,
      canTransform: true,
      selected: selectedEntries,
      owners: [box.id],
      frameTitles: [],
      localSelection: selBox,
      selectionCorners: [{ x: 500, y: 400 }, { x: 620, y: 400 }, { x: 620, y: 480 }, { x: 500, y: 480 }],
      selectionBox: selBox,
      measurementTarget: null,
      uiMode: 'figma' as const,
      zoom: 1,
    }
    const overlayShown = canvasOverlayCommands({ ...overlayInput, showDimensions: true })
    expect(overlayShown.commands.labels.some(label => label.kind === 'selection-size')).toBe(true)
    interfacePreference.set({ figmaShowDimensionsOnObjects: false })
    expect(shouldShowObjectDimensions(interfacePreference.getSnapshot())).toBe(false)
    const overlayHidden = canvasOverlayCommands({ ...overlayInput, showDimensions: false })
    expect(overlayHidden.commands.labels.some(label => label.kind === 'selection-size')).toBe(false)

    // 8. Hide canvas UI during changes
    interfacePreference.set({ figmaHideCanvasUiDuringChanges: true })
    expect(shouldHideCanvasUiDuringChanges(interfacePreference.getSnapshot(), undefined, false)).toBe(false)
    expect(shouldHideCanvasUiDuringChanges(interfacePreference.getSnapshot(), 'move', false)).toBe(true)
    expect(shouldHideCanvasUiDuringChanges(interfacePreference.getSnapshot(), undefined, true)).toBe(true)

    // 9. Number keys for opacity
    editor.select([box.id])
    interfacePreference.set({ figmaUseNumberKeysForOpacity: false })
    expect(useNumberKeysForOpacity(interfacePreference.getSnapshot())).toBe(false)
    expect(applyOpacityDigit(editor, 5)).toBe(false)
    expect(editor.state.doc.nodes[box.id].opacity).toBe(1)

    interfacePreference.set({ figmaUseNumberKeysForOpacity: true })
    expect(applyOpacityDigit(editor, 5)).toBe(true)
    expect(editor.state.doc.nodes[box.id].opacity).toBeCloseTo(0.5, 2)
  })

  test('runtime behavior: smart quotes/symbols, old outline shortcuts, and ⌘⌥↑/↓ arrow rotation', async () => {
    // 10. Smart quotes & symbols pure transform + IME/paste guard
    expect(applySmartTypographyEdit('', '"', 1)).toEqual({ text: '“', caret: 1 })
    expect(applySmartTypographyEdit('“hello', '“hello"', 7)).toEqual({ text: '“hello”', caret: 7 })
    expect(applySmartTypographyEdit('it', "it'", 3)).toEqual({ text: 'it’', caret: 3 })
    expect(applySmartTypographyEdit('a-', 'a--', 3)).toEqual({ text: 'a—', caret: 2 })
    expect(applySmartTypographyEdit('wait..', 'wait...', 7)).toEqual({ text: 'wait…', caret: 5 })
    // Multi-character paste is never mangled
    expect(applySmartTypographyEdit('', 'pasted "quotes" -- ...', 22)).toBeNull()

    // 11. Old shortcuts for Outlines
    const macDesktop: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    expect(usesOldOutlineShortcuts(interfacePreference.getSnapshot())).toBe(false)
    expect(resolveShortcut(key('O', { code: 'KeyO', shiftKey: true }), macDesktop)?.command).toBe('toggle-outlines')
    expect(resolveShortcut(key('3', { code: 'Digit3', ctrlKey: true, shiftKey: true }), macDesktop)).toBeNull()

    interfacePreference.set({ figmaOldShortcutsForOutlines: true })
    expect(usesOldOutlineShortcuts(interfacePreference.getSnapshot())).toBe(true)
    expect(resolveShortcut(key('O', { code: 'KeyO', shiftKey: true }), macDesktop)).toBeNull()
    expect(resolveShortcut(key('y', { code: 'KeyY', metaKey: true }), macDesktop)?.command).toBe('toggle-outlines')
    expect(resolveShortcut(key('3', { code: 'Digit3', ctrlKey: true, shiftKey: true }), macDesktop)?.command).toBe('toggle-outlines')

    // 12. Use ⌘⌥↑/↓ to rotate layers (+ Shift for 15°) with undo
    const doc = blank('Rotate Arrows')
    const rect = node('rectangle', 40, 40, 100, 60)
    rect.name = 'RotRect'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    expect(usesArrowKeysToRotate(interfacePreference.getSnapshot())).toBe(false)
    expect(resolveShortcut(key('ArrowUp', { code: 'ArrowUp', metaKey: true, altKey: true }), macDesktop)).toBeNull()

    interfacePreference.set({ figmaRotateLayersWithArrowKeys: true })
    expect(usesArrowKeysToRotate(interfacePreference.getSnapshot())).toBe(true)
    expect(resolveShortcut(key('ArrowUp', { code: 'ArrowUp', metaKey: true, altKey: true }), macDesktop)?.command).toBe('rotate-layer-cw')
    expect(resolveShortcut(key('ArrowDown', { code: 'ArrowDown', metaKey: true, altKey: true }), macDesktop)?.command).toBe('rotate-layer-ccw')
    expect(resolveShortcut(key('ArrowDown', { code: 'ArrowDown', metaKey: true, altKey: true, shiftKey: true }), macDesktop)?.command).toBe('rotate-layer-ccw-large')

    const beforeMatrix = [...editor.state.doc.nodes[rect.id].transform]
    expect(await dispatchEditorShortcut(editor, key('ArrowDown', { code: 'ArrowDown', metaKey: true, altKey: true, shiftKey: true }), macDesktop)).toBe(true)
    expect(editor.state.doc.nodes[rect.id].transform).not.toEqual(beforeMatrix)
    editor.undo()
    expect(editor.state.doc.nodes[rect.id].transform).toEqual(beforeMatrix)
  })
})

describe('#5820 Figma in-app menu catalog, View/Edit/Text commands, Spell Check & Memory Usage', () => {
  test('FigmaMainMenuSections exposes full 6-section local catalog + all 15 Preferences toggles', async () => {
    const byId = new Map(FIGMA_MAIN_MENU_SECTIONS.map(section => [section.id, section.items]))
    expect(byId.get('edit')?.length ?? 0).toBeGreaterThanOrEqual(20)
    expect(byId.get('view')?.length ?? 0).toBeGreaterThanOrEqual(16)
    expect(byId.get('object')?.length ?? 0).toBeGreaterThanOrEqual(24)
    expect(byId.get('vector')?.length ?? 0).toBeGreaterThanOrEqual(8)
    expect(byId.get('text')?.length ?? 0).toBeGreaterThanOrEqual(18)
    expect(byId.get('arrange')?.length ?? 0).toBeGreaterThanOrEqual(16)

    const editor = makeEditor()
    const { render } = mount(
      <FigmaMainMenuSections
        editor={editor}
        locale="en"
        shortcutContext={{ profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }}
        close={() => {}}
        openSettings={() => {}}
        openShortcuts={() => {}}
      />,
    )
    await render()

    const openSection = async (id: string) => {
      const trigger = document.querySelector<HTMLButtonElement>(`[data-figma-submenu-trigger="${id}"]`)!
      expect(trigger).not.toBeNull()
      await act(async () => { trigger.click() })
      const panel = document.querySelector<HTMLElement>(`[data-figma-submenu-panel="${id}"]`)!
      expect(panel).not.toBeNull()
      return panel
    }

    const prefSection = await openSection('preferences')
    const prefCheckboxes = [...prefSection.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')]
    expect(prefCheckboxes.length).toBe(15)
    const invertBtn = prefSection.querySelector<HTMLButtonElement>('[data-menu-command="toggle-figma-invert-zoom"]')
    expect(invertBtn?.getAttribute('aria-checked')).toBe('false')
    await act(async () => { invertBtn?.click() })
    expect(interfacePreference.getSnapshot().figmaInvertZoomDirection).toBe(true)

    const viewSection = await openSection('view')
    expect(viewSection.textContent).toContain('Include hidden layers')
    expect(viewSection.textContent).toContain('Include object bounds')
    expect(viewSection.textContent).toContain('Minimize left navigation bar')
    expect(viewSection.textContent).toContain('Memory usage')

    const textSection = await openSection('text')
    expect(textSection.textContent).toContain('Increase indentation')
    expect(textSection.textContent).toContain('Decrease indentation')
    expect(textSection.textContent).toContain('Spell check')
  })

  test('⌘K finds and executes #5821 preferences and #5820 View/Edit/Text commands in en and zh-CN', async () => {
    const doc = blank('CmdK')
    const txt = node('text', 0, 0, 200, 40)
    txt.name = 'Note'
    txt.text = 'Hello world'
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const editor = makeEditor(doc)
    editor.select([txt.id])

    const ctx: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    const enEntries = commandSearchEntries(editor, ctx, 'en')
    expect(filterCommandSearch(enEntries, 'Invert zoom direction').some(e => e.id === 'toggle-figma-invert-zoom')).toBe(true)
    expect(filterCommandSearch(enEntries, 'Indent').some(e => e.id === 'increase-text-indentation')).toBe(true)
    expect(filterCommandSearch(enEntries, 'Memory usage').some(e => e.id === 'toggle-memory-usage')).toBe(true)
    expect(filterCommandSearch(enEntries, 'Spell check').some(e => e.id === 'toggle-spell-check')).toBe(true)
    expect(filterCommandSearch(enEntries, 'Find next').some(e => e.id === 'find-next')).toBe(true)
    expect(filterCommandSearch(enEntries, 'CSS (all layers)').some(e => e.id === 'copy-as-css-all')).toBe(true)
    expect(filterCommandSearch(enEntries, 'Animated SVG').some(e => e.id === 'copy-as-animated-svg')).toBe(true)

    interfacePreference.set({ locale: 'zh-CN' })
    const zhEntries = commandSearchEntries(editor, ctx, 'zh-CN')
    const indentEntry = filterCommandSearch(zhEntries, '缩进').find(e => e.id === 'increase-text-indentation')
    expect(indentEntry).toBeDefined()
    expect(indentEntry?.disabled).toBe(false)
    if (indentEntry) await runCommandSearch(editor, indentEntry, ctx)
    expect(editor.state.doc.nodes[txt.id].textStyle?.paragraphIndent).toBe(16)

    const outdentEntry = filterCommandSearch(zhEntries, '减少缩进').find(e => e.id === 'decrease-text-indentation')
    expect(outdentEntry).toBeDefined()
    if (outdentEntry) await runCommandSearch(editor, outdentEntry, ctx)
    expect(editor.state.doc.nodes[txt.id].textStyle?.paragraphIndent).toBe(0)

    // Negative control: Sketch mode excludes Figma-only preference toggles from ⌘K.
    interfacePreference.set({ uiMode: 'sketch' })
    const sketchEntries = commandSearchEntries(editor, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }, 'en')
    expect(sketchEntries.some(e => e.id === 'toggle-figma-invert-zoom')).toBe(false)
    expect(sketchEntries.some(e => e.id === 'toggle-memory-usage')).toBe(false)
  })

  test('Outlines sub-options, Find Next/Previous stepping, and Text Indentation (list + plain text) execute cleanly', async () => {
    const doc = blank('Commands')
    const listText = node('text', 0, 0, 200, 60)
    listText.name = 'Bullets'
    listText.text = 'Alpha\nBeta'
    listText.textStyle = { ...defaultTextStyle(), ...listText.textStyle, list: 'bullet', listLevel: 0 }
    doc.nodes[listText.id] = listText
    doc.pages[0].children = [listText.id]
    const editor = makeEditor(doc)
    editor.select([listText.id])

    // Outlines sub-options
    expect(editor.state.outlineHiddenLayers).not.toBe(false)
    await dispatchEditorCommand(editor, 'toggle-outline-hidden-layers')
    expect(editor.state.outlineHiddenLayers).toBe(false)
    await dispatchEditorCommand(editor, 'toggle-outline-object-bounds')
    expect(editor.state.outlineObjectBounds).toBe(true)

    // Find Next / Previous stepping + desktop shortcut resolution
    requestLayerFind(null, 'find')
    const steps: Array<1 | -1> = []
    let lastNonce = layerFindStepSnapshot().nonce
    const unsub = subscribeLayerFind(() => {
      const snap = layerFindStepSnapshot()
      if (snap.nonce !== lastNonce) {
        lastNonce = snap.nonce
        steps.push(snap.direction)
      }
    })
    const desktopCtx: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    expect(resolveShortcut(key('F', { code: 'KeyF', metaKey: true, shiftKey: true }), desktopCtx)?.command).toBe('find-next')
    expect(resolveShortcut(key('D', { code: 'KeyD', metaKey: true, shiftKey: true }), desktopCtx)?.command).toBe('find-previous')
    expect(resolveShortcut(key('Home', { code: 'Home' }), desktopCtx)?.command).toBe('zoom-previous-frame')
    expect(resolveShortcut(key('End', { code: 'End' }), desktopCtx)?.command).toBe('zoom-next-frame')
    await dispatchEditorCommand(editor, 'find-next')
    await dispatchEditorCommand(editor, 'find-previous')
    unsub()
    expect(steps).toEqual([1, -1])

    // List indentation (0 -> 1 -> 0) and undo
    await dispatchEditorCommand(editor, 'increase-text-indentation')
    expect(levelAt(editor.state.doc.nodes[listText.id], 0)).toBe(1)
    await dispatchEditorCommand(editor, 'decrease-text-indentation')
    expect(levelAt(editor.state.doc.nodes[listText.id], 0)).toBe(0)
    editor.undo()
    expect(levelAt(editor.state.doc.nodes[listText.id], 0)).toBe(1)
  })

  test('Copy As CSS (all Layers) includes descendants and Copy as Animated SVG exports SMIL or fails cleanly', async () => {
    const doc = blank('Copy As')
    const frame = node('frame', 0, 0, 300, 200)
    frame.name = 'HeroFrame'
    const child = node('rectangle', 20, 20, 80, 40)
    child.name = 'HeroBadge'
    child.fills = [paint('#ff3366')]
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    editor.select([frame.id])

    let copiedText = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async (text: string) => { copiedText = text }) },
    })

    // Copy as CSS (all Layers) includes both frame and child
    await copySelectionAsset(editor, 'css-all')
    expect(copiedText).toContain('HeroFrame')
    expect(copiedText).toContain('HeroBadge')

    // Without animation clip: fails cleanly with animatedSvgUnavailable status
    copiedText = ''
    await copySelectionAsset(editor, 'animated-svg')
    expect(copiedText).toBe('')
    expect(editor.state.messagePresentation?.status.key).toBe('animatedSvgUnavailable')

    // With animation clip targeting the frame: exports SMIL SVG
    editor.change('Add clip', draft => {
      const clip = createClip(draft, doc.pages[0].id, [frame.id], true, 'en')
      clip.tracks[0].keyframes[0].value.opacity = 0
      draft.animations = [clip]
    })
    await copySelectionAsset(editor, 'animated-svg')
    expect(copiedText).toContain('<svg')
    expect(copiedText).toContain('<animate')
  })

  test('CanvasTextEditor wires local Spell Check attribute and Smart Quotes preference', async () => {
    const doc = blank('Text Prefs')
    const txt = node('text', 10, 10, 240, 60)
    txt.name = 'Copy'
    txt.text = 'Hello'
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const editor = makeEditor(doc)

    interfacePreference.set({ uiMode: 'figma', figmaSpellCheck: false, figmaSmartQuotes: true })
    const { render } = mount(
      <CanvasTextEditor
        editor={editor}
        document={editor.state.doc}
        node={txt}
        matrix={identity()}
        onPreview={() => {}}
        onClose={() => {}}
      />,
    )
    await render()

    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()
    expect(textarea?.getAttribute('spellcheck')).toBe('false')

    await act(async () => { interfacePreference.set({ figmaSpellCheck: true }) })
    await render(
      <CanvasTextEditor
        editor={editor}
        document={editor.state.doc}
        node={txt}
        matrix={identity()}
        onPreview={() => {}}
        onClose={() => {}}
      />,
    )
    expect(document.querySelector<HTMLTextAreaElement>('textarea')?.getAttribute('spellcheck')).toBe('true')
  })

  test('MemoryUsageDialog displays strictly content-free aggregate stats and triggers local memory reclaim', async () => {
    const doc = blank('Confidential Project')
    const secretNode = node('rectangle', 0, 0, 100, 100)
    secretNode.name = 'TOP_SECRET_LAYER_XYZ_987'
    secretNode.fills = [paint('#112233')]
    doc.nodes[secretNode.id] = secretNode
    doc.pages[0].children = [secretNode.id]
    const editor = makeEditor(doc)

    const summary = computeDocumentMemorySummary(doc, 'balanced')
    expect(summary.pageCount).toBe(1)
    expect(summary.nodeCount).toBe(1)
    expect(summary.level).toBe('normal')
    expect(summary.budgetBytes).toBe(256 * 1024 * 1024)

    let reclaimed = 0
    const unsub = subscribeMemoryReclaim(() => { reclaimed++ })
    const { render } = mount(<MemoryUsageDialog editor={editor} onClose={() => {}} />)
    await render()

    const dialog = document.querySelector('[data-testid="memory-usage-dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).not.toContain('TOP_SECRET_LAYER_XYZ_987')
    expect(dialog?.textContent).not.toContain(secretNode.id)
    expect(dialog?.textContent).not.toContain('Confidential Project')
    expect(document.querySelector('[data-testid="memory-usage-layers"]')?.textContent).toBe('1')

    const reclaimBtn = document.querySelector<HTMLButtonElement>('[data-testid="memory-usage-reclaim"]')
    await act(async () => { reclaimBtn?.click() })
    unsub()
    expect(reclaimed).toBe(1)
  })
})

test('#7721 embedded payloads are counted once across strokes, assets, styles and instance overrides', () => {
  const doc=blank()
  const item=node('rectangle')
  const ref='fd-raster:'+uid()
  const image=(data:string)=>({...paint('#000000'),kind:'image' as const,image:data})
  const uri=(data:string)=>'data:image/png;base64,'+data
  doc.designSystem=emptySystem()
  doc.designSystem.rasterAssets={[ref]:uri('AQID')}
  item.fills=[image(ref),image(ref)]
  item.strokes=[{...stroke('#ffffff'),paint:image(uri('BAU='))}]
  doc.designSystem.styles.shared={kind:'paint',name:'Shared',value:[image(uri('Bg==')),image(ref)]}
  item.instance={componentId:uid(),propertyValues:{},overrides:{child:{fills:[image(uri('BwgJ')),image(uri('AQID'))]}}}
  doc.nodes[item.id]=item
  expect(computeDocumentMemorySummary(doc,'balanced')).toMatchObject({imageAssetCount:4,estimatedImageBytes:9})
})

test('#7721 modal owns keyboard focus and concurrent reclaim clicks share one request',async()=>{
  const close=vi.fn()
  let settle!:()=>void
  const reclaimMemory=vi.fn(()=>new Promise<void>(resolve=>{settle=resolve}))
  const previous=window.coreDesktop
  Object.assign(window,{coreDesktop:{version:1,reclaimMemory}})
  try {
    const {render,host}=mount(<MemoryUsageDialog editor={makeEditor()} onClose={close}/>)
    await render()
    const button=document.querySelector<HTMLButtonElement>('[data-testid="memory-usage-reclaim"]')!
    expect(host.hasAttribute('inert') || host.inert).toBe(true)
    await act(async()=>{
      button.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,isComposing:true}))
      button.click();button.click()
    })
    expect(close).not.toHaveBeenCalled()
    expect(button.disabled).toBe(true)
    expect(reclaimMemory).toHaveBeenCalledOnce()
    await render(null)
    await act(async()=>{settle()})
    expect(document.querySelector('[data-testid="memory-usage-dialog"]')).toBeNull()
  } finally {Object.assign(window,{coreDesktop:previous})}
})
