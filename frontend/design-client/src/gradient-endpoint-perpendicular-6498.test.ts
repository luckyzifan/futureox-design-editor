import { expect, test } from 'vitest'
import { gradientEndpoints, gradientHandleTransform, gradientOffsetAtLocal } from './canvas-material-handles'
import type { Matrix } from './model'
const linear={kind:'linear' as const,angle:0,transform:undefined}
test.each([[400,100],[100,400],[200,200]])('edited gradient pixel axis remains perpendicular for %i×%i',(w,h)=>{
  const start0=gradientEndpoints(w,h,0).start,end0=gradientEndpoints(w,h,0).end
  const start={x:w*.25,y:h*.25}, end={x:w*.75,y:h*.75}
  const t1=gradientHandleTransform(linear,w,h,'start',{x:start.x-start0.x,y:start.y-start0.y})
  const transform=gradientHandleTransform({...linear,transform:t1},w,h,'end',{x:end.x-end0.x,y:end.y-end0.y})
  expect(transform).toBeDefined()
  const ends=gradientEndpoints(w,h,0,'linear',transform)
  expect(ends.start.x).toBeCloseTo(start.x,6);expect(ends.start.y).toBeCloseTo(start.y,6)
  expect(ends.end.x).toBeCloseTo(end.x,6);expect(ends.end.y).toBeCloseTo(end.y,6)
  const px=end.x-start.x,py=end.y-start.y,len=Math.hypot(px,py)
  for(const t of [.15,.35,.5,.65,.85])for(const scale of [-.2,0,.2]){
    const p={x:start.x+t*px-scale*py/len*Math.min(w,h),y:start.y+t*py+scale*px/len*Math.min(w,h)}
    expect(gradientOffsetAtLocal(w,h,0,'linear',transform,p)).toBeCloseTo(t,6)
  }
})
test('explicit shear translates without altering field; zero delta is a no-op',()=>{
 const transform:Matrix=[.6,.1,.4,.8,.05,-.05]
 const paint={...linear,transform}
 expect(gradientHandleTransform(paint,400,100,'start',{x:0,y:0})).toEqual(transform)
 const delta={x:24,y:-13}
 const moved=gradientHandleTransform(paint,400,100,'center',delta)
 expect(moved?.slice(0,4)).toEqual(transform.slice(0,4))
 for(const point of [{x:60,y:20},{x:140,y:70},{x:240,y:45}]){
  expect(gradientOffsetAtLocal(400,100,0,'linear',moved,{x:point.x+delta.x,y:point.y+delta.y})).toBeCloseTo(gradientOffsetAtLocal(400,100,0,'linear',transform,point),6)
 }
})
test('400×100 diagonal endpoint drag has correct start-plane sample',()=>{
 const original=gradientEndpoints(400,100,0)
 const a=gradientHandleTransform(linear,400,100,'start',{x:100-original.start.x,y:-original.start.y})
 const b=gradientHandleTransform({...linear,transform:a},400,100,'end',{x:200-original.end.x,y:100-original.end.y})
 expect(gradientOffsetAtLocal(400,100,0,'linear',b,{x:0,y:100})).toBeCloseTo(0,6)
 expect(gradientOffsetAtLocal(400,100,0,'linear',b,{x:150,y:50})).toBeCloseTo(.5,6)
})

import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
function pixels(d:DesignDocument){
 const k=new VectorEngine()
 try {k.load_document(JSON.stringify(d));return k.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:400,height:100,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})).slice()}finally{k.free()}
}
test('actual WASM CPU ramp has equal colors along perpendicular pixel plane after two endpoint edits',()=>{
 const d=blank('gradient diagonal ramp'),n=node('rectangle',0,0,400,100)
 n.fills=[{...paint('#000000','linear'),angle:0,stops:[{offset:0,color:'#000000'},{offset:1,color:'#ffffff'}]}];d.nodes[n.id]=n;d.pages[0].children=[n.id]
 const e=new Editor(validateDocument(d))
 try{
  const before=encodeDocumentBinary(e.authoredDocument),start=gradientEndpoints(400,100,0)
  const a=gradientHandleTransform(n.fills[0],400,100,'start',{x:100-start.start.x,y:-start.start.y})
  const b=gradientHandleTransform({...n.fills[0],transform:a},400,100,'end',{x:200-start.end.x,y:100-start.end.y})
  e.update([n.id],{fills:[{...n.fills[0],transform:b}]},'Gradient endpoints')
  const after=encodeDocumentBinary(e.authoredDocument),rgba=pixels(e.authoredDocument)
  const at=(x:number,y:number)=>[...rgba.subarray((y*400+x)*4,(y*400+x)*4+4)]
  const a1=at(130,70),a2=at(150,50),a3=at(170,30)
  console.log('CPU plane colors',a1,a2,a3)
  expect(a1[3]).toBe(255);expect(a2[3]).toBe(255);expect(a3[3]).toBe(255)
  expect(Math.abs(a1[0]-a2[0])).toBeLessThanOrEqual(1);expect(Math.abs(a2[0]-a3[0])).toBeLessThanOrEqual(1)
  expect(a2[0]).toBeGreaterThan(80);expect(a2[0]).toBeLessThan(215)
  expect(pixels(validateDocument(decodeDocumentBinary(after)))).toEqual(rgba)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{e.dispose()}
})
