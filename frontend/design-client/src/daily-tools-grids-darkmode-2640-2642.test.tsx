// Regression tests for #2640, #2641, #2642, and #2643 (renderer side).
// Exercises real Editor, WASM kernel, React/DOM dialogs, and mounted Canvas events.
// jsdom is not evidence of real GPU rendering or native OS window chrome.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BatchRenameDialog } from './BatchRenameDialog'
import { planBatchRename } from './batch-rename'
import { closeBatchRename } from './batch-rename-session'
import { Canvas } from './Canvas'
import {
  acceptCanvasColor,
  isCanvasColorSampleTarget,
  pickSelectionColor,
  requestCanvasColor,
  useCanvasColorPicker,
} from './canvas-color-picker'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { CommandSearch } from './CommandSearch'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { rememberedPaintChannel, rememberPaintChannel } from './eyedropper-target'
import { FramePresetPanel } from './FramePresetPanel'
import { layoutGridRectangles } from './grid-overlay'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { blank, defaultLayoutGrid, node, paint, stroke } from './model'
import { PendingEditContext } from './pending-edit-context'
import { RepeatPanel } from './RepeatPanel'
import { requestRotateCopies } from './sketch-rotate-copies'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'
import { initialSketchGrids, requestSketchGridDialog, setSketchGridDefault, sketchGridDefaults } from './sketch-canvas-grids'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) {
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  }
  return initial
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Test')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInputValue(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
  element.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  element.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  if (!dom.window.PointerEvent) {
    class PolyfillPointerEvent extends dom.window.MouseEvent {
      pointerId: number
      pointerType: string
      isPrimary: boolean
      constructor(type: string, init: any = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.pointerType = init.pointerType ?? 'mouse'
        this.isPrimary = init.isPrimary ?? true
      }
    }
    vi.stubGlobal('PointerEvent', PolyfillPointerEvent)
  } else {
    vi.stubGlobal('PointerEvent', dom.window.PointerEvent)
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    const id = setTimeout(() => fn(performance.now()), 0)
    return id as unknown as number
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', sketchAppearance: 'light' })
  setSketchGridDefault('square', initialSketchGrids.square)
})

afterEach(async () => {
  await act(async () => root.unmount())
  closeCommandSearch()
  for (const editor of editors.splice(0)) {
    closeBatchRename(editor)
    editor.dispose()
  }
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', sketchAppearance: 'light' })
  setSketchGridDefault('square', initialSketchGrids.square)
  vi.restoreAllMocks()
  dom.window.close()
  vi.unstubAllGlobals()
})

