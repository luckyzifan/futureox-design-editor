import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import type { KernelOptions } from '../kernel/client'
import { attachDesktopAutomation, type DesktopAutomationRequest, type DesktopAutomationTransport } from './bridge'
import type { AutomationRequest } from './types'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import { createEditorDesignAutomation } from './index'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
// @ts-expect-error Dependency-free MCP adapter is native JS.
import { FigmaFacade, fileKeyForDocument, spokenNodeId } from '../../../design-mcp/src/figma-facade.mjs'
// @ts-expect-error Dependency-free MCP transport is native JS.
import { startLoopbackFigmaMcp } from '../../../design-mcp/src/figma-http.mjs'

type WorkerRequest = { id: number; document?: string; options: KernelOptions; png: boolean; backend: string }

/** Same product CPU export boundary as preview-feedback.test.ts. The Worker
 * message edge is in-process; VectorEngine.render_region_png is the real WASM raster. */
class ProductCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor(private readonly font: Uint8Array) { this.engine.load_font(font); workers.push(this) }
  postMessage(request: WorkerRequest) {
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (!request.png || request.backend !== 'cpu' || !request.options.exportRegion) throw Error('Only the product CPU export path is allowed by this harness')
        if (request.document) this.engine.load_document(request.document)
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId, ...request.options.exportRegion,
          rasterProfile: request.options.rasterProfile, colorOutput: request.options.colorOutput,
        }))
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) { this.onmessage?.({ data: { id: request.id, error: String(error) } }) }
    })
  }
  terminate() { if (!this.terminated) { this.terminated = true; this.engine.free() } }
}

const workers: ProductCpuWorker[] = []
let defaultFont: Uint8Array
beforeAll(async () => { defaultFont = new Uint8Array(await readFile(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url))) })
afterEach(() => { workers.splice(0).forEach(worker => worker.terminate()); vi.unstubAllGlobals() })

function installWorker() {
  vi.stubGlobal('Worker', class extends ProductCpuWorker {
    constructor() { super(defaultFont) }
  })
}

type Json=Record<string,any>
const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanup.splice(0)) await close()})
function makeDoc(children=1){
  const doc=blank('Cross-page explicit layer')
  const alpha=doc.pages[0]; alpha.name='Alpha'
  const beta={...alpha,id:'94734eb2-ab24-42ed-b3af-b72bd9dcea05',name:'Beta',children:[] as string[]}
  doc.pages.push(beta)
  const a=node('frame',10,10,120,100), b=node('frame',20,20,160,120)
  a.name='Alpha card'; b.name='Beta card'; alpha.children=[a.id]; beta.children=[b.id]
  const add=(parent:typeof a,i:number,text:string)=>{
    const label=node('text',5,i*4,110,20); label.name=text; label.text=text
    parent.children.push(label.id); doc.nodes[label.id]=label
  }
  add(a,0,'ALPHA_ONLY_TEXT')
  for(let i=0;i<children;i++) add(b,i,`BETA_ONLY_TEXT_${String(i).padStart(2,'0')}`)
  doc.nodes[a.id]=a; doc.nodes[b.id]=b
  return {doc,alpha,beta,a,b}
}

