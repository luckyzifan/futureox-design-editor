import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window','document','navigator'])
})
bootstrap.window.close()
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { Editor } from './engine'
import { blank, node, defaultLayout, defaultSizing } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { encodeDocumentBinary } from './kernel/binfmt'
let dom:ReturnType<typeof installCanvasGestureDom>['dom'],root:Root,mount:HTMLDivElement,editor:Editor|undefined
beforeEach(()=>{
 ;({dom}=installCanvasGestureDom())
 localStorage.clear();interfacePreference.set({uiMode:'figma',locale:'en'})
 mount=document.createElement('div');document.body.append(mount);root=createRoot(mount)
})
afterEach(async()=>{
 await act(async()=>root.unmount());editor?.dispose();editor=undefined
 interfacePreference.reset();dom.window.close();vi.unstubAllGlobals();vi.restoreAllMocks()
})
function pointer(target:EventTarget,type:string,x:number,y:number){
 const e=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0})
 Object.defineProperties(e,{pointerId:{value:1},isPrimary:{value:true},pointerType:{value:'mouse'}})
 target.dispatchEvent(e)
}

test.each(['col','row'] as const)('#6499 full %s span end handle can shrink by keyboard and drag without increasing beyond limit',async axis=>{
 const d=blank('Full span');d.schemaVersion=38
 const grid=node('frame',40,40,360,800)
 grid.layout={...defaultLayout(),mode:'grid',columns:3,gridRows:Array.from({length:8},()=>({mode:'fixed' as const,value:100}))}
 const child=node('frame',0,0,100,80);child.layout={...defaultLayout(),mode:'horizontal'}
 child.sizing={...defaultSizing(),width:'fixed',height:'fixed',columnSpan:axis==='col'?3:1,rowSpan:axis==='row'?8:1}
 grid.children=[child.id];d.nodes[grid.id]=grid;d.nodes[child.id]=child;d.pages[0].children=[grid.id]
 const ed=editor=new Editor(d);ed.set({view:{x:0,y:0,zoom:1},snap:false,snapPixels:false});ed.select([child.id])
 const original=encodeDocumentBinary(ed.authoredDocument)
 await act(async()=>root.render(<PendingEditContext.Provider value={ed}><CanvasLayoutHandles editor={ed} view={{x:0,y:0,zoom:1}} size={{width:1000,height:1000}} visible /></PendingEditContext.Provider>))
 const h=()=>mount.querySelector<HTMLButtonElement>(`[data-testid="grid-span-${axis}-inc"]`)!
 const span=()=>ed.state.doc.nodes[child.id].sizing?.[axis==='col'?'columnSpan':'rowSpan']??1
 const max=axis==='col'?3:8
 expect(span()).toBe(max);expect(h()).not.toBeNull();expect(h().disabled).toBe(false)
 await act(async()=>h().click());expect(span()).toBe(max);expect(ed.canUndo).toBe(false)
 await act(async()=>h().dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:axis==='col'?'ArrowRight':'ArrowDown'})))
 expect(span()).toBe(max);expect(ed.canUndo).toBe(false)
 await act(async()=>h().dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:axis==='col'?'ArrowLeft':'ArrowUp'})))
 expect(span()).toBe(max-1);expect(ed.canUndo).toBe(true)
 await act(async()=>ed.undo());expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(original)
 await act(async()=>pointer(h(),'pointerdown',axis==='col'?360:100,axis==='row'?800:100));expect(ed.interactionActive).toBe(true)
 await act(async()=>pointer(h(),'pointermove',100,100))
 expect(span()).toBeLessThan(max)
 await act(async()=>pointer(h(),'pointerup',100,100));expect(ed.interactionActive).toBe(false);expect(ed.canUndo).toBe(true)
 await act(async()=>ed.undo());expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(original)
})
