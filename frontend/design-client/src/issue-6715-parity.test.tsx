// @vitest-environment jsdom
// Comprehensive parity test suite for Issue #6715 (TS/UI/Inspector/Rename/Export arms):
// I.1 Anchored scale math suffixes (l/c/r/t/m/b)
// I.2 Custom Sketch toolbar drag-reorder, Space / Flexible Space, text-only mode
// I.3 Sketch inspector collapse state persistence & style row drag-out delete
// I.4 Sketch Color Picker "Frequently Used Colors"
// I.5 Sketch 2025.3+ Copenhagen floating rounded translucent sidebar & inspector CSS
// II.1 Figma variant Property=Value bidirectional sync (Layers, canvas title, batch, ComponentPanel)
// II.2 PageList inline rename (dblclick, Enter/Esc/blur) & focus shortcut (Cmd/Ctrl+R, F2)
// II.3 Figma batch rename $& full-match placeholder & literal $$ escape
// III.2 ExportPresetsManager UI (Import JSON, Export JSON, Duplicate, Clear Default)
// III.3 ExportFramesPdfDialog & export-frames-pdf independent color profile (sRGB / Display P3)
// jsdom + real Editor / mocked raster/kernel hooks only; no Electron or real GPU claims.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { PageList } from './PageList'
import { SketchWindowTools } from './SketchWindowTools'
import { ColorPickerPopover } from './ColorPickerPopover'
import { ColorEditSession } from './color-edit-session'
import { ExportPresetsManager } from './ExportPresetsManager'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { exportPresetsPreference } from './export-presets'
import { sketchInspectorCollapseStore, createSketchInspectorCollapseStore, SKETCH_INSPECTOR_COLLAPSE_STORAGE_KEY } from './sketch-inspector-collapse'
import {
  SKETCH_TOOLBAR_PREFS_KEY,
  addToolbarSpacer,
  loadSketchToolbarPrefs,
  moveToolbarEntry,
  normalizeToolbarPrefs,
  removeToolbarSpacer,
  reorderToolbarEntries,
} from './sketch-toolbar-prefs'
import { isDragOutsideBounds } from './StylePropertyRow'
import { anchoredPropertyExpression, parseNumericAnchorSuffix } from './numeric-expression'
import { collectFrequentDocumentColors } from './frequent-colors'
import { formatVariantName, parseVariantName, syncVariantNameFromProperties, syncVariantPropertiesFromName } from './variant-names'
import { applyBatchRename, planBatchRename } from './batch-rename'
import { commitCanvasFrameTitleRename } from './page-frame-chrome'
import * as exportFramesPdf from './export-frames-pdf'
import * as exportApi from './export'
import * as kernelPicking from './kernel/picking'
import * as persistence from './persistence'
import { defaultColorSettings } from './color'
import { blank, effect, node, paint, stroke } from './model'
import { installDom, installTestGlobals } from './test-dom'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 6715')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

function makeDataTransfer() {
  const store = new Map<string, string>()
  return {
    effectAllowed: 'all',
    dropEffect: 'none',
    get types() {
      return [...store.keys()]
    },
    setData(type: string, value: string) {
      store.set(type, value)
    },
    getData(type: string) {
      return store.get(type) ?? ''
    },
  }
}

function dispatchDrag(
  target: EventTarget,
  type: 'dragstart' | 'drag' | 'dragover' | 'drop' | 'dragend',
  dataTransfer: ReturnType<typeof makeDataTransfer>,
  point?: { clientX: number; clientY: number },
) {
  const event = new dom.window.Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, {
    dataTransfer,
    clientX: point?.clientX ?? 0,
    clientY: point?.clientY ?? 0,
  })
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
    'FocusEvent', 'PointerEvent', 'localStorage', 'getComputedStyle',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {}, scrollTo() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 320 },
    clientHeight: { configurable: true, get: () => 600 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 900, top: 40, right: 1160, bottom: 740, width: 260, height: 700, x: 900, y: 40, toJSON() {},
  })
  localStorage.clear()
  interfacePreference.reset()
  exportPresetsPreference.reset()
  sketchInspectorCollapseStore.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  sketchInspectorCollapseStore.reset()
  exportPresetsPreference.reset()
  interfacePreference.reset()
  localStorage.clear()
  dom.window.close()
  vi.restoreAllMocks()
})

