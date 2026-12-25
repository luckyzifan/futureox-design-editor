import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Editor } from '../engine'
import { blank, node, paint, type DesignDocument } from '../model'
import { VectorEngine, transcode_export_png } from '../generated/design-kernel/design_kernel'
import type { KernelOptions } from '../kernel/client'
import { captureDesignPreview } from './export'
import { attachDesktopAutomation, type DesktopAutomationRequest, type DesktopAutomationTransport } from './bridge'
import type { AutomationCapabilities, AutomationRequest } from './types'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
import { DesignMcpServer } from '../../../design-mcp/src/server.mjs'

// @ts-expect-error Native JS PNG codec.
import { decodeRgbaPng } from '../../../design-mcp/src/figma-png-codec.mjs'
import { SketchCompatibilityBackend } from '../../../design-mcp/src/sketch-compat.mjs'
type Json = Record<string, any>
type WorkerRequest = { id: number; document?: string; options: KernelOptions; png: boolean; backend: string }
const cleanup: Array<() => void | Promise<void>> = []
const workers: ProductCpuWorker[] = [], requests: WorkerRequest[] = []
let defaultFont: Uint8Array, held = false
let renderHook: (() => void) | undefined
beforeAll(async () => { defaultFont = new Uint8Array(await readFile(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url))) })
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  workers.splice(0).forEach(worker => worker.terminate()); requests.splice(0); held = false; renderHook = undefined
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})
/** Only the Web Worker message/lifetime boundary is replaced. The product
 * exportImage/KernelClient code and real WASM CPU raster/transcoder run unchanged.
 * No browser, socket, GPU, DOM renderer or SVG rasterizer is used here. */
class ProductCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() { this.engine.load_font(defaultFont); workers.push(this) }
  postMessage(request: WorkerRequest) {
    if ('command' in request && request.command === 'wasm-module') {
      expect(request).toEqual({ command: 'wasm-module', wasmModule: expect.any(WebAssembly.Module) })
      return
    }
    requests.push(request)
    if (held) return
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        renderHook?.()
        if (!request.png || request.backend !== 'cpu' || !request.options.exportRegion) throw Error('Only the product CPU export path is allowed by this harness')
        if (request.document) this.engine.load_document(request.document)
        let bytes = this.engine.render_region_png(JSON.stringify({ pageId: request.options.pageId, ...request.options.exportRegion, rasterProfile: request.options.rasterProfile, colorOutput: request.options.colorOutput }))
        if (request.options.exportFormat) bytes = transcode_export_png(bytes, request.options.exportFormat, request.options.exportRegion.scale)
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) { this.onmessage?.({ data: { id: request.id, error: String(error) } }) }
    })
  }
  terminate() { if (!this.terminated) { this.terminated = true; this.engine.free() } }
}
const installWorker = () => vi.stubGlobal('Worker', ProductCpuWorker)
const bytesOf = (result: Awaited<ReturnType<typeof captureDesignPreview>>) => Buffer.from(result.dataUrl.split(',')[1], 'base64')
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

