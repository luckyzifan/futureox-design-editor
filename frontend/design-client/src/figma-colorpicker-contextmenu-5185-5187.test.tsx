// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { acceptCanvasColor, pickSelectionColor, samplePaintTargetIds, useCanvasColorPicker } from './canvas-color-picker'
import { canvasContextItems, canvasMenuItems } from './canvas-menu-model'
import { componentFixture } from './component-fixtures'
import { interfacePreference } from './interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import CanvasContextMenu from './CanvasContextMenu'

type ClipboardWindow = Omit<Window, 'coreDesktop'> & { coreDesktop?: { version: 1; clipboard?: { read(): Promise<{ status: 'ok'; value: Record<string, never> }>; write(value: { text?: string }): Promise<{ status: 'ok' }> } } }
let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.reset()
  resetFigmaDevMode()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  document.documentElement.style.opacity = '1'
  document.body.style.opacity = '1'
  mount = document.createElement('div')
  mount.style.opacity = '1'
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  delete (window as ClipboardWindow).coreDesktop
  resetFigmaDevMode()
  interfacePreference.reset()
  document.body.innerHTML = ''
})

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function clipboardMock() {
  const written: { text?: string }[] = []
  ;(window as ClipboardWindow).coreDesktop = {
    version: 1,
    clipboard: {
      read: async () => ({ status: 'ok' as const, value: {} }),
      write: async value => {
        written.push(value)
        return { status: 'ok' as const }
      },
    },
  }
  return written
}

function box(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() { return {} } } as DOMRect
}

function show(element: HTMLElement) {
  element.style.opacity = '1'
  element.style.display = 'block'
  element.style.visibility = 'visible'
}

function pointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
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

function mockCanvasPixels(canvas: HTMLCanvasElement, pixel: () => number[]) {
  const context = {
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4)
      const value = pixel()
      for (let at = 0; at < data.length; at += 4) {
        data[at] = value[0]
        data[at + 1] = value[1]
        data[at + 2] = value[2]
        data[at + 3] = value[3]
      }
      return { data }
    },
  }
  canvas.getContext = (() => context) as unknown as typeof canvas.getContext
}

const figmaContext = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }

test('#5185 unlocked selection clipboard matches the loupe readout format', async () => {
  const written = clipboardMock()
  const editor = track(new Editor(blank('Eyedropper format')))
  const loupe: { current: ReturnType<typeof useCanvasColorPicker> } = { current: null }
  function Harness() {
    const host = useRef<HTMLDivElement>(null)
    loupe.current = useCanvasColorPicker(editor, host)
    return <div ref={host} data-testid="format-host"><canvas data-frame-visible="true" width={100} height={100} /></div>
  }
  await act(async () => root!.render(<Harness />))
  const host = mount!.querySelector<HTMLDivElement>('[data-testid="format-host"]')!
  const canvas = host.querySelector('canvas')!
  show(host)
  show(canvas)
  host.getBoundingClientRect = () => box(0, 0, 100, 100)
  canvas.getBoundingClientRect = () => box(0, 0, 100, 100)
  mockCanvasPixels(canvas, () => [255, 0, 0, 255])

  await act(async () => editor.set({ tool: 'eyedropper' }))
  await act(async () => pointer(canvas, 'pointermove', 50, 50))
  await settle()
  const loupeLabel = loupe.current?.label
  expect(loupeLabel).toBe('#FF0000')

  const picked = pickSelectionColor(editor)
  acceptCanvasColor(editor, '#ff0000')
  await picked
  await settle()
  expect(written.map(entry => entry.text)).toEqual([loupeLabel])
  expect(written[0]?.text).toBe('#FF0000')
})

test('#5319 unselected eyedropper Tab cycles loupe readout formats and copies active format', async () => {
  const written = clipboardMock()
  const editor = track(new Editor(blank('Eyedropper Tab cycle')))
  const initialDoc = structuredClone(editor.state.doc)
  function Harness() {
    const host = useRef<HTMLDivElement>(null)
    const colorPick = useCanvasColorPicker(editor, host)
    return (
      <div ref={host} data-testid="tab-cycle-host">
        <canvas data-frame-visible="true" width={100} height={100} />
        {editor.state.tool === 'eyedropper' && colorPick && <p data-testid="color-sample-label">{colorPick.label}</p>}
      </div>
    )
  }
  await act(async () => root!.render(<Harness />))
  const host = mount!.querySelector<HTMLDivElement>('[data-testid="tab-cycle-host"]')!
  const canvas = host.querySelector('canvas')!
  show(host)
  show(canvas)
  host.getBoundingClientRect = () => box(0, 0, 100, 100)
  canvas.getBoundingClientRect = () => box(0, 0, 100, 100)
  mockCanvasPixels(canvas, () => [245, 245, 245, 255])

  const label = () => mount!.querySelector('[data-testid="color-sample-label"]')?.textContent ?? null
  const tab = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))

  const picked = pickSelectionColor(editor)
  await act(async () => pointer(canvas, 'pointermove', 50, 50))
  await settle()
  expect(label()).toBe('#F5F5F5')

  await act(async () => { tab() })
  await settle()
  expect(label()).toBe('RGB 245 245 245')

  await act(async () => { acceptCanvasColor(editor, '#f5f5f5') })
  await picked
  await settle()
  expect(written.map(entry => entry.text)).toEqual(['RGB 245 245 245'])
  expect(editor.state.doc).toEqual(initialDoc)

  await act(async () => editor.set({ tool: 'eyedropper' }))
  await act(async () => pointer(canvas, 'pointermove', 50, 50))
  await settle()
  expect(label()).toBe('RGB 245 245 245')

  await act(async () => { tab() })
  await settle()
  expect(label()).toBe('HSL 0° 0 96')

  await act(async () => { tab() })
  await settle()
  expect(label()).toBe('HSB 0° 0 96')

  await act(async () => { tab() })
  await settle()
  expect(label()).toBe('#F5F5F5')
})

