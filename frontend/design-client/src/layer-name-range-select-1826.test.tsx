// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Layers } from './Layers'
import { blank, node, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}

// jsdom has no pointer capture or hit testing; capture is a set and the row
// under the pointer comes from the rects the test gives each row.
const real = {
  elementFromPoint: document.elementFromPoint,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  setPointerCapture: HTMLElement.prototype.setPointerCapture,
  hasPointerCapture: HTMLElement.prototype.hasPointerCapture,
  releasePointerCapture: HTMLElement.prototype.releasePointerCapture,
}
const captured = new Map<HTMLElement, Set<number>>()
HTMLElement.prototype.setPointerCapture = function (id) {
  let set = captured.get(this)
  if (!set) { set = new Set(); captured.set(this, set) }
  set.add(id)
}
HTMLElement.prototype.hasPointerCapture = function (id) { return captured.get(this)?.has(id) ?? false }
HTMLElement.prototype.releasePointerCapture = function (id) { captured.get(this)?.delete(id) }
// Keyboard range selection moves focus on the next frame, which never arrives here.
globalThis.requestAnimationFrame = (() => 1) as typeof requestAnimationFrame
globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame

const ROW = 32

// The #1826 report: Wash above two groups, Stack and Art, both collapsed.
function atelierFixture() {
  const doc = blank()
  const wash = node('rectangle', 40, 40, 320, 200)
  wash.name = 'Wash'
  const plate = node('rectangle', 40, 300, 120, 120)
  plate.name = 'Plate'
  const stack = node('group', 40, 300, 120, 120)
  stack.name = 'Stack'
  stack.children = [plate.id]
  const print = node('rectangle', 220, 300, 160, 160)
  print.name = 'Print'
  const art = node('group', 220, 300, 160, 160)
  art.name = 'Art'
  art.children = [print.id]
  doc.nodes = { [wash.id]: wash, [plate.id]: plate, [stack.id]: stack, [print.id]: print, [art.id]: art }
  // Storage order is back-to-front; the displayed list is front-to-back: Wash, Stack, Art.
  doc.pages[0].children = [art.id, stack.id, wash.id]
  return { doc, wash, stack, art, plate, print }
}

type Fixture = ReturnType<typeof atelierFixture>

async function mountLayers(uiMode: 'sketch' | 'figma') {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  const f = atelierFixture()
  const editor = new Editor(f.doc)
  const mount = document.createElement('div')
  document.body.appendChild(mount)
  const root = createRoot(mount)
  await act(async () => { root.render(<Layers editor={editor} />) })
  const list = mount.querySelector<HTMLDivElement>('.layer-list')!
  const rect = (top: number, height: number): DOMRect => ({
    left: 0, right: 240, top, bottom: top + height, width: 240, height, x: 0, y: top, toJSON: () => ({}),
  })
  list.getBoundingClientRect = () => rect(100, 3 * ROW)
  const tops = new Map<HTMLElement, number>()
  document.elementFromPoint = ((_x: number, y: number) =>
    [...tops].find(([, top]) => y >= top && y < top + ROW)?.[0] ?? list) as typeof document.elementFromPoint

  const row = (n: DesignNode) => mount.querySelector<HTMLDivElement>(`[data-layer-id="${n.id}"]`)!
  const name = (n: DesignNode) => row(n).querySelector<HTMLElement>('.layer-name:not(.layer-rename)')!
  const icon = (n: DesignNode) => row(n).querySelector<SVGElement>('svg:not(.disclosure svg)')!
  // Rows are absolutely positioned in displayed order.
  const place = () => {
    tops.clear()
    ;[...mount.querySelectorAll<HTMLElement>('[data-layer-id]')].forEach((element, index) => {
      tops.set(element, 100 + index * ROW)
      element.getBoundingClientRect = () => rect(100 + index * ROW, ROW)
    })
  }
  place()
  for (const group of [f.stack, f.art]) {
    if (row(group).getAttribute('aria-expanded') === 'true') {
      await act(async () => { row(group).querySelector<HTMLButtonElement>('.disclosure')!.click() })
    }
  }
  place()
  const names = () => [...mount.querySelectorAll('[data-layer-id]')].map(element => element.getAttribute('aria-label'))
  const y = (n: DesignNode, fraction = 0.5) => 100 + names().indexOf(n.name) * ROW + fraction * ROW

  const pointer = (type: string, clientX: number, clientY: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    return event
  }
  // A press, a drag and a release, as pointer capture delivers them to the
  // pressed row. An unreleased press is followed by its row.
  const rowOf = (target: Element) => target.closest<HTMLElement>('[data-layer-id]')!
  const middleOf = (target: Element) => tops.get(rowOf(target))! + ROW / 2
  const press = (target: Element) =>
    act(() => { target.dispatchEvent(pointer('pointerdown', 80, middleOf(target))) })
  const moveTo = (pressed: Element, clientY: number) =>
    act(() => { rowOf(pressed).dispatchEvent(pointer('pointermove', 80, clientY)) })
  const release = (pressed: Element, clientY = middleOf(pressed)) =>
    act(() => { rowOf(pressed).dispatchEvent(pointer('pointerup', 80, clientY)) })
  const click = (target: Element, init: { shiftKey?: boolean } = {}) => {
    press(target); release(target)
    act(() => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, ...init })) })
  }
  const key = (n: DesignNode, key: string, shiftKey = false) =>
    act(() => { row(n).dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })) })

  const close = async () => {
    await act(async () => { root.unmount() })
    editor.dispose()
  }
  return { f, editor, mount, row, name, icon, names, place, y, press, moveTo, release, click, key, close, root }
}

