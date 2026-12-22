import { expect,it } from 'vitest'
import { Editor } from '../../engine'
import { blank,node,paint,validateDocument } from '../../model'
import { encodePngDataUri } from '../../png-rgba'
import { setSketchNodeBinding,readSketchNodeBinding } from '../../sketch-node-bindings'
import { export_sketch_json,import_sketch_json } from '../../generated/design-kernel/design_kernel'
import { parseDocumentJson } from '../../document-compact-json'
import { encodeDocumentBinary,decodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle } from './sketch-plugin'
import { openPlugin,parsePluginManifest } from './index'
const image=encodePngDataUri(2,2,new Uint8Array([255,0,0,255,0,255,0,255,0,0,255,255,150,180,200,255]))
const bundle=buildSketchPluginBundle({name:'Bitmap semantic probe',identifier:'qa.sketch.bitmap.semantic',commands:[{identifier:'run',name:'Run',script:'probe.js',handler:'onRun'}]},new Map([['probe.js',`
function onRun(context) {
 const sketch=require('sketch'),doc=sketch.getSelectedDocument();
 const selected=context.selection.map(layer=>({name:String(layer.name()),id:String(layer.objectID()),legacy:String(layer.className()),bitmapMember:layer.isMemberOfClass(MSBitmapLayer),bitmapKind:layer.isKindOfClass(MSBitmapLayer)}));
 for(const row of selected)row.modern=doc.getLayerWithID(row.id).type;
 figma.ui.postMessage({selected,found:sketch.find('Image').map(layer=>layer.id),shapes:sketch.find('ShapePath').map(layer=>layer.id)})
}
`]]))
it.each(['native-model','actual-sketch-archive','cold-fd'] as const)('bitmap identity differs from a shape with an image fill (%s)',async mode=>{
 const source=blank('bitmap type'),b=node('rectangle',10,10,40,30),f=node('rectangle',70,10,40,30)
 b.name='Bitmap';f.name='Image-filled shape';b.fills=[{...paint('#ffffff','image'),image,fit:'stretch'}];f.fills=[{...paint('#ffffff','image'),image}]
 source.nodes[b.id]=b;source.nodes[f.id]=f;source.pages[0].children=[b.id,f.id]
 setSketchNodeBinding(source,b,'sketchSourceBitmap','true')
 const doc = mode === 'native-model' ? source : validateDocument(mode === 'cold-fd'
   ? decodeDocumentBinary(encodeDocumentBinary(source))
   : parseDocumentJson<{ document: unknown }>(import_sketch_json(export_sketch_json(JSON.stringify(source)))).document)
 const bmp=Object.values(doc.nodes).find(n=>n.name==='Bitmap')!,shape=Object.values(doc.nodes).find(n=>n.name==='Image-filled shape')!
 expect(readSketchNodeBinding(doc,bmp,'sketchSourceBitmap')).toBe('true')
 expect(readSketchNodeBinding(doc,shape,'sketchSourceBitmap')).not.toBe('true')
 const e=new Editor(doc);e.select([bmp.id,shape.id]);const before=encodeDocumentBinary(e.authoredDocument),posts:unknown[]=[]
 try {
  const r=await openPlugin(e,bundle,{onPostMessage:m=>posts.push(m)});r.close()
  expect(posts[0]).toEqual({selected:[{name:'Bitmap',id:bmp.id,legacy:'MSBitmapLayer',modern:'Image',bitmapMember:true,bitmapKind:true},{name:'Image-filled shape',id:shape.id,legacy:'MSShapeGroup',modern:'ShapePath',bitmapMember:false,bitmapKind:false}],found:[bmp.id],shapes:[shape.id]})
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  const figmaPosts: unknown[]=[]
  const fRun=await openPlugin(e,{manifest:parsePluginManifest({name:'Unchanged Figma rectangle',id:'qa.figma.bitmap.scope',api:'1.0.0',editorType:['figma'],main:'probe.js'}),ui:null,main:`const n=figma.getNodeById(${JSON.stringify(bmp.id)});figma.ui.postMessage({type:n.type,sketchMarker:typeof n.sketchSourceBitmap});figma.closePlugin()`},{onPostMessage:m=>figmaPosts.push(m)})
  fRun.close();expect(figmaPosts).toEqual([{type:'RECTANGLE',sketchMarker:'undefined'}])
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose()}
})
