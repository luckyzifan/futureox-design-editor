// @ts-expect-error test-only dependency
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { registerPendingEdit } from '../pending-edits'
import { attachDesktopAutomation, type DesktopAutomationRequest, type DesktopAutomationTransport, type BridgeDependencies } from './bridge'
import type { AutomationResponse } from './types'
import type { captureDesignPreview } from './export'
import { RASTER_LIMITS } from './raster'
const cleanups: Array<() => void> = []
afterEach(() => { cleanups.splice(0).reverse().forEach(fn => fn()); vi.restoreAllMocks() })
function fixture(capturePreview?: typeof captureDesignPreview, host?: BridgeDependencies['host'], captureRaster?: BridgeDependencies['captureRaster'], captureSvgArtifact?: BridgeDependencies['captureSvgArtifact'], exportFiles?: BridgeDependencies['exportFiles']) {
  const document = blank('Live automation'), rectangle = node('rectangle', 10, 20, 100, 60)
  document.nodes[rectangle.id] = rectangle; document.pages[0].children.push(rectangle.id)
  const editor = new Editor(document); cleanups.push(() => editor.dispose())
  let receive: ((value: DesktopAutomationRequest) => void) | undefined, cancel: ((value: { requestId: string }) => void) | undefined, serial = 0
  const waiters = new Map<string, (value: unknown) => void>()
  const register = vi.fn(async (_value: unknown) => undefined)
  const respond = vi.fn(async (value: { requestId: string; result?: unknown; error?: unknown }) => { waiters.get(value.requestId)?.(value.error ? { transportError: value.error } : value.result) })
  const recordEdit = vi.fn(async (_value: unknown) => ({ accepted: true }))
  const transport = { register, respond, recordEdit,
    onRequest: (callback: typeof receive) => { receive = callback; return () => { receive = undefined } },
    onCancel: (callback: typeof cancel) => { cancel = callback; return () => { cancel = undefined } },
  } as unknown as DesktopAutomationTransport
  const dispose = attachDesktopAutomation(editor, transport, { capturePreview, host, captureRaster, captureSvgArtifact, exportFiles }); cleanups.push(dispose)
  const envelope = (scope: 'read' | 'write' = 'read'): DesktopAutomationRequest => ({ requestId: `request-${++serial}`, kind: 'execute', sessionId: 'authorized-local-session', scope, documentId: editor.state.doc.id, session: editor.sessionGeneration, deadline: Date.now() + 15_000 })
  const send = (payload: DesktopAutomationRequest) => { const promise = new Promise<unknown>(resolve => waiters.set(payload.requestId, resolve)); receive!(payload); return promise }
  const call = (method: string, params: Record<string, unknown> = {}, scope: 'read' | 'write' = 'read', overrides: Partial<DesktopAutomationRequest> = {}) => {
    const base = envelope(scope)
    return send({ ...base, request: { method, params, documentId: base.documentId, session: base.session, ...(scope === 'write' ? { expectedRevision: editor.state.version } : {}) }, ...overrides }) as Promise<AutomationResponse>
  }
  return { editor, rectangle, register, respond, recordEdit, dispose, send, call, envelope, cancel: (requestId: string) => cancel?.({ requestId }) }
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const previewResult = { format: 'futureox.design-preview.v1', pageId: 'page', nodeIds: [], mimeType: 'image/png', name: 'test.png', dataUrl: 'data:image/png;base64,AAAA', width: 1, height: 1, scale: 1, backend: 'cpu' as const, documentId: 'doc', target: 'page' as const, bounds: { x: 0, y: 0, width: 1, height: 1 }, bytes: 3, renderer: 'product-cpu-export', screenshot: false, warnings: [],
  requestedScale: 1, contentsOnly: true, naturalWidth: 1, naturalHeight: 1 }
describe('live renderer automation bridge', () => {
  it('registers the real registry and exposes read-only capabilities/current fences', async () => {
    const f = fixture()
    expect(f.register).toHaveBeenCalledTimes(1)
    const registration = f.register.mock.calls[0][0] as { documentId: string; methods: Array<{ name: string }> }
    expect(registration.documentId).toBe(f.editor.state.doc.id)
    expect(registration.methods.some(method => method.name === 'node.create')).toBe(true)
    expect(registration.methods.some(method => method.name === 'preview.capture')).toBe(true)
    const caps = await f.send({ ...f.envelope(), kind: 'capabilities' }) as { capabilities: { methods: Array<{ mutates: boolean }> }; documentId: string; revision: number }
    expect(caps.documentId).toBe(f.editor.state.doc.id)
    expect(caps.revision).toBe(f.editor.state.version)
    expect(caps.capabilities.methods.every(method => !method.mutates)).toBe(true)
    const result = await f.call('node.get', { id: f.rectangle.id })
    expect(result.ok).toBe(true)
    if (result.ok) expect((result.result as { node: { id: string } }).node.id).toBe(f.rectangle.id)
  })
  it('double-checks scope and executes fenced edits through actual Editor history', async () => {
    const f = fixture(), original = f.editor.state.doc
    const denied = await f.call('node.update', { ids: [f.rectangle.id], patch: { name: 'Denied' } })
    expect(denied.ok).toBe(false); if (!denied.ok) expect(denied.error.code).toBe('PERMISSION_DENIED')
    expect(f.editor.state.doc).toBe(original)
    expect((await f.call('node.update', { ids: [f.rectangle.id], patch: { name: 'Live edit' } }, 'write')).ok).toBe(true)
    expect(f.editor.state.doc.nodes[f.rectangle.id].name).toBe('Live edit'); expect(f.editor.canUndo).toBe(true)
    expect((await f.call('history.undo', {}, 'write')).ok).toBe(true)
    expect(f.editor.state.doc).toBe(original)
    expect(f.recordEdit).toHaveBeenCalledTimes(2)
    expect(f.recordEdit.mock.calls[0][0]).toMatchObject({ source: 'automation', kind: 'edit', revision: 1 })
    expect(f.recordEdit.mock.calls[1][0]).toMatchObject({ source: 'automation', kind: 'undo', revision: 2 })
    f.editor.change('Move manually', document => { document.nodes[f.rectangle.id].transform[4] += 5 })
    expect(f.recordEdit.mock.calls[2][0]).toMatchObject({ source: 'user', kind: 'edit', revision: 3 })
  })
  it('rejects missing revision, expired deadlines, wrong documents and stale revision', async () => {
    const f = fixture(), original = f.editor.state.doc, base = f.envelope('write')
    const payload = { ...base, request: { method: 'node.delete', params: { ids: [f.rectangle.id] }, documentId: base.documentId, session: base.session } }
    const missing = await f.send(payload) as AutomationResponse
    expect(missing.ok).toBe(false); if (!missing.ok) expect(missing.error.code).toBe('REVISION_REQUIRED')
    const expired = await f.call('node.delete', { ids: [f.rectangle.id] }, 'write', { deadline: Date.now() - 1 })
    expect(expired.ok).toBe(false); if (!expired.ok) expect(expired.error.code).toBe('TIMEOUT')
    const foreign = await f.call('node.delete', { ids: [f.rectangle.id] }, 'write', { documentId: 'not-this-document' })
    expect(foreign.ok).toBe(false); if (!foreign.ok) expect(foreign.error.code).toBe('STALE_SESSION')
    const stale = await f.send({ ...f.envelope('write'), request: { ...payload.request, expectedRevision: 999 } }) as AutomationResponse
    expect(stale.ok).toBe(false); if (!stale.ok) expect(stale.error.code).toBe('stale_revision')
    expect(f.editor.state.doc).toBe(original)
  })
  it('captures a detached snapshot and rejects stale asynchronous completion', async () => {
    const gate = deferred<typeof previewResult>(), capture = vi.fn(() => gate.promise) as unknown as typeof captureDesignPreview
    const f = fixture(capture), original = f.editor.state.doc, pending = f.call('preview.capture')
    expect(capture).toHaveBeenCalledTimes(1)
    expect(vi.mocked(capture).mock.calls[0][0]).not.toBe(original); expect(vi.mocked(capture).mock.calls[0][0]).toEqual(original)
    await f.call('node.update', { ids: [f.rectangle.id], patch: { name: 'Changed during capture' } }, 'write')
    gate.resolve(previewResult)
    const response = await pending
    expect(response.ok).toBe(false); if (!response.ok) expect(response.error.code).toBe('STALE_REVISION')
  })
  it('cancels previews, invalidates on document switch and unregisters on unmount', async () => {
    const gate = deferred<typeof previewResult>(); let signal: AbortSignal | undefined
    const capture: typeof captureDesignPreview = (_document, options) => { signal = options?.signal; return gate.promise }
    const f = fixture(capture), base = f.envelope()
    const pending = f.send({ ...base, request: { method: 'preview.capture', documentId: base.documentId, session: base.session } }) as Promise<AutomationResponse>
    f.cancel(base.requestId); expect(signal?.aborted).toBe(true); gate.resolve(previewResult)
    const response = await pending
    expect(response.ok).toBe(false); if (!response.ok) expect(response.error.code).toBe('CANCELLED')
    f.editor.load(blank('New design')); expect(f.register).toHaveBeenCalledTimes(2)
    expect((await f.call('document.get', {}, 'read', { documentId: base.documentId, session: base.session })).ok).toBe(false)
    f.dispose(); expect(f.register).toHaveBeenLastCalledWith(null)
  })
  it('rejects unknown preview parameters before touching the export subsystem', async () => {
    const capture = vi.fn(async () => previewResult) as unknown as typeof captureDesignPreview, f = fixture(capture)
    for (const params of [{ path: '/etc/passwd' }, { scale: Infinity }, { format: 'html' }, { nodeIds: Array(257).fill('x') },
      { maxDimension: 0 }, { maxDimension: 128.5 }, { contentsOnly: 'true' }]) {
      const response = await f.call('preview.capture', params)
      expect(response.ok).toBe(false); if (!response.ok) expect(response.error.code).toBe('INVALID_PARAMS')
    }
    expect(capture).not.toHaveBeenCalled()
  })
  it('runs use_figma Plugin API code through plugin.run without advertising that method', async () => {
    const f = fixture()
    const registration = f.register.mock.calls[0][0] as { methods: Array<{ name: string }> }
    expect(registration.methods.some(method => method.name === 'plugin.run')).toBe(false)
    const caps = await f.send({ ...f.envelope('write'), kind: 'capabilities' }) as { capabilities: { methods: Array<{ name: string }> } }
    expect(caps.capabilities.methods.some(method => method.name === 'plugin.run')).toBe(false)
    const fileKey = 'a'.repeat(32)
    const secret = 'PLUGIN_SOURCE_SENTINEL_9f3c'
    const code = `
      const rect = figma.createRectangle()
      const sourceMarker = '${secret}'
      void sourceMarker
      rect.name = 'MCP card'
      rect.resize(120, 40)
      rect.x = 100
      rect.y = 200
      figma.currentPage.selection = [rect]
      figma.closePlugin('placed')
    `
    const denied = await f.call('plugin.run', { code, description: 'Place a card', fileKey })
    expect(denied).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(Object.values(f.editor.state.doc.nodes).some(node => node.name === 'MCP card')).toBe(false)
    const revision = f.editor.state.version
    const placed = await f.call('plugin.run', { code, description: 'Place a card', fileKey }, 'write')
    expect(placed.ok).toBe(true)
    if (!placed.ok) return
    expect(placed.method).toBe('use_figma')
    expect(placed.result).toMatchObject({ closeMessage: 'placed', fileKey })
    expect(JSON.stringify(placed.result)).not.toContain('createRectangle')
    expect(JSON.stringify(placed.result)).not.toContain(secret)
    const card = Object.values(f.editor.state.doc.nodes).find(node => node.name === 'MCP card')
    expect(card?.transform.slice(4)).toEqual([100, 200])
    expect(f.editor.state.version).toBeGreaterThan(revision)
    expect(JSON.stringify(f.recordEdit.mock.calls)).not.toContain('createRectangle')
    expect(JSON.stringify(f.recordEdit.mock.calls)).not.toContain(secret)
    const blockedRevision = f.editor.state.version
    const blocked = await f.call('plugin.run', { code: 'figma.loadAllPagesAsync()', description: 'Blocked call', fileKey }, 'write')
    expect(blocked).toMatchObject({ ok: false, method: 'use_figma', error: { code: 'unsupported_api' } })
    expect(f.editor.state.version).toBe(blockedRevision)
    expect((await f.call('history.undo', {}, 'write')).ok).toBe(true)
    expect(Object.values(f.editor.state.doc.nodes).some(node => node.name === 'MCP card')).toBe(false)
    const base = f.envelope('write')
    const stale = await f.send({ ...base, request: { method: 'plugin.run', params: { code, description: 'Place a card', fileKey }, documentId: base.documentId, session: base.session, expectedRevision: 999 } })
    expect(stale).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } })
    expect(Object.values(f.editor.state.doc.nodes).some(node => node.name === 'MCP card')).toBe(false)
    const invalid = await f.call('plugin.run', { code: '   ', description: 'Place a card', fileKey }, 'write')
    expect(invalid).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } })
    const extra = await f.call('plugin.run', { code, description: 'Place a card', fileKey, operations: [] }, 'write')
    expect(extra).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } })
    const missingRevision = f.envelope('write')
    const missing = await f.send({ ...missingRevision, request: { method: 'plugin.run', params: { code, description: 'Place a card', fileKey }, documentId: missingRevision.documentId, session: missingRevision.session } })
    expect(missing).toMatchObject({ ok: false, error: { code: 'REVISION_REQUIRED' } })
    expect(Object.values(f.editor.state.doc.nodes).some(node => node.name === 'MCP card')).toBe(false)
  })
  it('#5978 plugin.run preserves active gestures and pending input like shared automation writes', async () => {
    const f = fixture(), fileKey = 'a'.repeat(32)
    const code = "const rect = figma.createRectangle(); rect.name = 'Fenced plugin'; figma.closePlugin('done')"
    f.editor.begin('Active drag')
    const gesture = await f.call('plugin.run', { code, description: 'Fence', fileKey }, 'write')
    expect(gesture).toMatchObject({ ok: false, error: { code: 'INTERACTION_ACTIVE' } })
    f.editor.cancel()
    const stop = registerPendingEdit(f.editor, { dirty: () => true, commit: () => true })
    const pending = await f.call('plugin.run', { code, description: 'Fence', fileKey }, 'write')
    expect(pending).toMatchObject({ ok: false, error: { code: 'PENDING_EDITS' } })
    stop()
    f.editor.set({ busy: true })
    const busy = await f.call('plugin.run', { code, description: 'Fence', fileKey }, 'write')
    expect(busy).toMatchObject({ ok: false, error: { code: 'BUSY' } })
    f.editor.set({ busy: false })
    expect(Object.values(f.editor.state.doc.nodes).some(node => node.name === 'Fenced plugin')).toBe(false)
  })
  it('runs Sketch run_code through sketch.run only for write grants without advertising the method', async () => {
    const f = fixture()
    const registration = f.register.mock.calls[0][0] as { methods: Array<{ name: string }> }
    expect(registration.methods.some(method => method.name === 'sketch.run')).toBe(false)
    const code = "const sketch = require('sketch'); new sketch.ShapePath({ name: 'Sketch card', parent: sketch.getSelectedDocument().selectedPage, frame: new sketch.Rectangle(30, 40, 50, 20) })"
    const denied = await f.call('sketch.run', { code })
    expect(denied).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    const placed = await f.call('sketch.run', { code }, 'write')
    expect(placed.ok).toBe(true)
    if (!placed.ok) return
    expect(placed.method).toBe('run_code')
    expect(JSON.stringify(placed.result)).not.toContain('Sketch card')
    const card = Object.values(f.editor.state.doc.nodes).find(node => node.name === 'Sketch card')
    expect(card?.transform.slice(4)).toEqual([30, 40])
    const invalid = await f.call('sketch.run', { code: '   ' }, 'write')
    expect(invalid).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } })
    const extra = await f.call('sketch.run', { code, operations: [] }, 'write')
    expect(extra).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } })
  })
})