describe('I.1 Sketch anchored scale math suffixes (l/c/r/t/m/b)', () => {
  test('numeric-expression parses directional anchor suffixes and evaluates anchored dimensions without unit collisions', () => {
    expect(parseNumericAnchorSuffix('200r', 'width')).toEqual({ expression: '200', anchor: 1, suffix: 'r' })
    expect(parseNumericAnchorSuffix('200l', 'width')).toEqual({ expression: '200', anchor: 0, suffix: 'l' })
    expect(parseNumericAnchorSuffix('50%c', 'width')).toEqual({ expression: '50%', anchor: 0.5, suffix: 'c' })
    expect(parseNumericAnchorSuffix('120b', 'height')).toEqual({ expression: '120', anchor: 1, suffix: 'b' })
    expect(parseNumericAnchorSuffix('120t', 'height')).toEqual({ expression: '120', anchor: 0, suffix: 't' })
    expect(parseNumericAnchorSuffix('120m', 'height')).toEqual({ expression: '120', anchor: 0.5, suffix: 'm' })
    expect(parseNumericAnchorSuffix('100+20r', 'width')).toEqual({ expression: '100+20', anchor: 1, suffix: 'r' })
    expect(parseNumericAnchorSuffix('2remr', 'width')).toEqual({ expression: '2rem', anchor: 1, suffix: 'r' })
    expect(parseNumericAnchorSuffix('w r', 'width')).toEqual({ expression: 'w', anchor: 1, suffix: 'r' })

    // Physical/CSS length units must NOT be misparsed as anchor suffixes.
    expect(parseNumericAnchorSuffix('2rem', 'height')).toBeUndefined()
    expect(parseNumericAnchorSuffix('10cm', 'height')).toBeUndefined()
    expect(parseNumericAnchorSuffix('10mm', 'height')).toBeUndefined()
    expect(parseNumericAnchorSuffix('72pt', 'height')).toBeUndefined()

    // Cross-axis suffixes fail closed.
    expect(() => parseNumericAnchorSuffix('200t', 'width')).toThrow()
    expect(() => parseNumericAnchorSuffix('200b', 'width')).toThrow()
    expect(() => parseNumericAnchorSuffix('120l', 'height')).toThrow()
    expect(() => parseNumericAnchorSuffix('120r', 'height')).toThrow()

    expect(anchoredPropertyExpression('200r', 100, 'width')).toEqual({ value: 200, anchor: 1, hasAnchor: true })
    expect(anchoredPropertyExpression('50%c', 100, 'width', { parentSize: 400 })).toEqual({ value: 200, anchor: 0.5, hasAnchor: true })
    expect(anchoredPropertyExpression('100+20r', 100, 'width')).toEqual({ value: 120, anchor: 1, hasAnchor: true })
    expect(anchoredPropertyExpression('120b', 80, 'height')).toEqual({ value: 120, anchor: 1, hasAnchor: true })
  })

  test('Sketch Inspector W/H fields apply l/c/r/t/m/b anchor suffixes to node X/Y alongside W/H with undo', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Anchor Scale')
    const rect = node('rectangle', 100, 100, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    const field = (label: 'W' | 'H') => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
    const commitField = async (label: 'W' | 'H', expr: string) => {
      const input = field(label)
      expect(input).not.toBeNull()
      if (!input) return
      await act(async () => {
        input.focus()
        setInputValue(input, expr)
        input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
    }

    // 200r: right edge stays at 100 + 100 = 200 -> new X = 0, W = 200.
    await commitField('W', '200r')
    expect(editor.state.doc.nodes[rect.id].width).toBeCloseTo(200, 4)
    expect(editor.state.doc.nodes[rect.id].transform[4]).toBeCloseTo(0, 4)

    // 50%c: center stays at 0 + 100 = 100 -> new W = 100, X = 50.
    await commitField('W', '50%c')
    expect(editor.state.doc.nodes[rect.id].width).toBeCloseTo(100, 4)
    expect(editor.state.doc.nodes[rect.id].transform[4]).toBeCloseTo(50, 4)

    // 100+20r: right edge stays at 50 + 100 = 150 -> new W = 120, X = 30.
    await commitField('W', '100+20r')
    expect(editor.state.doc.nodes[rect.id].width).toBeCloseTo(120, 4)
    expect(editor.state.doc.nodes[rect.id].transform[4]).toBeCloseTo(30, 4)

    // 120b: bottom edge stays at 100 + 80 = 180 -> new H = 120, Y = 60.
    await commitField('H', '120b')
    expect(editor.state.doc.nodes[rect.id].height).toBeCloseTo(120, 4)
    expect(editor.state.doc.nodes[rect.id].transform[5]).toBeCloseTo(60, 4)

    // 60m: vertical center stays at 60 + 60 = 120 -> new H = 60, Y = 90.
    await commitField('H', '60m')
    expect(editor.state.doc.nodes[rect.id].height).toBeCloseTo(60, 4)
    expect(editor.state.doc.nodes[rect.id].transform[5]).toBeCloseTo(90, 4)

    // 100t: top edge stays at 90 -> new H = 100, Y = 90.
    await commitField('H', '100t')
    expect(editor.state.doc.nodes[rect.id].height).toBeCloseTo(100, 4)
    expect(editor.state.doc.nodes[rect.id].transform[5]).toBeCloseTo(90, 4)

    // Undo restores prior state.
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[rect.id].height).toBeCloseTo(60, 4)
    expect(editor.state.doc.nodes[rect.id].transform[5]).toBeCloseTo(90, 4)
  })
})

describe('I.2 Custom Sketch toolbar full editing (reorder, spacers, text-only mode)', () => {
  test('sketch-toolbar-prefs helpers reorder, add/remove spacers, and migrate legacy prefs', () => {
    const legacy = normalizeToolbarPrefs({ hidden: ['cut'], labels: true })
    expect(legacy.displayMode).toBe('icon-and-text')
    expect(legacy.labels).toBe(true)
    expect(legacy.hidden).toEqual(['cut'])

    const withSpace = addToolbarSpacer(legacy.order, 'space')
    const withFlex = addToolbarSpacer(withSpace, 'flexible-space')
    expect(withFlex.at(-2)).toBe('space:1')
    expect(withFlex.at(-1)).toBe('flexible-space:1')

    const reordered = reorderToolbarEntries(withFlex, 'flexible-space:1', 'frame')
    expect(reordered.indexOf('flexible-space:1')).toBe(reordered.indexOf('frame') - 1)

    const moved = moveToolbarEntry(reordered, 'frame', -1)
    expect(moved.indexOf('frame')).toBeLessThan(moved.indexOf('flexible-space:1'))

    const cleaned = removeToolbarSpacer(moved, 'space:1')
    expect(cleaned).not.toContain('space:1')
  })

  test('SketchWindowTools supports drag-to-reorder, Space/Flexible Space, text-only display mode, persistence, and reset', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = makeEditor()
    const props = {
      editor,
      disabled: false,
      onPresets: () => {},
      onImages: () => {},
      onSystems: () => {},
      onShapeBuilder: () => {},
      onSection: () => {},
      onEditText: () => {},
    }

    await act(async () => { root.render(<SketchWindowTools {...props} />) })
    const toolbar = () => document.querySelector<HTMLElement>('.sketch-window-tools')

    // Open customize popover via context menu.
    await act(async () => {
      toolbar()?.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 20 }))
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-menu-command="customize-toolbar"]')?.click()
    })
    const popover = () => document.querySelector<HTMLElement>('[data-testid="sketch-customize-toolbar-popover"]')
    expect(popover()).not.toBeNull()

    // Switch to text-only display mode: labels rendered, icons hidden inside toolbar buttons.
    await act(async () => {
      popover()?.querySelector<HTMLButtonElement>('[data-toolbar-display-mode-option="text-only"]')?.click()
    })
    expect(toolbar()?.dataset.toolbarDisplayMode).toBe('text-only')
    expect(toolbar()?.dataset.toolbarLabels).toBe('true')
    const frameBtn = toolbar()?.querySelector<HTMLButtonElement>('[data-sketch-create="frame"]')
    expect(frameBtn?.querySelector('.sketch-toolbar-label')?.textContent).toBe('Frame')
    expect(frameBtn?.querySelector('svg')).toBeNull()

    // Add Space and Flexible Space spacers.
    await act(async () => {
      popover()?.querySelector<HTMLButtonElement>('[data-testid="sketch-toolbar-add-space"]')?.click()
    })
    await act(async () => {
      popover()?.querySelector<HTMLButtonElement>('[data-testid="sketch-toolbar-add-flexible-space"]')?.click()
    })
    expect(toolbar()?.querySelector('[data-sketch-toolbar-custom-order="true"]')).not.toBeNull()
    expect(toolbar()?.querySelector('[data-toolbar-spacer="space"]')).not.toBeNull()
    expect(toolbar()?.querySelector('[data-toolbar-spacer="flexible-space"]')).not.toBeNull()

    // Drag-to-reorder 'text' before 'frame' inside the customizer list.
    const textRow = popover()?.querySelector<HTMLElement>('[data-toolbar-order-item="text"]')
    const frameRow = popover()?.querySelector<HTMLElement>('[data-toolbar-order-item="frame"]')
    expect(textRow).not.toBeNull()
    expect(frameRow).not.toBeNull()
    const dt = makeDataTransfer()
    await act(async () => {
      if (textRow && frameRow) {
        dispatchDrag(textRow, 'dragstart', dt)
        dispatchDrag(frameRow, 'dragover', dt)
        dispatchDrag(frameRow, 'drop', dt)
        dispatchDrag(textRow, 'dragend', dt)
      }
    })
    const entryOrder = [...(toolbar()?.querySelectorAll<HTMLElement>('[data-toolbar-entry-id]') ?? [])].map(
      el => el.dataset.toolbarEntryId,
    )
    expect(entryOrder.indexOf('text')).toBeGreaterThanOrEqual(0)
    expect(entryOrder.indexOf('frame')).toBeGreaterThanOrEqual(0)
    expect(entryOrder.indexOf('text')).toBeLessThan(entryOrder.indexOf('frame'))

    // Preferences persist in localStorage.
    const stored = loadSketchToolbarPrefs()
    expect(stored.displayMode).toBe('text-only')
    expect(stored.order.indexOf('text')).toBeLessThan(stored.order.indexOf('frame'))
    expect(stored.order).toContain('space:1')
    expect(stored.order).toContain('flexible-space:1')
    expect(localStorage.getItem(SKETCH_TOOLBAR_PREFS_KEY)).toBeTruthy()

    // Reset restores defaults.
    await act(async () => {
      popover()?.querySelector<HTMLButtonElement>('.sketch-customize-toolbar-reset')?.click()
    })
    expect(toolbar()?.dataset.toolbarDisplayMode).toBe('icon-only')
    expect(toolbar()?.querySelector('[data-toolbar-spacer]')).toBeNull()
    expect(toolbar()?.querySelector('[data-sketch-toolbar-custom-order]')).toBeNull()
  })
})