async function connect(x:ReturnType<typeof makeDoc>,catalog:'figma'|'native'='figma', beforeExecute?: (req:Json)=>Promise<void>, preview=false, legacySourceAssets=false){
  const editor=new Editor(x.doc), api=createEditorDesignAutomation(editor), token='42'.repeat(16)
  const operations:Json[]=[]
  let detach=()=>{}, capabilities=api.capabilities()
  let execute=(request:AutomationRequest):Promise<Json>|Json=>api.execute(request)
  const target={documentId:x.doc.id,session:editor.sessionGeneration}
  if(preview){
    installWorker()
    let receive!:(value:DesktopAutomationRequest)=>void, sequence=0
    const inFlight=new Map<string,{resolve:(x:Json)=>void,reject:(x:Error)=>void}>()
    const transport={
      register:async()=>{}, recordEdit:async()=>({accepted:true}),
      onRequest:(fn:typeof receive)=>{receive=fn;return()=>{}},
      onCancel:()=>()=>{},
      respond:async(r:Json)=>{
        const waiting=inFlight.get(r.requestId); inFlight.delete(r.requestId)
        if(r.error) waiting?.reject(Object.assign(new Error(r.error.message),{code:r.error.code}))
        else waiting?.resolve(r.result)
      },
    } as unknown as DesktopAutomationTransport
    detach=attachDesktopAutomation(editor,transport,{api})
    const dispatch=(kind:'capabilities'|'execute',request?:AutomationRequest)=>new Promise<Json>((resolve,reject)=>{
      const requestId=`read-${++sequence}`; inFlight.set(requestId,{resolve,reject})
      receive({requestId,kind,sessionId:'in-process-read',scope:'read',...target,deadline:Date.now()+15000,request})
    })
    capabilities=(await dispatch('capabilities')).capabilities
    execute=request=>dispatch('execute',request)
  }
  if(legacySourceAssets){
    const spec=capabilities.methods.find(m=>m.name==='raster.sourceAssets')
    if(spec) delete (spec.inputSchema.properties as Json).pageId
  }
  const operation=new OperationBackend({capabilities,scope:'read',target,execute:async req=>{
    operations.push({method:req.method,params:req.params,expectedRevision:req.expectedRevision})
    await beforeExecute?.(req)
    return execute(req)
  }})
  const backend=catalog==='figma'?new FigmaFacade({execute:operation.execute,methods:[...operation.methods.values()],scope:'read',target}):operation
  const http=await startLoopbackFigmaMcp({backend,host:'127.0.0.1',port:0,token})
  cleanup.push(async()=>{await http.close();detach();api.dispose();editor.dispose()})
  const headers:Record<string,string>={authorization:`Bearer ${token}`,'content-type':'application/json',accept:'application/json, text/event-stream'}
  let next=0
  const request=(method:string,params?:Json,notification=false)=>fetch(http.url,{method:'POST',headers,
    body:JSON.stringify({jsonrpc:'2.0',...(notification?{}:{id:++next}),method,...(params?{params}:{})}),
  })
  const init=await request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'cross-page-context',version:'1'}})
  expect(init.status).toBe(200)
  headers['mcp-session-id']=init.headers.get('mcp-session-id')??''
  headers['mcp-protocol-version']=(await init.json()).result.protocolVersion
  expect(headers['mcp-session-id']).not.toBe('')
  expect((await request('notifications/initialized',undefined,true)).status).toBe(202)
  const {result:{tools}}=await (await request('tools/list')).json()
  const call=async(name:string,args:Json)=>{
    expect(tools.find((t:Json)=>t.name===name)?.annotations.readOnlyHint).toBe(true)
    const res=await request('tools/call',{name,arguments:args})
    expect(res.status).toBe(200)
    const wire=await res.json()
    expect(wire.error).toBeUndefined()
    return wire.result
  }
  const fileKey=fileKeyForDocument(x.doc.id)
  const id=(id:string)=>spokenNodeId(id,x.doc.pages)
  const context=(nodeId:string,opts:Json={})=>call('get_design_context',{fileKey,nodeId,excludeScreenshot:true,...opts})
  return {editor,api,operations,call,fileKey,id,context,url:http.url,token,request}
}

function announce(name:string,details:Json){console.log('FIGMA_CROSS_PAGE '+JSON.stringify({name,...details}))}

