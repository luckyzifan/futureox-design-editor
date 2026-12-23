import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'
const manifest=parsePluginManifest({name:'Gradient stop aliases',id:'qa.gradient.stop.variables',api:'1.0.0',main:'main.js',editorType:['figma']})
const hash=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex')
function px(d:DesignDocument){const e=new VectorEngine();try{e.load_document(JSON.stringify(d));return hash(e.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:120,height:100,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'figma'})))}finally{e.free()}}
for(const scope of ['node','style'] as const)for(const mode of ['Light','Dark'])for(const kind of ['linear','radial','angular','diamond'] as const)test('gradient stop alias metadata '+scope+' '+mode+' '+kind,async()=>{
 const doc=blank('Gradient stop aliases');doc.schemaVersion=38;const sys=doc.designSystem=emptySystem();sys.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'};sys.activeModes.theme='Light';sys.variables.brand={name:'Brand',kind:'color',collection:'theme',values:{Light:'#ff0000',Dark:'#0000ff'}};sys.variables.accent={name:'Accent',kind:'color',collection:'theme',values:{Light:'#00ff00',Dark:'#ff00ff'}}
 const p=paint('#ff0000',kind);p.stops=[{offset:0,color:'#ff0000'},{offset:.5,color:'#777777'},{offset:1,color:'#00ff00'}]
 const f=node('frame',0,0,120,100),n=node('rectangle',10,10,80,60);n.fills=[paint('#222222'),p];f.variableModes={theme:mode};f.children=[n.id];doc.nodes={[f.id]:f,[n.id]:n};doc.pages[0].children=[f.id]
 const bindings={'fills.1.stops.0.color':'brand','fills.1.stops.2.color':'accent'}
 if(scope==='style'){sys.styles.palette={name:'Palette',kind:'paint',value:n.fills,bindings};n.styleRefs={fills:'palette'}}else n.bindings=bindings
 const e=new Editor(doc);try{
  const before=hash(encodeDocumentBinary(e.authoredDocument)),pixel=px(e.authoredDocument),report:any[]=[]
  const main=scope==='style'?"const p=figma.getStyleById('palette').paints;":`const p=figma.getNodeById('${n.id}').fills;`
  const run=await openPlugin(e,{manifest,ui:null,main:main+'figma.ui.postMessage(p);'},{onPostMessage:m=>report.push(m)});run.close()
  expect(report).toHaveLength(1);const [solid,grad]=report[0];expect(solid.boundVariables).toBeUndefined();expect(grad.gradientStops).toHaveLength(3)
  expect(grad.gradientStops[0].boundVariables).toEqual({color:{type:'VARIABLE_ALIAS',id:'brand'}})
  expect(grad.gradientStops[1].boundVariables).toBeUndefined();expect(grad.gradientStops[2].boundVariables).toEqual({color:{type:'VARIABLE_ALIAS',id:'accent'}})
  const after=encodeDocumentBinary(e.authoredDocument);expect(hash(after)).toBe(before);expect(px(e.authoredDocument)).toBe(pixel);expect(px((decodeDocumentBinary(after) as DesignDocument))).toBe(pixel)
 }finally{e.dispose()}
},60000)