describe('#2640: Batch Rename, Eyedropper, and Zoom Tool', () => {
  test('Batch Rename: clicking Current Name never doubles names, localizes Number buttons, and expands Sketch/Figma tokens in Find/Replace without regex double-matching', async () => {
    const doc = blank('Rename 2640')
    const icon = node('rectangle', 0, 0, 24, 32); icon.name = 'Icon'
    const label = node('rectangle', 40, 0, 80, 16); label.name = 'Label'
    doc.nodes[icon.id] = icon; doc.nodes[label.id] = label
    doc.pages[0].children = [label.id, icon.id]
    const editor = makeEditor(doc)
    editor.select([icon.id, label.id])

    // 1. Regex Find: .* + Replace: Item %nn expands %nn and does NOT match twice
    const regexPlan = planBatchRename(doc, editor.state.page, [icon.id, label.id], {
      find: '.*', replace: 'Item %nn', useRegex: true,
    })
    expect(regexPlan.entries.map(e => [e.from, e.to])).toEqual([
      ['Icon', 'Item 01'],
      ['Label', 'Item 02'],
    ])

    // 2. Figma tokens $&, $n/$nn, $N/$NN, $W, $H work across renameTo and literal/regex replace
    const figmaWhole = planBatchRename(doc, editor.state.page, [icon.id, label.id], {
      renameTo: '$&_$nn/$NN_$Wx$H',
    })
    expect(figmaWhole.entries.map(e => e.to)).toEqual([
      'Icon_01/02_24x32',
      'Label_02/01_80x16',
    ])
    const figmaRegex = planBatchRename(doc, editor.state.page, [icon.id, label.id], {
      find: '.*', replace: 'Asset $nn ($Wx$H)', useRegex: true,
    })
    expect(figmaRegex.entries.map(e => e.to)).toEqual([
      'Asset 01 (24x32)',
      'Asset 02 (80x16)',
    ])
    const figmaLiteral = planBatchRename(doc, editor.state.page, [icon.id, label.id], {
      find: 'Icon', replace: '$&-$nn',
    })
    expect(figmaLiteral.entries[0].to).toBe('Icon-01')

    // 3. Mounted dialog: clicking Current Name produces Icon -> Icon (never IconIcon), and Chinese toolbar has no English "Number ↑"
    await act(async () => root.render(<BatchRenameDialog editor={editor} />))
    await act(async () => dispatchEditorCommand(editor, 'rename'))
    const toolbarButtons = [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')]
    expect(toolbarButtons.map(b => b.textContent)).not.toContain('Number ↑')
    expect(toolbarButtons.map(b => b.textContent)).not.toContain('Number ↓')
    expect(toolbarButtons.map(b => b.textContent)).toContain('升序编号 ↑')
    expect(toolbarButtons.map(b => b.textContent)).toContain('降序编号 ↓')

    const currentNameBtn = toolbarButtons.find(b => b.textContent === '当前名称')!
    await act(async () => currentNameBtn.click())
    expect([...document.querySelectorAll('.batch-rename-dialog tbody tr td:nth-child(2)')].map(td => td.textContent))
      .toEqual(['Icon', 'Label'])
  })

  test('Eyedropper: UI clicks on floating toolbar/sidebar/inspector are never swallowed or paint canvas backdrop, cross-layer stroke resets to fill, and English copy has no Chinese leak', async () => {
    const doc = blank('Eyedropper 2640')
    const layerA = node('rectangle', 10, 10, 80, 80)
    layerA.fills = [paint('#7b61ff')]
    layerA.strokes = [stroke('#111111', 2)]
    const layerB = node('rectangle', 120, 10, 80, 80)
    layerB.fills = [paint('#7b61ff')]
    layerB.strokes = [stroke('#222222', 2)]
    doc.nodes[layerA.id] = layerA; doc.nodes[layerB.id] = layerB
    doc.pages[0].children = [layerA.id, layerB.id]
    const editor = makeEditor(doc)

    // Cross-layer sticky stroke resets to fill when switching from Layer A to Layer B
    editor.select([layerA.id])
    rememberPaintChannel(editor, 'stroke')
    expect(rememberedPaintChannel(editor)).toBe('stroke')
    editor.select([layerB.id])
    expect(rememberedPaintChannel(editor)).toBe('fill')
    const pickPromise = pickSelectionColor(editor)
    acceptCanvasColor(editor, '#00cc88')
    await pickPromise
    expect(editor.state.doc.nodes[layerB.id].fills[0].color).toBe('#00cc88')
    expect(editor.state.doc.nodes[layerB.id].strokes[0].paint.color).toBe('#222222')

    // English locale: no Chinese status or notification leakage
    interfacePreference.set({ locale: 'en' })
    const enPick = pickSelectionColor(editor)
    expect(editor.state.message).toMatch(/Click (?:or drag )?canvas to sample color/)
    expect(editor.state.message).not.toMatch(/[\u4e00-\u9fff]/)
    acceptCanvasColor(editor, '#ff0055')
    await enPick
    expect(editor.state.message).toBe('Sampled #FF0055')
    interfacePreference.set({ locale: 'zh-CN' })

    // Mounted picker: clicking floating toolbar Move button or sidebar button exits eyedropper without swallowing click or painting layer
    let moveClicked = 0
    let sidebarClicked = 0
    function Harness() {
      useSyncExternalStore(editor.subscribe, editor.snapshot)
      const host = useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      return (
        <div>
          <aside className="layers-panel">
            <button type="button" data-testid="sidebar-btn" onClick={() => { sidebarClicked++ }}>Layer</button>
          </aside>
          <div ref={host} data-testid="canvas">
            <canvas data-frame-visible="true" width={100} height={100} />
            <div className="floating-toolbar">
              <button type="button" data-testid="move-tool-btn" onClick={() => { moveClicked++; editor.set({ tool: 'select' }) }}>Move</button>
            </div>
          </div>
        </div>
      )
    }

    await act(async () => root.render(<Harness />))
    const hostEl = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
    const moveBtn = document.querySelector<HTMLButtonElement>('[data-testid="move-tool-btn"]')!
    const sidebarBtn = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-btn"]')!
    const canvasSurface = hostEl.querySelector('canvas')!

    expect(isCanvasColorSampleTarget(hostEl, canvasSurface)).toBe(true)
    expect(isCanvasColorSampleTarget(hostEl, moveBtn)).toBe(false)
    expect(isCanvasColorSampleTarget(hostEl, sidebarBtn)).toBe(false)

    // Activate eyedropper and click Move tool button overlapping the canvas
    const colorBefore = editor.state.doc.nodes[layerB.id].fills[0].color
    const pending1 = requestCanvasColor(editor).catch(() => 'cancelled')
    expect(editor.state.tool).toBe('eyedropper')
    const moveDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 50, clientY: 50 })
    await act(async () => {
      moveBtn.dispatchEvent(moveDown)
      moveBtn.click()
    })
    expect(moveDown.defaultPrevented).toBe(false)
    expect(moveClicked).toBe(1)
    expect(editor.state.tool).toBe('select')
    expect(await pending1).toBe('cancelled')
    expect(editor.state.doc.nodes[layerB.id].fills[0].color).toBe(colorBefore)

    // Activate eyedropper again and click sidebar button outside canvas — no error notification
    const pending2 = requestCanvasColor(editor).catch(() => 'cancelled')
    const sidebarDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: -10, clientY: 10 })
    await act(async () => {
      sidebarBtn.dispatchEvent(sidebarDown)
      sidebarBtn.click()
    })
    expect(sidebarDown.defaultPrevented).toBe(false)
    expect(sidebarClicked).toBe(1)
    expect(editor.state.tool).toBe('select')
    expect(await pending2).toBe('cancelled')
    expect(editor.state.message).not.toContain('请在画布内取色')
  })

  test('Zoom Tool (Z): Option/Alt+drag zooms OUT cleanly (never zooming in to 1604%) and held Z returns to previous tool on release', async () => {
    const doc = blank('Zoom 2640')
    const editor = makeEditor(doc)
    await act(async () => root.render(<Canvas editor={editor} />))
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!

    // Option+drag a 50x50 box while Zoom tool is active -> zooms OUT (< 1.0)
    await act(async () => editor.set({ tool: 'zoom', view: { x: 0, y: 0, zoom: 1 } }))
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY: 200, altKey: true }))
      canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 250, clientY: 250, altKey: true }))
      canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 250, clientY: 250, altKey: true }))
    })
    expect(editor.state.view.zoom).toBeLessThan(1)

    // Spring-loaded hold Z -> click canvas -> release Z returns to previous tool ('select')
    await act(async () => editor.set({ tool: 'select', view: { x: 0, y: 0, zoom: 1 } }))
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('zoom')
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 300, clientY: 300 }))
      canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 300, clientY: 300 }))
    })
    expect(editor.state.view.zoom).toBeGreaterThan(1)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('select')
  })
})

