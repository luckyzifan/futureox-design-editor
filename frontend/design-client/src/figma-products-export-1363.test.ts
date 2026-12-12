import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { matchBundledImportFonts } from './bundled-import-fonts'
import { pinDocumentCapacity } from './document-capacity'
import { exportPngBatch } from './export'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { importFig, retainFigTextBoxes } from './import-fig'
import { createImportedCopy } from './import-identity'
import type { KernelOptions } from './kernel/client'
import { initializePicking, prepareDocumentForEditing } from './kernel/picking'
import { blank, node, paint, stroke, type DesignDocument } from './model'

type CapturedRequest = {
  id: number
  document?: string
  options: KernelOptions
  png: boolean
  backend: string
}

const capturedRequests: CapturedRequest[] = []
let defaultFontBytes: Uint8Array

class CpuExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  private engine = new VectorEngine()
  private fontLoaded = false
  private terminated = false

  postMessage(request: CapturedRequest) {
    capturedRequests.push(request)
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (!this.fontLoaded) {
          this.engine.load_font(defaultFontBytes)
          this.fontLoaded = true
        }
        if (request.document) this.engine.load_document(request.document)
        const bytes = this.engine.render_region_png(
          JSON.stringify({
            pageId: request.options.pageId,
            ...request.options.exportRegion,
            rasterProfile: request.options.rasterProfile,
            colorOutput: request.options.colorOutput,
          }),
        )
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

const decodePngRgba = (pngBytes: Uint8Array): Buffer => {
  const script = `
import io, sys
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read())) as im:
    sys.stdout.buffer.write(im.convert("RGBA").tobytes())
`
  return execFileSync('python3', ['-c', script], {
    input: Buffer.from(pngBytes),
    maxBuffer: 20 * 1024 * 1024,
  })
}

pinDocumentCapacity(512 * 1024 * 1024, 'trusted-worker-bootstrap')

beforeAll(async () => {
  const wasm = new Uint8Array(
    await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
  )
  defaultFontBytes = new Uint8Array(
    await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
  )
  await initializePicking({ wasm, font: defaultFontBytes })
})

afterEach(() => {
  vi.unstubAllGlobals()
  capturedRequests.splice(0)
})

function installExportWorker() {
  vi.stubGlobal('Worker', CpuExportWorker)
  vi.stubGlobal('localStorage', { getItem: () => 'webgpu' })
}

function buildStatusAndBellBoard(): { doc: DesignDocument; boardId: string; pageId: string } {
  const doc = blank('Figma Status & Bell')
  doc.schemaVersion = 16
  doc.designSystem = {
    collections: {},
    variables: {},
    activeModes: {},
    styles: {},
    libraries: {},
    sketchContainers: {
      figDocument: { source: 'figma' },
    },
  }
  const page = doc.pages[0]
  const board = node('frame', 240, -100, 64, 32)
  board.name = 'HeaderControls'
  board.fills = [paint('#ffffff', 'solid')]

  // Profile Dot (10x10, r=5, 3px white outside stroke) at local (4, 4) -> pixel (11, 4)
  const profileDot = node('rectangle', 4, 4, 10, 10)
  profileDot.name = 'Profile Dot'
  profileDot.radii = [5, 5, 5, 5]
  profileDot.fills = [
    paint('color(srgb 0.03529411926865578 0.7137255072593689 0.4274509847164154 / 1)', 'solid'),
  ]
  profileDot.strokes = [
    { ...stroke(), width: 3, align: 'outside', cap: 'butt', join: 'miter', paint: paint('#ffffff', 'solid') },
  ]

  // Message Dot (6x6, r=3, 3px white outside stroke) at local (22, 6) -> pixel (26, 6)
  const messageDot = node('rectangle', 22, 6, 6, 6)
  messageDot.name = 'Message Dot'
  messageDot.radii = [3, 3, 3, 3]
  messageDot.fills = [
    paint('color(srgb 0.03529411926865578 0.7137255072593689 0.4274509847164154 / 1)', 'solid'),
  ]
  messageDot.strokes = [
    { ...stroke(), width: 3, align: 'outside', cap: 'butt', join: 'miter', paint: paint('#ffffff', 'solid') },
  ]

  // Notification Bell Boolean XOR with zero-length closing edge e7 at local (36, 4) -> right seam at x = 54
  const bellXor = node('vector', 36, 4, 18, 17.996810913085938)
  bellXor.name = 'Shape'
  bellXor.booleanOperation = 'exclude'
  bellXor.fills = []
  bellXor.strokes = [
    {
      ...stroke(),
      width: 2,
      align: 'center',
      cap: 'round',
      join: 'round',
      paint: paint('color(srgb 0.5098039507865906 0.5686274766921997 0.6627451181411743 / 1)', 'solid'),
    },
  ]
  bellXor.network = { vertices: [], edges: [], fillRule: 'evenodd' }

  const bellBody = node('vector', 0, 0, 18, 13.5)
  bellBody.fills = []
  bellBody.strokes = []
  bellBody.network = {
    fillRule: 'evenodd',
    filledFaces: [['e0', 'e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7']],
    vertices: [
      { id: 'v0', x: 18, y: 13.5 },
      { id: 'v1', x: 0, y: 13.5 },
      { id: 'v2', x: 2.700000047683716, y: 10.800000190734863 },
      { id: 'v3', x: 2.700000047683716, y: 6.299999713897705 },
      { id: 'v4', x: 9, y: 0 },
      { id: 'v5', x: 15.300000190734863, y: 6.299999713897705 },
      { id: 'v6', x: 15.300000190734863, y: 10.800000190734863 },
      { id: 'v7', x: 18, y: 13.5 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      {
        id: 'e1',
        from: 'v1',
        to: 'v2',
        c1: { x: 1.4911688566207886, y: 13.5 },
        c2: { x: 2.700000047683716, y: 12.291169047355652 },
      },
      { id: 'e2', from: 'v2', to: 'v3' },
      {
        id: 'e3',
        from: 'v3',
        to: 'v4',
        c1: { x: 2.700000099530726, y: 2.820605754852295 },
        c2: { x: 5.52060604095459, y: 0 },
      },
      {
        id: 'e4',
        from: 'v4',
        to: 'v5',
        c1: { x: 12.47939395904541, y: 0 },
        c2: { x: 15.300000138887853, y: 2.820605754852295 },
      },
      { id: 'e5', from: 'v5', to: 'v6' },
      {
        id: 'e6',
        from: 'v6',
        to: 'v7',
        c1: { x: 15.300000190734863, y: 12.291169047355652 },
        c2: { x: 16.50883114337921, y: 13.5 },
      },
      { id: 'e7', from: 'v7', to: 'v0' },
    ],
  }

  const bellClapper = node('vector', 7.442999839782715, 17.098405838012695, 3.114000082015991, 0.8999999761581421)
  bellClapper.fills = []
  bellClapper.strokes = []
  bellClapper.network = {
    fillRule: 'evenodd',
    filledFaces: [['e0', 'e1', 'e2']],
    vertices: [
      { id: 'v0', x: 3.114000082015991, y: 0.0015946744242683053 },
      { id: 'v1', x: 1.5570000410079956, y: 0.8984053134918213 },
      { id: 'v2', x: 0, y: 0.0015946744242683053 },
    ],
    edges: [
      {
        id: 'e0',
        from: 'v0',
        to: 'v1',
        c1: { x: 2.7919820845127106, y: 0.5567185996333137 },
        c2: { x: 2.198761761188507, y: 0.8984053134918213 },
      },
      {
        id: 'e1',
        from: 'v1',
        to: 'v2',
        c1: { x: 0.9152383208274841, y: 0.8984053134918213 },
        c2: { x: 0.32201799750328064, y: 0.5567185996333137 },
      },
      { id: 'e2', from: 'v2', to: 'v0' },
    ],
  }

  bellXor.children = [bellBody.id, bellClapper.id]
  board.children = [profileDot.id, messageDot.id, bellXor.id]
  doc.nodes = {
    [board.id]: board,
    [profileDot.id]: profileDot,
    [messageDot.id]: messageDot,
    [bellXor.id]: bellXor,
    [bellBody.id]: bellBody,
    [bellClapper.id]: bellClapper,
  }
  page.children = [board.id]
  return { doc, boardId: board.id, pageId: page.id }
}

test('exportPngBatch selects Figma coherent sampling for .fig documents and resolves status dot + bell seam pixels (#1363)', async () => {
  installExportWorker()
  const { doc, boardId, pageId } = buildStatusAndBellBoard()
  const snapshotBefore = JSON.stringify(doc)

  const [asset] = await exportPngBatch(doc, pageId, [1], {
    kind: 'selection',
    nodeIds: [boardId],
  })
  expect(doc.rasterProfile).toBe('analytic')
  expect(JSON.stringify(doc)).toBe(snapshotBefore)
  expect(capturedRequests.at(-1)?.options.rasterProfile).toBe('figma')

  const rgba = decodePngRgba(new Uint8Array(await asset.blob.arrayBuffer()))
  const pixelAt = (x: number, y: number) => {
    const offset = (y * 64 + x) * 4
    return [...rgba.subarray(offset, offset + 4)]
  }
  // Profile Dot edge (matches (1402, 20))
  expect(pixelAt(11, 4)).toEqual([163, 227, 200, 255])
  // Message Dot edge (matches (1271, 31))
  expect(pixelAt(26, 6)).toEqual([117, 214, 172, 255])
  // Bell left interior cusp emits round join; right zero-length seam terminates cleanly (matches (1316, 45))
  expect(pixelAt(35, 17)).toEqual([130, 145, 169, 255])
  expect(pixelAt(54, 17)).toEqual([255, 255, 255, 255])

  // Oversized exports (> 8192 px side) keep the document's analytic sampler so large exports still succeed
  const wide = structuredClone(doc)
  wide.nodes[boardId].width = 9000
  await exportPngBatch(wide, pageId, [1], { kind: 'selection', nodeIds: [boardId] })
  expect(capturedRequests.at(-1)?.options.rasterProfile).toBe('analytic')

  // Sketch-bound layers appended into a .fig document also keep the analytic sampler
  const withSketch = structuredClone(doc)
  withSketch.designSystem!.sketchContainers!.nodeMetadata = {
    [boardId]: { bindings: { sketchObjectId: 'sketch-layer-1' } },
  }
  await exportPngBatch(withSketch, pageId, [1], { kind: 'selection', nodeIds: [boardId] })
  expect(capturedRequests.at(-1)?.options.rasterProfile).toBe('analytic')
})

const localFigPath = process.env.FIGMA_817_FIXTURE_PATH || ''
const localPngPath = process.env.FIGMA_817_PNG_PATH || ''

test.skipIf(!localFigPath || !localPngPath || !existsSync(localFigPath) || !existsSync(localPngPath))(
  'local Figma-817-native-original.fig 02_E-Commerce_Products 1x PNG export matches status icons and list controls (#1363)',
  async () => {
    installExportWorker()
    vi.stubGlobal('fetch', async (input: unknown) => {
      const url = String(input)
      const localUrl = url.includes('/kernel/design_kernel_bg.wasm')
        ? new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)
        : new URL(`../public${url.startsWith('/') ? url : `/${url}`}`, import.meta.url)
      return new Response(readFileSync(localUrl), { status: 200 })
    })

    const figRaw = readFileSync(localFigPath)
    const refPng = readFileSync(localPngPath)
    expect(createHash('sha256').update(figRaw).digest('hex')).toBe(
      '5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783',
    )
    expect(createHash('sha256').update(refPng).digest('hex')).toBe(
      '07ac6dbfd79deddc3b29b8187a35860f22bdf37e0f0c773df63549d59fa98461',
    )

    const exportIsolated = async () => {
      const imported = importFig(new Uint8Array(figRaw), 'Figma-817-native-original')
      const fonts = await matchBundledImportFonts(
        imported.document,
        undefined,
        imported.instanceTextLayouts,
      )
      if (fonts.changed) retainFigTextBoxes(imported.document)
      const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
      const board = Object.values(prepared.nodes).find(
        (n) => n.name === '02_E-Commerce_Products',
      )!
      const page = prepared.pages.find((p) => p.children.includes(board.id))!
      const [asset] = await exportPngBatch(prepared, page.id, [1], {
        kind: 'selection',
        nodeIds: [board.id],
      })
      expect(asset.width).toBe(1440)
      expect(asset.height).toBe(1030)
      return new Uint8Array(await asset.blob.arrayBuffer())
    }

    const firstBytes = await exportIsolated()
    const secondBytes = await exportIsolated()
    expect(Buffer.from(firstBytes).equals(Buffer.from(secondBytes))).toBe(true)

    const actual = decodePngRgba(firstBytes)
    const expected = decodePngRgba(refPng)
    expect(actual.length).toBe(1440 * 1030 * 4)
    expect(expected.length).toBe(1440 * 1030 * 4)

    const pixelAt = (buf: Buffer, x: number, y: number) => {
      const i = (y * 1440 + x) * 4
      return [...buf.subarray(i, i + 4)]
    }
    expect(pixelAt(actual, 1316, 45)).toEqual([255, 255, 255, 255])
    expect(pixelAt(actual, 1402, 20)).toEqual([163, 227, 200, 255])
    expect(pixelAt(actual, 1271, 31)).toEqual([117, 214, 172, 255])

    let gt2 = 0
    let gt16 = 0
    let alphaDiff = 0
    for (let i = 0; i < expected.length; i += 4) {
      const d = Math.max(
        Math.abs(actual[i] - expected[i]),
        Math.abs(actual[i + 1] - expected[i + 1]),
        Math.abs(actual[i + 2] - expected[i + 2]),
        Math.abs(actual[i + 3] - expected[i + 3]),
      )
      if (d > 2) gt2++
      if (d > 16) gt16++
      if (actual[i + 3] !== expected[i + 3]) alphaDiff++
    }
    expect(alphaDiff).toBe(0)
    expect(gt2).toBeLessThanOrEqual(850)
    expect(gt16).toBeLessThanOrEqual(60)
  },
  60_000,
)
