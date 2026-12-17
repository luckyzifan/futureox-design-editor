// Focused copy of the real JSON-RPC Editor fixture in mcp-e2e.test.ts.
import { afterEach, expect, it, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { createEditorDesignAutomation } from './index'
import type { AutomationResponse } from './types'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
import { DesignMcpServer } from '../../../design-mcp/src/server.mjs'
// @ts-expect-error The loopback transport is native JavaScript.
import { startLoopbackFigmaMcp } from '../../../design-mcp/src/figma-http.mjs'
// @ts-expect-error The dependency-free stdio adapter is native JavaScript.
import { FigmaFacade, fileKeyForDocument, spokenNodeId } from '../../../design-mcp/src/figma-facade.mjs'

type Json = Record<string, any>
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })

async function fixture(document = blank('MCP live document'), scope: 'read' | 'write' = 'write', catalog: 'design' | 'figma' = 'design') {
  const editor = new Editor(document)
  const api = createEditorDesignAutomation(editor)
  const operation = new OperationBackend({ capabilities: api.capabilities(), execute: request => api.execute(request), scope })
  const backend = catalog === 'figma'
    ? new FigmaFacade({ execute: operation.execute, methods: [...operation.methods.values()], scope })
    : operation
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
  let buffer = '', id = 0
  const pending = new Map<number, (message: Json) => void>()
  output.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const response = JSON.parse(buffer.slice(0, newline)) as Json
      buffer = buffer.slice(newline + 1)
      const resolve = pending.get(response.id)
      pending.delete(response.id)
      if (resolve) resolve(response)
    }
  })
  diagnostics.resume()
  const server = new DesignMcpServer({ backend, input, output, diagnostics }).start()
  cleanup.push(async () => { await server.close(); input.destroy(); output.destroy(); diagnostics.destroy(); api.dispose(); editor.dispose() })
  const rpc = (method: string, params?: Json): Promise<Json> => new Promise((resolve, reject) => {
    const requestId = ++id
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`MCP request ${requestId} timed out`)) }, 20000)
    server.done.then(() => { if (pending.delete(requestId)) { clearTimeout(timer); reject(new Error('MCP connection closed before response')) } })
    pending.set(requestId, response => { clearTimeout(timer); resolve(response) })
    input.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, ...(params ? { params } : {}) }) + '\n')
  })
  const initialized = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'real-editor-e2e', version: '1' } })
  expect(initialized.result.protocolVersion).toBe('2025-11-25')
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const tools = (await rpc('tools/list')).result.tools as { name: string }[]
  const toolName = (method: string) => catalog === 'figma' ? method : `design_${method.replaceAll('.', '_')}`
  const call = async (method: string, params: Json = {}, fences: Json = {}) => {
    expect(tools.some(tool => tool.name === toolName(method))).toBe(true)
    const response = await rpc('tools/call', { name: toolName(method), arguments: catalog === 'figma' ? params : { params, ...fences } })
    expect(response.error, JSON.stringify(response.error)).toBeUndefined()
    return response.result as Json
  }
  // Explicit file-saving client behavior; model-facing tools/call remains metadata-only.
  const materialize = async (value: Json) => {
    const result = { ...value.result }
    for (const ref of result.resources ?? []) {
      const response = await rpc('resources/read', { uri: ref.uri })
      expect(response.error).toBeUndefined()
      const content = response.result.contents[0]
      const data = ref.encoding === 'json' ? JSON.parse(content.text) : ref.encoding === 'base64' ? content.blob : ref.encoding === 'data-url' ? `data:${ref.mimeType};base64,${content.blob}` : content.text
      if (ref.field === '$metadata') Object.assign(result, data)
      else result[ref.field] = data
    }
    return { ...value, result } as AutomationResponse & { result: Json }
  }
  const read = async (method: string, params: Json = {}) => {
    const response = await call(method, params)
    expect(response.isError, response.structuredContent.ok ? undefined : JSON.stringify(response.structuredContent.error)).toBe(false)
    return materialize(response.structuredContent)
  }
  const mutate = async (method: string, params: Json = {}) => {
    const state = await read('document.get')
    return call(method, params, { documentId: state.documentId, session: state.session, expectedRevision: state.revision })
  }
  return { editor, api, rpc, call, read, mutate, tools, materialize }
}