describe('I.3 Sketch inspector collapse persistence & style row drag-out delete', () => {
  test('collapse state store persists across selection changes, deselect/reselect, and remount', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Collapse Persistence')
    const a = node('rectangle', 0, 0, 80, 60)
    a.fills = [paint('#ff0000')]
    a.strokes = [stroke('#000000', 2)]
    a.effects = [effect('shadow')]
    const b = node('rectangle', 100, 0, 80, 60)
    b.fills = [paint('#00ff00')]
    b.strokes = [stroke('#222222', 1)]
    b.effects = [effect('shadow')]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    editor.select([a.id])

    const mountInspector = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await mountInspector()

    const disclosure = (section: string) =>
      document.querySelector<HTMLButtonElement>(`[data-property-section="${section}"] .sketch-style-disclosure`)

    expect(disclosure('fill')?.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure('stroke')?.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure('shadows')?.getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      disclosure('fill')?.click()
      disclosure('stroke')?.click()
      disclosure('shadows')?.click()
    })
    expect(disclosure('fill')?.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure('stroke')?.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure('shadows')?.getAttribute('aria-expanded')).toBe('false')

    // Deselect to page inspector (unmounts node sections), then select layer B.
    await act(async () => { editor.select([]) })
    expect(disclosure('fill')).toBeNull()
    await act(async () => { editor.select([b.id]) })
    expect(disclosure('fill')?.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure('stroke')?.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure('shadows')?.getAttribute('aria-expanded')).toBe('false')

    // Verify localStorage reload preserves collapsed state.
    const reloaded = createSketchInspectorCollapseStore(() => localStorage)
    expect(reloaded.isOpen('fill')).toBe(false)
    expect(reloaded.isOpen('stroke')).toBe(false)
    expect(reloaded.isOpen('shadows')).toBe(false)
    expect(localStorage.getItem(SKETCH_INSPECTOR_COLLAPSE_STORAGE_KEY)).toBeTruthy()
  })

  test('dragging fill, border, or shadow row outside inspector deletes it undoably and respects lock guards', async () => {
    expect(isDragOutsideBounds({ left: 900, right: 1160, top: 40, bottom: 740 }, { x: 850, y: 200 })).toBe(true)
    expect(isDragOutsideBounds({ left: 900, right: 1160, top: 40, bottom: 740 }, { x: 1000, y: 200 })).toBe(false)

    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Drag-Out Style Delete')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.fills = [paint('#ff3366')]
    rect.strokes = [stroke('#111111', 2)]
    rect.effects = [effect('shadow')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    const dragSectionRow = async (section: string, releasePoint: { clientX: number; clientY: number }) => {
      const grip = document.querySelector<HTMLElement>(`[data-property-section="${section}"] .sketch-style-grip`)
      expect(grip).not.toBeNull()
      if (!grip) return
      const dt = makeDataTransfer()
      await act(async () => {
        dispatchDrag(grip, 'dragstart', dt, { clientX: 960, clientY: 160 })
        dispatchDrag(grip, 'drag', dt, releasePoint)
        dispatchDrag(grip, 'dragend', dt, releasePoint)
      })
    }

    // Releasing inside inspector bounds does NOT delete.
    await dragSectionRow('fill', { clientX: 1000, clientY: 220 })
    expect(editor.state.doc.nodes[rect.id].fills).toHaveLength(1)

    // Dragging fill outside inspector bounds (left=900 -> x=700) deletes fill atomically.
    await dragSectionRow('fill', { clientX: 700, clientY: 220 })
    expect(editor.state.doc.nodes[rect.id].fills).toHaveLength(0)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[rect.id].fills).toHaveLength(1)

    // Dragging border (stroke) outside deletes stroke atomically.
    await dragSectionRow('stroke', { clientX: 700, clientY: 260 })
    expect(editor.state.doc.nodes[rect.id].strokes).toHaveLength(0)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[rect.id].strokes).toHaveLength(1)

    // Dragging shadow outside deletes shadow atomically.
    await dragSectionRow('shadows', { clientX: 700, clientY: 320 })
    expect(editor.state.doc.nodes[rect.id].effects).toHaveLength(0)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[rect.id].effects).toHaveLength(1)

    // Locked layer refuses drag-out delete (grip removed / guarded).
    await act(async () => {
      editor.updateProperties([rect.id], target => { target.locked = true }, '锁定')
    })
    expect(document.querySelector('[data-property-section="fill"] .sketch-style-grip')).toBeNull()
    expect(document.querySelector('[data-property-section="shadows"] .sketch-style-grip')).toBeNull()
  })
})

