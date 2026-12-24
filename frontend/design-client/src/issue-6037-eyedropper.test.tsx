// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { useCanvasColorPicker, LOUPE_SPAN_STORAGE_KEY, pickSelectionColor } from './canvas-color-picker'
import { rememberPaintChannel } from './eyedropper-target'

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  interfacePreference.reset()
  localStorage.clear()
  document.documentElement.style.opacity = '1'
  document.body.style.opacity = '1'
  mount = document.createElement('div')
  mount.style.opacity = '1'
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function track(editor: Editor) { editors.push(editor); return editor }
const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() { return {} } }) as DOMRect
function show(element: HTMLElement) { element.style.opacity = '1'; element.style.display = 'block'; element.style.visibility = 'visible' }
function pointer(target: EventTarget, type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}
async function settle() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}
function mockPixels(canvas: HTMLCanvasElement, color: () => number[]) {
  canvas.getContext = (() => ({
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4)
      const value = color()
      for (let at = 0; at < data.length; at += 4) data.set(value, at)
      return { data }
    },
  })) as unknown as typeof canvas.getContext
}

function Harness({ editor, onLoupe }: { editor: Editor; onLoupe: (value: ReturnType<typeof useCanvasColorPicker>) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const colorPick = useCanvasColorPicker(editor, host)
  onLoupe(colorPick)
  return <div ref={host} data-testid="loupe-host"><canvas data-frame-visible="true" width={400} height={400} /></div>
}

test('#6037 eyedropper loupe zooms with wheel/pinch, resets on right-click, and reports HEX+RGB', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const editor = track(new Editor(blank('Loupe zoom #6037')))
  const loupe: { current: ReturnType<typeof useCanvasColorPicker> } = { current: null }
  await act(async () => { root!.render(<Harness editor={editor} onLoupe={value => { loupe.current = value }} />) })
  const host = mount!.querySelector<HTMLDivElement>('[data-testid="loupe-host"]')!
  const canvas = host.querySelector('canvas')!
  show(host); show(canvas)
  host.getBoundingClientRect = () => box(0, 0, 400, 400)
  canvas.getBoundingClientRect = () => box(0, 0, 400, 400)
  mockPixels(canvas, () => [255, 128, 0, 255])
  await act(async () => { editor.set({ tool: 'eyedropper' }) })
  await act(async () => pointer(canvas, 'pointermove', 50, 50))
  await settle()
  expect(loupe.current?.span).toBe(9)
  expect(loupe.current?.cells).toHaveLength(81)
  expect(loupe.current?.label).toBe('#FF8000')
  expect(loupe.current?.hex).toBe('#FF8000')
  expect(loupe.current?.rgb).toBe('rgb(255, 128, 0)')

  await act(async () => {
    const wheel = new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true })
    canvas.dispatchEvent(wheel)
  })
  await settle()
  expect(loupe.current?.span).toBe(11)
  expect(loupe.current?.cells).toHaveLength(121)
  expect(localStorage.getItem(LOUPE_SPAN_STORAGE_KEY)).toBe('11')

  await act(async () => {
    canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  await settle()
  expect(loupe.current?.span).toBe(9)
  expect(loupe.current?.cells).toHaveLength(81)
  expect(localStorage.getItem(LOUPE_SPAN_STORAGE_KEY)).toBe('9')
  await act(async () => { editor.set({ tool: 'select' }) })
})

test('#6037 Shift-click with the Sketch eyedropper applies the hovered layer Color Variable to the selection', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Eyedropper variable #6037')
  doc.schemaVersion = 8
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.brand = { name: 'Brand', collection: 'theme', kind: 'color', values: { Light: '#ff0000', Dark: '#0000ff' } }
  const source = node('rectangle', 100, 100, 60, 60)
  source.fills = [paint('#ff0000')]
  source.bindings = { 'fills.0.color': 'brand' }
  const target = node('rectangle', 0, 0, 40, 40)
  target.fills = [paint('#00ff00')]
  doc.nodes[source.id] = source
  doc.nodes[target.id] = target
  doc.pages[0].children = [source.id, target.id]
  const editor = track(new Editor(doc))
  editor.select([target.id])
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  rememberPaintChannel(editor, 'fill')
  const loupe: { current: ReturnType<typeof useCanvasColorPicker> } = { current: null }
  await act(async () => { root!.render(<Harness editor={editor} onLoupe={value => { loupe.current = value }} />) })
  const host = mount!.querySelector<HTMLDivElement>('[data-testid="loupe-host"]')!
  const canvas = host.querySelector('canvas')!
  show(host); show(canvas)
  host.getBoundingClientRect = () => box(0, 0, 400, 400)
  canvas.getBoundingClientRect = () => box(0, 0, 400, 400)
  mockPixels(canvas, () => [255, 0, 0, 255])

  const picked = pickSelectionColor(editor)
  await act(async () => pointer(canvas, 'pointermove', 125, 125))
  await settle()
  expect(loupe.current?.variable).toMatchObject({ id: 'brand', name: 'Brand', color: '#ff0000' })
  expect(loupe.current?.hex).toBe('#FF0000')
  expect(loupe.current?.rgb).toBe('rgb(255, 0, 0)')

  await act(async () => {
    pointer(canvas, 'pointerdown', 125, 125, { shiftKey: true })
    pointer(window, 'pointerup', 125, 125, { shiftKey: true })
    await Promise.resolve()
  })
  await picked
  await settle()
  expect(editor.authoredDocument.nodes[target.id].bindings?.['fills.0.color']).toBe('brand')
  expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#ff0000')
  expect(editor.state.tool).toBe('select')
  editor.change('dark', draft => { draft.designSystem!.activeModes.theme = 'Dark' })
  expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#0000ff')
})