describe('preview lifecycle and truthful capabilities', () => {
  it('reports the CPU export capability consistently through both capability paths', async () => {
    const f = fixture()
    const negotiated = await f.send({ ...f.envelope(), kind: 'capabilities' }) as any
    const called = await f.call('api.capabilities') as any
    expect(called.ok).toBe(true)
    expect(called.result.preview).toEqual(negotiated.capabilities.preview)
    expect(called.result.preview).toMatchObject({ renderer: 'product-cpu-export', backend: 'cpu', screenshot: false, gpuDisplayPixelEquivalence: false })
    expect(called.result.preview.formats).toEqual(['png', 'jpeg', 'webp', 'pdf'])
    expect(called.result.methods.some((method: any) => method.name === 'preview.capture')).toBe(true)
    expect(called.result.methods.every((method: any) => !method.mutates)).toBe(true)
  })
  it('uses the active page, includes capture fences, and does not mutate or reduce scale', async () => {
    const capture = vi.fn(async () => previewResult) as unknown as typeof captureDesignPreview, f = fixture(capture)
    f.editor.addPage()
    const document = f.editor.state.doc, version = f.editor.state.version
    const result = await f.call('preview.capture', { scale: 4 }) as any
    expect(vi.mocked(capture).mock.calls[0][1]).toMatchObject({ pageId: f.editor.state.page, scale: 4 })
    expect(result.result).toMatchObject({ documentId: document.id, session: f.editor.sessionGeneration, revision: version })
    expect(f.editor.state.doc).toBe(document); expect(f.editor.state.version).toBe(version)
  })
  it('rejects implicit active-page races but honors an explicit page target', async () => {
    const gate = deferred<typeof previewResult>(), capture = vi.fn(() => gate.promise) as unknown as typeof captureDesignPreview, f = fixture(capture)
    const oldPage = f.editor.state.page
    f.editor.addPage(); const newPage = f.editor.state.page
    const pending = f.call('preview.capture')
    f.editor.set({ page: oldPage }); gate.resolve(previewResult)
    expect(await pending).toMatchObject({ ok: false, error: { code: 'STALE_PAGE' } })
    const explicit = f.call('preview.capture', { pageId: newPage })
    f.editor.set({ page: newPage })
    expect(await explicit).toMatchObject({ ok: true })
  })
  it('times out a non-settling renderer and keeps the bridge available for a retry', async () => {
    let signal: AbortSignal | undefined
    const capture = vi.fn((_document, options) => { signal = options?.signal; return new Promise(() => {}) }) as unknown as typeof captureDesignPreview
    const f = fixture(capture)
    expect(await f.call('preview.capture', {}, 'read', { deadline: Date.now() + 25 })).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } })
    expect(signal?.aborted).toBe(true)
    expect(await f.call('document.get')).toMatchObject({ ok: true })
  })
  it('preserves renderer failure details without manufacturing substitute pixels', async () => {
    const capture = vi.fn(async () => { throw Object.assign(new Error('Raster unavailable'), { code: 'renderer_unavailable', details: { backend: 'cpu' } }) }) as unknown as typeof captureDesignPreview
    const f = fixture(capture), document = f.editor.state.doc
    const result = await f.call('preview.capture')
    expect(result).toMatchObject({ ok: false, error: { code: 'renderer_unavailable', details: { backend: 'cpu' } } })
    expect('result' in result).toBe(false); expect(f.editor.state.doc).toBe(document)
  })
  it('rejects empty/oversized identifiers and empty selections before capture', async () => {
    const capture = vi.fn(async () => previewResult) as unknown as typeof captureDesignPreview, f = fixture(capture)
    for (const params of [{ pageId: '' }, { pageId: 'x'.repeat(513) }, { nodeIds: [] }, { nodeIds: [''] }, { nodeIds: ['x'.repeat(513)] }])
      expect(await f.call('preview.capture', params)).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } })
    expect(capture).not.toHaveBeenCalled()
  })
})