describe('I.4 Sketch Color Picker "Frequently Used Colors"', () => {
  test('collectFrequentDocumentColors counts fills, strokes, gradient stops, and shadows sorted by frequency', () => {
    const doc = blank('Frequent Colors')
    const r1 = node('rectangle', 0, 0, 40, 40)
    r1.fills = [paint('#112233')]
    r1.strokes = [stroke('#ff0000', 1)]
    r1.effects = [{ ...effect('shadow'), color: '#ff0000' }]
    const r2 = node('rectangle', 50, 0, 40, 40)
    r2.fills = [paint('#ff0000'), paint('#00aa00')]
    const r3 = node('rectangle', 100, 0, 40, 40)
    r3.fills = [paint('#00aa00')]
    const hidden = node('rectangle', 150, 0, 40, 40)
    hidden.visible = false
    hidden.fills = [paint('#abcdef')]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2, [r3.id]: r3, [hidden.id]: hidden }
    doc.pages[0].children = [r1.id, r2.id, r3.id, hidden.id]

    const frequent = collectFrequentDocumentColors(doc)
    expect(frequent).toEqual([
      { color: '#FF0000', count: 3 },
      { color: '#00AA00', count: 2 },
      { color: '#112233', count: 1 },
    ])
  })

  test('ColorPickerPopover renders localized Frequently Used Colors bar in Sketch mode and applies clicked swatch', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Picker Frequent')
    const r1 = node('rectangle', 0, 0, 40, 40); r1.fills = [paint('#3366ff')]
    const r2 = node('rectangle', 50, 0, 40, 40); r2.fills = [paint('#3366ff')]
    const r3 = node('rectangle', 100, 0, 40, 40); r3.fills = [paint('#ff5500')]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2, [r3.id]: r3 }
    doc.pages[0].children = [r1.id, r2.id, r3.id]
    const editor = makeEditor(doc)
    editor.select([r3.id])
    const triggerEl = document.createElement('button')
    document.body.append(triggerEl)
    const target = {
      kind: 'solid-fill' as const,
      nodeId: r3.id,
      fillId: editor.authoredDocument.nodes[r3.id].fills[0].id,
      fillIndex: 0,
    }
    const session = ColorEditSession.open(editor, target)
    expect(session).not.toBeNull()
    if (!session) return

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <ColorPickerPopover session={session} trigger={{ current: triggerEl }} onClose={() => {}} />
        </PendingEditContext.Provider>,
      )
    })

    const grid = document.querySelector<HTMLElement>('[data-testid="frequent-colors-grid"]')
    expect(grid).not.toBeNull()
    expect(grid?.querySelector('.property-color-swatch-title')?.textContent).toBe('常用颜色')
    const buttons = [...(grid?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    expect(buttons.map(btn => [btn.dataset.frequentColor, btn.dataset.usageCount])).toEqual([
      ['#3366FF', '2'],
      ['#FF5500', '1'],
    ])

    await act(async () => { buttons[0]?.click() })
    expect(editor.state.doc.nodes[r3.id].fills[0].color).toBe('#3366ff')

    // Switch to English locale and verify localized label.
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(document.querySelector('[data-testid="frequent-colors-grid"] .property-color-swatch-title')?.textContent)
      .toBe('Frequently Used Colors')
    await act(async () => { session.dispose() })
    triggerEl.remove()
  })
})

