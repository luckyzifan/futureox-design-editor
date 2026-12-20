import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, node, type DesignDocument, type DesignNode } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { VectorEngine, export_sketch_json, import_sketch_json } from '../../generated/design-kernel/design_kernel'
import { parseDocumentJson } from '../../document-compact-json'
import { readSketchNodeBinding, setSketchNodeBinding } from '../../sketch-node-bindings'
import { buildSketchPluginBundle, openPlugin } from '../rich-host'

const fixed={align:'start' as const,minimumLineHeight:26,maximumLineHeight:26,spacing:0,indent:0}
const variants=[
 {command:'legacyTypesetter', number:'1', initial:'2', mode:'sketch-font-leading', initialMode:'nearest-point', gaps:[40,14]},
 {command:'constantBaselinesTypesetter', number:'2', initial:'1', mode:'nearest-point', initialMode:'sketch-font-leading', gaps:[26,26]},
] as const
function gaps(layer:DesignNode) {
 const kernel=new VectorEngine()
 try{
  kernel.load_font(readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf',import.meta.url)))
  const pose=JSON.parse(kernel.text_layout(JSON.stringify(layer))) as {lines:{start:number;end:number}[];glyphs:{cluster:number;y:number}[]}
  const y=pose.lines.map(line=>pose.glyphs.find(g=>g.cluster>=line.start&&g.cluster<line.end)!.y)
  expect(y).toHaveLength(3)
  return y.slice(1).map((v,i)=>v-y[i])
 }finally{kernel.free()}
}
it.each(variants)('Sketch authored typesetter keeps live and archived baselines: $command',async v=>{
 const setup={
  identifier:'qa.sketch.text-spacing',name:'Typesetter fixture',
  commands:[{identifier:v.command,name:'Change',script:'plugin.js',handler:'onRun'}],
 }
 const bundle=buildSketchPluginBundle(setup,new Map([['plugin.js',`
  const sketch=require('sketch')
  exports.onRun=function(){
    const active=sketch.getSelectedDocument().selectedLayers.layers
    for (const item of active){
      if(item.type==='Text')item.lineSpacing=sketch.Text.LineSpacing[${JSON.stringify(v.number==='1'?'variable':'constantBaseline')}]
    }
  }
 `]]))
 const d=blank('Typesetter compatibility'),t=node('text',5,5,170,100),r=node('rectangle',200,4,32,32),u=node('text',4,120,120,30)
 d.schemaVersion=20
 t.text='HAX\ngyp\nHAq';t.textStyle={...defaultTextStyle(),wrap:true,lineBoxBaseline:v.initialMode}
 t.textRuns=[{start:0,end:4,paragraph:fixed,fontSize:12},{start:4,end:8,paragraph:fixed,fontSize:27},{start:8,end:11,paragraph:fixed,fontSize:14}]
 u.text='Not selected'
 d.nodes={[t.id]:t,[r.id]:r,[u.id]:u};d.pages[0].children=[t.id,r.id,u.id]
 setSketchNodeBinding(d,t,'sketchLineSpacingBehaviour',v.initial)
 const editor=new Editor(d)
 try{
  editor.select([t.id,r.id])
  const before=encodeDocumentBinary(editor.authoredDocument)
  expect(gaps(editor.authoredDocument.nodes[t.id])).not.toEqual(v.gaps)
  let run=await openPlugin(editor,bundle,{command:v.command});run.close()
  const now=editor.authoredDocument,layer=now.nodes[t.id]
  expect(readSketchNodeBinding(now,layer,'sketchLineSpacingBehaviour')).toBe(v.number)
  expect(layer.textStyle?.lineBoxBaseline).toBe(v.mode)
  expect(layer.textRuns).toEqual(t.textRuns)
  expect(now.nodes[r.id]).toEqual(r);expect(now.nodes[u.id]).toEqual(u)
  expect(gaps(layer)).toEqual(v.gaps)
  const written=encodeDocumentBinary(now),cold=decodeDocumentBinary(written) as DesignDocument
  expect(readSketchNodeBinding(cold,cold.nodes[t.id],'sketchLineSpacingBehaviour')).toBe(v.number)
  expect(gaps(cold.nodes[t.id])).toEqual(v.gaps)
  const sketch=export_sketch_json(JSON.stringify(cold)),archive=unzipSync(sketch)
  const page=Object.entries(archive).find(([p])=>p.startsWith('pages/')&&p.endsWith('.json'))
  expect(JSON.parse(strFromU8(page![1])).layers[0].lineSpacingBehaviour).toBe(Number(v.number))
  const reopened=parseDocumentJson(import_sketch_json(sketch)).document as DesignDocument
  expect(gaps(reopened.nodes[t.id])).toEqual(v.gaps)
  const observer=buildSketchPluginBundle({identifier:'qa.spacing.read',name:'Read spacing',commands:[{identifier:'run',name:'Read',script:'read.js',handler:'onRun'}]},new Map([['read.js',`
    const sketch=require('sketch')
    exports.onRun=function(){
      const picked=sketch.getSelectedDocument().selectedLayers.layers.find(x=>x.type==='Text')
      sketch.UI.message('spacing:'+picked.lineSpacing)
    }
  `]]))
  const read=await openPlugin(editor,observer)
  try{expect(read.notifications).toContain('spacing:'+(v.number==='1'?'variable':'constantBaseline'))}finally{read.close()}
  const editVersion=editor.state.version
  run=await openPlugin(editor,bundle,{command:v.command});run.close()
  expect(editor.state.version).toBe(editVersion)
  editor.undo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  expect(editor.canUndo).toBe(false)
  editor.redo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(written)
 }finally{editor.dispose()}
},25000)

it.each([
 {locked:true, value:'variable', message:'Text layer or parent is locked'},
 {locked:false, value:'natural', message:'Sketch line spacing requires variable or constantBaseline'},
])('rejects unsupported or locked typesetter writes without editing: $value / locked=$locked',async x=>{
 const t=node('text',1,1,90,30)
 t.text='Immutable control'
 const parent=node('frame',0,0,100,40)
 parent.children=[t.id]
 parent.locked=x.locked
 const d=blank('Immutable control')
 d.nodes={[parent.id]:parent,[t.id]:t}
 d.pages[0].children=[parent.id]
 const bundle=buildSketchPluginBundle({identifier:'qa.spacing.reject',name:'Reject spacing',commands:[{identifier:'run',name:'Change',script:'c.js',handler:'onRun'}]},
  new Map([['c.js',`
   const sketch=require('sketch')
   exports.onRun=function(){
    const t=sketch.getSelectedDocument().selectedLayers.layers[0]
    t.lineSpacing=${JSON.stringify(x.value)}
   }
  `]]))
 const ed=new Editor(d)
 try{
  ed.select([t.id])
  const before=encodeDocumentBinary(ed.authoredDocument)
  await expect(openPlugin(ed,bundle)).rejects.toThrow(x.message)
  expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
  expect(ed.canUndo).toBe(false)
 }finally{ed.dispose()}
})
