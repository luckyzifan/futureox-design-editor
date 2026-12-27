// Mounted React / Editor regression. Native rendering is verified separately.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Layers } from './Layers'
import { LayerRowsCache } from './layer-tree'
import { Editor } from './engine'
import { blank, defaultLayout, node } from './model'
import { interfacePreference } from './interface-preference'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  return dom
})
bootstrap.window.close()
let dom: any, root: Root, editor: Editor
const frames: FrameRequestCallback[] = []
const flushFrames = () => { for (const frame of frames.splice(0)) frame(0) }
beforeEach(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://design.invalid' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'localStorage'])
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames.length = 0
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => { frames.push(frame); return frames.length }); vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank(), a = node('rectangle'), b = node('rectangle')
  a.name = '入库'; b.name = '控件'
  doc.nodes[a.id] = a; doc.nodes[b.id] = b
  doc.pages[0].children = [a.id]
  doc.pages.push({ ...doc.pages[0], id: 'f39cec26-ef11-44ae-bf82-ff4a77701201', name: '控件', children: [b.id] })
  editor = new Editor(doc); root = createRoot(document.getElementById('root')!)
  await act(async () => root.render(<Layers editor={editor} showPages={false} />))
})
afterEach(async () => { await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals() })
const search = () => document.querySelector<HTMLInputElement>('input[aria-label="搜索图层"]')!
async function query() {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), '入库')
    search().dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(search().value).toBe('入库')
}
test('page switching clears the previous filter and exposes the new page layers', async () => {
  await query()
  const list = document.querySelector<HTMLElement>('.layer-list')!; list.scrollTop = 700
  await act(async () => editor.set({ page: editor.state.doc.pages[1].id, selection: [] }))
  expect(search().value).toBe('')
  expect(list.scrollTop).toBe(0)
  expect(document.querySelector('[role="tree"]')!.textContent).toContain('控件')
})
test('replacing a workset with the same page identity clears its obsolete filter', async () => {
  await query()
  const next = structuredClone(editor.state.doc)
  next.nodes[next.pages[0].children[0]].name = '新工作集'
  await act(async () => { expect(editor.load(next)).toBe(true) })
  expect(search().value).toBe('')
  expect(document.querySelector('[role="tree"]')!.textContent).toContain('新工作集')
})
test('camera and selection updates within the same page retain the search', async () => {
  await query()
  await act(async () => editor.set({ view: { x: 500, y: -200, zoom: 32 }, selection: [editor.state.doc.pages[0].children[0]] }))
  expect(search().value).toBe('入库')
})

