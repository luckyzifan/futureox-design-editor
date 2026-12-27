import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { matchesAllAssetsShortcut } from './all-assets-shortcut'
import { appendDroppedFiles } from './append-drop-files'
import { Canvas } from './Canvas'
import { canvasDropFrame } from './canvas-drop'
import { defaultColorSettings } from './color'
import { CommandSearch } from './CommandSearch'
import { commandRecentRank, resetCommandSearchRecent } from './command-recent'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import type { DesktopBridge, DesktopPrintRequest } from './desktop'
import { Editor } from './engine'
import * as exportApi from './export'
import { collectExportablePdfFrames, sortExportablePdfFrames } from './export-frames-pdf'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { createExportPresetsStore, EXPORT_PRESETS_STORAGE_KEY, exportPresetsPreference } from './export-presets'
import { ExportPresetsManager } from './ExportPresetsManager'
import { interfacePreference } from './interface-preference'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { blank, node, paint } from './model'
import { modalOwnsKeyboard } from './modal-keyboard'
import { PluginPanel } from './plugins/PluginPanel'
import { PrintDialog } from './PrintDialog'
import { buildPrintableHtmlDocument, DEFAULT_PAGE_SETUP } from './print-setup'
import { sketchCanvasEscapeClearsSelection } from './selection-hierarchy'
import { applyShortcutOverride, reservedShortcutLabel, resetAllShortcutOverrides, shortcutConflictCommand } from './shortcut-customization'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function setInput(input: HTMLInputElement, value: string) {
  return act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    input.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true }))
  })
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'Document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Node', 'Element',
    'Event', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'StorageEvent', 'localStorage', 'FileReader',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => window.clearTimeout(id),
  })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
    attachEvent: { configurable: true, value: () => {} },
    detachEvent: { configurable: true, value: () => {} },
  })
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  exportPresetsPreference.reset()
  resetAllShortcutOverrides()
  resetCommandSearchRecent()
  closeCommandSearch()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  closeCommandSearch()
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  resetAllShortcutOverrides()
  resetCommandSearchRecent()
  exportPresetsPreference.reset()
  shortcutPreference.reset()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#5064 Print, Multi-page PDF, Settings, Export Presets, PluginPanel, Canvas Drop', () => {
  test('#5064.1 Actual Size (100%) divides 2x rasterized print dimensions by scale to emit true 105.83x79.38mm', async () => {
    const actualSetup = {
      ...DEFAULT_PAGE_SETUP,
      marginsMm: { ...DEFAULT_PAGE_SETUP.marginsMm },
      scaleMode: 'actual' as const,
      scalePercent: 100,
    }
    // Direct buildPrintableHtmlDocument with explicit scale=2
    const htmlWithScale = buildPrintableHtmlDocument(
      [{ id: 'f1', title: 'Artboard', pageName: 'Page 1', dataUrl: 'data:image/png;base64,AA==', width: 800, height: 600, scale: 2 }],
      actualSetup,
      'Actual Size Doc',
    )
    expect(htmlWithScale).toContain('width:105.83mm;height:79.38mm;')
    expect(htmlWithScale).not.toContain('width:211.67mm')

    // End-to-end PrintDialog with 400x300 frame exported at default 2x -> 800x600 asset
    const doc = blank('Actual print')
    const frame = node('frame', 0, 0, 400, 300)
    frame.name = 'Card'
    frame.fills = [paint('#ff0000')]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = track(new Editor(doc))

    const exportSessionSpy = vi.spyOn(exportApi, 'createExportSession').mockReturnValue({
      exportImage: vi.fn(async (_pageId, _format, scale) => ({
        name: 'Card.png',
        blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
        width: Math.round(400 * scale),
        height: Math.round(300 * scale),
        scale,
      })),
      exportPdfVector: vi.fn(),
      exportRasterBatch: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ReturnType<typeof exportApi.createExportSession>)
    const requests: DesktopPrintRequest[] = []
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: {
        version: 1,
        printDocument: vi.fn(async (req: DesktopPrintRequest) => {
          requests.push(req)
          return { status: 'ok' as const, displayName: 'Actual.pdf' }
        }),
        setProgressBar: async () => ({ status: 'ok' as const }),
      },
    })

    await act(async () => {
      root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} />)
    })
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(1))

    // Switch scale mode to Actual Size (100%)
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-scale"]')?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-scale-menu"] [data-value="actual"]')?.click() })

    const pdfBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '存储为 PDF…')
    expect(pdfBtn).toBeDefined()
    await act(async () => { pdfBtn?.click() })
    await vi.waitFor(() => expect(requests).toHaveLength(1))

    expect(requests[0].scaleFactor).toBe(100)
    expect(requests[0].html).toContain('width:105.83mm;height:79.38mm;')
    expect(requests[0].html).not.toContain('width:211.67mm')
    expect(exportSessionSpy).toHaveBeenCalled()
  })

  test('#5064.2 Multi-page PDF matches top-to-bottom Layers order, preserves page order on reverse, excludes componentSet, and scrolls .dialog-body', async () => {
    const doc = blank('Multi-page PDF')
    const p1Bottom = node('frame', 0, 0, 200, 150); p1Bottom.name = 'P1-BottomLayer'
    const p1Top = node('frame', 240, 0, 200, 150); p1Top.name = 'P1-TopLayer'
    const compSet = node('frame', 480, 0, 200, 150); compSet.name = 'ButtonComponentSet'; compSet.componentSet = true
    const variant = node('frame', 10, 10, 80, 40); variant.name = 'State=Default'; variant.component = { variants: { State: 'Default' }, properties: {} }
    compSet.children = [variant.id]

    const p2Id = 'page-2-id'
    const p2Bottom = node('frame', 0, 0, 200, 150); p2Bottom.name = 'P2-Bottom'
    const p2Top = node('frame', 240, 0, 200, 150); p2Top.name = 'P2-Top'
    doc.pages[0].name = 'Page 1'
    doc.pages[0].children = [p1Bottom.id, p1Top.id, compSet.id]
    doc.pages.push({ id: p2Id, name: 'Page 2', children: [p2Bottom.id, p2Top.id], background: '#ffffff' })
    doc.nodes = Object.fromEntries([p1Bottom, p1Top, compSet, variant, p2Bottom, p2Top].map(n => [n.id, n]))

    // Layers panel shows [ButtonComponentSet, P1-TopLayer, P1-BottomLayer]; componentSet must be excluded.
    const page1LayerOrder = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, order: 'layer-order' })
    expect(page1LayerOrder.map(f => f.name)).toEqual(['P1-TopLayer', 'P1-BottomLayer'])

    // All-pages layer-order vs reverse-layer-order: Page 1 MUST stay before Page 2 in both.
    const allLayerOrder = collectExportablePdfFrames(doc, { order: 'layer-order' })
    expect(allLayerOrder.map(f => f.name)).toEqual(['P1-TopLayer', 'P1-BottomLayer', 'P2-Top', 'P2-Bottom'])
    const allReverse = sortExportablePdfFrames(allLayerOrder, 'reverse-layer-order')
    expect(allReverse.map(f => f.name)).toEqual(['P1-BottomLayer', 'P1-TopLayer', 'P2-Bottom', 'P2-Top'])

    // Drag-reorder auto-scrolls the real scrollable container (.dialog-body) when .pdf-frames-list is overflow-y: visible.
    const editor = track(new Editor(doc))
    await act(async () => { root.render(<ExportFramesPdfDialog editor={editor} onClose={() => {}} />) })
    const dialogBody = document.querySelector<HTMLElement>('.export-frames-pdf-dialog .dialog-body')
    const list = document.querySelector<HTMLElement>('.export-frames-pdf-dialog .pdf-frames-list')
    const handle = document.querySelector<HTMLButtonElement>('[data-testid="pdf-frame-reorder"]')
    expect(dialogBody && list && handle).toBeTruthy()
    Object.defineProperties(dialogBody, {
      scrollHeight: { configurable: true, value: 900 },
      clientHeight: { configurable: true, value: 300 },
    })
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 600 },
      clientHeight: { configurable: true, value: 600 },
    })
    dialogBody!.scrollTop = 40
    vi.spyOn(dialogBody!, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 100, right: 500, bottom: 400, width: 400, height: 300, x: 100, y: 100, toJSON() {},
    })
    const originalStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
      if (el === dialogBody) return { overflowY: 'auto' } as CSSStyleDeclaration
      if (el === list) return { overflowY: 'visible' } as CSSStyleDeclaration
      return originalStyle(el)
    })

    const dispatchPointer = (target: Element, type: string, clientX: number, clientY: number) => {
      const ev = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
      Object.defineProperties(ev, { pointerId: { value: 3 }, isPrimary: { value: true } })
      target.dispatchEvent(ev)
    }
    await act(async () => { dispatchPointer(handle!, 'pointerdown', 200, 150) })
    await act(async () => { dispatchPointer(list!, 'pointermove', 200, 395) })
    expect(dialogBody!.scrollTop).toBe(52)
    await act(async () => { dispatchPointer(list!, 'pointermove', 200, 105) })
    expect(dialogBody!.scrollTop).toBe(40)
    await act(async () => { dispatchPointer(list!, 'pointerup', 200, 200) })
  })

  test('#5064.3 Shortcuts detect Mod+Shift+E conflict, localize reserved command IDs, and honor user overrides over capture ⇧⌘E', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const ctx = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }
    expect(shortcutConflictCommand('Mod+S', 'group', ctx)).toBe('save-document')
    expect(shortcutConflictCommand('Mod+Shift+E', 'group', ctx)).toBe('export-all-assets')
    expect(reservedShortcutLabel('save-document', 'zh-CN')).toBe('保存文档')
    expect(reservedShortcutLabel('export-all-assets', 'zh-CN')).toBe('导出全部资源')
    expect(reservedShortcutLabel('save-document', 'en')).toBe('Save document')

    await act(async () => { root.render(<KeyboardProfileSettings />) })
    const groupEdit = document.querySelector<HTMLButtonElement>('[data-testid="shortcut-edit-group"]')
    expect(groupEdit).not.toBeNull()
    await act(async () => { groupEdit?.click() })
    await act(async () => {
      groupEdit?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', code: 'KeyS', metaKey: true, bubbles: true, cancelable: true }))
    })
    const saveAlert = document.querySelector<HTMLElement>('[data-shortcut-command="group"] [role="alert"]')
    expect(saveAlert?.textContent).toContain('保存文档')
    expect(saveAlert?.textContent).not.toContain('save-document')

    await act(async () => {
      groupEdit?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', code: 'KeyE', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    })
    const exportAlert = document.querySelector<HTMLElement>('[data-shortcut-command="group"] [role="alert"]')
    expect(exportAlert?.textContent).toContain('导出全部资源')
    expect(exportAlert?.textContent).not.toContain('export-all-assets')

    // Capture-phase ⇧⌘E yields if a user override explicitly binds Mod+Shift+E.
    const event = { key: 'E', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, repeat: false, isComposing: false }
    expect(matchesAllAssetsShortcut(event, 'mac', {})).toBe(true)
    expect(matchesAllAssetsShortcut(event, 'mac', { group: 'Mod+Shift+E' })).toBe(false)
    expect(applyShortcutOverride('group', 'Mod+Shift+E', ctx)).toEqual({ ok: false, reason: 'conflict', command: 'export-all-assets' })
  })

  test('#5064.4 ExportPresetsManager rejects -5 scale, localizes validation errors, and empty saved preset list stays empty across reload', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    await act(async () => { root.render(<ExportPresetsManager />) })

    // Open creator
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="create-export-preset"]')?.click() })
    const saveBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="save-export-preset"]')
    const statusText = () => document.querySelector<HTMLElement>('[data-testid="export-presets-manager"] [role="status"]')?.textContent ?? ''

    // 1. Empty name -> localized Chinese error (no raw English TypeError)
    await act(async () => { saveBtn()?.click() })
    expect(statusText()).toContain('预设名称')
    expect(statusText()).not.toMatch(/Preset name/i)

    // 2. Invalid suffix -> localized Chinese error (no raw English TypeError)
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="导出预设名称"]')!
    const suffixInput = document.querySelector<HTMLInputElement>('input[aria-label="规则后缀 1"]')!
    await setInput(nameInput, '测试预设')
    await setInput(suffixInput, 'bad*')
    await act(async () => { saveBtn()?.click() })
    expect(statusText()).toContain('后缀')
    expect(statusText()).not.toMatch(/Preset suffix/i)

    // 3. Invalid scale (-5) without blur -> rejected cleanly, never saved as 1x
    await setInput(suffixInput, '@neg')
    const scaleInput = document.querySelector<HTMLInputElement>('input[aria-label="规则倍率 1"]')!
    await setInput(scaleInput, '-5')
    const countBefore = exportPresetsPreference.getSnapshot().length
    await act(async () => { saveBtn()?.click() })
    expect(statusText()).toContain('倍率')
    expect(statusText()).not.toMatch(/Preset scale/i)
    expect(exportPresetsPreference.getSnapshot().length).toBe(countBefore)
    expect(document.querySelector('[data-testid="export-preset-editor"]')).not.toBeNull()

    // 4. Deleting all presets persists [] and does NOT resurrect 3 default presets on reload
    const backing = new Map<string, string>()
    const fakeStorage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => { backing.set(key, value) },
      removeItem: (key: string) => { backing.delete(key) },
    }
    const store1 = createExportPresetsStore(() => fakeStorage)
    expect(store1.getSnapshot()).toHaveLength(3)
    for (const preset of [...store1.getSnapshot()]) store1.deletePreset(preset.id)
    expect(store1.getSnapshot()).toHaveLength(0)
    expect(backing.get(EXPORT_PRESETS_STORAGE_KEY)).toBe('[]')

    const reloadedStore = createExportPresetsStore(() => fakeStorage)
    expect(reloadedStore.getSnapshot()).toHaveLength(0)
    reloadedStore.reset()
    expect(reloadedStore.getSnapshot()).toHaveLength(3)
  })

  test('#5064.5 Modeless PluginPanel does not set aria-modal="true" so canvas shortcuts R / Cmd+D / Backspace still work', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    shortcutPreference.setMode('follow-layout')
    const doc = blank('Plugin shortcuts')
    const rect = node('rectangle', 40, 40, 100, 80)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])
    const desktop = { plugins: { list: async () => ({ status: 'ok' as const, plugins: [] }) } } as unknown as DesktopBridge

    await act(async () => {
      root.render(
        <>
          <Canvas editor={editor} />
          <PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />
        </>,
      )
    })
    const panel = document.querySelector<HTMLElement>('.plugin-panel')
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
    expect(panel?.getAttribute('aria-modal')).toBe('false')
    expect(document.querySelector('[aria-modal="true"]')).toBeNull()
    expect(modalOwnsKeyboard(panel?.querySelector('button') ?? null)).toBe(true)
    expect(modalOwnsKeyboard(canvas)).toBe(false)

    // Focus canvas while PluginPanel stays open: R, Cmd+D, Backspace must work!
    canvas?.focus()
    await act(async () => {
      canvas?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('rectangle')

    await act(async () => {
      canvas?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'v', code: 'KeyV', bubbles: true, cancelable: true }))
      canvas?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'd', code: 'KeyD', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.pages[0].children).toHaveLength(2)

    await act(async () => {
      canvas?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
  })

  test('#5064.6 Canvas drop imports .svg onto Display P3 documents and skips componentSet when dropping .png onto empty space', async () => {
    // 1. Drop .svg onto non-empty Display P3 document
    const p3Doc = blank('Display P3 Doc')
    p3Doc.schemaVersion = 3
    p3Doc.rasterProfile = 'figma'
    p3Doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    const existing = node('rectangle', 0, 0, 100, 100)
    existing.fills = [paint('color(display-p3 0.2 0.4 0.8)')]
    p3Doc.nodes[existing.id] = existing
    p3Doc.pages[0].children = [existing.id]
    const p3Editor = track(new Editor(p3Doc))
    const beforeP3 = p3Editor.state.doc

    const svgFile = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#ff0000"/></svg>'],
      'badge.svg',
      { type: 'image/svg+xml' },
    )
    const svgResult = await appendDroppedFiles(p3Editor, [svgFile], { x: 200, y: 80 })
    expect(svgResult.status).toBe('committed')
    expect(p3Editor.state.doc.colorManagement?.documentSpace).toBe('display-p3')
    expect(p3Editor.state.doc.pages[0].children).toHaveLength(2)
    const importedRect = Object.values(p3Editor.state.doc.nodes).find(n => n.id !== existing.id && n.kind === 'rectangle')
    expect(importedRect?.fills[0]?.color).toMatch(/^color\(display-p3 /)
    p3Editor.undo()
    expect(p3Editor.state.doc).toEqual(beforeP3)

    // 2. Drop .png onto empty space inside a componentSet -> skips componentSet, falls back to page (no invalid_document)
    const setDoc = blank('ComponentSet drop')
    setDoc.schemaVersion = 4
    const compSet = node('frame', 0, 0, 300, 200)
    compSet.name = 'ButtonComponentSet'
    compSet.componentSet = true
    const variant = node('frame', 16, 16, 80, 40)
    variant.name = 'State=Default'
    variant.component = { variants: { State: 'Default' }, properties: {} }
    compSet.children = [variant.id]
    setDoc.nodes = { [compSet.id]: compSet, [variant.id]: variant }
    setDoc.pages[0].children = [compSet.id]
    const setEditor = track(new Editor(setDoc))

    // Empty area inside compSet (220, 140) is NOT inside variant (16..96, 16..56)
    expect(canvasDropFrame(setEditor.state.doc, setEditor.state.page, [], { x: 220, y: 140 }, true)).toBeUndefined()
    // Dropping directly onto the variant frame itself still targets the variant
    expect(canvasDropFrame(setEditor.state.doc, setEditor.state.page, [], { x: 40, y: 30 }, true)).toBe(variant.id)

    const pngResult = await appendDroppedFiles(
      setEditor,
      [new File(['x'], 'photo.png', { type: 'image/png' })],
      { x: 220, y: 140 },
      async () => ({ uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', width: 40, height: 30 }),
    )
    expect(pngResult.status).toBe('committed')
    expect(setEditor.state.doc.nodes[compSet.id].children).toEqual([variant.id])
    expect(setEditor.state.doc.pages[0].children).toHaveLength(2)
  })
})