it('metadata can discover an inactive-page layer, and its explicit context scopes to the owning page',async()=>{
  const x=makeDoc(), f=await connect(x)
  expect(f.editor.state.page).toBe(x.alpha.id)
  const before=f.editor.authoredDocument
  const discovery=await f.call('get_metadata',{fileKey:f.fileKey,nodeId:f.id(x.beta.id)})
  expect(discovery.isError).toBe(false)
  expect(discovery.content[0].text).toContain(f.id(x.b.id))
  const active=await f.context(f.id(x.a.id))
  const inactivePage=await f.context(f.id(x.beta.id))
  const inactiveLayer=await f.context(f.id(x.b.id))
  expect(active.structuredContent.result.code).toContain('ALPHA_ONLY_TEXT')
  expect(active.structuredContent.result.code).not.toContain('BETA_ONLY')
  expect(inactivePage.structuredContent.result.code).toContain('BETA_ONLY_TEXT_00')
  expect(inactiveLayer.isError).toBe(false)
  expect(inactiveLayer.structuredContent.result.code).toContain('BETA_ONLY_TEXT_00')
  expect(inactiveLayer.structuredContent.result.code).not.toContain('ALPHA_ONLY_TEXT')
  const last=f.operations.filter(op=>op.method==='context.get').at(-1)
  expect(last?.params).toMatchObject({nodeIds:[x.b.id]})
  expect(last?.params.pageId).toBe(x.beta.id)
  expect(f.editor.state.page).toBe(x.alpha.id)
  expect(f.editor.authoredDocument).toBe(before)
  announce('inactive-explicit-discovered-layer',{active:true,inactivePage:true,inactiveLayer:true,contextPageSent:true})
})

it('changing only active page does not flip scope for an explicit layer ID; wrong file and missing layer remain distinct',async()=>{
  const x=makeDoc(), f=await connect(x)
  const before=f.editor.authoredDocument
  const requested=f.id(x.b.id)
  const statuses=[]
  for(const page of [x.alpha,x.beta,x.alpha]){
    if(f.editor.state.page!==page.id) expect(f.editor.switchPage(page.id)).toBe(true)
    const got=await f.context(requested)
    statuses.push(!got.isError)
    expect(got.isError).toBe(false)
    expect(got.structuredContent.result.code).toContain('BETA_ONLY_TEXT_00')
    expect(got.structuredContent.result.code).not.toContain('ALPHA_ONLY_TEXT')
    expect(got.structuredContent.result.nodeId).toBe(requested)
    expect(f.editor.state.page).toBe(page.id)
  }
  expect(statuses).toEqual([true,true,true])
  const wrong=await f.context(requested,{fileKey:'a'.repeat(32)})
  const missing=await f.context('99:99')
  expect(wrong.structuredContent.error.code).toBe('file_key_mismatch')
  expect(missing.structuredContent.error.code).toBe('not_found')
  expect(f.editor.authoredDocument).toBe(before)
  announce('same-id-active-page-switch',{statuses,wrong:wrong.structuredContent.error.code,missing:missing.structuredContent.error.code})
})

it('inactive explicit page and native owning-page scoping work even with a bounded 40-node first page',async()=>{
  const x=makeDoc(40), f=await connect(x)
  const pageId=f.id(x.beta.id), layerId=f.id(x.b.id)
  const page=await f.context(pageId)
  expect(page.isError).toBe(false)
  expect(page.structuredContent.result).toMatchObject({sparse:true,truncated:true,nodeCount:40})
  expect(page.content[0].text).toContain('40 of 41 nodes')
  const forced=await f.context(pageId,{forceCode:true})
  expect(forced.isError).toBe(false)
  expect(forced.structuredContent.result).toMatchObject({sparse:false,truncated:true,nodeCount:40})
  expect(forced.structuredContent.result.code).toContain('BETA_ONLY_TEXT_00')
  const explicitLayer=await f.context(layerId,{forceCode:true})
  expect(explicitLayer.isError).toBe(false)
  expect(explicitLayer.structuredContent.result).toMatchObject({sparse:false,truncated:true,nodeCount:40})
  expect(explicitLayer.structuredContent.result.code).toContain('BETA_ONLY_TEXT_00')
  expect(f.editor.state.page).toBe(x.alpha.id)
  expect(f.editor.switchPage(x.beta.id)).toBe(true)
  const now=await f.context(layerId,{forceCode:true})
  expect(now.isError).toBe(false)
  expect(now.structuredContent.result.code).toContain('BETA_ONLY_TEXT_00')
  const native=await connect(x,'native')
  const running=await native.call('design_context_get',{params:{pageId:x.beta.id,nodeIds:[x.b.id],limit:40}})
  expect(running.isError).toBe(false)
  expect(running.structuredContent.result.pagination).toMatchObject({returned:40,total:41})
  expect(native.editor.state.page).toBe(x.alpha.id)
  announce('bounded-other-page-controls',{requestedNodes:41,returned:40,sparse:true,forceCode:true,nativeExplicit:true,inactiveLayer:true})
})