describe('native host-operation adapter', () => {
  it('dispatches only installed host adapters, returns raw success and preserves transport errors', async () => {
    const unavailable = fixture()
    expect(await unavailable.send({ ...unavailable.envelope(), kind: 'host', hostOperation: { method: 'workspace.current', params: {} } })).toMatchObject({ transportError: { code: 'HOST_UNAVAILABLE' } })
    const execute = vi.fn(async () => ({ current: 'opaque' })), f = fixture(undefined, { execute })
    expect(await f.send({ ...f.envelope(), kind: 'host', hostOperation: { method: 'workspace.current', params: {} } })).toEqual({ current: 'opaque' })
    expect(execute).toHaveBeenCalledTimes(1)
    execute.mockRejectedValueOnce(Object.assign(new Error('Grant denied'), { code: 'PERMISSION_DENIED' }))
    expect(await f.send({ ...f.envelope(), kind: 'host', hostOperation: { method: 'workspace.current', params: {} } })).toMatchObject({ transportError: { code: 'PERMISSION_DENIED', message: 'Grant denied' } })
    expect(await f.send({ ...f.envelope(), kind: 'host', documentId: 'foreign', hostOperation: { method: 'workspace.current', params: {} } })).toMatchObject({ transportError: { code: 'STALE_SESSION' } })
    expect(execute).toHaveBeenCalledTimes(2)
  })
  it('aborts native async work on deadline and rechecks a switched session', async () => {
    let signal: AbortSignal | undefined
    const execute = vi.fn((_payload, value: AbortSignal) => { signal = value; return new Promise(() => {}) })
    const f = fixture(undefined, { execute })
    expect(await f.send({ ...f.envelope(), kind: 'host', deadline: Date.now() + 25, hostOperation: { method: 'workspace.current', params: {} } })).toMatchObject({ transportError: { code: 'TIMEOUT' } })
    expect(signal?.aborted).toBe(true)
    const gate = deferred<unknown>()
    execute.mockImplementationOnce(() => gate.promise)
    const pending = f.send({ ...f.envelope(), kind: 'host', hostOperation: { method: 'workspace.open', params: {} } })
    f.editor.load(blank('Other document')); gate.resolve({ opened: true })
    expect(await pending).toMatchObject({ transportError: { code: 'STALE_SESSION' } })
  })
  it('#5978 keeps a trusted workspace navigation reply alive across its expected session switch', async () => {
    const gate = deferred<unknown>()
    const execute = vi.fn((_payload, value: AbortSignal) => { void value; return gate.promise })
    const f = fixture(undefined, { execute }), target = blank('Navigation target')
    const base = f.envelope()
    const pending = f.send({ ...base, kind: 'host', request: { method: 'workspace.open', params: {}, documentId: base.documentId, session: base.session, expectedRevision: f.editor.state.version }, hostOperation: { method: 'workspace.open', params: { id: target.id } } })
    await Promise.resolve()
    f.editor.load(target)
    const session = f.editor.sessionGeneration, revision = f.editor.state.version
    gate.resolve({ id: target.id, name: target.name, revision: 2, updatedAt: 1, deleted: false,
      sessionContext: { documentId: target.id, session, revision, storageRevision: 2 } })
    expect(await pending).toMatchObject({ id: target.id, revision: 2, sessionContext: { documentId: target.id, session, revision } })
    expect(f.register).toHaveBeenCalledTimes(2)
  })
})

