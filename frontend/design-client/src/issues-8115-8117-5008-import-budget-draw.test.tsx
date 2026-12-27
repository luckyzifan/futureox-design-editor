import React from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  firstFrameFailureText,
  isDecodedImageBudgetFailure,
  kernelBudgetFailureText,
  presentKernelStatus,
} from './canvas-status-label'
import {
  assertDocumentSerializationBudget,
  capacityFromMemory,
  documentCapacity,
  isSerializationStringLengthError,
  utf8Bytes,
} from './document-capacity'
import { admitDocumentSync } from './document-admission'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { editableNetwork } from './editable-network'
import { importFailureCode, ImportFailure, ImportStage } from './import-diagnostics'
import { importFailureKind, importFailureText } from './import-failure-text'
import { importFileInWorker, importPreparedDesignInWorker } from './import-file-worker'
import { KERNEL_ERROR_CODES, isDocumentCapacityError } from './kernel/error-codes'
import { GpuRenderer } from './kernel/gpu/renderer'
import type { Driver, Texture } from './kernel/gpu/types'
import { initializeKernelModule, validateKernelDocument } from './kernel/module'
import { KernelSurface, type SurfaceProps } from './kernel/Surface'
import { ProgressiveSurface } from './kernel/ProgressiveSurface'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { serializeDocumentJson } from './document-compact-json'
import { startCanvasWidthToolDrag } from './width-tool-hit'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function makeEditor(doc: DesignDocument) {
  const e = new Editor(doc)
  editors.push(e)
  return e
}

function renderKernelSurfaceHarness() {
  const slots: any[] = []
  let cursor = 0
  const hooks = {
    useState(init: any) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
      return [slots[i], (value: any) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
    },
    useRef(init: any) { const i = cursor++; return slots[i] ??= { current: init } },
    useMemo(fn: any, deps: any[]) {
      const i = cursor++
      const old = slots[i]
      if (!old || deps.some((v, j) => !Object.is(v, old.deps[j]))) slots[i] = { deps, value: fn() }
      return slots[i].value
    },
    useCallback(fn: any) { const i = cursor++; return slots[i] ??= fn },
    useSyncExternalStore(_: any, snapshot: () => any) { cursor++; return snapshot() },
    useLayoutEffect() { cursor++ },
  }
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  return (props: SurfaceProps) => {
    cursor = 0
    const previous = internals.H
    internals.H = hooks
    try { return KernelSurface(props) } finally { internals.H = previous }
  }
}

function findChild(tree: any, type: unknown) {
  return [tree.props.children].flat(Infinity).find((value: any) => value?.type === type)
}
function findByClass(tree: any, className: string) {
  return [tree.props.children].flat(Infinity).find((value: any) => value?.props?.className === className)
}

function pngHeaderDataUri(width: number, height: number): string {
  const bytes = new Uint8Array(29)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
}

