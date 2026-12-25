import {expect,test} from 'vitest'
import {Editor} from './engine'
import {blank,node,paint,validateDocument,defaultTextStyle} from './model'
import {emptySystem} from './design-system'
import {applySketchTextStyle,resetSketchTextStyle,isSketchTextStyleOverridden} from './sketch-text-style'
import {interfacePreference} from './interface-preference'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
const red='#ef4444',dark='#0f172a'
function setup(count:number,includeColor:boolean,linked=false){
 interfacePreference.set({uiMode:'sketch'})
 const d=blank('Text Style aliases');d.schemaVersion=42
 const t=node('text',0,0,200,60);t.text='Hello';t.fontSize=28;t.textStyle={...defaultTextStyle(),weight:700};t.fills=Array.from({length:count},()=>paint(red))
 t.textRuns=[{start:0,end:5,color:red}]
 t.bindings={width:'w',fontSize:'size','textStyle.weight':'weight',[`fills.${count-1}.color`]:'red','textRuns.0.color':'red'}
 if(linked){t.styleRefs={textStyle:'caption'};t.sketchTextStyleOverridden=true}
 const s=d.designSystem=emptySystem();s.collections.c={name:'Tokens',modes:['m'],defaultMode:'m'}
 for(const [id,v] of Object.entries({w:200,size:28,weight:700}))s.variables[id]={name:id,kind:'number',collection:'c',values:{m:v}}
 s.variables.red={name:'Red',kind:'color',collection:'c',values:{m:red}}
 s.styles.caption={name:'Caption',kind:'text',value:{fontSize:12,weight:400,color:dark,includeColor,includeAlignment:false}}
 d.nodes[t.id]=t;d.pages[0].children=[t.id]
 const e=new Editor(validateDocument(d));e.select([t.id]);return {e,id:t.id}
}
for(const count of [1,2])for(const linked of [false,true])for(const includeColor of [true,false]){
 test(`#6868 text styles count=${count} reset=${linked} color=${includeColor}`,()=>{
  const {e,id}=setup(count,includeColor,linked);const before=encodeDocumentBinary(e.authoredDocument)
  try{
   if(linked)expect(resetSketchTextStyle(e)).toBe(true)
   else expect(e.change('Apply Caption',d=>{applySketchTextStyle(d,d.nodes[id],'caption',d.designSystem!.styles.caption)}).status).toBe('committed')
   const n=e.state.doc.nodes[id];expect(n.fontSize).toBe(12);expect(n.textStyle?.weight).toBe(400)
   expect(n.fills.map(x=>x.color)).toEqual(includeColor?[dark]:Array(count).fill(red))
   expect(n.bindings).toEqual({width:'w',...(!includeColor?{[`fills.${count-1}.color`]:'red','textRuns.0.color':'red'}:{})})
   if(includeColor)expect(n.textRuns?.some(run=>run.color===red)).not.toBe(true)
   else expect(n.textRuns?.[0]?.color).toBe(red)
   expect(n.styleRefs?.textStyle).toBe('caption');expect(isSketchTextStyleOverridden(e.state.doc,n)).toBe(false)
   const after=encodeDocumentBinary(e.authoredDocument);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
   e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
  }finally{e.dispose();interfacePreference.reset()}
 })
}
