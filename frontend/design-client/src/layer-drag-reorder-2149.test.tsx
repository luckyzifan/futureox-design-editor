// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Layers } from './Layers'
import { layerDropPlan, layerDropPosition } from './layer-drop'
import { layerTreeRows } from './layer-tree'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}

function threeFrameFixture() {
  const doc = blank()
  const f1 = node('frame', 0, 0, 1440, 1024)
  f1.name = '01_Dashboard'
  const f2 = node('frame', 1600, 0, 1440, 1024)
  f2.name = '02_E-Commerce_Products'
  const f3 = node('frame', 3200, 0, 1440, 1024)
  f3.name = '03_E-Commerce_Products_Quick Add'
  doc.nodes = { [f1.id]: f1, [f2.id]: f2, [f3.id]: f3 }
  // Storage order is back-to-front; displayed layer list is front-to-back: 01, 02, 03.
  doc.pages[0].children = [f3.id, f2.id, f1.id]
  return { doc, f1, f2, f3, page: doc.pages[0].id }
}

const displayedNames = (editor: Editor) =>
  layerTreeRows(editor.state.doc, editor.state.page, { rootFramesOpen: false, overrides: new Map() }, '', true)
    .map(row => editor.state.doc.nodes[row.id].name)

afterEach(() => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  document.body.innerHTML = ''
})

test('issue #2149: no-op drop above next sibling is rejected without creating an undo entry', () => {
  const f = threeFrameFixture()
  const editor = new Editor(f.doc)
  try {
    expect(displayedNames(editor)).toEqual([
      '01_Dashboard',
      '02_E-Commerce_Products',
      '03_E-Commerce_Products_Quick Add',
    ])
    // Dropping 01 above 02 keeps 01 in the exact same slot.
    expect(layerDropPlan(editor.state.doc, f.page, [f.f1.id], f.f2.id, 'above', editor.parentMap(), true)).toBeUndefined()
    const versionBefore = editor.state.version
    editor.reparentMany([f.f1.id], f.page, undefined)
    expect(editor.state.version).toBe(versionBefore)

    // Dropping 01 below 02 produces 02, 01, 03 (and undo restores 01, 02, 03).
    const plan = layerDropPlan(editor.state.doc, f.page, [f.f1.id], f.f2.id, 'below', editor.parentMap(), true)!
    expect(plan).toEqual({ parent: f.page, before: f.f2.id })
    editor.reparentMany([f.f1.id], plan.parent, plan.before)
    expect(displayedNames(editor)).toEqual([
      '02_E-Commerce_Products',
      '01_Dashboard',
      '03_E-Commerce_Products_Quick Add',
    ])
    editor.undo()
    expect(displayedNames(editor)).toEqual([
      '01_Dashboard',
      '02_E-Commerce_Products',
      '03_E-Commerce_Products_Quick Add',
    ])
    editor.redo()
    expect(displayedNames(editor)).toEqual([
      '02_E-Commerce_Products',
      '01_Dashboard',
      '03_E-Commerce_Products_Quick Add',
    ])
  } finally {
    editor.dispose()
  }
})