describe('#8115 first-frame decoded image budget explanation and managed PNG mip streaming', () => {
  const sketchBudgetMsg = 'Decoded image budget exceeded: 1000x8600 source pixels cannot fit without loss; automatic downsampling is disabled'
  const figBudgetMsg = 'Decoded image budget exceeded: 5760x3840 source pixels cannot fit without loss; automatic downsampling is disabled'

  test('recognizes both raw and Error-prefixed decoded image budget errors while rejecting private payloads', () => {
    for (const msg of [sketchBudgetMsg, figBudgetMsg, `Error: ${sketchBudgetMsg}`, `Error: ${figBudgetMsg}`, 'Error: Decoded image budget exceeded']) {
      expect(isDecodedImageBudgetFailure(msg)).toBe(true)
      expect(isDecodedImageBudgetFailure(new Error(msg))).toBe(true)
    }
    for (const bad of [
      'Decoded image budget exceeded: private payload',
      'Error: Decoded image budget exceeded: private payload',
      'private Decoded image budget exceeded',
    ]) {
      expect(isDecodedImageBudgetFailure(bad)).toBe(false)
      expect(kernelBudgetFailureText(bad, 'zh-CN', false)).toBeUndefined()
      expect(firstFrameFailureText(bad, 'en')).toBeUndefined()
    }
  })

  test('distinguishes first-frame refusal from retained-picture notice in zh-CN and en', () => {
    const firstZh = kernelBudgetFailureText(`Error: ${sketchBudgetMsg}`, 'zh-CN', false)!
    const firstEn = kernelBudgetFailureText(`Error: ${figBudgetMsg}`, 'en', false)!
    expect(firstZh).toContain('图片解码像素预算')
    expect(firstZh).toContain('文档已打开')
    expect(firstZh).not.toContain('当前画面已保留')
    expect(firstEn).toContain('decoded pixel budget')
    expect(firstEn).toContain('document is open')
    expect(firstEn).not.toContain('current picture is retained')

    // Default retained=true stays compatible with existing covered-canvas status wording.
    expect(kernelBudgetFailureText(sketchBudgetMsg, 'zh-CN')).toBe('图片解码超出像素预算，当前画面已保留')
    expect(kernelBudgetFailureText(figBudgetMsg, 'en')).toBe('Decoded image budget exceeded. The current picture is retained.')

    // presentKernelStatus respects retained: false and translates the Chinese first-frame status to English.
    expect(presentKernelStatus(`Error: ${sketchBudgetMsg}`, 'zh-CN', { retained: false })).toBe(firstZh)
    expect(presentKernelStatus(`Error: ${figBudgetMsg}`, 'en', { retained: false })).toBe(firstEn)
    expect(presentKernelStatus(firstZh, 'en')).toBe(firstEn)
  })

  test('KernelSurface first-frame overlay shows controlled localized budget explanation without blocking UI', () => {
    const prevWindow = (globalThis as { window?: unknown }).window
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { devicePixelRatio: 2 } })
    try {
      const doc = blank('1000x8600 Sketch')
      const props: SurfaceProps = {
        document: doc,
        pageId: doc.pages[0].id,
        width: 900,
        height: 650,
        view: { x: 0, y: 0, zoom: 1 },
        grid: false,
      }
      const render = renderKernelSurfaceHarness()
      let tree = render(props)
      findChild(tree, ProgressiveSurface).props.onRenderFailure(new Error(sketchBudgetMsg))
      tree = render(props)
      const firstFrameZh = findByClass(tree, 'kernel-first-frame')
      expect(firstFrameZh).toBeDefined()
      expect(firstFrameZh.props.style.pointerEvents).toBe('none')
      expect(firstFrameZh.props.children).toContain('图片解码像素预算')
      expect(firstFrameZh.props.children).not.toContain('Decoded image budget exceeded')
      expect(firstFrameZh.props.children).not.toContain('当前画面已保留')

      // Switching UI locale dynamically updates the controlled first-frame explanation.
      interfacePreference.set({ locale: 'en' })
      tree = render(props)
      const firstFrameEn = findByClass(tree, 'kernel-first-frame')
      expect(firstFrameEn.props.children).toContain('decoded pixel budget')
      expect(firstFrameEn.props.children).not.toContain('current picture is retained')

      // Generic failure without a budget reason keeps the standard localized fallback.
      interfacePreference.set({ locale: 'zh-CN' })
      findChild(tree, ProgressiveSurface).props.onRenderFailure()
      tree = render(props)
      expect(findByClass(tree, 'kernel-first-frame').props.children).toBe('画布暂未绘制完成')
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: prevWindow })
    }
  })

  test('color-managed PNG above Rust 8 MP MANAGED_IMAGE_PIXEL_LIMIT streams bounded window at mip level > 0 on display while keeping readback exact', () => {
    const uploaded: { width: number; height: number; bytes: number }[] = []
    const driver = {
      name: 'webgpu',
      managed: true,
      hdr: false,
      linearLight: true,
      displayMath: false,
      sourceImageLimit: 16384,
      scratchBytes: 0,
      resourceEpoch: 1,
      completedResourceEpoch: 1,
      uploadLinear: vi.fn((data: Float32Array, width: number, height: number) => {
        const texture = { width, height, bytes: data.byteLength, resource: {} } as Texture
        uploaded.push({ width, height, bytes: texture.bytes })
        return texture
      }),
      uploadParameters: vi.fn((data: Float32Array, width: number, height: number) => ({
        width, height, bytes: data.byteLength, resource: {},
      }) as Texture),
      destroy: vi.fn(),
    } as unknown as Driver

    const uri = pngHeaderDataUri(4096, 2049) // 8,392,704 px > 8,388,608 MANAGED_IMAGE_PIXEL_LIMIT, <= 8192 per side
    const renderer = new GpuRenderer(driver, true) as any
    const fullDecode = vi.fn(() => {
      throw new Error('Decoded image budget exceeded: 4096x2049 source pixels cannot fit without loss; automatic downsampling is disabled')
    })
    const sampleWindow = vi.fn((_uri: string, _dims: readonly number[], window: { w: number; h: number }) =>
      new Float32Array(window.w * window.h * 4))
    renderer.managedImageLoader = Object.assign(fullDecode, {
      dimensions: () => [4096, 2049] as [number, number],
      sampleWindow,
    })
    renderer.frameBudget = 256 * 1024 * 1024
    renderer.scene = {
      coherentSamples: true,
      floatCompositing: true,
      colorManagement: { documentSpace: 'srgb', displaySpace: 'srgb' },
      sourceDetailTile: false,
      nodes: {},
      view: { x: 0, y: 0, zoom: 0.5 },
      extent: { x: 0, y: 0, w: 128, h: 128 },
      output: { x: 0, y: 0, w: 128, h: 128 },
    }
    renderer.sampleIndex = 0
    renderer.outputFrame = { present: true, readback: false }

    const targetNode = {
      rect: { x: 0, y: 0, w: 128, h: 128 },
      matrix: [0.5, 0, 0, 0.5, 0, 0],
      size: [2048, 1024.5],
      fills: [],
      children: [],
      effects: [],
      strokes: [],
    }
    const targetPaint = {
      kind: 'image',
      color: '#000000',
      image: uri,
      visible: true,
      opacity: 1,
      blend: 'normal',
      stops: [],
      angle: 0,
      fit: 'stretch',
      sketchBitmapSampling: true,
    }

    expect(renderer.imageLevel(targetNode, targetPaint)).toBeGreaterThan(0)
    const painted = renderer.sourceImagePaint(targetNode, targetPaint)
    expect(painted).toBeDefined()
    expect(fullDecode).not.toHaveBeenCalled()
    expect(sampleWindow).toHaveBeenCalledOnce()
    expect(uploaded).toHaveLength(1)
    expect(renderer.frameBudget).toBe(256 * 1024 * 1024)

    // Exact readback / export path must never window.
    renderer.outputFrame = { present: true, readback: true }
    expect(renderer.sourceImagePaint(targetNode, targetPaint)).toBeUndefined()
  })
})

