import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { crc32, deflateSync } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import type { KernelOptions } from '../kernel/client'
import { attachDesktopAutomation, type DesktopAutomationRequest, type DesktopAutomationTransport } from './bridge'
import type { AutomationRequest } from './types'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import { createEditorDesignAutomation } from './index'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
// @ts-expect-error Local MCP implementation uses native JavaScript.
import { FigmaFacade, fileKeyForDocument, spokenNodeId } from '../../../design-mcp/src/figma-facade.mjs'
// @ts-expect-error Local MCP implementation uses native JavaScript.
import { startLoopbackFigmaMcp } from '../../../design-mcp/src/figma-http.mjs'

// Product CPU WASM renderer via the in-process worker transport used by the repo screenshot suite.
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

type Json = Record<string, any>
const signature = Buffer.from('89504e470d0a1a0a','hex')
function png(index:number) {
  function chunk(kind:string, bytes:Buffer) {
    const name=Buffer.from(kind), length=Buffer.alloc(4), crc=Buffer.alloc(4)
    length.writeUInt32BE(bytes.length); crc.writeUInt32BE(crc32(Buffer.concat([name,bytes])))
    return Buffer.concat([length,name,bytes,crc])
  }
  const ihdr=Buffer.alloc(13)
  ihdr.writeUInt32BE(2); ihdr.writeUInt32BE(2,4); ihdr[8]=8; ihdr[9]=6
  const px=[15+index*10,240-index*10,55+index*7,255]
  return Buffer.concat([signature,chunk('IHDR',ihdr),
    chunk('IDAT',deflateSync(Buffer.from([0,...px,...px,0,...px,...px]))),chunk('IEND',Buffer.alloc(0))])
}
const rows=[{label:'empty asset scope',slots:0,unique:0},{label:'20 unique', slots:20,unique:20},{label:'21 unique',slots:21,unique:21},{label:'21 slots one source',slots:21,unique:1}]
it.each(rows)('probes $label against the actual MCP facade and its protected asset URLs',async ({label,slots,unique})=>{
  const doc=blank('Image count boundary')
  const root=node('frame',0,0,96,84); root.name='Asset grid'
  doc.nodes[root.id]=root; doc.pages[0].children=[root.id]
  const pixels=new Map<string,Buffer>()
  for(let i=0;i<slots;i++){
    const tile=node('rectangle',i%6*16,Math.floor(i/6)*16,14,14)
    tile.name=`Tile-${String(i+1).padStart(2,'0')}`
    const bytes=png(unique===1?0:i)
    tile.fills=[{...paint('#ffffff'),kind:'image',image:`data:image/png;base64,${bytes.toString('base64')}`,fit:'stretch'}]
    doc.nodes[tile.id]=tile; root.children.push(tile.id)
    pixels.set(spokenNodeId(tile.id,doc.pages),bytes)
  }
  expect(new Set([...pixels.values()].map(b=>b.toString('hex'))).size).toBe(unique)
  const editor=new Editor(doc), api=createEditorDesignAutomation(editor), token='7c'.repeat(16)
  const before=editor.authoredDocument
  const calls:string[]=[]
  installWorker()
  let receive!: (value:DesktopAutomationRequest)=>void, sequence=0
  const inFlight=new Map<string,{resolve:(x:Json)=>void,reject:(x:Error)=>void}>()
  const bridge={
    register:async()=>{}, recordEdit:async()=>({accepted:true}),
    respond:async (r:Json)=>{
      const pending=inFlight.get(r.requestId)
      inFlight.delete(r.requestId)
      if(r.error) pending?.reject(Object.assign(new Error(r.error.message),{code:r.error.code}))
      else pending?.resolve(r.result)
    },
    onRequest:(fn:typeof receive)=>{receive=fn;return()=>{}},
    onCancel:()=>()=>{},
  } as unknown as DesktopAutomationTransport
  const detach=attachDesktopAutomation(editor,bridge,{api})
  const dispatch=(kind:'capabilities'|'execute',request?:AutomationRequest)=>new Promise<Json>((resolve,reject)=>{
    const requestId=`probe-${++sequence}`
    inFlight.set(requestId,{resolve,reject})
    if(request) calls.push(request.method)
    receive({requestId,kind,scope:'read',sessionId:'test-loopback-read',documentId:doc.id,session:editor.sessionGeneration,deadline:Date.now()+15000,request})
  })
  try {
    const capabilities=(await dispatch('capabilities')).capabilities
    expect(capabilities.methods.some((m:Json)=>m.name==='preview.capture')).toBe(true)
    const operation=new OperationBackend({capabilities,scope:'read',execute:request=>dispatch('execute',request)})
    const backend=new FigmaFacade({execute:operation.execute,methods:[...operation.methods.values()],scope:'read',target:{documentId:doc.id,session:editor.sessionGeneration}})
    const http=await startLoopbackFigmaMcp({backend,host:'127.0.0.1',port:0,token})
    try {
      const headers:Record<string,string>={authorization:`Bearer ${token}`,accept:'application/json, text/event-stream','content-type':'application/json'}
      const rpc=async(method:string,id?:number,params?:Json)=>fetch(http.url,{method:'POST',headers,
        body:JSON.stringify({jsonrpc:'2.0',...(id===undefined?{}:{id}),method,...(params?{params}:{})})})
      const init=await rpc('initialize',1,{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'context-image-boundary',version:'1'}})
      expect(init.status).toBe(200)
      headers['mcp-session-id']=init.headers.get('mcp-session-id')??''
      headers['mcp-protocol-version']=(await init.json()).result.protocolVersion
      expect(headers['mcp-session-id']).not.toBe('')
      expect((await rpc('notifications/initialized')).status).toBe(202)
      const list=await rpc('tools/list',2)
      expect((await list.json()).result.tools.some((t:Json)=>t.name==='get_design_context'&&t.annotations.readOnlyHint)).toBe(true)
      const fileKey=fileKeyForDocument(doc.id), nodeId=spokenNodeId(root.id,doc.pages)
      const resp=await rpc('tools/call',3,{name:'get_design_context',arguments:{fileKey,nodeId}})
      expect(resp.status).toBe(200)
      const msg=await resp.json()
      expect(msg.error).toBeUndefined()
      const wire=msg.result, data=wire.structuredContent.result??{}, text=wire.content[0].text as string
      const assets=(data.assets??[]) as Json[]
      let checkedAssets=0, deniedReads=0
      async function readProtected(url:string) {
        expect(new URL(url).origin).toBe(new URL(http.url).origin)
        expect(new URL(url).pathname.startsWith('/assets/')).toBe(true)
        expect((await fetch(url)).status).toBe(401); deniedReads++
        const fetched=await fetch(url,{headers:{authorization:headers.authorization}})
        expect(fetched.status).toBe(200)
        expect(fetched.headers.get('content-type')).toMatch(/^image\/png/)
        return Buffer.from(await fetched.arrayBuffer())
      }
      for(const asset of assets){
        expect(asset.source).toBe('embedded')
        const expected=pixels.get(asset.nodeId)
        expect(expected).toBeDefined()
        expect(await readProtected(asset.url)).toEqual(expected)
        expect(data.downloadUrls[asset.constName]).toBe(asset.url)
        expect(text).toContain(asset.constName)
        checkedAssets++
      }
      let screenshot:Json|null=null
      if(data.screenshot?.url){
        const shot=await readProtected(data.screenshot.url)
        expect(shot.subarray(0,8)).toEqual(signature)
        const width=shot.readUInt32BE(16),height=shot.readUInt32BE(20)
        expect([width,height]).toEqual([data.screenshot.width,data.screenshot.height])
        const image=wire.content.find((part:Json)=>part.type==='image')
        if(image) expect(Buffer.from(image.data,'base64')).toEqual(shot)
        screenshot={width,height,mcpImage:!!image,bytes:shot.length}
      }
      const unmapped=(data.unmapped??[]) as Json[]
      const missingFills=unmapped.filter(entry=>String(entry.field).startsWith('fills['))
      const warnings=(data.warnings??[]) as Json[]
      const mainMissingSignal=/unmapped|truncat|omit|omission|missing|partial|skipp|unsupported/i.test(text)
      const rawCalls=calls.filter(name=>name==='raster.sourceAssets').length
      const screenshotCalls=calls.filter(name=>name==='preview.capture').length
      expect(screenshotCalls).toBe(1)
      expect(wire.isError,JSON.stringify(wire.structuredContent.error)).toBe(false)
      expect(data.sparse).toBe(false)
      expect(data.truncated).toBe(false)
      expect(screenshot).toMatchObject({width:96,height:84,mcpImage:true})
      expect(checkedAssets).toBe(unique>20?0:unique)
      expect(missingFills.length).toBe(unique>20?slots:0)
      const omission=data.embeddedImageOmission
      if(unique>20){
        expect(omission).toEqual({reason:'distinct_embedded_image_limit',omittedCount:21,limit:20,
          recovery:{outlineTool:'get_metadata',detailTool:'get_design_context',scope:'smaller_node'}})
        expect(text).toContain('Embedded images omitted: 21 distinct sources exceed the per-call limit of 20.')
        expect(text).toContain('Use get_metadata to find child node IDs, then call get_design_context')
      } else {
        expect(omission).toBeUndefined()
        expect(mainMissingSignal).toBe(false)
      }
      const imgTags=(text.match(/<img\b/g)??[]).length
      const totalTiles=Array.from({length:slots},(_,i)=>`Tile-${String(i+1).padStart(2,'0')}`).filter(name=>text.includes(name)).length
      // Use the advertised existing outline + detail tools; each detail
      // request stays within the same read grant and below the same cap.
      let recovered=0
      if(unique>20) {
        const outlined=await rpc('tools/call',4,{name:omission.recovery.outlineTool,arguments:{fileKey,nodeId}})
        const outline=(await outlined.json()).result
        expect(outline.isError).toBe(false)
        const knownChildIds=new Set<string>(outline.structuredContent.result.nodes.map((n:Json)=>n.id))
        for(const [childId, bytes] of pixels){
          expect(knownChildIds.has(childId)).toBe(true)
          const response=await rpc('tools/call',5+recovered,{name:omission.recovery.detailTool,
            arguments:{fileKey,nodeId:childId,excludeScreenshot:true}})
          const detail=(await response.json()).result
          expect(detail.isError).toBe(false)
          const value=detail.structuredContent.result
          expect(value.embeddedImageOmission).toBeUndefined()
          expect(value.screenshot).toBeUndefined()
          expect(value.assets).toHaveLength(1)
          expect(value.assets[0].nodeId).toBe(childId)
          expect(await readProtected(value.assets[0].url)).toEqual(bytes)
          recovered++
        }
      }
      expect(recovered).toBe(unique>20?21:0)
      const refused=await rpc('tools/call',30,{name:'get_design_context',arguments:{fileKey:'a'.repeat(32),nodeId}})
      expect((await refused.json()).result.structuredContent.error.code).toBe('file_key_mismatch')
      const bad=await rpc('tools/call',31,{name:'get_design_context',arguments:{fileKey,nodeId:''}})
      expect((await bad.json()).result.structuredContent.error.code).toBe('invalid_params')
      expect(editor.authoredDocument).toBe(before)
      console.log('FIGMA_IMAGE_BOUNDARY '+JSON.stringify({label,slots,unique,isError:wire.isError,ok:wire.structuredContent.ok,
        sparse:data.sparse??null,truncated:data.truncated??null,returnedImages:assets.length,checkedAssets,deniedReads,rawCalls,screenshotCalls,
        imgTags,totalTiles,mainMissingSignal,missingFills:missingFills.length,warningCodes:warnings.map(w=>w.code),omission:omission??null,recovered,
        screenshot,screenshotError:data.screenshotError?.code??null,error:wire.structuredContent.error?.code??null}))
    } finally { await http.close() }
  } finally { detach(); api.dispose(); editor.dispose() }
})