const envName = 'FUTUREOX_FIGMA_METADATA_RECOVERY_ERRORS'
const pageDoc = (count: number, name: (i: number) => string) => {
  const doc = blank('Metadata recovery')
  doc.pages = Array.from({ length: count }, (_, i) => ({
    ...doc.pages[0], id: `cf05584f-15ff-4d0d-9de0-${String(i).padStart(12, '0')}`, name: name(i), children: [],
  }))
  return doc
}

it('host opt-in returns an MCP tool error with visible pages only after successful file binding', async () => {
  vi.stubEnv(envName, '1')
  try {
    const doc = pageDoc(2, i => ['Cover <&>', 'Empty'][i]), root = node('frame')
    doc.nodes[root.id] = root; doc.pages[0].children = [root.id]
    const f = await fixture(doc, 'read', 'figma')
    const before = f.editor.authoredDocument, key = fileKeyForDocument(doc.id)
    const omitted = await f.call('get_metadata', { fileKey:key })
    expect(omitted.isError).toBe(false)
    expect(omitted.content[0].text).toContain('Cover &lt;&amp;&gt;')
    const valid = await f.call('get_metadata', { fileKey:key, nodeId:spokenNodeId(root.id,doc.pages) })
    expect(valid.isError).toBe(false)
    expect(valid.structuredContent.result.scope).toBe('subtree')
    for (const [given, canonical] of [['99-99','99:99'], ['I99:99','I99:99'], ['T99:99;98:98;97:97','T99:99;98:98;97:97']]) {
      const got = await f.call('get_metadata', { fileKey:key, nodeId:given })
      const error = got.structuredContent.error
      expect(got.isError).toBe(true)
      expect(error).toMatchObject({ code:'not_found', details:{
        unresolvedNodeId:canonical, pages:omitted.structuredContent.result.pages, pageCount:2, pagesTruncated:false,
      }})
      expect(JSON.parse(got.content[0].text).error).toEqual(error)
    }
    for (const [params, code] of [
      [{fileKey:'a'.repeat(32),nodeId:'99:99'}, 'file_key_mismatch'],
      [{fileKey:key,nodeId:'not-a-figma-id'}, 'invalid_params'],
      [{fileKey:key,nodeId:'99:99',metadataRecoveryErrors:true}, 'invalid_params'],
      [{fileKey:key,nodeId:'99:99',sessionId:'not-current-session'}, 'invalid_local_session'],
    ] as const) {
      const got = await f.call('get_metadata',params)
      expect(got.isError).toBe(true)
      expect(got.structuredContent.error.code).toBe(code)
      expect(got.structuredContent.error.details?.pages).toBeUndefined()
    }
    expect(f.editor.authoredDocument).toBe(before)
  } finally { vi.unstubAllEnvs() }
})

