// @vitest-environment jsdom
// Focused mounted Canvas regressions for #5444 (no Electron/GPU acceptance).
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, defaultLayout, node, type DesignNode } from './model'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { figmaDevMode, resetFigmaDevMode } from './figma-dev-mode'
import { figmaDrawMode, setFigmaDrawMode } from './figma-toolbelt'
import { applyInterfaceLayout } from './interface-layout'
import { getAgentDock, resetAgentDockForTests } from './design-ai/design-agent-dock'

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
          computeBackend: 'cpu',
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
let editor: Editor
let frames: Map<number, FrameRequestCallback>
let errors: unknown[][]

beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  resetAgentDockForTests()
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  resetAgentDockForTests()
  document.body.replaceChildren()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function render(nodes: DesignNode[], roots = nodes.map(n => n.id)) {
  const doc = blank('Figma 5444 canvas')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  return editor.state.doc
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 5 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function press(key: string, code: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...options })
  await act(async () => {
    host().dispatchEvent(event)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  return event
}

test('⌘Enter routes to open-agent-entry instead of entering children; other modified Enter is not hijacked', async () => {
  const frame = node('frame', 80, 80, 200, 160)
  const child = node('rectangle', 20, 20, 60, 40)
  frame.children = [child.id]
  await render([frame, child], [frame.id])
  await act(async () => editor.select([frame.id]))
  const before = editor.state.doc
  await press('Enter', 'Enter', { metaKey: true })
  expect(getAgentDock().open).toBe(true)
  expect(editor.state.selection).toEqual([frame.id])
  expect(editor.state.doc).toBe(before)
  resetAgentDockForTests()
  await press('Enter', 'Enter', { altKey: true })
  await press('Enter', 'Enter', { ctrlKey: true })
  expect(editor.state.selection).toEqual([frame.id])
  expect(getAgentDock().open).toBe(false)
  expect(editor.state.doc).toBe(before)
})

test('Dev Mode shortcuts are table-driven, clear Draw/creative tools and block creative keys; Draw mode toggles by keyboard', async () => {
  const shape = node('rectangle', 100, 100, 80, 60)
  await render([shape])
  await act(async () => {
    editor.select([shape.id])
    setFigmaDrawMode(true)
    editor.set({ tool: 'brush' })
  })
  await press('D', 'KeyD', { shiftKey: true })
  expect(figmaDevMode()).toBe(true)
  expect(figmaDrawMode()).toBe(false)
  expect(editor.state.tool).toBe('select')
  for (const [letter, code] of [['r', 'KeyR'], ['f', 'KeyF'], ['o', 'KeyO'], ['l', 'KeyL'], ['p', 'KeyP'], ['t', 'KeyT'], ['k', 'KeyK'], ['i', 'KeyI'], ['b', 'KeyB'], ['q', 'KeyQ'], ['e', 'KeyE']] as const) {
    await press(letter, code)
    expect(editor.state.tool, letter).toBe('select')
  }
  await press('D', 'KeyD', { altKey: true, shiftKey: true })
  expect(figmaDevMode()).toBe(false)
  expect(figmaDrawMode()).toBe(true)
  await press('b', 'KeyB')
  expect(editor.state.tool).toBe('brush')
})

test('layout switch during a canvas drag cancels the gesture and leaves authored content intact', async () => {
  const shape = node('rectangle', 100, 100, 100, 80)
  const before = await render([shape])
  await act(async () => editor.select([shape.id]))
  const from = { x: 150, y: 140 }
  await act(async () => pointer('pointerdown', from.x, from.y))
  await act(async () => pointer('pointermove', from.x + 45, from.y + 35, { buttons: 1 }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => {
    applyInterfaceLayout('sketch')
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toEqual(before)
  await act(async () => pointer('pointerup', from.x + 45, from.y + 35))
  expect(editor.state.doc).toEqual(before)
})

test('macOS drag modifiers: Figma Control enables Ignore auto layout across preview and commit, Figma Command inserts into flow, and Sketch Control stays in flow', async () => {
  const target = node('frame', 400, 100, 220, 200)
  target.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10], gap: 8 }
  const moving = node('rectangle', 100, 100, 60, 40)
  await render([target, moving], [target.id, moving.id])
  await act(async () => editor.select([moving.id]))
  // Figma macOS: Control (⌃) is the dedicated Ignore auto layout modifier (#7389).
  await act(async () => pointer('pointerdown', 130, 120))
  await act(async () => {
    pointer('pointermove', 450, 150, { buttons: 1, ctrlKey: true })
    const batch = [...frames.values()]; frames.clear()
    for (const fn of batch) fn(performance.now())
  })
  expect(editor.state.doc.nodes[moving.id].sizing?.absolute).toBe(true)
  await act(async () => pointer('pointerup', 450, 150, { ctrlKey: true }))
  expect(allParents(editor.state.doc).get(moving.id)).toBe(target.id)
  expect(editor.state.doc.nodes[moving.id].sizing?.absolute).toBe(true)

  // Figma macOS: Command (⌘) deep-nests into normal auto-layout flow (#7389).
  await act(async () => editor.undo())
  await act(async () => pointer('pointerdown', 130, 120))
  await act(async () => pointer('pointermove', 450, 150, { buttons: 1, metaKey: true }))
  await act(async () => pointer('pointerup', 450, 150, { metaKey: true }))
  expect(allParents(editor.state.doc).get(moving.id)).toBe(target.id)
  expect(editor.state.doc.nodes[moving.id].sizing?.absolute).not.toBe(true)

  // Sketch macOS: Control only disables snapping and never forces an absolute stack drop.
  await act(async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    editor.undo()
  })
  await act(async () => pointer('pointerdown', 130, 120))
  await act(async () => pointer('pointermove', 450, 150, { buttons: 1, ctrlKey: true }))
  await act(async () => pointer('pointerup', 450, 150, { ctrlKey: true }))
  expect(allParents(editor.state.doc).get(moving.id)).toBe(target.id)
  expect(editor.state.doc.nodes[moving.id].sizing?.absolute).not.toBe(true)
})
