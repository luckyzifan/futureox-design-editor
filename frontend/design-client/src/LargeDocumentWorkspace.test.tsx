import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
// Shared Editor/WASM and storage routing; native I/O and GPU are test doubles.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LargeDocumentWorkspace, type SourceWorkspace } from './LargeDocumentWorkspace'
import { SourceDocumentStatus } from './SourceDocumentStatus'
import { Editor } from './engine'
import { blank, node } from './model'
import type { LargeDocumentBridge } from './desktop'
import * as preparation from './prepared-document'
import { hasPendingEdits, registerPendingEdit, pendingEditsChanged } from './pending-edits'
const binding=vi.hoisted(()=>({editor:null as Editor|null,source:null as SourceWorkspace|null}))
const bootstrap=await vi.hoisted(async()=>{
 // @ts-expect-error jsdom runtime dependency
 const {JSDOM}=await import('jsdom');const dom=new JSDOM('<html><body></body></html>')
 for(const key of ['window','document','navigator'])vi.stubGlobal(key,key==='window'?dom.window:dom.window[key])
 return dom
})
bootstrap.window.close()
// Storage adapter tests use a tiny workbench boundary; actual App/Canvas GUI
// acceptance is separate. No FD/local-workspace saver participates here.
function workbench(source:SourceWorkspace){
 binding.editor=source.editor
 binding.source=source
 return <div>{source.navigation}<button onClick={()=>void source.save()}>保存修改</button><button onClick={()=>void source.exportFile()}>导出完整文件…</button><button onClick={()=>void source.leave()}>返回设计</button>
  <div className="source-workspace-canvas" inert={source.locked||undefined}>{source.ready&&<div aria-label="Shared canvas boundary"/>}</div>
  <div className="source-workspace-status">{source.error?<p role="alert">{source.error}</p>:source.notice}</div></div>
}
let dom:any,root:Root,parent:Editor
beforeEach(()=>{
 dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://design.invalid'})
 for(const key of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','Element','Node','Event','MouseEvent','KeyboardEvent','localStorage'])vi.stubGlobal(key,key==='window'?dom.window:dom.window[key])
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);dom.window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}})
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{})
 parent=new Editor(blank('Original design'));root=createRoot(document.getElementById('root')!)
})
afterEach(async()=>{await act(async()=>root.unmount());parent.dispose();dom.window.close();vi.restoreAllMocks();vi.unstubAllGlobals();binding.editor=null;binding.source=null})
const button=(label:string)=>[...document.querySelectorAll<HTMLButtonElement>('button')].find(b=>(b.textContent===label||b.getAttribute('aria-label')===label)&&!b.disabled)!
test('native-capable Sketch entry lists every material in one canvas before any local edit scope is requested',async()=>{
 const doc=blank('Material'),layer=node('rectangle',0,0,140,140);doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',expandedBytes:831806447,maxExpandedBytes:2**42,indexedObjects:124447,dirty:false,undoCount:0,redoCount:0}
 const scene=vi.fn(async()=>({status:'ok',json:JSON.stringify(doc),warnings:[],nodes:1,bytes:2048}))
 const canvasLayout=vi.fn(async({offset=0}:{offset?:number})=>({status:'ok',items:Array.from({length:Math.min(200,306-offset)},(_,i)=>({key:`1:${offset+i+1}`,id:offset+i===0?layer.id:`material-${offset+i}`,name:`素材 ${offset+i}`,kind:'frame',pageId:'p',pageName:'浅色',source:{x:0,y:0,width:140,height:140},placed:{x:(offset+i)*268,y:0,width:140,height:140},bytes:2048})),offset,total:306,hasMore:offset+200<306,boundsAreLayoutHints:true,bounds:{x:0,y:0,width:82000,height:300}}))
 const bridge={open:async()=>({status:'ok',...status}),canvasSnapshot:async()=>({status:'ok',owner:status.owner,revision:0,token:'native-source',bytes:573894001,nodes:124447,roots:306,pageId:doc.pages[0].id,stageId:'stage',bounds:{x:0,y:0,width:82000,height:300},warnings:[],rasterProfile:'figma',colorManaged:true}),canvasLayout,scene,children:async()=>({status:'ok',items:[],total:0,hasMore:false})}as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(canvasLayout.mock.calls.map(([request])=>request.offset)).toEqual([0,200])
 expect(scene).not.toHaveBeenCalled();expect(binding.source!.nativeCanvas!.snapshot.roots).toBe(306)
 expect(document.querySelectorAll('[aria-label="全部素材"] [role="listitem"]')).toHaveLength(306)
 const mutation=vi.fn();await act(async()=>{binding.editor!.change('unexpected',mutation)})
 expect(mutation).not.toHaveBeenCalled();expect(Object.keys(binding.editor!.authoredDocument.nodes)).toHaveLength(0)
 await act(async()=>binding.source!.nativeCanvas!.openPoint({x:70,y:70}))
 expect(scene).toHaveBeenCalledOnce();expect(binding.source!.nativeCanvas).toBeUndefined()
 await act(async()=>binding.editor!.updateProperties([layer.id],n=>{n.width=180}))
 expect(binding.editor!.authoredDocument.nodes[layer.id].width).toBe(180)
 expect(document.body.textContent).not.toContain('返回完整画板')
 expect(document.body.textContent).not.toContain('精修完整画板')
 expect(document.querySelector('[data-source-page-id="p"]')?.getAttribute('aria-current')).toBe('page')
})
test('page uses shared main canvas, sends changed nodes and exports through the source owner',async()=>{
 const doc=blank('Page'),layer=node('rectangle',0,0,140,140);doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 const original=JSON.stringify(parent.authoredDocument)
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',expandedBytes:831806447,maxExpandedBytes:4294967296,indexedObjects:124399,dirty:false,undoCount:0,redoCount:0}
 const sceneCommit=vi.fn(async(_request:{json:string;key:string})=>({status:'ok',...status,revision:1,dirty:true,undoCount:1,key:'1:0'})),exported=vi.fn(async()=>({status:'ok',...status,revision:1,exported:true,displayName:'complete.sketch'}))
 const scene=vi.fn(async({key}:{key:string})=>({status:'ok',json:key==='2:0'?'{}':JSON.stringify(doc),warnings:[],nodes:1,bytes:2048}))
 const bridge={open:async()=>({status:'ok',...status}),children:async()=>({status:'ok',items:[{key:'1:0',id:doc.pages[0].id,name:'Full page',kind:'page',bytes:699402701,part:'page.json',hasChildren:true},{key:'2:0',id:'unadmitted',name:'Unadmitted page',kind:'page',bytes:100,part:'other.json',hasChildren:false}],total:2,hasMore:false}),scene,sceneCommit,export:exported} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(document.querySelector('[role=dialog]')).toBeNull()
 expect(document.querySelector('[aria-label="Shared canvas boundary"]')).not.toBeNull()
 await act(async()=>binding.editor!.updateProperties([layer.id],n=>{n.width=180}))
 await act(async()=>button('保存修改').click())
 expect(sceneCommit).toHaveBeenCalledTimes(1)
 const payload=sceneCommit.mock.calls[0][0]
 expect(Object.keys(JSON.parse(payload.json))).toEqual([layer.id]);expect(JSON.parse(payload.json)[layer.id].patch).toEqual({width:180});expect(payload.key).toBe('1:0')
 await act(async()=>button('导出完整文件…').click())
 expect(exported).toHaveBeenCalledWith({owner:status.owner,expectedRevision:1})
 await act(async()=>button('页面 / 画板').click())
 await act(async()=>button('载入页面 Unadmitted page').click())
 expect(scene.mock.calls.map(([request])=>request.key)).toEqual(['1:0','2:0','1:0'])
 expect(binding.editor!.authoredDocument.nodes[layer.id].width).toBe(180)
 await act(async()=>binding.editor!.updateProperties([layer.id],n=>{n.width=190}))
 await act(async()=>button('保存修改').click())
 expect(sceneCommit.mock.calls.at(-1)![0].key).toBe('1:0')
 expect(JSON.parse(sceneCommit.mock.calls.at(-1)![0].json)[layer.id].patch).toEqual({width:190})
 expect(JSON.stringify(parent.authoredDocument)).toBe(original)
})

test('pending source navigation removes stale clickable rows until the matching reply arrives',async()=>{
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',expandedBytes:100,maxExpandedBytes:4294967296,indexedObjects:2,dirty:false,undoCount:0,redoCount:0}
 const first={key:'1:0',id:'first',name:'First',kind:'group',bytes:100,part:'page.json',hasChildren:true}
 let reply!:(value:unknown)=>void
 const children=vi.fn(async({key}:{key?:string})=>key?new Promise(resolve=>{reply=resolve}):{status:'ok',items:[first],total:1,hasMore:false})
 const bridge={open:async()=>({status:'ok',...status}),children}as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(document.querySelector('[data-source-key="1:0"]')).not.toBeNull()
 await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="展开 First"]')!.click())
 expect(document.querySelector('[data-source-key="1:0"]')).toBeNull()
 await act(async()=>reply({status:'ok',items:[{...first,key:'1:1',id:'second',name:'Second',hasChildren:false}],total:1,hasMore:false}))
 expect(document.querySelector('[data-source-key="1:1"]')).not.toBeNull()
 expect(document.querySelector('[data-source-key="1:0"]')).toBeNull()
})

test('loading keeps the old canvas interactive and a late source cannot overwrite a new edit',async()=>{
 const doc=blank('Loaded'),layer=node('rectangle',0,0,100,100);doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 const next=blank('Slow source'),other=node('rectangle',0,0,20,20);next.nodes[other.id]=other;next.pages[0].children=[other.id]
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',expandedBytes:100,maxExpandedBytes:4294967296,indexedObjects:2,dirty:false,undoCount:0,redoCount:0}
 let release!:(value:unknown)=>void
 const scene=vi.fn(async({key}:{key:string})=>key==='1:1'?new Promise(resolve=>{release=resolve}):{status:'ok',json:JSON.stringify(doc),warnings:[],nodes:1,bytes:100})
 const row=(key:string,name:string)=>({key,id:key,name,kind:'page',bytes:100,part:'p',hasChildren:false})
 const bridge={open:async()=>({status:'ok',...status}),children:async()=>({status:'ok',items:[row('1:0','Loaded'),row('1:1','Slow')],total:2,hasMore:false}),scene,cancel:async()=>({status:'ok'})}as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 await act(async()=>button('页面 / 画板').click());await act(async()=>button('载入页面 Slow').click())
 expect(document.querySelector('.source-workspace-canvas')!.hasAttribute('inert')).toBe(false)
 await act(async()=>binding.editor!.updateProperties([layer.id],n=>{n.width=120}))
 await act(async()=>release({status:'ok',json:JSON.stringify(next),warnings:[],nodes:1,bytes:100}))
 expect(binding.editor!.authoredDocument.nodes[layer.id].width).toBe(120)
 expect(binding.editor!.authoredDocument.nodes[other.id]).toBeUndefined()
 expect(document.querySelector('.source-workspace-status')!.textContent).toContain('当前画布已保留')
 expect(scene.mock.calls.map(([r])=>r.key)).toEqual(['1:0','1:1','1:0'])
})