const rasterResult = () => ({ assets: [{ name: 'test.png', blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }), backend: 'cpu' as const, width: 1, height: 1, scale: 1 }], pageId: 'page', target: 'page' as const, bounds: { x: 0, y: 0, width: 1, height: 1 }, nodeIds: [], sliceId: undefined, renderer: 'product-cpu-export', screenshot: false })
describe('bounded asynchronous raster artifacts', () => {
  it('exports snapshots, retrieves exact bounded bytes and releases handles', async () => {
    const capture = vi.fn(async (_doc: unknown, _options: unknown, _signal: AbortSignal) => rasterResult()), f = fixture(undefined, undefined, capture)
    const result = await f.call('raster.export', { scales: [1, 2, 3] }) as any
    expect(result.ok).toBe(true)
    expect(capture.mock.calls[0][0]).not.toBe(f.editor.state.doc)
    const artifactId = result.result.files[0].artifactId
    expect(await f.call('raster.read', { artifactId, offset: 1, length: 2 })).toMatchObject({ ok: true, result: { base64: 'AgM=', nextOffset: 3, totalBytes: 4 } })
    expect(await f.call('raster.read', { artifactId, length: 65537 })).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } })
    expect(await f.call('raster.read', { artifactId }, 'read', { sessionId: 'other-client' })).toMatchObject({ ok: false, error: { code: 'ARTIFACT_NOT_FOUND' } })
    expect(await f.call('raster.release', { artifactId })).toMatchObject({ ok: true })
    expect(await f.call('raster.read', { artifactId })).toMatchObject({ ok: false, error: { code: 'ARTIFACT_NOT_FOUND' } })
  })
  it('rejects unknown/unsupported options before rendering and allows retry after failure', async () => {
    const capture = vi.fn(async (_doc: unknown, _options: unknown, _signal: AbortSignal) => rasterResult()), f = fixture(undefined, undefined, capture)
    for (const params of [{ compression: 9 }, { quality: 90 }, { scales: [1, 1] }, { scales: [129] }, { scales: [NaN] }, { nodeIds: ['a'], sliceId: 'b' }, { sliceId: 'a', padding: 10 }])
      expect(await f.call('raster.export', params)).toMatchObject({ ok: false })
    expect(capture).not.toHaveBeenCalled()
    capture.mockRejectedValueOnce(Object.assign(new Error('CPU failure'), { code: 'renderer_failed' }))
    expect(await f.call('raster.export')).toMatchObject({ ok: false, error: { code: 'renderer_failed' } })
    expect(await f.call('raster.export')).toMatchObject({ ok: true })
  })
  it('never publishes stale/cancelled completion, bounds concurrent exports, and invalidates handles on session change', async () => {
    const gate = deferred<ReturnType<typeof rasterResult>>(), capture = vi.fn(() => gate.promise), f = fixture(undefined, undefined, capture)
    const base = f.envelope(), pending = f.send({ ...base, request: { method: 'raster.export', documentId: base.documentId, session: base.session } })
    expect(await f.call('raster.export')).toMatchObject({ ok: false, error: { code: 'BUSY' } })
    f.cancel(base.requestId)
    expect(await pending).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
    gate.resolve(rasterResult()); await new Promise(resolve => setTimeout(resolve, 0))
    const staleGate = deferred<ReturnType<typeof rasterResult>>()
    capture.mockImplementationOnce(() => staleGate.promise)
    const stale = f.call('raster.export')
    f.editor.change('Change', doc => { doc.name = 'Changed' }); staleGate.resolve(rasterResult())
    expect(await stale).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } })
    const ready = await f.call('raster.export') as any
    f.editor.load(blank('Other'))
    expect(await f.call('raster.read', { artifactId: ready.result.files[0].artifactId })).toMatchObject({ ok: false, error: { code: 'ARTIFACT_NOT_FOUND' } })
  })
})

