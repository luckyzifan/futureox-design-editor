// Actual mounted CanvasLayoutHandles and Editor/WASM; DOM events, not physical desktop.
import {JSDOM} from 'jsdom'
import React,{act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {beforeEach,afterEach,test,expect,vi} from 'vitest'
import {Editor} from './engine'
import {blank,node,defaultLayout} from './model'
import {CanvasLayoutHandles} from './CanvasLayoutHandles'
import {PendingEditContext} from './pending-edit-context'
import {interfacePreference} from './interface-preference'
let dom:any,editor:Editor,root:Root,host:HTMLDivElement
beforeEach(()=>{dom=new JSDOM('<!doctype html><body></body>',{url:'https://design.invalid'})
 for(const n of ['window','document','navigator','HTMLElement','Node','Element','Event','KeyboardEvent','HTMLInputElement'])vi.stubGlobal(n,n==='window'?dom.window:dom.window[n])
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);dom.window.HTMLElement.prototype.attachEvent=()=>{};dom.window.HTMLElement.prototype.detachEvent=()=>{};dom.window.Element.prototype.setPointerCapture=()=>{};dom.window.Element.prototype.hasPointerCapture=()=>false;dom.window.Element.prototype.releasePointerCapture=()=>{}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);editor=new Editor(blank('layout-popover'))
})
afterEach(async()=>{await act(async()=>root.unmount());editor.dispose();interfacePreference.reset();dom.window.close();vi.restoreAllMocks();vi.unstubAllGlobals()})
function fire(el:EventTarget,type:string,x=40,y=40){const event=new dom.window.MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button:0});Object.defineProperties(event,{pointerId:{value:1},isPrimary:{value:true}});el.dispatchEvent(event)}
async function key(input:HTMLInputElement,key:string){await act(async()=>input.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})))}
const pop=()=>host.querySelector<HTMLElement>('.layout-handle-input')
const input=()=>pop()!.querySelector<HTMLInputElement>('input')!
async function setup(mode:'figma'|'sketch'){
 const d=blank('AutoLayout'),frame=node('frame',20,10,240,160),c1=node('rectangle',0,0,80,60),c2=node('rectangle',0,0,80,60)
 frame.layout={...defaultLayout(),mode:'horizontal',gap:12,padding:[8,8,8,8]};frame.children=[c1.id,c2.id];d.nodes[frame.id]=frame;d.nodes[c1.id]=c1;d.nodes[c2.id]=c2;d.pages[0].children=[frame.id]
 editor.load(d);editor.select([frame.id]);interfacePreference.set({uiMode:mode})
 await act(async()=>root.render(<PendingEditContext.Provider value={editor}><CanvasLayoutHandles editor={editor} view={{x:0,y:0,zoom:1}} size={{width:1000,height:800}} visible uiMode={mode}/></PendingEditContext.Provider>))
 const handle=host.querySelector('[data-testid="layout-handle-top"]')!
 await act(async()=>{fire(handle,'pointerdown',100,50);fire(handle,'pointerup',100,50)})
 expect(pop()).toBeTruthy();return frame.id
}
test.each(['figma','sketch'] as const)('#6526 %s continuous arrow steps stay in popover, Enter closes',async mode=>{
 const id=await setup(mode),start=editor.state.doc.nodes[id].layout!.padding[0],field=input()
 for(let i=1;i<=3;i++){await key(field,'ArrowUp');expect(pop()).toBeTruthy();expect(editor.state.doc.nodes[id].layout!.padding[0]).toBe(start+i)}
 await key(field,'Enter');expect(pop()).toBeNull();expect(editor.state.doc.nodes[id].layout!.padding[0]).toBe(start+3)
})
test.each(['figma','sketch'] as const)('#6526 %s scrub stays mounted through movement and commits once',async mode=>{
 const id=await setup(mode),before=editor.authoredDocument,start=editor.state.doc.nodes[id].layout!.padding[0],scrub=pop()!.querySelector('.number-scrub')!
 await act(async()=>fire(scrub,'pointerdown',100,50))
 await act(async()=>fire(scrub,'pointermove',101,50));expect(pop()).toBeTruthy();expect(editor.state.doc.nodes[id].layout!.padding[0]).toBe(start+1)
 await act(async()=>fire(scrub,'pointermove',125,50));expect(pop()).toBeTruthy();expect(editor.state.doc.nodes[id].layout!.padding[0]).toBe(start+25)
 await act(async()=>fire(scrub,'pointerup',125,50));expect(pop()).toBeTruthy();expect(editor.state.doc.nodes[id].layout!.padding[0]).toBe(start+25)
 await key(input(),'Escape');expect(pop()).toBeNull()
 await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})

test.each(['figma','sketch'] as const)('#6526 %s active scrub Esc closes and restores transaction',async mode=>{
 const id=await setup(mode),before=editor.authoredDocument,start=editor.state.doc.nodes[id].layout!.padding[0],scrub=pop()!.querySelector('.number-scrub')!
 await act(async()=>{fire(scrub,'pointerdown',100,50);fire(scrub,'pointermove',110,50)})
 expect(pop()).toBeTruthy();expect(editor.state.doc.nodes[id].layout!.padding[0]).toBe(start+10)
 await key(input(),'Escape');expect(pop()).toBeNull();expect(editor.authoredDocument).toEqual(before);expect(editor.interactionActive).toBe(false)
})