function sourceFixture(){
 const doc=blank('Page'),layer=node('rectangle',0,0,140,140);doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 let live={owner:{documentId:'source',sessionEpoch:1},revision:1,name:'source.sketch',format:'sketch',expandedBytes:100,maxExpandedBytes:4294967296,indexedObjects:4,dirty:true,undoCount:1,redoCount:0}
 const parentRow={key:'1:3',id:'parent',name:'Source parent',kind:'document',bytes:100,part:'page.json',hasChildren:true}
 const pageRow={...parentRow,key:'1:4',id:doc.pages[0].id,name:'Full page',kind:'page',hasChildren:false}
 const otherRow={...pageRow,key:'1:6',id:'other',name:'Other page'}
 const children=vi.fn(async({key}:{key?:string})=>({status:'ok',items:key?[pageRow,otherRow]:[parentRow],total:key?2:1,hasMore:false}))
 const scene=vi.fn(async(_value:{key:string;expectedRevision:number})=>({status:'ok',json:JSON.stringify(doc),warnings:[],nodes:1,bytes:2048}))
 const sceneCommit=vi.fn(async(_value:{key:string;expectedRevision:number;json:string})=>({status:'ok',...live,revision:++live.revision,key:'1:9'}))
 const close=vi.fn(async()=>({status:'ok'}))
 const bridge={open:async()=>({status:'ok',...live}),children,scene,sceneCommit,close,
  undo:async()=>({status:'ok',...live,revision:++live.revision,redoCount:++live.redoCount}),redo:async()=>({status:'ok',...live,revision:++live.revision,redoCount:--live.redoCount})} as unknown as LargeDocumentBridge
 return {bridge,children,scene,sceneCommit,close,doc,layer,get live(){return live}}
}
async function loadFixture(f:ReturnType<typeof sourceFixture>,onExit=()=>{}){
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={f.bridge} parentEditor={parent} onExit={onExit} onWindowClose={async()=>{}}/>))
 await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="展开 Source parent"]')!.click())
 await act(async()=>button('载入页面 Full page').click())
 return binding.editor!
}

test('source edits and undo are saved automatically without a save button or export', async () => {
 const f=sourceFixture(), editor=await loadFixture(f)
 vi.useFakeTimers()
 try {
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.width=180}))
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(f.sceneCommit).toHaveBeenCalledTimes(1)
  expect(JSON.parse(f.sceneCommit.mock.calls[0][0].json)[f.layer.id].patch.width).toBe(180)
  expect(binding.source!.dirty).toBe(false)
  await act(async()=>editor.undo())
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(f.sceneCommit).toHaveBeenCalledTimes(2)
  expect(JSON.parse(f.sceneCommit.mock.calls[1][0].json)[f.layer.id].patch.width).toBe(f.layer.width)
  expect(binding.source!.dirty).toBe(false)
 } finally { vi.useRealTimers() }
})

test('source prototype controls autosave interactions and scroll behavior in the same scene transaction',async()=>{
 const f=sourceFixture(), target=node('frame',300,0,320,480)
 f.doc.schemaVersion=41
 f.doc.nodes[target.id]=target
 f.doc.pages[0].children.push(target.id)
 const editor=await loadFixture(f)
 const [{setSketchNavigation},{setSketchVisibility},{assignFixedToViewport}]=await Promise.all([
  import('./sketch-prototype-actions'),import('./sketch-visibility'),import('./prototype'),
 ])
 vi.useFakeTimers()
 try {
  await act(async()=>{editor.select([f.layer.id]);editor.change('编辑原型交互',draft=>{
   setSketchNavigation(draft,[f.layer.id],target.id)
   setSketchVisibility(draft,f.layer.id,{mode:'hide',trigger:'hover'})
   assignFixedToViewport(draft.nodes[f.layer.id],true)
  })})
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS+50))
  expect(f.sceneCommit).toHaveBeenCalledTimes(1)
  const wire=JSON.parse(f.sceneCommit.mock.calls[0][0].json)
  expect(wire.nodes[f.layer.id].patch.fixedToViewport).toBe(true)
  expect(wire.prototypeInteractions[f.layer.id]).toEqual(expect.arrayContaining([
   expect.objectContaining({trigger:'click',actions:expect.arrayContaining([
    expect.objectContaining({kind:'navigate',target:target.id}),
   ])}),
   expect.objectContaining({trigger:'while-hovering',actions:[expect.objectContaining({kind:'set-visibility',value:'hide'})]}),
  ]))
  expect(binding.source!.dirty).toBe(false)
 } finally { vi.useRealTimers() }
})

test('a source edit arriving during autosave follows the acknowledged revision in a second automatic commit',async()=>{
 const f=sourceFixture(),editor=await loadFixture(f)
 let finish!:(value:any)=>void
 f.sceneCommit.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
 vi.useFakeTimers()
 try {
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.width=180}))
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(f.sceneCommit).toHaveBeenCalledOnce()
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.width=210}))
  await act(async()=>finish({status:'ok',...f.live,revision:++f.live.revision,key:'1:9'}))
  expect(binding.source!.dirty).toBe(true)
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(f.sceneCommit).toHaveBeenCalledTimes(2)
  const next=f.sceneCommit.mock.calls[1][0]
  expect(next.expectedRevision).toBe(2)
  expect(next.key).toBe('1:9')
  expect(JSON.parse(next.json)[f.layer.id].patch.width).toBe(210)
  expect(binding.source!.dirty).toBe(false)
  expect(binding.source!.error).toBe('')
 } finally { vi.useRealTimers() }
})

test('source autosave waits for a draft to end without committing the input itself',async()=>{
 const f=sourceFixture(),editor=await loadFixture(f),commit=vi.fn(()=>false)
 let pending=true
 const off=registerPendingEdit(editor,{dirty:()=>pending,commit})
 vi.useFakeTimers()
 try {
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.width=180}))
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(f.sceneCommit).not.toHaveBeenCalled();expect(commit).not.toHaveBeenCalled()
  await act(async()=>{pending=false;pendingEditsChanged(editor)})
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(f.sceneCommit).toHaveBeenCalledOnce()
  expect(binding.source!.dirty).toBe(false)
 } finally { off();vi.useRealTimers() }
})

test('leaving while source autosave is writing waits for its receipt and preserves the newest edit',async()=>{
 const f=sourceFixture(),exit=vi.fn(),editor=await loadFixture(f,exit)
 let finish!:(value:any)=>void
 f.sceneCommit.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
 vi.useFakeTimers()
 try {
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.width=180}))
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.width=210}))
  let leaving!:Promise<void>
  await act(async()=>{leaving=binding.source!.leave()})
  expect(exit).not.toHaveBeenCalled();expect(f.close).not.toHaveBeenCalled()
  await act(async()=>{finish({status:'ok',...f.live,revision:++f.live.revision,key:'1:9'});await leaving})
  expect(f.sceneCommit).toHaveBeenCalledTimes(2)
  expect(f.close).toHaveBeenCalledWith({owner:f.live.owner,expectedRevision:3})
  expect(exit).toHaveBeenCalledOnce()
 } finally { vi.useRealTimers() }
})

test('correcting a rejected source edit resumes autosave without a manual save or dismissal',async()=>{
 const f=sourceFixture(),editor=await loadFixture(f)
 f.sceneCommit.mockRejectedValueOnce(Error('Sketch cannot preserve this edited geometry'))
 vi.useFakeTimers()
 try {
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.width=180}))
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(binding.source!.dirty).toBe(true)
  expect(binding.source!.error).toContain('edited geometry')
  await act(async()=>vi.advanceTimersByTimeAsync(5000))
  expect(f.sceneCommit).toHaveBeenCalledOnce()
  await act(async()=>editor.undo())
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(binding.source!.error).toBe('')
  await act(async()=>editor.updateProperties([f.layer.id],n=>{n.transform[4]+=1}))
  await act(async()=>vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50))
  expect(f.sceneCommit).toHaveBeenCalledTimes(2)
  expect(binding.source!.dirty).toBe(false)
 } finally {vi.useRealTimers()}
})

test('a late source-history reply cannot discard edits made after the clean snapshot',async()=>{
 const f=sourceFixture(),loaded=await loadFixture(f)
 let reply!:(value:any)=>void
 f.bridge.undo=()=>new Promise(resolve=>{reply=resolve})
 await act(async()=>button('页面 / 画板').click())
 await act(async()=>button('撤销已保存修改').click())
 await act(async()=>loaded.updateProperties([f.layer.id],node=>{node.width=190}))
 await act(async()=>reply({status:'ok',...f.live,revision:2}))
 expect(f.scene.mock.calls).toHaveLength(1)
 expect(loaded.authoredDocument.nodes[f.layer.id].width).toBe(190)
 expect(loaded.canUndo).toBe(true)
 expect(document.querySelector('[role=alert]')!.textContent).toContain('当前画布已保留')
})

test('source undo clears the previous artboard before returning to overview',async()=>{
 const f=sourceFixture(),page=f.doc.pages[0]
 const item={key:'1:4',id:page.id,name:'Full page',kind:'page',pageId:page.id,pageName:'Full page',source:{x:0,y:0,width:140,height:140},placed:{x:0,y:0,width:140,height:140},bytes:1}
 const canvasLayout=vi.fn(async()=>({status:'ok',items:[item],total:1,hasMore:false}))
 const canvasSnapshot=vi.fn(async()=>({status:'ok',owner:f.live.owner,revision:f.live.revision,token:'undo-overview',bytes:1,nodes:1,roots:1,pageId:page.id,stageId:'s',bounds:{x:0,y:0,width:140,height:140},warnings:[],rasterProfile:'analytic',colorManaged:false}))
 const editor=await loadFixture(f)
 Object.assign(f.bridge,{canvasLayout,canvasSnapshot})
 await act(async()=>button('撤销已保存修改').click())
 expect(canvasSnapshot).toHaveBeenCalled()
 expect(editor.authoredDocument.nodes[f.layer.id]).toBeUndefined()
 expect(editor.authoredDocument.pages[0].children).toEqual([])
})

