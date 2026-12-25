import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { presentChrome } from './english-chrome'
import { exportPdfVector } from './export'
import { collectExportablePdfFrames, exportFramesToPdfBook } from './export-frames-pdf'
import { pdfVectorIssues } from './export-metadata'
import { VectorEngine, transcode_export_png } from './generated/design-kernel/design_kernel'
import type { KernelOptions } from './kernel/client'
import { compositorModes, webglCompositorModes } from './kernel/gpu/compositor-modes'
import { bindScenePlan, type NativeScenePlan } from './kernel/gpu/scene-index'
import { applyShaderEffectPlanes, applyShaderEffectSurface, type ShaderEffectHost } from './kernel/gpu/shader-effect'
import type { GpuNode, GpuPaint, GpuScene, Rect } from './kernel/gpu/types'
import type { Surface } from './kernel/gpu/renderer-surface-math'
import { ensureKernelLayoutEngine, initializePicking } from './kernel/picking'
import { blank, effect, node, paint, stroke } from './model'
import { defaultShaderDefinition } from './shader-model'
import { readBlobBytes } from './shared/encoding'
import {
  sketchExportBlockedLayers,
  sketchExportDiscardableRefusal,
  sketchExportFailureText,
  sketchExportFallbackKind,
  sketchExportNoticeText,
  sketchExportRefusalCode,
} from './sketch-export-failure-text'

const TINY_PNG_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))

class ExportCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  private terminated = false
  constructor() {
    this.engine.load_font(fontBytes)
  }
  postMessage(request: { id: number; document?: string; options: KernelOptions }) {
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('export test worker only serves export regions')
        let bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        }))
        if (request.options.exportFormat) {
          bytes = transcode_export_png(bytes, request.options.exportFormat, region.scale)
        }
        const copy = bytes.slice()
        this.onmessage?.({
          data: { id: request.id, buffer: copy.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' },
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

async function withExportWorker<T>(fn: () => Promise<T>): Promise<T> {
  const prev = (globalThis as { Worker?: unknown }).Worker
  ;(globalThis as { Worker?: unknown }).Worker = ExportCpuWorker
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete (globalThis as { Worker?: unknown }).Worker
    else (globalThis as { Worker?: unknown }).Worker = prev
  }
}

function makeShaderNode(withEffect = true): GpuNode {
  const bakedPaint: GpuPaint = {
    id: 'p-baked',
    kind: 'image',
    color: '#000000',
    opacity: 0.75,
    visible: true,
    blend: 'normal',
    angle: 0,
    fit: 'stretch',
    stops: [],
    image: TINY_PNG_URI,
  }
  const fx = effect('shader')
  fx.opacity = 0.75
  fx.shader = defaultShaderDefinition('fx-test', 'FX Test')
  return {
    id: 'n1',
    rect: { x: 0, y: 0, w: 64, h: 48 },
    matrix: [1, 0, 0, 1, 0, 0],
    inverse: [1, 0, 0, 1, 0, 0],
    size: [64, 48],
    opaqueCoverage: false,
    passthrough: false,
    backdropBox: [0, 0, 64, 48],
    fill: { rect: { x: 0, y: 0, w: 64, h: 48 }, first: 0, count: 0, rule: 'nonzero' },
    fills: [bakedPaint],
    strokes: [],
    children: [],
    mask: false,
    clip: false,
    opacity: 1,
    blend: 'normal',
    effects: withEffect ? [fx] : [],
    ...(withEffect ? { shaderEffects: [{ index: 0, paint: bakedPaint }] } : {}),
  }
}

function makeScene(n: GpuNode): GpuScene {
  return {
    version: 8,
    width: 64,
    height: 48,
    extent: { x: 0, y: 0, w: 64, h: 48 },
    background: '#ffffff',
    transparent: true,
    grid: false,
    checkerboard: false,
    checkerboardSize: 16,
    view: { x: 0, y: 0, zoom: 1 },
    roots: [n.id],
    nodes: { [n.id]: n },
    vertices: [],
    curves: [],
    colors: {},
    backdropSamples: false,
    coherentSamples: false,
    integratedBlur: false,
    floatCompositing: false,
    softwareRaster: false,
  }
}

function makeHost(failOnPaintCall?: number) {
  let nextId = 1
  const live = new Set<number>()
  const makeSurface = (r: Rect): Surface => {
    const id = nextId++
    live.add(id)
    return { rect: r, texture: { width: r.w, height: r.h, bytes: r.w * r.h * 4, resource: id } }
  }
  let paintCalls = 0
  const calls: string[] = []
  const sampleIndicesSeen: (number | undefined)[] = []

  const host: ShaderEffectHost = {
    sampleIndex: undefined,
    surfaceNeedsAdmission: () => false,
    reclaimForSurface: vi.fn(async () => {}),
    checkFrameCurrent: vi.fn(),
    run: vi.fn((mode: number, out: Rect, _inputs?: Surface[], set?: (u: Float32Array) => void) => {
      const u = new Float32Array(256)
      set?.(u)
      calls.push(`run:${mode}`)
      return makeSurface(out)
    }),
    paint: vi.fn((_n, p, _mask) => {
      paintCalls += 1
      sampleIndicesSeen.push(host.sampleIndex)
      calls.push(`paint:${p.kind}`)
      if (failOnPaintCall !== undefined && paintCalls === failOnPaintCall) {
        throw new Error('simulated paint abort')
      }
      return makeSurface(_n.rect)
    }),
    combine: vi.fn((_a, _b, r, outside) => {
      calls.push(`combine:${outside ? 'outside' : 'inside'}`)
      return makeSurface(r)
    }),
    compose: vi.fn((_src, _dst, mode) => {
      calls.push(`compose:${mode}`)
      return makeSurface(_dst.rect)
    }),
    release: vi.fn((...surfaces: (Surface | undefined)[]) => {
      for (const s of surfaces) {
        if (s) live.delete(s.texture.resource as number)
      }
    }),
  }
  return { host, live, makeSurface, calls, sampleIndicesSeen }
}

beforeAll(async () => {
  await initializePicking()
  await ensureKernelLayoutEngine()
})

describe('#6858 Arm 1 — GPU shader fills, shader effects, compositor modes, and SceneIndex', () => {
  test('compositorModes and webglCompositorModes include mode 3 for shader effects', () => {
    const n = makeShaderNode(true)
    const scene = makeScene(n)
    expect(compositorModes(scene).has(3)).toBe(true)
    expect(webglCompositorModes(scene, true).has(3)).toBe(true)
    expect(webglCompositorModes(scene, false).has(3)).toBe(true)
  })

  test('bindScenePlan retains baked shaderEffects image URIs in SceneIndex.images', () => {
    const n = makeShaderNode(true)
    const fxUri = 'data:image/png;base64,effect-only-uri'
    n.shaderEffects = [{ index: 0, paint: { ...n.fills[0], image: fxUri } }]
    const scene = makeScene(n)
    const plan: NativeScenePlan = {
      version: 1,
      nodes: [n.id],
      roots: [n.id],
      parents: [],
      rootFor: [[n.id, n.id]],
      unknownEffectSubtrees: [],
      imageUses: [[n.id, 0, 0]],
      features: 0,
    }
    const index = bindScenePlan(scene, plan)
    expect(index.images.has(TINY_PNG_URI)).toBe(true)
    expect(index.images.has(fxUri)).toBe(true)
  })

  test('applyShaderEffectSurface executes source-atop pass chain and releases all intermediates', async () => {
    const n = makeShaderNode(true)
    const { host, live, makeSurface, calls } = makeHost()
    const layer = makeSurface(n.rect)

    const out = await applyShaderEffectSurface(host, n, 0, layer)
    expect(calls).toEqual([
      'run:12',
      'paint:image',
      'run:15',
      'combine:outside',
      'run:15',
      'compose:plus-lighter',
    ])
    // Only the returned output surface remains live; input layer + all 5 intermediates were released.
    expect([...live]).toEqual([out.texture.resource])
  })

  test('applyShaderEffectPlanes sets each sampleIndex 0..3, restores prior sampleIndex, and leaks zero surfaces on abort', async () => {
    const n = makeShaderNode(true)
    const ok = makeHost()
    ok.host.sampleIndex = 99
    const planes = [0, 1, 2, 3].map(() => ok.makeSurface(n.rect))
    const out = await applyShaderEffectPlanes(ok.host, n, 0, planes)
    expect(out).toHaveLength(4)
    expect(ok.sampleIndicesSeen).toEqual([0, 1, 2, 3])
    expect(ok.host.sampleIndex).toBe(99)
    expect([...ok.live].sort((a, b) => a - b)).toEqual(
      out.map(s => s.texture.resource as number).sort((a, b) => a - b),
    )

    // Mid-loop abort must release partial outputs and keep original planes intact for caller cleanup.
    const abort = makeHost(3)
    const abortPlanes = [0, 1, 2, 3].map(() => abort.makeSurface(n.rect))
    await expect(applyShaderEffectPlanes(abort.host, n, 0, abortPlanes)).rejects.toThrow('simulated paint abort')
    expect(abort.host.sampleIndex).toBeUndefined()
    expect([...abort.live].sort((a, b) => a - b)).toEqual(
      abortPlanes.map(s => s.texture.resource as number).sort((a, b) => a - b),
    )
  })
})

describe('#6858 Arm 2 — PDF vector & booklet export with Schema 44 WGSL shader fills', () => {
  test('pdfVectorIssues flags shader fills/strokes with English chrome and exportPdfVector/exportFramesToPdfBook succeed', async () => {
    const doc = blank('Shader PDF')
    doc.schemaVersion = 44
    const frame = node('frame', 0, 0, 200, 140)
    frame.name = 'Shader Frame'
    frame.fills = [paint('#ffffff')]
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.name = 'Shader Rect'
    const shFill = paint('#000000', 'shader')
    shFill.shader = defaultShaderDefinition('pdf-grad', 'PDF Gradient')
    rect.fills = [shFill]
    frame.children = [rect.id]
    doc.nodes[frame.id] = frame
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [frame.id]

    const pageId = doc.pages[0].id
    expect(pdfVectorIssues(doc, pageId)).toContain('着色器填充')
    expect(presentChrome('着色器填充', 'en')).toBe('shader fills')

    // Shader stroke is also flagged by pdfVectorIssues.
    const strokeDoc = blank('Shader Stroke PDF')
    strokeDoc.schemaVersion = 44
    const sRect = node('rectangle', 0, 0, 100, 60)
    sRect.fills = []
    const shStroke = stroke('#000000', 4)
    shStroke.paint.kind = 'shader'
    shStroke.paint.shader = defaultShaderDefinition('pdf-stroke', 'PDF Stroke')
    sRect.strokes = [shStroke]
    strokeDoc.nodes[sRect.id] = sRect
    strokeDoc.pages[0].children = [sRect.id]
    expect(pdfVectorIssues(strokeDoc, strokeDoc.pages[0].id)).toContain('着色器填充')

    const frames = collectExportablePdfFrames(doc, { pageId })
    expect(frames).toHaveLength(1)
    expect(frames[0].vectorIssues).toContain('着色器填充')
    expect(frames[0].rasterFallback).toBe(true)

    await withExportWorker(async () => {
      const pdfAsset = await exportPdfVector(doc, pageId)
      const pdfBytes = await readBlobBytes(pdfAsset.blob)
      expect(new TextDecoder('latin1').decode(pdfBytes.slice(0, 5))).toBe('%PDF-')

      const book = await exportFramesToPdfBook(doc, { frameIds: [frame.id], pageId })
      const bookBytes = await readBlobBytes(book.blob)
      expect(book.pageCount).toBe(1)
      expect(book.rasterFallbackCount).toBe(1)
      expect(new TextDecoder('latin1').decode(bookBytes.slice(0, 5))).toBe('%PDF-')
    })
  })
})

describe('#6858 Arm 3 — Sketch export refusal codes, fallback classification, and discard notices', () => {
  test('shader-fill, shader-effect, and code-layer refusals localize cleanly and offer discard fallback', () => {
    const doc = blank('Sketch Refusal')
    doc.schemaVersion = 44
    const fillRect = node('rectangle', 0, 0, 80, 60)
    fillRect.name = 'Shader Card'
    fillRect.fills = [{ ...paint('#000000', 'shader'), shader: defaultShaderDefinition('s-fill', 'Fill') }]
    const fxRect = node('rectangle', 90, 0, 80, 60)
    fxRect.name = 'Glow Layer'
    const shFx = effect('shader')
    shFx.shader = defaultShaderDefinition('s-fx', 'FX')
    fxRect.effects = [shFx]
    const codeFrame = node('frame', 0, 80, 120, 80)
    codeFrame.name = 'Canvas Widget'
    codeFrame.codeLayer = { language: 'javascript', source: 'function render(ctx) { ctx.clear("#000"); }' }
    doc.nodes[fillRect.id] = fillRect
    doc.nodes[fxRect.id] = fxRect
    doc.nodes[codeFrame.id] = codeFrame
    doc.pages[0].children = [fillRect.id, fxRect.id, codeFrame.id]

    const cases: readonly { raw: string; code: string; expectedLayer: string }[] = [
      {
        raw: 'Sketch export cannot preserve a WGSL shader fill; save the native FD document or rasterize first [sketch-refusal:shader-fill]',
        code: 'shader-fill',
        expectedLayer: 'Shader Card',
      },
      {
        raw: 'Sketch export cannot preserve a WGSL shader effect; save the native FD document or rasterize first [sketch-refusal:shader-effect]',
        code: 'shader-effect',
        expectedLayer: 'Glow Layer',
      },
      {
        raw: `Sketch export cannot preserve a Code Layer on layer \`${codeFrame.id}\`; save the native FD document to retain the code layer [sketch-refusal:code-layer]`,
        code: 'code-layer',
        expectedLayer: 'Canvas Widget',
      },
    ]

    for (const entry of cases) {
      expect(sketchExportRefusalCode(entry.raw)).toBe(entry.code)
      expect(sketchExportDiscardableRefusal(entry.raw)).toBe(true)
      expect(sketchExportFallbackKind(entry.raw)).toBe('discard')
      const zh = sketchExportFailureText(entry.raw, 'zh-CN', id => doc.nodes[id]?.name)
      const en = sketchExportFailureText(entry.raw, 'en', id => doc.nodes[id]?.name)
      expect(zh).toBeTruthy()
      expect(en).toBeTruthy()
      expect(en).not.toMatch(/[\u4e00-\u9fff]/)
      expect(sketchExportBlockedLayers(entry.raw, doc, 'en')).toContain(entry.expectedLayer)
    }

    for (const notice of ['discarded-shader-fill', 'discarded-shader-effect', 'discarded-code-layer']) {
      const zh = sketchExportNoticeText(notice, 'zh-CN')
      const en = sketchExportNoticeText(notice, 'en')
      expect(zh).toBeTruthy()
      expect(en).toBeTruthy()
      expect(en).not.toMatch(/[\u4e00-\u9fff]/)
      expect(en).not.toBe('Some features were approximated in the Sketch copy.')
    }
  })
})
