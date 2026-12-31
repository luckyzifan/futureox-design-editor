// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { scene } from './geometry'
import { blank, node, uid } from './model'
import { PrototypeWire } from './PrototypeWire'
import { installTestGlobals } from './test-dom'

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id, pageId }: { id: string; pageId: string }) =>
    React.createElement('img', { 'data-target': id, 'data-page': pageId }),
}))

let root: Root
let host: HTMLDivElement
let editor: Editor
const view = { x: 10, y: -15, zoom: 2 }

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  editor?.dispose()
  host.remove()
  vi.unstubAllGlobals()
})

function setup(options: { second?: boolean; hidden?: boolean; locked?: boolean; preset?: boolean } = {}) {
  const doc = blank('Manual overlay')
  doc.schemaVersion = 39
  const frame = node('frame', 100, 50, 500, 400)
  const source = node('rectangle', 30, 40, 80, 50)
  const target = node('frame', 800, 40, 140, 100)
  const other = node('frame', 500, 300, 60, 40)
  frame.children = [source.id]
  frame.locked = !!options.locked
  target.visible = !options.hidden
  doc.pages[0].children = [frame.id, target.id]
  const pageId = uid()
  doc.pages.push({ id: pageId, name: 'Other', children: [other.id], background: '#ffffff' })
  doc.nodes = Object.fromEntries([frame, source, target, other].map(n => [n.id, n]))
  const position = { origin: options.preset ? 'center' as const : 'manual' as const,
    x: 18.5, y: -8, padding: 4, background: true, closeOnOutsideClick: true, backgroundOpacity: 0.5 }
  doc.prototype = { interactions: { [source.id]: [
    { trigger: 'click', actions: [{ kind: 'overlay', target: target.id, overlayPosition: position }] },
    { trigger: 'hover', actions: [{ kind: 'back' }] },
  ] } }
  if (options.second) doc.prototype.interactions[source.id][1].actions.push({
    kind: 'swap-overlay', target: other.id, overlayPosition: { ...position, x: -4, y: 32 },
  })
  editor = new Editor(doc)
  editor.select([source.id])
  const events = () => editor.state.doc.prototype!.interactions[source.id]
  const show = (props = {}) => act(() => {
    root.render(<PrototypeWire editor={editor} entries={scene(editor.state.doc, editor.state.page)}
      view={view} locale="en" {...props} />)
  })
  const ghost = () => host.querySelector<HTMLElement>('[data-testid="figma-overlay-preview"]')
  return { frame, source, target, other, pageId, events, show, ghost, position }
}

function pointer(el: HTMLElement, type: string, x = 20, y = 40, pointerId = 7, isPrimary = true) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })
  Object.assign(event, { pointerId, isPrimary })
  act(() => { el.dispatchEvent(event) })
}

test('manual ghost stays anchored to the selected trigger while hovering other layers and only commits on release', () => {
  const { show, ghost, target, events, position } = setup()
  show({ hoverId: target.id })
  const el = ghost()!
  expect(el).toBeTruthy()
  expect(el.querySelector('img')?.dataset.target).toBe(target.id)
  expect(el.style.transform).toBe('translate3d(307px, 149px, 0)')
  expect([el.style.width, el.style.height]).toEqual(['280px', '200px'])
  const before = editor.state.doc
  pointer(el, 'pointerdown')
  expect(editor.interactionActive).toBe(true)
  pointer(el, 'pointermove', 32, 24)
  expect(el.style.transform).toBe('translate3d(319px, 133px, 0)')
  expect(editor.state.doc).toBe(before)
  pointer(el, 'pointerup', 32, 24)
  expect(editor.interactionActive).toBe(false)
  expect(events()[0].actions[0].overlayPosition).toEqual({ ...position, x: 24.5, y: -16 })
  expect(editor.state.doc.nodes).toEqual(before.nodes)
  act(() => editor.undo())
  expect(events()[0].actions[0].overlayPosition).toEqual(position)
  expect(editor.canUndo).toBe(false)
  act(() => editor.redo())
  expect(events()[0].actions[0].overlayPosition?.x).toBe(24.5)
})

test('multiple manual actions require an explicit wire and update just that cross-page swap action', () => {
  const { show, ghost, source, other, pageId, events, position } = setup({ second: true })
  show()
  expect(ghost()).toBeNull()
  show({ selectedLinkId: source.id + ':1:0' })
  expect(ghost()).toBeNull()
  show({ selectedLinkId: source.id + ':1:1' })
  const el = ghost()!
  expect(el).toBeTruthy()
  expect(el.querySelector('img')?.dataset.page).toBe(pageId)
  expect(el.querySelector('img')?.dataset.target).toBe(other.id)
  pointer(el, 'pointerdown')
  pointer(el, 'pointerup', 16, 50)
  expect(events()[1].actions[1].overlayPosition).toEqual({ ...position, x: -6, y: 37 })
  expect(events()[0].actions[0].overlayPosition).toEqual(position)
  expect(events()[1].actions[0]).toEqual({ kind: 'back' })
})

test.each(['escape', 'blur', 'pointercancel', 'lostpointercapture', 'zoom', 'readonly', 'overflow', 'replaced'])(
  'abandons stale or invalid input without touching history or a newer transaction (%s)', reason => {
    const { show, ghost } = setup()
    show()
    const el = ghost()!
    expect(el).toBeTruthy()
    const before = editor.state.doc
    pointer(el, 'pointerdown', 20, 40, 5, false)
    expect(editor.interactionActive).toBe(false)
    pointer(el, 'pointerdown')
    pointer(el, 'pointermove', 30, 30)
    pointer(el, 'pointercancel', 20, 40, 5)
    expect(editor.interactionActive).toBe(true)
    if (reason === 'zoom') show({ view: { ...view, zoom: 3 } })
    else if (reason === 'readonly') act(() => editor.setMutationRestriction('locked'))
    else if (reason === 'replaced') act(() => { editor.cancel(); editor.begin('subsequent edit') })
    else if (reason === 'escape') act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    else if (reason === 'blur') act(() => { window.dispatchEvent(new Event('blur')) })
    else if (reason !== 'overflow') pointer(el, reason)
    pointer(el, 'pointerup', reason === 'overflow' ? 21_000_000 : 40, 10)
    expect(editor.interactionActive).toBe(reason === 'replaced')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  },
)

test.each([{ preset: true }, { hidden: true }, { locked: true }])('no ghost for ineligible connections %j', options => {
  const { show, ghost } = setup(options)
  show()
  expect(ghost()).toBeNull()
})

test('no Figma ghost for Sketch mode, hover alone, read-only or multi-selection', () => {
  const { show, ghost, source, frame } = setup()
  show({ sketch: true, overlayPreview: true })
  expect(ghost()).toBeNull()
  editor.select([])
  show({ hoverId: source.id })
  expect(ghost()).toBeNull()
  editor.select([source.id, frame.id])
  show({ hoverId: source.id })
  expect(ghost()).toBeNull()
  editor.select([source.id])
  editor.setMutationRestriction('immutable')
  show()
  expect(ghost()).toBeNull()
})