test('source undo and redo invalidate active ordinals without reloading a different object',async()=>{
 const f=sourceFixture();await loadFixture(f)
 await act(async()=>button('页面 / 画板').click())
 await act(async()=>button('撤销已保存修改').click())
 expect(f.scene.mock.calls).toHaveLength(1)
 expect(f.children.mock.calls.at(-1)![0]).toMatchObject({key:undefined,expectedRevision:2})
 expect(document.querySelector('[aria-label="Shared canvas boundary"]')).toBeNull()
 await act(async()=>button('重做已保存修改').click())
 expect(f.scene.mock.calls).toHaveLength(1)
 expect(f.children.mock.calls.at(-1)![0]).toMatchObject({key:undefined,expectedRevision:3})
})

test('a save while navigating fences the clicked row and retains the remapped root receipt for the next save and close',async()=>{
 const f=sourceFixture(),onExit=vi.fn(),loaded=await loadFixture(f,onExit)
 await act(async()=>loaded.updateProperties([f.layer.id],node=>{node.width=180}))
 await act(async()=>button('页面 / 画板').click())
 await act(async()=>button('载入页面 Other page').click())
 expect(f.sceneCommit.mock.calls[0][0]).toMatchObject({key:'1:4',expectedRevision:1})
 expect(f.scene.mock.calls).toHaveLength(1)
 expect(document.querySelector('[role=alert]')!.textContent).toContain('从刷新后的列表重新选择')
 expect(loaded.authoredDocument.nodes[f.layer.id].width).toBe(180)
 await act(async()=>loaded.updateProperties([f.layer.id],node=>{node.width=190}))
 await act(async()=>button('返回设计').click())
 expect(f.sceneCommit.mock.calls[1][0]).toMatchObject({key:'1:9',expectedRevision:2})
 expect(f.close).toHaveBeenCalledWith({owner:f.live.owner,expectedRevision:3})
 expect(onExit).toHaveBeenCalledTimes(1)
})

test('failed save blocks navigation and close without dropping dirty Editor history',async()=>{
 const f=sourceFixture(),onExit=vi.fn(),loaded=await loadFixture(f,onExit)
 f.sceneCommit.mockRejectedValue(Error('Native source commit rejected'))
 await act(async()=>loaded.updateProperties([f.layer.id],node=>{node.width=180}))
 await act(async()=>button('返回设计').click())
 expect(f.close).not.toHaveBeenCalled();expect(onExit).not.toHaveBeenCalled()
 expect(loaded.authoredDocument.nodes[f.layer.id].width).toBe(180)
 expect(loaded.canUndo).toBe(true)
 expect(document.querySelector('[role=alert]')!.textContent).toContain('Native source commit rejected')
})

test('a commit receipt without a fresh root key cannot rebind or close the dirty canvas',async()=>{
 const f=sourceFixture(),onExit=vi.fn(),loaded=await loadFixture(f,onExit)
 f.sceneCommit.mockResolvedValue({status:'ok',...f.live,revision:2} as never)
 await act(async()=>loaded.updateProperties([f.layer.id],node=>{node.width=180}))
 await act(async()=>button('返回设计').click())
 expect(f.sceneCommit).toHaveBeenCalledTimes(1)
 expect(f.close).not.toHaveBeenCalled();expect(onExit).not.toHaveBeenCalled()
 expect(loaded.authoredDocument.nodes[f.layer.id].width).toBe(180)
 expect(document.querySelector('[role=alert]')!.textContent).toContain('保存回执缺少有效的源对象位置')
})

test('drawing and deleting inside a large Sketch board save across native root receipts', async () => {
 const doc=blank('Board'), board=node('frame',0,0,300,240), child=node('rectangle',20,20,40,30)
 board.children=[child.id]
 doc.nodes[board.id]=board
 doc.nodes[child.id]=child
 doc.pages[0].children=[board.id]
 const live={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'large.sketch',format:'sketch',
  expandedBytes:1082130432,maxExpandedBytes:4294967296,indexedObjects:4000,dirty:false,undoCount:0,redoCount:0}
 const item={key:'1:0',id:board.id,name:'Board',kind:'artboard',bytes:34000,part:'page.json',hasChildren:true}
 const scene=vi.fn(async()=>({status:'ok',json:JSON.stringify(doc),warnings:[],nodes:2,bytes:4000}))
 const sceneCommit=vi.fn(async (_value:{json:string;key:string;expectedRevision:number})=>{
  live.revision++
  live.dirty=true
  return {status:'ok',...live,key:live.revision===1?'1:7':'1:8'}
 })
 const bridge={open:async()=>({status:'ok',...live}),
  children:async()=>({status:'ok',items:[item],total:1,hasMore:false}),scene,sceneCommit} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(document.querySelector('[aria-label="Shared canvas boundary"]')).not.toBeNull()
 const editor=binding.editor!
 let inserted=''
 await act(async()=>{inserted=editor.add('rectangle',{x:65,y:35,width:26,height:31},board.id)})
 await act(async()=>button('保存修改').click())
 const first=sceneCommit.mock.calls[0][0]
 expect(first).toMatchObject({key:'1:0',expectedRevision:0})
 expect(JSON.parse(first.json).nodePatches[board.id]).toEqual({set:{children:[child.id,inserted]}})
 expect(JSON.parse(first.json).subtree[inserted]).toMatchObject({kind:'rectangle',width:26})
 await act(async()=>{editor.select([inserted]);editor.remove()})
 await act(async()=>button('保存修改').click())
 const second=sceneCommit.mock.calls[1][0]
 expect(second).toMatchObject({key:'1:7',expectedRevision:1})
 expect(JSON.parse(second.json).subtree[inserted]).toBeNull()
 expect(JSON.parse(second.json).nodePatches[board.id]).toEqual({set:{children:[child.id]}})
 expect(editor.authoredDocument.nodes[inserted]).toBeUndefined()
 expect(document.querySelector('[role=alert]')).toBeNull()
})

test('a paged source sends visible root order for drawing and uses the new range receipt', async () => {
 const doc=blank('Page window'), layer=node('rectangle',0,0,120,120)
 doc.nodes[layer.id]=layer
 doc.pages[0].children=[layer.id]
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',
  expandedBytes:1082130432,maxExpandedBytes:4294967296,indexedObjects:12000,dirty:false,undoCount:0,redoCount:0}
 const row={key:'1:0',id:doc.pages[0].id,name:'Page window',kind:'page',bytes:1073741824,part:'page.json',hasChildren:true}
 const sceneCommit=vi.fn(async(_value:{json:string;key:string})=>({status:'ok',...status,revision:1,key:'1:0',
  pageRange:{offset:0,end:2,totalRoots:4,nextOffset:2}}))
 const bridge={open:async()=>({status:'ok',...status}),children:async()=>({status:'ok',items:[row],total:1,hasMore:false}),
  scene:async()=>({status:'ok',json:JSON.stringify(doc),warnings:[],nodes:1,bytes:1024,
    pageRange:{offset:0,end:1,totalRoots:3,nextOffset:1}}),sceneCommit} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 const editor=binding.editor!
 let inserted=''
 await act(async()=>{inserted=editor.add('rectangle',{x:170,y:20,width:20,height:20})})
 await act(async()=>button('保存修改').click())
 expect(sceneCommit).toHaveBeenCalledOnce()
 const wire=JSON.parse(sceneCommit.mock.calls[0][0].json)
 expect(wire.pageRoots).toEqual([layer.id,inserted])
 expect(wire.subtree[inserted]).toMatchObject({kind:'rectangle'})
 expect(document.querySelector('[role=alert]')).toBeNull()
})

test('automatic board entry and sidebar refresh never overlap the source operation lane',async()=>{
 const doc=blank('Board'),layer=node('rectangle',0,0,20,20);doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:2,dirty:false,undoCount:0,redoCount:0}
 const page={key:'1:0',id:'page',name:'Page',kind:'page',bytes:100,part:'p',hasChildren:true},board={...page,key:'1:5',id:layer.id,name:'Board',kind:'artboard',hasChildren:false}
 let active=0,peak=0
 const lane=async<T,>(work:()=>T)=>{active++;peak=Math.max(active,peak);try{await new Promise(resolve=>setTimeout(resolve,2));return work()}finally{active--}}
 const children=vi.fn(async({key}:{key?:string})=>lane(()=>({status:'ok',items:[key?board:page],total:1,hasMore:false})))
 const bridge={open:async()=>({status:'ok',...status}),children,scene:async()=>lane(()=>({status:'ok',json:JSON.stringify(doc),warnings:[],nodes:1,bytes:100}))}as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 for(let i=0;i<20&&!document.querySelector('[aria-label="Shared canvas boundary"]');i++)await act(async()=>new Promise(resolve=>setTimeout(resolve,5)))
 expect(document.querySelector('[aria-label="Shared canvas boundary"]')).not.toBeNull()
 await act(async()=>new Promise(resolve=>setTimeout(resolve,10)))
 expect(peak).toBe(1);expect(document.querySelector('[role=alert]')).toBeNull()
 expect(binding.editor!.authoredDocument.nodes[layer.id]).toBeDefined()
 expect(document.querySelector('[data-source-key="1:0"]')).not.toBeNull()
 expect(button('页面 / 画板').getAttribute('aria-pressed')).toBe('true')
})

