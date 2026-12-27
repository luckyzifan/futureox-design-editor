import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, node, uid, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { ExportOwner } from './export-ownership'
import { immutableDocument } from './immutable-document'
import { reclaimAllKernelMemory } from './kernel/client'
import { connectNativePreparation } from './kernel/native-preparation'
import { capacityFromMemory } from './document-capacity'
import {
  currentPreparedDocumentJson,
  forkPreparedDocument,
  prepareDocument,
  prepareDocumentJson,
  preparedDocumentEncoding,
} from './prepared-document'
import { serializeDocumentJson } from './document-compact-json'
import * as documentPreparationIdentity from './document-preparation-identity'
import { createExportSession, exportImage } from './export'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import {
  detachArrayBuffer,
  detachStandaloneBuffer,
  replaceRootDocumentId,
} from './replace-root-document-id'
import {
  estimateTabHistoryBytes,
  parkTabHistory,
  type TabHistoryEntry,
} from './tab-history-budget'
import { createFigImageStore } from './import-fig-image-budget'
import { requestDocumentPreparation } from './document-preparation-worker-client'
import { ensureKernelLayoutEngine } from './kernel/picking'
import { importPreparedDesignInWorker } from './import-file-worker'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge } from './desktop'
import { LARGE_DOCUMENT_RECLAIM_BYTES } from './renderer-memory-reclaim'
import { installTestGlobals } from './test-dom'

const sessionsToDispose: DesktopSession[] = []
const editorsToDispose: Editor[] = []