function sceneFixture() {
  const document = blank('Product CPU visual feedback')
  const board = node('frame', -12.5, 8.25, 480, 280), title = node('text', 28, 32, 420, 40), button = node('rectangle', 28, 180, 180, 52), label = node('text', 42, 192, 160, 28)
  board.name = 'Review card'; board.fills = [paint('#f5f6fa')]
  title.text = 'Review before you publish'; title.fontSize = 26; title.fills = [paint('#17233b')]
  button.name = 'Primary action'; button.fills = [paint('#b44138')]; button.radii = [10, 10, 10, 10]
  label.text = 'Preview changes'; label.fontSize = 18; label.fills = [paint('#ffffff')]
  board.children = [title.id, button.id, label.id]
  for (const item of [board, title, button, label]) document.nodes[item.id] = item
  document.pages[0].children = [board.id]
  return { document, board, title, button, label }
}
async function liveMcp(document: DesignDocument, sketch: boolean) {
  const editor = new Editor(document)
  let listener!: (request: DesktopAutomationRequest) => void, cancel!: (value: { requestId: string }) => void, sequence = 0
  const waiting = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void }>()
  const transport = {
    register: async () => {}, recordEdit: async () => ({ accepted: true }),
    respond: async (value: { requestId: string; result?: unknown; error?: { code: string; message: string } }) => {
      const waiter = waiting.get(value.requestId); waiting.delete(value.requestId)
      if (value.error) waiter?.reject(Object.assign(new Error(value.error.message), { code: value.error.code }))
      else waiter?.resolve(value.result)
    },
    onRequest: (callback: typeof listener) => { listener = callback; return () => {} },
    onCancel: (callback: typeof cancel) => { cancel = callback; return () => {} },
  } as unknown as DesktopAutomationTransport
  const detach = attachDesktopAutomation(editor, transport)
  const dispatch = (kind: 'execute' | 'capabilities', request?: AutomationRequest, signal?: AbortSignal) => new Promise<any>((resolve, reject) => {
    const requestId = `renderer-${++sequence}`, abort = () => cancel({ requestId })
    waiting.set(requestId, { resolve: value => { signal?.removeEventListener('abort', abort); resolve(value) }, reject })
    signal?.addEventListener('abort', abort, { once: true })
    listener({ requestId, kind, sessionId: 'in-memory-authorized-session', scope: 'read', documentId: editor.state.doc.id, session: editor.sessionGeneration, deadline: Date.now() + 15000, request })
  })
  const capabilities = (await dispatch('capabilities')).capabilities as AutomationCapabilities
  const native = new OperationBackend({ capabilities, scope: 'read', target: { documentId: editor.state.doc.id, session: editor.sessionGeneration }, execute: (request, context) => dispatch('execute', request, context.signal) })
  const backend = sketch ? new SketchCompatibilityBackend({ connect: async () => native }) : native
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
  let buffer = '', rpcId = 0
  const pending = new Map<number, (message: Json) => void>(), transcript: Json[] = []
  output.on('data', chunk => { buffer += chunk; let end; while ((end = buffer.indexOf('\n')) >= 0) { const response = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1); const resolve = pending.get(response.id); pending.delete(response.id); resolve?.(response) } })
  diagnostics.resume()
  const server = new DesignMcpServer({ backend, input, output, diagnostics, designPrompts: !sketch }).start()
  cleanup.push(async () => { await server.close(); detach(); editor.dispose(); input.destroy(); output.destroy(); diagnostics.destroy() })
  const rpc = (method: string, params?: Json): Promise<Json> => new Promise((resolve, reject) => {
    const id = ++rpcId, timer = setTimeout(() => { pending.delete(id); reject(Error(`MCP ${id} timed out`)) }, 20000)
    pending.set(id, response => { clearTimeout(timer); transcript.push({ id, method, responseBytes: Buffer.byteLength(JSON.stringify(response)), ...(method === 'tools/call' ? { tool: params?.name, ok: response.result?.structuredContent?.ok, revision: response.result?.structuredContent?.revision } : {}) }); resolve(response) })
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'product-cpu-preview-regression', version: '1' } })
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const call = async (method: string, params: Json = {}, fence: Json = {}) => {
    const response = await rpc('tools/call', { name: `design_${method.replaceAll('.', '_')}`, arguments: { params, ...fence } })
    expect(response.error, JSON.stringify(response.error)).toBeUndefined()
    return response.result
  }
  return { editor, rpc, call, transcript }
}