test('page ranges navigate without dropping the current range on a failed load',async()=>{
 const doc=blank('Page'),layer=node('rectangle',0,0,20,20);doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:3,dirty:false,undoCount:0,redoCount:0}
 const row={key:'1:0',id:'page',name:'Page',kind:'page',bytes:100,part:'p',hasChildren:false}
 let fail=false
 const scene=vi.fn(async({offset=0}:{offset?:number})=>({status:'ok',json:fail&&offset===0?'{}':JSON.stringify(doc),warnings:[],nodes:1,bytes:100,pageRange:{offset,end:offset+1,totalRoots:3,nextOffset:offset===2?null:offset+1}}))
 const sceneCommit=vi.fn(async()=>({status:'ok',...status,revision:1,key:row.key}))
 const bridge={open:async()=>({status:'ok',...status}),children:async()=>({status:'ok',items:[row],total:1,hasMore:false}),scene,sceneCommit}as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(document.querySelector('.source-workspace-status')!.textContent).toContain('共 3 个')
 await act(async()=>button('下一部分').click())
 expect(scene.mock.calls.at(-1)![0].offset).toBe(1)
 expect(document.querySelector('[aria-label="页面分段"]')!.textContent).toContain('2–2 / 3')
 fail=true
 await act(async()=>button('上一部分').click())
 expect(scene.mock.calls.slice(-2).map(([r])=>r.offset??0)).toEqual([0,1])
 expect(document.querySelector('[aria-label="页面分段"]')!.textContent).toContain('2–2 / 3')
 await act(async()=>binding.editor!.updateProperties([layer.id],n=>{n.width=30}))
 await act(async()=>button('下一部分').click())
 expect(sceneCommit).toHaveBeenCalledTimes(1)
 expect(scene.mock.calls.at(-1)![0]).toMatchObject({offset:2,expectedRevision:1})
 expect(document.querySelector('[aria-label="页面分段"]')!.textContent).toContain('3–3 / 3')
})

test('derived capacity rejection narrows whole-root ranges and keeps complete forward/backward coverage',async()=>{
 const doc=blank('Derived page'),ids:string[]=[]
 for(let i=0;i<8;i++){const n=node('rectangle',i*20,0,10,10);doc.nodes[n.id]=n;ids.push(n.id)}
 doc.pages[0].children=ids
 const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'source.sketch',format:'sketch',expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:8,dirty:false,undoCount:0,redoCount:0}
 const row={key:'1:0',id:'page',name:'Page',kind:'page',bytes:100,part:'p',hasChildren:false}
 const scene=vi.fn(async({offset=0,limit=8}:{offset?:number;limit?:number})=>{
  const end=Math.min(8,offset+limit),part=structuredClone(doc);part.pages[0].children=ids.slice(offset,end)
  part.nodes=Object.fromEntries(part.pages[0].children.map(id=>[id,part.nodes[id]]))
  return {status:'ok',json:JSON.stringify(part),warnings:[],nodes:end-offset,bytes:100,pageRange:{offset,end,totalRoots:8,nextOffset:end<8?end:null}}
 })
 const original=preparation.prepareDocumentJson
 vi.spyOn(preparation,'prepareDocumentJson').mockImplementation(source=>{
  if(JSON.parse(source).pages[0].children.length>2)throw Error('DOCUMENT_RESOURCE_LIMIT: derived instance bytes exceed allowance')
  return original(source)
 })
 const bridge={open:async()=>({status:'ok',...status}),children:async()=>({status:'ok',items:[row],total:1,hasMore:false}),scene}as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(scene.mock.calls.map(([r])=>r.limit)).toEqual([undefined,4,2])
 expect(document.querySelector('[aria-label="页面分段"]')!.textContent).toContain('1–2 / 8')
 const visited=[...binding.editor!.authoredDocument.pages[0].children]
 for(let i=0;i<3;i++){
  await act(async()=>button('下一部分').click())
  visited.push(...binding.editor!.authoredDocument.pages[0].children)
 }
 expect(visited).toEqual(ids)
 await act(async()=>button('上一部分').click())
 expect(scene.mock.calls.at(-1)![0]).toMatchObject({offset:4,limit:2})
 expect(binding.editor!.authoredDocument.pages[0].children).toEqual(ids.slice(4,6))
 expect(document.querySelector('[role="alert"]')).toBeNull()
})

test('an admitted thumbnail catalogue avoids an all-pages conversion and automatically refines the active page',async()=>{
 const owner={documentId:'source-a',sessionEpoch:1}
 const status={owner,revision:0,name:'sample.sketch',format:'sketch',dirty:false,undoCount:0,redoCount:0,indexedObjects:8,expandedBytes:100,maxExpandedBytes:100000}
 const bounds={x:0,y:0,width:500,height:200},rect={x:0,y:0,width:100,height:100}
 const items=['first','second','third'].map((name,i)=>({id:name,name,kind:'artboard',pageId:i<2?'first':'third',pageName:i<2?'first':'third',source:rect,placed:{...rect,x:i*250},key:'1:'+i,bytes:1024}))
 let finish!:(value:unknown)=>void
 const canvasSnapshot=vi.fn(async(request:{materialKeys?:string[]})=>({status:'ok',owner,revision:0,token:`detail-${request.materialKeys?.join(',')??'all'}`,materialKeys:request.materialKeys,bytes:123,nodes:3,roots:request.materialKeys?.length||3,pageId:'p',stageId:'s',bounds,warnings:[],rasterProfile:'figma',colorManaged:true}))
 const bridge={cancel:vi.fn(async()=>({status:'ok'})),open:()=>new Promise(resolve=>{finish=resolve}),openingView:async()=>({status:'ok',phase:'available',owner,bounds,revision:0,total:3,
  items:items.map((item,i)=>({...item,key:'preview-'+i})),pages:[['first','first',2],['third','third',1]],offset:0,nextOffset:3,cursor:3,images:[{index:0,png:'a'},{index:1,png:'b'},{index:2,png:'c'}],moreImages:false,finished:true,rendered:0,cacheHit:true}),
  canvasLayout:async()=>({status:'ok',items,total:3,hasMore:false}),canvasSnapshot} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=><div ref={s.canvas}>{workbench(s)}</div>} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 // Opens directly on Page 1 (Figma-style single canvas) with no full-canvas jump/refine buttons.
 expect(document.querySelectorAll('.source-page-entry')).toHaveLength(2)
 expect(document.querySelector('.source-row-copy .source-row-name')!.textContent).toBe('first')
 expect(document.querySelector('.source-row-copy .source-row-page')!.textContent).toBe('first')
 expect(document.body.textContent).not.toContain('精修完整画板')
 expect(document.body.textContent).not.toContain('精修当前页')
 expect(document.body.textContent).not.toContain('返回完整画板')
 await act(async()=>finish({status:'ok',...status}))
 // Automatically refines Page 1 via bounded materialKeys (never an unbudgeted full-document snapshot).
 expect(canvasSnapshot).toHaveBeenCalledTimes(1)
 expect(canvasSnapshot.mock.calls[0][0].materialKeys).toEqual(['1:0','1:1'])
 expect(binding.source!.nativeCanvas!.snapshot.roots).toBe(2)
 await act(async()=>binding.source!.onDetail!([1]))
 expect(canvasSnapshot).toHaveBeenCalledTimes(1)
 const parked=binding.source!.nativeCanvas!.snapshot
 await act(async()=>binding.source!.onDetail!([]))
 expect(binding.source!.nativeCanvas!.snapshot).toBe(parked)
 expect(binding.source!.parkNative).toBe(true)
 expect(binding.source!.hideNative).toBe(true)
 await act(async()=>binding.source!.onDetail!([1]))
 expect(binding.source!.nativeCanvas!.snapshot).toBe(parked)
 expect(binding.source!.parkNative).toBe(false)
 expect(canvasSnapshot).toHaveBeenCalledTimes(1)
 // Switching to Page 2 automatically refines Page 2's artboard.
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-page-id="third"]')!.click())
 expect(document.querySelectorAll('.source-page-entry')).toHaveLength(1)
 expect(canvasSnapshot.mock.calls.at(-1)?.[0].materialKeys).toEqual(['1:2'])
 expect(binding.source!.nativeCanvas!.snapshot.roots).toBe(1)
 // The old [0] request was cancelled when [2] appeared. Its late rejection
 // must not blacklist a new [0] demand after the camera reverses.
 let rejectPending!:()=>void
 canvasSnapshot.mockImplementationOnce(()=>new Promise<never>((_,reject)=>{rejectPending=()=>reject(Error('Large document operation cancelled'))}))
 await act(async()=>binding.source!.onDetail!([0]))
 expect(binding.source!.parkNative).toBe(true)
 expect(binding.source!.hideNative).toBe(true)
 const beforeBlank=vi.mocked(bridge.cancel).mock.calls.length
 await act(async()=>binding.source!.onDetail!([]))
 expect(bridge.cancel).toHaveBeenCalledTimes(beforeBlank+1)
 await act(async()=>binding.source!.onDetail!([2]))
 await act(async()=>binding.source!.onDetail!([0]))
 await act(async()=>rejectPending())
 expect(binding.source!.nativeCanvas!.snapshot.materialKeys).toEqual(['1:0'])
 expect(canvasSnapshot.mock.calls.filter(([req])=>req.materialKeys?.join(',')==='1:0')).toHaveLength(2)
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-page-id="first"]')!.click())
 expect(canvasSnapshot.mock.calls.at(-1)?.[0].materialKeys).toEqual(['1:0','1:1'])
 expect(binding.source!.nativeCanvas!.snapshot.roots).toBe(2)
 // Clicking an artboard in the sidebar after admission must not lock
 // focusedMaterial and starve visible neighbouring boards in the viewport.
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-material-id="first"]')!.click())
 expect(binding.source!.focusedMaterial).toBeUndefined()
})

test('opening a visible Sketch thumbnail before the source is bound enters its original layers once ready',async()=>{
 const owner={documentId:'source-early-edit',sessionEpoch:1}
 const status={owner,revision:0,name:'sample.sketch',format:'sketch' as const,dirty:false,undoCount:0,redoCount:0,indexedObjects:1,expandedBytes:100,maxExpandedBytes:100000}
 const bounds={x:0,y:0,width:100,height:100}
 const doc=blank('Material'),layer=node('rectangle',0,0,80,80)
 doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 const item={id:layer.id,name:'Material',kind:'artboard',pageId:doc.pages[0].id,pageName:'Page',source:bounds,placed:bounds,key:'1:1',bytes:100}
 const scene=vi.fn(async()=>({status:'ok',json:JSON.stringify(doc),warnings:[],nodes:1,bytes:100}))
 let finish!:(value:unknown)=>void
 const bridge={
  open:()=>new Promise(resolve=>{finish=resolve}),
  status:async()=>({status:'error',message:'Source is still opening'}),
  openingView:async()=>({status:'ok',phase:'available',owner,revision:0,bounds,total:1,
   items:[{...item,key:'preview-0'}],pages:[[item.pageId,'Page',1]],offset:0,nextOffset:1,cursor:1,
   images:[{index:0,png:'a'}],moreImages:false,finished:true,rendered:1,cacheHit:false}),
  canvasLayout:async()=>({status:'ok',items:[item],total:1,hasMore:false}),
  canvasSnapshot:vi.fn(),scene,
 } as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=><div ref={s.canvas}>{workbench(s)}</div>} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 const preview=document.querySelector<HTMLButtonElement>('[data-source-material-id]')!
 await act(async()=>preview.dispatchEvent(new MouseEvent('dblclick',{bubbles:true})))
 expect(scene).not.toHaveBeenCalled()
 expect(binding.source!.error).toBe('')
 await act(async()=>finish({status:'ok',...status}))
 expect(scene).toHaveBeenCalledExactlyOnceWith({owner,expectedRevision:0,key:item.key})
 expect(binding.source!.stageReport!.edit.status).toBe('ready')
 expect(binding.editor!.authoredDocument.nodes[layer.id].width).toBe(80)
 expect(bridge.canvasSnapshot).not.toHaveBeenCalled()
})