it.each([
  {label:'page count', name:(i:number) => `Page ${i}`, max:100},
  {label:'UTF-8 JSON bytes', name:(i:number) => `${i} ${'中<&'.repeat(60)}`, max:99},
])('bounds the recovery list by $label without losing the visible status', async ({name,max}) => {
  vi.stubEnv(envName,'true')
  try {
    const doc = pageDoc(113,name), f = await fixture(doc,'read','figma')
    const got = await f.call('get_metadata',{fileKey:fileKeyForDocument(doc.id),nodeId:'99:99'})
    const error = got.structuredContent.error
    expect(got.isError).toBe(true)
    expect(error.code).toBe('not_found')
    const {pages,pageCount,pagesTruncated} = error.details
    expect(pageCount).toBe(113)
    expect(pagesTruncated).toBe(true)
    expect(pages.length).toBeGreaterThan(0)
    expect(pages.length).toBeLessThanOrEqual(max)
    expect(pages.map((p:Json)=>p.name)).toEqual(doc.pages.slice(0,pages.length).map(p=>p.name))
    const bytes = Buffer.byteLength(JSON.stringify(pages))
    expect(bytes).toBeLessThanOrEqual(16*1024)
    if(max===100) expect(pages.length).toBe(100)
    else {
      const next = {id:spokenNodeId(doc.pages[pages.length].id,doc.pages), name:doc.pages[pages.length].name}
      expect(Buffer.byteLength(JSON.stringify([...pages,next]))).toBeGreaterThan(16*1024)
    }
    expect(JSON.parse(got.content[0].text).error).toEqual(error)
  } finally { vi.unstubAllEnvs() }
})

it('preserves default successful fallback and native context responses', async () => {
  vi.stubEnv(envName,undefined)
  try {
    const doc=pageDoc(2,i=>`Page ${i}`), f=await fixture(doc,'read','figma')
    const args={fileKey:fileKeyForDocument(doc.id)}
    const a=await f.call('get_metadata',args), b=await f.call('get_metadata',{...args,nodeId:'99:99'})
    expect(b.isError).toBe(false)
    expect(b.content).toEqual(a.content)
    expect(b.structuredContent.result.unresolvedNodeId).toBe('99:99')
    vi.stubEnv(envName,'1')
    const native=await fixture(pageDoc(2,i=>`Page ${i}`),'read','design')
    expect((await native.read('context.get')).result.format).toBe('futureox.design-context.v1')
  } finally { vi.unstubAllEnvs() }
})

it('propagates the configured mode through authenticated loopback Streamable HTTP', async () => {
  vi.stubEnv(envName,'1')
  const doc=pageDoc(2,i=>`Page ${i}`), editor=new Editor(doc)
  const api=createEditorDesignAutomation(editor), token='ab'.repeat(16)
  const operation=new OperationBackend({capabilities:api.capabilities(),execute:request=>api.execute(request),scope:'read'})
  const backend=new FigmaFacade({execute:operation.execute,methods:[...operation.methods.values()],scope:'read'})
  try {
    const http=await startLoopbackFigmaMcp({backend,host:'127.0.0.1',port:0,token})
    try {
      const headers: Record<string,string> = {authorization:`Bearer ${token}`,'content-type':'application/json',accept:'application/json, text/event-stream'}
      const post=(method:string,id?:number,params?:Json)=>fetch(http.url,{method:'POST',headers,body:JSON.stringify({
        jsonrpc:'2.0',...(id===undefined?{}:{id}),method,...(params?{params}:{}),
      })})
      const init=await post('initialize',1,{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'metadata-3854',version:'1'}})
      expect(init.status).toBe(200)
      headers['mcp-session-id']=init.headers.get('mcp-session-id') ?? ''
      headers['mcp-protocol-version']=(await init.json()).result.protocolVersion
      expect(headers['mcp-session-id']).not.toBe('')
      expect((await post('notifications/initialized')).status).toBe(202)
      const body=await post('tools/call',2,{name:'get_metadata',arguments:{fileKey:fileKeyForDocument(doc.id),nodeId:'99:99'}})
      expect(body.status).toBe(200)
      const payload=await body.json()
      expect(payload.error).toBeUndefined()
      expect(payload.result).toMatchObject({isError:true,structuredContent:{error:{code:'not_found',details:{pageCount:2,pagesTruncated:false}}}})
      expect(JSON.parse(payload.result.content[0].text).error.details.pages.map((row:Json)=>row.name)).toEqual(['Page 0','Page 1'])
    } finally { await http.close() }
  } finally { api.dispose(); editor.dispose(); vi.unstubAllEnvs() }
})