describe('I.5 Sketch 2025.3+ Copenhagen floating rounded translucent panels CSS', () => {
  test('sketch-workspace.css defines light/dark Copenhagen translucent glass tokens, radius, backdrop-filter, and reduced-transparency fallback', () => {
    const css = readFileSync(new FileURL('./sketch-workspace.css', import.meta.url), 'utf8')
    expect(css).toContain('--sketch-copenhagen-radius: 12px;')
    expect(css).toContain('--sketch-copenhagen-surface: rgb(255 255 255 / 84%);')
    expect(css).toContain('--sketch-copenhagen-surface: rgb(28 28 31 / 82%);')
    expect(css).toContain('--sketch-copenhagen-backdrop: blur(20px) saturate(1.4);')
    expect(css).toContain('.adaptive-layers-shell > .layers-panel')
    expect(css).toContain('.properties-workspace > :is(.properties-content:not(:has(> .sketch-prototype-popup)), .sketch-floating-design-inspector)')
    expect(css).toContain('@media (prefers-reduced-transparency: reduce)')
  })
})

describe('II.1 Figma variant Property=Value bidirectional sync', () => {
  test('variant-names parses, formats, and bidirectionally syncs layer name and component.variants', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    expect(parseVariantName('Size=Small, State=Default')).toEqual({ Size: 'Small', State: 'Default' })
    expect(formatVariantName({ Size: 'Large', State: 'Hover' })).toBe('Size=Large, State=Hover')

    const doc = blank('Variant Bidirectional')
    const set = node('frame', 0, 0, 320, 140)
    set.name = 'Button'
    set.componentSet = true
    const v1 = node('frame', 10, 10, 100, 40)
    v1.name = 'Size=Small, State=Default'
    v1.component = { variants: { Size: 'Small', State: 'Default' }, properties: {} }
    const v2 = node('frame', 130, 10, 100, 40)
    v2.name = 'Size=Large, State=Default'
    v2.component = { variants: { Size: 'Large', State: 'Default' }, properties: {} }
    set.children = [v1.id, v2.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [set.id]

    const editor = makeEditor(doc)

    // 1) Layers tree inline rename -> component.variants
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Layers editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    const toggle = document.querySelector<HTMLButtonElement>(`[data-testid="layer-${set.id}"] .layer-toggle`)
    if (toggle) await act(async () => { toggle.click() })
    await act(async () => { editor.select([v1.id]); editor.set({ renamingLayer: v1.id }) })
    const inlineInput = document.querySelector<HTMLInputElement>('.layer-rename input')
    expect(inlineInput).not.toBeNull()
    if (inlineInput) {
      await act(async () => {
        setInputValue(inlineInput, 'Size=Medium, State=Hover')
        inlineInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
    }
    expect(editor.state.doc.nodes[v1.id].name).toBe('Size=Medium, State=Hover')
    expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ Size: 'Medium', State: 'Hover' })

    // 2) Canvas frame title rename -> component.variants
    await act(async () => {
      commitCanvasFrameTitleRename(editor, v2.id, 'Size=Large, State=Pressed', false)
    })
    expect(editor.state.doc.nodes[v2.id].component?.variants).toEqual({ Size: 'Large', State: 'Pressed' })

    // 3) Batch rename -> component.variants
    const plan = planBatchRename(editor.state.doc, editor.state.page, [v1.id], {
      find: 'Hover',
      replace: 'Focus',
      tokenSyntax: 'figma',
    })
    await act(async () => {
      editor.change('批量重命名', draft => applyBatchRename(draft, plan))
    })
    expect(editor.state.doc.nodes[v1.id].name).toBe('Size=Medium, State=Focus')
    expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ Size: 'Medium', State: 'Focus' })

    // 4) Reverse sync via Inspector -> ComponentPanel: editing variant property value updates node.name.
    await act(async () => { editor.select([v1.id]) })
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    const stateInput = document.querySelector<HTMLInputElement>('input[aria-label="Variant value State"]')
    expect(stateInput).not.toBeNull()
    if (stateInput) {
      await act(async () => {
        stateInput.focus()
        setInputValue(stateInput, 'Disabled')
        stateInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
    }
    expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ Size: 'Medium', State: 'Disabled' })
    expect(editor.state.doc.nodes[v1.id].name).toBe('Size=Medium, State=Disabled')

    // Direct helper check for syncVariantPropertiesFromName / syncVariantNameFromProperties.
    const draft = structuredClone(editor.state.doc)
    draft.nodes[v1.id].name = 'Size=XL, State=Active'
    expect(syncVariantPropertiesFromName(draft, v1.id)).toBe(true)
    expect(draft.nodes[v1.id].component?.variants).toEqual({ Size: 'XL', State: 'Active' })
    const comp = draft.nodes[v1.id].component
    if (comp) comp.variants.State = 'Idle'
    expect(syncVariantNameFromProperties(draft, v1.id)).toBe(true)
    expect(draft.nodes[v1.id].name).toBe('Size=XL, State=Idle')
  })
})