test('a failed open rebinds the host document so dismissing the error automatically shows a native frame',async()=>{
 const owner={documentId:'3ab8effd-5db9-4ec9-80b9-ee76a9cb89d2',sessionEpoch:1}
 const status={owner,revision:0,name:'topology-verified-20261027.sketch',format:'sketch' as const,expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:124000,dirty:false,undoCount:0,redoCount:0}
 const bounds={x:0,y:0,width:140,height:140}
 const item={id:'m',name:'140x140pt 30个（黑色）',kind:'artboard',pageId:'p',pageName:'浅色',source:bounds,placed:bounds,key:'1:1',bytes:100}
 const hostStatus=vi.fn(async()=>({status:'ok' as const,...status}))
 const canvasLayout=vi.fn(async()=>({status:'ok' as const,items:[item],total:1,hasMore:false,boundsAreLayoutHints:true as const,bounds}))
 const canvasSnapshot=vi.fn(async(request:{materialKeys?:string[]})=>({status:'ok' as const,owner,revision:0,token:'sharp',materialKeys:request.materialKeys,bytes:10,nodes:2,roots:1,pageId:'p',stageId:'s',bounds,warnings:[],rasterProfile:'figma' as const,colorManaged:true}))
 const bridge={open:vi.fn(async()=>{throw new Error('原生文件响应缺少设计内容')}),status:hostStatus,canvasLayout,canvasSnapshot,children:async()=>({status:'ok',items:[],total:0,hasMore:false}),openingView:async()=>({status:'ok',phase:'available',owner,revision:0,bounds,total:1,items:[{...item,key:'preview-0'}],pages:[['p','浅色',1]],offset:0,nextOffset:1,cursor:0,images:[],moreImages:false,finished:true,rendered:0,cacheHit:true})} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=><div ref={s.canvas}>{workbench(s)}</div>} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 await act(async()=>{await hostStatus.mock.results[0]?.value})
 expect(hostStatus).toHaveBeenCalled()
 expect(binding.source!.error).toContain('原生文件响应缺少设计内容')
 expect(binding.source!.notice).not.toContain('正在准备这个素材的原始图层')
 expect([...document.querySelectorAll('button')].find(button=>button.textContent==='精修完整画板')).toBeUndefined()
 await act(async()=>binding.source!.dismissError?.())
 expect(binding.source!.error).toBe('')
 expect(binding.source!.notice).not.toContain('正在准备这个素材的原始图层')
 expect(binding.source!.nativeCanvas?.snapshot.token).toBe('sharp')
 await act(async()=>binding.source!.onSourcePresented?.(binding.editor!.effectiveView()))
 await act(async()=>binding.source!.nativeCanvas!.onStatus({phase:'ready',done:1,total:1}))
 expect(binding.source!.hideNative).toBe(false)
 expect(document.querySelector('.source-row-name')!.textContent).toBe('140x140pt 30个（黑色）')
})

test('a conversion-window reject stays distinct from directory, preview and a smaller editable subtree',async()=>{
 const owner={documentId:'source-window',sessionEpoch:1}
 const status={owner,revision:0,name:'synthetic-over-limit.sketch',format:'sketch' as const,expandedBytes:93412322,maxExpandedBytes:2**42,indexedObjects:3,dirty:false,undoCount:0,redoCount:0}
 const bounds={x:0,y:0,width:400,height:80}
 const rect={x:0,y:0,width:80,height:80}
 const catalogue=[
  {id:'wide',name:'整页图表',kind:'artboard',pageId:'p1',pageName:'数据',source:rect,placed:{...rect,x:0},key:'1:0',bytes:80_000_000},
  {id:'small',name:'图例',kind:'artboard',pageId:'p1',pageName:'数据',source:rect,placed:{...rect,x:160},key:'1:1',bytes:1024},
  {id:'swatch',name:'色板',kind:'artboard',pageId:'p2',pageName:'图表',source:rect,placed:{...rect,x:320},key:'1:2',bytes:1024},
 ]
 const windowError='大型文档：Source subtree exceeds the bounded conversion window; select a smaller subtree'
 const doc=blank('Material'),layer=node('rectangle',0,0,40,40)
 doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 let finish!:(value:unknown)=>void
 const canvasSnapshot=vi.fn(async(request:{materialKeys?:string[]})=>request.materialKeys&&!request.materialKeys.includes('1:0')
  ?{status:'ok' as const,owner,revision:0,token:`detail-${request.materialKeys.join(',')}`,materialKeys:request.materialKeys,bytes:10,nodes:1,roots:request.materialKeys.length,pageId:'p1',stageId:'s',bounds,warnings:[],rasterProfile:'figma' as const,colorManaged:true}
  :{status:'error' as const,message:windowError})
 const scene=vi.fn(async(request:{key:string})=>request.key==='1:0'
  ?{status:'error' as const,message:windowError}
  :{status:'ok' as const,json:JSON.stringify(doc),warnings:[],nodes:1,bytes:100})
 const bridge={cancel:async()=>({status:'ok' as const}),open:()=>new Promise(resolve=>{finish=resolve}),openingView:async()=>({status:'ok' as const,phase:'available' as const,owner,bounds,revision:0 as const,total:3,
  items:catalogue.map((item,i)=>({...item,key:`preview-${i}`})),pages:[['p1','数据',2],['p2','图表',1]] as [string,string,number][],offset:0,nextOffset:3,cursor:3,
  images:catalogue.map((_,index)=>({index,png:'a'})),moreImages:false,finished:true,rendered:0,cacheHit:true}),
  canvasLayout:async()=>({status:'ok' as const,items:catalogue,total:3,hasMore:false,boundsAreLayoutHints:true as const,bounds}),canvasSnapshot,scene,
  children:async()=>({status:'ok' as const,items:[],total:0,hasMore:false})} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=>{binding.source=s;return <div ref={s.canvas}>{s.navigation}<SourceDocumentStatus source={s}/></div>}} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(document.querySelectorAll('.source-page-entry')).toHaveLength(2)
 expect(binding.source!.stageReport).toMatchObject({
  directory:{status:'ready',detail:'目录：2 页 / 3 个素材'},
  preview:{status:'ready',detail:'预览：3/3 张缩略图'},
  refine:{status:'idle'},
  edit:{status:'idle'},
 })
 expect(canvasSnapshot).not.toHaveBeenCalled()
 // Automatic refine of Page 1 hits the 64 MiB window on `wide` (`1:0`) and fails closed cleanly.
 await act(async()=>finish({status:'ok',...status}))
 expect(canvasSnapshot).toHaveBeenCalledTimes(1)
 expect(binding.source!.busy).toBe(false)
 expect(binding.source!.error).toBe(windowError)
 expect(binding.source!.failureStage).toBe('refine')
 expect(binding.source!.stageReport).toMatchObject({
  directory:{status:'ready',detail:'目录：2 页 / 3 个素材'},
  preview:{status:'ready',detail:'预览：3/3 张缩略图'},
  refine:{status:'rejected',detail:'画布精修：超过固定转换窗口，尚未完成'},
  edit:{status:'idle',detail:'编辑尚未开始'},
 })
 const card=document.querySelector('[data-failure-stage="refine"]')!
 expect(card.querySelector('[role="alert"]')!.textContent).toContain('固定转换窗口')
 expect(card.querySelector('[role="alert"]')!.textContent).not.toContain('可释放其他应用的内存后重试')
 expect(card.querySelector('pre')!.textContent).toBe(windowError)
 expect(card.querySelector('[data-stage="directory"]')!.getAttribute('data-status')).toBe('ready')
 expect(card.querySelector('[data-stage="preview"]')!.getAttribute('data-status')).toBe('ready')
 expect(card.querySelector('[data-stage="refine"]')!.getAttribute('data-status')).toBe('rejected')
 expect(card.querySelector('[data-stage="edit"]')!.getAttribute('data-status')).toBe('idle')
 const firstPageButton=document.querySelector('button[data-source-page-picker]') as HTMLButtonElement
 await act(async()=>(card.querySelector('.source-window-action') as HTMLButtonElement).click())
 expect(document.activeElement).toBe(firstPageButton)
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-material-id="small"]')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true})))
 expect(scene.mock.calls.map(([request])=>request.key)).toContain('1:1')
 expect(binding.source!.error).toBe('')
 expect(binding.source!.busy).toBe(false)
 expect(binding.source!.stageReport).toMatchObject({
  directory:{status:'ready'},
  preview:{status:'ready'},
  refine:{status:'rejected'},
  edit:{status:'ready',detail:'编辑：已载入 图例'},
 })
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-material-id="wide"]')!.click())
 expect(scene.mock.calls.some(([request])=>request.key==='1:0')).toBe(true)
 expect(binding.source!.busy).toBe(false)
 expect(binding.source!.failureStage).toBe('edit')
 expect(binding.source!.error).toBe(windowError)
 expect(binding.source!.stageReport).toMatchObject({
  directory:{status:'ready',detail:'目录：2 页 / 3 个素材'},
  preview:{status:'ready',detail:'预览：3/3 张缩略图'},
  refine:{status:'rejected',detail:'画布精修：超过固定转换窗口，尚未完成'},
  edit:{status:'rejected',detail:'编辑：超过固定转换窗口，尚未完成'},
 })
 expect(document.querySelector('[data-failure-stage="edit"] [role="alert"]')!.textContent).not.toContain('可释放其他应用的内存后重试')
 expect((document.querySelector('[data-source-material-id="small"]') as HTMLButtonElement).disabled).toBe(false)
 expect(document.body.textContent).not.toContain('返回完整画板')
 // Switching to Page 2 in the unified Pages list exits edit cleanly and refines `swatch` (`1:2`).
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-page-id="p2"]')!.click())
 expect(binding.source!.busy).toBe(false)
 expect(binding.source!.stageReport!.refine.status).toBe('ready')
 expect(binding.source!.nativeCanvas?.snapshot.materialKeys).toEqual(['1:2'])
 expect(binding.source!.stageReport!.edit.status).not.toBe('ready')
})