describe('#2641: Layout Grids, Sketch Grid Settings, Rotate Copies, Slice, Command Bar, RepeatPanel', () => {
  test('Layout Grids: 400x80 navbar column grid retains full 80px height and 1440x900 uniform grid renders true squares', () => {
    const doc = blank('Grids 2641')
    const navbar = node('frame', 0, 0, 400, 80)
    navbar.layoutGrid = { ...defaultLayoutGrid(), axis: 'column', count: 12, gutter: 12, margin: 40 }
    const desktop = node('frame', 0, 120, 1440, 900)
    desktop.layoutGrid = { ...defaultLayoutGrid(), axis: 'uniform', count: 12, gutter: 16, margin: 20 }
    doc.nodes[navbar.id] = navbar
    doc.nodes[desktop.id] = desktop
    doc.pages[0].children = [navbar.id, desktop.id]

    const columnBands = layoutGridRectangles(navbar.layoutGrid, navbar.id, doc)
    expect(columnBands).toHaveLength(12)
    for (const band of columnBands) {
      expect(band.y).toBeCloseTo(0, 6)
      expect(band.height).toBeCloseTo(80, 6)
      expect(band.width).toBeGreaterThan(0)
    }

    const rowGrid = { ...defaultLayoutGrid(), axis: 'row' as const, count: 4, gutter: 8, margin: 40 }
    const rowBands = layoutGridRectangles(rowGrid, desktop.id, doc)
    expect(rowBands).toHaveLength(4)
    for (const band of rowBands) {
      expect(band.x).toBeCloseTo(0, 6)
      expect(band.width).toBeCloseTo(1440, 6)
    }

    // Uniform grid without sectionSize AND with stretch alignment both render true squares (width === height)
    for (const uniform of [
      desktop.layoutGrid,
      { ...desktop.layoutGrid, alignment: 'stretch' as const, sectionSize: 32 },
      { ...desktop.layoutGrid, alignment: 'start' as const, sectionSize: 24 },
    ]) {
      const cells = layoutGridRectangles(uniform, desktop.id, doc)
      expect(cells.length).toBeGreaterThan(0)
      for (const cell of cells) {
        expect(cell.width).toBeCloseTo(cell.height, 6)
      }
    }
  })

  test('LayoutGuidePanel: switching to uniform sets non-stretch alignment and disables stretch option', async () => {
    const doc = blank('GuidePanel 2641')
    const frame = node('frame', 0, 0, 600, 400)
    frame.layoutGrid = { ...defaultLayoutGrid(), alignment: 'stretch' }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)

    function Host() {
      useSyncExternalStore(editor.subscribe, editor.snapshot)
      return <PendingEditContext.Provider value={editor}><LayoutGuidePanel editor={editor} frame={editor.state.doc.nodes[frame.id]} ids={[frame.id]} /></PendingEditContext.Provider>
    }
    await act(async () => root.render(<Host />))
    const axisTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="网格方向"]')!
    expect(axisTrigger.classList.contains('menu-select-trigger')).toBe(true)
    await act(async () => { axisTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="网格方向"] [role="option"][data-value="uniform"]')!.click()
    })
    const updated = editor.state.doc.nodes[frame.id].layoutGrids?.[0] ?? editor.state.doc.nodes[frame.id].layoutGrid!
    expect(updated.axis).toBe('uniform')
    expect(updated.alignment).toBe('start')
    expect(updated.sectionSize).toBe(32)
    const alignTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="网格对齐"]')!
    expect(alignTrigger.classList.contains('menu-select-trigger')).toBe(true)
    await act(async () => { alignTrigger.click() })
    const stretchOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="网格对齐"] [role="option"][data-value="stretch"]')!
    expect(stretchOption.disabled).toBe(true)
  })

  test('Sketch ⌃⌘G Grid Settings: Cancel discards draft edits and Make Default persists custom values', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const editor = makeEditor(blank('GridDialog 2641'))
    editor.set({ grid: false })
    const original = editor.state.doc
    expect(sketchGridDefaults().square.blockSize).toBe(initialSketchGrids.square.blockSize)

    await act(async () => root.render(<SketchGridSettingsDialog available editor={editor} />))
    const open = async () => {
      await act(async () => expect(requestSketchGridDialog(editor, 'square')).toBe(true))
    }
    await open()

    const blockInput = () => document.querySelector<HTMLInputElement>('[role="dialog"] input[name="blockSize"]')!
    const btn = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === text)!

    await act(async () => setInputValue(blockInput(), '16'))
    expect(blockInput().value).toBe('16')
    await act(async () => btn('取消').click())
    expect(editor.state.doc).toBe(original)
    expect(editor.state.grid).toBe(false)

    await open()
    expect(blockInput().value).toBe('10')
    await act(async () => setInputValue(blockInput(), '8'))
    const saveDefaultSwitch = document.querySelector<HTMLInputElement>('[data-testid="sketch-grid-save-default"]')!
    await act(async () => saveDefaultSwitch.click())
    expect(saveDefaultSwitch.checked).toBe(true)
    // Canceling discards draft and does not persist defaults (#8167 switch semantics).
    await act(async () => btn('取消').click())
    expect(editor.state.doc).toBe(original)
    expect(sketchGridDefaults().square.blockSize).toBe(10)

    await open()
    await act(async () => setInputValue(blockInput(), '8'))
    await act(async () => document.querySelector<HTMLInputElement>('[data-testid="sketch-grid-save-default"]')!.click())
    await act(async () => btn('确认').click())
    expect(sketchGridDefaults().square.blockSize).toBe(8)
    const freshEditor = makeEditor(blank('GridDialog 2641 fresh'))
    await act(async () => root.render(<SketchGridSettingsDialog available editor={freshEditor} />))
    await act(async () => expect(requestSketchGridDialog(freshEditor, 'square')).toBe(true))
    expect(blockInput().value).toBe('8')
  })

  test('Sketch Rotate Copies: Center X/Y allows clearing and typing negative coordinates cleanly', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('RotateCopies 2641')
    const shape = node('rectangle', 20, 20, 40, 40)
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = makeEditor(doc)
    editor.select([shape.id])

    await act(async () => root.render(<SketchRotateCopiesDialog editor={editor} />))
    await act(async () => { requestRotateCopies(editor) })

    const xInput = document.querySelector<HTMLInputElement>('input[aria-label="Rotation center X"]')!
    const yInput = document.querySelector<HTMLInputElement>('input[aria-label="Rotation center Y"]')!
    expect(xInput).not.toBeNull()

    // Clear and enter '-' then '-45' without snapping back to '0'
    await act(async () => setInputValue(xInput, ''))
    expect(xInput.value).toBe('')
    await act(async () => setInputValue(xInput, '-'))
    expect(xInput.value).toBe('-')
    await act(async () => setInputValue(xInput, '-45'))
    expect(xInput.value).toBe('-45')

    await act(async () => setInputValue(yInput, '-12.5'))
    expect(yInput.value).toBe('-12.5')
  })

  test('#6040 Slice tool click on a layer wraps that layer with a copied preset', async () => {
    const doc = blank('Slice click wrap')
    doc.schemaVersion = 10
    const frame = node('frame', 100, 100, 300, 200)
    const child = node('rectangle', 50, 40, 80, 60)
    child.name = 'Target'
    child.exportSettings = [{ id: 'preset', format: 'png', scale: 2, suffix: '@2x' }]
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    await act(async () => root.render(<Canvas editor={editor} />))
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => editor.set({ tool: 'slice', view: { x: 0, y: 0, zoom: 1 } }))
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 170, clientY: 160 }))
      canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 170, clientY: 160 }))
    })
    const slice = Object.values(editor.state.doc.nodes).find(n => n.kind === 'slice')!
    expect(slice).toBeDefined()
    expect(slice.name).toBe('Target')
    expect(slice.width).toBeCloseTo(80, 3)
    expect(slice.height).toBeCloseTo(60, 3)
    expect(slice.transform[4]).toBeCloseTo(50, 3)
    expect(slice.transform[5]).toBeCloseTo(40, 3)
    expect(editor.state.doc.nodes[frame.id].children).toContain(slice.id)
    expect(slice.exportSettings?.[0]).toMatchObject({ format: 'png', scale: 2, suffix: '@2x' })
    expect(editor.state.selection).toEqual([slice.id])
    expect(editor.state.tool).toBe('select')
  })

  test('Slice tool: newly drawn slice inside a frame is parented to that frame', async () => {
    const doc = blank('Slice 2641')
    const frame = node('frame', 100, 100, 300, 200)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)

    await act(async () => root.render(<Canvas editor={editor} />))
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => editor.set({ tool: 'slice', view: { x: 0, y: 0, zoom: 1 } }))
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 150, clientY: 140 }))
      canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 250, clientY: 220 }))
      canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 250, clientY: 220 }))
    })
    const createdSlice = Object.values(editor.state.doc.nodes).find(n => n.kind === 'slice')
    expect(createdSlice).toBeDefined()
    expect(editor.state.doc.nodes[frame.id].children).toContain(createdSlice!.id)
    expect(editor.state.doc.pages[0].children).not.toContain(createdSlice!.id)
    expect(createdSlice!.transform[4]).toBeCloseTo(50, 3)
    expect(createdSlice!.transform[5]).toBeCloseTo(40, 3)
  })

  test('Command Bar & FramePresetPanel: zero zh/en leakage, tabIndex=-1 on options, slice & Figma effect guards, and 16-layer paint cap', async () => {
    const doc = blank('CommandBar 2641')
    doc.schemaVersion = 10
    const slice = node('slice', 0, 0, 80, 80)
    const rect = node('rectangle', 100, 0, 80, 80)
    rect.fills = Array.from({ length: 16 }, () => paint('#3366ff'))
    rect.strokes = Array.from({ length: 16 }, () => stroke('#000000', 1))
    const textLayer = node('text', 200, 0, 100, 30)
    doc.nodes[slice.id] = slice; doc.nodes[rect.id] = rect; doc.nodes[textLayer.id] = textLayer
    doc.pages[0].children = [slice.id, rect.id, textLayer.id]
    const editor = makeEditor(doc)

    // 1. FramePresetPanel English default custom frame name has zero Chinese
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    await act(async () => root.render(<FramePresetPanel editor={editor} onClose={() => {}} />))
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Custom frame name"]')!
    expect(nameInput.value).toBe('Custom frame')
    expect(nameInput.value).not.toMatch(/[\u4e00-\u9fff]/)
    await act(async () => root.render(null))

    // 2. Command Bar English mode: zero Chinese disabled reasons (e.g. flatten/outline-stroke/convert-vector)
    editor.select([slice.id])
    const figmaEn = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const, figmaDraw: false }
    const enSliceEntries = commandSearchEntries(editor, figmaEn, 'en')
    for (const id of ['flatten', 'outline-stroke', 'convert-vector']) {
      const entry = enSliceEntries.find(e => e.id === id)
      expect(entry?.disabled).toBe(true)
      expect(entry?.reason).toBeTruthy()
      expect(entry?.reason).not.toMatch(/[\u4e00-\u9fff]/)
    }
    editor.select([textLayer.id])
    const enEntries = commandSearchEntries(editor, figmaEn, 'en')
    // #4643: non-empty text can be flattened to vector outlines; convert-vector remains disabled.
    expect(enEntries.find(e => e.id === 'flatten')?.disabled).toBe(false)
    const convertVec = enEntries.find(e => e.id === 'convert-vector')
    expect(convertVec?.disabled).toBe(true)
    expect(convertVec?.reason).toBeTruthy()
    expect(convertVec?.reason).not.toMatch(/[\u4e00-\u9fff]/)
    // Sketch-only Motion Blur and Fade are not offered in Figma mode
    expect(enEntries.find(e => e.id === 'effect-add-motion-blur')).toBeUndefined()
    expect(enEntries.find(e => e.id === 'effect-add-fade')).toBeUndefined()

    // 3. Command Bar Chinese mode: zero English SelectionCommandError leakage across ALL disabled entries
    const figmaZh = { ...figmaEn }
    const zhEntries = commandSearchEntries(editor, figmaZh, 'zh-CN')
    for (const id of ['align-x-start', 'distribute-x', 'ungroup', 'geometry-union']) {
      const entry = zhEntries.find(e => e.id === id)
      expect(entry?.disabled).toBe(true)
      expect(entry?.reason).toBeTruthy()
      expect(entry?.reason).not.toMatch(/[A-Za-z]{4,}/)
    }
    for (const entry of zhEntries) {
      if (entry.disabled && entry.reason) expect(entry.reason).not.toMatch(/\b(Select|Choose|Cannot|cannot|Group|Layer|Selection)\b/)
    }
    for (const entry of enEntries) {
      if (entry.disabled && entry.reason) expect(entry.reason).not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 4. Slice selection disables Add fill / Add stroke / effects and refuses mutation
    editor.select([slice.id])
    const sliceEntries = commandSearchEntries(editor, figmaEn, 'en')
    for (const id of ['style-add-fill', 'style-add-stroke', 'effect-add-drop-shadow']) {
      const entry = sliceEntries.find(e => e.id === id)!
      expect(entry.disabled).toBe(true)
      await runCommandSearch(editor, { ...entry, disabled: false }, figmaEn)
    }
    expect(editor.state.doc.nodes[slice.id].fills).toHaveLength(0)
    expect(editor.state.doc.nodes[slice.id].strokes).toHaveLength(0)
    expect(editor.state.doc.nodes[slice.id].effects).toHaveLength(0)

    // 5. 16-layer fill/stroke cap disables Add fill / Add stroke and prevents 17th entry
    editor.select([rect.id])
    const cappedEntries = commandSearchEntries(editor, figmaEn, 'en')
    const addFill = cappedEntries.find(e => e.id === 'style-add-fill')!
    const addStroke = cappedEntries.find(e => e.id === 'style-add-stroke')!
    expect(addFill.disabled).toBe(true)
    expect(addStroke.disabled).toBe(true)
    await runCommandSearch(editor, { ...addFill, disabled: false }, figmaEn)
    await runCommandSearch(editor, { ...addStroke, disabled: false }, figmaEn)
    expect(editor.state.doc.nodes[rect.id].fills).toHaveLength(16)
    expect(editor.state.doc.nodes[rect.id].strokes).toHaveLength(16)

    // 6. Mounted CommandSearch options all have tabIndex={-1} (no 120+ Tab focus trap)
    await act(async () => root.render(<CommandSearch editor={editor} />))
    await act(async () => requestCommandSearch(null))
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.length).toBeGreaterThan(20)
    expect(options.every(option => option.tabIndex === -1)).toBe(true)
  })

  test('RepeatPanel & Inspector: masks and slices cannot add Repeat, and float repeat count rounds to Rust u32 integer', async () => {
    const doc = blank('Repeat 2641')
    doc.schemaVersion = 15
    const maskNode = node('rectangle', 0, 0, 50, 50); maskNode.mask = true
    const sliceNode = node('slice', 60, 0, 50, 50)
    const normal = node('rectangle', 120, 0, 50, 50)
    doc.nodes[maskNode.id] = maskNode; doc.nodes[sliceNode.id] = sliceNode; doc.nodes[normal.id] = normal
    doc.pages[0].children = [maskNode.id, sliceNode.id, normal.id]
    const editor = makeEditor(doc)

    // Mask and slice render no RepeatPanel in Inspector or directly
    for (const target of [maskNode, sliceNode]) {
      editor.select([target.id])
      await act(async () => root.render(
        <PendingEditContext.Provider value={editor}>
          <RepeatPanel editor={editor} node={editor.state.doc.nodes[target.id]} />
        </PendingEditContext.Provider>,
      ))
      expect(mount.querySelector('.repeat-panel')).toBeNull()

      await act(async () => root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      ))
      expect(mount.querySelector('.repeat-panel')).toBeNull()
    }

    // Normal shape rounds non-integer repeat count to integer
    editor.select([normal.id])
    function RepeatHost() {
      useSyncExternalStore(editor.subscribe, editor.snapshot)
      return <PendingEditContext.Provider value={editor}><RepeatPanel editor={editor} node={editor.state.doc.nodes[normal.id]} /></PendingEditContext.Provider>
    }
    await act(async () => root.render(<RepeatHost />))
    await act(async () => mount.querySelector<HTMLButtonElement>('.repeat-panel button')!.click())
    const countInput = mount.querySelector<HTMLInputElement>('input[aria-label="总次数（包含源）"]')!
    await act(async () => {
      setInputValue(countInput, '4.6')
      countInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[normal.id].repeat?.count).toBe(5)
    expect(Number.isInteger(editor.state.doc.nodes[normal.id].repeat?.count)).toBe(true)
  })
})

