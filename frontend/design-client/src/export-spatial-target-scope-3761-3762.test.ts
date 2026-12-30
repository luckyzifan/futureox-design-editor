// Regression tests for #3761 (PNG slice group-only ignored when another layer
// requested a spatial material view) and #3762 (out-of-target 3D gradients
// blocking editable SVG export). Runs the real CPU WASM kernel through the
// production export session.
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { blank, node, paint, validateDocument, type DesignNode, type Paint } from './model'
import * as picking from './kernel/picking'
import { createExportSession, exportImage, exportVisualSvg, svgSource, sliceExportTarget } from './export'
import { setSliceExportGroupContentsOnly } from './export-metadata'
import { initializePicking, requiresSpatialRaster, targetRequiresSpatialRaster } from './kernel/picking'
import type { KernelOptions } from './kernel/client'
import { VectorEngine } from './generated/design-kernel/design_kernel'

type Request = {
  id: number
  document?: string
  documentPatch?: string
  options: KernelOptions
  png: boolean
  backend: string
}
const workers: CpuWorker[] = []

class CpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() {
    workers.push(this)
  }
  postMessage(request: Request) {
    if ('command' in request && request.command === 'wasm-module') return
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        else if (request.documentPatch) this.engine.apply_document_patch_with_damage(request.documentPatch)
        const bytes = this.engine.render_region_png(
          JSON.stringify({
            pageId: request.options.pageId,
            ...request.options.exportRegion,
            rasterProfile: request.options.rasterProfile,
            colorOutput: request.options.colorOutput,
          }),
        ).slice()
        this.onmessage?.({
          data: {
            id: request.id,
            buffer: bytes.buffer,
            stats: JSON.parse(this.engine.stats()),
            backend: 'cpu',
          },
        })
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

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))),
    font: new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  workers.splice(0).forEach(worker => worker.terminate())
})

function installWorker() {
  vi.stubGlobal('Worker', CpuWorker)
  vi.stubGlobal('localStorage', { getItem: () => 'webgpu' })
}

function gradientFill(from = '#ff0000', to = '#00ff00'): Paint {
  return {
    ...paint(from, 'linear'),
    angle: 0,
    stops: [
      { offset: 0, color: from },
      { offset: 1, color: to },
    ],
  }
}