describe('II.2 Page inline rename & focus shortcut (Cmd/Ctrl+R, F2)', () => {
  test('double-click, Cmd+R, and F2 open inline rename directly in PageList with Enter/Esc/blur and Dev Mode guard', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = makeEditor(blank('Pages Inline'))
    editor.addPage()
    const [firstPage, secondPage] = editor.state.doc.pages
    editor.switchPage(firstPage.id)
    const modalRenameSpy = vi.fn()

    await act(async () => {
      root.render(<PageList editor={editor} onRename={modalRenameSpy} defaultExpanded />)
    })

    const pageRow = (id: string) => document.querySelector<HTMLElement>(`[data-layer-drop-page="${id}"]`)
    const pageButton = (id: string) => pageRow(id)?.querySelector<HTMLButtonElement>('button.page')
    const inlineInput = () => document.querySelector<HTMLInputElement>('[data-testid="page-inline-rename-input"]')

    // Double-click opens inline input (never modal onRename).
    await act(async () => {
      pageButton(firstPage.id)?.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }))
    })
    expect(modalRenameSpy).not.toHaveBeenCalled()
    expect(inlineInput()).not.toBeNull()
    expect(inlineInput()?.value).toBe(firstPage.name)

    // Enter commits inline rename.
    await act(async () => {
      if (inlineInput()) {
        setInputValue(inlineInput() as HTMLInputElement, 'Design Home')
        inlineInput()?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      }
    })
    expect(inlineInput()).toBeNull()
    expect(editor.state.doc.pages[0].name).toBe('Design Home')

    // F2 on focused second page row enters inline rename; Escape cancels without mutating.
    await act(async () => {
      const btn = pageButton(secondPage.id)
      btn?.focus()
      btn?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }))
    })
    expect(inlineInput()?.value).toBe(secondPage.name)
    await act(async () => {
      if (inlineInput()) {
        setInputValue(inlineInput() as HTMLInputElement, 'Discarded')
        inlineInput()?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      }
    })
    expect(inlineInput()).toBeNull()
    expect(editor.state.doc.pages[1].name).toBe(secondPage.name)

    // Cmd+R on focused second page row enters inline rename; blur commits.
    await act(async () => {
      const btn = pageButton(secondPage.id)
      btn?.focus()
      btn?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'r', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(inlineInput()).not.toBeNull()
    await act(async () => {
      if (inlineInput()) {
        setInputValue(inlineInput() as HTMLInputElement, 'Specs')
        inlineInput()?.blur()
      }
    })
    expect(inlineInput()).toBeNull()
    expect(editor.state.doc.pages[1].name).toBe('Specs')

    // Undo restores previous name.
    await act(async () => { editor.undo() })
    expect(editor.state.doc.pages[1].name).toBe(secondPage.name)

    // Read-only / Dev Mode blocks F2 and double-click inline rename.
    editor.setMutationRestriction('Read-only', 'figma-dev')
    await act(async () => {
      pageButton(firstPage.id)?.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }))
      pageButton(firstPage.id)?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
    })
    expect(inlineInput()).toBeNull()
  })
})

