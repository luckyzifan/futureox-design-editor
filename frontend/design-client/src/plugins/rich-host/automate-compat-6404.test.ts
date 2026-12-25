import {expect,test} from 'vitest'
import {zipSync,strToU8} from 'fflate'
import {Editor} from '../../engine'
import {blank,node,uid} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {pluginBundleFromZip,openPlugin} from './index'
import {readSketchMaskState} from './sketch-masking'
function makeBundle(code:string,id='qa.sketch.compat',command='run'){
 const m={name:'Local compatibility',identifier:id,version:'1.0',commands:[{name:'Run',identifier:command,script:'code.js',handler:'onRun'}]}
 return pluginBundleFromZip(zipSync({'Example.sketchplugin/Contents/Sketch/manifest.json':strToU8(JSON.stringify(m)),'Example.sketchplugin/Contents/Sketch/code.js':strToU8(code)}))
}
const command='toggle_mask_for_selected_layers', id='com.ashung.hung.automate_sketch'
test('Automate native mask callable toggles on/off and exact undo/redo',async()=>{
 const d=blank(),a=node('rectangle',0,0,40,40),b=node('rectangle',20,20,40,40);d.nodes[a.id]=a;d.nodes[b.id]=b;d.pages[0].children=[a.id,b.id]
 const e=new Editor(d);e.select([a.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const code=`function onRun(){var layer=require('sketch').getSelectedDocument().selectedLayers.layers[0];layer.sketchObject.setHasClippingMask(!layer.sketchObject.hasClippingMask());}`
 try{
  for(const expected of [true,false]){
   const r=await openPlugin(e,makeBundle(code,id,command),{command});r.close();expect(readSketchMaskState(e.authoredDocument,a.id).masksSiblings).toBe(expected)
  }
  e.undo();expect(readSketchMaskState(e.authoredDocument,a.id).masksSiblings).toBe(true)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  e.redo();expect(readSketchMaskState(e.authoredDocument,a.id).masksSiblings).toBe(true)
 }finally{e.dispose()}
})
test('unrelated guest keeps established legacy bool property and public masksSiblings semantics',async()=>{
 const d=blank(),a=node('rectangle',0,0,40,40),b=node('rectangle',20,20,40,40);d.nodes[a.id]=a;d.nodes[b.id]=b;d.pages[0].children=[a.id,b.id]
 const e=new Editor(d);e.select([a.id])
 const code=`function onRun(){var l=require('sketch').getSelectedDocument().selectedLayers.layers[0];if(l.sketchObject.hasClippingMask!==false)throw Error('bool getter');l.sketchObject.hasClippingMask=true;if(l.sketchObject.hasClippingMask!==true||l.masksSiblings!==true)throw Error('bool setter');}`
 const r=await openPlugin(e,makeBundle(code),{command:'run'});try{expect(readSketchMaskState(e.authoredDocument,a.id).masksSiblings).toBe(true)}finally{r.close();e.dispose()}
})
