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

import { apply, boxPoints, worldMatrix } from './geometry'
import { gridLayoutOverlay } from './canvas-layout-handles'
test.each([0,45,-45])('#6499 grid rotated %i degrees preserves polygon area and click-to-snap empty cell',async angle=>{
 const d=blank('Rotated grid');d.schemaVersion=38
 const grid=node('frame',200,120,200,200),child=node('rectangle',0,0,100,100)
 grid.layout={...defaultLayout(),mode:'grid',columns:2,gridColumns:[{mode:'fixed',value:100},{mode:'fixed',value:100}],gridRows:[{mode:'fixed',value:100},{mode:'fixed',value:100}]}
 const c=Math.cos(angle*Math.PI/180),s=Math.sin(angle*Math.PI/180);grid.transform=[c,s,-s,c,200,120]
 grid.children=[child.id];d.nodes[grid.id]=grid;d.nodes[child.id]=child;d.pages[0].children=[grid.id]
 const ed=editor=new Editor(d);ed.set({view:{x:0,y:0,zoom:1},snap:false,snapPixels:false});ed.select([grid.id])
 const base=encodeDocumentBinary(ed.authoredDocument)
 const zoom=1.5,view={x:35,y:17,zoom}
 const render=async()=>act(async()=>root.render(<PendingEditContext.Provider value={ed}><CanvasLayoutHandles editor={ed} view={view} size={{width:1000,height:1000}} visible /></PendingEditContext.Provider>))
 await render()
 const overlay=gridLayoutOverlay(ed.state.doc,grid.id)
 expect(overlay).not.toBeNull()
 const cells=overlay!.cells
 const elements=[...mount.querySelectorAll<SVGElement>('[data-testid="grid-cell-outline"]')]
 expect(elements.length).toBe(cells.length)
 const matrix=worldMatrix(ed.state.doc,grid.id)
 const corners=(cell:typeof cells[number])=>boxPoints(cell).map(p=>apply(matrix,p)).map(p=>({x:p.x*zoom+view.x,y:p.y*zoom+view.y}))
 const check=(el:SVGElement,cell:typeof cells[number])=>{
  const tag=el.tagName.toLowerCase()
  const points=tag==='polygon'?el.getAttribute('points')!.split(' ').map(p=>{const [x,y]=p.split(',').map(Number);return {x,y}})
    :boxPoints({x:Number(el.getAttribute('x')),y:Number(el.getAttribute('y')),width:Number(el.getAttribute('width')),height:Number(el.getAttribute('height'))})
  expect(points).toHaveLength(4)
  const area=Math.abs(points.reduce((sum,p,i)=>{const q=points[(i+1)%4];return sum+p.x*q.y-p.y*q.x},0))/2
  console.log('grid cell area',angle,tag,area,cell.width*cell.height*zoom*zoom)
  expect(area).toBeCloseTo(cell.width*cell.height*zoom*zoom,4)
  const oracle=corners(cell);points.forEach((p,i)=>{expect(p.x).toBeCloseTo(oracle[i].x,6);expect(p.y).toBeCloseTo(oracle[i].y,6)})
 }
 elements.forEach((el,i)=>check(el,cells[i]))
 await act(async()=>ed.select([child.id]));await render()
 const target=cells.find(c=>!c.occupied && c.col===1 && c.row===1)!
 expect(target).toBeDefined()
 const el=mount.querySelector<SVGElement>('[data-testid="grid-empty-cell"][data-col="2"][data-row="2"]')!
 expect(el).not.toBeNull();check(el,target)
 const p=corners(target);const mx=p.reduce((sum,q)=>sum+q.x,0)/4,my=p.reduce((sum,q)=>sum+q.y,0)/4
 await act(async()=>pointer(el,'pointerdown',mx,my))
 const sizing=ed.state.doc.nodes[child.id].sizing
 expect(sizing?.columnStart).toBe(2);expect(sizing?.rowStart).toBe(2)
 await act(async()=>ed.undo());expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(base)
})
