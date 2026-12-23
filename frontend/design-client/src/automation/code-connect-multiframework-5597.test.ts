// Local real Editor + Figma facade regression for multi-framework Code Connect.
import { afterEach, expect, it } from 'vitest'
import { PassThrough } from 'node:stream'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { createEditorDesignAutomation } from './index'
import type { AutomationResponse } from './types'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
import { DesignMcpServer } from '../../../design-mcp/src/server.mjs'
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


it('real local Editor NDJSON Code Connect maps two frameworks, reads through instances, and rejects stale revisions',async()=>{
 const doc=blank('Code Connect local'),a=node('frame',0,0,120,60),plain=node('rectangle',0,80,20,20),i=node('frame',150,0,120,60)
 a.name='Card';a.component={variants:{},properties:{}};i.instance={componentId:a.id,overrides:{},propertyValues:{}}
 for(const n of [a,plain,i])doc.nodes[n.id]=n
 doc.pages[0].children=[a.id,plain.id,i.id]
 const f=await fixture(doc,'write','figma'),before=f.editor.authoredDocument,key=fileKeyForDocument(doc.id)
 const nodeId=spokenNodeId(a.id,doc.pages),instanceId=spokenNodeId(i.id,doc.pages)
 const base={nodeId,fileKey:key,source:'src/Card.tsx',componentName:'Card',label:'React'}
 const ok=async(method:string,args:Json)=>{const r=await f.call(method,args);expect(r.isError,JSON.stringify(r.structuredContent?.error)).toBe(false);return r.structuredContent.result}
 const add=await ok('add_code_connect_map',base);expect(add.stored).toBe(true)
 const swift={...base,source:'Sources/Card.swift',label:'SwiftUI'}
 expect((await ok('add_code_connect_map',swift)).stored).toBe(true)
 let map=await ok('get_code_connect_map',{nodeId:instanceId,fileKey:key})
 expect(map.mappings.map((x:any)=>x.source).sort()).toEqual(['Sources/Card.swift','src/Card.tsx'])
 const confirm=await ok('send_code_connect_mappings',{fileKey:key,mappings:[{nodeId,source:base.source,componentName:base.componentName,label:base.label}]})
 expect(confirm.confirmed).toBe(1)
 const suggested=await ok('get_code_connect_suggestions',{nodeId:instanceId,fileKey:key})
 expect(suggested.suggestions.map((x:any)=>x.label)).toEqual(['SwiftUI'])
 const confirmed=await ok('send_code_connect_mappings',{fileKey:key,mappings:[{nodeId,source:swift.source,componentName:swift.componentName,label:swift.label}]})
 expect(confirmed.confirmed).toBe(1);expect(f.editor.authoredDocument).toBe(before);expect(f.editor.canUndo).toBe(false)
 const ctx=await ok('get_design_context',{fileKey:key,nodeId,clientFrameworks:'react',excludeScreenshot:true})
 expect(ctx.code).toContain('Code Connect React: Card');expect(ctx.code).not.toContain('Code Connect SwiftUI: Card')
 f.editor.update([a.id],{name:'Card edited'})
 const stale=await f.call('send_code_connect_mappings',{fileKey:key,mappings:[{nodeId,source:base.source,componentName:base.componentName,label:base.label}]})
 expect(stale.isError).toBe(true);expect(stale.structuredContent.error.code).toBe('stale_revision')
 expect((await ok('add_code_connect_map',base)).refreshed).toBe(true)
 const again=await ok('get_code_connect_map',{nodeId,fileKey:key})
 expect(again.mappings.find((x:any)=>x.label==='React').stale).toBe(false)
 const invalid=await f.call('add_code_connect_map',{...base,nodeId:spokenNodeId(plain.id,doc.pages)})
 expect(invalid.isError).toBe(true);expect(invalid.structuredContent.error.code).toBe('not_a_component')
 f.editor.undo();expect(f.editor.authoredDocument).toEqual(before)
 const fresh=await fixture(doc,'write','figma')
 const noMap=await fresh.call('get_code_connect_map',{fileKey:key,nodeId})
 expect(noMap.isError).toBe(true);expect(noMap.structuredContent.error.code).toBe('unsupported_remote_capability')
})