describe('II.3 Figma batch rename $& full-match placeholder & literal $$ escape', () => {
  test('supports $& and $$ in renameTo, literal find/replace, and regex find/replace', () => {
    const doc = blank('Batch Tokens')
    const a = node('rectangle', 0, 0, 80, 40); a.name = 'Primary BTN'
    const b = node('rectangle', 0, 50, 80, 40); b.name = 'icon-42'
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const templatePlan = planBatchRename(doc, doc.pages[0].id, [a.id], {
      renameTo: '$$100 $& ($$&)',
      tokenSyntax: 'figma',
    })
    expect(templatePlan.entries[0].to).toBe('$100 Primary BTN ($&)')

    const literalPlan = planBatchRename(doc, doc.pages[0].id, [a.id], {
      find: 'btn',
      replace: '[$&] $$1',
      matchCase: false,
      tokenSyntax: 'figma',
    })
    expect(literalPlan.entries[0].to).toBe('Primary [BTN] $1')

    const regexPlan = planBatchRename(doc, doc.pages[0].id, [b.id], {
      find: '(\\w+)-(\\d+)',
      replace: '$& ($$$2 / $$1)',
      useRegex: true,
      tokenSyntax: 'figma',
    })
    expect(regexPlan.entries[0].to).toBe('icon-42 ($42 / $1)')
  })
})

describe('III.2 Export Presets Manager UI (Import/Export JSON, Duplicate, Clear Default)', () => {
  test('exposes Export JSON, Import JSON, Duplicate preset, and Clear Default Preset', async () => {
    interfacePreference.set({ locale: 'en' })
    const downloaded: Array<{ name: string; blob: Blob }> = []
    vi.spyOn(persistence, 'download').mockImplementation((name: string, blob: Blob) => {
      downloaded.push({ name, blob })
    })

    await act(async () => { root.render(<ExportPresetsManager />) })

    // Duplicate iOS preset.
    const initialCount = exportPresetsPreference.getSnapshot().length
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="duplicate-export-preset-ios"]')?.click()
    })
    expect(exportPresetsPreference.getSnapshot()).toHaveLength(initialCount + 1)
    const duplicated = exportPresetsPreference.getSnapshot().at(-1)
    expect(duplicated?.name).toBe('iOS (@1x/@2x/@3x) Copy')
    expect(duplicated?.items).toHaveLength(3)

    // Set default preset, then Clear Default without wiping custom presets.
    expect(document.querySelector('[data-testid="clear-default-export-preset"]')).toBeNull()
    await act(async () => {
      document.querySelector<HTMLInputElement>('[data-testid="export-preset-default-ios"]')?.click()
    })
    expect(exportPresetsPreference.getDefaultPresetId()).toBe('ios')
    const clearBtn = document.querySelector<HTMLButtonElement>('[data-testid="clear-default-export-preset"]')
    expect(clearBtn).not.toBeNull()
    await act(async () => { clearBtn?.click() })
    expect(exportPresetsPreference.getDefaultPresetId()).toBeNull()
    // Custom duplicated preset is preserved!
    expect(exportPresetsPreference.getSnapshot().some(preset => preset.name === 'iOS (@1x/@2x/@3x) Copy')).toBe(true)

    // Export JSON triggers download.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="export-export-presets"]')?.click()
    })
    expect(downloaded).toHaveLength(1)
    expect(downloaded[0].name).toBe('export-presets.json')
    expect(downloaded[0].blob.type).toBe('application/json')
    const exportedText = await new Promise<string>((resolve, reject) => {
      const reader = new dom.window.FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(downloaded[0].blob)
    })
    expect(JSON.parse(exportedText)).toHaveLength(initialCount + 1)

    // Import JSON via inline panel.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="import-export-presets"]')?.click()
    })
    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="export-presets-import-input"]')
    expect(textarea).not.toBeNull()
    const payload = JSON.stringify([
      { name: 'Imported Retina', items: [{ scale: 2, suffix: '@2x', format: 'png', mode: 'suffix' }] },
    ])
    await act(async () => {
      if (textarea) setInputValue(textarea, payload)
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="confirm-import-export-presets"]')?.click()
    })
    expect(exportPresetsPreference.getSnapshot().some(preset => preset.name === 'Imported Retina')).toBe(true)
    expect(document.querySelector('[data-testid="export-presets-import-panel"]')).toBeNull()
  })
})