it('renders the exact inactive-page layer as native PNG, without same-name/selection leakage', async () => {
  installWorker()
  const expected = process.env.FUTUREOX_EXPECT_KERNEL_SHA256
  if (expected) {
    const wasm = await readFile(new URL('../generated/design-kernel/design_kernel_bg.wasm', import.meta.url))
    expect(hash(wasm)).toBe(expected)
  }
  const doc = blank('Synthetic screenshot readback')
  const first = doc.pages[0]
  const second = { ...blank().pages[0], name: 'Inactive' }
  doc.pages.push(second)
  const sameName = node('frame', 30, 40, 34, 21)
  const target = node('frame', 5, 7, 48, 28)
  const foreground = node('rectangle', 5, 7, 48, 28)
  sameName.name = target.name = 'Identical display name'
  sameName.fills = [paint('#e01020')]
  target.fills = [paint('#1634e8')]
  foreground.fills = [paint('#22ca11')]
  doc.nodes = { [sameName.id]: sameName, [target.id]: target, [foreground.id]: foreground }
  first.children = [sameName.id]
  second.children = [target.id, foreground.id]
  const f = await liveMcp(doc, true)
  f.editor.select([sameName.id])
  const original = JSON.stringify(f.editor.authoredDocument), rev = f.editor.state.version
  const session = f.editor.sessionGeneration
  const args = { targetDocumentID: doc.id, layerID: target.id, expectedRevision: rev, expectedSession: session }
  const tool = (values: Json) => f.rpc('tools/call', { name: 'get_screenshot', arguments: values })
  for (const invalid of [{ ...args, targetDocumentID: 'wrong' }, { ...args, expectedSession: session + 1 },
    { ...args, expectedRevision: rev + 1 }, { ...args, layerID: 'missing' }, { targetDocumentID: doc.id, layerID: '' }]) {
    const fail = await tool(invalid)
    expect(fail.result.isError).toBe(true)
    expect(fail.result.content.every((item: Json) => item.type !== 'image' && item.type !== 'resource_link')).toBe(true)
  }
  expect(requests).toHaveLength(0)
  const native = await liveMcp(doc, false)
  const catalog = (await native.rpc('tools/list', {})).result.tools.map((tool: Json) => tool.name)
  expect(catalog).toContain('design_preview_capture')
  expect(catalog).not.toContain('get_screenshot')
  const result = (await tool(args)).result
  expect(result.isError, JSON.stringify(result.structuredContent)).toBe(false)
  const metadata = result.structuredContent.result
  expect(metadata).toMatchObject({ documentId: doc.id, pageId: second.id, nodeIds: [target.id], width: 48, height: 28,
    revision: rev, session, mimeType: 'image/png', screenshot: false, source: 'futureox-cpu-layer-preview' })
  const image = result.content.find((item: Json) => item.type === 'image')
  expect(image.mimeType).toBe('image/png')
  expect((await f.rpc('resources/read', { uri: metadata.resources[0].uri })).result.contents[0].blob).toBe(image.data)
  const bytes = Buffer.from(image.data, 'base64')
  const pixels = decodeRgbaPng(bytes)
  expect([pixels.width, pixels.height]).toEqual([48, 28])
  const center = Buffer.from(pixels.rgba).subarray((14 * 48 + 24) * 4, (14 * 48 + 24) * 4 + 4)
  expect(center[2]).toBeGreaterThan(180)
  expect(center[0]).toBeLessThan(70)
  expect(center[1]).toBeLessThan(95)
  const repeated = (await tool({ targetDocumentID: doc.id, layerID: target.id })).result
  expect(repeated.content.find((item: Json) => item.type === 'image').data).toBe(image.data)
  const pageShot = (await tool({ targetDocumentID: doc.id })).result
  expect(pageShot.isError, JSON.stringify(pageShot.structuredContent)).toBe(false)
  expect(pageShot.structuredContent.result).toMatchObject({ documentId: doc.id, pageId: first.id, target: 'page', screenshot: false, source: 'futureox-cpu-page-preview', mimeType: 'image/png' })
  expect(pageShot.content.find((item: Json) => item.type === 'image').mimeType).toBe('image/png')
  const firstCapture = (await tool({ ...args, layerID: sameName.id })).result
  const firstBytes = Buffer.from(firstCapture.content.find((item: Json) => item.type === 'image').data, 'base64')
  expect(hash(firstBytes)).not.toBe(hash(bytes))
  expect(JSON.stringify(f.editor.authoredDocument)).toBe(original)
  expect(f.editor.state.version).toBe(rev)
  expect(f.editor.state.page).toBe(first.id)
  expect(f.editor.state.selection).toEqual([sameName.id])
  console.log('SKETCH_LAYER_PNG ' + JSON.stringify({ width: pixels.width, height: pixels.height, digest: hash(bytes), center: [...center], other: hash(firstBytes), screenshot: false, repeat: true }))
}, 30000)

it('rejects a real editor revision change during rendering instead of returning PNG or a resource', async () => {
  installWorker()
  const { document, board } = sceneFixture()
  const f = await liveMcp(document, true)
  const current = f.editor.state.version
  renderHook = () => {
    renderHook = undefined
    f.editor.change('Local change during preview', draft => { draft.nodes[board.id].name = 'Renamed mid-render' })
  }
  const reply = (await f.rpc('tools/call', { name: 'get_screenshot', arguments: {
    targetDocumentID: document.id, layerID: board.id, expectedRevision: current, expectedSession: f.editor.sessionGeneration,
  } })).result
  expect(requests).toHaveLength(1)
  expect(f.editor.state.version).not.toBe(current)
  expect(reply.structuredContent.error.code).toBe('revision_mismatch')
  expect(reply.content.every((item: Json) => item.type !== 'image' && item.type !== 'resource_link')).toBe(true)
}, 30000)
