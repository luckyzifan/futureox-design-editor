import { unzipSync } from 'fflate'
import { afterEach, expect, test } from 'vitest'
import { commandSearchEntries, type CommandSearchEntry } from './command-search'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { canFlattenSelectionToBitmap, flattenSelectionToBitmap } from './sketch-flatten-bitmap'
import { sketchDefaultStyle } from './sketch-default-style'
import { createShapeSeed } from './shape-creation'
import { roundSelectionToPixels } from './sketch-pixel-alignment'
import { freehandNode, normalizeFreehandColor } from './freehand'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, stroke, uid, validateDocument, type DesignDocument, type DesignNode, type Network, type TextStyle, type VectorCornerSource } from './model'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { decodePngRgba8 } from '../scripts/check-figma-root-references'
import { parseDocumentJson } from './document-compact-json'
import { VectorEngine, export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import type { KernelOptions } from './kernel/client'
import type { ShortcutContext } from './shortcut-profiles'

const editors: Editor[] = []
const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
function installRealWasmWorker() {
  Object.defineProperty(globalThis, 'Worker', { value: RealWasmExportWorker, configurable: true, writable: true })
}
const sketchContext: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

class RealWasmExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  private terminated = false
  postMessage(request: { id: number; document?: string; options: KernelOptions }) {
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('Expected exportRegion')
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        })).slice()
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  sketchDefaultStyle.clear()
  interfacePreference.reset()
  if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker)
  else delete (globalThis as { Worker?: unknown }).Worker
})

function editor(doc: DesignDocument) {
  const created = new Editor(doc)
  editors.push(created)
  return created
}