test('#5185 locked layer clicks neither mutate the layer nor overwrite the clipboard', async () => {
  const written = clipboardMock()
  const doc = blank('Locked eyedropper')
  const locked = node('rectangle', 0, 0, 40, 40)
  locked.locked = true
  locked.fills = [paint('#123456')]
  doc.nodes[locked.id] = locked
  doc.pages[0].children = [locked.id]
  const editor = track(new Editor(doc))
  editor.select([locked.id])

  const picked = pickSelectionColor(editor)
  acceptCanvasColor(editor, '#ff0000')
  await picked
  await settle()

  expect(editor.state.doc.nodes[locked.id].fills[0].color).toBe('#123456')
  expect(written).toEqual([])
  expect(editor.state.message).not.toMatch(/已取样|已复制|Sampled|Copied/)
  expect(editor.state.tool).toBe('select')
})

test('#5185 click apply shares drag lock filtering for descendants of an unlocked group', async () => {
  clipboardMock()
  const doc = blank('Locked child eyedropper')
  const group = node('group', 0, 0, 120, 60)
  const childA = node('rectangle', 0, 0, 60, 60)
  const childBLocked = node('rectangle', 60, 0, 60, 60)
  childA.fills = [paint('#101010')]
  childBLocked.fills = [paint('#facc15')]
  childBLocked.locked = true
  group.children = [childA.id, childBLocked.id]
  doc.nodes = { [group.id]: group, [childA.id]: childA, [childBLocked.id]: childBLocked }
  doc.pages[0].children = [group.id]
  const editor = track(new Editor(doc))
  editor.select([group.id])
  expect(samplePaintTargetIds(editor)).toEqual([childA.id])
  function Harness() {
    const host = useRef<HTMLDivElement>(null)
    useCanvasColorPicker(editor, host)
    return <div ref={host} data-testid="group-drag-host"><canvas data-frame-visible="true" width={100} height={100} /></div>
  }
  await act(async () => root!.render(<Harness />))
  const host = mount!.querySelector<HTMLDivElement>('[data-testid="group-drag-host"]')!
  const canvas = host.querySelector('canvas')!
  show(host)
  show(canvas)
  host.getBoundingClientRect = () => box(0, 0, 100, 100)
  canvas.getBoundingClientRect = () => box(0, 0, 100, 100)
  let pixel = [0xff, 0x00, 0x00, 0xff]
  mockCanvasPixels(canvas, () => pixel)

  await act(async () => editor.set({ tool: 'eyedropper' }))
  await act(async () => pointer(canvas, 'pointerdown', 10, 10))
  await settle()
  pixel = [0x00, 0x00, 0xff, 0xff]
  await act(async () => pointer(window, 'pointermove', 20, 20))
  await settle()
  await act(async () => pointer(window, 'pointerup', 20, 20))
  await settle()
  expect(editor.state.doc.nodes[childA.id].fills[0].color).toBe('#0000ff')
  expect(editor.state.doc.nodes[childBLocked.id].fills[0].color).toBe('#facc15')

  pixel = [0xff, 0x00, 0x00, 0xff]
  const clicked = pickSelectionColor(editor)
  acceptCanvasColor(editor, '#ff0000')
  await clicked
  expect(editor.state.doc.nodes[childA.id].fills[0].color).toBe('#ff0000')
  expect(editor.state.doc.nodes[childBLocked.id].fills[0].color).toBe('#facc15')
})

test('#5185 slice selections do not claim a sampled/applied success or write the clipboard', async () => {
  const written = clipboardMock()
  const doc = blank('Slice eyedropper')
  const slice = node('slice', 0, 0, 100, 100)
  doc.nodes[slice.id] = slice
  doc.pages[0].children = [slice.id]
  const editor = track(new Editor(doc))
  editor.select([slice.id])

  const picked = pickSelectionColor(editor)
  acceptCanvasColor(editor, '#ff0000')
  await picked
  await settle()

  expect(written).toEqual([])
  expect(editor.state.doc.nodes[slice.id]).toEqual(slice)
  expect(editor.state.message).not.toMatch(/已取样|已复制|Sampled|Copied/)
})