describe('raster deadlines and bounded retention', () => {
  it('aborts at deadline and permits retry when the cancelled renderer actually settles', async () => {
    let aborted = false
    const capture: NonNullable<BridgeDependencies['captureRaster']> = (_doc, _params, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(signal.reason) }, { once: true })
    })
    const render = vi.fn(capture), f = fixture(undefined, undefined, render)
    expect(await f.call('raster.export', {}, 'read', { deadline: Date.now() + 25 })).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } })
    expect(aborted).toBe(true)
    render.mockImplementationOnce(async () => rasterResult())
    expect(await f.call('raster.export')).toMatchObject({ ok: true })
  })
  it('preflights artifact count, expires handles, and cannot use foreign/expired bytes', async () => {
    const capture = vi.fn(async () => rasterResult()), f = fixture(undefined, undefined, capture)
    const artifactLimit = RASTER_LIMITS.artifacts
    const first = await f.call('raster.export') as any
    for (let i = 1; i < artifactLimit; i++) expect(await f.call('raster.export')).toMatchObject({ ok: true })
    expect(await f.call('raster.export')).toMatchObject({ ok: false, error: { code: 'ARTIFACT_LIMIT' } })
    expect(capture).toHaveBeenCalledTimes(artifactLimit)
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 300001)
    expect(await f.call('raster.read', { artifactId: first.result.files[0].artifactId })).toMatchObject({ ok: false, error: { code: 'ARTIFACT_NOT_FOUND' } })
    expect(await f.call('raster.export')).toMatchObject({ ok: true })
  })
})

