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
import { blank, node, defaultLayout } from './model'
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
test.each([['horizontal','col'],['grid','row'],['ordinary','col']] as const)('#6499 %s child %s lost capture cancels span edit and permits next drag',async(mode,axis)=>{
 const d=blank('Grid span capture');d.schemaVersion=38
 const grid=node('frame',40,40,360,300)
 grid.layout={...defaultLayout(),mode:'grid',columns:3,gridRows:[{mode:'fixed',value:100},{mode:'fixed',value:100},{mode:'fixed',value:100}]}
 const child=node(mode==='ordinary'?'rectangle':'frame',0,0,100,80)
 if(mode!=='ordinary')child.layout={...defaultLayout(),mode:mode,columns:2}
 grid.children=[child.id];d.nodes[grid.id]=grid;d.nodes[child.id]=child;d.pages[0].children=[grid.id]
 const ed=editor=new Editor(d);ed.set({view:{x:0,y:0,zoom:1},snap:false,snapPixels:false});ed.select([child.id])
 const original=encodeDocumentBinary(ed.authoredDocument)
 await act(async()=>root.render(<PendingEditContext.Provider value={ed}><CanvasLayoutHandles editor={ed} view={{x:0,y:0,zoom:1}} size={{width:800,height:600}} visible /></PendingEditContext.Provider>))
 const h=()=>mount.querySelector<HTMLButtonElement>(`[data-testid="grid-span-${axis}-inc"]`)!
 expect(h()).not.toBeNull();expect(h().disabled).toBe(false)
 await act(async()=>pointer(h(),'pointerdown',100,100));expect(ed.interactionActive).toBe(true)
 await act(async()=>pointer(h(),'pointermove',axis==='col'?330:100,axis==='row'?270:100))
 const span=ed.state.doc.nodes[child.id].sizing?.[axis==='col'?'columnSpan':'rowSpan']??1
 expect(span).toBeGreaterThan(1)
 await act(async()=>pointer(h(),'lostpointercapture',100,100))
 expect(ed.interactionActive).toBe(false)
 expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(original)
 expect(ed.canUndo).toBe(false)
 await act(async()=>pointer(h(),'pointerdown',100,100));expect(ed.interactionActive).toBe(true)
 await act(async()=>pointer(h(),'pointermove',axis==='col'?330:100,axis==='row'?270:100))
 await act(async()=>pointer(h(),'pointerup',330,270));expect(ed.interactionActive).toBe(false)
 expect(ed.canUndo).toBe(true)
 await act(async()=>ed.undo());expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(original)
})