afterEach(() => {
  while (sessionsToDispose.length) sessionsToDispose.pop()?.dispose()
  while (editorsToDispose.length) editorsToDispose.pop()?.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function makeMinimalPng(width = 1, height = 1, extraPayloadBytes = 0): Uint8Array {
  const bytes = new Uint8Array(33 + extraPayloadBytes)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13, false)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  bytes[24] = 8 // bit depth
  bytes[25] = 6 // RGBA
  bytes[26] = 0 // compression
  bytes[27] = 0 // filter
  bytes[28] = 0 // interlace
  return bytes
}

describe('#8080: File-menu page-by-page PNG export zero-clone and session reuse', () => {
  test('ExportOwner.begin skips structuredClone for immutable Editor snapshots and reuses 1 session across 25 pages', async () => {
    await ensureKernelLayoutEngine()
    const doc = blank('25-page document')
    for (let i = 1; i < 25; i++) {
      const pageId = uid()
      const rect = node('rectangle', i * 10, 0, 100, 100)
      doc.nodes[rect.id] = rect
      doc.pages.push({ id: pageId, name: `Page ${i + 1}`, children: [rect.id], background: '#f5f5f5' })
    }
    const editor = new Editor(blank('Initial'))
    editorsToDispose.push(editor)
    expect(editor.load(prepareDocument(doc))).toBe(true)
    expect(immutableDocument(editor.state.doc)).toBe(true)

    const createdUrls: string[] = []
    const revokedUrls: string[] = []
    const owner = new ExportOwner({
      createObjectURL: () => {
        const url = `blob:page-${createdUrls.length}`
        createdUrls.push(url)
        return url
      },
      revokeObjectURL: url => {
        revokedUrls.push(url)
      },
    })
    owner.activate(editor)

    let sessionsCreated = 0
    let sessionsDisposed = 0
    const exportedPages: string[] = []
    const createSession = (snapshot: DesignDocument) => {
      sessionsCreated++
      expect(snapshot).toBe(editor.state.doc)
      return {
        exportPage: async (pageId: string) => {
          exportedPages.push(pageId)
          return { name: `${pageId}@2x.png`, blob: new Blob(['png-bytes'], { type: 'image/png' }) }
        },
        dispose: () => {
          sessionsDisposed++
        },
      }
    }

    try {
      for (const page of editor.state.doc.pages) {
        editor.switchPage(page.id)
        const request = owner.begin(editor, 'menu:png')
        expect(request).not.toBeNull()
        if (!request) throw new Error('expected export request')
        // Privately frozen Editor document must be reused directly without structuredClone.
        expect(request.document).toBe(editor.state.doc)
        const asset = await owner.runWithSession(request, createSession, session => session.exportPage(request.page))
        expect(owner.publish(request, asset)).toBe(true)
        owner.finish(request)
      }

      expect(exportedPages).toHaveLength(25)
      expect(sessionsCreated).toBe(1)
      expect(sessionsDisposed).toBe(0)
      expect(createdUrls).toHaveLength(25)
      // All 24 previous preview URLs were revoked on page switches; only page 25 remains live.
      expect(revokedUrls).toHaveLength(24)

      // Host memory reclaim immediately disposes the idle cached export session.
      reclaimAllKernelMemory()
      expect(sessionsDisposed).toBe(1)
    } finally {
      owner.dispose()
    }
    expect(revokedUrls).toHaveLength(25)
  })

  test('ExportOwner cached session disposes deterministically on edit, document switch, abort, error, and idle timeout', async () => {
    vi.useFakeTimers()
    await ensureKernelLayoutEngine()
    const editor = new Editor(blank('Initial'))
    editorsToDispose.push(editor)
    expect(editor.load(prepareDocument(blank('Lifecycle doc')))).toBe(true)
    expect(immutableDocument(editor.state.doc)).toBe(true)
    const owner = new ExportOwner({
      createObjectURL: () => 'blob:test',
      revokeObjectURL: () => {},
    })
    owner.activate(editor)

    let created = 0
    let disposed = 0
    const factory = () => {
      created++
      return { dispose: () => { disposed++ } }
    }

    try {
      // 1. Idle timeout disposes cached session after 15s.
      const r1 = owner.begin(editor, 'menu:png')
      expect(r1).not.toBeNull()
      if (!r1) throw new Error('missing r1')
      await owner.runWithSession(r1, factory, async () => 'ok')
      owner.finish(r1)
      expect(created).toBe(1)
      expect(disposed).toBe(0)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(disposed).toBe(1)

      // 2. Document edit disposes cached session immediately.
      const r2 = owner.begin(editor, 'menu:png')
      if (!r2) throw new Error('missing r2')
      await owner.runWithSession(r2, factory, async () => 'ok')
      owner.finish(r2)
      expect(created).toBe(2)
      expect(disposed).toBe(1)
      editor.change('rename', draft => { draft.name = 'Edited' })
      expect(disposed).toBe(2)

      // 3. Error inside session disposes it immediately so broken workers are never reused.
      const r3 = owner.begin(editor, 'menu:png')
      if (!r3) throw new Error('missing r3')
      await expect(owner.runWithSession(r3, factory, async () => { throw new Error('render boom') }))
        .rejects.toThrow('render boom')
      owner.finish(r3)
      expect(created).toBe(3)
      expect(disposed).toBe(3)

      // 4. Abort mid-export disposes in-flight session immediately.
      const r4 = owner.begin(editor, 'menu:png')
      if (!r4) throw new Error('missing r4')
      let releaseRun: (() => void) | undefined
      const pending = owner.runWithSession(r4, factory, () => new Promise<void>(resolve => { releaseRun = resolve }))
      expect(created).toBe(4)
      expect(disposed).toBe(3)
      owner.close()
      expect(disposed).toBe(4)
      releaseRun?.()
      await pending
    } finally {
      owner.dispose()
    }
  })

  test('connectNativePreparation skips interactive GPU MessageChannels when interactivePorts is false', async () => {
    const postedTypes: string[] = []
    installTestGlobals({
      window: {
        location: { origin: 'https://design.invalid' },
        postMessage: (data: { type?: string }) => {
          if (typeof data?.type === 'string') postedTypes.push(data.type)
        },
      },
    })
    const { port1, port2 } = new MessageChannel()
    const bridge: NonNullable<DesktopBridge['preparation']> = {
      open: async () => 'session-cpu',
      request: async () => ({ id: 0, value: null }),
      close: async () => {},
      terminalPortV1: true,
      canvasPatchPortV1: true,
      canvasCompilePortV1: true,
    }
    const native = connectNativePreparation(bridge, port1, undefined, undefined, { interactivePorts: false })
    await Promise.resolve()
    await Promise.resolve()
    expect(postedTypes).toEqual([])
    native.close()
    port1.close()
    port2.close()
  })

  test('ExportOwner.runWithSession with real createExportSession reuses 1 worker/load_document and matches standalone PNG bytes', async () => {
    await ensureKernelLayoutEngine()
    const doc = blank('Exact 6-page PNG')
    doc.pages = []
    for (let i = 0; i < 6; i++) {
      const rect = node('rectangle', i * 12, i * 8, 64, 48)
      rect.fills = [{ ...rect.fills[0], color: i % 2 === 0 ? '#2563eb' : '#16a34a' }]
      doc.nodes[rect.id] = rect
      doc.pages.push({ id: uid(), name: `Page ${i + 1}`, children: [rect.id], background: '#f5f5f5' })
    }
    const editor = new Editor(blank('Initial'))
    editorsToDispose.push(editor)
    expect(editor.load(prepareDocument(doc))).toBe(true)

    let workerCount = 0
    let loadDocumentCalls = 0
    class CpuExportWorker {
      onmessage?: (event: { data: Record<string, unknown> }) => void
      onerror?: (event: { message: string }) => void
      private engine = new VectorEngine()
      private terminated = false
      constructor() { workerCount++ }
      postMessage(request: { id?: number; command?: string; document?: string; options?: { pageId: string; exportRegion?: Record<string, unknown>; rasterProfile?: string; colorOutput?: unknown } }) {
        queueMicrotask(() => {
          if (this.terminated || request.command || !request.options || request.id === undefined) return
          if (request.document) {
            this.engine.load_document(request.document)
            loadDocumentCalls++
          }
          const bytes = this.engine.render_region_png(JSON.stringify({
            pageId: request.options.pageId,
            ...(request.options.exportRegion ?? {}),
            rasterProfile: request.options.rasterProfile,
            colorOutput: request.options.colorOutput,
          }))
          this.onmessage?.({ data: { id: request.id, buffer: bytes.slice().buffer, backend: 'cpu' } })
        })
      }
      terminate() {
        if (this.terminated) return
        this.terminated = true
        this.engine.free()
      }
    }
    installTestGlobals({ Worker: CpuExportWorker })

    const owner = new ExportOwner({
      createObjectURL: () => 'blob:exact',
      revokeObjectURL: () => {},
    })
    owner.activate(editor)
    const reusedPngs: Uint8Array[] = []
    try {
      for (const page of editor.state.doc.pages) {
        editor.switchPage(page.id)
        const request = owner.begin(editor, 'menu:png')
        expect(request).not.toBeNull()
        if (!request) throw new Error('missing request')
        const asset = await owner.runWithSession(
          request,
          createExportSession,
          session => session.exportImage(request.page, 'png', 2),
        )
        reusedPngs.push(new Uint8Array(await asset.blob.arrayBuffer()))
        owner.finish(request)
      }
      // All 6 pages shared 1 worker and 1 load_document transfer.
      expect(workerCount).toBe(1)
      expect(loadDocumentCalls).toBe(1)
    } finally {
      owner.dispose()
    }

    // Exact PNG output parity check against standalone exportImage on first & last page.
    for (const index of [0, 5]) {
      const page = editor.state.doc.pages[index]
      const standalone = await exportImage(editor.state.doc, page.id, 'png', 2)
      const standaloneBytes = new Uint8Array(await standalone.blob.arrayBuffer())
      expect(reusedPngs[index].byteLength).toBeGreaterThan(0)
      expect(reusedPngs[index]).toEqual(standaloneBytes)
    }
  })
})

describe('#8067: FD re-import, tab history byte cap, and preparation queue release', () => {
  test('replaceRootDocumentId rewrites only root id and fails closed on invalid or duplicate inputs', () => {
    const doc = blank('Fork target')
    const rect = node('rectangle', 1, 2, 30, 40)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const raw = JSON.stringify(doc)
    const nextId = '11111111-2222-4333-8444-555555555555'

    const canonical = replaceRootDocumentId(raw, doc.id, nextId, { canonical: true })
    expect(canonical).toBe(JSON.stringify({ ...doc, id: nextId }))

    // Works when "id" appears after nested objects containing their own "id" keys and escaped quotes.
    const reordered = `{"meta":{"id":"nested","text":"a\\"id\\":\\"x\\""},"id":"old-id","tail":1}`
    expect(replaceRootDocumentId(reordered, 'old-id', nextId))
      .toBe(`{"meta":{"id":"nested","text":"a\\"id\\":\\"x\\""},"id":"${nextId}","tail":1}`)

    // Recognizes unicode-escaped root key "\u0069d".
    expect(replaceRootDocumentId(`{"\\u0069d":"old-id"}`, 'old-id', nextId))
      .toBe(`{"\\u0069d":"${nextId}"}`)

    // Fail closed cases: mismatch, empty id, duplicate root id, non-string id, trailing garbage, non-object.
    expect(replaceRootDocumentId(raw, 'wrong-id', nextId)).toBeUndefined()
    expect(replaceRootDocumentId(`{"id":""}`, undefined, nextId)).toBeUndefined()
    expect(replaceRootDocumentId(`{"id":"a","id":"b"}`, undefined, nextId)).toBeUndefined()
    expect(replaceRootDocumentId(`{"id":123}`, undefined, nextId)).toBeUndefined()
    expect(replaceRootDocumentId(`{"id":"a"} trailing`, 'a', nextId)).toBeUndefined()
    expect(replaceRootDocumentId(`[{"id":"a"}]`, 'a', nextId)).toBeUndefined()
  })

  test('forkPreparedDocument preserves byte-identical validatedJson with the new document ID', async () => {
    await ensureKernelLayoutEngine()
    const doc = blank('Exported FD')
    const rect = node('rectangle', 10, 20, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const prepared = prepareDocumentJson(JSON.stringify(doc))
    const forked = forkPreparedDocument(prepared)
    expect(forked.id).not.toBe(doc.id)

    const encoding = preparedDocumentEncoding(forked)
    expect(encoding).toBeDefined()

    const editor = new Editor(blank('Initial'))
    editorsToDispose.push(editor)
    expect(editor.load(forked)).toBe(true)
    expect(editor.state.doc.id).toBe(forked.id)
    expect(currentPreparedDocumentJson(editor.state.doc)).toBe(serializeDocumentJson(editor.state.doc))
  })

  test('parkTabHistory frees oversized WASM histories immediately and bounds cumulative retained bytes', () => {
    const histories = new Map<string, TabHistoryEntry<unknown, { free: () => void }>>()

    // Small document stays parked within budget.
    const smallDoc = blank('Small')
    const smallCore = { free: vi.fn<() => void>() }
    expect(parkTabHistory(histories, smallDoc.id, { undo: [{}], redo: [], core: smallCore }, smallDoc, {
      maxEntries: 8,
      maxBytes: 1024 * 1024,
    })).toBe(smallCore)
    expect(histories.size).toBe(1)
    expect(smallCore.free).not.toHaveBeenCalled()

    // Single oversized document (> maxBytes via rasterAssets) is freed immediately and never parked.
    const largeDoc = blank('Large FD')
    largeDoc.designSystem = {
      ...emptySystem(),
      rasterAssets: { 'fd-raster:00000000-0000-4000-8000-000000000001': 'data:image/png;base64,' + 'A'.repeat(2 * 1024 * 1024) },
    }
    expect(estimateTabHistoryBytes(largeDoc, 1024 * 1024)).toBeGreaterThan(1024 * 1024)
    const largeCore = { free: vi.fn<() => void>() }
    expect(parkTabHistory(histories, largeDoc.id, { undo: [{}], redo: [], core: largeCore }, largeDoc, {
      maxEntries: 8,
      maxBytes: 1024 * 1024,
    })).toBeUndefined()
    expect(largeCore.free).toHaveBeenCalledOnce()
    expect(histories.has(largeDoc.id)).toBe(false)

    // Cumulative eviction frees oldest medium tab when combined bytes exceed maxBytes.
    const mediumA = blank('Medium A')
    mediumA.designSystem = {
      ...emptySystem(),
      rasterAssets: { 'fd-raster:00000000-0000-4000-8000-000000000002': 'data:image/png;base64,' + 'B'.repeat(700 * 1024) },
    }
    const coreA = { free: vi.fn<() => void>() }
    parkTabHistory(histories, mediumA.id, { undo: [{}], redo: [], core: coreA }, mediumA, {
      maxEntries: 8,
      maxBytes: 1024 * 1024,
    })
    const mediumB = blank('Medium B')
    mediumB.designSystem = {
      ...emptySystem(),
      rasterAssets: { 'fd-raster:00000000-0000-4000-8000-000000000003': 'data:image/png;base64,' + 'C'.repeat(700 * 1024) },
    }
    const coreB = { free: vi.fn<() => void>() }
    parkTabHistory(histories, mediumB.id, { undo: [{}], redo: [], core: coreB }, mediumB, {
      maxEntries: 8,
      maxBytes: 1024 * 1024,
    })
    expect(smallCore.free).toHaveBeenCalledOnce()
    expect(coreA.free).toHaveBeenCalledOnce()
    expect(coreB.free).not.toHaveBeenCalled()
    expect([...histories.keys()]).toEqual([mediumB.id])
  })

  test('DocumentPreparationQueue releases main-thread request.source after posting while preserving byte accounting', async () => {
    await ensureKernelLayoutEngine()
    const postedRequests: Array<{ source: string; id: string }> = []
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null
      onerror: ((event: Event) => void) | null = null
      onmessageerror: (() => void) | null = null
      terminate = vi.fn()
      postMessage(payload: Record<string, unknown>) {
        if (payload && payload.protocol === 1) {
          postedRequests.push(payload as { source: string; id: string })
        }
      }
    }
    installTestGlobals({ Worker: FakeWorker })
    vi.spyOn(documentPreparationIdentity, 'documentPreparationRuntime').mockReturnValue({
      build: { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) },
      wasmSha256: 'b'.repeat(64),
      fontSha256: 'c'.repeat(64),
    })
    const controllers = Array.from({ length: 8 }, () => new AbortController())
    const payload = JSON.stringify(blank('Queued doc'))
    const pending = controllers.map((controller, index) => requestDocumentPreparation(
      payload,
      { documentId: `doc-${index}`, version: 0, generation: 0, session: 0 },
      controller.signal,
    ))
    expect(postedRequests).toHaveLength(1)
    // Main-thread request object clears its large source string immediately after postMessage.
    expect(postedRequests[0].source).toBe('')
    // Queue limit still tracks active + queued jobs after clearing active source.
    await expect(requestDocumentPreparation(
      payload,
      { documentId: 'doc-overflow', version: 0, generation: 0, session: 0 },
      new AbortController().signal,
    )).rejects.toThrow(/队列已满/)
    for (const controller of controllers) controller.abort()
    for (const job of pending) await expect(job).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('DesktopSession performs lossless pre-parse reclaim on large JSON while keeping active state on failure', async () => {
    await ensureKernelLayoutEngine()
    const editor = new Editor(blank('Current active doc'))
    editorsToDispose.push(editor)
    editor.change('rename', draft => { draft.name = 'User edited active doc' })
    const activeDocBefore = editor.state.doc
    const reclaimSpy = vi.spyOn(editor, 'reclaimInactiveTabHistories')
    const bridge = {
      version: 1,
      setDirty: async () => {},
      readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
      writeRecovery: async () => ({ status: 'ok' as const }),
      openDocument: async () => ({
        status: 'ok' as const,
        handle: 'h-large',
        displayName: 'huge-invalid.fd',
        // Invalid JSON exceeding LARGE_DOCUMENT_RECLAIM_BYTES to trigger pre-parse reclaim then fail closed.
        documentJson: '{' + ' '.repeat(LARGE_DOCUMENT_RECLAIM_BYTES),
      }),
    } as unknown as DesktopBridge
    const session = new DesktopSession(bridge, editor, async () => 'discard')
    sessionsToDispose.push(session)

    expect(await session.open()).toBe(false)
    expect(reclaimSpy).toHaveBeenCalled()
    // Active document and its undo history remain completely intact after failed large open.
    expect(editor.state.doc).toBe(activeDocBefore)
    expect(editor.canUndo).toBe(true)
  })
})

describe('#8066: Large FIG/Sketch import buffer detachment and image budget admission', () => {
  test('detachArrayBuffer and detachStandaloneBuffer release owned buffers without touching caller shared backing', () => {
    const owned = new ArrayBuffer(64)
    expect(detachArrayBuffer(owned)).toBe(true)
    expect(owned.byteLength).toBe(0)

    const callerBacking = new ArrayBuffer(128)
    const storedView = new Uint8Array(callerBacking, 0, 64)
    const fullSharedView = new Uint8Array(callerBacking)
    const deflatedEntry = new Uint8Array(64)

    expect(detachStandaloneBuffer(storedView, callerBacking)).toBe(false)
    expect(detachStandaloneBuffer(fullSharedView, callerBacking)).toBe(false)
    expect(callerBacking.byteLength).toBe(128)

    expect(detachStandaloneBuffer(deflatedEntry, callerBacking)).toBe(true)
    expect(deflatedEntry.buffer.byteLength).toBe(0)
    expect(callerBacking.byteLength).toBe(128)
  })

  test('createFigImageStore enforces documentBytes ceiling before base64 encoding and detaches standalone DEFLATE images', () => {
    const callerArchive = new ArrayBuffer(256)
    const imgA = makeMinimalPng(2, 2, 16)
    const imgB = makeMinimalPng(2, 2, 16)
    const storedImg = new Uint8Array(callerArchive, 0, imgA.byteLength)
    storedImg.set(imgA)
    const unreferenced = makeMinimalPng(1, 1, 8)
    const files: Record<string, Uint8Array> = {
      'images/aaaa': imgA,
      'images/bbbb': imgB,
      'images/stored': storedImg,
      'images/unused': unreferenced,
    }
    const encodeCalls: number[] = []
    const store = createFigImageStore(
      files,
      callerArchive,
      false,
      () => { throw new Error('no blobs') },
      bytes => {
        encodeCalls.push(bytes.byteLength)
        return Buffer.from(bytes).toString('base64')
      },
    )

    // First lookup encodes imgA once and detaches its standalone DEFLATE buffer.
    const first = store.resolve({ dataRef: 'images/aaaa' })
    expect(first.status).toBe('ok')
    expect(imgA.buffer.byteLength).toBe(0)
    expect(files['images/aaaa']).toBeUndefined()
    // Second lookup of same archive image returns cached URI without re-encoding.
    const second = store.resolve({ dataRef: 'aaaa' })
    expect(second).toEqual(first)
    expect(encodeCalls).toHaveLength(1)

    // Stored view sharing callerArchive is removed from files but NEVER detaches callerArchive.
    const storedResult = store.resolve({ dataRef: 'images/stored' })
    expect(storedResult.status).toBe('ok')
    expect(callerArchive.byteLength).toBe(256)

    // releaseUnreferencedRaw frees unused standalone buffers without touching callerArchive.
    store.releaseUnreferencedRaw()
    expect(unreferenced.buffer.byteLength).toBe(0)
    expect(files['images/unused']).toBeUndefined()
    expect(callerArchive.byteLength).toBe(256)

    // Exceeding documentCapacity().documentBytes fails closed BEFORE calling encodeBase64.
    const tightPolicy = capacityFromMemory(64 * 1024, 'test-host') // documentBytes = 8192
    const chunkImg = makeMinimalPng(4, 4, 3200) // ~4330 base64 bytes each; 2nd image exceeds 8192
    const overFiles: Record<string, Uint8Array> = {
      'images/img-0': new Uint8Array(chunkImg),
      'images/img-1': new Uint8Array(chunkImg),
      'images/img-2': new Uint8Array(chunkImg),
    }
    let encodedBeforeLimit = 0
    const boundedStore = createFigImageStore(
      overFiles,
      new ArrayBuffer(8),
      false,
      () => { throw new Error('no blobs') },
      () => {
        encodedBeforeLimit++
        return 'AAAA'
      },
      tightPolicy,
    )
    // Repeated lookups of img-0 stay within budget without double-counting.
    expect(boundedStore.resolve({ dataRef: 'images/img-0' }).status).toBe('ok')
    expect(boundedStore.resolve({ dataRef: 'img-0' }).status).toBe('ok')
    expect(encodedBeforeLimit).toBe(1)
    // Second unique image pushes cumulative base64 bytes past documentBytes and fails BEFORE encoding.
    expect(() => boundedStore.resolve({ dataRef: 'images/img-1' })).toThrow(/DOCUMENT_RESOURCE_LIMIT/)
    expect(encodedBeforeLimit).toBe(1)
  })

  test('importPreparedDesignInWorker skips speculative stageCanvas for payloads larger than 32 MiB', async () => {
    const instances: Array<{ onmessage?: (e: { data: unknown }) => void; terminate: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn> }> = []
    class FakeImportWorker {
      onmessage?: (e: { data: unknown }) => void
      onerror?: () => void
      onmessageerror?: () => void
      postMessage = vi.fn()
      terminate = vi.fn()
      constructor() { instances.push(this) }
    }
    installTestGlobals({ Worker: FakeImportWorker })
    const runtime = {
      build: { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) },
      wasmSha256: 'b'.repeat(64),
      fontSha256: 'c'.repeat(64),
    }
    const doc = blank('Huge prepared')
    const file = new File([new Uint8Array([1])], 'huge.fig')
    const stageCanvas = vi.fn()

    // Small payload stages speculatively.
    const smallPromise = importPreparedDesignInWorker(file, 'fig', runtime, new AbortController().signal, undefined, stageCanvas)
    instances[0].onmessage?.({ data: { prepared: { document: doc, warnings: [], validatedJson: JSON.stringify(doc), runtime } } })
    await smallPromise
    expect(stageCanvas).toHaveBeenCalledOnce()

    // >32 MiB payload skips speculative concurrent canvas staging to avoid double peak memory.
    stageCanvas.mockClear()
    const hugeJson = ' '.repeat(32 * 1024 * 1024 + 1)
    const hugePromise = importPreparedDesignInWorker(file, 'fig', runtime, new AbortController().signal, undefined, stageCanvas)
    instances[1].onmessage?.({ data: { prepared: { document: doc, warnings: [], validatedJson: hugeJson, runtime } } })
    await hugePromise
    expect(stageCanvas).not.toHaveBeenCalled()
  })
})
