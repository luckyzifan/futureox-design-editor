import {strToU8,zipSync} from 'fflate'
import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {setSketchNodeBinding,readSketchNodeBinding} from '../../sketch-node-bindings'
import {sketchFrameAdjustsContent,sketchFrameContentPatches} from '../../sketch-frame-resize'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromZip} from './index'
async function bundle(code:string){
 const root='Test.sketchplugin/Contents/Sketch/'
 return pluginBundleFromZip(zipSync({
  [root+'manifest.json']:strToU8(JSON.stringify({name:'Native frame flag',identifier:'qa.sketch.native.frame.flag',commands:[{identifier:'run',name:'Run',script:'main.js'}]})),
  [root+'main.js']:strToU8(`function onRun(context){const sketch=require('sketch'),doc=sketch.getSelectedDocument(),a=doc.selectedLayers.layers[0],native=a.sketchObject; ${code}}`)
 }))
}
it('legacy native frame adjusts-content shares authored flag, is undoable, and preserves other flags/children',async()=>{
 const d=blank('Artboard'),f=node('frame',0,0,200,200),r=node('rectangle',20,20,50,50),outside=node('rectangle',250,0,20,20)
 f.children=[r.id];d.nodes={[f.id]:f,[r.id]:r,[outside.id]:outside};d.pages[0].children=[f.id,outside.id];setSketchNodeBinding(d,f,'sketchLayerFlags',JSON.stringify({resizesContent:true,allowsOverrides:false}))
 const e=new Editor(d);e.select([f.id])
 try{
  const before=encodeDocumentBinary(e.authoredDocument)
  const noop=await openPlugin(e,await bundle("if(native.resizesContent()!==true)throw Error('initial');native.setResizesContent(true)"),{command:'run'});noop.close()
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
  const run=await openPlugin(e,await bundle("native.setResizesContent(false);if(native.resizesContent()!==false)throw Error('live projection');if(typeof doc.pages[0].layers[1].sketchObject.resizesContent!=='undefined')throw Error('shape methods leaked')"),{command:'run'});run.close()
  const now=e.authoredDocument;expect(sketchFrameAdjustsContent(now,now.nodes[f.id])).toBe(false)
  expect(JSON.parse(readSketchNodeBinding(now,now.nodes[f.id],'sketchLayerFlags')!)).toEqual({resizesContent:false,allowsOverrides:false})
  expect(now.nodes[r.id]).toEqual(r);expect(now.nodes[outside.id]).toEqual(outside)
  expect(sketchFrameContentPatches(now,f.id,{width:400,height:300})).toBeDefined()
  const fd=encodeDocumentBinary(now),cold=validateDocument(decodeDocumentBinary(fd))
  expect(sketchFrameAdjustsContent(cold,cold.nodes[f.id])).toBe(false);expect(encodeDocumentBinary(cold)).toEqual(fd)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)
 }finally{e.dispose()}
})
it.each(['invalid','locked'] as const)('does not modify authored flag on %s input',async variant=>{
 const d=blank(),f=node('frame',0,0,200,200);f.locked=variant==='locked';d.nodes[f.id]=f;d.pages[0].children=[f.id]
 const e=new Editor(d)
 try{
  // The locked layer is selected through the guest lookup, not an unsupported editor selection.
  const before=encodeDocumentBinary(e.authoredDocument)
  const code=`const n=doc.getLayerWithID('${f.id}').sketchObject;n.setResizesContent(${variant==='invalid'?"'false'":"false"})`
  const root='Test.sketchplugin/Contents/Sketch/'
  const p=await pluginBundleFromZip(zipSync({[root+'manifest.json']:strToU8(JSON.stringify({name:'Reject flag',identifier:'qa.reject.flag',commands:[{identifier:'run',name:'Run',script:'main.js'}]})),[root+'main.js']:strToU8(`function onRun(){const sketch=require('sketch'),doc=sketch.getSelectedDocument();${code}}`)}))
  await expect(openPlugin(e,p,{command:'run'})).rejects.toThrow()
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{e.dispose()}
})
