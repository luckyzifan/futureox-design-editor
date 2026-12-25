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

import {readFileSync} from 'node:fs'

test.each([720,480])('#6525 spatial settings clamp above visible toolbar in %i viewport',async height=>{
 interfacePreference.set({uiMode:'figma'})
 Object.defineProperty(window,'innerHeight',{configurable:true,value:height})
 const chrome=document.createElement('div');chrome.className='canvas-workspace';const toolbar=document.createElement('div');toolbar.className='floating-toolbar';chrome.append(toolbar);document.body.append(chrome)
 const top=height-60
 const rect=(top:number)=>({x:0,y:top,left:0,right:1000,top,bottom:top+52,width:1000,height:52,toJSON(){}}) as DOMRect
 vi.spyOn(toolbar,'getBoundingClientRect').mockReturnValue(rect(top));Object.defineProperty(toolbar,'getClientRects',{value:()=>[rect(top)]})
 vi.spyOn(dom.window.HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){return rect(this.classList.contains('blur-settings-trigger')?height-40:0)})
 // jsdom does not lay out boxes; emulate a 704px content height limited by
 // authored maxHeight to verify placement and overflow contract only.
 Object.defineProperty(dom.window.HTMLElement.prototype,'offsetHeight',{configurable:true,get:function(){return this.classList.contains('blur-settings-popover')?Math.min(704,parseFloat(this.style.maxHeight)||704):0}})
 await act(async()=>root.render(<Harness/>))
 const p=panel(),max=parseFloat(p.style.maxHeight),y=parseFloat(p.style.top)
 expect(max).toBe(top-16);expect(y+p.offsetHeight).toBeLessThanOrEqual(top-8);expect(y).toBeGreaterThanOrEqual(8)
 expect(p.querySelectorAll('.number-unit').length).toBeGreaterThanOrEqual(5)
 chrome.remove()
})
test('#6525 scoped spatial unit has dedicated same-row third grid track',()=>{
 const css=readFileSync(new URL('./styles.css',import.meta.url),'utf8')
 expect(css).toMatch(/spatial-effect-fields > \.number-field:has\(> \.number-unit\) \{[^}]*grid-template-columns:[^}]*auto;/)
 expect(css).toMatch(/spatial-effect-fields > \.number-field > \.number-unit \{[^}]*grid-column: 3;[^}]*grid-row: 1;/)
})