const vectorResult = () => ({blob:new Blob(['<svg/>'],{type:'image/svg+xml'}),name:'design.svg',bounds:{x:0,y:0,width:1,height:1},options:{scale:1,compression:'none' as const,textMode:'outlines' as const,fontMode:'references' as const},decodedFontBytes:0,sourceBytes:6,estimatedFontWorkingBytes:0,warnings:[],pageId:'page',sourceNodeIds:[]})
describe('bounded SVG artifact transport',()=>{
 it('returns exact owned chunks, rejects foreign reads and releases handles',async()=>{
  const capture=vi.fn(async()=>vectorResult()),f=fixture(undefined,undefined,undefined,capture)
  const result=await f.call('vector.exportArtifact') as any
  expect(result.ok).toBe(true);const artifactId=result.result.files[0].artifactId
  expect(await f.call('vector.read',{artifactId,length:6})).toMatchObject({ok:true,result:{base64:'PHN2Zy8+',totalBytes:6,nextOffset:6}})
  expect(await f.call('vector.read',{artifactId,length:65537})).toMatchObject({ok:false})
  expect(await f.call('vector.read',{artifactId},'read',{sessionId:'foreign'})).toMatchObject({ok:false,error:{code:'ARTIFACT_NOT_FOUND'}})
  expect(await f.call('vector.release',{artifactId})).toMatchObject({ok:true})
  expect(await f.call('vector.read',{artifactId})).toMatchObject({ok:false,error:{code:'ARTIFACT_NOT_FOUND'}})
 })
 it('does not publish cancelled or stale SVGs and shares the artifact busy gate',async()=>{
  const gate=deferred<ReturnType<typeof vectorResult>>(),capture=vi.fn(()=>gate.promise),f=fixture(undefined,undefined,undefined,capture)
  const base=f.envelope(),pending=f.send({...base,request:{method:'vector.exportArtifact',documentId:base.documentId,session:base.session}})
  expect(await f.call('raster.export')).toMatchObject({ok:false,error:{code:'BUSY'}})
  f.cancel(base.requestId);expect(await pending).toMatchObject({ok:false,error:{code:'CANCELLED'}})
  gate.resolve(vectorResult());await new Promise(resolve=>setTimeout(resolve,0))
  const stale=deferred<ReturnType<typeof vectorResult>>();capture.mockImplementationOnce(()=>stale.promise)
  const request=f.call('vector.exportArtifact');f.editor.change('Change',d=>{d.name='Changed'});stale.resolve(vectorResult())
  expect(await request).toMatchObject({ok:false,error:{code:'STALE_REVISION'}})
 })
})