function stopFirstContext() {
  let enter!:()=>void, resume!:()=>void
  let held=false
  const entering=new Promise<void>(resolve=>{enter=resolve}), gate=new Promise<void>(resolve=>{resume=resolve})
  return {
    entering,resume,
    beforeExecute: async (req:Json)=>{
      if(req.method==='context.get'&&!held){held=true;enter();await gate}
    },
  }
}

it('pins the requested owning page even when the active page switches while the read is in flight',async()=>{
  const x=makeDoc(), stop=stopFirstContext(), f=await connect(x,'figma',stop.beforeExecute)
  const revision=f.editor.state.version
  expect(f.editor.switchPage(x.beta.id)).toBe(true)
  const work=f.context(f.id(x.b.id))
  try {
    await stop.entering
    expect(f.editor.switchPage(x.alpha.id)).toBe(true)
    expect(f.editor.state.version).toBe(revision)
    const concurrent=await f.context(f.id(x.a.id))
    expect(concurrent.isError).toBe(false)
    expect(concurrent.structuredContent.result.code).toContain('ALPHA_ONLY_TEXT')
  } finally { stop.resume() }
  const result=await work
  expect(result.isError).toBe(false)
  expect(result.structuredContent.result.code).toContain('BETA_ONLY_TEXT_00')
  expect(f.editor.state.page).toBe(x.alpha.id)
  announce('in-flight-active-switch',{oldScopeCorrect:true,concurrentScopeCorrect:true,revisionUnchanged:true})
})

it('concurrent authored revision change rejects the already-pinned read and new context sees only edited content',async()=>{
  const x=makeDoc(), stop=stopFirstContext(), f=await connect(x,'figma',stop.beforeExecute)
  const revision=f.editor.state.version, beta=f.id(x.b.id)
  const work=f.context(beta)
  try {
    await stop.entering
    f.editor.change('Concurrent Beta edit', doc=>{doc.nodes[x.b.children[0]].text='NEW_BETA_REVISION_TEXT';doc.nodes[x.b.children[0]].name='Updated label'})
    expect(f.editor.state.version).toBeGreaterThan(revision)
    const fresh=await f.context(beta)
    expect(fresh.isError).toBe(false)
    expect(fresh.structuredContent.result.code).toContain('NEW_BETA_REVISION_TEXT')
    expect(fresh.structuredContent.result.code).not.toContain('BETA_ONLY_TEXT_00')
    expect(fresh.structuredContent.revision).toBe(f.editor.state.version)
  } finally { stop.resume() }
  const stale=await work
  expect(stale.isError).toBe(true)
  expect(stale.structuredContent.error.code).toBe('stale_revision')
  expect(stale.structuredContent.result).toBeUndefined()
  expect(f.editor.state.page).toBe(x.alpha.id)
  announce('in-flight-revision-change',{stale:stale.structuredContent.error.code,fresh:true})
})