describe('#8117 large Sketch import string-length & WASM trap fail-closed handling and localized stage guidance', () => {
  test('assertDocumentSerializationBudget matches exact UTF-8 JSON bytes and fails closed before JSON.stringify when over budget', () => {
    const sample = {
      id: 'doc-1',
      text: '中文😀\n"quote"\\slash\u0007\ud800',
      nums: [0, -0, 1.5, NaN, Infinity],
      flags: [true, false, null, undefined],
      nested: { a: 'plain_ascii_base64_ABC123+/=' },
    }
    const policy = capacityFromMemory(64 * 1024 * 1024, 'unit-test')
    const expected = utf8Bytes(JSON.stringify(sample))
    expect(assertDocumentSerializationBudget(sample, policy)).toBe(expected)

    const tightPolicy = capacityFromMemory(1024, 'tight-test') // documentBytes = 128
    expect(() => assertDocumentSerializationBudget({ payload: 'A'.repeat(200) }, tightPolicy))
      .toThrow(KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT)
  })

  test('admitDocumentSync rejects over-budget documents with DOCUMENT_RESOURCE_LIMIT before calling JSON.stringify', () => {
    const policy = documentCapacity()
    const oversized = { ...blank('Oversized Sketch'), portableExtra: 'A'.repeat(policy.documentBytes + 1024) }
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    let caught: unknown
    try {
      admitDocumentSync(oversized)
    } catch (error) {
      caught = error
    }
    expect(isDocumentCapacityError(caught)).toBe(true)
    expect(stringifySpy).not.toHaveBeenCalled()
  })

  test('admitDocumentSync converts V8 RangeError(Invalid string length) from JSON.stringify into DOCUMENT_RESOURCE_LIMIT', () => {
    const doc = blank('V8 string limit')
    vi.spyOn(JSON, 'stringify').mockImplementationOnce(() => {
      throw new RangeError('Invalid string length')
    })
    expect(isSerializationStringLengthError(new RangeError('Invalid string length'))).toBe(true)
    expect(isSerializationStringLengthError(new Error('Invalid string length'))).toBe(false)
    let caught: unknown
    try {
      admitDocumentSync(doc)
    } catch (error) {
      caught = error
    }
    expect(isDocumentCapacityError(caught)).toBe(true)
    expect(String(caught)).toContain(KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT)
  })

  test('importFailureText localizes unreachable, Invalid string length, and DOCUMENT_RESOURCE_LIMIT with stage & safe recovery', () => {
    const cases: Array<{
      error: unknown
      kind: ReturnType<typeof importFailureKind>
      zhStage: string
      enStage: string
      forbidden: string[]
    }> = [
      {
        error: Object.assign(new Error('unreachable'), { importStage: ImportStage.decode }),
        kind: 'import-wasm-trap',
        zhStage: '文件解码阶段',
        enStage: 'file decoding',
        forbidden: ['unreachable', 'RuntimeError'],
      },
      {
        error: Object.assign(new Error('Uncaught RuntimeError: unreachable'), { importStage: ImportStage.worker }),
        kind: 'import-wasm-trap',
        zhStage: '独立导入进程阶段',
        enStage: 'import worker execution',
        forbidden: ['unreachable', 'RuntimeError'],
      },
      {
        error: Object.assign(new RangeError('Invalid string length'), { importStage: ImportStage.validate }),
        kind: 'import-string-length-limit',
        zhStage: '文档准备与校验阶段',
        enStage: 'document preparation and validation',
        forbidden: ['Invalid string length', 'RangeError'],
      },
      {
        error: `${KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT}: 600000000 serialized bytes exceed this session's 536870912-byte document allowance`,
        kind: 'document-resource-limit',
        zhStage: '导入解码与准备阶段',
        enStage: 'import decoding and preparation',
        forbidden: [KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT, 'serialized bytes'],
      },
    ]

    for (const item of cases) {
      expect(importFailureKind(item.error)).toBe(item.kind)
      const zhHome = importFailureText(item.error, 'zh-CN', false)!
      const enHome = importFailureText(item.error, 'en', false)!
      const zhCanvas = importFailureText(item.error, 'zh-CN', true)!
      const enCanvas = importFailureText(item.error, 'en', true)!

      expect(zhHome).toContain(item.zhStage)
      expect(zhHome).toContain('工作区保持可用')
      expect(enHome).toContain(item.enStage)
      expect(enHome).toContain('workspace remains available')
      expect(zhCanvas).toContain('当前画布中的编辑已保留')
      expect(enCanvas).toContain('current edits are retained')

      for (const forbidden of item.forbidden) {
        expect(zhHome).not.toContain(forbidden)
        expect(enHome).not.toContain(forbidden)
        expect(zhCanvas).not.toContain(forbidden)
        expect(enCanvas).not.toContain(forbidden)
      }
    }

    // Near-miss messages remain unclassified, and getter traps are never invoked.
    expect(importFailureKind(new Error('unreachable private detail'))).toBeUndefined()
    expect(importFailureKind(new Error('Invalid string length: private'))).toBeUndefined()
    const stageGetter = vi.fn(() => { throw new Error('must not invoke getter') })
    const tricky = Object.assign(new Error('unreachable'), {})
    Object.defineProperty(tricky, 'importStage', { get: stageGetter })
    expect(importFailureText(tricky, 'zh-CN', false)).toContain('导入解码与准备阶段')
    expect(stageGetter).not.toHaveBeenCalled()

    // Diagnostic classification stays content-free and stage-accurate.
    expect(importFailureCode(new RangeError('Invalid string length'), ImportStage.validate)).toBe(ImportFailure.size)
    expect(importFailureCode(new Error('unreachable'), ImportStage.decode)).toBe(ImportFailure.decode)
    expect(importFailureCode(new Error('Uncaught RuntimeError: unreachable'), ImportStage.worker)).toBe(ImportFailure.worker)
  })

  test('import worker client preserves importStage across worker errors and reclaims the worker', async () => {
    const instances: Array<{
      onmessage?: (event: { data: unknown }) => void
      onerror?: (event?: { message?: string }) => void
      onmessageerror?: () => void
      postMessage: ReturnType<typeof vi.fn>
      terminate: ReturnType<typeof vi.fn>
    }> = []
    class FakeWorker {
      onmessage?: (event: { data: unknown }) => void
      onerror?: (event?: { message?: string }) => void
      onmessageerror?: () => void
      postMessage = vi.fn()
      terminate = vi.fn()
      constructor() { instances.push(this) }
    }
    const prevWorker = (globalThis as { Worker?: unknown }).Worker
    Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: FakeWorker })
    try {
      const p1 = importFileInWorker(new ArrayBuffer(8), 'large-63mb', 'sketch').catch(err => err)
      instances[0].onmessage?.({ data: { importStage: ImportStage.decode, errorName: 'RuntimeError', error: 'unreachable' } })
      const err1 = await p1
      expect(err1).toBeInstanceOf(Error)
      expect((err1 as { importStage?: number }).importStage).toBe(ImportStage.decode)
      expect(importFailureText(err1, 'zh-CN', false)).toContain('文件解码阶段')
      expect(instances[0].terminate).toHaveBeenCalledOnce()

      const runtime = {
        build: { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) },
        wasmSha256: 'b'.repeat(64),
        fontSha256: 'c'.repeat(64),
      }
      const p2 = importPreparedDesignInWorker(
        new File([new Uint8Array([80, 75])], 'large-72mb.sketch'),
        'sketch',
        runtime,
        new AbortController().signal,
      ).catch(err => err)
      instances[1].onmessage?.({ data: { importStage: ImportStage.validate, errorName: 'RangeError', error: 'Invalid string length' } })
      const err2 = await p2
      expect((err2 as { importStage?: number }).importStage).toBe(ImportStage.validate)
      expect(importFailureText(err2, 'zh-CN', false)).toContain('文档准备与校验阶段')
      expect(instances[1].terminate).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: prevWorker })
    }
  })
})