function spatialFrame(idPrefix = ''): { frame: DesignNode; gradient: DesignNode } {
  const frame = node('frame', 200, 0, 120, 90)
  frame.name = `${idPrefix}SpatialFrame`
  frame.fills = []
  frame.spatial = { perspective: { distance: 500, visible: true } }
  const gradient = node('rectangle', 20, 15, 70, 50)
  gradient.name = `${idPrefix}TiltedGradient`
  gradient.fills = [gradientFill()]
  gradient.spatial = {
    pose: { rotateX: 30, rotateY: 25, rotateZ: 0, depth: 20, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
  }
  frame.children = [gradient.id]
  return { frame, gradient }
}

function bytesToDataUrl(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return `data:image/png;base64,${btoa(binary)}`
}

function decodePngRgba(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(16, false)
  const height = view.getUint32(20, false)
  const engine = new VectorEngine()
  try {
    return { width, height, rgba: engine.image_rgba8(bytesToDataUrl(bytes)).slice() }
  } finally {
    engine.free()
  }
}

function pixelAt(img: { width: number; rgba: Uint8Array }, x: number, y: number) {
  const at = (y * img.width + x) * 4
  return [img.rgba[at], img.rgba[at + 1], img.rgba[at + 2], img.rgba[at + 3]]
}

const RED = [255, 0, 0, 255]
const TRANSPARENT = [0, 0, 0, 0]

// Page A: a 32x24 slice and an 8x8 red square live in one group; an 8x8 blue
// square sits outside the group but inside the slice bounds.
function sliceGroupScene() {
  const doc = blank('SliceGroup')
  doc.schemaVersion = 25
  const pageA = doc.pages[0]
  const group = node('group', 0, 0, 32, 24)
  group.name = 'ExportGroup'
  group.fills = []
  const red = node('rectangle', 0, 0, 8, 8)
  red.name = 'GroupRed'
  red.fills = [paint('#ff0000')]
  const slice = node('slice', 0, 0, 32, 24)
  slice.name = 'ExportSlice'
  const blue = node('rectangle', 16, 0, 8, 8)
  blue.name = 'OutsideBlue'
  blue.fills = [paint('#0000ff')]
  group.children = [red.id, slice.id]
  pageA.children = [group.id, blue.id]
  doc.nodes = { [group.id]: group, [red.id]: red, [slice.id]: slice, [blue.id]: blue }
  setSliceExportGroupContentsOnly(doc, slice, true)
  return { doc, pageA, group, red, slice, blue }
}

function addSpatialLayer(targetDoc: ReturnType<typeof sliceGroupScene>['doc'], pageId: string, x: number, prefix: string) {
  const page = targetDoc.pages.find(candidate => candidate.id === pageId)!
  const { frame, gradient } = spatialFrame(prefix)
  frame.transform[4] = x
  page.children.push(frame.id)
  targetDoc.nodes[frame.id] = frame
  targetDoc.nodes[gradient.id] = gradient
  return { frame, gradient }
}

test('#3761: group-only slice PNG keeps filtering group-external pixels when another page has a tilted 3D gradient', async () => {
  installWorker()
  const scene = sliceGroupScene()
  const pageB = blank('OtherPage').pages[0]
  const { frame, gradient } = spatialFrame('PageB')
  pageB.children = [frame.id]
  scene.doc.nodes[frame.id] = frame
  scene.doc.nodes[gradient.id] = gradient
  scene.doc.pages.push(pageB)

  const target = sliceExportTarget(scene.doc, scene.slice.id)
  expect(target.exportGroupContentsOnly).toBe(true)
  expect(target.groupNodeId).toBe(scene.group.id)

  const asset = await exportImage(scene.doc, scene.pageA.id, 'png', 1, undefined, undefined, target)
  const img = decodePngRgba(new Uint8Array(await asset.blob.arrayBuffer()))
  expect({ width: img.width, height: img.height }).toEqual({ width: 32, height: 24 })
  expect(pixelAt(img, 4, 4)).toEqual(RED)
  expect(pixelAt(img, 20, 4)).toEqual(TRANSPARENT)
})

test('#3761: a tilted 3D gradient outside the slice on the same page still keeps the group filter', async () => {
  installWorker()
  const scene = sliceGroupScene()
  addSpatialLayer(scene.doc, scene.pageA.id, 200, 'SamePageOutside')

  const asset = await exportImage(
    scene.doc,
    scene.pageA.id,
    'png',
    1,
    undefined,
    undefined,
    sliceExportTarget(scene.doc, scene.slice.id),
  )
  const img = decodePngRgba(new Uint8Array(await asset.blob.arrayBuffer()))
  expect(pixelAt(img, 4, 4)).toEqual(RED)
  expect(pixelAt(img, 20, 4)).toEqual(TRANSPARENT)
})

test('#3761: a tilted 3D gradient inside the exported group still renders inside the filtered slice', async () => {
  installWorker()
  const scene = sliceGroupScene()
  const nested = spatialFrame('Group')
  nested.frame.width = 8
  nested.frame.height = 8
  nested.frame.transform = [1, 0, 0, 1, 8, 0]
  nested.gradient.width = 6
  nested.gradient.height = 6
  nested.gradient.transform = [1, 0, 0, 1, 1, 1]
  scene.group.children.push(nested.frame.id)
  scene.doc.nodes[nested.frame.id] = nested.frame
  scene.doc.nodes[nested.gradient.id] = nested.gradient

  const asset = await exportImage(
    scene.doc,
    scene.pageA.id,
    'png',
    1,
    undefined,
    undefined,
    sliceExportTarget(scene.doc, scene.slice.id),
  )
  const img = decodePngRgba(new Uint8Array(await asset.blob.arrayBuffer()))
  expect(pixelAt(img, 4, 4)).toEqual(RED)
  const groupPixel = pixelAt(img, 11, 4)
  expect(groupPixel[3]).toBe(255)
  expect(groupPixel.slice(0, 3)).not.toEqual([0, 0, 255])
  // Sibling outside the exported group remains transparent.
  expect(pixelAt(img, 20, 4)).toEqual(TRANSPARENT)
})

function svgScene() {
  const doc = blank('SvgScope')
  doc.schemaVersion = 25
  const pageA = doc.pages[0]
  const group = node('group', 0, 0, 64, 48)
  group.name = 'SliceGroup'
  group.fills = []
  const rect = node('rectangle', 4, 4, 24, 16)
  rect.name = 'PlainRect'
  rect.fills = [paint('#336699')]
  const slice = node('slice', 0, 0, 32, 24)
  slice.name = 'SvgSlice'
  group.children = [rect.id, slice.id]
  pageA.children = [group.id]
  doc.nodes = { [group.id]: group, [rect.id]: rect, [slice.id]: slice }
  const pageB = blank('OtherPage').pages[0]
  const { frame, gradient } = spatialFrame('PageB')
  pageB.children = [frame.id]
  doc.nodes[frame.id] = frame
  doc.nodes[gradient.id] = gradient
  doc.pages.push(pageB)
  return { doc, pageA, pageB, group, rect, slice, frame, gradient }
}

test('#3762: 3D gradient on another page does not block editable SVG for a plain page or slice', () => {
  const scene = svgScene()
  const pageSvg = svgSource(scene.doc, scene.pageA.id, { kind: 'page' }).source
  expect(pageSvg).toContain('<svg')
  expect(pageSvg).toContain('#336699')
  expect(pageSvg).not.toContain('TiltedGradient')

  const sliceSvg = svgSource(scene.doc, scene.pageA.id, sliceExportTarget(scene.doc, scene.slice.id)).source
  expect(sliceSvg).toContain('<svg')
  expect(sliceSvg).toContain('#336699')
})

test('#3762: 3D gradient outside slice bounds or outside a group-only slice does not block editable SVG', () => {
  const samePage = svgScene()
  addSpatialLayer(samePage.doc, samePage.pageA.id, 200, 'SamePageOutside')
  expect(() => svgSource(samePage.doc, samePage.pageA.id, sliceExportTarget(samePage.doc, samePage.slice.id))).not.toThrow()

  const excludedGroup = svgScene()
  setSliceExportGroupContentsOnly(excludedGroup.doc, excludedGroup.slice, true)
  // Gradient lies inside the slice bounds but outside the exported group.
  const { frame, gradient } = spatialFrame('SliceOutsideGroup')
  frame.transform[4] = 0
  excludedGroup.pageA.children.push(frame.id)
  excludedGroup.doc.nodes[frame.id] = frame
  excludedGroup.doc.nodes[gradient.id] = gradient
  expect(() => svgSource(excludedGroup.doc, excludedGroup.pageA.id, sliceExportTarget(excludedGroup.doc, excludedGroup.slice.id))).not.toThrow()
})

test('#3762: 3D geometry inside the export target still rejects editable SVG and selects still work', () => {
  const scene = svgScene()
  // Move the spatial frame onto page A inside the exported page/slice.
  scene.pageB.children = []
  scene.frame.transform[4] = 0
  scene.pageA.children.push(scene.frame.id)
  expect(() => svgSource(scene.doc, scene.pageA.id, { kind: 'page' })).toThrow(/3D/)

  const insideGroup = svgScene()
  setSliceExportGroupContentsOnly(insideGroup.doc, insideGroup.slice, true)
  const nested = spatialFrame('Group')
  nested.frame.width = 24
  nested.frame.height = 24
  nested.frame.transform = [1, 0, 0, 1, 8, 0]
  nested.gradient.transform = [1, 0, 0, 1, 4, 4]
  insideGroup.group.children.push(nested.frame.id)
  insideGroup.doc.nodes[nested.frame.id] = nested.frame
  insideGroup.doc.nodes[nested.gradient.id] = nested.gradient
  expect(() => svgSource(insideGroup.doc, insideGroup.pageA.id, sliceExportTarget(insideGroup.doc, insideGroup.slice.id))).toThrow(/3D/)

  // Selection export ignores unrelated 3D on another page but still rejects selected 3D.
  const selection = svgScene()
  expect(() => svgSource(selection.doc, selection.pageA.id, { kind: 'selection', nodeIds: [selection.rect.id] })).not.toThrow()
  expect(() => svgSource(selection.doc, selection.pageB.id, { kind: 'selection', nodeIds: [selection.gradient.id] })).toThrow(/3D/)
})

function extrusionScene(shared: boolean): { doc: ReturnType<typeof blank>; card: DesignNode; stage?: DesignNode } {
  const doc = blank(shared ? 'Preserve3DExtrusion4447' : 'Extrusion4447')
  doc.schemaVersion = 42
  const card = node('rectangle', 80, 70, 100, 80)
  card.name = 'ExtrudedCard'
  card.fills = [paint('#3b82f6')]
  card.spatial = {
    pose: {
      rotateX: 54.74, rotateY: 0, rotateZ: 45, depth: 0, origin: [0.5, 0.5],
      backfaceVisible: true, visible: true,
      extrusion: { depth: 28, color: '#1d4ed8', lighting: 0.75 },
    },
  }
  doc.nodes = { [card.id]: card }
  doc.pages[0].children = [card.id]
  if (shared) {
    const stage = node('frame', 0, 0, 300, 240)
    stage.name = 'Stage'
    stage.fills = []
    stage.spatial = { preserve3d: true }
    stage.children = [card.id]
    doc.nodes[stage.id] = stage
    doc.pages[0].children = [stage.id]
    validateDocument(doc)
    return { doc, card, stage }
  }
  validateDocument(doc)
  return { doc, card }
}

test('#4447: 3D extrusion forces spatial raster material and exports rendered side walls', async () => {
  installWorker()
  const { doc, card, stage } = extrusionScene(true)
  if (!stage) throw new Error('stage missing')
  expect(requiresSpatialRaster(doc, [card.id])).toBe(true)
  expect(targetRequiresSpatialRaster(doc, [card.id])).toBe(true)
  expect(requiresSpatialRaster(doc, [stage.id])).toBe(true)
  expect(requiresSpatialRaster(doc, [])).toBe(true)

  const exportTarget = { kind: 'selection' as const, nodeIds: [card.id] }
  expect(() => svgSource(doc, doc.pages[0].id, exportTarget)).toThrow(/3D/)

  const png = await exportImage(doc, doc.pages[0].id, 'png', 1, undefined, undefined, exportTarget)
  const image = decodePngRgba(new Uint8Array(await png.blob.arrayBuffer()))
  const colors = new Set<string>()
  let minX = image.width, minY = image.height, maxX = -1, maxY = -1
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const pixel = pixelAt(image, x, y)
    if (pixel[3] === 0) continue
    colors.add(`${pixel[0]},${pixel[1]},${pixel[2]}`)
    minX = Math.min(minX, x); minY = Math.min(minY, y)
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
  }
  expect(colors.size).toBeGreaterThan(2)
  expect([...colors]).not.toContain('0,0,0')
  // The extruded silhouette is taller than the flat front face alone.
  expect(maxY - minY).toBeGreaterThan(70)

  const visual = await exportVisualSvg(doc, doc.pages[0].id, 1)
  const visualSource = await visual.blob.text()
  expect(visualSource).toContain('data:image/png;base64,')
  expect(visualSource).toContain('投影 3D 材质')

  const stagePng = await exportImage(doc, doc.pages[0].id, 'png', 1, undefined, undefined, { kind: 'selection', nodeIds: [stage.id] })
  const stageImage = decodePngRgba(new Uint8Array(await stagePng.blob.arrayBuffer()))
  const stageColors = new Set<string>()
  for (let i = 0; i < stageImage.rgba.length; i += 4) {
    if (stageImage.rgba[i + 3] === 0) continue
    stageColors.add(`${stageImage.rgba[i]},${stageImage.rgba[i + 1]},${stageImage.rgba[i + 2]}`)
  }
  expect(stageColors.size).toBeGreaterThan(2)

  for (const format of ['jpeg', 'webp', 'pdf', 'pdf-vector'] as const) {
    const asset = await exportImage(doc, doc.pages[0].id, format, 1, undefined, undefined, exportTarget)
    expect(asset.blob.size).toBeGreaterThan(0)
  }
})