const imagePng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwwZGP7//w9kAABHygj4/BTyWgAAAABJRU5ErkJggg==','base64')
function embeddedDoc(){
  const x=makeDoc()
  const image=node('rectangle',50,30,30,30); image.name='Beta embedded image'
  image.fills=[{...paint('#ffffff'),kind:'image',fit:'stretch',image:`data:image/png;base64,${imagePng.toString('base64')}`}]
  x.doc.nodes[image.id]=image; x.b.children.push(image.id)
  return {...x,image}
}
it('full default design context returns source bytes and CPU screenshot for a layer on the inactive page',async()=>{
  const x=embeddedDoc(), f=await connect(x,'figma',undefined,true)
  const before=f.editor.authoredDocument
  const wire=await f.call('get_design_context',{fileKey:f.fileKey,nodeId:f.id(x.b.id)})
  expect(wire.isError,JSON.stringify(wire.structuredContent.error)).toBe(false)
  const data=wire.structuredContent.result
  expect(data.screenshotError).toBeUndefined()
  expect(data.screenshot).toMatchObject({mimeType:'image/png',width:160,height:120})
  expect(data.assets).toHaveLength(1)
  expect(data.assets[0].nodeId).toBe(f.id(x.image.id))
  const get=async(url:string)=>{
    expect(new URL(url).origin).toBe(new URL(f.url).origin)
    expect((await fetch(url)).status).toBe(401)
    const allowed=await fetch(url,{headers:{authorization:`Bearer ${f.token}`}})
    expect(allowed.status).toBe(200)
    return Buffer.from(await allowed.arrayBuffer())
  }
  expect(await get(data.assets[0].url)).toEqual(imagePng)
  const actual=await get(data.screenshot.url)
  const inline=wire.content.find((part:Json)=>part.type==='image')
  expect(inline.mimeType).toBe('image/png')
  expect(Buffer.from(inline.data,'base64')).toEqual(actual)
  expect(actual.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a')
  expect([actual.readUInt32BE(16),actual.readUInt32BE(20)]).toEqual([160,120])
  for(const method of ['preview.capture','raster.sourceAssets']){
    const call=f.operations.find(item=>item.method===method)
    expect(call?.params.pageId).toBe(x.beta.id)
    expect(call?.expectedRevision).toBe(f.editor.state.version)
  }
  expect(f.editor.state.page).toBe(x.alpha.id)
  expect(f.editor.authoredDocument).toBe(before)
  announce('inactive-image-and-preview',{sourceMatches:true,previewWidth:160,previewHeight:120,protected401:2,focusPreserved:true})
})

it('native image scope stays document/session/operation fenced, with page omission unchanged',async()=>{
  const x=embeddedDoc(), f=await connect(x,'native')
  const doc=await f.call('design_document_get',{})
  const {documentId,session,revision}=doc.structuredContent
  const args=(pageId?:string, overrides:Json={})=>({
    documentId,session,expectedRevision:revision,...overrides,
    params:{nodeIds:[x.image.id],...(pageId?{pageId}:{})},
  })
  const tool='design_raster_sourceAssets'
  const absent=await f.call(tool,args())
  expect(absent.structuredContent.error.code).toBe('invalid_params')
  const approved=await f.call(tool,args(x.beta.id))
  expect(approved.isError).toBe(false)
  expect(approved.structuredContent.result.assets).toHaveLength(1)
  expect(approved.structuredContent.result.pageId).toBe(x.beta.id)
  for(const [page,overrides,code] of [
    [x.alpha.id,{},'invalid_params'],
    ['page-not-in-this-document',{},'invalid_params'],
    [x.beta.id,{documentId:'ignored-other-document'},'document_mismatch'],
    [x.beta.id,{session:session+1},'session_mismatch'],
    [x.beta.id,{expectedRevision:revision+1},'stale_revision'],
  ] as const){
    const count=f.operations.length
    const denied=await f.call(tool,args(page,overrides))
    expect(denied.isError).toBe(true)
    if (code==='document_mismatch'||code==='session_mismatch') {
      // #7560 checks a pinned MCP target before calling the editor.
      // The editor itself still identifies which part of the target failed.
      expect(denied.structuredContent.error.code).toBe('target_mismatch')
      expect(f.operations).toHaveLength(count)
      const direct=await f.api.execute({method:'raster.sourceAssets',...args(page,overrides)})
      expect(direct).toMatchObject({ok:false,error:{code}})
    } else expect(denied.structuredContent.error.code).toBe(code)
    expect(denied.structuredContent.result).toBeUndefined()
  }
  const narrow=createEditorDesignAutomation(f.editor,{grants:[{
    resource:{documentId,session},operations:['document.get'],access:'read',
  }]})
  try{
    expect(narrow.capabilities().methods.map(m=>m.name)).not.toContain('raster.sourceAssets')
    const denied=narrow.execute({method:'raster.sourceAssets',...args(x.beta.id)})
    expect(denied).toMatchObject({ok:false,error:{code:'permission_denied'}})
    expect(denied).not.toHaveProperty('result')
  }finally{narrow.dispose()}
  expect(f.editor.switchPage(x.beta.id)).toBe(true)
  const omittedOnOwner=await f.call(tool,args())
  expect(omittedOnOwner.isError).toBe(false)
  expect(omittedOnOwner.structuredContent.result.pageId).toBe(x.beta.id)
  announce('native-asset-fences',{wrongPage:true,unknownPage:true,wrongDocument:true,wrongSession:true,stale:true,missingGrant:true,omissionKeepsActivePage:true})
})

it('same-page design context does not require the optional native asset argument on older advertised schemas',async()=>{
  const x=embeddedDoc(), f=await connect(x,'figma',async req=>{
    if(req.method==='raster.sourceAssets') expect(req.params).not.toHaveProperty('pageId')
  },false,true)
  expect(f.editor.switchPage(x.beta.id)).toBe(true)
  const result=await f.context(f.id(x.b.id))
  expect(result.isError).toBe(false)
  expect(result.structuredContent.result.assets).toHaveLength(1)
  const url=result.structuredContent.result.assets[0].url
  expect(new URL(url).origin).toBe(new URL(f.url).origin)
  const read=await fetch(url,{headers:{authorization:`Bearer ${f.token}`}})
  expect(read.status).toBe(200)
  expect(Buffer.from(await read.arrayBuffer())).toEqual(imagePng)
  expect(f.editor.state.page).toBe(x.beta.id)
  announce('legacy-advertised-same-page',{ownerUnchanged:true,pageIdOptional:true,exactImage:true})
})

it('screenshots and mixed PNG/SVG downloads follow each layer owner without switching pages', async () => {
  const x = embeddedDoc()
  const f = await connect(x, 'figma', undefined, true)
  const before = f.editor.authoredDocument
  const revision = f.editor.state.version
  const ids = [f.id(x.b.id), f.id(x.a.id)]
  const get = async (url: string) => {
    expect(new URL(url).origin).toBe(new URL(f.url).origin)
    const response = await fetch(url, { headers: { authorization: `Bearer ${f.token}` } })
    expect(response.status).toBe(200)
    return Buffer.from(await response.arrayBuffer())
  }
  const shot = await f.call('get_screenshot', { fileKey: f.fileKey, nodeId: ids[0], contentsOnly: true })
  expect(shot.isError, JSON.stringify(shot.structuredContent.error)).toBe(false)
  const reference = await get(shot.structuredContent.result.url)
  expect([reference.readUInt32BE(16), reference.readUInt32BE(20)]).toEqual([160, 120])
  for (const defaultFormat of ['png', 'svg']) {
    const start = f.operations.length
    const wire = await f.call('download_assets', {
      fileKey: f.fileKey, nodeId: ids.join(','), defaultFormat, defaultScale: 1,
    })
    expect(wire.isError, JSON.stringify(wire.structuredContent.error)).toBe(false)
    const result = wire.structuredContent.result
    expect(result.exports.map((item: Json) => item.nodeId)).toEqual(ids)
    const requests = f.operations.slice(start)
    for (const method of [defaultFormat === 'png' ? 'preview.capture' : 'vector.export', 'raster.sourceAssets']) {
      const calls = requests.filter(item => item.method === method)
      expect(calls.slice(0, 2).map(item => item.params.pageId)).toEqual([x.beta.id, x.alpha.id])
      expect(calls.every(item => item.expectedRevision === revision)).toBe(true)
    }
    expect(await get(result.rawImages[0].url)).toEqual(imagePng)
    const beta = await get(result.exports[0].url)
    const alpha = await get(result.exports[1].url)
    if (defaultFormat === 'png') {
      expect(beta).toEqual(reference)
      expect([alpha.readUInt32BE(16), alpha.readUInt32BE(20)]).toEqual([120, 100])
    } else {
      expect(beta.toString()).toContain('<svg')
      expect(alpha.toString()).toContain('<svg')
      expect(beta.equals(alpha)).toBe(false)
    }
    expect(f.editor.authoredDocument).toBe(before)
    expect(f.editor.state.page).toBe(x.alpha.id)
    expect(f.editor.state.version).toBe(revision)
  }
})