test('#5187 Figma Dev Mode right-click menu exposes only read-only inspect, copy, export and locate commands', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  setFigmaDevMode(true)
  const doc = blank('Dev menu')
  const text = node('text', 0, 0, 120, 32)
  text.name = 'DevText'
  text.text = 'Hello'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = track(new Editor(doc))
  editor.select([text.id])

  const items = canvasContextItems(editor, figmaContext, 'figma', 'canvas')
  const commands = items.map(item => item.command)
  for (const forbidden of [
    'cut', 'paste', 'paste-here', 'paste-in-place', 'paste-to-replace', 'paste-over-selection', 'paste-properties',
    'duplicate', 'delete', 'group', 'ungroup', 'rename', 'auto-layout', 'create-component', 'flatten',
    'hide-selection', 'show-selection', 'lock-selection', 'unlock-selection', 'convert-section',
  ] as const) {
    const item = items.find(entry => entry.command === forbidden)
    expect(item?.disabled ?? true, forbidden).toBe(true)
  }
  for (const allowed of [
    'copy', 'copy-properties', 'copy-fills', 'copy-strokes', 'copy-effects', 'copy-as-svg', 'copy-as-png',
    'copy-as-css', 'copy-as-text', 'copy-as-html', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose',
    'copy-link', 'check-designs',
  ] as const) {
    expect(commands, allowed).toContain(allowed)
    expect(items.find(entry => entry.command === allowed)?.disabled, allowed).toBe(false)
  }
  expect(canvasMenuItems(editor, figmaContext).some(item => ['cut', 'delete', 'paste', 'rename', 'flatten'].includes(item.command) && !item.disabled)).toBe(false)

  await act(async () => root!.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 10, y: 10 }} origin="canvas" onClose={() => {}} onEditText={() => {}} />))
  const menu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
  expect(menu.querySelector('[data-menu-command^="ai-"]')).toBeNull()
  expect(menu.querySelector('[data-menu-command="delete"]')).toBeNull()
  expect(menu.querySelector('[data-menu-command="paste"]')).toBeNull()
  expect([...menu.querySelectorAll('button')].some(button => button.textContent?.includes('编辑文字'))).toBe(false)
})

test('#5187 locked text layer enables every read-only copy/inspect action and blocks writes', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Locked text menu')
  const text = node('text', 0, 0, 140, 32)
  text.name = 'LockedHello'
  text.text = 'Hello'
  text.locked = true
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = track(new Editor(doc))
  editor.select([text.id])

  const items = canvasContextItems(editor, figmaContext)
  for (const allowed of [
    'copy', 'copy-properties', 'copy-fills', 'copy-strokes', 'copy-effects', 'copy-as-svg', 'copy-as-png',
    'copy-as-css', 'copy-as-text', 'copy-as-html', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose',
    'copy-link', 'check-designs',
  ] as const) {
    const item = items.find(entry => entry.command === allowed)
    expect(item, allowed).toBeDefined()
    expect(item?.disabled, allowed).toBe(false)
  }
  for (const blocked of [
    'cut', 'paste', 'paste-here', 'paste-in-place', 'paste-to-replace', 'paste-over-selection', 'paste-properties',
    'duplicate', 'delete', 'group', 'rename', 'auto-layout', 'create-component', 'flatten',
    'hide-selection', 'show-selection',
  ] as const) {
    const item = items.find(entry => entry.command === blocked)
    expect(item?.disabled ?? true, blocked).toBe(true)
  }
  expect(items.find(item => item.command === 'unlock-selection')?.disabled).toBe(false)
})

test('#5187 locked component instance keeps Go to main component enabled', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc, ids } = componentFixture()
  doc.nodes[ids.a].name = 'LockedInst'
  doc.nodes[ids.a].locked = true
  const editor = track(new Editor(doc))
  editor.select([ids.a])

  const item = canvasContextItems(editor, figmaContext).find(entry => entry.command === 'go-to-main-component')
  expect(item).toBeDefined()
  expect(item?.disabled).toBe(false)
})

test('#5187 nested child frame in a non-page/non-section container cannot Convert to section', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Nested section menu')
  const outer = node('frame', 0, 0, 240, 160)
  const nested = node('frame', 10, 10, 80, 60)
  outer.children = [nested.id]
  doc.nodes = { [outer.id]: outer, [nested.id]: nested }
  doc.pages[0].children = [outer.id]
  const editor = track(new Editor(doc))
  editor.select([nested.id])

  const nestedItem = canvasContextItems(editor, figmaContext).find(entry => entry.command === 'convert-section')
  expect(nestedItem?.disabled ?? true).toBe(true)

  editor.select([outer.id])
  const topItem = canvasContextItems(editor, figmaContext).find(entry => entry.command === 'convert-section')
  expect(topItem?.disabled).toBe(false)
})