test('a preview conversion-window limit names the fixed window on the card and the editor status',async()=>{
 const owner={documentId:'source-window',sessionEpoch:1}
 const status={owner,revision:0,name:'synthetic-over-limit.sketch',format:'sketch' as const,expandedBytes:93412322,maxExpandedBytes:2**42,indexedObjects:2,dirty:false,undoCount:0,redoCount:0}
 const bounds={x:0,y:0,width:400,height:80}
 const rect={x:0,y:0,width:80,height:80}
 const catalogue=[
  {id:'wide',name:'整页图表',kind:'artboard',pageId:'p1',pageName:'数据',source:rect,placed:{...rect,x:0},key:'1:0',bytes:80_000_000},
  {id:'small',name:'图例',kind:'artboard',pageId:'p1',pageName:'数据',source:rect,placed:{...rect,x:160},key:'1:1',bytes:1024},
 ]
 const limit='Thumbnail dependencies exceed window'
 let finish!:(value:unknown)=>void
 const openingView=async()=>({status:'ok' as const,phase:'available' as const,owner,bounds,revision:0 as const,total:2,
  items:catalogue.map((item,i)=>({...item,key:`preview-${i}`})),pages:[['p1','数据',2]] as [string,string,number][],offset:0,nextOffset:2,cursor:2,
  images:catalogue.map((_,index)=>({index,png:'a'})),moreImages:false,finished:true,rendered:0,cacheHit:true,windowLimit:limit})
 const bridge={cancel:async()=>({status:'ok' as const}),open:()=>new Promise(resolve=>{finish=resolve}),openingView,
  children:async()=>({status:'ok' as const,items:[],total:0,hasMore:false})} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=>{binding.source=s;return <div ref={s.canvas}>{s.navigation}<SourceDocumentStatus source={s}/></div>}} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(document.querySelectorAll('.source-page-entry')).toHaveLength(2)
 const card=document.querySelector('[data-failure-stage="preview"]')!
 expect(card.querySelector('[role="alert"]')!.textContent).toContain('固定转换窗口')
 expect(card.querySelector('[role="alert"]')!.textContent).toContain('选择较小页面、素材或子树')
 expect(card.querySelector('[role="alert"]')!.textContent).not.toContain('内存不足')
 expect(card.querySelector('[role="alert"]')!.textContent).not.toContain('可释放其他应用的内存后重试')
 expect(card.querySelector('pre')!.textContent).toBe(limit)
 expect(binding.source!.stageReport).toMatchObject({
  directory:{status:'ready',detail:'目录：1 页 / 2 个素材'},
  preview:{status:'rejected',detail:'预览：超过固定转换窗口，尚未完成'},
 })
 expect(binding.source!.editor.state.message).toContain('固定转换窗口')
 expect(binding.source!.editor.state.message).not.toContain('内存不足')
 expect(binding.source!.editor.state.message).not.toContain('可释放其他应用的内存后重试')
 await act(async()=>finish({status:'ok',...status}))
 expect(binding.source!.busy).toBe(false)
 expect(binding.source!.error).toBe(limit)
 expect((document.querySelector('[data-source-material-id="small"]') as HTMLButtonElement).disabled).toBe(false)
})

test('editing one artboard preserves opening thumbnails for unmodified artboards and drops only the edited artboard preview',async()=>{
 const owner={documentId:'source-retain',sessionEpoch:1}
 let status={owner,revision:0,name:'retain.sketch',format:'sketch' as const,expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:2,dirty:false,undoCount:0,redoCount:0}
 const bounds={x:0,y:0,width:400,height:80}
 const rect={x:0,y:0,width:80,height:80}
 const catalogue=[
  {id:'board-a',name:'画板 A',kind:'artboard',pageId:'p1',pageName:'页面',source:rect,placed:{...rect,x:0},key:'1:0',bytes:1024},
  {id:'board-b',name:'画板 B',kind:'artboard',pageId:'p1',pageName:'页面',source:rect,placed:{...rect,x:160},key:'1:1',bytes:1024},
 ]
 const boardDoc=blank('board-a'),shape=node('rectangle',0,0,40,40);boardDoc.nodes[shape.id]=shape;boardDoc.pages[0].children=[shape.id]
 const canvasSnapshot=vi.fn(async(request:{materialKeys?:string[]})=>({status:'ok' as const,owner,revision:status.revision,token:`snap-${status.revision}`,materialKeys:request.materialKeys,bytes:10,nodes:1,roots:request.materialKeys?.length??2,pageId:'p1',stageId:'s',bounds,warnings:[],rasterProfile:'figma' as const,colorManaged:true}))
 const scene=vi.fn(async()=>({status:'ok' as const,key:'1:0',json:JSON.stringify(boardDoc),warnings:[],nodes:1,bytes:100}))
 const sceneCommit=vi.fn(async()=>{status={...status,revision:status.revision+1,dirty:true,undoCount:1};return {status:'ok' as const,...status,key:'1:0'}})
 let finish!:(value:unknown)=>void
 const bridge={
  cancel:async()=>({status:'ok' as const}),
  open:()=>new Promise(resolve=>{finish=resolve}),
  openingView:async()=>({status:'ok' as const,phase:'available' as const,owner,bounds,revision:0 as const,total:2,
   items:catalogue.map((item,i)=>({...item,key:`preview-${i}`})),pages:[['p1','页面',2]] as [string,string,number][],offset:0,nextOffset:2,cursor:2,
   images:[{index:0,png:'a'},{index:1,png:'b'}],moreImages:false,finished:true,rendered:0,cacheHit:true}),
  canvasLayout:async()=>({status:'ok' as const,items:catalogue,total:2,hasMore:false,boundsAreLayoutHints:true as const,bounds}),
  canvasSnapshot,scene,sceneCommit,
  children:async()=>({status:'ok' as const,items:[],total:0,hasMore:false}),
 } as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=>{binding.source=s;return <div ref={s.canvas}>{s.navigation}<SourceDocumentStatus source={s}/></div>}} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 await act(async()=>finish({status:'ok',...status}))
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-material-id="board-a"]')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true})))
 await act(async()=>{binding.source!.editor.updateProperties([shape.id],{opacity:0.5},'改透明度')})
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-page-id="p1"]')!.click())
 expect(sceneCommit).toHaveBeenCalledTimes(1)
 expect(canvasSnapshot.mock.calls.filter(([req])=>!req.materialKeys)).toHaveLength(0)
 expect(binding.source!.openingPreview).toBeDefined()
 expect(binding.source!.openingPreview!.images.has(0)).toBe(false)
 expect(binding.source!.openingPreview!.images.has(1)).toBe(true)
})

test('#5215 a page click made while a source save owns the lane runs after the commit instead of being dropped',async()=>{
 const owner={documentId:'source-page-race',sessionEpoch:1}
 let status={owner,revision:0,name:'race.sketch',format:'sketch' as const,expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:2,dirty:false,undoCount:0,redoCount:0}
 const bounds={x:0,y:0,width:400,height:80}
 const rect={x:0,y:0,width:80,height:80}
 const catalogue=[
  {id:'board-a',name:'画板 A',kind:'artboard',pageId:'p1',pageName:'首页',source:rect,placed:{...rect,x:0},key:'1:0',bytes:1024},
  {id:'board-b',name:'画板 B',kind:'artboard',pageId:'p2',pageName:'Cover',source:rect,placed:{...rect,x:160},key:'1:1',bytes:1024},
 ]
 const boardDoc=blank('board-a'),shape=node('rectangle',0,0,40,40);boardDoc.nodes[shape.id]=shape;boardDoc.pages[0].children=[shape.id]
 const canvasSnapshot=vi.fn(async(request:{materialKeys?:string[]})=>({status:'ok' as const,owner,revision:status.revision,token:`snap-${status.revision}`,materialKeys:request.materialKeys,bytes:10,nodes:1,roots:request.materialKeys?.length??2,pageId:'p1',stageId:'s',bounds,warnings:[],rasterProfile:'figma' as const,colorManaged:true}))
 const scene=vi.fn(async()=>({status:'ok' as const,key:'1:0',json:JSON.stringify(boardDoc),warnings:[],nodes:1,bytes:100}))
 let finishCommit!:(value:unknown)=>void
 const sceneCommit=vi.fn(()=>new Promise(resolve=>{finishCommit=resolve}))
 let finish!:(value:unknown)=>void
 const bridge={
  cancel:async()=>({status:'ok' as const}),
  open:()=>new Promise(resolve=>{finish=resolve}),
  openingView:async()=>({status:'ok' as const,phase:'available' as const,owner,bounds,revision:0 as const,total:2,
   items:catalogue.map((item,i)=>({...item,key:`preview-${i}`})),pages:[['p1','首页',1],['p2','Cover',1]] as [string,string,number][],offset:0,nextOffset:2,cursor:2,
   images:[{index:0,png:'a'},{index:1,png:'b'}],moreImages:false,finished:true,rendered:0,cacheHit:true}),
  canvasLayout:async()=>({status:'ok' as const,items:catalogue,total:2,hasMore:false,boundsAreLayoutHints:true as const,bounds}),
  canvasSnapshot,scene,sceneCommit,
  children:async()=>({status:'ok' as const,items:[],total:0,hasMore:false}),
 } as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=>{binding.source=s;return <div ref={s.canvas}>{s.navigation}<SourceDocumentStatus source={s}/></div>}} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 await act(async()=>finish({status:'ok',...status}))
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-material-id="board-a"]')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true})))
 await act(async()=>{binding.source!.editor.updateProperties([shape.id],{opacity:0.5},'改透明度')})
 // First page exits edit and waits on the pending source commit; the second
 // click arrives while busy and must not be discarded.
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-page-id="p1"]')!.click())
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-source-page-id="p2"]')!.click())
 expect(binding.source!.busy).toBe(true)
 expect(sceneCommit).toHaveBeenCalledTimes(1)
 const next={...status,revision:1,dirty:true,undoCount:1}
 status=next
 await act(async()=>{finishCommit({status:'ok' as const,...next,key:'1:0'});await Promise.resolve();await Promise.resolve();await Promise.resolve();await Promise.resolve()})
 await act(async()=>{await new Promise<void>(resolve=>setTimeout(resolve,0));await Promise.resolve()})
 expect(binding.source!.busy).toBe(false)
 expect(document.querySelector<HTMLElement>('[data-source-page-id="p2"]')?.getAttribute('aria-current')).toBe('page')
 expect(document.querySelector('[aria-label="全部素材"]')?.textContent).toContain('画板 B')
 expect(canvasSnapshot.mock.calls.filter(([request])=>!request.materialKeys)).toHaveLength(0)
 expect(binding.source!.error).toBe('')
})

