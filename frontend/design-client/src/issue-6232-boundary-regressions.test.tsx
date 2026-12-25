// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasGuides } from './CanvasGuides'
import { acceptCanvasColor, applySampledColorToNode, pickSelectionColor } from './canvas-color-picker'
import { localMeasurementSpace } from './canvas-measurement-space'
import { paintRuler } from './canvas-ruler'
import { Editor } from './engine'
import { allParents, scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke } from './model'
import { guidePosition } from './ruler-guides'
import {
  parseJsonDataset,
  populateSketchData,
  registerGlobalSketchDatasets,
  registerLocalSketchDatasets,
  removeGlobalSketchDataset,
  sketchDataRegistrySnapshot,
} from './sketch-data'

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  interfacePreference.reset()
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  vi.restoreAllMocks()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

function makeEditor(doc = blank('Issue 6232')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(element))
  roots.push({ root, host })
  return { host, root }
}

function firePointer(el: Element, type: string, x: number, y: number, extra: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  el.dispatchEvent(event)
}

test('#6232 JSON datasets keep embedded image records larger than 100 KB', () => {
  const avatar = `data:image/png;base64,${'A'.repeat(104000)}`
  const dataset = parseJsonDataset('team.json', JSON.stringify([{ name: 'Alice', avatar }]))
  expect(dataset.fields).toEqual(['name', 'avatar'])
  expect(dataset.items).toEqual(['Alice'])
  expect(dataset.records?.[0].avatar).toBe(avatar)
})

test.each([
  ['en', /Selected layers are not compatible with this dataset/],
  ['zh-CN', /所选图层类型与当前数据集不匹配/],
] as const)('#6232 a JSON record that matches no child leaves a group unpainted (%s)', (locale, message) => {
  const doc = blank('Group data')
  doc.schemaVersion = 38
  const group = node('group', 0, 0, 200, 100)
  const title = node('text', 10, 10, 150, 30)
  title.name = 'Title'
  title.text = 'Keep'
  group.children = [title.id]
  doc.nodes = { [group.id]: group, [title.id]: title }
  doc.pages[0].children = [group.id]
  const editor = makeEditor(doc)
  const before = editor.authoredDocument
  expect(() => populateSketchData(editor, {
    datasetId: 'builtin-team-json',
    locale,
    targetIds: [group.id],
  })).toThrow(message)
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
  expect(editor.authoredDocument.nodes[group.id].fills).toEqual(group.fills)
  expect(editor.authoredDocument.nodes[title.id].text).toBe('Keep')
})

test('#6232 multi-file dataset mounts fail atomically across document and global registries', () => {
  const editor = makeEditor()
  const first = { id: 'p1-6232-a', name: 'A', kind: 'text' as const, items: ['a'] }
  const second = { id: 'p1-6232-b', name: 'B', kind: 'text' as const, items: ['b'] }
  try {
    expect(() => registerLocalSketchDatasets(editor, [
      { id: 'p1-6232-good', name: 'Good', kind: 'text', items: ['ok'] },
      { ...first, id: 'builtin-names' },
    ])).toThrow(/数据集 ID 无效或已存在/)
    expect(editor.authoredDocument.designSystem?.sketchDatasets).toBeUndefined()

    const fillers = Array.from({ length: 64 }, (_, index) => ({
      id: `p1-6232-fill-${index}`, name: 'Filler', kind: 'text' as const, items: ['x'],
    }))
    registerGlobalSketchDatasets(fillers)
    try {
      expect(() => registerLocalSketchDatasets(editor, [first, second])).toThrow(/全局数据集数量已达上限/)
      expect(editor.authoredDocument.designSystem?.sketchDatasets).toBeUndefined()
      const ids = sketchDataRegistrySnapshot().datasets.map(dataset => dataset.id)
      expect(ids).not.toContain(first.id)
      expect(ids).not.toContain(second.id)
      expect(ids.filter(id => id.startsWith('p1-6232-fill-'))).toHaveLength(64)
    } finally {
      for (const filler of fillers) removeGlobalSketchDataset(filler.id)
    }
  } finally {
    removeGlobalSketchDataset('p1-6232-good')
    removeGlobalSketchDataset(first.id)
    removeGlobalSketchDataset(second.id)
  }
})

test('#6232 guidePosition stays finite for singular frame matrices', () => {
  const doc = blank('Singular guide')
  const frame = node('frame', 100, 200, 80, 60)
  frame.transform = [0, 0, 0, 0, 100, 200]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  expect(guidePosition(doc, frame.id, 'x', { x: 10, y: 20 })).toBe(0)
  expect(guidePosition(doc, frame.id, 'y', { x: 10, y: 20 })).toBe(0)
})

test('#6232 ruler selection labels are skipped when the selection is off the viewport', () => {
  const labels: string[] = []
  const fills: { text: string; x: number; y: number }[] = []
  const ctx = {
    clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    save() {}, restore() {}, translate() {}, rotate() {},
    fillText(text: string, x: number, y: number) { labels.push(text); fills.push({ text, x, y }) },
    strokeStyle: '', fillStyle: '', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'top',
  } as unknown as CanvasRenderingContext2D
  const palette = { border: '#ccc', label: '#000', font: '9px sans-serif' }
  paintRuler(ctx, 'x', [], 800, 20, palette, { start: -200, end: -50, labelStart: '-200', labelEnd: '-50' })
  paintRuler(ctx, 'y', [], 600, 20, palette, { start: -200, end: -50, labelStart: '-200', labelEnd: '-50' })
  expect(labels).toEqual([])
  paintRuler(ctx, 'x', [], 800, 20, palette, { start: 100, end: 200, labelStart: '100', labelEnd: '200' })
  expect(labels).toEqual(['100', '200'])
  expect(fills[0]).toMatchObject({ text: '100', x: 102, y: 2 })
})