afterEach(() => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  captured.clear()
  document.body.innerHTML = ''
  document.elementFromPoint = real.elementFromPoint
  globalThis.requestAnimationFrame = real.requestAnimationFrame
  globalThis.cancelAnimationFrame = real.cancelAnimationFrame
})

test('issue #1826: Sketch drags from a layer name select the contiguous rows and never move the layers', async () => {
  const h = await mountLayers('sketch')
  try {
    const { editor, f } = h
    expect(h.names()).toEqual(['Wash', 'Stack', 'Art'])
    const document_ = editor.state.doc
    const pageBefore = [...document_.pages[0].children]
    const parents = editor.parentMap()

    await h.click(h.name(f.wash))
    expect(editor.state.selection).toEqual([f.wash.id])
    const version = editor.state.version

    h.press(h.name(f.wash))
    h.moveTo(h.name(f.wash), h.y(f.stack))
    // The range follows the pointer while the button is held.
    expect(editor.state.selection).toEqual([f.wash.id, f.stack.id])
    expect(h.row(f.wash).getAttribute('data-drop-position')).toBeNull()
    h.moveTo(h.name(f.wash), h.y(f.art))
    expect(editor.state.selection).toEqual([f.wash.id, f.stack.id, f.art.id])
    h.release(h.name(f.wash), h.y(f.art))

    expect(editor.state.selection).toEqual([f.wash.id, f.stack.id, f.art.id])
    expect(editor.state.doc).toBe(document_)
    expect([...editor.state.doc.pages[0].children]).toEqual(pageBefore)
    for (const n of [f.wash, f.stack, f.art]) {
      expect(editor.parentMap().get(n.id)).toBe(parents.get(n.id))
      expect(h.row(n).getAttribute('aria-level')).toBe('1')
    }
    expect(h.names()).toEqual(['Wash', 'Stack', 'Art'])
    // Selecting is not an edit: no history entry and no revision.
    expect(editor.state.version).toBe(version)

    // Upward: Art is pressed, Stack is reached.
    await h.click(h.name(f.art))
    expect(editor.state.selection).toEqual([f.art.id])
    h.press(h.name(f.art))
    h.moveTo(h.name(f.art), h.y(f.stack))
    expect(editor.state.selection).toEqual([f.stack.id, f.art.id])
    h.release(h.name(f.art), h.y(f.stack))
    expect(editor.state.selection).toEqual([f.stack.id, f.art.id])

    // The drag origin stays the range anchor, so keyboard range selection
    // continues from it.
    await h.click(h.name(f.wash))
    h.press(h.name(f.wash))
    h.moveTo(h.name(f.wash), h.y(f.stack))
    h.release(h.name(f.wash), h.y(f.stack))
    expect(editor.state.selection).toEqual([f.wash.id, f.stack.id])
    h.key(f.wash, 'ArrowDown', true)
    expect(editor.state.selection).toEqual([f.wash.id, f.stack.id])
    h.key(f.stack, 'ArrowDown', true)
    expect(editor.state.selection).toEqual([f.wash.id, f.stack.id, f.art.id])
    h.key(f.art, 'ArrowUp', true)
    expect(editor.state.selection).toEqual([f.wash.id, f.stack.id])
    h.key(f.stack, 'ArrowDown')
    expect(editor.state.selection).toEqual([f.art.id])

    expect(editor.state.doc).toBe(document_)
    expect(editor.state.version).toBe(version)
    expect([...editor.state.doc.pages[0].children]).toEqual(pageBefore)
    expect(h.names()).toEqual(['Wash', 'Stack', 'Art'])
  } finally {
    await h.close()
  }
})