test('issue #2149: dragging 01_Dashboard below 02 in Figma Layers resolves to 02, 01, 03 even when pointer drifts into list padding and suppresses trailing click', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const f = threeFrameFixture()
  const editor = new Editor(f.doc)
  const mount = document.createElement('div')
  document.body.appendChild(mount)
  const root = createRoot(mount)

  const originalElementFromPoint = document.elementFromPoint
  const originalSetPointerCapture = HTMLElement.prototype.setPointerCapture
  const originalHasPointerCapture = HTMLElement.prototype.hasPointerCapture
  const originalReleasePointerCapture = HTMLElement.prototype.releasePointerCapture
  const captured = new Map<HTMLElement, Set<number>>()
  HTMLElement.prototype.setPointerCapture = function (id: number) {
    let set = captured.get(this)
    if (!set) { set = new Set(); captured.set(this, set) }
    set.add(id)
  }
  HTMLElement.prototype.hasPointerCapture = function (id: number) {
    return captured.get(this)?.has(id) ?? false
  }
  HTMLElement.prototype.releasePointerCapture = function (id: number) {
    captured.get(this)?.delete(id)
  }

  try {
    act(() => { root.render(<Layers editor={editor} />) })

    const listEl = mount.querySelector<HTMLDivElement>('.layer-list')!
    const innerEl = listEl.firstElementChild as HTMLDivElement
    const row1 = mount.querySelector<HTMLDivElement>(`[data-layer-id="${f.f1.id}"]`)!
    const row2 = mount.querySelector<HTMLDivElement>(`[data-layer-id="${f.f2.id}"]`)!
    const row3 = mount.querySelector<HTMLDivElement>(`[data-layer-id="${f.f3.id}"]`)!

    const rect = (top: number, height: number): DOMRect => ({
      left: 0, right: 240, top, bottom: top + height, width: 240, height, x: 0, y: top, toJSON: () => ({}),
    })
    listEl.getBoundingClientRect = () => rect(100, 300)
    innerEl.getBoundingClientRect = () => rect(100, 96)
    row1.getBoundingClientRect = () => rect(100, 32)
    row2.getBoundingClientRect = () => rect(132, 32)
    row3.getBoundingClientRect = () => rect(164, 32)

    // Simulate pointer drifting into .layer-list padding where elementFromPoint hits listEl, not a row.
    // y = 160 is at 28/32 = 0.875 of row 2 (02_E-Commerce_Products) -> must resolve to 'below' 02, NOT bottom of page.
    document.elementFromPoint = () => listEl

    expect(layerDropPosition(true, 0.72)).toBe('below')
    expect(layerDropPosition(true, 0.28)).toBe('above')

    const pointerEvent = (type: string, clientX: number, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      return event
    }

    act(() => {
      row1.dispatchEvent(pointerEvent('pointerdown', 80, 116))
    })
    act(() => {
      row1.dispatchEvent(pointerEvent('pointermove', 3, 160))
    })
    act(() => {
      row1.dispatchEvent(pointerEvent('pointerup', 3, 160))
    })

    // Trailing synthetic click landing on row3 right after pointerup must NOT steal selection to 03.
    act(() => {
      row3.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    })

    expect(displayedNames(editor)).toEqual([
      '02_E-Commerce_Products',
      '01_Dashboard',
      '03_E-Commerce_Products_Quick Add',
    ])
    expect(editor.state.selection).toEqual([f.f1.id])

    // A drag can end without the browser emitting a click. A deliberate press
    // immediately afterward must still reach its target.
    const toolbar = document.createElement('button')
    mount.append(toolbar)
    let clicks = 0
    toolbar.addEventListener('click', () => { clicks++ })
    act(() => {
      row1.dispatchEvent(pointerEvent('pointerdown', 80, 148))
      row1.dispatchEvent(pointerEvent('pointermove', 3, 160))
      row1.dispatchEvent(pointerEvent('pointerup', 3, 160))
      toolbar.dispatchEvent(pointerEvent('pointerdown', 400, 60))
      toolbar.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    })
    expect(clicks).toBe(1)

    editor.undo()
    expect(displayedNames(editor)).toEqual([
      '01_Dashboard',
      '02_E-Commerce_Products',
      '03_E-Commerce_Products_Quick Add',
    ])
  } finally {
    document.elementFromPoint = originalElementFromPoint
    HTMLElement.prototype.setPointerCapture = originalSetPointerCapture
    HTMLElement.prototype.hasPointerCapture = originalHasPointerCapture
    HTMLElement.prototype.releasePointerCapture = originalReleasePointerCapture
    act(() => { root.unmount() })
    editor.dispose()
  }
})

test('issue #1826: Sketch name drag through the virtual spacer selects a range, Escape restores it without reparenting', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const {doc} = threeFrameFixture()
  const editor = new Editor(doc)
  const mount = document.body.appendChild(document.createElement('div'))
  const root = createRoot(mount)
  const original = document.elementFromPoint
  const send = (target: Element, type: string, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 60, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    act(() => { target.dispatchEvent(event) })
  }
  try {
    act(() => { root.render(<Layers editor={editor} />) })
    const list = mount.querySelector<HTMLElement>('.layer-list')!
    const spacer = list.firstElementChild as HTMLElement
    const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-layer-id]'))
    expect(rows).toHaveLength(3)
    const first = rows[0], name = first.querySelector('.layer-name')!
    const ids = rows.map(row => row.dataset.layerId!)
    list.getBoundingClientRect = spacer.getBoundingClientRect = () => ({
      left: 0, right: 240, top: 100, bottom: 175, width: 240, height: 75, x: 0, y: 100, toJSON() {},
    })
    let held = false
    first.setPointerCapture = () => { held = true }
    first.hasPointerCapture = () => held
    first.releasePointerCapture = () => { held = false }
    document.elementFromPoint = () => spacer
    act(() => editor.select([ids[0]]))
    const before = editor.state.doc
    send(name, 'pointerdown', 112)
    send(first, 'pointermove', 138)
    expect(editor.state.selection).toEqual(ids.slice(0, 2))
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(editor.state.selection).toEqual([ids[0]])
    send(name, 'pointerdown', 112)
    send(first, 'pointerup', 138)
    expect(editor.state.selection).toEqual(ids.slice(0, 2))
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally {
    document.elementFromPoint = original
    act(() => root.unmount())
    editor.dispose()
  }
})
