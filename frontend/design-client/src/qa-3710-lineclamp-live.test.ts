import { expect,test } from 'vitest'
import { readFileSync } from 'node:fs'
import { Editor } from './engine'
import { blank,node,defaultTextStyle,validateDocument,type DesignDocument,type DesignNode } from './model'
import { applyWholeTextStyle } from './text'
import { VectorEngine, export_fig_report_json, forma_encode_json, forma_decode_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { prepareDocumentForEditing } from './kernel/picking'
import { parseDocumentJson } from './document-compact-json'
function fixture(){
 const d=blank('Live instance max lines');d.schemaVersion=37
 const master=node('frame',0,0,108,120);master.component={variants:{},properties:{}};master.name='Master'
 // Use Figma's line-box convention to isolate clamp fidelity from cross-format baseline conversion.
 const label=node('text',0,0,108,120);label.name='Label';label.text='alpha beta gamma delta epsilon zeta';label.fontSize=20
 label.textStyle={...defaultTextStyle(),wrap:true,truncation:'ending',maxLines:1,lineBoxBaseline:'figma-pixel-leading'};master.children=[label.id]
 const i=node('frame',140,0,108,120);i.name='Instance';i.instance={componentId:master.id,overrides:{},propertyValues:{}}
 d.nodes={[master.id]:master,[label.id]:label,[i.id]:i};d.pages[0].children=[master.id,i.id]
 return validateDocument(d)
}
function materialized(d:DesignDocument){
 const owners=Object.values(d.nodes).filter(n=>n.instance&&!n.instanceOrigin);expect(owners).toHaveLength(1);const owner=owners[0]
 const text=Object.values(d.nodes).find(n=>n.kind==='text'&&n.instanceOrigin?.owner===owner.id)!
 expect(text).toBeDefined();return text
}
function shape(value:DesignNode){
 const engine=new VectorEngine()
 try{
  engine.load_font(readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url)))
  const doc=blank('Isolated text');doc.schemaVersion=37
  const n=node('text',0,0,value.width,value.height);n.text=value.text;n.fontSize=value.fontSize;n.textStyle=structuredClone(value.textStyle);n.fills=structuredClone(value.fills);n.textRuns=structuredClone(value.textRuns)
  doc.nodes[n.id]=n;doc.pages[0].children=[n.id];engine.load_document(JSON.stringify(doc))
  return {lines:JSON.parse(engine.text_layout(JSON.stringify(n))).lines.length,pixels:engine.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:108,height:120,view:{x:0,y:0,zoom:1},grid:false,transparent:true}))}
 }finally{engine.free()}
}
test.each(['ending','disabled'])('live instance clears clamp mode %s, FD and FIG preserve CPU line output',mode=>{
 const editor=new Editor(prepareDocumentForEditing(fixture()))
 try{
  const first=materialized(editor.state.doc);expect(shape(first).lines).toBe(1)
  editor.updateProperties([first.id], n=>applyWholeTextStyle(n,mode==='ending'?{maxLines:undefined}:{maxLines:undefined,truncation:undefined}), 'Clear line clamp')
  const current=materialized(editor.state.doc);expect(current.textStyle?.maxLines).toBeUndefined();expect(current.textStyle?.truncation).toBe(mode==='ending'?'ending':undefined)
  const actual=shape(current);expect(actual.lines).toBeGreaterThan(2)
  const authored=editor.authoredDocument
  const fd=prepareDocumentForEditing(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(authored)))))
  const [bytes,omitted]=export_fig_report_json(JSON.stringify(authored),undefined,undefined) as [Uint8Array,string[]];expect(omitted).toEqual([])
  const fig=prepareDocumentForEditing(importFig(bytes).document)
  for(const [format,d] of [['FD',fd],['FIG',fig]] as const){
   const restored=materialized(d);expect(restored.textStyle?.maxLines).toBeUndefined()
   const result=shape(restored);expect(result.lines,format).toBe(actual.lines);expect(result.pixels,format).toEqual(actual.pixels)
  }
 }finally{editor.dispose()}
})