test('Figma and Sketch layer trees render distinct semantic icons and Figma purple component chrome', async () => {
  const doc = blank('Icons')
  doc.schemaVersion = 38
  const ellipse = node('ellipse'); ellipse.name = 'Ellipse'
  const line = node('line'); line.name = 'Line'
  const polygon = node('polygon'); polygon.name = 'Polygon'
  const star = node('star'); star.name = 'Star'
  const slice = node('slice'); slice.name = 'Slice'
  const section = node('section'); section.name = 'Section'
  const img = node('rectangle'); img.name = 'Photo'
  img.fills = [{ id: 'img-fill', kind: 'image', color: '#000000', opacity: 1, visible: true, angle: 0, stops: [], image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover', blend: 'normal' }]
  const baseLayout = { gap: 8, lineGap: 8, padding: [0, 0, 0, 0] as [number, number, number, number], wrap: false, justify: 'start' as const, align: 'start' as const, columns: 2, fillRows: false }
  const hStack = node('frame'); hStack.name = 'HStack'; hStack.layout = { ...baseLayout, mode: 'horizontal' }
  const vStack = node('frame'); vStack.name = 'VStack'; vStack.layout = { ...baseLayout, mode: 'vertical' }
  const gStack = node('frame'); gStack.name = 'Grid'; gStack.layout = { ...baseLayout, mode: 'grid' }
  const boolOp = node('rectangle'); boolOp.name = 'Op'
  const boolGroup = node('vector'); boolGroup.name = 'Bool'; boolGroup.booleanOperation = 'union'; boolGroup.children = [boolOp.id]
  const comp = node('frame'); comp.name = 'Button'; comp.component = { variants: {}, properties: {} }
  const inst = node('frame'); inst.name = 'Button Inst'; inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
  const all = [ellipse, line, polygon, star, slice, section, img, hStack, vStack, gStack, boolGroup, comp, inst]
  doc.nodes = Object.fromEntries([...all, boolOp].map(n => [n.id, n]))
  doc.pages[0].children = all.map(n => n.id)

  interfacePreference.set({ uiMode: 'figma' })
  await act(async () => { expect(editor.load(doc)).toBe(true) })
  const kindOf = (id: string) => document.querySelector(`[data-testid="layer-${id}"] [data-layer-type-icon]`)?.getAttribute('data-layer-icon-kind')
  expect(kindOf(ellipse.id)).toBe('ellipse')
  expect(kindOf(line.id)).toBe('line')
  expect(kindOf(polygon.id)).toBe('polygon')
  expect(kindOf(star.id)).toBe('star')
  expect(kindOf(slice.id)).toBe('slice')
  expect(kindOf(section.id)).toBe('section')
  expect(kindOf(img.id)).toBe('image')
  expect(kindOf(hStack.id)).toBe('auto-layout-horizontal')
  expect(kindOf(vStack.id)).toBe('auto-layout-vertical')
  expect(kindOf(gStack.id)).toBe('auto-layout-grid')
  expect(kindOf(boolGroup.id)).toBe('boolean')
  expect(kindOf(comp.id)).toBe('component')
  expect(kindOf(inst.id)).toBe('instance')

  const compRow = document.querySelector(`[data-testid="layer-${comp.id}"]`)!
  const instRow = document.querySelector(`[data-testid="layer-${inst.id}"]`)!
  expect(compRow.getAttribute('data-figma-component')).toBe('true')
  expect(instRow.getAttribute('data-figma-component')).toBe('true')
  expect(compRow.querySelector('[data-layer-type-icon]')?.getAttribute('stroke')).toContain('--figma-component-purple')
  expect(instRow.querySelector('[data-layer-type-icon]')?.getAttribute('stroke')).toContain('--figma-component-purple')

  await act(async () => interfacePreference.set({ uiMode: 'sketch' }))
  const sketchGlyphOf = (id: string) => document.querySelector(`[data-testid="layer-${id}"] [data-layer-type-icon]`)?.getAttribute('data-sketch-glyph')
  expect(sketchGlyphOf(line.id)).toBe('line')
  expect(sketchGlyphOf(polygon.id)).toBe('polygon')
  expect(sketchGlyphOf(star.id)).toBe('star')
  expect(kindOf(img.id)).toBe('image')
  expect(kindOf(boolGroup.id)).toBe('boolean')
})

test('Sketch empty filled containers keep their semantic icons instead of white thumbnails', async () => {
  const doc = blank('Empty containers')
  doc.schemaVersion = 38
  const frame = node('frame'); frame.name = 'Empty Frame'
  const vStack = node('frame'); vStack.name = 'Empty VStack'; vStack.layout = { ...defaultLayout(), mode: 'vertical' }
  const hStack = node('frame'); hStack.name = 'Empty HStack'; hStack.layout = { ...defaultLayout(), mode: 'horizontal' }
  const section = node('section'); section.name = 'Empty Section'
  const graphic = node('frame'); graphic.name = 'Empty Graphic'; graphic.graphic = true
  const all = [frame, vStack, hStack, section, graphic]
  doc.nodes = Object.fromEntries(all.map(n => [n.id, n]))
  doc.pages[0].children = all.map(n => n.id)
  await act(async () => { expect(editor.load(doc)).toBe(true) })
  const row = (n: typeof frame) => document.querySelector(`[data-testid="layer-${n.id}"]`)!
  expect(row(frame).querySelector('svg[data-sketch-glyph="frame"]')).not.toBeNull()
  expect(row(vStack).querySelector('svg[data-sketch-glyph="vertical"]')).not.toBeNull()
  expect(row(hStack).querySelector('svg[data-sketch-glyph="horizontal"]')).not.toBeNull()
  expect(row(graphic).querySelector('svg[data-sketch-glyph="graphic"]')).not.toBeNull()
  expect(row(section).querySelector('svg[data-layer-icon-kind="section"]')).not.toBeNull()
  for (const n of all) expect(row(n).querySelector('svg[viewBox="0 0 160 120"]')).toBeNull()
})

test('large virtual lists keep one tabbable row after the focused row scrolls away', async () => {
  const doc = blank('Large')
  const layers = Array.from({ length: 160 }, (_, index) => {
    const n = node('rectangle'); n.name = `Layer ${index}`; doc.nodes[n.id] = n; return n.id
  })
  doc.pages[0].children = layers
  await act(async () => { expect(editor.load(doc)).toBe(true) })
  const list = document.querySelector<HTMLElement>('.layer-list')!
  const rows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  const tabbable = () => rows().filter(row => row.tabIndex === 0)
  expect(tabbable()).toHaveLength(1)
  expect(rows()[0].style.top).toBe('0px')
  expect(rows()[0].style.transform).toBe('translate3d(0, 0px, 0)')
  const firstVisible = rows()[0].dataset.layerId
  await act(async () => rows()[0].click())
  expect(tabbable().map(row => row.dataset.layerId)).toEqual([firstVisible])
  list.scrollTop = 25 * 100
  await act(async () => { list.dispatchEvent(new Event('scroll')); flushFrames() })
  expect(tabbable()).toHaveLength(1)
  expect(tabbable()[0].dataset.layerId).not.toBe(firstVisible)
  expect(tabbable()[0].style.top).toBe('0px')
  expect(tabbable()[0].style.transform).toMatch(/^translate3d\(0, \d+px, 0\)$/)
})

test('type-filtered rows stay flat and do not recompute for disclosure expansion changes', async () => {
  const doc = blank('Type filter rows')
  const frame = node('frame'); frame.name = 'Frame'
  const text = node('text'); text.name = 'Text'
  const group = node('group'); group.name = 'Group'
  const nested = node('rectangle'); nested.name = 'Nested Shape'
  group.children = [nested.id]
  frame.children = [text.id, group.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text, [group.id]: group, [nested.id]: nested }
  doc.pages[0].children = [frame.id]
  await act(async () => { expect(editor.load(doc)).toBe(true) })
  const pill = document.querySelector<HTMLButtonElement>('.sketch-layer-filter-pill[data-layer-filter="shape"]')!
  const spy = vi.spyOn(LayerRowsCache.prototype, 'readFiltered')
  try {
    await act(async () => pill.click())
    const rows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].map(el => el.dataset.layerId)
    expect(rows()).toEqual([nested.id])
    const calls = spy.mock.calls.length
    expect(calls).toBeGreaterThan(0)
    await act(async () => { editor.select([nested.id]) })
    expect(rows()).toEqual([nested.id])
    expect(spy.mock.calls.length).toBe(calls)
  } finally { spy.mockRestore() }
})

test('large layer search echoes immediately, filters with the prebuilt index and preserves keyboard selection', async () => {
  const doc = blank('Large search')
  const frames = new Map<string, string>()
  for (let frameIndex = 0; frameIndex < 30; frameIndex++) {
    const frame = node('frame', frameIndex * 200, 0, 180, 120)
    frame.name = `Frame ${frameIndex}`
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    frames.set(frame.name, frame.id)
    for (let childIndex = 0; childIndex < 50; childIndex++) {
      const child = node('rectangle', 0, childIndex * 10, 100, 8)
      child.name = `Card ${childIndex} ${frameIndex * 50 + childIndex}`
      doc.nodes[child.id] = child
      frame.children.push(child.id)
    }
  }
  await act(async () => { expect(editor.load(doc)).toBe(true) })
  const input = document.querySelector<HTMLInputElement>('.sketch-layer-search input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Frame 1')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input.value).toBe('Frame 1')
  const rendered = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  expect(rendered.map(row => row.getAttribute('aria-label'))).toEqual([
    'Frame 19', 'Frame 18', 'Frame 17', 'Frame 16', 'Frame 15', 'Frame 14', 'Frame 13',
    'Frame 12', 'Frame 11', 'Frame 10', 'Frame 1',
  ])
  expect(rendered.every(row => row.dataset.searchContext === undefined)).toBe(true)
  rendered[0].focus()
  await act(async () => rendered[0].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(editor.state.selection).toEqual([frames.get('Frame 18')])
})