describe('#5008 draw mode width tool, ellipse anchor mirroring, and boolean individual-stroke regression checks', () => {
  test('Item 2: Shift+W width tool seeds widthProfile on an ordinary plain stroke without moving the layer', () => {
    const doc = blank('Plain width tool')
    const line = node('vector', 10, 20, 120, 40)
    line.fills = []
    line.strokes = [stroke('#111111', 4)]
    line.network = {
      vertices: [{ id: 'v0', x: 0, y: 20 }, { id: 'v1', x: 120, y: 20 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    doc.nodes[line.id] = line
    doc.pages[0].children = [line.id]

    const editor = makeEditor(doc)
    editor.select([line.id])
    editor.set({ tool: 'width' })
    const beforeTransform = [...editor.state.doc.nodes[line.id].transform]
    const drag = startCanvasWidthToolDrag({
      editor,
      p: { x: 70, y: 40 },
      screen: { x: 70, y: 40 },
      pointerId: 1,
      capturedView: { x: 0, y: 0, zoom: 1 },
      selectionBox: { x: 10, y: 20, width: 120, height: 40 },
      hitId: line.id,
    })
    expect(drag).not.toBeNull()
    expect(drag!.kind).toBe('width')
    expect(editor.state.doc.nodes[line.id].strokes[0].widthProfile?.length).toBeGreaterThanOrEqual(3)
    expect(editor.state.doc.nodes[line.id].transform).toEqual(beforeTransform)
    editor.commit()
  })

  test('Item 4b: ellipse editableNetwork assigns mirrored curveModes to all 4 anchors', () => {
    const ellipse = node('ellipse', 0, 0, 120, 80)
    const net = editableNetwork(ellipse)
    expect(net.vertices).toHaveLength(4)
    expect(net.vertices.every(v => net.curveModes?.[v.id] === 'mirrored')).toBe(true)
  })

  test('Item 5: live boolean union on rectangle with strokeWeights.0 binding and explicit strokeSide succeeds and passes Rust kernel validation', async () => {
    await initializeKernelModule()
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Boolean strokeWeights + strokeSide')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'Stroke', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.c = 'Default'
    doc.designSystem.variables.sw = { name: 'TopStroke', kind: 'number', collection: 'c', values: { Default: 6 } }
    doc.designSystem.variables.fill = { name: 'Brand', kind: 'color', collection: 'c', values: { Default: '#3b82f6' } }

    const rectB = node('rectangle', 40, 20, 100, 80)
    rectB.fills = [paint('#ef4444')]
    const rectA = node('rectangle', 0, 0, 100, 80)
    rectA.fills = [paint('#3b82f6')]
    rectA.strokes = [{ ...stroke('#111827', 4), strokeSide: 'top' }]
    rectA.strokeWeights = [6, 0, 0, 0]
    rectA.bindings = { 'strokeWeights.0': 'sw', 'fills.0.color': 'fill' }
    doc.nodes[rectB.id] = rectB
    doc.nodes[rectA.id] = rectA
    // Put rectA front-most so Figma union inherits rectA's style, strokes, and bindings.
    doc.pages[0].children = [rectB.id, rectA.id]

    const editor = makeEditor(doc)
    editor.select([rectB.id, rectA.id])
    editor.group(false, 'union')

    const pageChildren = editor.state.doc.pages[0].children
    expect(pageChildren).toHaveLength(1)
    const boolNode = editor.state.doc.nodes[pageChildren[0]]
    expect(boolNode.booleanOperation).toBe('union')
    expect(boolNode.kind).toBe('vector')
    expect(boolNode.strokeWeights).toBeUndefined()
    expect(boolNode.strokes[0].strokeSide).toBeUndefined()
    expect(boolNode.bindings).toEqual({ 'fills.0.color': 'fill' })
    expect(validateDocument(editor.state.doc)).toBe(editor.state.doc)
    expect(() => validateKernelDocument(serializeDocumentJson(editor.state.doc))).not.toThrow()
  })
})
