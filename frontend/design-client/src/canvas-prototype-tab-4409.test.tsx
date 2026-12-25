import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { setPrototypeTab } from './prototype-chrome'
import { shortcutPreference } from './shortcut-preference'
import { applyInterfaceLayout } from './interface-layout'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  localStorage.clear()
  shortcutPreference.set('figma-like')
  applyInterfaceLayout('figma')
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  setPrototypeTab('design')
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); setPrototypeTab('design'); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}
function key(value: string, options: KeyboardEventInit = {}, target: EventTarget = host()) {
  const event = new KeyboardEvent('keydown', { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event)
  return event
}

test('#4409 switching to design clears selected prototype link so Backspace deletes the selected layer', async () => {
  const doc = blank('Proto tab')
  doc.schemaVersion = 35
  const f1 = node('frame', 50, 50, 160, 200); f1.name = 'Frame 1'
  const f2 = node('frame', 350, 50, 160, 200); f2.name = 'Frame 2'
  doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
  doc.pages[0].children = [f1.id, f2.id]
  doc.prototype = {
    flows: [{ id: 'flow-1', name: 'Flow 1', startNode: f1.id }],
    interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'none' }] }] },
  }
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editor.select([f1.id])
  setPrototypeTab('prototype')
  await act(async () => {
    root.render(<Canvas editor={editor} inspectorVisible={false} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const hitPath = mount.querySelector<SVGPathElement>('[data-testid="prototype-link"] path')!
  expect(hitPath).toBeTruthy()
  await act(async () => pointer(hitPath, 'pointerdown', 280, 150))
  expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).toBeTruthy()
  await act(async () => setPrototypeTab('design'))
  expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).toBeNull()
  host().focus()
  await act(async () => key('Backspace'))
  expect(editor.state.doc.nodes[f1.id]).toBeUndefined()
})


test('Design tab keeps the selected frame connector visible without opening the prototype popover', async () => {
  applyInterfaceLayout('sketch')
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Design connector')
  doc.schemaVersion = 35
  const f1 = node('frame', 50, 50, 160, 200); f1.name = 'Frame 1'
  const f2 = node('frame', 350, 50, 160, 200); f2.name = 'Frame 2'
  doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
  doc.pages[0].children = [f1.id, f2.id]
  doc.prototype = { interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'none' }] }] } }
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editor.select([f1.id])
  setPrototypeTab('design')
  await act(async () => {
    root.render(<Canvas editor={editor} inspectorVisible={false} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const link = mount.querySelector('[data-testid="prototype-link"]')
  expect(link?.getAttribute('data-link-id')).toBe(`${f1.id}:0:0`)
  expect(link?.querySelector('path')?.getAttribute('d')).toBeTruthy()
  const connectedHead = mount.querySelector('[data-testid="sketch-wire-head"]')
  expect(connectedHead?.closest('[data-wire-source]')?.getAttribute('data-wire-source')).toBe(f1.id)
  // Design-only Sketch displays the existing connection head, not new edge handles.
  expect(mount.querySelector('[data-testid="prototype-wire-handle"]')).toBeNull()
  expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).toBeNull()
})
