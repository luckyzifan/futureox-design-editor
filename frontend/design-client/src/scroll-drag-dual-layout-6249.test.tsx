// @vitest-environment jsdom
// #6249: shared footer[hidden] hiding, dark rich-text error tokens, and layer
// reorder edge auto-scroll clamping. CSS contracts + jsdom DOM tests only; no
// Electron/GPU acceptance claim.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Root as CssRoot, type Rule } from 'postcss'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { Layers } from './Layers'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

const readCss = (rel: string): CssRoot => postcss.parse(readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
const stylesCss = readCss('./styles.css')
const figmaCss = readCss('./figma-editor-workspace.css')
const normSelector = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declarations = (rule: Rule) => Object.fromEntries(rule.nodes
  .filter((node): node is Declaration => node.type === 'decl')
  .map(node => [node.prop, node.value]))
function findRules(css: CssRoot, predicate: (selector: string) => boolean) {
  const found: Rule[] = []
  css.walkRules(rule => { if (predicate(normSelector(rule))) found.push(rule) })
  return found
}

test('#6249 common stylesheet hides hidden status footer in both Figma and Sketch layouts', () => {
  const rules = findRules(stylesCss, selector => selector === '.editor-shell > footer[hidden]')
  expect(rules).toHaveLength(1)
  expect(rules[0].selector).not.toContain('data-ui-mode')
  const display = rules[0].nodes.find((node): node is Declaration => node.type === 'decl' && node.prop === 'display')
  expect(display?.value).toBe('none')
  expect(display?.important).toBe(true)
})

test('#6249 rich-text error bar uses danger badge tokens in light and dark chrome', () => {
  const errorRules = findRules(stylesCss, selector => selector === '.rich-text-editor .rich-text-error')
  expect(errorRules).toHaveLength(1)
  const error = declarations(errorRules[0])
  expect(error).toMatchObject({
    border: '1px solid var(--badge-danger-border)',
    background: 'var(--badge-danger-bg)',
    color: 'var(--badge-danger-fg)',
  })
  for (const hardcoded of ['#fecaca', '#fff1f2', '#b42318'])
    expect(JSON.stringify(error)).not.toContain(hardcoded)

  const root = findRules(stylesCss, selector => selector === ':root')
    .find(rule => '--badge-danger-bg' in declarations(rule))!
  expect(declarations(root)['--badge-danger-border']).toBe('#fecaca')

  const sketchDark = findRules(stylesCss, selector => selector === ':root[data-sketch-appearance="dark"]')
    .find(rule => '--badge-danger-bg' in declarations(rule))!
  expect(declarations(sketchDark)['--badge-danger-border']).toBe('#7f2a2f')

  const figmaDark = findRules(figmaCss, selector => selector === ':root[data-figma-appearance="dark"]')
    .find(rule => '--badge-danger-bg' in declarations(rule))!
  expect(declarations(figmaDark)['--badge-danger-border']).toBe('#7f2a2f')
})

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined
const originals = {
  setPointerCapture: HTMLElement.prototype.setPointerCapture,
  hasPointerCapture: HTMLElement.prototype.hasPointerCapture,
  releasePointerCapture: HTMLElement.prototype.releasePointerCapture,
  elementFromPoint: document.elementFromPoint,
  scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight'),
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight'),
}

beforeEach(() => {
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  const captured = new Map<HTMLElement, Set<number>>()
  HTMLElement.prototype.setPointerCapture = function (id: number) {
    let set = captured.get(this)
    if (!set) { set = new Set(); captured.set(this, set) }
    set.add(id)
  }
  HTMLElement.prototype.hasPointerCapture = function (id: number) { return captured.get(this)?.has(id) ?? false }
  HTMLElement.prototype.releasePointerCapture = function (id: number) { captured.get(this)?.delete(id) }
  interfacePreference.reset()
})

afterEach(async () => {
  vi.useRealTimers()
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
  if (originals.setPointerCapture) HTMLElement.prototype.setPointerCapture = originals.setPointerCapture
  else delete (HTMLElement.prototype as Partial<HTMLElement>).setPointerCapture
  if (originals.hasPointerCapture) HTMLElement.prototype.hasPointerCapture = originals.hasPointerCapture
  else delete (HTMLElement.prototype as Partial<HTMLElement>).hasPointerCapture
  if (originals.releasePointerCapture) HTMLElement.prototype.releasePointerCapture = originals.releasePointerCapture
  else delete (HTMLElement.prototype as Partial<HTMLElement>).releasePointerCapture
  if (originals.elementFromPoint) document.elementFromPoint = originals.elementFromPoint
  else delete (document as Partial<Document>).elementFromPoint
  if (originals.scrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originals.scrollHeight)
  if (originals.clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originals.clientHeight)
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

function pointerEvent(type: string, clientX: number, clientY: number, pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  return event
}

function rect(top: number, height: number, left = 0, width = 230): DOMRect {
  return { left, right: left + width, top, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

function buildRowsDoc(count = 40) {
  const doc = blank('LayerDragRows')
  const ids: string[] = []
  for (let index = 0; index < count; index++) {
    const item = node('rectangle', 0, index * 10, 40, 8)
    item.name = `Rect ${index}`
    doc.nodes[item.id] = item
    ids.push(item.id)
  }
  doc.pages[0].children = ids
  return { doc, ids }
}

async function mountLayers(target: Editor) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Layers editor={target} />) })
}

function setupScrollableList(rowHeight = 25) {
  const listEl = document.querySelector<HTMLDivElement>('.layer-list')!
  const innerEl = listEl.firstElementChild as HTMLDivElement
  const rowCount = 40
  let scrollTop = 0
  Object.defineProperty(listEl, 'clientHeight', { value: 500, configurable: true })
  Object.defineProperty(listEl, 'scrollHeight', { value: rowCount * rowHeight, configurable: true })
  Object.defineProperty(listEl, 'scrollTop', {
    get: () => scrollTop,
    set: (value: number) => { scrollTop = value },
    configurable: true,
  })
  listEl.getBoundingClientRect = () => rect(0, 500)
  innerEl.getBoundingClientRect = () => rect(-scrollTop, rowCount * rowHeight)
  document.elementFromPoint = () => innerEl
  return {
    listEl,
    innerEl,
    getScrollTop: () => scrollTop,
    setScrollTop: (value: number) => { scrollTop = value },
  }
}

test('#6249 layer reorder keeps auto-scrolling and the end drop target 1px past the list bottom edge', async () => {
  vi.useFakeTimers()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc } = buildRowsDoc()
  editor = new Editor(doc)
  await mountLayers(editor)
  const { listEl, getScrollTop } = setupScrollableList()
  const rowsBefore = [...listEl.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  const draggedRow = rowsBefore[0]
  const draggedId = draggedRow.dataset.layerId!

  await act(async () => {
    draggedRow.dispatchEvent(pointerEvent('pointerdown', 60, 12))
  })
  await act(async () => {
    window.dispatchEvent(pointerEvent('pointermove', 60, 501))
  })
  // The pointer is 1px below the 500px list; the drop target must survive.
  expect(listEl.querySelector('[data-drop-position]')).not.toBeNull()

  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(getScrollTop()).toBeGreaterThan(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(getScrollTop()).toBe(500)
  expect(listEl.querySelector('.layer-drop-bottom')).not.toBeNull()

  await act(async () => {
    window.dispatchEvent(pointerEvent('pointerup', 60, 501))
  })
  const rowsAfter = [...listEl.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  expect(rowsAfter[rowsAfter.length - 1]?.dataset.layerId).toBe(draggedId)
})

test('#6249 layer reorder clamps at the list top without a cross-page target and auto-scrolls up', async () => {
  vi.useFakeTimers()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc } = buildRowsDoc()
  editor = new Editor(doc)
  await mountLayers(editor)
  const { listEl, getScrollTop, setScrollTop } = setupScrollableList(32)

  setScrollTop(400)
  await act(async () => {
    listEl.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  const visibleRow = [...listEl.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter(row => {
    const match = /translate3d\(0,\s*([-0-9.]+)px/.exec(row.style.transform)
    const top = match ? Number(match[1]) : Number.NaN
    return top >= 400 && top < 500
  }).at(-1)!
  expect(visibleRow).toBeDefined()
  const draggedId = visibleRow.dataset.layerId!

  await act(async () => {
    visibleRow.dispatchEvent(pointerEvent('pointerdown', 60, 12))
  })
  await act(async () => {
    window.dispatchEvent(pointerEvent('pointermove', 60, -1))
  })
  expect(listEl.querySelector('[data-drop-position]')).not.toBeNull()

  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(getScrollTop()).toBeLessThan(400)
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(getScrollTop()).toBe(0)
  expect(listEl.querySelector<HTMLElement>('[role="treeitem"]')?.getAttribute('data-drop-position')).toBe('above')

  await act(async () => {
    window.dispatchEvent(pointerEvent('pointerup', 60, -1))
  })
  expect(listEl.querySelector<HTMLElement>('[role="treeitem"]')?.dataset.layerId).toBe(draggedId)
})

test('#6249 layer reorder still cancels outside a bounded horizontal tolerance', async () => {
  vi.useFakeTimers()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc } = buildRowsDoc()
  editor = new Editor(doc)
  await mountLayers(editor)
  const { listEl, getScrollTop } = setupScrollableList(32)
  const rowsBefore = [...listEl.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  const draggedRow = rowsBefore[0]
  const childrenBefore = [...editor.state.doc.pages[0].children]

  await act(async () => {
    draggedRow.dispatchEvent(pointerEvent('pointerdown', 60, 12))
  })
  await act(async () => {
    window.dispatchEvent(pointerEvent('pointermove', 260, 501))
  })
  expect(listEl.querySelector('[data-drop-position]')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(getScrollTop()).toBe(0)

  await act(async () => {
    window.dispatchEvent(pointerEvent('pointerup', 260, 501))
  })
  expect(editor.state.doc.pages[0].children).toEqual(childrenBefore)
})