describe('#2642: Sketch Dark Mode Contrast', () => {
  test('styles.css and sketch-workspace.css use dark-compatible theme tokens for inline rename, guide popover, rulers, layout handle input, and open dialog footer', () => {
    const srcDir = import.meta.dirname
    const stylesCss = readFileSync(join(srcDir, 'styles.css'), 'utf8')
    const sketchCss = readFileSync(join(srcDir, 'sketch-workspace.css'), 'utf8')

    // styles.css no longer hardcodes pure white backgrounds on these surfaces
    expect(stylesCss).toMatch(/\.layer-rename input\s*\{[^}]*background:\s*var\(--workspace-field/)
    expect(stylesCss).toMatch(/\.layer-rename input\s*\{[^}]*color:\s*var\(--workspace-text/)
    expect(stylesCss).toMatch(/\.canvas-ruler\{[^}]*background:var\(--workspace-panel/)
    expect(stylesCss).toMatch(/\.ruler-origin\{[^}]*background:var\(--workspace-panel/)
    expect(stylesCss).toMatch(/\.guide-properties\{[^}]*background:var\(--workspace-panel/)
    expect(stylesCss).toMatch(/\.guide-properties\{[^}]*color:var\(--workspace-text/)
    expect(stylesCss).toMatch(/\.layout-handle-input\{[^}]*background:var\(--workspace-panel/)
    expect(stylesCss).toMatch(/\.sketch-open-dialog>\.sketch-open-footer\{[^}]*background:var\(--workspace-panel/)

    // sketch-workspace.css dark appearance block provides explicit high-contrast dark surfaces
    const darkStart = sketchCss.indexOf(':root[data-sketch-appearance="dark"]')
    expect(darkStart).toBeGreaterThanOrEqual(0)
    const darkBlock = sketchCss.slice(darkStart)
    expect(darkBlock).toContain('.layers-panel .layer-rename input')
    expect(darkBlock).toContain('.canvas-ruler, .ruler-origin')
    expect(darkBlock).toContain('.guide-properties, .layout-handle-input')
    expect(darkBlock).toContain('.sketch-open-dialog > .sketch-open-footer')
  })
})

describe('#2643 (renderer): Sketch native menu Reset Overrides dispatches cleanly', () => {
  test('reset-instance resets component instance overrides in Sketch mode (not only Figma mode)', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('ResetOverrides 2643')
    const master = node('frame', 0, 0, 120, 60)
    master.name = 'Button'
    master.component = { variants: {}, properties: {} }
    const child = node('text', 10, 10, 100, 30)
    child.text = 'Original'
    master.children = [child.id]
    doc.nodes[master.id] = master
    doc.nodes[child.id] = child
    doc.pages[0].children = [master.id]

    const editor = makeEditor(doc)
    const instanceId = editor.insertComponent(master.id)
    expect(instanceId).toBeTruthy()

    const instNode = editor.state.doc.nodes[instanceId!]
    const innerTextId = instNode.children[0]
    editor.update([innerTextId], target => { target.text = 'Overridden' }, '覆写文本')
    expect(editor.state.doc.nodes[innerTextId].text).toBe('Overridden')

    editor.select([instanceId!])
    await dispatchEditorCommand(editor, 'reset-instance')
    expect(editor.state.doc.nodes[innerTextId].text).toBe('Original')
    expect(editor.state.doc.nodes[instanceId!].instance?.overrides ?? {}).toEqual({})

    editor.undo()
    expect(editor.state.doc.nodes[innerTextId].text).toBe('Overridden')
  })
})