test('#8080 a page PNG session drops the previous layout and render plan but keeps the worker and hot page', async () => {
  installWorker()
  const doc = blank('Two pages')
  doc.pages.push(blank('Page B').pages[0])
  for (const [i, page] of doc.pages.entries()) {
    const shape = node('rectangle', 0, 0, 16 + i, 12)
    shape.fills = [paint(i ? '#0088ff' : '#ff0000')]
    doc.nodes[shape.id] = shape
    page.children = [shape.id]
  }
  const layout = vi.spyOn(picking, 'kernelExportLayout')
  const project = vi.spyOn(picking, 'requiresSpatialRaster')
  const session = createExportSession(doc)
  const render = async (i: number, scale: number) => {
    const asset = await session.exportImage(doc.pages[i].id, 'png', scale, undefined, { kind: 'page', padding: 0 })
    return new Uint8Array(await asset.blob.arrayBuffer())
  }
  try {
    const a = await render(0, 2)
    const small = await render(0, 1)
    expect(decodePngRgba(small).width).toBe(16)
    expect(layout).toHaveBeenCalledTimes(1)
    expect(project).toHaveBeenCalledTimes(1)
    const b = await render(1, 2)
    expect(decodePngRgba(b).width).toBe(34)
    expect(await render(0, 2)).toEqual(a)
    expect(layout.mock.calls.map(call => call[1])).toEqual([doc.pages[0].id, doc.pages[1].id, doc.pages[0].id])
    expect(project).toHaveBeenCalledTimes(3)
    expect(workers).toHaveLength(1)
    expect(workers[0].terminated).toBe(false)
  } finally {
    session.dispose()
    layout.mockRestore()
    project.mockRestore()
  }
  expect(workers[0].terminated).toBe(true)
})

