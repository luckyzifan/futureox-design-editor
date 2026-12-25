import { expect,test } from 'vitest'
import { Editor } from './engine'
import { blank,node,paint,stroke,effect,validateDocument,type DesignNode } from './model'
import { emptySystem } from './design-system'
import { applySketchLayerStyle,resetSketchLayerStyle,updateSketchLayerStyle } from './sketch-layer-style'
import { editAssetStyles } from './sketch-shared-style'
import { interfacePreference } from './interface-preference'
import { encodeDocumentBinary,decodeDocumentBinary } from './kernel/binfmt'

const red='#ef4444',blue='#2563eb',green='#10b981'
function setup(list:DesignNode[],oldCount=1,corners=false) {
 interfacePreference.set({uiMode:'sketch'})
 const d=blank('Shared layer style');d.schemaVersion=42
 const ds=d.designSystem=emptySystem();ds.collections.c={name:'Tokens',modes:['m'],defaultMode:'m'}
 ds.variables.red={name:'Local red',kind:'color',collection:'c',values:{m:red}}
 ds.variables.w={name:'Width',kind:'number',collection:'c',values:{m:100}}
 ds.variables.radius={name:'Radius',kind:'number',collection:'c',values:{m:12}}
 ds.styles.surface={name:'Surface',kind:'paint',value:Array.from({length:oldCount},()=>paint(blue)),strokes:[],effects:[],...(corners?{sketchCorners:{enabled:true,radii:[6,6,6,6],smoothing:0,style:0,prefersConcentric:false}}:{})}
 ds.styles.border={name:'Separate border',kind:'paint',value:[paint('#111111')]}
 for(const n of list)d.nodes[n.id]=n
 d.pages[0].children=list.map(n=>n.id)
 return new Editor(validateDocument(d))
}
function shape(count:number) {
 const n=node('rectangle',0,0,100,80);n.fills=Array.from({length:count},()=>paint(red))
 n.bindings={width:'w',[`fills.${count-1}.color`]:'red'};return n
}
function verifyUndo(e:Editor,before:Uint8Array){const after=encodeDocumentBinary(e.authoredDocument);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)}
for(const count of [1,2])test(`#6868 apply style releases ${count} fill aliases and preserves geometry variable`,()=>{
 const n=shape(count);n.strokes=[stroke()];n.effects=[effect('shadow')];n.bindings={...n.bindings,'strokes.0.paint.color':'red','effects.0.color':'red','radii.0':'radius'}
 const e=setup([n],1,true);const before=encodeDocumentBinary(e.authoredDocument)
 try{expect(e.change('Apply Layer Style',d=>{applySketchLayerStyle(d.nodes[n.id],'surface',d.designSystem!.styles.surface,d)}).status).toBe('committed')
  const a=e.state.doc.nodes[n.id];expect(a.fills.map(x=>x.color)).toEqual([blue]);expect(a.strokes).toHaveLength(0);expect(a.effects).toHaveLength(0);expect(a.radii).toEqual([6,6,6,6]);expect(a.bindings).toEqual({width:'w'});expect(a.styleRefs?.fills).toBe('surface');verifyUndo(e,before)
 }finally{e.dispose();interfacePreference.reset()}
})
test('#6868 corners excluded from style preserve their own radius alias',()=>{
 const n=shape(1);n.bindings={...n.bindings,'radii.0':'radius'}
 const e=setup([n])
 try{expect(e.change('Apply',d=>{applySketchLayerStyle(d.nodes[n.id],'surface',d.designSystem!.styles.surface,d)}).status).toBe('committed')
  const a=e.state.doc.nodes[n.id];expect(a.fills[0].color).toBe(blue);expect(a.radii[0]).toBe(12);expect(a.bindings).toEqual({width:'w','radii.0':'radius'})
 }finally{e.dispose();interfacePreference.reset()}
})
test('#6868 reset overridden layer style keeps separately referenced stroke aliases',()=>{
 const n=shape(2);n.sketchLayerStyleOverridden=true;n.styleRefs={fills:'surface',strokes:'border'};n.strokes=[stroke(red)];n.bindings={...n.bindings,'strokes.0.paint.color':'red'}
 const e=setup([n]);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{expect(resetSketchLayerStyle(e)).toBe(true);const a=e.state.doc.nodes[n.id];expect(a.fills[0].color).toBe(blue);expect(a.bindings).toEqual({width:'w','strokes.0.paint.color':'red'});expect(a.styleRefs?.strokes).toBe('border');verifyUndo(e,before)
 }finally{e.dispose();interfacePreference.reset()}
})
for(const method of ['update','edit'] as const)test(`#6868 ${method} shrinking a local layer style clears only overwritten consumer bindings atomically`,()=>{
 const a=shape(2),b=shape(2),source=node('rectangle',0,0,100,80)
 for(const n of [a,b,source])n.styleRefs={fills:'surface'}
 a.bindings={width:'w','fills.0.color':'red'};source.sketchLayerStyleOverridden=true;source.fills=[paint(green)]
 const e=setup([a,b,source],2);e.select([source.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{if(method==='update')expect(updateSketchLayerStyle(e)).toBe(true)
  else expect(editAssetStyles(e,e.authoredDocument,['surface'],s=>{s.value=[paint(green)]})).toBe(true)
  for(const n of [a,b]){const x=e.state.doc.nodes[n.id];expect(x.fills.map(f=>f.color)).toEqual([green]);expect(x.bindings).toEqual({width:'w'})}
  expect((e.state.doc.designSystem!.styles.surface.value as unknown[])).toHaveLength(1)
  verifyUndo(e,before)
 }finally{e.dispose();interfacePreference.reset()}
})
