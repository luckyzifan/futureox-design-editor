import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, validateDocument, type DesignNode } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { applyFigmaVectorOperation, figmaVectorOperationTarget, previewFigmaVectorOperation, splitVectorSelection } from './figma-vector-menu'
import { editablePointNetwork } from './editable-network'
import { removeSketchScissorsSegment } from './sketch-path-commands'
import { contoursToNetwork } from './geometry'
import { encodeDocumentBinary,decodeDocumentBinary } from './kernel/binfmt'
function setup(n:DesignNode,mode:'figma'|'sketch',radius=12) {
  interfacePreference.set({uiMode:mode});const d=blank('Vector bindings');d.schemaVersion=42
  const s=d.designSystem=emptySystem();s.collections.c={name:'Tokens',modes:['m'],defaultMode:'m'}
  for(const [id,v] of Object.entries({width:n.width,height:n.height,r:radius}))s.variables[id]={name:id,kind:'number',collection:'c',values:{m:v}}
  s.variables.c1={name:'Paint',kind:'color',collection:'c',values:{m:'#0066ee'}}
  n.fills=[paint('#0066ee')];n.bindings={...n.bindings,'fills.0.color':'c1'}
  d.nodes[n.id]=n;d.pages[0].children=[n.id]
  const e=new Editor(validateDocument(d));e.select([n.id]);return e
}
function rollback(e:Editor,before:Uint8Array) {
  const after=encodeDocumentBinary(e.authoredDocument);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
}
for(const mode of ['figma','sketch'] as const)for(const copy of mode==='sketch'?[false,true]:[false]){
 test(`#6869 ${mode} offset copy=${copy} preserves expanded geometry and clears obsolete bindings`,()=>{
  const n=node('rectangle',40,40,100,80);n.bindings={width:'width',height:'height','radii.0':'r'}
  const e=setup(n,mode);const before=encodeDocumentBinary(e.authoredDocument)
  try{
   if(mode==='figma'){
    const t=figmaVectorOperationTarget(e,'offset')!;expect(t).toBeDefined();const preview=previewFigmaVectorOperation(t,20,'round')!;expect(preview.width).toBeGreaterThan(100);expect(applyFigmaVectorOperation(e,t,20,'round')?.status).toBe('committed')
   }else expect(e.bakePathOffset(n.id,20,copy)).toBe(true)
   const actual=e.state.doc.nodes[e.state.selection[0]];expect(actual.kind).toBe('vector');expect(actual.width).toBeCloseTo(140,4);expect(actual.height).toBeCloseTo(120,4)
   expect(actual.bindings).toEqual({'fills.0.color':'c1'})
   if(copy)expect(e.state.doc.nodes[n.id].bindings).toEqual(n.bindings)
   rollback(e,before)
  }finally{e.dispose();interfacePreference.reset()}
 })
}
test('#6869 split disconnected paths clears inherited width/height aliases from all pieces',()=>{
 const n=node('vector',40,40,200,100);n.bindings={width:'width',height:'height'}
 n.network=contoursToNetwork([[{x:0,y:0},{x:40,y:0},{x:40,y:40},{x:0,y:40}],[{x:100,y:0},{x:140,y:0},{x:140,y:40},{x:100,y:40}]])
 const e=setup(n,'figma');const before=encodeDocumentBinary(e.authoredDocument)
 try{expect(splitVectorSelection(e)).toBe(true);expect(e.state.selection).toHaveLength(2)
  for(const id of e.state.selection){const x=e.state.doc.nodes[id];expect([x.width,x.height]).toEqual([40,40]);expect(x.bindings).toEqual({'fills.0.color':'c1'})}
  rollback(e,before)
 }finally{e.dispose();interfacePreference.reset()}
})
for(const op of ['simplify','scissors'] as const) test(`#6869 ${op} clears polygon scalar radius binding but keeps unchanged size`,()=>{
 const n=node('polygon',40,40,100,100);n.points=op==='simplify'?24:6;n.bindings={cornerRadius:'r',width:'width'}
 const e=setup(n,op==='simplify'?'figma':'sketch');const before=encodeDocumentBinary(e.authoredDocument)
 try{
  if(op==='simplify'){const t=figmaVectorOperationTarget(e,'simplify')!;expect(t).toBeDefined();expect(applyFigmaVectorOperation(e,t,100)?.status).toBe('unchanged');expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);return}
  else {const cur=e.state.doc.nodes[n.id];const edge=editablePointNetwork(cur,true).edges[0];expect(removeSketchScissorsSegment(e,cur,edge.id,'Path')).toBe(true)}
  const out=e.state.doc.nodes[n.id];expect(out.kind).toBe('vector');expect(out.width).toBe(100);expect(out.bindings).toEqual({width:'width','fills.0.color':'c1'});rollback(e,before)
 }finally{e.dispose();interfacePreference.reset()}
})

test('#6869/#7519 simplification that actually converts an unrounded primitive clears its radius and obsolete extent aliases',()=>{
 const n=node('polygon',40,40,100,100);n.points=16;n.bindings={cornerRadius:'r',width:'width'}
 const e=setup(n,'figma',0);const before=encodeDocumentBinary(e.authoredDocument)
 try{
  const t=figmaVectorOperationTarget(e,'simplify')!;expect(t).toBeDefined()
  expect(previewFigmaVectorOperation(t,50,'round')).toBeDefined()
  expect(applyFigmaVectorOperation(e,t,50)?.status).toBe('committed')
  const out=e.state.doc.nodes[n.id];expect(out.kind).toBe('vector');expect(out.width).toBe(100);expect(out.bindings).toEqual({'fills.0.color':'c1'});rollback(e,before)
 }finally{e.dispose();interfacePreference.reset()}
})
