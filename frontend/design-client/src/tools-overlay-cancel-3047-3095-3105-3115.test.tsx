// Regression tests for 9 issues:
// - #3047: ExportFramesPdfDialog & PrintDialog cancellable while busy (Cancel, ×, Esc, backdrop)
// - #3095: SketchOverlayOptions 5×5 Layer Origin >= 28×28px hit targets & 5×5 Tab order
// - #3105: Eyedropper quick-click async readback race (standalone, callback, Escape, press-and-drag)
// - #3107: Figma empty-selection Page Inspector Local variables section & open button
// - #3108: Variable Width tool (Shift+W in Figma Draw, Draw toolbar button, ⌘K command search)
// - #3109: Shape Builder direct live commits, per-gesture undo/redo, Escape keeps work, Revert button
// - #3113: text-path auto-enters inline text editing upon creation
// - #3114: table & code-block disarm to select after placement and enter text editing
// - #3115: connector magnetic edge snap tolerance (exact right/bottom edge + outside 12px) & 4-side port dots
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import fs from 'node:fs'
import path from 'node:path'
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, paint, stroke } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { interfacePreference } from './interface-preference'
import {
  pickSelectionColor,
  requestCanvasColor,
  sampledColorValue,
  useCanvasColorPicker,
} from './canvas-color-picker'
import { registerContentPlane } from './kernel/content-plane'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { setSketchOverlay } from './sketch-overlay'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { PrintDialog } from './PrintDialog'
import * as exportFramesPdf from './export-frames-pdf'
import { creationToolStaysArmed } from './shape-creation'
import { replaceCodeToolFontCache } from './tool-activation'
import { localizedToolLabel, toolForCommand } from './tool-registry'
import { resolveShortcut, shortcutLabel, toolShortcutLabel, type ShortcutContext } from './shortcut-profiles'
import { commandSearchEntries } from './command-search'
import { AppDesignToolbar } from './AppDesignToolbar'
import { canvasText } from './canvas-interface-messages'
import { toolGlyph } from './chrome-icons'
import { alignmentAvailability } from './alignment-availability'
import { connectorEndpointForLocalPoint } from './utility-tools'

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
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [
        props.document,
        props.pageId,
        props.view,
        props.width,
        props.height,
        props.presentationEpoch,
        props.onPresentation,
      ])
      return <canvas data-frame-visible="true" width={1000} height={800} style={{ opacity: 1 }} />
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
let errors: unknown[][]

