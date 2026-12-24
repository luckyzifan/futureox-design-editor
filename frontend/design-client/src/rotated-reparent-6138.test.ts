import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank,node,type Matrix } from './model'
import { canvasDropFrame, createCanvasDropIndex } from './canvas-drop'
import { allParents,worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
const c=Math.SQRT1_2
const pose:Matrix=[c,c,-c,c,410,0]
function fixture(nested:boolean,size=100){
 const doc=blank('Rotated cross-frame drop')
 const left=node('frame',0,0,200,200),target=node('frame',350,0,120,120),shape=node('rectangle',20,20,size,size)
 shape.transform=pose
 if(nested)left.children=[shape.id]
 doc.nodes={[left.id]:left,[target.id]:target,[shape.id]:shape};doc.pages[0].children=nested?[left.id,target.id]:[left.id,target.id,shape.id]
 return {doc,left,target,shape}
}
for(const uiMode of ['figma','sketch'] as const) for(const retainMembership of [false,true]){
 test(`#6138 rotated root and sibling share size-admission policy ${uiMode} retain=${retainMembership}`,()=>{
  const pref=interfacePreference.getSnapshot();interfacePreference.set({uiMode})
  try{
   for(const nested of [false,true]){
    const {doc,target,shape}=fixture(nested),editor=new Editor(doc)
    try{
     const d=editor.state.doc,page=editor.state.page,point={x:410,y:70}
     for(const idx of [undefined,createCanvasDropIndex(d,page)])expect(canvasDropFrame(d,page,[shape.id],point,false,idx,{retainMembership})).toBe(target.id)
    }finally{editor.dispose()}
   }
  }finally{interfacePreference.set(pref)}
 })
}
test('truly oversized rotated shape remains rejected without force',()=>{
 const pref=interfacePreference.getSnapshot();interfacePreference.set({uiMode:'figma'})
 try{for(const nested of [false,true]){
  const {doc,target,shape}=fixture(nested,130),editor=new Editor(doc)
  try{expect(canvasDropFrame(editor.state.doc,editor.state.page,[shape.id],{x:410,y:70})).toBeUndefined();expect(canvasDropFrame(editor.state.doc,editor.state.page,[shape.id],{x:410,y:70},true)).toBe(target.id)}finally{editor.dispose()}
 }}finally{interfacePreference.set(pref)}
})
test('real Editor cross-frame reparent keeps the full rotated world matrix and single undo',()=>{
 const pref=interfacePreference.getSnapshot();interfacePreference.set({uiMode:'figma'})
 const {doc,left,target,shape}=fixture(true);shape.transform=[c,c,-c,c,100,20]
 const editor=new Editor(doc)
 try{
  editor.select([shape.id]);const before=editor.authoredDocument
  editor.begin('Drag rotated sibling');editor.preview({[shape.id]:{transform:pose}})
  const world=worldMatrix(editor.state.doc,shape.id),point={x:410,y:70}
  expect(canvasDropFrame(editor.state.doc,editor.state.page,[shape.id],point)).toBe(target.id)
  editor.finishCanvasMove(point);editor.commit()
  expect(allParents(editor.state.doc).get(shape.id)).toBe(target.id)
  worldMatrix(editor.state.doc,shape.id).forEach((v,i)=>expect(v).toBeCloseTo(world[i],9))
  editor.undo();expect(editor.authoredDocument).toEqual(before);expect(allParents(editor.state.doc).get(shape.id)).toBe(left.id)
 }finally{editor.dispose();interfacePreference.set(pref)}
})
