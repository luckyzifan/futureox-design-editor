import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { figmaColorToDocumentColor } from './colors'
import { openPlugin, parsePluginManifest } from './index'

const manifest=parsePluginManifest({name:'Paint style alpha and index controls',id:'qa.style.paint.edges',api:'1.0.0',main:'main.js',editorType:['figma']})
const hash=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex')
function pixel(d:DesignDocument){const e=new VectorEngine();try{e.load_document(JSON.stringify(d));return hash(e.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:120,height:100,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'figma'})))}finally{e.free()}}
const value=figmaColorToDocumentColor,red=value({r:1,g:0,b:0,a:.25}),blue=value({r:0,g:0,b:1,a:.5}),green='#00ff00',magenta='#ff00ff'
for(const op of ['read','roundtrip','unbind','replace','new','shrink','invalid'] as const)test('paint style aliases alpha, index and atomic failure '+op,async()=>{
 const doc=blank('Style alpha');doc.schemaVersion=38;const sys=doc.designSystem=emptySystem();sys.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'};sys.activeModes.theme='Light'
 sys.variables.brand={name:'Brand',kind:'color',collection:'theme',values:{Light:red,Dark:blue}};sys.variables.accent={name:'Accent',kind:'color',collection:'theme',values:{Light:green,Dark:magenta}}
 sys.styles.palette={name:'Palette',kind:'paint',value:[{...paint('#ff0000'),opacity:.5}],bindings:{'fills.0.color':'brand'}}
 if(op==='shrink'){(sys.styles.palette.value as any[]).push(paint(green));sys.styles.palette.bindings!['fills.1.color']='accent'}
 const frame=node('frame',0,0,120,100),layer=node('rectangle',10,10,80,60);layer.fills=[paint('#ff0000')];layer.styleRefs={fills:'palette'};frame.variableModes={theme:'Dark'};frame.children=[layer.id];doc.nodes={[frame.id]:frame,[layer.id]:layer};doc.pages[0].children=[frame.id]
 const editor=new Editor(doc)
 try{
  const before=hash(encodeDocumentBinary(editor.authoredDocument)),beforePixel=pixel(editor.authoredDocument),report:any[]=[]
  const action=op==='read'?'':op==='roundtrip'?'s.paints=s.paints;':op==='unbind'?"s.paints=[figma.variables.setBoundVariableForPaint(s.paints[0],'color',null)];":op==='replace'?"s.paints=[figma.variables.setBoundVariableForPaint(s.paints[0],'color',figma.variables.getVariableById('accent'))];":op==='new'?"s=figma.createPaintStyle();s.paints=[figma.variables.setBoundVariableForPaint({type:'SOLID',color:{r:1,g:0,b:0}},'color',figma.variables.getVariableById('brand'))];n.fillStyleId=s.id;":op==='shrink'?'s.paints=[s.paints[1]];':"s.paints=[{...s.paints[0],boundVariables:{color:{type:'VARIABLE_ALIAS',id:'missing'}}}];"
  let error=''
  try{const run=await openPlugin(editor,{manifest,ui:null,main:`let s=figma.getStyleById('palette');const n=figma.getNodeById('${layer.id}');${action}figma.ui.postMessage({id:s.id,paints:s.paints,bound:s.boundVariables});`},{onPostMessage:m=>report.push(m)});run.close()}catch(x){error=String(x)}
  const actual=editor.authoredDocument,bytes=encodeDocumentBinary(actual),ref=actual.nodes[layer.id].styleRefs?.fills,style=actual.designSystem?.styles[ref!],palette=style?.value as any[]
  console.log('ALPHA_STYLE_CONTROL',JSON.stringify({op,error,report,binding:style?.bindings,opacity:palette?.map(p=>p.opacity),beforePixel,actualPixel:pixel(actual)}))
  if(op==='invalid'){expect(error).not.toBe('');expect(hash(bytes)).toBe(before);return}
  expect(error).toBe('');expect(report).toHaveLength(1);const expected=structuredClone(doc);expected.nodes[layer.id].styleRefs=undefined
  if(op==='replace'||op==='shrink'){expect(style?.bindings).toEqual({'fills.0.color':'accent'});expected.nodes[layer.id].fills=[paint(magenta)];expect(report[0].bound.color[0].id).toBe('accent')}
  else if(op==='unbind'){expect(style?.bindings).toBeUndefined();expect(report[0].bound).toEqual({});expected.nodes[layer.id].fills=[{...paint('#ff0000'),opacity:.125}]}
  else {expect(style?.bindings).toEqual({'fills.0.color':'brand'});expect(palette[0].opacity).toBeCloseTo(op==='new'?1:.5,6);expect(report[0].paints[0].opacity).toBeCloseTo(op==='new' ? 0.25 : 0.125,4);expect(report[0].bound.color[0].id).toBe('brand');expected.nodes[layer.id].fills=[{...paint(blue),opacity:op==='new'?1:.5}]}
  expect(pixel(actual)).toBe(pixel(expected));expect(pixel((decodeDocumentBinary(bytes) as DesignDocument))).toBe(pixel(expected))
  if(op==='read'||op==='roundtrip')expect(hash(bytes)).toBe(before)
  else{editor.undo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(before);editor.redo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(bytes))}
 }finally{editor.dispose()}
},60000)
