import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, stroke, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { figmaColorToDocumentColor } from './colors'
import { openPlugin, parsePluginManifest } from './index'
const manifest=parsePluginManifest({name:'Style opacity control',id:'qa.style.opacity.control',api:'1.0.0',main:'main.js',editorType:['figma']})
const hash=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex')
function pixel(d:DesignDocument){const e=new VectorEngine();try{e.load_document(JSON.stringify(d));return hash(e.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:120,height:100,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'figma'})))}finally{e.free()}}
const red=figmaColorToDocumentColor({r:1,g:0,b:0,a:.25}),blue=figmaColorToDocumentColor({r:0,g:0,b:1,a:.5})
for(const op of ['opacity-only','color-and-opacity','plain','native-full-style'] as const)test('paint style binding compatibility control '+op,async()=>{
 const doc=blank('Style opacity');doc.schemaVersion=38;const sys=doc.designSystem=emptySystem();sys.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'};sys.activeModes.theme='Light'
 sys.variables.brand={name:'Brand',kind:'color',collection:'theme',values:{Light:red,Dark:blue}};sys.variables.fade={name:'Fade',kind:'number',collection:'theme',values:{Light:.25,Dark:.7}}
 sys.styles.palette={name:'Palette',kind:'paint',value:[paint('#ff0000')]}
 if(op==='native-full-style')sys.styles.palette.strokes=[{...stroke('#ff0000',5),align:'inside',cap:'butt',join:'bevel',dash:'2 3'}]
 const f=node('frame',0,0,120,100),n=node('rectangle',10,10,60,60);n.fills=[paint('#ff0000')];n.styleRefs=op==='native-full-style'?{strokes:'palette'}:{fills:'palette'};f.variableModes={theme:'Dark'};f.children=[n.id];doc.nodes={[f.id]:f,[n.id]:n};doc.pages[0].children=[f.id]
 const editor=new Editor(doc);try{
  const before=hash(encodeDocumentBinary(editor.authoredDocument)),reports:any[]=[]
  const cmd=op==='opacity-only'?"p=figma.variables.setBoundVariableForPaint(p,'opacity',figma.variables.getVariableById('fade'));":op==='color-and-opacity'?"p=figma.variables.setBoundVariableForPaint(p,'color',figma.variables.getVariableById('brand'));p=figma.variables.setBoundVariableForPaint(p,'opacity',figma.variables.getVariableById('fade'));":"p.color={r:0,g:1,b:0};"
  const h=await openPlugin(editor,{manifest,ui:null,main:`const s=figma.getStyleById('palette');let p=s.paints[0];${cmd}s.paints=[p];figma.ui.postMessage({paints:s.paints,bound:s.boundVariables});`},{onPostMessage:x=>reports.push(x)});h.close()
  const actual=editor.authoredDocument,bytes=encodeDocumentBinary(actual),style=actual.designSystem!.styles.palette,expected=structuredClone(doc)
  if(op==='opacity-only'||op==='color-and-opacity'){expected.nodes[n.id].styleRefs=undefined;expected.nodes[n.id].fills=[{...paint(op==='color-and-opacity'?blue:'#ff0000'),opacity:.7}]}
  else {expected.designSystem!.styles.palette.value=[paint('#00ff00')];if(op==='native-full-style')expected.designSystem!.styles.palette.strokes![0].paint=paint('#00ff00')}
  console.log('STYLE_OPACITY_CONTROL',JSON.stringify({op,reports,bindings:style.bindings,pixel:pixel(actual),reference:pixel(expected),stroke:style.strokes?.[0]}))
  expect(pixel(actual)).toBe(pixel(expected));expect(pixel((decodeDocumentBinary(bytes) as DesignDocument))).toBe(pixel(expected))
  if(op==='opacity-only'||op==='color-and-opacity'){expect(style.bindings?.['fills.0.opacity']).toBe('fade');expect(reports[0].paints[0].boundVariables.opacity.id).toBe('fade');if(op==='color-and-opacity')expect(style.bindings?.['fills.0.color']).toBe('brand')}
  else expect(style.bindings).toBeUndefined()
  if(op==='native-full-style')expect(style.strokes?.[0]).toMatchObject({width:5,align:'inside',cap:'butt',join:'bevel',dash:'2 3'})
  editor.undo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(before);editor.redo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(bytes))
 }finally{editor.dispose()}
},60000)