describe('#5047 Sketch 2026.4.2 Escape parity on single child in top-level plain group', () => {
  test('Escape with canvas focus clears selection for a single child in a top-level plain group while preserving Shift+Enter, multi-container #1733, nested groups, frames, and cancelOnly', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    shortcutPreference.setMode('follow-layout')

    const doc = blank('Sketch Escape')
    const topGroup = node('group', 10, 10, 200, 100); topGroup.name = 'TopGroup'
    const c1 = node('rectangle', 0, 0, 60, 40); c1.name = 'C1'
    const c2 = node('rectangle', 80, 0, 60, 40); c2.name = 'C2'
    topGroup.children = [c1.id, c2.id]

    const frame = node('frame', 300, 10, 200, 150); frame.name = 'Artboard'
    const nestedGroup = node('group', 10, 10, 120, 80); nestedGroup.name = 'NestedGroup'
    const nestedChild = node('rectangle', 5, 5, 40, 30); nestedChild.name = 'NestedChild'
    nestedGroup.children = [nestedChild.id]
    const directFrameChild = node('rectangle', 140, 10, 40, 30); directFrameChild.name = 'DirectChild'
    frame.children = [nestedGroup.id, directFrameChild.id]

    doc.nodes = Object.fromEntries([topGroup, c1, c2, frame, nestedGroup, nestedChild, directFrameChild].map(n => [n.id, n]))
    doc.pages[0].children = [topGroup.id, frame.id]

    // Helper predicate unit checks
    expect(sketchCanvasEscapeClearsSelection(doc, doc.pages[0].id, [c1.id])).toBe(true)
    expect(sketchCanvasEscapeClearsSelection(doc, doc.pages[0].id, [c1.id, c2.id])).toBe(false)
    expect(sketchCanvasEscapeClearsSelection(doc, doc.pages[0].id, [c1.id, directFrameChild.id])).toBe(false)
    expect(sketchCanvasEscapeClearsSelection(doc, doc.pages[0].id, [nestedChild.id])).toBe(false)
    expect(sketchCanvasEscapeClearsSelection(doc, doc.pages[0].id, [directFrameChild.id])).toBe(false)

    const editor = track(new Editor(doc))
    await act(async () => { root.render(<Canvas editor={editor} />) })
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvas.focus()

    // 1. Single child inside top-level plain group -> Escape clears selection
    await act(async () => { editor.select([c1.id]) })
    await act(async () => {
      canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.selection).toEqual([])

    // 2. Shift+Enter on same single child still selects parent group
    await act(async () => { editor.select([c1.id]) })
    await act(async () => {
      canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(editor.state.selection).toEqual([topGroup.id])

    // 3. Cross-container multi-selection (#1733) -> Escape selects both parent containers
    await act(async () => { editor.select([c1.id, directFrameChild.id]) })
    await act(async () => {
      canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect([...editor.state.selection].sort()).toEqual([topGroup.id, frame.id].sort())

    // 4. Single child inside a nested plain group -> Escape selects nested parent group
    await act(async () => { editor.select([nestedChild.id]) })
    await act(async () => {
      canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.selection).toEqual([nestedGroup.id])

    // 5. Single child inside a top-level frame -> Escape selects parent frame
    await act(async () => { editor.select([directFrameChild.id]) })
    await act(async () => {
      canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.selection).toEqual([frame.id])

    // 6. Active tool Escape cancels tool without clearing selection
    await act(async () => {
      editor.select([c1.id])
      editor.set({ tool: 'rectangle' })
    })
    await act(async () => {
      canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.selection).toEqual([c1.id])
  })
})

describe('#5051 & #5052 Command Search go-to-main-component and detach-text-on-path', () => {
  test('#5051 go-to-main-component navigates in Sketch and Figma for valid local instances and stays disabled/unrecorded otherwise', async () => {
    for (const uiMode of ['sketch', 'figma'] as const) {
      resetCommandSearchRecent()
      interfacePreference.set({ locale: 'zh-CN', uiMode })
      const context = {
        profile: uiMode === 'sketch' ? ('sketch-like' as const) : ('figma-like' as const),
        platform: 'mac' as const,
        desktop: true,
        uiMode,
      }
      const doc = blank(`Go to main ${uiMode}`)
      const rect = node('rectangle', 20, 20, 80, 40)
      rect.fills = [paint('#0d99ff')]
      doc.nodes = { [rect.id]: rect }
      doc.pages[0].children = [rect.id]
      const editor = track(new Editor(doc))
      editor.select([rect.id])
      editor.createComponent()
      const mainId = editor.state.selection[0]
      editor.insertComponent(mainId)
      const instanceId = editor.state.selection[0]
      const plain = node('rectangle', 360, 20, 50, 50)
      editor.change('add plain', draft => {
        draft.nodes[plain.id] = plain
        draft.pages[0].children.push(plain.id)
      })

      const findRow = (targetEditor: Editor = editor) =>
        commandSearchEntries(targetEditor, context, 'zh-CN').find(e => e.id === 'go-to-main-component')!

      // Empty selection -> disabled, not recorded
      editor.clearSelection()
      expect(findRow().disabled).toBe(true)
      await runCommandSearch(editor, { ...findRow(), disabled: false }, context)
      expect(commandRecentRank('go-to-main-component')).toBe(Number.MAX_SAFE_INTEGER)

      // Non-instance (plain rectangle & main component itself) -> disabled, not recorded
      editor.select([plain.id])
      expect(findRow().disabled).toBe(true)
      await runCommandSearch(editor, { ...findRow(), disabled: false }, context)
      expect(commandRecentRank('go-to-main-component')).toBe(Number.MAX_SAFE_INTEGER)

      editor.select([mainId])
      expect(findRow().disabled).toBe(true)
      await runCommandSearch(editor, { ...findRow(), disabled: false }, context)
      expect(commandRecentRank('go-to-main-component')).toBe(Number.MAX_SAFE_INTEGER)

      // Instance whose main component node is missing -> disabled, not recorded
      const brokenDoc = structuredClone(editor.state.doc)
      delete brokenDoc.nodes[mainId]
      brokenDoc.pages[0].children = brokenDoc.pages[0].children.filter(id => id !== mainId)
      const brokenEditor = Object.create(editor, {
        state: { get: () => ({ ...editor.state, doc: brokenDoc, selection: [instanceId] }) },
      }) as Editor
      expect(findRow(brokenEditor).disabled).toBe(true)
      await runCommandSearch(brokenEditor, { ...findRow(brokenEditor), disabled: false }, context)
      expect(commandRecentRank('go-to-main-component')).toBe(Number.MAX_SAFE_INTEGER)

      // Valid local instance via mounted CommandSearch -> enabled, navigates to mainId, records recent
      editor.select([instanceId])
      const validRow = findRow()
      expect(validRow.disabled).toBe(false)
      await act(async () => {
        requestCommandSearch()
        root.render(<CommandSearch editor={editor} />)
      })
      const searchInput = document.querySelector<HTMLInputElement>('.command-search-dialog input')!
      await setInput(searchInput, '前往主组件')
      const goToOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
        .find(el => el.textContent?.includes('前往主组件'))
      expect(goToOption).toBeDefined()
      expect(goToOption?.getAttribute('aria-disabled')).not.toBe('true')
      await act(async () => { goToOption?.click() })
      expect(editor.state.selection).toEqual([mainId])
      expect(commandRecentRank('go-to-main-component')).toBe(0)
    }
  })

  test('#5052 detach-text-on-path is gated in both Figma and Sketch, never records invalid clicks, and detaches with single-step undo', async () => {
    for (const uiMode of ['figma', 'sketch'] as const) {
      resetCommandSearchRecent()
      interfacePreference.set({ locale: 'zh-CN', uiMode })
      const context = {
        profile: uiMode === 'sketch' ? ('sketch-like' as const) : ('figma-like' as const),
        platform: 'mac' as const,
        desktop: true,
        uiMode,
      }
      const doc = blank(`Detach text path ${uiMode}`)
      const rect = node('rectangle', 0, 0, 100, 60)
      const plainText = node('text', 120, 0, 100, 30); plainText.text = 'Plain'
      const pathText = node('text', 240, 0, 160, 40)
      pathText.text = 'On Path'
      pathText.textPath = {
        network: {
          vertices: [{ id: 'v0', x: 0, y: 20 }, { id: 'v1', x: 160, y: 20 }],
          edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
          fillRule: 'nonzero',
        },
        offset: 0,
        normal: 0,
        reverse: false,
      }
      doc.schemaVersion = 10
      doc.nodes = { [rect.id]: rect, [plainText.id]: plainText, [pathText.id]: pathText }
      doc.pages[0].children = [rect.id, plainText.id, pathText.id]
      const editor = track(new Editor(doc))

      // Verify via mounted CommandSearch on empty selection: disabled row does not close panel or record recent
      editor.clearSelection()
      await act(async () => {
        requestCommandSearch()
        root.render(<CommandSearch editor={editor} />)
      })
      const input = document.querySelector<HTMLInputElement>('.command-search-dialog input')!
      await setInput(input, '从路径移除文本')
      const option = document.querySelector<HTMLButtonElement>('[role="option"]')
      expect(option?.textContent).toContain('从路径移除文本')
      expect(option?.getAttribute('aria-disabled')).toBe('true')
      await act(async () => { option?.click() })
      expect(document.querySelector('.command-search-dialog')).not.toBeNull()
      expect(commandRecentRank('detach-text-on-path')).toBe(Number.MAX_SAFE_INTEGER)
      await act(async () => { closeCommandSearch() })

      const findRow = () => filterCommandSearch(commandSearchEntries(editor, context, 'zh-CN'), '从路径移除文本')
        .find(e => e.id === 'detach-text-on-path')!

      // Plain shape -> disabled, not recorded
      editor.select([rect.id])
      expect(findRow().disabled).toBe(true)
      await runCommandSearch(editor, { ...findRow(), disabled: false }, context)
      expect(commandRecentRank('detach-text-on-path')).toBe(Number.MAX_SAFE_INTEGER)

      // Plain text -> disabled, not recorded
      editor.select([plainText.id])
      expect(findRow().disabled).toBe(true)
      await runCommandSearch(editor, { ...findRow(), disabled: false }, context)
      expect(commandRecentRank('detach-text-on-path')).toBe(Number.MAX_SAFE_INTEGER)

      // Valid text-on-path -> enabled, detaches path, records recent, single-step undo restores textPath
      editor.select([pathText.id])
      const validRow = findRow()
      expect(validRow.disabled).toBe(false)
      const before = editor.state.doc
      await runCommandSearch(editor, validRow, context)
      expect(editor.state.doc.nodes[pathText.id].textPath).toBeUndefined()
      expect(commandRecentRank('detach-text-on-path')).toBe(0)
      editor.undo()
      expect(editor.state.doc).toEqual(before)
      expect(editor.state.doc.nodes[pathText.id].textPath).toBeDefined()
    }
  })
})
