import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { zipSync,unzipSync,strFromU8 } from 'fflate'
import { it,expect } from 'vitest'
import { Editor } from '../../engine'
import { blank,node,validateDocument,type DesignDocument } from '../../model'
import { readSketchNodeBinding,setSketchNodeBinding,sketchOrdinaryGroupBinding } from '../../sketch-node-bindings'
import { exportSketchDocument } from '../../automation/sketch'
import { parseDocumentJson } from '../../document-compact-json'
import { VectorEngine,import_sketch_json } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary,encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin,pluginBundleFromFiles,pluginBundleFromZip } from './index'

const base=new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/resources/plugin.sketchplugin/Contents/',import.meta.url)
const rel=['Sketch/manifest.json','Sketch/resources.js','Resources/World.pdf']
const files=Object.fromEntries(rel.map(s=>['Resources.sketchplugin/Contents/'+s,new Uint8Array(readFileSync(new URL(s,base)))]))
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
const fd=(d:DesignDocument)=>encodeDocumentBinary(d)
function rendered(doc:DesignDocument){
 const k=new VectorEngine()
 try {
  k.load_document(JSON.stringify(doc))
  return k.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:220,height:220,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'analytic'}))
 } finally { k.free() }
}
for(const format of ['zip','folder'])for(const reopen of [false,true])it('official packaged PDF '+[format,reopen].join(' '),async()=>{
 const d=blank('World resource on own page')
 const sentinel=node('rectangle',300,300,10,10)
 d.nodes[sentinel.id]=sentinel
 const artboard=node('frame',350,0,140,100);artboard.name='Unmarked artboard'
 const clipped=node('frame',500,0,120,100);clipped.name='Clipped marked artboard';clipped.clip=true
 d.nodes[artboard.id]=artboard;d.nodes[clipped.id]=clipped
 setSketchNodeBinding(d,clipped,sketchOrdinaryGroupBinding,'true')
 d.pages[0].children.push(sentinel.id,artboard.id,clipped.id)
 let e=new Editor(d)
 try {
  const before=fd(e.authoredDocument)
  const b=format==='zip'?await pluginBundleFromZip(zipSync(files)):await pluginBundleFromFiles(Object.entries(files).map(([name,v])=>({
   name:name.split('/').at(-1)!,webkitRelativePath:name,size:v.length,text:async()=>new TextDecoder().decode(v),arrayBuffer:async()=>v.slice().buffer,
  })))
  const run=await openPlugin(e,b,{command:'resources'});run.close()
  const next=e.authoredDocument, marker=fd(next)
  expect(next.nodes[sentinel.id]).toEqual(d.nodes[sentinel.id])
  const group=next.nodes[next.pages[0].children[3]], image=next.nodes[group.children[0]]
  expect(group).toMatchObject({kind:'frame',width:200,height:200})
  expect(readSketchNodeBinding(next,group,sketchOrdinaryGroupBinding)).toBe('true')
  expect(image).toMatchObject({width:100,height:100,transform:[1,0,0,1,50,50]})
  expect(image.fills.find(p=>p.kind==='image')?.image).toMatch(/^data:image\/png;base64,iVBOR/)
  const p=rendered(next), cold=validateDocument(decodeDocumentBinary(marker))
  expect(p.some((v,i)=>i%4===3&&v!==0)).toBe(true)
  expect(sha(rendered(cold))).toBe(sha(p))
  const native=exportSketchDocument(cold)
  const binary=new Uint8Array(Buffer.from(native.base64,'base64'))
  const entries=unzipSync(binary), pagePath=Object.keys(entries).find(k=>/^pages\/.+\.json$/.test(k))
  expect(pagePath).toBeDefined()
  const page=JSON.parse(strFromU8(entries[pagePath!]))
  const nativeGroup=page.layers.find((x:{name:string})=>x.name===group.name)
  expect(nativeGroup).toMatchObject({_class:'group',frame:{width:200,height:200}})
  for(const label of ['Unmarked artboard'])
   expect(page.layers.find((x:{name:string})=>x.name===label)).toMatchObject({_class:'artboard'})
  expect(nativeGroup.layers).toHaveLength(1)
  expect(nativeGroup.layers[0]).toMatchObject({frame:{x:50,y:50,width:100,height:100}})
  // The native writer now emits a true bitmap rather than an image fill on a shape.
  const bitmap=nativeGroup.layers[0]
  expect(bitmap).toMatchObject({_class:'bitmap',image:{_class:'MSJSONFileReference',_ref_class:'MSImageData'}})
  const ref=bitmap.image._ref as string
  expect(ref).toMatch(/^images\//)
  expect(entries[ref]).toBeDefined()
  const embedded=image.fills.find(p=>p.kind==='image')?.image
  expect(embedded).toMatch(/^data:image\/png;base64,/)
  expect(sha(entries[ref])).toBe(sha(new Uint8Array(Buffer.from(embedded!.split(',')[1],'base64'))))
  const restored=parseDocumentJson(import_sketch_json(binary)).document
  const afterPixels=rendered(restored)
  expect(sha(afterPixels)).toBe(sha(p))
  // Follow-up: actual author-created frame with clip enabled and shrunken width;
  // compare the viewport before export and cold native reimport, not its class alone.
  const clipEditor=new Editor(validateDocument(decodeDocumentBinary(marker)))
  try {
  const originalClipBytes=fd(clipEditor.authoredDocument)
  clipEditor.update([group.id],{width:80,height:80,clip:true})
  const clippedDoc=clipEditor.authoredDocument,edited=clippedDoc.nodes[group.id]
  expect(edited).toMatchObject({width:80,height:80,clip:true})
  expect(readSketchNodeBinding(clippedDoc,edited,sketchOrdinaryGroupBinding)).toBe('true')
  const clippedPixels=rendered(clippedDoc)
  const cNative=exportSketchDocument(clippedDoc)
  const cBinary=new Uint8Array(Buffer.from(cNative.base64,'base64')),cEntries=unzipSync(cBinary)
  const cp=JSON.parse(strFromU8(cEntries[Object.keys(cEntries).find(k=>/^pages\/.+\.json$/.test(k))!]))
  const wire=cp.layers.find((x:{name:string})=>x.name===group.name)
  const cRestored=parseDocumentJson(import_sketch_json(cBinary)).document
  const coldLayer=cRestored.nodes[group.id]
  const cAfter=rendered(cRestored)
  expect.soft(wire._class).toBe('artboard')
  expect.soft(coldLayer).toMatchObject({kind:'frame',clip:true,width:80,height:80})
  expect.soft(sha(cAfter)).toBe(sha(clippedPixels))
  expect(page.layers.find((x:{name:string})=>x.name==='Clipped marked artboard')).toMatchObject({_class:'artboard'})
  clipEditor.undo();expect(fd(clipEditor.authoredDocument)).toEqual(originalClipBytes)
  }finally{clipEditor.dispose()}
  e.undo();expect(fd(e.authoredDocument)).toEqual(before)
  e.redo();expect(fd(e.authoredDocument)).toEqual(marker)
  if(reopen){e.dispose();e=new Editor(cold);expect(fd(e.authoredDocument)).toEqual(marker)}
 }finally{e.dispose()}
})