test('issue #1826: cancelling a Sketch name drag restores the selection it started from', async () => {
  const h = await mountLayers('sketch')
  try {
    const { editor, f } = h
    const pageBefore = [...editor.state.doc.pages[0].children]
    const parents = editor.parentMap()
    for (const cancel of [
      () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) },
      () => { h.row(f.wash).dispatchEvent(new MouseEvent('pointercancel', { bubbles: true, cancelable: true, button: 0 })) },
      () => { window.dispatchEvent(new Event('blur')) },
    ]) {
      await h.click(h.name(f.wash))
      h.press(h.name(f.wash))
      h.moveTo(h.name(f.wash), h.y(f.stack))
      expect(editor.state.selection).toEqual([f.wash.id, f.stack.id])
      act(cancel)
      expect(editor.state.selection).toEqual([f.wash.id])
      // The cancelled gesture leaves no live drag: a later move does nothing.
      h.moveTo(h.name(f.wash), h.y(f.art))
      expect(editor.state.selection).toEqual([f.wash.id])
    }
    expect([...editor.state.doc.pages[0].children]).toEqual(pageBefore)
    expect(editor.parentMap().get(f.wash.id)).toBe(parents.get(f.wash.id))
    expect(h.names()).toEqual(['Wash', 'Stack', 'Art'])
  } finally {
    await h.close()
  }
})

test('issue #1826: the Sketch icon area still reorders, and Figma still reorders from the name', async () => {
  const sketch = await mountLayers('sketch')
  try {
    const { editor, f } = sketch
    await sketch.click(sketch.name(f.wash))
    expect(editor.state.selection).toEqual([f.wash.id])
    // Root layers belong to the page.
    const root = editor.parentMap().get(f.wash.id)
    // The middle band of a group nests the dragged layer.
    sketch.press(sketch.icon(f.wash))
    sketch.moveTo(sketch.icon(f.wash), sketch.y(f.stack))
    expect(editor.state.selection).toEqual([f.wash.id])
    expect(sketch.row(f.stack).getAttribute('data-drop-position')).toBe('inside')
    sketch.release(sketch.icon(f.wash), sketch.y(f.stack))
    expect(editor.parentMap().get(f.wash.id)).toBe(f.stack.id)
    expect(sketch.row(f.wash).getAttribute('aria-level')).toBe('2')
    // Stack opens on the drop and shows Wash above Plate.
    expect(sketch.names()).toEqual(['Stack', 'Wash', 'Plate', 'Art'])
    act(() => { editor.undo() })
    expect(editor.parentMap().get(f.wash.id)).toBe(root)
    expect(sketch.row(f.wash).getAttribute('aria-level')).toBe('1')
    expect(sketch.names().filter(name => ['Wash', 'Stack', 'Art'].includes(name!))).toEqual(['Wash', 'Stack', 'Art'])
  } finally {
    await sketch.close()
  }

  const figma = await mountLayers('figma')
  try {
    const { editor, f } = figma
    await figma.click(figma.name(f.wash))
    figma.press(figma.name(f.wash))
    figma.moveTo(figma.name(f.wash), figma.y(f.stack, 0.9))
    expect(editor.state.selection).toEqual([f.wash.id])
    expect(figma.row(f.stack).getAttribute('data-drop-position')).toBe('below')
    figma.release(figma.name(f.wash), figma.y(f.stack, 0.9))
    expect(figma.names()).toEqual(['Stack', 'Wash', 'Art'])
    // A same-level reorder keeps Wash on the page.
    expect(editor.parentMap().get(f.wash.id)).toBe(figma.editor.parentMap().get(figma.f.art.id))
    act(() => { editor.undo() })
    expect(figma.names()).toEqual(['Wash', 'Stack', 'Art'])
  } finally {
    await figma.close()
  }
})