function appendPaintedPage(doc: ReturnType<typeof blank>) {
  const page = blank('Painted frame').pages[0]
  doc.pages.push(page)
  const frame = node('frame', 0, 0, 40, 30)
  frame.fills = [paint('#ff0000')]
  const child = node('rectangle', 10, 10, 5, 5)
  child.fills = [paint('#0000ff')]
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  page.children = [frame.id]
  return { pageId: page.id, frame }
}

test.each([false, true])('#8080 a warm spatial PNG matches an isolated export after changing frame transparency (first %s)', async first => {
  installWorker()
  const { doc } = extrusionScene(true)
  const { pageId, frame } = appendPaintedPage(doc)
  expect(requiresSpatialRaster(doc)).toBe(true)
  const session = createExportSession(doc)
  try {
    for (const transparentBackground of [first, !first, first]) {
      const target = { kind: 'page' as const, padding: 0, transparentBackground }
      const asset = await session.exportImage(pageId, 'png', 2, undefined, target)
      const reference = await exportImage(doc, pageId, 'png', 2, undefined, undefined, target)
      const expected = new Uint8Array(await reference.blob.arrayBuffer())
      const actual = new Uint8Array(await asset.blob.arrayBuffer())
      expect(pixelAt(decodePngRgba(expected), 3, 3)).toEqual(transparentBackground ? TRANSPARENT : RED)
      expect(pixelAt(decodePngRgba(actual), 3, 3)).toEqual(transparentBackground ? TRANSPARENT : RED)
      expect(actual).toEqual(expected)
    }
    expect(frame.fills).toHaveLength(1)
  } finally { session.dispose() }
})

test('#8080 consecutive transparent 2x pages use the frame fills from their own projection', async () => {
  installWorker()
  const { doc } = extrusionScene(true)
  const pages = Array.from({ length: 5 }, () => appendPaintedPage(doc))
  const target = { kind: 'page' as const, padding: 0, transparentBackground: true }
  const session = createExportSession(doc)
  try {
    for (const { pageId } of pages) {
      const asset = await session.exportImage(pageId, 'png', 2, undefined, target)
      const reference = await exportImage(doc, pageId, 'png', 2, undefined, undefined, target)
      const bytes = new Uint8Array(await asset.blob.arrayBuffer())
      const image = decodePngRgba(bytes)
      expect(pixelAt(image, 3, 3)).toEqual(TRANSPARENT)
      expect(pixelAt(image, 24, 24)).toEqual([0, 0, 255, 255])
      expect(bytes).toEqual(new Uint8Array(await reference.blob.arrayBuffer()))
    }
    expect(workers.filter(worker => !worker.terminated)).toHaveLength(1)
    expect(pages.every(({ frame }) => frame.fills.length === 1)).toBe(true)
  } finally { session.dispose() }
})
