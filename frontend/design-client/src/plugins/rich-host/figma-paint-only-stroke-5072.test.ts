import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,stroke,validateDocument} from '../../model'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
const manifest=parsePluginManifest({name:'Figma paint-only stroke',id:'qa.stroke.paint-only',api:'1.0.0',main:'code.js',editorType:['figma']})
for(const reverse of [false,true])it('preserves each consumer geometry on attach, recolor and detach '+reverse,async()=>{
 const d=blank('Paint-only stroke'),a=node('rectangle',10,10,40,40),b=node('rectangle',70,10,40,40),c=node('rectangle',130,10,40,40)
 a.strokes=[{...stroke('#ff0000',7),align:'inside',dash:'4 3',cap:'butt',join:'bevel'}]
 b.strokes=[{...stroke('#00ff00',3),align:'outside',dash:'8 2',cap:'square',join:'miter'}]
 c.strokes=[]
 for(const n of [a,b,c])d.nodes[n.id]=n;d.pages[0].children=[a.id,b.id,c.id]
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument),obs:any[]=[]
 try{
  const program=`
   const a=figma.getNodeById('${a.id}'),b=figma.getNodeById('${b.id}'),c=figma.getNodeById('${c.id}')
   const style=figma.createPaintStyle();style.name='Shared paint';style.paints=[{type:'SOLID',color:{r:0,g:0,b:1}}]
   for(const n of [${reverse?'b,a':'a,b'},c])n.strokeStyleId=style.id
   const props=n=>({weight:n.strokeWeight,align:n.strokeAlign,dash:n.dashPattern,join:n.strokeJoin,cap:n.strokeCap,color:n.strokes[0].color})
   figma.ui.postMessage({style:style.id,first:[props(a),props(b),props(c)]})
   style.paints=[{type:'SOLID',color:{r:0,g:1,b:1}}]
   figma.ui.postMessage({second:[props(a),props(b),props(c)]})
   b.strokeStyleId=''
   figma.ui.postMessage({third:[props(a),props(b),props(c)],bStyle:b.strokeStyleId})
   figma.closePlugin()
  `
  const h=await openPlugin(e,{manifest,ui:null,main:program},{onPostMessage:m=>obs.push(m)});h.close()
  expect(obs).toHaveLength(3)
  for(const phase of [obs[0].first,obs[1].second,obs[2].third]){
   expect(phase[0]).toMatchObject({weight:7,align:'INSIDE',dash:[4,3],join:'BEVEL',cap:'NONE'})
   expect(phase[1]).toMatchObject({weight:3,align:'OUTSIDE',dash:[8,2],join:'MITER',cap:'SQUARE'})
   expect(phase[2].weight).toBe(1)
  }
  expect(obs[0].first[0].color).toEqual({r:0,g:0,b:1});expect(obs[1].second[0].color).toEqual({r:0,g:1,b:1})
  expect(obs[2].bStyle).toBe('')
  const after=encodeDocumentBinary(e.authoredDocument),cold=validateDocument(decodeDocumentBinary(after)),shared=cold.designSystem!.styles[obs[0].style]
  expect(shared.strokes?.length??0).toBe(0)
  for(const n of [a,b]){const actual=cold.nodes[n.id].strokes[0],original=n.strokes[0];expect(actual).toMatchObject({width:original.width,align:original.align,cap:original.cap,join:original.join,dash:original.dash});expect(actual.paint.color).toBe('#00ffff')}
  expect(cold.nodes[b.id].styleRefs?.strokes).toBeUndefined()
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{e.dispose()}
})
