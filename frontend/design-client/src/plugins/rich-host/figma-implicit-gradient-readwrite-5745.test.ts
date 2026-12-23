import {createHash} from 'node:crypto'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint,type DesignDocument,type Paint} from '../../model'
import {emptySystem} from '../../design-system'
import {VectorEngine} from '../../generated/design-kernel/design_kernel'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
const manifest=parsePluginManifest({name:'Implicit gradient controls',id:'qa.gradient.implicit',api:'1.0.0',main:'main.js',editorType:['figma']})
const hash=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex')
function px(d:DesignDocument){const e=new VectorEngine();try{e.load_document(JSON.stringify(d));return hash(e.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:120,height:100,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'figma'})))}finally{e.free()}}
function fixture(kind:Paint['kind'],angle:number,scope:'node'|'style'){
 const doc=blank('Gradient');doc.schemaVersion=38;const p=paint('#ff0000',kind);p.angle=angle;p.stops=[{offset:0,color:'#ff0000'},{offset:.4,color:'#00ff00'},{offset:1,color:'#ffffff'}];p.opacity=.7
 const layer=node('rectangle',10,10,80,60);layer.fills=[p];doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
 if(scope==='style'){doc.designSystem=emptySystem();doc.designSystem.styles.palette={name:'Palette',kind:'paint',value:[p]};layer.styleRefs={fills:'palette'}}
 return {doc,p,layer}
}
async function run(editor:Editor,scope:'node'|'style',id:string,action:string){
 const init=scope==='node'?`const target=figma.getNodeById('${id}');const field='fills';`:"const target=figma.getStyleById('palette');const field='paints';"
 const h=await openPlugin(editor,{manifest,ui:null,main:init+action});h.close()
}
for(const kind of ['linear','radial','angular','diamond'] as const)for(const angle of [0,45,90])for(const scope of ['node','style'] as const)test('implicit gradient identity '+kind+' '+angle+' '+scope,async()=>{
 const {doc,layer}=fixture(kind,angle,scope),editor=new Editor(doc)
 try{const before=hash(encodeDocumentBinary(editor.authoredDocument)),pixel=px(editor.authoredDocument)
  await run(editor,scope,layer.id,'target[field]=target[field];')
  const bytes=encodeDocumentBinary(editor.authoredDocument)
  expect(hash(bytes)).toBe(before);expect(px(editor.authoredDocument)).toBe(pixel);expect(px((decodeDocumentBinary(bytes) as DesignDocument))).toBe(pixel)
 }finally{editor.dispose()}
},60000)
for(const scope of ['node','style'] as const)for(const action of ['recolor','explicit-matrix','duplicate'] as const)test('gradient edit preserves real intent '+scope+' '+action,async()=>{
 const {doc,layer,p}=fixture('linear',90,scope),editor=new Editor(doc);try{
  const before=hash(encodeDocumentBinary(editor.authoredDocument))
  const script=action==='recolor'?"const f=target[field][0];const stops=f.gradientStops.map((s,i)=>i===1?{...s,color:{r:0,g:0,b:1,a:1}}:s);target[field]=[{...f,gradientStops:stops}];":action==='explicit-matrix'?"const f=target[field][0];target[field]=[{...f,gradientTransform:[[1,0,.25],[0,1,.1]]}];":"const f=target[field][0];target[field]=[f,f];"
  await run(editor,scope,layer.id,script)
  const actual=editor.authoredDocument,bytes=encodeDocumentBinary(actual),paints=scope==='node'?actual.nodes[layer.id].fills:actual.designSystem!.styles.palette.value as Paint[]
  const ref=structuredClone(doc);const list=scope==='node'?ref.nodes[layer.id].fills:ref.designSystem!.styles.palette.value as Paint[]
  if(action==='recolor'){list[0].stops[1].color='#0000ff';expect(paints[0].transform).toBeUndefined();expect(paints[0].angle).toBe(90)}
  if(action==='explicit-matrix'){list[0].transform=[1,0,0,1,.25,.1];list[0].angle=0;expect(paints[0].transform).toEqual(list[0].transform)}
  if(action==='duplicate'){list.push({...structuredClone(p),id:'different-paint'});expect(paints).toHaveLength(2);expect(new Set(paints.map(x=>x.id)).size).toBe(2);expect(paints.every(x=>x.transform===undefined&&x.angle===90)).toBe(true)}
  expect(px(actual)).toBe(px(ref));expect(px((decodeDocumentBinary(bytes) as DesignDocument))).toBe(px(ref))
  editor.undo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(before);editor.redo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(bytes))
 }finally{editor.dispose()}
},60000)