function pngSize(dataUrl: string) {
  const bytes = Buffer.from(dataUrl.split(',')[1], 'base64')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function sketchPageLayers(document: DesignDocument): Record<string, unknown>[] {
  const files = unzipSync(export_sketch_json(JSON.stringify(document)))
  const page = Object.entries(files).find(([path]) => path.startsWith('pages/') && path.endsWith('.json'))!
  return JSON.parse(new TextDecoder().decode(page[1])).layers as Record<string, unknown>[]
}

function closedCornerSource(): VectorCornerSource {
  const network: Network = {
    vertices: [
      { id: 'v0', x: 0.4, y: 0.6 },
      { id: 'v1', x: 40.4, y: 0.6 },
      { id: 'v2', x: 40.4, y: 30.6 },
      { id: 'v3', x: 0.4, y: 30.6 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule: 'nonzero',
  }
  return { network, radii: [4, 8, 4, 8], smoothing: 0, scale: [1, 1] }
}

test('#5260 flatten rotated frame keeps its world transform, replaces the selection, and exports a native Sketch bitmap', async () => {
  installRealWasmWorker()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Flatten rotated frame')
  const frame = node('frame', 0, 0, 240, 80)
  frame.name = '画框'
  frame.fills = [paint('#ff5533')]
  const left = node('rectangle', 0, 0, 120, 80)
  left.fills = [paint('#0000ff')]
  frame.children = [left.id]
  const angle = Math.PI / 4
  const transform: DesignNode['transform'] = [
    Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 266.86, 106.86,
  ]
  frame.transform = [...transform]
  doc.nodes[frame.id] = frame
  doc.nodes[left.id] = left
  doc.pages[0].children = [frame.id]
  const ed = editor(doc)
  ed.select([frame.id])
  expect(canFlattenSelectionToBitmap(ed)).toBe(true)

  expect(await flattenSelectionToBitmap(ed)).toBe(true)
  const [bitmapId] = ed.state.selection
  expect(bitmapId).not.toBe(frame.id)
  const bitmap = ed.state.doc.nodes[bitmapId]
  expect(ed.state.doc.nodes[frame.id]).toBeUndefined()
  expect(ed.state.doc.pages[0].children).toEqual([bitmapId])
  expect(bitmap.kind).toBe('rectangle')
  expect(bitmap.name).toBe('画框')
  expect(bitmap.fills[0]).toMatchObject({ kind: 'image', fit: 'stretch' })
  expect(bitmap.width).toBeCloseTo(240, 6)
  expect(bitmap.height).toBeCloseTo(80, 6)
  bitmap.transform.slice(0, 4).forEach((value, index) => expect(value).toBeCloseTo(transform[index], 9))
  expect(bitmap.transform[4]).toBeCloseTo(266.86, 9)
  expect(bitmap.transform[5]).toBeCloseTo(106.86, 9)
  expect(ed.state.selection).toEqual([bitmapId])
  const imageSize = pngSize(bitmap.fills[0].image!)
  expect(imageSize.width / imageSize.height).toBeCloseTo(3, 4)
  const pixels = decodePngRgba8(Buffer.from(bitmap.fills[0].image!.split(',')[1], 'base64'), imageSize)
  const pixel = (x: number, y: number) => {
    const at = (Math.floor(y) * imageSize.width + Math.floor(x)) * 4
    return [...pixels.subarray(at, at + 4)]
  }
  expect(pixel(imageSize.width * 0.25, imageSize.height / 2)).toEqual([0, 0, 255, 255])
  expect(pixel(imageSize.width * 0.75, imageSize.height / 2)).toEqual([255, 85, 51, 255])

  const layers = sketchPageLayers(ed.authoredDocument)
  expect(layers).toHaveLength(1)
  expect(layers[0]).toMatchObject({ _class: 'bitmap', name: '画框' })
  expect((layers[0].image as { _ref?: string })._ref).toMatch(/^images\//)
})

test('#5260 flatten preserves rotated graphic and instance placement', async () => {
  installRealWasmWorker()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const angle = Math.PI / 6
  const linear: DesignNode['transform'] = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]

  const graphicDoc = blank('Flatten graphic')
  graphicDoc.schemaVersion = 23
  const graphic = node('frame', 0, 0, 120, 60)
  graphic.graphic = true
  graphic.transform = [...linear.slice(0, 4), 30.4, 40.6] as DesignNode['transform']
  graphicDoc.nodes = { [graphic.id]: graphic }
  graphicDoc.pages[0].children = [graphic.id]
  const graphicEditor = editor(graphicDoc)
  graphicEditor.select([graphic.id])
  expect(await flattenSelectionToBitmap(graphicEditor)).toBe(true)
  const graphicBitmap = graphicEditor.state.doc.nodes[graphicEditor.state.selection[0]]
  graphicBitmap.transform.slice(0, 4).forEach((value, index) => expect(value).toBeCloseTo(linear[index], 9))
  expect(graphicBitmap.transform[4]).toBeCloseTo(30.4, 9)
  expect(graphicBitmap.transform[5]).toBeCloseTo(40.6, 9)

  const instanceDoc = blank('Flatten instance')
  instanceDoc.schemaVersion = 23
  const master = node('frame', 0, 0, 120, 60)
  master.component = { variants: {}, properties: {} }
  const instance = node('frame', 0, 0, 120, 60)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  instance.transform = [-linear[0], -linear[1], -linear[2], -linear[3], 80.5, 90.5]
  instanceDoc.nodes = { [master.id]: master, [instance.id]: instance }
  instanceDoc.pages[0].children = [master.id, instance.id]
  const instanceEditor = editor(instanceDoc)
  instanceEditor.select([instance.id])
  expect(await flattenSelectionToBitmap(instanceEditor)).toBe(true)
  const instanceBitmap = instanceEditor.state.doc.nodes[instanceEditor.state.selection[0]]
  instanceBitmap.transform.slice(0, 4).forEach((value, index) => expect(value).toBeCloseTo(instance.transform[index], 9))
  expect(instanceBitmap.transform[4]).toBeCloseTo(80.5, 9)
  expect(instanceBitmap.transform[5]).toBeCloseTo(90.5, 9)
})

test('#5260 flatten preserves sibling mask chains and protected containers atomically', async () => {
  installRealWasmWorker()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Flatten masks')
  doc.schemaVersion = 4
  const mask = node('rectangle', 0, 0, 40, 40)
  mask.mask = true
  mask.maskType = 'shape'
  const covered = node('rectangle', 0, 0, 40, 40)
  covered.fills = [paint('#ff0000')]
  const tail = node('rectangle', 0, 0, 40, 40)
  doc.nodes = { [mask.id]: mask, [covered.id]: covered, [tail.id]: tail }
  doc.pages[0].children = [mask.id, covered.id, tail.id]
  const ed = editor(doc)
  ed.select([covered.id])
  expect(await flattenSelectionToBitmap(ed)).toBe(true)
  const bitmap = ed.state.doc.nodes[ed.state.selection[0]]
  expect(bitmap.maskChain).toBeUndefined()
  expect(ed.state.doc.pages[0].children[0]).toBe(mask.id)

  const breakDoc = blank('Flatten break')
  breakDoc.schemaVersion = 4
  const ignored = node('rectangle', 0, 0, 40, 40)
  ignored.maskChain = 'break'
  breakDoc.nodes = { [ignored.id]: ignored }
  breakDoc.pages[0].children = [ignored.id]
  const breakEditor = editor(breakDoc)
  breakEditor.select([ignored.id])
  expect(await flattenSelectionToBitmap(breakEditor)).toBe(true)
  expect(breakEditor.state.doc.nodes[breakEditor.state.selection[0]].maskChain).toBe('break')

  const guarded = blank('Flatten locked child')
  guarded.schemaVersion = 4
  const container = node('frame', 0, 0, 100, 100)
  const locked = node('rectangle', 10, 10, 20, 20)
  locked.locked = true
  container.children = [locked.id]
  guarded.nodes = { [container.id]: container, [locked.id]: locked }
  guarded.pages[0].children = [container.id]
  const lockedEditor = editor(guarded)
  lockedEditor.select([container.id])
  expect(canFlattenSelectionToBitmap(lockedEditor)).toBe(false)
  const beforeLocked = lockedEditor.state.doc
  expect(await flattenSelectionToBitmap(lockedEditor)).toBe(false)
  expect(lockedEditor.state.doc).toBe(beforeLocked)

  const componentDoc = blank('Flatten component main')
  componentDoc.schemaVersion = 4
  const wrapper = node('frame', 0, 0, 100, 100)
  const master = node('frame', 10, 10, 30, 30)
  master.component = { variants: {}, properties: {} }
  wrapper.children = [master.id]
  componentDoc.nodes = { [wrapper.id]: wrapper, [master.id]: master }
  componentDoc.pages[0].children = [wrapper.id]
  const componentEditor = editor(componentDoc)
  componentEditor.select([wrapper.id])
  expect(canFlattenSelectionToBitmap(componentEditor)).toBe(false)
})

test('#5260 flatten does not stretch a shouldTrim layer raster', async () => {
  installRealWasmWorker()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Flatten trim')
  const frame = node('frame', 0, 0, 80, 40)
  frame.clip = true
  frame.fills = []
  const child = node('rectangle', 30, 10, 20, 20)
  child.fills = [paint('#ff0000')]
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  setSketchNodeBinding(doc, frame, 'sketchTrimTransparentPixels', 'true')
  const ed = editor(doc)
  ed.select([frame.id])
  expect(await flattenSelectionToBitmap(ed)).toBe(true)
  const bitmap = ed.state.doc.nodes[ed.state.selection[0]]
  const size = pngSize(bitmap.fills[0].image!)
  expect(size.width / size.height).toBeCloseTo(2, 5)
})

test('#5260 Round to Pixel rounds non-empty frame width/height, keeps cornerSource, and rejects mixed locks atomically', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Round frame')
  const frame = node('frame', 10.4, 20.6, 100.4, 80.6)
  const child = node('rectangle', 5, 6, 20.2, 10.3)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const ed = editor(doc)
  ed.select([frame.id])
  roundSelectionToPixels(ed)
  const rounded = ed.state.doc.nodes[frame.id]
  expect(rounded.transform[0]).toBe(1)
  expect(rounded.transform[1]).toBe(0)
  expect(rounded.transform[2]).toBe(0)
  expect(rounded.transform[3]).toBe(1)
  expect(rounded.transform[4]).toBeCloseTo(10, 9)
  expect(rounded.transform[5]).toBeCloseTo(21, 9)
  expect(rounded.width).toBeCloseTo(100, 9)
  expect(rounded.height).toBeCloseTo(81, 9)
  expect(ed.state.doc.nodes[child.id].transform).toEqual(child.transform)

  const vectorDoc = blank('Round corner source')
  vectorDoc.schemaVersion = 16
  const vector = node('vector', 7.4, 9.6, 40, 30)
  const cornerSource = closedCornerSource()
  const cornerSnapshot = structuredClone(cornerSource)
  vector.vectorGeometry = {
    fillRule: 'nonzero',
    fill: [
      { move: [0.4, 0.6] }, { line: [40.4, 0.6] }, { line: [40.4, 30.6] }, { line: [0.4, 30.6] }, 'close',
    ],
    cornerSource,
  }
  vectorDoc.nodes = { [vector.id]: vector }
  vectorDoc.pages[0].children = [vector.id]
  validateDocument(vectorDoc)
  const vectorEditor = editor(vectorDoc)
  vectorEditor.select([vector.id])
  roundSelectionToPixels(vectorEditor)
  const snapped = vectorEditor.state.doc.nodes[vector.id].vectorGeometry!
  expect(snapped.cornerSource?.radii).toEqual(cornerSnapshot.radii)
  expect(snapped.cornerSource?.network.vertices).toEqual([
    { id: 'v0', x: 0, y: 1 },
    { id: 'v1', x: 40, y: 1 },
    { id: 'v2', x: 40, y: 31 },
    { id: 'v3', x: 0, y: 31 },
  ])
  expect(snapped.fill[0]).toEqual({ move: [0, expect.closeTo(5, 9)] })

  const lockedDoc = blank('Round locked')
  const free = node('rectangle', 10.4, 20.6, 40.4, 30.6)
  const locked = node('rectangle', 30.4, 40.6, 20.4, 10.6)
  locked.locked = true
  lockedDoc.nodes = { [free.id]: free, [locked.id]: locked }
  lockedDoc.pages[0].children = [free.id, locked.id]
  const lockedEditor = editor(lockedDoc)
  lockedEditor.select([free.id, locked.id])
  const before = lockedEditor.state.doc
  roundSelectionToPixels(lockedEditor)
  expect(lockedEditor.state.doc).toBe(before)
})

test('#5260 Round to Pixel rounds non-empty section, graphic, and instance dimensions', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const check = (doc: DesignDocument, id: string) => {
    const ed = editor(doc)
    ed.select([id])
    roundSelectionToPixels(ed)
    const rounded = ed.state.doc.nodes[id]
    expect(rounded.width).toBeCloseTo(100, 9)
    expect(rounded.height).toBeCloseTo(81, 9)
    expect(rounded.transform[4]).toBeCloseTo(10, 9)
    expect(rounded.transform[5]).toBeCloseTo(21, 9)
  }
  const sectionDoc = blank('Round section')
  const section = node('section', 10.4, 20.6, 100.4, 80.6)
  const sectionChild = node('rectangle', 4, 4, 20, 20)
  section.children = [sectionChild.id]
  sectionDoc.nodes = { [section.id]: section, [sectionChild.id]: sectionChild }
  sectionDoc.pages[0].children = [section.id]
  check(sectionDoc, section.id)

  const graphicDoc = blank('Round graphic')
  graphicDoc.schemaVersion = 23
  const graphic = node('frame', 10.4, 20.6, 100.4, 80.6)
  graphic.graphic = true
  const graphicChild = node('rectangle', 4, 4, 20, 20)
  graphic.children = [graphicChild.id]
  graphicDoc.nodes = { [graphic.id]: graphic, [graphicChild.id]: graphicChild }
  graphicDoc.pages[0].children = [graphic.id]
  check(graphicDoc, graphic.id)

  const instanceDoc = blank('Round instance')
  instanceDoc.schemaVersion = 23
  const master = node('frame', 0, 0, 100.4, 80.6)
  master.component = { variants: {}, properties: {} }
  const masterChild = node('rectangle', 4, 4, 20, 20)
  master.children = [masterChild.id]
  const instance = node('frame', 10.4, 20.6, 100.4, 80.6)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  const instanceChild = node('rectangle', 4, 4, 20, 20)
  instanceChild.instanceOrigin = { owner: instance.id, key: 'child', source: masterChild.id }
  instance.children = [instanceChild.id]
  instanceDoc.nodes = { [master.id]: master, [masterChild.id]: masterChild, [instance.id]: instance, [instanceChild.id]: instanceChild }
  instanceDoc.pages[0].children = [master.id, instance.id]
  check(instanceDoc, instance.id)
})

test('#5260 Set as Default Style keeps line/arrow strokes and markers, skips ellipse radii, and captures text style', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const source = node('rectangle', 0, 0, 40, 20)
  source.fills = [paint('#3366ff')]
  source.radii = [12, 12, 12, 12]
  expect(sketchDefaultStyle.capture(source)).toBe(true)
  const arrow = createShapeSeed('arrow')
  expect(arrow.fills).toEqual([])
  expect(arrow.strokes).toHaveLength(1)
  expect(arrow.strokes[0].endMarker).toBe('arrow')
  expect(arrow.radii).toEqual([0, 0, 0, 0])
  const line = createShapeSeed('line')
  expect(line.strokes).toHaveLength(1)
  expect(line.strokes[0].width).toBeGreaterThan(0)
  expect(createShapeSeed('ellipse').radii).toEqual([0, 0, 0, 0])

  const stroked = node('rectangle', 0, 0, 40, 20)
  stroked.fills = []
  stroked.strokes = [stroke('#112233', 3)]
  expect(sketchDefaultStyle.capture(stroked)).toBe(true)
  const styledArrow = createShapeSeed('arrow')
  expect(styledArrow.strokes[0]).toMatchObject({ width: 3, endMarker: 'arrow', paint: { color: '#112233' } })

  const text = node('text', 0, 0, 200, 40)
  text.text = 'Title'
  text.fontSize = 32
  const textStyle: TextStyle = { ...defaultTextStyle(), weight: 700, align: 'center' }
  text.textStyle = textStyle
  text.fills = [paint('#222222')]
  expect(sketchDefaultStyle.capture(text)).toBe(true)
  expect(sketchDefaultStyle.getSnapshot()).toMatchObject({ fontSize: 32, textStyle })
  const seed = createShapeSeed('text')
  expect(seed.fontSize).toBe(32)
  expect(seed.textStyle).toMatchObject({ weight: 700, align: 'center' })
})