test('aggregate multi-board DOCUMENT_RESOURCE_LIMIT halves the refinement batch in memory instead of failing',async()=>{
 const owner={documentId:'source-cap',sessionEpoch:1}
 const status={owner,revision:0,name:'heavy.sketch',format:'sketch' as const,expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:4,dirty:false,undoCount:0,redoCount:0}
 const bounds={x:0,y:0,width:800,height:100},rect={x:0,y:0,width:100,height:100}
 const catalogue=[0,1,2,3].map(i=>({id:`b-${i}`,name:`画板 ${i}`,kind:'artboard',pageId:'p1',pageName:'首页',source:rect,placed:{...rect,x:i*200},key:`1:${i}`,bytes:1024}))
 const canvasSnapshot=vi.fn(async(request:{materialKeys?:string[]})=>{
  const keys=request.materialKeys??[]
  if(keys.length>2)return {status:'error' as const,message:'DOCUMENT_RESOURCE_LIMIT: page working set needs 268435456 bytes; allowance is 134217728 bytes. Select a smaller source object.'}
  return {status:'ok' as const,owner,revision:0,token:`fit-${keys.join(',')}`,materialKeys:keys,bytes:100,nodes:2,roots:keys.length,pageId:'p1',stageId:'s',bounds,warnings:[],rasterProfile:'analytic' as const,colorManaged:false}
 })
 let finish!:(value:unknown)=>void
 const bridge={
  cancel:async()=>({status:'ok' as const}),
  open:()=>new Promise(resolve=>{finish=resolve}),
  openingView:async()=>({status:'ok' as const,phase:'available' as const,owner,bounds,revision:0 as const,total:4,
   items:catalogue.map((item,i)=>({...item,key:`preview-${i}`})),pages:[['p1','首页',4]] as [string,string,number][],offset:0,nextOffset:4,cursor:4,
   images:catalogue.map((_,index)=>({index,png:'a'})),moreImages:false,finished:true,rendered:0,cacheHit:true}),
  canvasLayout:async()=>({status:'ok' as const,items:catalogue,total:4,hasMore:false,boundsAreLayoutHints:true as const,bounds}),
  canvasSnapshot,
  children:async()=>({status:'ok' as const,items:[],total:0,hasMore:false}),
 } as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={s=>{binding.source=s;return <div ref={s.canvas}>{s.navigation}<SourceDocumentStatus source={s}/></div>}} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 await act(async()=>finish({status:'ok',...status}))
 expect(canvasSnapshot).toHaveBeenCalledTimes(2)
 expect(binding.source!.error).toBe('')
 expect(binding.source!.nativeCanvas?.snapshot.materialKeys).toEqual(['1:0','1:1'])
 expect(binding.source!.parkNative).toBe(false)
 expect(binding.source!.stageReport?.refine.status).toBe('ready')
})

test('immediate window close waits for the opening source and hands off exactly once', async () => {
 const f=sourceFixture()
 let release!:()=>void
 const opening=new Promise<void>(resolve=>{release=resolve})
 const bridge={...f.bridge,open:async()=>{await opening;return {status:'ok',...f.live}}}
 let close!:(request:{requestId:string})=>Promise<void>
 const respondToClose=vi.fn(async()=>({accepted:true}))
 Object.defineProperty(window,'coreDesktop',{configurable:true,value:{
   version:1,onCommand:()=>()=>{},onCloseRequested:(fn:typeof close)=>{close=fn;return ()=>{}},respondToClose,
 }})
 const onExit=vi.fn(),onWindowClose=vi.fn(async()=>{})
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge as LargeDocumentBridge}
   parentEditor={parent} onExit={onExit} onWindowClose={onWindowClose}/>))
 expect(binding.source!.busy).toBe(true)
 const pending=close({requestId:'immediate'})
 expect(f.close).not.toHaveBeenCalled()
 expect(respondToClose).not.toHaveBeenCalled()
 await act(async()=>{release();await pending})
 expect(f.close).toHaveBeenCalledTimes(1)
 expect(onExit).toHaveBeenCalledTimes(1)
 expect(onWindowClose).toHaveBeenCalledWith('immediate')
 expect(respondToClose).not.toHaveBeenCalled()
})

test('a rejected source save denies native close and keeps the edited canvas', async () => {
 const f=sourceFixture()
 let close!:(request:{requestId:string})=>Promise<void>
 const respondToClose=vi.fn(async()=>({accepted:true}))
 Object.defineProperty(window,'coreDesktop',{configurable:true,value:{
   version:1,onCommand:()=>()=>{},onCloseRequested:(fn:typeof close)=>{close=fn;return ()=>{}},respondToClose,
 }})
 const onExit=vi.fn(),editor=await loadFixture(f,onExit)
 await act(async()=>editor.updateProperties([f.layer.id],{width:236}))
 f.sceneCommit.mockRejectedValueOnce(new Error('Save rejected'))
 await act(async()=>close({requestId:'dirty'}))
 expect(respondToClose).toHaveBeenCalledWith({requestId:'dirty',allow:false})
 expect(f.close).not.toHaveBeenCalled()
 expect(onExit).not.toHaveBeenCalled()
 expect(editor.authoredDocument.nodes[f.layer.id].width).toBe(236)
 expect(binding.source!.dirty).toBe(true)
})

test('an opening reader that does not settle denies close and cannot act on the retired request later', async () => {
 const f=sourceFixture()
 let release!:()=>void, close!:(request:{requestId:string})=>Promise<void>
 const opening=new Promise<void>(resolve=>{release=resolve})
 const bridge={...f.bridge,open:async()=>{await opening;return {status:'ok',...f.live}}}
 const respondToClose=vi.fn(async()=>({accepted:true}))
 Object.defineProperty(window,'coreDesktop',{configurable:true,value:{
   version:1,onCommand:()=>()=>{},onCloseRequested:(fn:typeof close)=>{close=fn;return ()=>{}},respondToClose,
 }})
 const onExit=vi.fn(),onWindowClose=vi.fn(async()=>{})
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge as LargeDocumentBridge}
   parentEditor={parent} onExit={onExit} onWindowClose={onWindowClose}/>))
 vi.useFakeTimers()
 try {
   const pending=close({requestId:'slow'})
   await act(async()=>{await vi.advanceTimersByTimeAsync(15_000);await pending})
   expect(respondToClose).toHaveBeenCalledWith({requestId:'slow',allow:false})
   await act(async()=>{release();await opening})
   expect(f.close).not.toHaveBeenCalled()
   expect(onExit).not.toHaveBeenCalled()
   expect(onWindowClose).not.toHaveBeenCalled()
 }finally{vi.useRealTimers()}
})