describe('III.3 Multi-frame PDF Export independent color profile (sRGB / Display P3)', () => {
  test('ExportFramesPdfDialog exposes sRGB / Display P3 selector and forwards colorProfile to PDF export', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const downloads: string[] = []
    vi.spyOn(persistence, 'download').mockImplementation((name: string) => { downloads.push(name) })
    const bookSpy = vi.spyOn(exportFramesPdf, 'exportFramesToPdfBook').mockResolvedValue({
      name: 'Deck.pdf',
      blob: new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' }),
      pageCount: 1,
      vectorCount: 1,
      rasterFallbackCount: 0,
    })

    const doc = blank('PDF Profile Dialog')
    const frame = node('frame', 0, 0, 200, 120)
    frame.name = 'Slide 1'
    frame.fills = [paint('#ffffff')]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)

    await act(async () => {
      root.render(<ExportFramesPdfDialog editor={editor} onClose={() => {}} />)
    })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog?.querySelectorAll('select')).toHaveLength(0)

    const trigger = dialog?.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-color-profile"]')
    expect(trigger).not.toBeNull()
    expect(trigger?.querySelector('.app-select-label')?.textContent).toBe('sRGB')

    await act(async () => { trigger?.click() })
    const p3Option = dialog?.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-color-profile-menu"] [role="option"][data-value="display-p3"]')
    expect(p3Option?.textContent).toBe('Display P3')
    await act(async () => { p3Option?.click() })
    expect(trigger?.querySelector('.app-select-label')?.textContent).toBe('Display P3')

    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')?.click()
      await Promise.resolve()
    })
    expect(bookSpy).toHaveBeenCalledTimes(1)
    expect(bookSpy.mock.calls[0][1].colorProfile).toBe('display-p3')
    expect(downloads).toEqual(['Deck.pdf'])
  })

  test('exportFramesToPdfBook passes independent Display P3 and sRGB color profiles through raster and vector paths', async () => {
    const doc = blank('PDF Color Pipeline')
    const frame = node('frame', 0, 0, 120, 80)
    frame.name = 'Artboard'
    frame.fills = [paint('#ff0000')]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const pngBlob = {
      type: 'image/png',
      arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer,
    } as unknown as Blob
    const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([
      { name: 'Artboard.png', blob: pngBlob, backend: 'cpu', width: 240, height: 160, scale: 2 },
    ])
    const pdfSpy = vi.spyOn(kernelPicking, 'kernelPdfVectorPages').mockReturnValue(new Uint8Array([37, 80, 68, 70]))

    // 1) sRGB document exported as Display P3 (vector + raster).
    await exportFramesPdf.exportFramesToPdfBook(doc, {
      frameIds: [frame.id],
      pageId: doc.pages[0].id,
      renderAsBitmaps: true,
      colorProfile: 'display-p3',
    })
    expect(rasterSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      doc.pages[0].id,
      [2],
      expect.anything(),
      { space: 'display-p3', toneMap: 'none' },
      undefined,
      'png',
    )
    expect(pdfSpy.mock.calls[0][0].colorManagement?.documentSpace).toBe('display-p3')

    // 2) Display P3 document exported as sRGB.
    const p3Doc = structuredClone(doc)
    p3Doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    await exportFramesPdf.exportFramesToPdfBook(p3Doc, {
      frameIds: [frame.id],
      pageId: p3Doc.pages[0].id,
      renderAsBitmaps: true,
      colorProfile: 'srgb',
    })
    expect(rasterSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      p3Doc.pages[0].id,
      [2],
      expect.anything(),
      { space: 'srgb', toneMap: 'clip' },
      undefined,
      'png',
    )
    expect(pdfSpy.mock.calls[1][0].colorManagement?.documentSpace).toBe('srgb')
    expect(pdfSpy.mock.calls[1][0].colorManagement?.compositingSpace).toBeUndefined()
  })
})
