// Mounted 3D settings panel and actual Editor/WASM; no GPU or native window.
import {JSDOM} from 'jsdom'
import React,{act,useState,useSyncExternalStore} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {beforeEach,afterEach,test,expect,vi} from 'vitest'
import {Editor} from './engine'
import {blank,node} from './model'
import {SpatialEffectRow} from './SpatialEffectsPanel'
import {PendingEditContext} from './pending-edit-context'
import {interfacePreference} from './interface-preference'
let dom:any,editor:Editor,root:Root,host:HTMLDivElement,id:string
beforeEach(()=>{dom=new JSDOM('<!doctype html><body></body>',{url:'https://design.invalid'})
 for(const n of ['window','document','navigator','HTMLElement','Node','Element','Event','KeyboardEvent','HTMLInputElement','MouseEvent','getComputedStyle'])vi.stubGlobal(n,n==='window'?dom.window:dom.window[n])
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);dom.window.HTMLElement.prototype.attachEvent=()=>{};dom.window.HTMLElement.prototype.detachEvent=()=>{};dom.window.Element.prototype.setPointerCapture=()=>{};dom.window.Element.prototype.hasPointerCapture=()=>false;dom.window.Element.prototype.releasePointerCapture=()=>{}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);const d=blank('3D'),n=node('rectangle',0,0,100,80);d.schemaVersion=24;n.spatial={pose:{rotateX:0,rotateY:0,rotateZ:0,depth:0,origin:[0.5,0.5],visible:true,backfaceVisible:true}};d.nodes[n.id]=n;d.pages[0].children=[n.id];id=n.id;editor=new Editor(d);editor.select([id])
})
afterEach(async()=>{await act(async()=>root.unmount());editor.dispose();interfacePreference.reset();dom.window.close();vi.restoreAllMocks();vi.unstubAllGlobals()})
function Harness(){const [open,setOpen]=useState(true);const d=useSyncExternalStore(editor.subscribe,()=>editor.state.doc);return <PendingEditContext.Provider value={editor}><SpatialEffectRow editor={editor} layer={d.nodes[id]} kind="pose" open={open} onOpen={setOpen}/></PendingEditContext.Provider>}
const panel=()=>host.querySelector<HTMLElement>('.blur-settings-popover')!
async function key(target:EventTarget,k:string){await act(async()=>target.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true})))}
function pointer(target:EventTarget,type:string,x:number){const e=new dom.window.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,button:0});Object.defineProperties(e,{pointerId:{value:1},isPrimary:{value:true}});target.dispatchEvent(e)}
test.each(['figma','sketch'] as const)('#6525 %s Escape closes owned menu before parent and portal selection keeps parent',async mode=>{
 interfacePreference.set({uiMode:mode});await act(async()=>root.render(<Harness/>));const combo=panel().querySelector<HTMLButtonElement>('[role="combobox"][aria-label="原点"]')!
 await act(async()=>combo.click());expect(document.querySelector('[role="listbox"]')).toBeTruthy()
 await key(combo,'Escape');expect(panel().hidden).toBe(false);expect(document.querySelector('[role="listbox"]')).toBeNull()
 await act(async()=>combo.click());const opt=document.querySelector<HTMLButtonElement>('[role="option"][data-value="0,0"]')!
 await act(async()=>{pointer(opt,'pointerdown',10);opt.click()});expect(panel().hidden).toBe(false);expect(editor.authoredDocument.nodes[id].spatial?.pose?.origin).toEqual([0,0])
 await key(window,'Escape');expect(panel().hidden).toBe(true)
})
test.each(['figma','sketch'] as const)('#6525 %s active numeric scrub Escape rolls back without closing parent',async mode=>{
 interfacePreference.set({uiMode:mode});await act(async()=>root.render(<Harness/>));const field=panel().querySelector<HTMLInputElement>('input[aria-label="X 旋转"]')!,scrub=field.closest('.number-field')!.querySelector('.number-scrub')!,before=editor.authoredDocument
 await act(async()=>{pointer(scrub,'pointerdown',100);pointer(scrub,'pointermove',135)})
 expect(editor.state.doc.nodes[id].spatial?.pose?.rotateX).toBe(35);expect(editor.interactionActive).toBe(true)
 await key(field,'Escape');expect(panel().hidden).toBe(false);expect(editor.authoredDocument).toEqual(before);expect(editor.interactionActive).toBe(false)
 await key(window,'Escape');expect(panel().hidden).toBe(true)
})