test('native-dialog Sketch opens prepare source display immediately and honor outer global opening overlay through exit fade',async()=>{
 const owner={documentId:'source-dialog-open',sessionEpoch:1}
 const status={owner,revision:0,name:'dialog.sketch',format:'sketch' as const,expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:1,dirty:false,undoCount:0,redoCount:0}
 const bounds={x:0,y:0,width:200,height:100}
 const bridge={
  cancel:async()=>({status:'ok' as const}),
  open:async()=>({status:'ok' as const,...status}),
  openingView:async()=>({status:'ok' as const,phase:'pending' as const}),
  canvasLayout:async()=>({status:'ok' as const,items:[],total:0,hasMore:false,boundsAreLayoutHints:true as const,bounds}),
  canvasSnapshot:async()=>({status:'ok' as const,owner,revision:0,token:'s0',bytes:10,nodes:1,roots:0,pageId:'p1',stageId:'s',bounds,warnings:[],rasterProfile:'analytic' as const,colorManaged:false}),
  children:async()=>({status:'ok' as const,items:[],total:0,hasMore:false}),
 } as unknown as LargeDocumentBridge
 const stages:string[]=[]
 await act(async()=>root.render(<LargeDocumentWorkspace
  initialResult={{status:'ok',...status}}
  onInitialOpening={stage=>stages.push(stage)}
  outerOpeningOverlayActive={true}
  renderWorkbench={s=>{binding.source=s;return <div ref={s.canvas}>{s.navigation}<SourceDocumentStatus source={s}/></div>}}
  bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(binding.source!.prepareSourceDisplay).toBe(true)
 expect(binding.source!.openingOverlayActive).toBe(true)
 // Even after the workspace reports first pixels ready, keep inner placeholders
 // suppressed while the outer global DocumentOpening card is still fading out.
 await act(async()=>{binding.source!.onOpeningStatus?.('ready')})
 expect(stages).toContain('ready')
 expect(binding.source!.openingOverlayActive).toBe(true)
 await act(async()=>root.render(<LargeDocumentWorkspace
  initialResult={{status:'ok',...status}}
  onInitialOpening={stage=>stages.push(stage)}
  outerOpeningOverlayActive={false}
  renderWorkbench={s=>{binding.source=s;return <div ref={s.canvas}>{s.navigation}<SourceDocumentStatus source={s}/></div>}}
  bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(binding.source!.openingOverlayActive).toBe(false)
})

test('segmented pager recomputes nextOffset after saving structural additions and deletions',async()=>{
 const makeDoc=(ids:string[])=>{
  const d=blank('Paged')
  for(const id of ids){const n=node('rectangle',0,0,20,20);n.id=id;d.nodes[id]=n}
  d.pages[0].children=[...ids]
  return d
 }
 const r1='10000000-0000-4000-8000-000000000001',r2='10000000-0000-4000-8000-000000000002'
 const r3='10000000-0000-4000-8000-000000000003',r4='10000000-0000-4000-8000-000000000004'
 let roots=[r1,r2,r3,r4],rev=0
 const baseStatus={owner:{documentId:'source-pager',sessionEpoch:1},name:'paged.sketch',format:'sketch' as const,
  expandedBytes:100,maxExpandedBytes:1e12,indexedObjects:4,dirty:false,undoCount:0,redoCount:0}
 const row={key:'1:0',id:'page',name:'Paged',kind:'page',bytes:100,part:'p',hasChildren:false}
 let currentWindow={offset:0,end:2}
 const scene=vi.fn(async({offset=0,limit=2}:{offset?:number;limit?:number})=>{
  if(offset>=roots.length&&!(roots.length===0&&offset===0))throw Error('Invalid page working-set offset')
  const end=Math.min(roots.length,offset+limit)
  currentWindow={offset,end}
  return {status:'ok' as const,json:JSON.stringify(makeDoc(roots.slice(offset,end))),warnings:[],nodes:end-offset,bytes:100,
   pageRange:{offset,end,totalRoots:roots.length,nextOffset:end<roots.length?end:null}}
 })
 const sceneCommit=vi.fn(async({json}:{json:string})=>{
  const wire=JSON.parse(json) as {pageRoots?:string[]}
  if(wire.pageRoots){
   roots=[...roots.slice(0,currentWindow.offset),...wire.pageRoots,...roots.slice(currentWindow.end)]
   currentWindow={offset:currentWindow.offset,end:currentWindow.offset+wire.pageRoots.length}
  }
  rev++
  return {status:'ok' as const,...baseStatus,revision:rev,key:row.key,
   pageRange:{offset:currentWindow.offset,end:currentWindow.end,totalRoots:roots.length,
    nextOffset:currentWindow.end<roots.length?currentWindow.end:null}}
 })
 const bridge={open:async()=>({status:'ok' as const,...baseStatus,revision:rev}),
  children:async()=>({status:'ok' as const,items:[row],total:1,hasMore:false}),scene,sceneCommit} as unknown as LargeDocumentBridge
 await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>))
 expect(document.querySelector('[aria-label="页面分段"]')!.textContent).toContain('1–2 / 4')
 // Insert a new root without manually saving, then click Next Segment:
 // save() grows the window to [0..3) / 5, so nextOffset must be 3 (not stale 2!).
 await act(async()=>{binding.editor!.add('rectangle',{x:50,y:50,width:20,height:20})})
 await act(async()=>button('下一部分').click())
 expect(sceneCommit).toHaveBeenCalledTimes(1)
 expect(scene.mock.calls.at(-1)![0].offset).toBe(3)
 expect(binding.editor!.authoredDocument.pages[0].children).toEqual([r3,r4])
 expect(document.querySelector('[role=alert]')).toBeNull()
 // Go back to segment 1 ([0..3)), delete all 3 roots, then click Next Segment:
 // save() updates pageRange to {offset:0,end:0,totalRoots:2,nextOffset:0}, so offset must be 0 (not stale 3!).
 await act(async()=>button('上一部分').click())
 expect(scene.mock.calls.at(-1)![0].offset??0).toBe(0)
 expect(scene.mock.calls.at(-1)![0].limit).toBe(3)
 await act(async()=>{
  binding.editor!.select([...binding.editor!.authoredDocument.pages[0].children])
  binding.editor!.remove()
 })
 await act(async()=>button('下一部分').click())
 expect(sceneCommit).toHaveBeenCalledTimes(2)
 expect(scene.mock.calls.at(-1)![0].offset).toBeUndefined()
 expect(binding.editor!.authoredDocument.pages[0].children).toEqual([r3,r4])
 expect(document.querySelector('[role=alert]')).toBeNull()
})

test('JSON working set sends one fenced property delta and keeps the edited revision after a rejected save',async()=>{
  const doc=blank('JSON workset'), board=node('frame',0,0,420,200), child=node('rectangle',2,3,70,30)
  board.children=[child.id]
  doc.nodes[board.id]=board
  doc.nodes[child.id]=child
  doc.pages[0].children=[board.id]
  const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'large.json',format:'json',expandedBytes:1048576,
    maxExpandedBytes:4294967296,indexedObjects:85000,dirty:false,undoCount:0,redoCount:0}
  const row={key:'0:3',id:board.id,name:'Board',kind:'frame',bytes:1200,part:'document.json',hasChildren:false}
  const scene=vi.fn(async()=>({status:'ok',key:row.key,json:JSON.stringify(doc),warnings:[],nodes:2,bytes:3200}))
  const commitCanvas=vi.fn(async({expectedRevision}:{json:string;key:string;expectedRevision:number})=>
    ({status:'ok',...status,revision:expectedRevision+1,key:'0:5'}))
  const bridge={open:async()=>({status:'ok',...status}),children:async()=>({status:'ok',items:[row],total:1,hasMore:false}),
    scene,commitCanvas} as unknown as LargeDocumentBridge
  await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent}
    onExit={()=>{}} onWindowClose={async()=>{}}/>))
  const editor=binding.editor
  if (!editor) throw Error('Missing JSON workset')
  await act(async()=>editor.updateProperties([child.id],n=>{n.width=160}))
  await act(async()=>button('保存修改').click())
  const first=commitCanvas.mock.calls[0][0]
  expect(first).toMatchObject({key:'0:3',expectedRevision:0})
  expect(JSON.parse(first.json)).toEqual(['futureox.large-properties.v1',{workingDocumentId:doc.id,nodeId:child.id,set:{width:160}}])
  expect(first.json).not.toContain(board.id)
  await act(async()=>editor.updateProperties([child.id],n=>{n.name='恢复后继续编辑'}))
  commitCanvas.mockRejectedValueOnce(Error('Stale projection'))
  await act(async()=>button('保存修改').click())
  expect(editor.authoredDocument.nodes[child.id].name).toBe('恢复后继续编辑')
  await act(async()=>button('保存修改').click())
  const second=commitCanvas.mock.calls[1][0]
  expect(second).toMatchObject({key:'0:5',expectedRevision:1})
  expect(JSON.parse(second.json)[1].set).toEqual({name:'恢复后继续编辑'})
  expect(commitCanvas.mock.calls[2][0]).toEqual(second)
  expect(scene).toHaveBeenCalledOnce()
})

test('JSON workset rollback retains editor identity but writes against the newly restored native projection', async () => {
  const doc=blank('A'), layer=node('rectangle',2,3,30,20), restoredId=blank('Rebound').id
  doc.nodes[layer.id]=layer
  doc.pages[0].children=[layer.id]
  const status={owner:{documentId:'source',sessionEpoch:1},revision:0,name:'large.json',format:'json',expandedBytes:4096,
    maxExpandedBytes:4294967296,indexedObjects:4,dirty:false,undoCount:0,redoCount:0}
  const row=(key:string,name:string)=>({key,id:key,name,kind:'rectangle',bytes:1200,part:'document.json',hasChildren:false})
  let loaded=false
  const scene=vi.fn(async({key}:{key:string})=>{
    if(key==='0:6')return {status:'ok',key,json:'{}',warnings:[],nodes:1,bytes:2}
    const workingDocumentId=loaded?restoredId:doc.id
    loaded=true
    return {status:'ok',key,json:JSON.stringify({...doc,id:workingDocumentId}),workingDocumentId,warnings:[],nodes:1,bytes:1200}
  })
  const commitCanvas=vi.fn(async(_request:{json:string})=>({status:'ok',...status,revision:1,key:'0:3'}))
  const bridge={open:async()=>({status:'ok',...status}),children:async()=>({status:'ok',items:[row('0:3','A'),row('0:6','Broken')],total:2,hasMore:false}),
    scene,commitCanvas} as unknown as LargeDocumentBridge
  await act(async()=>root.render(<LargeDocumentWorkspace renderWorkbench={workbench} bridge={bridge} parentEditor={parent}
    onExit={()=>{}} onWindowClose={async()=>{}}/>))
  await act(async()=>button('页面 / 画板').click())
  await act(async()=>button('载入 Broken').click())
  expect(scene.mock.calls.map(([r])=>r.key)).toEqual(['0:3','0:6','0:3'])
  const editor=binding.editor
  if (!editor) throw Error('Missing retained workset')
  expect(editor.authoredDocument.id).toBe(doc.id)
  await act(async()=>editor.updateProperties([layer.id],n=>{n.width=50}))
  await act(async()=>button('保存修改').click())
  expect(JSON.parse(commitCanvas.mock.calls[0][0].json)[1]).toEqual({
    workingDocumentId:restoredId,nodeId:layer.id,set:{width:50},
  })
  expect(editor.authoredDocument.id).toBe(doc.id)
})

test('#4579 Cmd+W tab close exits only large-document workspace and cancelled dirty close preserves session', async () => {
  const f = sourceFixture()
  let close!: (request: { requestId: string; intent?: 'tab' }) => Promise<void>
  const respondToClose = vi.fn(async () => ({ accepted: true }))
  const acknowledgeClose = vi.fn(async () => ({ accepted: true }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      onCommand: () => () => {},
      onCloseRequested: (fn: typeof close) => { close = fn; return () => {} },
      respondToClose,
      acknowledgeClose,
    },
  })
  const onExit = vi.fn()
  const onWindowClose = vi.fn(async () => {})
  let parentPendingDuringPrepare: boolean | undefined
  const onPrepareWindowClose = vi.fn(async () => {
    parentPendingDuringPrepare = hasPendingEdits(parent)
    return false
  })
  await act(async () => root.render(
    <LargeDocumentWorkspace
      renderWorkbench={workbench}
      bridge={f.bridge as LargeDocumentBridge}
      parentEditor={parent}
      onExit={onExit}
      onPrepareWindowClose={onPrepareWindowClose}
      onWindowClose={onWindowClose}
    />,
  ))

  expect(hasPendingEdits(parent)).toBe(true)
  // Cancelled dirty window close must suspend the workspace's own parentEditor guard
  // during onPrepareWindowClose, restore it on cancel, and keep the native session open.
  await act(async () => close({ requestId: 'cancel-dirty' }))
  expect(acknowledgeClose).toHaveBeenCalledWith({ requestId: 'cancel-dirty', state: 'saving' })
  expect(onPrepareWindowClose).toHaveBeenCalledWith('cancel-dirty')
  expect(parentPendingDuringPrepare).toBe(false)
  expect(hasPendingEdits(parent)).toBe(true)
  expect(f.close).not.toHaveBeenCalled()
  expect(onExit).not.toHaveBeenCalled()
  expect(onWindowClose).not.toHaveBeenCalled()

  // Cmd+W (intent: 'tab') denies Electron window close and leaves only the large-document workspace.
  await act(async () => close({ requestId: 'tab-close', intent: 'tab' }))
  expect(respondToClose).toHaveBeenCalledWith({ requestId: 'tab-close', allow: false })
  expect(f.close).toHaveBeenCalledTimes(1)
  expect(onExit).toHaveBeenCalledTimes(1)
})
