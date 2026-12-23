// @vitest-environment jsdom
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PaintEditor } from './PaintEditor'
import { GradientPaintDialog } from './ColorPickerPopover'
import { Editor } from './engine'
import { blank, node, paint, stroke, type Paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { registerContentPlane } from './kernel/content-plane'
import {
  hasCanvasColorPicker,
  pickSelectionColor,
  useCanvasColorPicker,
} from './canvas-color-picker'
import {
  rememberedGradientStop,
  rememberedPaintChannel,
  rememberGradientStop,
  rememberPaintChannel,
} from './eyedropper-target'
import { interfacePreference } from './interface-preference'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
type EyeDropperWindow = { EyeDropper?: unknown }
const eyeWindow = window as unknown as EyeDropperWindow
let previousEyeDropper: unknown

beforeEach(() => {
  interfacePreference.reset()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  previousEyeDropper = eyeWindow.EyeDropper
  document.documentElement.style.opacity = '1'
  document.body.style.opacity = '1'
  mount = document.createElement('div')
  mount.style.opacity = '1'
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  if (previousEyeDropper === undefined) delete eyeWindow.EyeDropper
  else eyeWindow.EyeDropper = previousEyeDropper
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function box(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() { return {} } } as DOMRect
}

function show(element: HTMLElement) {
  element.style.opacity = '1'
  element.style.display = 'block'
  element.style.visibility = 'visible'
}

function pointer(target: EventTarget, type: string, x: number, y: number, options: MouseEventInit = {}, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

function mockCanvasPixels(canvas: HTMLCanvasElement, current: () => number[]) {
  const context = {
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4)
      const pixel = current()
      for (let at = 0; at < data.length; at += 4) {
        data[at] = pixel[0]
        data[at + 1] = pixel[1]
        data[at + 2] = pixel[2]
        data[at + 3] = pixel[3]
      }
      return { data }
    },
  }
  canvas.getContext = (() => context) as unknown as typeof canvas.getContext
}

describe('#4452 eyedropper regressions', () => {
  test('I eyedropper lets UI clicks work and never hijacks them into OS EyeDropper', async () => {
    const opened: string[] = []
    eyeWindow.EyeDropper = class {
      async open() {
        opened.push('open')
        return { sRGBHex: '#112233' }
      }
    }
    const doc = blank('Eyedropper UI #4452')
    const rect = node('rectangle', 20, 20, 80, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])
    let sidebarClicks = 0
    let toolbarClicks = 0
    function Harness() {
      const host = useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      return <>
        <aside><button data-testid="sidebar-ui" onClick={() => { sidebarClicks++ }}>Layers</button></aside>
        <div ref={host} data-testid="canvas-host-ui">
          <canvas data-frame-visible="true" width={100} height={100} />
          <div className="floating-toolbar"><button data-testid="toolbar-ui" onClick={() => { toolbarClicks++ }}>V</button></div>
        </div>
      </>
    }
    await act(async () => root.render(<Harness />))
    const host = mount.querySelector<HTMLDivElement>('[data-testid="canvas-host-ui"]')!
    const sidebar = mount.querySelector<HTMLButtonElement>('[data-testid="sidebar-ui"]')!
    const toolbar = mount.querySelector<HTMLButtonElement>('[data-testid="toolbar-ui"]')!
    show(host)
    host.getBoundingClientRect = () => box(0, 0, 200, 200)

    const sidebarPick = pickSelectionColor(editor).catch(error => error)
    expect(editor.state.tool).toBe('eyedropper')
    const sidebarDown = pointer(sidebar, 'pointerdown', -20, 10)
    await act(async () => sidebar.click())
    await settle()
    expect(opened).toEqual([])
    expect(sidebarDown.defaultPrevented).toBe(false)
    expect(sidebarClicks).toBe(1)
    expect(editor.state.tool).toBe('select')
    expect(await sidebarPick).toMatchObject({ name: 'AbortError' })
    expect(hasCanvasColorPicker(editor)).toBe(false)

    const toolbarPick = pickSelectionColor(editor).catch(error => error)
    expect(editor.state.tool).toBe('eyedropper')
    const toolbarDown = pointer(toolbar, 'pointerdown', 40, 40)
    await act(async () => toolbar.click())
    await settle()
    expect(opened).toEqual([])
    expect(toolbarDown.defaultPrevented).toBe(false)
    expect(toolbarClicks).toBe(1)
    expect(editor.state.tool).toBe('select')
    expect(await toolbarPick).toMatchObject({ name: 'AbortError' })
  })

  test('group drag-sampling paints child leaves instead of the Group container', async () => {
    const doc = blank('Eyedropper Group Drag #4452')
    const group = node('group', 0, 0, 120, 80)
    const first = node('rectangle', 0, 0, 60, 60)
    const second = node('rectangle', 60, 0, 60, 60)
    first.fills = [paint('#101010')]
    second.fills = [paint('#202020')]
    group.children = [first.id, second.id]
    doc.nodes[group.id] = group
    doc.nodes[first.id] = first
    doc.nodes[second.id] = second
    doc.pages[0].children = [group.id]
    const editor = track(new Editor(doc))
    editor.select([group.id])
    function Harness() {
      const host = useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      return <div ref={host} data-testid="group-drag-host"><canvas data-frame-visible="true" width={100} height={100} /></div>
    }
    await act(async () => root.render(<Harness />))
    const host = mount.querySelector<HTMLDivElement>('[data-testid="group-drag-host"]')!
    const canvas = host.querySelector('canvas')!
    show(host)
    show(canvas)
    host.getBoundingClientRect = () => box(0, 0, 100, 100)
    canvas.getBoundingClientRect = () => box(0, 0, 100, 100)
    let pixel = [0x33, 0x66, 0x99, 0xff]
    mockCanvasPixels(canvas, () => pixel)

    const picked = pickSelectionColor(editor)
    await act(async () => pointer(canvas, 'pointerdown', 30, 30))
    await settle()
    expect(editor.state.doc.nodes[first.id].fills[0].color).toBe('#336699')
    expect(editor.state.doc.nodes[second.id].fills[0].color).toBe('#336699')
    expect(editor.state.doc.nodes[group.id].fills).toEqual([])

    pixel = [0xdd, 0x44, 0x22, 0xff]
    await act(async () => pointer(window, 'pointermove', 60, 60))
    await settle()
    expect(editor.state.doc.nodes[group.id].fills).toEqual([])
    expect(editor.state.doc.nodes[first.id].fills[0].color).toBe('#dd4422')
    await act(async () => pointer(window, 'pointerup', 60, 60))
    await settle()
    await picked
    await settle()
    expect(editor.state.doc.nodes[group.id].fills).toEqual([])
    expect(editor.state.doc.nodes[first.id].fills[0].color).toBe('#dd4422')
    expect(editor.state.doc.nodes[second.id].fills[0].color).toBe('#dd4422')
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[group.id].fills).toEqual([])
    expect(editor.state.doc.nodes[first.id].fills[0].color).toBe('#101010')
    expect(editor.state.doc.nodes[second.id].fills[0].color).toBe('#202020')
  })

  test('gradient picker sampling keeps the document revision stable across previews, commits once, and Esc cancels without history', async () => {
    interfacePreference.set({ locale: 'zh-CN' })
    const doc = blank('Gradient Eyedropper #4452')
    const rect = node('rectangle', 0, 0, 100, 100)
    const gradient = paint('#ff0000', 'linear')
    gradient.angle = 0
    gradient.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    rect.fills = [gradient]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])
    const anchor = document.createElement('button')
    document.body.append(anchor)
    function Harness() {
      const s = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const host = useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      const current = s.doc.nodes[rect.id].fills[0]
      return <PendingEditContext.Provider value={editor}>
        <div ref={host} data-testid="gradient-sample-host"><canvas data-frame-visible="true" width={100} height={100} /></div>
        <GradientPaintDialog trigger={{ current: anchor }} paint={current} channel="fill"
          onChange={next => creatorUpdate(next)} onKind={() => {}} onClose={() => {}} />
      </PendingEditContext.Provider>
    }
    const creatorUpdate = (next: Paint) => {
      editor.updateProperties([rect.id], n => { if (n.fills[0]) n.fills[0] = { ...next, id: n.fills[0].id } }, '修改渐变')
    }
    await act(async () => root.render(<Harness />))
    const host = mount.querySelector<HTMLDivElement>('[data-testid="gradient-sample-host"]')!
    const canvas = host.querySelector('canvas')!
    show(host)
    show(canvas)
    host.getBoundingClientRect = () => box(0, 0, 100, 100)
    canvas.getBoundingClientRect = () => box(0, 0, 100, 100)
    let pixel = [0x11, 0x22, 0x33, 0xff]
    mockCanvasPixels(canvas, () => pixel)

    const sampleButton = document.querySelector<HTMLButtonElement>('button.property-color-dropper:not(.property-color-screen-dropper)')!
    expect(sampleButton).toBeTruthy()
    await act(async () => sampleButton.click())
    expect(hasCanvasColorPicker(editor)).toBe(true)
    expect(editor.state.tool).toBe('eyedropper')
    const base = editor.authoredDocument
    expect(editor.state.version).toBe(0)

    await act(async () => pointer(canvas, 'pointerdown', 30, 30))
    await settle()
    expect(hasCanvasColorPicker(editor)).toBe(true)
    expect(editor.state.version).toBe(0)
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#112233')
    expect(editor.authoredDocument).toBe(base)
    expect(editor.transientPreviewActive).toBe(true)

    pixel = [0xdd, 0x44, 0x22, 0xff]
    await act(async () => pointer(window, 'pointermove', 60, 60))
    await settle()
    expect(hasCanvasColorPicker(editor)).toBe(true)
    expect(editor.state.version).toBe(0)
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#dd4422')

    await act(async () => pointer(window, 'pointerup', 60, 60))
    await settle()
    expect(hasCanvasColorPicker(editor)).toBe(false)
    expect(editor.state.tool).toBe('select')
    expect(editor.state.version).toBe(1)
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#dd4422')
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[1].color).toBe('#0000ff')
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#ff0000')
    const versionAfterUndo = editor.state.version

    pixel = [0x00, 0xff, 0x88, 0xff]
    await act(async () => sampleButton.click())
    expect(hasCanvasColorPicker(editor)).toBe(true)
    await act(async () => pointer(canvas, 'pointerdown', 25, 25))
    await settle()
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#00ff88')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    await settle()
    expect(hasCanvasColorPicker(editor)).toBe(false)
    expect(editor.state.tool).toBe('select')
    expect(editor.state.version).toBe(versionAfterUndo)
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#ff0000')
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
  })

  test('gradient stop memory resets across target/channel changes and stroke gradients remember stroke', async () => {
    const doc = blank('Gradient Stop Scope #4452')
    doc.pages.push({ id: 'second-page', name: 'Page 2', children: [], background: '#ffffff' })
    const rect = node('rectangle', 0, 0, 100, 80)
    const other = node('rectangle', 120, 0, 60, 60)
    rect.strokes = [stroke('#ff0000', 4)]
    rect.strokes[0].paint = { ...paint('#ff0000', 'linear'), angle: 0, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }
    doc.nodes[rect.id] = rect
    doc.nodes[other.id] = other
    doc.pages[0].children = [rect.id, other.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    rememberGradientStop(editor, { channel: 'fill', stopIndex: 1 })
    expect(rememberedPaintChannel(editor)).toBe('fill')
    expect(rememberedGradientStop(editor)).toEqual({ channel: 'fill', stopIndex: 1 })
    editor.select([other.id])
    expect(rememberedGradientStop(editor)).toBeNull()
    editor.select([rect.id])
    expect(rememberedGradientStop(editor)).toBeNull()

    rememberGradientStop(editor, { channel: 'stroke', stopIndex: 2 })
    expect(rememberedPaintChannel(editor)).toBe('stroke')
    expect(rememberedGradientStop(editor)?.channel).toBe('stroke')
    rememberPaintChannel(editor, 'fill')
    expect(rememberedGradientStop(editor)).toBeNull()

    rememberGradientStop(editor, { channel: 'fill', stopIndex: 0 })
    editor.switchPage('second-page')
    expect(rememberedGradientStop(editor)).toBeNull()
    editor.switchPage(doc.pages[0].id)

    const anchor = document.createElement('button')
    document.body.append(anchor)
    await act(async () => root.render(
      <PendingEditContext.Provider value={editor}>
        <PaintEditor editor={editor} nodeId={rect.id} channel="stroke" value={rect.strokes[0].paint}
          onChange={() => {}} maxImagePixels={1000} />
        <GradientPaintDialog trigger={{ current: anchor }} paint={rect.strokes[0].paint} channel="stroke"
          onChange={() => {}} onKind={() => {}} onClose={() => {}} />
      </PendingEditContext.Provider>,
    ))
    expect(rememberedPaintChannel(editor)).toBe('stroke')
    expect(rememberedGradientStop(editor)).toMatchObject({ channel: 'stroke', stopIndex: 0 })
    const stopThumbs = mount.querySelectorAll<HTMLButtonElement>('button.gradient-stop-thumb')
    expect(stopThumbs.length).toBeGreaterThanOrEqual(2)
    await act(async () => stopThumbs[1].click())
    expect(rememberedGradientStop(editor)).toMatchObject({ channel: 'stroke', stopIndex: 1 })
    await act(async () => root.render(<div />))
    expect(rememberedGradientStop(editor)).toBeNull()
  })

  test('resident WebGPU loupe reads all 81 magnifier cells through contentPlane', async () => {
    const editor = track(new Editor(blank('Resident Loupe #4452')))
    editor.select([])
    const loupe: { current: ReturnType<typeof useCanvasColorPicker> } = { current: null }
    function Harness() {
      const host = useRef<HTMLDivElement>(null)
      loupe.current = useCanvasColorPicker(editor, host)
      return <div ref={host} data-testid="resident-loupe-host">
        <canvas data-frame-visible="true" data-compositor="webgpu-resident" width={100} height={100} />
      </div>
    }
    await act(async () => root.render(<Harness />))
    const host = mount.querySelector<HTMLDivElement>('[data-testid="resident-loupe-host"]')!
    const canvas = host.querySelector('canvas')!
    show(host)
    show(canvas)
    host.getBoundingClientRect = () => box(0, 0, 100, 100)
    canvas.getBoundingClientRect = () => box(0, 0, 100, 100)

    const block = new Uint8ClampedArray(9 * 9 * 4)
    for (let at = 0; at < block.length; at += 4) {
      block[at] = 0x12
      block[at + 1] = 0x34
      block[at + 2] = 0x56
      block[at + 3] = 0xff
    }
    const drawImage = vi.fn()
    const getImageData = vi.fn(() => ({ data: block }))
    const originalGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = (() => ({
      clearRect() {},
      drawImage,
      getImageData,
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext
    let pixelCalls = 0
    let closeCalls = 0
    const unregister = registerContentPlane(canvas, {
      pixel: async () => { pixelCalls++; return [0x12, 0x34, 0x56, 0xff] },
      capture: async () => ({
        bitmap: { width: 100, height: 100, close() { closeCalls++ } } as unknown as ImageBitmap,
      }),
    })
    try {
      await act(async () => editor.set({ tool: 'eyedropper' }))
      await act(async () => pointer(canvas, 'pointermove', 50, 50))
      await settle()
      expect(loupe.current).not.toBeNull()
      expect(loupe.current?.cells).toHaveLength(81)
      expect(loupe.current?.cells.every(cell => cell === '#123456')).toBe(true)
      expect(pixelCalls).toBe(1)
      expect(closeCalls).toBe(1)
      expect(drawImage).toHaveBeenCalled()
      expect(getImageData).toHaveBeenCalledWith(0, 0, 9, 9)
    } finally {
      unregister()
      HTMLCanvasElement.prototype.getContext = originalGetContext
    }
  })

  test('resident WebGPU loupe falls back to contentPlane pixel reads when capture is unavailable', async () => {
    const editor = track(new Editor(blank('Resident Loupe Fallback #4452')))
    const loupe: { current: ReturnType<typeof useCanvasColorPicker> } = { current: null }
    function Harness() {
      const host = useRef<HTMLDivElement>(null)
      loupe.current = useCanvasColorPicker(editor, host)
      return <div ref={host} data-testid="resident-loupe-fallback-host">
        <canvas data-frame-visible="true" data-compositor="webgpu-resident" width={100} height={100} />
      </div>
    }
    await act(async () => root.render(<Harness />))
    const host = mount.querySelector<HTMLDivElement>('[data-testid="resident-loupe-fallback-host"]')!
    const canvas = host.querySelector('canvas')!
    show(host)
    show(canvas)
    host.getBoundingClientRect = () => box(0, 0, 100, 100)
    canvas.getBoundingClientRect = () => box(0, 0, 100, 100)
    let pixelCalls = 0
    const unregister = registerContentPlane(canvas, {
      pixel: async () => { pixelCalls++; return [0x20, 0x60, 0xa0, 0xff] },
      capture: async () => { throw new Error('capture unused') },
    })
    try {
      await act(async () => editor.set({ tool: 'eyedropper' }))
      await act(async () => pointer(canvas, 'pointermove', 50, 50))
      await settle()
      expect(loupe.current?.cells).toHaveLength(81)
      expect(loupe.current?.cells.every(cell => cell === '#2060a0')).toBe(true)
      expect(pixelCalls).toBeGreaterThanOrEqual(81)
    } finally {
      unregister()
    }
  })

  test('screen pick uses the app-owned host bridge and still expands group leaves', async () => {
    const opened: string[] = []
    Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
      version: 1,
      pickScreenColor: async () => {
        opened.push('open')
        return { status: 'ok', sRGBHex: '#abcdef' }
      },
    } })
    const doc = blank('Screen Pick Leaves #4452')
    const group = node('group', 0, 0, 120, 80)
    const first = node('rectangle', 0, 0, 60, 60)
    first.fills = [paint('#101010')]
    group.children = [first.id]
    doc.nodes[group.id] = group
    doc.nodes[first.id] = first
    doc.pages[0].children = [group.id]
    const editor = track(new Editor(doc))
    editor.select([group.id])
    function Harness() {
      const host = useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      return <div ref={host} data-testid="screen-pick-host"><canvas data-frame-visible="true" width={100} height={100} /></div>
    }
    await act(async () => root.render(<Harness />))
    const host = mount.querySelector<HTMLDivElement>('[data-testid="screen-pick-host"]')!
    const canvas = host.querySelector('canvas')!
    show(host)
    show(canvas)
    host.getBoundingClientRect = () => box(0, 0, 100, 100)
    canvas.getBoundingClientRect = () => box(0, 0, 100, 100)
    try {
      await act(async () => editor.set({ tool: 'eyedropper' }))
      await act(async () => pointer(canvas, 'pointerdown', -10, 50))
      await settle()
      expect(opened).toEqual(['open'])
      expect(editor.state.doc.nodes[group.id].fills).toEqual([])
      expect(editor.state.doc.nodes[first.id].fills[0].color).toBe('#abcdef')
      expect(editor.state.tool).toBe('select')
    } finally {
      Reflect.deleteProperty(window, 'coreDesktop')
    }
  })
})
