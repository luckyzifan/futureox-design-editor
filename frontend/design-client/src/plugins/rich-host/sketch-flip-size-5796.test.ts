import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, type DesignDocument } from '../../model'
import { apply, worldMatrix } from '../../geometry'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'

const identity = 'de.apertureless.sketch-flip-size'
const command = `function onRun(ctx) {
  const item = ctx.selection.firstObject();
  const frame = item.frame();
  const x = frame.midX(), y = frame.midY();
  const w = frame.width(), h = frame.height();
  item.setWidthRespectingProportions(h);
  item.setHeightRespectingProportions(w);
  item.frame().midX = x;
  item.frame().midY = y;
}`
function render(d: DesignDocument) {
  const kernel = new VectorEngine()
  try {
    kernel.load_document(JSON.stringify(d))
    return kernel.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:400,height:400,
      view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'}))
  } finally { kernel.free() }
}
const routes = [
  {id:identity, command:'flip', visual:true},
  {id:identity, command:'other', visual:false},
  {id:'local.legacy.frame.probe', command:'flip', visual:false},
]
for(const route of routes) for(const nested of [false,true]) for(const linear of [
  [0,1,-1,0], [0,-1,-1,0], [1,0.25,0.4,1], [1,0,0,1],
] as const) test(`FlipSize scope ${route.id}/${route.command}, nested=${nested}, ${linear}`,async()=>{
  const d=blank('Visual centre');d.schemaVersion=38
  const layer=node('rectangle',105,100,96,24), parent=node('group',150,45,250,200)
  layer.transform=[...linear,105,100];layer.fills=[paint('#ED4150')]
  d.nodes[layer.id]=layer
  if(nested){parent.transform=[0,1,1,0,45,30];parent.children=[layer.id];d.nodes[parent.id]=parent;d.pages[0].children=[parent.id]}
  else d.pages[0].children=[layer.id]
  const e=new Editor(d);e.select([layer.id]);const before=e.authoredDocument
  const center=(doc:DesignDocument)=>{const l=doc.nodes[layer.id];return apply(worldMatrix(doc,l.id),{x:l.width/2,y:l.height/2})}
  const old=center(before), bytes=encodeDocumentBinary(before), pixels=render(before)
  const bundle=buildSketchPluginBundle({name:'Legacy centre test',identifier:route.id,commands:[{identifier:route.command,name:'Flip',script:'command.js',handler:'onRun'}]},new Map([['command.js',command]]))
  let run:Awaited<ReturnType<typeof openPlugin>>|undefined
  try {
    run=await openPlugin(e,bundle,{command:route.command});run.close()
    const out=e.authoredDocument,l=out.nodes[layer.id],p=center(out);expect([l.width,l.height]).toEqual([24,96]);expect(l.transform.slice(0,4)).toEqual(linear)
    if(route.visual){expect(p.x).toBeCloseTo(old.x,9);expect(p.y).toBeCloseTo(old.y,9)}
    else {expect(l.transform[4]).toBe(141);expect(l.transform[5]).toBe(64)}
    if(nested)expect(out.nodes[parent.id]).toEqual(before.nodes[parent.id])
    const after=encodeDocumentBinary(out),afterPixels=render(out);expect(encodeDocumentBinary(decodeDocumentBinary(after) as typeof out)).toEqual(after)
    expect(afterPixels.some((v,i)=>i%4===3&&v>0)).toBe(true)
    e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(bytes);expect(render(e.authoredDocument)).toEqual(pixels)
    e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after);expect(render(e.authoredDocument)).toEqual(afterPixels)
  } finally {run?.close();e.dispose()}
})
