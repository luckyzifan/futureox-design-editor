import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, type DesignDocument, type Paint } from '../../model'
import { emptySystem } from '../../design-system'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'
const manifest = parsePluginManifest({name:'Explicit gradient no-op',id:'qa.gradient.noop',api:'1.0.0',main:'main.js',editorType:['figma']})
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function pixels(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return hash(engine.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:130,height:100,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'figma'})))
  } finally { engine.free() }
}
type Scope = 'node' | 'style'
function fixture(scope: Scope, mode: 'Light'|'Dark', kind: Paint['kind'], bound = true) {
  const doc = blank('Explicit gradient'); doc.schemaVersion = 38
  const sys = doc.designSystem = emptySystem()
  sys.collections.theme = {name:'Theme',modes:['Light','Dark'],defaultMode:'Light'}
  sys.activeModes.theme = 'Light'
  sys.variables.brand = {name:'Brand',kind:'color',collection:'theme',values:{Light:'#336699',Dark:'#cc8844'}}
  const p = paint('#aa1122',kind); p.angle = 45; p.opacity = .73
  p.stops = [{offset:0,color:'#aa1122'},{offset:.37,color:'#336699'},{offset:1,color:'#f0f0f0'}]
  const c = Math.cos(Math.PI/4), s = Math.sin(Math.PI/4)
  p.transform = [c,s,-s,c,0,0]
  const frame = node('frame',0,0,130,100), layer = node('rectangle',9,11,101,43)
  frame.variableModes = {theme:mode}; frame.children = [layer.id]; layer.fills = [p]
  doc.nodes = {[frame.id]:frame,[layer.id]:layer}; doc.pages[0].children = [frame.id]
  const bindings = bound ? {'fills.0.stops.1.color':'brand'} : undefined
  if (scope === 'style') {sys.styles.palette = {name:'Palette',kind:'paint',value:[p],bindings};layer.styleRefs = {fills:'palette'}}
  else layer.bindings = bindings
  const paints = (d: DesignDocument): Paint[] => scope === 'style' ? d.designSystem!.styles.palette.value as Paint[] : d.nodes[layer.id].fills
  const alias = (d: DesignDocument) => scope === 'style' ? d.designSystem?.styles.palette.bindings?.['fills.0.stops.1.color'] : d.nodes[layer.id].bindings?.['fills.0.stops.1.color']
  const setup = scope === 'style' ? "const target=figma.getStyleById('palette');const field='paints';" : `const target=figma.getNodeById('${layer.id}');const field='fills';`
  return {doc, paints, alias, setup}
}
async function run(editor: Editor, setup: string, script: string) {
  const plugin = await openPlugin(editor,{manifest,ui:null,main:setup+script})
  plugin.close()
}
for (const scope of ['node','style'] as const) for (const mode of ['Light','Dark'] as const) for (const kind of ['linear','radial','angular','diamond'] as const) test(scope+' '+mode+' '+kind+' explicit no-op',async()=>{
  const {doc,paints,alias,setup} = fixture(scope,mode,kind)
  const editor=new Editor(doc)
  try {
    const before=encodeDocumentBinary(editor.authoredDocument), prior=pixels(editor.authoredDocument), id=paints(editor.authoredDocument)[0].id
    expect(editor.canUndo).toBe(false)
    await run(editor,setup,'target[field]=target[field];')
    const after=encodeDocumentBinary(editor.authoredDocument)
    expect(paints(editor.authoredDocument)[0].id).toBe(id)
    expect(alias(editor.authoredDocument)).toBe('brand')
    expect(hash(after)).toBe(hash(before))
    expect(editor.canUndo).toBe(false)
    expect(pixels(editor.authoredDocument)).toBe(prior)
    expect(pixels((decodeDocumentBinary(after) as DesignDocument))).toBe(prior)
  } finally {editor.dispose()}
},60000)
for (const scope of ['node','style'] as const) for (const action of ['read','unbound-noop','recolor','matrix','duplicate'] as const) test(scope+' real '+action,async()=>{
  const {doc,paints,alias,setup} = fixture(scope,'Dark','linear',action!=='unbound-noop')
  const editor=new Editor(doc)
  try {
    const before=encodeDocumentBinary(editor.authoredDocument), prior=pixels(editor.authoredDocument), id=paints(editor.authoredDocument)[0].id
    const script=action==='read'?'void target[field];':action==='unbound-noop'?'target[field]=target[field];':
      action==='recolor'?"const p=target[field][0];target[field]=[{...p,gradientStops:p.gradientStops.map((s,i)=>i===2?{...s,color:{r:0,g:85/255,b:170/255,a:1}}:{...s})}];":
      action==='matrix'?"const p=target[field][0];target[field]=[{...p,gradientTransform:[[1,0,.25],[0,1,.1]]}];":"const p=target[field][0];target[field]=[p,p];"
    await run(editor,setup,script)
    const after=encodeDocumentBinary(editor.authoredDocument), list=paints(editor.authoredDocument)
    if(action==='read'||action==='unbound-noop'){
      expect(list[0].id).toBe(id);expect(hash(after)).toBe(hash(before));expect(editor.canUndo).toBe(false)
    }else{
      if(action==='recolor')expect(list[0].stops[2].color).toBe('#0055aa')
      if(action==='matrix')expect(list[0].transform).toEqual([1,0,0,1,.25,.1])
      if(action==='duplicate'){expect(list).toHaveLength(2);expect(new Set(list.map(p=>p.id)).size).toBe(2)}
      expect(editor.canUndo).toBe(true);expect(pixels(editor.authoredDocument)).not.toBe(prior)
      expect(alias(editor.authoredDocument)).toBe('brand')
      const rendered=pixels(editor.authoredDocument);expect(pixels((decodeDocumentBinary(after) as DesignDocument))).toBe(rendered)
      editor.undo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(before))
      editor.redo();expect(hash(encodeDocumentBinary(editor.authoredDocument))).toBe(hash(after))
    }
  } finally {editor.dispose()}
},60000)
