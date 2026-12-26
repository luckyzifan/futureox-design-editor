// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { LargeDocumentWorkspace, type SourceWorkspace } from './LargeDocumentWorkspace'
import type { LargeDocumentBridge } from './desktop'
import { blank, node } from './model'
import { nextLayerExportSetting } from './export-metadata'
import { interfacePreference } from './interface-preference'
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
test('#7274 mounted Sketch large source manual-save after autosaved PNG undo sends an empty sequence',async()=>{
 interfacePreference.set({uiMode:'sketch',locale:'en'})
 const doc=blank('Large Sketch Board');doc.schemaVersion=10
 const board=node('frame',0,0,320,240),t=node('text',20,30,120,28)
 t.name='室外安装';t.text='室外安装';delete t.exportSettings
 board.children=[t.id];doc.nodes={[board.id]:board,[t.id]:t};doc.pages[0].children=[board.id]
 const live={owner:{documentId:'sketch-7274',sessionEpoch:1},revision:0,name:'large.sketch',format:'sketch' as const,expandedBytes:1082130432,maxExpandedBytes:4294967296,indexedObjects:4000,dirty:false,undoCount:0,redoCount:0}
 const item={key:'1:0',id:board.id,name:'Board',kind:'artboard',bytes:34000,part:'page.json',hasChildren:true}
 const sceneCommit=vi.fn(async(req:{json:string;key:string;expectedRevision:number})=>{
   const patch=JSON.parse(req.json)[t.id]?.patch
   if(patch?.exportSettings===null)return {status:'error' as const,message:'invalid type: null, expected a sequence'}
   expect(req.expectedRevision).toBe(live.revision);live.revision++;live.dirty=true
   return {status:'ok' as const,...live,key:'1:'+live.revision}
 })
 const bridge={open:async()=>({status:'ok' as const,...live}),children:async()=>({status:'ok' as const,items:[item],total:1,hasMore:false}),scene:async()=>({status:'ok' as const,json:JSON.stringify(doc),warnings:[],nodes:2,bytes:4000}),sceneCommit,close:async()=>({status:'ok' as const})} as unknown as LargeDocumentBridge
 const parent=new Editor(blank('Parent'));let source:SourceWorkspace|null=null
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 try {
  await act(async()=>{root.render(<LargeDocumentWorkspace renderWorkbench={s=>{source=s;return <div>{s.navigation}{s.error?<p role="alert">{s.error}</p>:null}</div>}} bridge={bridge} parentEditor={parent} onExit={()=>{}} onWindowClose={async()=>{}}/>)})
  expect(source).not.toBeNull();const editor=source!.editor
  await act(async()=>editor.change('nudge',draft=>{draft.nodes[t.id].transform[4]+=1}))
  await act(async()=>source!.save())
  expect(sceneCommit).toHaveBeenCalledTimes(1)
  await act(async()=>editor.change('PNG',draft=>{const n=draft.nodes[t.id];n.exportSettings=[nextLayerExportSetting(draft,n)]}))
  await act(async()=>source!.save());expect(sceneCommit).toHaveBeenCalledTimes(2)
  const preset=JSON.parse(sceneCommit.mock.calls[1][0].json)[t.id].patch.exportSettings
  expect(preset).toEqual([expect.objectContaining({format:'png',scale:1})])
  await act(async()=>editor.undo());await act(async()=>source!.save())
  expect(sceneCommit).toHaveBeenCalledTimes(3)
  const reverted=JSON.parse(sceneCommit.mock.calls[2][0].json)[t.id].patch
  expect.soft(reverted.exportSettings).toEqual([]);expect.soft(reverted.transform).toBeUndefined()
  expect.soft(host.querySelector('[role="alert"]')).toBeNull()
  expect(editor.authoredDocument.nodes[t.id].transform[4]).toBe(21)
  expect(editor.authoredDocument.nodes[t.id].exportSettings??[]).toEqual([])
  expect.soft(live.revision).toBe(3)
 }finally{await act(async()=>root.unmount());parent.dispose();host.remove();interfacePreference.reset()}
})