describe('owned SVG artifact import',()=>{
 const source='<svg xmlns="http://www.w3.org/2000/svg"><rect width="12" height="15" fill="#123456"/></svg>'
 const result=()=>({...vectorResult(),blob:new Blob([source],{type:'image/svg+xml'})})
 it('appends atomically with write permission, preserves old content, and supports undo',async()=>{
  const dom=new JSDOM('');vi.stubGlobal('DOMParser',dom.window.DOMParser)
  try {
   const f=fixture(undefined,undefined,undefined,async()=>result()),before=JSON.stringify(f.editor.state.doc)
   const exported=await f.call('vector.exportArtifact') as any,artifactId=exported.result.files[0].artifactId
   expect(await f.call('svg.importArtifact',{artifactId})).toMatchObject({ok:false,error:{code:'PERMISSION_DENIED'}})
   expect(await f.call('svg.importArtifact',{artifactId},'write',{sessionId:'foreign'})).toMatchObject({ok:false,error:{code:'ARTIFACT_NOT_FOUND'}})
   const imported=await f.call('svg.importArtifact',{artifactId},'write');expect(imported.ok,JSON.stringify(imported)).toBe(true)
   expect(f.editor.state.doc.nodes[f.rectangle.id].width).toBe(100)
   expect(Object.values(f.editor.state.doc.nodes).some(n=>n.width===12)).toBe(true)
   f.editor.undo();expect(JSON.stringify(f.editor.state.doc)).toBe(before)
  } finally {vi.unstubAllGlobals();dom.window.close()}
 })
 it('rejects stale and cancelled asynchronous blob reads before any mutation',async()=>{
  const dom=new JSDOM('');vi.stubGlobal('DOMParser',dom.window.DOMParser)
  try {
   let gate=deferred<ArrayBuffer>()
   class DelayedBlob extends Blob {arrayBuffer(){return gate.promise}}
   const f=fixture(undefined,undefined,undefined,async()=>({...result(),blob:new DelayedBlob([source],{type:'image/svg+xml'})}))
   const exported=await f.call('vector.exportArtifact') as any,artifactId=exported.result.files[0].artifactId
   const pending=f.call('svg.importArtifact',{artifactId},'write');f.editor.change('Edit',d=>{d.name='Changed'});gate.resolve(new TextEncoder().encode(source).buffer)
   expect(await pending).toMatchObject({ok:false,error:{code:'STALE_REVISION'}})
   gate=deferred<ArrayBuffer>();const before=JSON.stringify(f.editor.state.doc),base=f.envelope('write')
   const cancelled=f.send({...base,request:{method:'svg.importArtifact',params:{artifactId},documentId:base.documentId,session:base.session,expectedRevision:f.editor.state.version}})
   f.cancel(base.requestId);expect(await cancelled).toMatchObject({ok:false,error:{code:'CANCELLED'}})
   gate.resolve(new TextEncoder().encode(source).buffer);await new Promise(resolve=>setTimeout(resolve,0));expect(JSON.stringify(f.editor.state.doc)).toBe(before)
  } finally {vi.unstubAllGlobals();dom.window.close()}
 })
})