test('#5260 pencil accepts alpha hex and Display P3 colors', () => {
  const samples = [{ x: 0, y: 0, pressure: 0.5 }, { x: 40, y: 0, pressure: 0.5 }]
  expect(normalizeFreehandColor('#ff000080')).toBe('color(srgb 1 0 0 / 0.50196078)')
  expect(normalizeFreehandColor('color(display-p3 1 0 0)')).toBe('color(display-p3 1 0 0)')
  const alpha = freehandNode(uid(), samples, { width: 4, color: '#ff000080', smoothing: 0.8, pressure: false }, 1, 'pencil')
  expect(alpha.strokes[0].paint.color).toBe('color(srgb 1 0 0 / 0.50196078)')
  const p3 = freehandNode(uid(), samples, { width: 4, color: 'color(display-p3 1 0 0)', smoothing: 0.8, pressure: false }, 1, 'pencil')
  expect(p3.strokes[0].paint.color).toBe('color(display-p3 1 0 0)')
  const doc = blank('Freehand colors')
  doc.nodes = { [alpha.id]: alpha }
  doc.pages[0].children = [alpha.id]
  expect(() => validateDocument(structuredClone(doc))).not.toThrow()
  const p3Doc = blank('Freehand P3')
  p3Doc.schemaVersion = 10
  p3Doc.rasterProfile = 'figma'
  p3Doc.colorManagement = { documentSpace: 'display-p3', compositingSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
  p3Doc.nodes = { [p3.id]: p3 }
  p3Doc.pages[0].children = [p3.id]
  expect(() => validateDocument(structuredClone(p3Doc))).not.toThrow()
})

test('#5260 mask-selection allows single Sketch layers, rejects illegal kinds, clears stale breaks, and unmasks multi-selection', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Masks')
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 40, 40)
  rect.maskChain = 'break'
  const other = node('rectangle', 10, 10, 40, 40)
  const slice = node('slice', 0, 0, 20, 20)
  const section = node('section', 0, 0, 80, 80)
  const set = node('frame', 0, 0, 40, 40)
  set.componentSet = true
  doc.nodes = { [rect.id]: rect, [other.id]: other, [slice.id]: slice, [section.id]: section, [set.id]: set }
  doc.pages[0].children = [rect.id, other.id, slice.id, section.id, set.id]
  const ed = editor(doc)
  ed.select([rect.id])
  const entry = (id: string): CommandSearchEntry => commandSearchEntries(ed, sketchContext, 'en').find(item => item.id === id)!
  expect(entry('mask-selection').disabled).toBe(false)
  await dispatchEditorCommand(ed, 'mask-selection')
  expect(ed.state.doc.nodes[rect.id]).toMatchObject({ mask: true, maskType: 'shape' })
  expect(ed.state.doc.nodes[rect.id].maskChain).toBeUndefined()
  await dispatchEditorCommand(ed, 'mask-selection')
  expect(ed.state.doc.nodes[rect.id]).toMatchObject({ mask: false })
  expect(ed.state.doc.nodes[rect.id].maskType).toBeUndefined()
  expect(ed.state.doc.nodes[rect.id].maskChain).toBeUndefined()

  for (const id of [slice.id, section.id, set.id]) {
    ed.select([id])
    const before = ed.state.doc
    await dispatchEditorCommand(ed, 'mask-selection')
    expect(ed.state.doc).toBe(before)
  }

  ed.select([rect.id])
  await dispatchEditorCommand(ed, 'mask-selection')
  ed.select([rect.id, other.id])
  const beforeMulti = ed.state.doc
  await dispatchEditorCommand(ed, 'mask-selection')
  expect(ed.state.doc.pages[0].children).toEqual(beforeMulti.pages[0].children)
  expect(ed.state.doc.nodes[rect.id].mask).toBe(false)
  expect(ed.state.doc.nodes[rect.id].maskType).toBeUndefined()
  expect(ed.state.doc.nodes[rect.id].maskChain).toBeUndefined()

  const groupDoc = blank('Mask group toggle')
  groupDoc.schemaVersion = 4
  const a = node('rectangle', 0, 0, 20, 20)
  const b = node('rectangle', 10, 0, 20, 20)
  a.maskChain = 'break'
  groupDoc.nodes = { [a.id]: a, [b.id]: b }
  groupDoc.pages[0].children = [a.id, b.id]
  const groupEditor = editor(groupDoc)
  groupEditor.select([a.id, b.id])
  await dispatchEditorCommand(groupEditor, 'mask-selection')
  const wrapperId = groupEditor.state.selection[0]
  const wrapper = groupEditor.state.doc.nodes[wrapperId]
  expect(wrapper.kind).toBe('group')
  expect(groupEditor.state.doc.nodes[a.id]).toMatchObject({ mask: true, maskType: 'shape' })
  expect(groupEditor.state.doc.nodes[a.id].maskChain).toBeUndefined()
  groupEditor.select([a.id, b.id])
  await dispatchEditorCommand(groupEditor, 'mask-selection')
  expect(groupEditor.state.doc.pages[0].children).toEqual([wrapperId])
  expect(groupEditor.state.doc.nodes[wrapperId].children).toEqual([a.id, b.id])
  expect(groupEditor.state.doc.nodes[a.id].mask).toBe(false)
})

test('#5260 alpha masks without maskType stay alpha across Sketch export/import', () => {
  const doc = blank('Alpha mask roundtrip')
  doc.schemaVersion = 4
  const mask = node('rectangle', 0, 0, 40, 40)
  mask.mask = true
  mask.fills = [{ ...paint('#ffffff'), opacity: 0.5 }]
  const content = node('rectangle', 0, 0, 40, 40)
  content.fills = [paint('#ff0000')]
  doc.nodes = { [mask.id]: mask, [content.id]: content }
  doc.pages[0].children = [mask.id, content.id]
  validateDocument(doc)
  const reopened = parseDocumentJson<{ document: DesignDocument }>(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document
  expect(reopened.nodes[mask.id].maskType).toBe('alpha')
})