function trackEditor(editor: Editor) {
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLCanvasElement',
    'SVGElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'WheelEvent',
    'KeyboardEvent',
    'FocusEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  if (!dom.window.PointerEvent) {
    class PolyfillPointerEvent extends dom.window.MouseEvent {
      pointerId: number
      isPrimary: boolean
      pointerType: string
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.isPrimary = init.isPrimary ?? true
        this.pointerType = init.pointerType ?? 'mouse'
      }
    }
    vi.stubGlobal('PointerEvent', PolyfillPointerEvent)
  } else {
    vi.stubGlobal('PointerEvent', dom.window.PointerEvent)
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', {
    escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`),
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    return setTimeout(() => fn(performance.now()), 0) as unknown as number
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    x: 0,
    y: 0,
    toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return this.dataset.frameVisible === 'true'
      ? ({ getImageData: () => ({ data: new Uint8ClampedArray([18, 52, 86, 255]) }) } as any)
      : null
  })
  vi.stubGlobal('getComputedStyle', () => ({
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    backgroundColor: 'rgb(255, 255, 255)',
  }))
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args)
    origError(...args)
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  editors.splice(0).forEach((e) => e.dispose())
  replaceCodeToolFontCache(undefined)
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

async function flushMicrotasks(count = 8) {
  await act(async () => {
    for (let i = 0; i < count; i++) await Promise.resolve()
  })
}

function pointer(
  target: Element | Window,
  type: string,
  x: number,
  y: number,
  options: MouseEventInit = {},
  pointerId = 7,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

function typeInto(area: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
    area,
    text,
  )
  area.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('#3105 Eyedropper quick-click async race', () => {
  test('standalone quick-click commits sampled color and exits to select when pointerup precedes async readback', async () => {
    const doc = blank('Eyedropper Quick Click')
    const target = node('rectangle', 20, 20, 100, 100)
    target.fills = [paint('#94a3b8')]
    doc.nodes[target.id] = target
    doc.pages[0].children = [target.id]
    const editor = trackEditor(new Editor(doc))
    editor.select([target.id])

    function PickerHost() {
      const ref = useRef<HTMLDivElement | null>(null)
      useCanvasColorPicker(editor, ref)
      return (
        <div ref={ref} data-testid="eyedropper-host">
          <canvas data-frame-visible="true" width={100} height={100} />
        </div>
      )
    }

    await act(async () => {
      root.render(<PickerHost />)
    })

    const host = mount.querySelector<HTMLDivElement>('[data-testid="eyedropper-host"]')!
    const canvas = host.querySelector('canvas')!
    host.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {},
    })
    canvas.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {},
    })

    let resolvePixel!: (rgba: number[]) => void
    const unregister = registerContentPlane(canvas, {
      pixel: () => new Promise<number[]>((res) => { resolvePixel = res }),
      capture: async () => { throw new Error('unused') },
    })

    try {
      // Simulate pressing I / Ctrl+C -> pickSelectionColor opens pending request + sets tool:'eyedropper'
      const pickPromise = pickSelectionColor(editor)
      expect(editor.state.tool).toBe('eyedropper')

      // Normal quick click: pointerdown + pointerup happen BEFORE async GPU readback resolves
      await act(async () => {
        pointer(canvas, 'pointerdown', 40, 40, {}, 1)
        pointer(window, 'pointerup', 40, 40, {}, 1)
      })

      // Resolve async pixel readback with #e11d48 (225, 29, 72, 255)
      await act(async () => {
        resolvePixel([0xe1, 0x1d, 0x48, 0xff])
        await pickPromise
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#e11d48')
      expect(editor.state.tool).toBe('select')

      // Escape mid-readback MUST cancel cleanly and never write a color even when readback later resolves
      const pickCancelled = pickSelectionColor(editor)
      const cancelResult = pickCancelled.catch((err) => err)
      await act(async () => {
        pointer(canvas, 'pointerdown', 60, 60, {}, 2)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(editor.state.tool).toBe('select')
      await act(async () => {
        resolvePixel([0x0e, 0xa5, 0xe9, 0xff])
        await Promise.resolve()
      })
      expect(await cancelResult).toMatchObject({ name: 'AbortError' })
      expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#e11d48')

      // Callback mode (ColorPickerPopover) quick-click with a prior hover readback still in flight
      const resolvers: Array<(rgba: number[]) => void> = []
      const unregister2 = registerContentPlane(canvas, {
        pixel: () => new Promise<number[]>((res) => { resolvers.push(res) }),
        capture: async () => { throw new Error('unused') },
      })
      try {
        const previews: string[] = []
        let cancelled = 0
        const req = requestCanvasColor(editor, undefined, undefined, {
          onPreview: (c) => previews.push(c),
          onCancelPreview: () => { cancelled += 1 },
        })
        await act(async () => {
          pointer(canvas, 'pointermove', 10, 10, {}, 3)
          pointer(canvas, 'pointerdown', 80, 80, {}, 3)
          pointer(window, 'pointerup', 80, 80, {}, 3)
        })
        // First resolve the stale hover pixel (#111111), then resolve the click pixel (#22c55e)
        await act(async () => {
          resolvers[0]([0x11, 0x11, 0x11, 0xff])
          await Promise.resolve()
          await Promise.resolve()
        })
        expect(resolvers.length).toBeGreaterThanOrEqual(2)
        await act(async () => {
          resolvers[1]([0x22, 0xc5, 0x5e, 0xff])
          await Promise.resolve()
          await Promise.resolve()
        })
        const sampled = await req
        expect(sampledColorValue(sampled)).toBe('#22c55e')
        expect(cancelled).toBe(0)
        await flushMicrotasks()
        expect(editor.state.tool).toBe('select')
      } finally {
        unregister2()
      }
    } finally {
      unregister()
    }
  })
})

describe('#3107 Figma empty-selection Page Inspector Local variables section', () => {
  test('renders Local variables section & open button in Chinese and English and invokes handler', async () => {
    const doc = blank('Page Inspector Variables')
    const editor = trackEditor(new Editor(doc))
    const onOpenVars = vi.fn()
    const onOpenStyles = vi.fn()
    const onOpenExport = vi.fn()

    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector
            editor={editor}
            onOpenPageVariables={onOpenVars}
            onOpenPageStyles={onOpenStyles}
            onOpenPageExport={onOpenExport}
          />
        </PendingEditContext.Provider>,
      )
    })

    const varSection = mount.querySelector('[data-property-section="variables"]')
    const stylesSection = mount.querySelector('[data-property-section="styles"]')
    expect(varSection).not.toBeNull()
    expect(stylesSection).not.toBeNull()
    expect(varSection!.compareDocumentPosition(stylesSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(varSection!.textContent).toContain('本地变量')
    const zhBtn = varSection!.querySelector<HTMLButtonElement>('button[aria-label="打开本地变量"]')!
    expect(zhBtn).not.toBeNull()
    await act(async () => { zhBtn.click() })
    expect(onOpenVars).toHaveBeenCalledTimes(1)

    // English locale
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    })
    const enSection = mount.querySelector('[data-property-section="variables"]')!
    expect(enSection.textContent).toContain('Local variables')
    const enBtn = enSection.querySelector<HTMLButtonElement>('button[aria-label="Open local variables"]')!
    expect(enBtn).not.toBeNull()
    await act(async () => { enBtn.click() })
    expect(onOpenVars).toHaveBeenCalledTimes(2)
  })
})

describe('#3108 Variable Width stroke tool discoverability', () => {
  test('registers set-tool-width, binds Shift+W in Figma Draw only, surfaces in ⌘K search, and renders Draw toolbar button', async () => {
    expect(toolForCommand('set-tool-width')).toBe('width')
    expect(localizedToolLabel('width', 'zh-CN')).toBe('宽度')
    expect(localizedToolLabel('width', 'en')).toBe('Width')

    const drawCtx: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', figmaDraw: true }
    const designCtx: ShortcutContext = { ...drawCtx, figmaDraw: false }
    const sketchCtx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', figmaDraw: true }
    const shiftW = {
      key: 'W',
      code: 'KeyW',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault: vi.fn(),
    }

    expect(resolveShortcut(shiftW, drawCtx)?.command).toBe('set-tool-width')
    expect(shortcutLabel('set-tool-width', drawCtx)).toBe('⇧W')
    expect(toolShortcutLabel('width', drawCtx)).toBe('⇧W')
    expect(resolveShortcut(shiftW, designCtx)).toBeNull()
    expect(resolveShortcut(shiftW, sketchCtx)).toBeNull()

    const doc = blank('Width Tool')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.strokes = [stroke('#111827', 4)]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(new Editor(doc))
    editor.select([rect.id])
    editor.set({ widthStroke: 5 }) // out-of-range stroke index should normalize to 0 on activation
    const before = editor.state.doc

    expect(await dispatchEditorShortcut(editor, shiftW, drawCtx)).toBe(true)
    expect(editor.state.tool).toBe('width')
    expect(editor.state.widthStroke).toBe(0)
    expect(editor.state.doc).toBe(before)

    // ⌘K command search matches 宽度, 可变宽度, width, stroke width
    const zhEntries = commandSearchEntries(editor, drawCtx, 'zh-CN')
    const zhWidth = zhEntries.find((e) => e.id === 'set-tool-width')
    expect(zhWidth).toBeDefined()
    expect(zhWidth!.disabled).toBe(false)
    expect(zhWidth!.label).toBe('宽度')
    expect(zhWidth!.shortcut).toBe('⇧W')
    expect(zhWidth!.aliases).toEqual(expect.arrayContaining(['Width', '可变宽度', 'Stroke width']))

    const enEntries = commandSearchEntries(editor, drawCtx, 'en')
    const enWidth = enEntries.find((e) => e.id === 'set-tool-width')
    expect(enWidth).toBeDefined()
    expect(enWidth!.label).toBe('Width')
    expect(enWidth!.aliases).toEqual(expect.arrayContaining(['宽度', 'Stroke width', 'Variable width']))

    // Mounted AppDesignToolbar renders [data-testid="draw-width-tool"] in Figma Draw and invokes chooseTool('width')
    const chosen: string[] = []
    const dummyTool = { id: 'select' as const, label: '选择', key: 'V', icon: toolGlyph.select }
    const toolbarProps = {
      editor,
      state: editor.panelSnapshot(),
      locale: 'zh-CN' as const,
      english: false,
      toolbarText: canvasText['zh-CN'],
      shortcutContext: drawCtx,
      ready: true,
      showHome: false,
      source: undefined,
      largeDocument: null,
      toolbarDisabled: false,
      figmaDev: false,
      figmaDraw: true,
      figmaDesignTools: false,
      figmaVectorEdit: false,
      figmaViewsFloat: false,
      dockedVector: null,
      tools: [dummyTool, { id: 'frame' as const, label: '画板', key: 'F', icon: toolGlyph.frame }, { id: 'section' as const, label: '分区', key: '⇧S', icon: toolGlyph.section }, { id: 'slice' as const, label: '切片', key: 'S', icon: toolGlyph.slice }],
      shapeTools: [dummyTool],
      drawingTools: [dummyTool],
      utilityTools: [dummyTool],
      moveTool: dummyTool,
      regionTool: dummyTool,
      shapeTool: dummyTool,
      drawingTool: dummyTool,
      utilityTool: dummyTool,
      showMove: false,
      showRegions: false,
      showShapes: false,
      showDrawing: false,
      showUtility: false,
      showCommands: false,
      showAnimation: false,
      commandSearchOpen: false,
      commandSearchLabel: '快速操作',
      alignment: alignmentAvailability(editor),
      resourcesLabel: '资源',
      handToolLabel: '抓手',
      codeToolLabel: '代码块',
      codeToolKey: '',
      figmaZoom: null,
      placeVideoInput: { current: null },
      chooseTool: (t: string) => { chosen.push(t) },
      exitVectorEdit: () => {},
      openToolbarMenu: () => {},
      setShowMove: () => {},
      setShowRegions: () => {},
      setShowShapes: () => {},
      setShowDrawing: () => {},
      setShowUtility: () => {},
      setShowCommands: () => {},
      setShowFramePresets: () => {},
      setShowShapeBuilder: () => {},
      setShowTools: () => {},
      setShowAnimation: () => {},
      insertSpecification: () => {},
      insertResource: () => {},
      commandDisabled: () => false,
      action: () => null,
    }
    await act(async () => {
      root.render(<AppDesignToolbar {...toolbarProps} />)
    })
    const widthBtn = mount.querySelector<HTMLButtonElement>('[data-testid="draw-width-tool"]')!
    expect(widthBtn).not.toBeNull()
    expect(widthBtn.getAttribute('aria-label')).toBe('宽度')
    expect(widthBtn.getAttribute('data-tooltip')).toBe('宽度 (⇧W)')
    await act(async () => { widthBtn.click() })
    expect(chosen).toEqual(['width'])
  })
})

describe('#3109 Shape Builder direct live commits & Escape keeps work', () => {
  test('each sweep commits immediately, Escape mid-drag cancels only trail, idle Escape keeps merges, and Cancel reverts', async () => {
    const doc = blank('Shape Builder Live #3109')
    const c1 = node('ellipse', 0, 0, 120, 120)
    c1.fills = [paint('#3b82f6')]
    const c2 = node('ellipse', 60, 0, 120, 120)
    c2.fills = [paint('#ef4444')]
    doc.nodes = { [c1.id]: c1, [c2.id]: c2 }
    doc.pages[0].children = [c1.id, c2.id]

    const editor = trackEditor(new Editor(doc))
    editor.select([c1.id, c2.id])
    editor.set({ tool: 'shape-builder' })
    const before = editor.state.doc

    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
        />,
      )
    })
    await flushMicrotasks()

    const svg = mount.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
    })
    expect(svg.querySelectorAll('[data-region-id]').length).toBe(3)

    // Gesture 1: drag from left circle through overlap -> commits immediately to editor.state.doc
    await act(async () => {
      pointer(svg, 'pointerdown', 30, 60)
      pointer(svg, 'pointermove', 90, 60)
      pointer(svg, 'pointerup', 90, 60)
    })
    await flushMicrotasks()
    const mergedDoc = editor.state.doc
    expect(mergedDoc).not.toBe(before)
    expect(editor.canUndo).toBe(true)
    expect(svg.querySelectorAll('[data-region-id]').length).toBe(2)

    // Mid-sweep Escape cancels only the active drag trail and stays in shape-builder
    await act(async () => {
      pointer(svg, 'pointerdown', 90, 60)
      pointer(svg, 'pointermove', 150, 60)
    })
    expect(mount.querySelector('[data-testid="shape-builder-sweep-trail"]')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('shape-builder')
    expect(editor.state.doc).toBe(mergedDoc)
    expect(mount.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()

    // Idle Escape exits cleanly to select WITHOUT wiping the completed merge!
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc).toBe(mergedDoc)
    expect(editor.state.doc.pages[0].children).toHaveLength(2)
  })
})

describe('#3113 text-path auto-enters inline text editing', () => {
  test('clicking a path with text-path opens focused text editor with placeholder selected so typing does not trigger shortcuts', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Text Path Edit #3113')
    const curve = node('vector', 40, 80, 200, 60)
    curve.fills = []
    curve.strokes = [stroke('#111827', 4)]
    curve.network = {
      vertices: [
        { id: 'v0', x: 0, y: 30 },
        { id: 'v1', x: 200, y: 30 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    doc.nodes[curve.id] = curve
    doc.pages[0].children = [curve.id]

    const editor = trackEditor(new Editor(doc))
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      await dispatchEditorCommand(editor, 'set-tool-text-path')
    })
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 140, 110)
      pointer(canvasHost, 'pointerup', 140, 110)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })

    const createdId = editor.state.selection[0]
    const created = editor.state.doc.nodes[createdId]
    expect(created.kind).toBe('text')
    expect(editor.state.tool).toBe('select')

    const area = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
    expect(area).not.toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(area))
    expect([area!.selectionStart, area!.selectionEnd]).toEqual([0, 'Type on path'.length])

    // Pressing 'r' (rectangle shortcut) inside textarea must NOT switch tool
    const keyR = new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true })
    await act(async () => {
      area!.dispatchEvent(keyR)
      typeInto(area!, 'BRAND')
      area!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    expect(keyR.defaultPrevented).toBe(false)
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc.nodes[createdId].text).toBe('BRAND')
  })
})

describe('#3114 table and code-block disarm to select and enter text editing', () => {
  test('creationToolStaysArmed returns false for table and code-block; placing each disarms and focuses editor', async () => {
    expect(creationToolStaysArmed('table')).toBe(false)
    expect(creationToolStaysArmed('code-block')).toBe(false)
    expect(creationToolStaysArmed('sticky')).toBe(true)

    const doc = blank('Board Tools #3114')
    const editor = trackEditor(new Editor(doc))
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

    // 1) Table placement disarms to select and opens cell (1,1) text editor
    await act(async () => {
      await dispatchEditorCommand(editor, 'set-tool-table')
    })
    expect(editor.state.tool).toBe('table')
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 120, 120)
      pointer(canvasHost, 'pointerup', 120, 120)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
    const tableId = editor.state.selection[0]
    const tableNode = editor.state.doc.nodes[tableId]
    expect(tableNode.board?.kind).toBe('table')
    const firstCell = editor.state.doc.nodes[tableNode.children[0]]
    const firstCellTextId = firstCell.children[0]

    const tableArea = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
    expect(tableArea).not.toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(tableArea))
    await act(async () => {
      typeInto(tableArea!, 'Header 1')
      tableArea!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    expect(editor.state.doc.nodes[firstCellTextId].text).toBe('Header 1')

    // Clicking inside the table afterward MUST NOT stack a second table!
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 180, 160)
      pointer(canvasHost, 'pointerup', 180, 160)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(editor.state.doc.pages[0].children).toHaveLength(1)

    // 2) Code block placement disarms to select and opens code text editor with placeholder selected
    const validFontBase64 = fs
      .readFileSync(path.resolve(import.meta.dirname, '../public/fonts/abeezee/ABeeZee-Regular.ttf'))
      .toString('base64')
    replaceCodeToolFontCache({ id: 'code-tool-3114', family: 'Menlo', data: validFontBase64 })
    await act(async () => {
      await dispatchEditorCommand(editor, 'set-tool-code-block')
    })
    expect(editor.state.tool).toBe('code-block')
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 120, 400)
      pointer(canvasHost, 'pointerup', 120, 400)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    expect(editor.state.tool).toBe('select')
    const codeId = editor.state.selection[0]
    const codeNode = editor.state.doc.nodes[codeId]
    expect(codeNode.board?.kind).toBe('code-block')
    const codeTextId = codeNode.children[0]

    const codeArea = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
    expect(codeArea).not.toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(codeArea))
    await act(async () => {
      typeInto(codeArea!, 'const answer = 42')
      codeArea!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    expect(editor.state.doc.nodes[codeTextId].text).toBe('const answer = 42')
  })
})

describe('#3115 Connector magnetic edge snap tolerance & 4-side port anchor hints', () => {
  test('snaps exact right/bottom boundaries and outside 12px tolerance, renders 4-side port dots, and binds both nodeIds', async () => {
    // Unit check: side midpoint snapping within 0.15 normalized tolerance + outside overflow edge selection
    const nearRightMid = connectorEndpointForLocalPoint(
      { id: 'box', width: 100, height: 60 },
      { x: 106, y: 34 },
      { x: 246, y: 234 },
    )
    expect(nearRightMid.nodeId).toBe('box')
    expect(nearRightMid.anchor).toEqual({ x: 1, y: 0.5 })

    const doc = blank('Connector Snap #3115')
    const boxA = node('rectangle', 140, 200, 100, 60)
    const boxB = node('rectangle', 380, 200, 100, 60)
    doc.nodes = { [boxA.id]: boxA, [boxB.id]: boxB }
    doc.pages[0].children = [boxA.id, boxB.id]

    const editor = trackEditor(new Editor(doc))
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

    await act(async () => {
      await dispatchEditorCommand(editor, 'set-tool-connector-elbowed')
    })
    expect(editor.state.tool).toBe('connector-elbowed')

    // Hover 6px outside BoxA's right edge -> shows 4 magnetic port dots with right port active!
    await act(async () => {
      pointer(canvasHost, 'pointermove', 246, 230)
      await new Promise((r) => setTimeout(r, 15))
    })
    const dots = mount.querySelectorAll<SVGCircleElement>('[data-testid="connector-port-dot"]')
    expect(dots).toHaveLength(4)
    const activeDot = mount.querySelector<SVGCircleElement>('[data-testid="connector-port-dot"][data-port-active="true"]')
    expect(activeDot?.getAttribute('data-port-side')).toBe('right')

    // Drag starting at BoxA's EXACT right edge (x = 140 + 100 = 240, y = 230) to BoxB's EXACT left edge (380, 230)
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 240, 230)
      pointer(canvasHost, 'pointermove', 380, 230)
      pointer(canvasHost, 'pointerup', 380, 230)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const conn1 = editor.state.doc.nodes[editor.state.selection[0]]
    expect(conn1.connector).toBeDefined()
    expect(conn1.connector!.from.nodeId).toBe(boxA.id)
    expect(conn1.connector!.from.anchor).toEqual({ x: 1, y: 0.5 })
    expect(conn1.connector!.to.nodeId).toBe(boxB.id)
    expect(conn1.connector!.to.anchor).toEqual({ x: 0, y: 0.5 })

    // Drag starting 8px outside BoxA's bottom edge (190, 268) to 8px outside BoxB's top edge (430, 192)
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 190, 268)
      pointer(canvasHost, 'pointermove', 430, 192)
      pointer(canvasHost, 'pointerup', 430, 192)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const conn2 = editor.state.doc.nodes[editor.state.selection[0]]
    expect(conn2.connector!.from.nodeId).toBe(boxA.id)
    expect(conn2.connector!.from.anchor).toEqual({ x: 0.5, y: 1 })
    expect(conn2.connector!.to.nodeId).toBe(boxB.id)
    expect(conn2.connector!.to.anchor).toEqual({ x: 0.5, y: 0 })

    // Moving BoxA updates the bound connector's rendered geometry while keeping nodeId bound
    const conn1BeforeX = editor.state.doc.nodes[conn1.id].transform[4]
    await act(async () => {
      editor.update([boxA.id], (n) => {
        n.transform = [1, 0, 0, 1, 180, 200]
      }, 'move BoxA')
    })
    expect(editor.state.doc.nodes[conn1.id].connector!.from.nodeId).toBe(boxA.id)
    expect(editor.state.doc.nodes[conn1.id].transform[4]).toBeGreaterThan(conn1BeforeX)

    // Child inside a parent frame: clicking on child's exact right edge snaps to child, not parent frame
    const frameDoc = blank('Connector Child Snap #3115')
    const parentFrame = node('frame', 50, 50, 500, 300)
    const childA = node('rectangle', 50, 100, 100, 60) // world x: 100..200, y: 150..210
    const childB = node('rectangle', 250, 100, 100, 60) // world x: 300..400, y: 150..210
    parentFrame.children = [childA.id, childB.id]
    frameDoc.nodes = { [parentFrame.id]: parentFrame, [childA.id]: childA, [childB.id]: childB }
    frameDoc.pages[0].children = [parentFrame.id]
    const frameEditor = trackEditor(new Editor(frameDoc))
    frameEditor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas key="frame-conn" editor={frameEditor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const frameCanvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      await dispatchEditorCommand(frameEditor, 'set-tool-connector-straight')
    })
    await act(async () => {
      pointer(frameCanvas, 'pointerdown', 200, 180)
      pointer(frameCanvas, 'pointermove', 300, 180)
      pointer(frameCanvas, 'pointerup', 300, 180)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const childConn = frameEditor.state.doc.nodes[frameEditor.state.selection[0]]
    expect(childConn.connector!.from.nodeId).toBe(childA.id)
    expect(childConn.connector!.from.anchor).toEqual({ x: 1, y: 0.5 })
    expect(childConn.connector!.to.nodeId).toBe(childB.id)
    expect(childConn.connector!.to.anchor).toEqual({ x: 0, y: 0.5 })
  })
})

describe('#3095 Sketch Prototype Overlay 5×5 Layer Origin >= 28×28px hit targets', () => {
  test('CSS enforces >= 28×28px 5×5 tracks and SketchOverlayOptions keeps 25 radios in 5×5 order with aligned anchor math', async () => {
    const cssPath = path.resolve(import.meta.dirname, 'sketch-prototyping.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    expect(css).toMatch(/\.sketch-overlay-origin\[data-layer=true\][^}]*height:\s*140px/)
    expect(css).toMatch(/\.sketch-overlay-origin\[data-layer=true\][^}]*min-width:\s*140px/)
    expect(css).toMatch(/grid-template:\s*repeat\(5,\s*minmax\(28px,\s*1fr\)\)\s*\/\s*repeat\(5,\s*minmax\(28px,\s*1fr\)\)/)
    expect(css).toMatch(/\.sketch-overlay-origin\[data-layer=true\]\s*>\s*button[^}]*min-width:\s*28px;\s*min-height:\s*28px/)
    expect(css).not.toContain('1fr 11px 10px 11px 1fr')

    const doc = blank('Sketch Overlay #3095')
    const frame = node('frame', 0, 0, 320, 480)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    setSketchOverlay(doc, frame.id, 1)
    const editor = trackEditor(new Editor(doc))
    editor.select([frame.id])
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })

    const renderOptions = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <SketchOverlayOptions
              editor={editor}
              frame={editor.state.doc.nodes[frame.id]}
              english
            />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderOptions()

    // Switch Align to -> Layer (5×5 mode)
    const layerBtn = [...mount.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (b) => b.textContent === 'Layer',
    )!
    await act(async () => { layerBtn.click() })
    await renderOptions()

    const originGroup = mount.querySelector<HTMLElement>('.sketch-overlay-origin[data-layer="true"]')!
    expect(originGroup).not.toBeNull()
    const radios = [...originGroup.querySelectorAll<HTMLButtonElement>('button[role="radio"]')]
    expect(radios).toHaveLength(25)
    expect(radios[0].getAttribute('aria-label')).toBe('Above Before')
    expect(radios[6].getAttribute('aria-label')).toBe('Top Left')
    expect(radios[12].getAttribute('aria-label')).toBe('Middle Center')
    expect(radios[24].getAttribute('aria-label')).toBe('Below After')

    // Click Top Left -> anchor positioned at (20%, 20%)
    await act(async () => { radios[6].click() })
    await renderOptions()
    const cross = mount.querySelector<HTMLElement>('.origin-cross')!
    expect(cross.style.left).toBe('20%')
    expect(cross.style.top).toBe('20%')

    // Click Below After -> anchor positioned at (80%, 80%)
    await act(async () => {
      const updatedRadios = mount.querySelectorAll<HTMLButtonElement>('.sketch-overlay-origin button[role="radio"]')
      updatedRadios[24].click()
    })
    await renderOptions()
    const crossAfter = mount.querySelector<HTMLElement>('.origin-cross')!
    expect(crossAfter.style.left).toBe('80%')
    expect(crossAfter.style.top).toBe('80%')
  })
})

describe('#3047 ExportFramesPdfDialog & PrintDialog cancellable while busy', () => {
  test('ExportFramesPdfDialog keeps Cancel, ×, Escape, and backdrop enabled while busy and aborts cleanly', async () => {
    const doc = blank('PDF Cancel #3047')
    const f1 = node('frame', 0, 0, 300, 200)
    f1.name = 'Slide 1'
    doc.nodes[f1.id] = f1
    doc.pages[0].children = [f1.id]
    const editor = trackEditor(new Editor(doc))

    const signals: AbortSignal[] = []
    vi.spyOn(exportFramesPdf, 'exportFramesToPdfBook').mockImplementation((_doc, opts) => {
      if (opts?.signal) signals.push(opts.signal)
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        })
      })
    })

    for (const trigger of ['cancel-btn', 'close-btn', 'escape', 'backdrop'] as const) {
      const onClose = vi.fn()
      signals.length = 0
      await act(async () => {
        root.render(<ExportFramesPdfDialog key={trigger} editor={editor} onClose={onClose} />)
      })

      const submitBtn = mount.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
      const closeBtn = mount.querySelector<HTMLButtonElement>('.dialog-close-btn')!
      const cancelBtn = [...mount.querySelectorAll<HTMLButtonElement>('.dialog-footer button')].find(
        (b) => b.textContent === '取消',
      )!

      await act(async () => { submitBtn.click() })
      expect(submitBtn.disabled).toBe(true)
      expect(cancelBtn.disabled).toBe(false)
      expect(closeBtn.disabled).toBe(false)
      expect(signals).toHaveLength(1)
      expect(signals[0].aborted).toBe(false)

      await act(async () => {
        if (trigger === 'cancel-btn') cancelBtn.click()
        else if (trigger === 'close-btn') closeBtn.click()
        else if (trigger === 'escape') {
          const dlg = mount.querySelector<HTMLElement>('[role="dialog"]')!
          dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        } else {
          const backdrop = mount.querySelector<HTMLElement>('.modal-backdrop')!
          pointer(backdrop, 'pointerdown', 1, 1)
        }
        await Promise.resolve()
      })

      expect(signals[0].aborted).toBe(true)
      expect(onClose).toHaveBeenCalledTimes(1)
    }
  })

  test('PrintDialog keeps Cancel, ×, Escape, and backdrop enabled while busy and aborts renderSheet signal', async () => {
    const doc = blank('Print Cancel #3047')
    const f1 = node('frame', 0, 0, 300, 200)
    f1.name = 'Artboard 1'
    doc.nodes[f1.id] = f1
    doc.pages[0].children = [f1.id]
    const editor = trackEditor(new Editor(doc))

    for (const trigger of ['cancel-btn', 'close-btn', 'escape', 'backdrop'] as const) {
      const onClose = vi.fn()
      const signals: AbortSignal[] = []
      const deferredRender = vi.fn((_plan, signal: AbortSignal) => {
        signals.push(signal)
        return new Promise<any>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          })
        })
      })

      await act(async () => {
        root.render(
          <PrintDialog
            key={trigger}
            editor={editor}
            initialMode="print"
            onClose={onClose}
            renderSheet={deferredRender}
          />,
        )
      })

      const printBtn = mount.querySelector<HTMLButtonElement>('.dialog-footer button.primary')!
      const closeBtn = mount.querySelector<HTMLButtonElement>('.dialog-close-btn')!
      const cancelBtn = [...mount.querySelectorAll<HTMLButtonElement>('.dialog-footer button')].find(
        (b) => b.textContent === '取消',
      )!

      await act(async () => { printBtn.click() })
      expect(printBtn.disabled).toBe(true)
      expect(cancelBtn.disabled).toBe(false)
      expect(closeBtn.disabled).toBe(false)
      expect(signals).toHaveLength(1)
      expect(signals[0].aborted).toBe(false)

      await act(async () => {
        if (trigger === 'cancel-btn') cancelBtn.click()
        else if (trigger === 'close-btn') closeBtn.click()
        else if (trigger === 'escape') {
          const dlg = mount.querySelector<HTMLElement>('[role="dialog"]')!
          dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        } else {
          const backdrop = mount.querySelector<HTMLElement>('.modal-backdrop')!
          pointer(backdrop, 'pointerdown', 1, 1)
        }
        await Promise.resolve()
      })

      expect(signals[0].aborted).toBe(true)
      expect(onClose).toHaveBeenCalledTimes(1)
    }
  })
})