it('runs only admitted editable exports and discards stale or cancelled worker responses', async () => {
  const { exportDesignFiles } = await import('./design-files')
  const ready = deferred<void>()
  const encode = vi.fn<NonNullable<BridgeDependencies['exportFiles']>>(async job => {
    await ready.promise
    return exportDesignFiles(job.document, job.params, job.context)
  })
  const f = fixture(undefined, undefined, undefined, undefined, encode)
  const request = () => ({ method: 'document.exportFiles', documentId: f.editor.state.doc.id,
    session: f.editor.sessionGeneration, expectedRevision: f.editor.state.version, params: { formats: ['fig'] } })
  expect(await f.call('document.exportFiles', { formats: ['fig'] })).toMatchObject({ ok: false, error: { code: 'missing_revision' } })
  expect(encode).not.toHaveBeenCalled()
  const first = f.send({ ...f.envelope(), request: request() })
  expect(encode).toHaveBeenCalledTimes(1)
  expect(await f.send({ ...f.envelope(), request: request() })).toMatchObject({ ok: false, error: { code: 'EXPORT_BUSY' } })
  f.editor.change('Intervening change', doc => { doc.name = 'another revision' })
  ready.resolve()
  expect(await first).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } })
  const base = f.envelope(), cancelled = f.send({ ...base, request: request() })
  f.cancel(base.requestId)
  expect(await cancelled).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
  expect(encode.mock.calls.at(-1)?.[1].aborted).toBe(true)
  expect(await f.send({ ...f.envelope(), request: request() })).toMatchObject({ ok: true, result: {
    format: 'futureox.design-files.v1', files: [{ format: 'fig', filename: 'design.fig' }],
  } })
})