test('#6232 a 90-degree rotated frame guide snaps on the matching world axis', async () => {
  const doc = blank('Rotated guide snap')
  const frame = node('frame', 100, 100, 200, 300)
  frame.transform = [0, 1, -1, 0, 100, 100]
  frame.guides = [{ id: 'rotated-guide', axis: 'x', position: 10 }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.set({ rulers: true, tool: 'select' })
  const { host } = await mount(
    <CanvasGuides
      editor={editor}
      entries={scene(editor.state.doc, editor.state.page)}
      view={{ x: 0, y: 0, zoom: 1 }}
      size={{ width: 800, height: 600 }}
      intercept={() => false}
    />,
  )
  const layer = host.querySelector<HTMLElement>('.canvas-guide-layer')!
  layer.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  } as DOMRect)
  const hitLine = host.querySelectorAll<SVGLineElement>('[data-testid="ruler-guide"] line')[1]!
  await act(async () => {
    firePointer(hitLine, 'pointerdown', 50, 110)
    firePointer(layer, 'pointermove', 50, 295)
    firePointer(layer, 'pointerup', 50, 295)
  })
  expect(editor.state.doc.nodes[frame.id].guides?.[0].position).toBe(200)
})

test('#6232 dragging from a ruler keeps a new guide on the selected section', async () => {
  const doc = blank('Section guide owner')
  const section = node('section', 100, 100, 300, 200)
  doc.nodes[section.id] = section
  doc.pages[0].children = [section.id]
  const editor = makeEditor(doc)
  editor.set({ rulers: true, tool: 'select' })
  editor.select([section.id])
  const { host } = await mount(
    <CanvasGuides
      editor={editor}
      entries={scene(editor.state.doc, editor.state.page)}
      view={{ x: 0, y: 0, zoom: 1 }}
      size={{ width: 800, height: 600 }}
      intercept={() => false}
    />,
  )
  const layer = host.querySelector<HTMLElement>('.canvas-guide-layer')!
  layer.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  } as DOMRect)
  await act(async () => {
    firePointer(host.querySelector('[data-testid="horizontal-ruler"]')!, 'pointerdown', 200, 5)
    firePointer(layer, 'pointermove', 200, 150)
    firePointer(layer, 'pointerup', 200, 150)
  })
  expect(editor.state.doc.nodes[section.id].guides).toHaveLength(1)
  expect(editor.state.doc.pages[0].guides ?? []).toHaveLength(0)
})

test('#6232 the guide position field accepts the schema ±1e7 range', async () => {
  const doc = blank('Guide range')
  doc.pages[0].guides = [{ id: 'guide-range', axis: 'x', position: 100 }]
  const editor = makeEditor(doc)
  editor.set({ rulers: true, tool: 'select' })
  const { host } = await mount(
    <CanvasGuides
      editor={editor}
      entries={scene(editor.state.doc, editor.state.page)}
      view={{ x: 0, y: 0, zoom: 1 }}
      size={{ width: 800, height: 600 }}
      intercept={() => false}
    />,
  )
  const layer = host.querySelector<HTMLElement>('.canvas-guide-layer')!
  layer.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  } as DOMRect)
  const hitLine = host.querySelectorAll<SVGLineElement>('[data-testid="ruler-guide"] line')[1]!
  await act(async () => {
    firePointer(hitLine, 'pointerdown', 100, 200)
    firePointer(layer, 'pointerup', 100, 200)
  })
  const input = host.querySelector<HTMLInputElement>('.guide-properties input')!
  expect(input).not.toBeNull()
  expect(input.getAttribute('aria-valuemin')).toBe('-10000000')
  expect(input.getAttribute('aria-valuemax')).toBe('10000000')
})

test('#6232 clipped rotated text measurement never escapes its clip frame', () => {
  const doc = blank('Clipped measure')
  const angle = Math.PI / 4
  const frame = node('frame', 0, 0, 200, 40)
  frame.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]
  frame.clip = true
  const text = node('text', 40, 20, 80, 100)
  text.text = 'Hello'
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  const metrics = () => ({ capY: 30, baselineY: 90 })
  expect(localMeasurementSpace(doc, allParents(doc), frame.id, text.id, metrics)).toBeNull()
  text.transform = [1, 0, 0, 1, 40, 0]
  const partial = localMeasurementSpace(doc, allParents(doc), frame.id, text.id, metrics)
  expect(partial?.target.y).toBeCloseTo(30)
  expect(partial?.target.height).toBeCloseTo(10)
})

test('#6232 eyedropper fill-channel sampling updates a line stroke instead of adding a hidden fill', async () => {
  const direct = node('line', 0, 0, 100, 0)
  direct.strokes = [stroke('#000000')]
  applySampledColorToNode(direct, '#ff0000', 'fill', null)
  expect(direct.fills).toEqual([])
  expect(direct.strokes[0].paint).toMatchObject({ kind: 'solid', color: '#ff0000' })

  const doc = blank('Line eyedropper')
  const line = node('line', 0, 0, 100, 20)
  line.strokes = [stroke('#000000')]
  doc.nodes[line.id] = line
  doc.pages[0].children = [line.id]
  const editor = makeEditor(doc)
  editor.select([line.id])
  const before = editor.state.doc
  const picked = pickSelectionColor(editor)
  acceptCanvasColor(editor, '#00ff00')
  await picked
  expect(editor.state.doc.nodes[line.id].fills).toEqual([])
  expect(editor.state.doc.nodes[line.id].strokes[0].paint.color).toBe('#00ff00')
  expect(editor.state.message).toMatch(/已取样|Sampled/)
  editor.undo()
  expect(editor.state.doc.nodes).toEqual(before.nodes)
})
