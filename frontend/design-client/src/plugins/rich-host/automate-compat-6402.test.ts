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
test('bounded legacy NSMutableSet and parentArtboard deduplicate actual parents',async()=>{
 const d=blank(),f=node('frame',0,0,100,100),g=node('group',0,0,80,80),a=node('rectangle',0,0,20,20),b=node('rectangle',30,0,20,20),outside=node('rectangle',150,0,20,20)
 for(const n of [f,g,a,b,outside])d.nodes[n.id]=n;f.children=[g.id];g.children=[a.id,b.id];d.pages[0].children=[f.id,outside.id]
 const e=new Editor(d);e.select([a.id,b.id,outside.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const code=`function onRun(context){var set=NSMutableSet.alloc().init();context.selection.forEach(function(layer){var p=layer.parentArtboard();if(p)set.addObject(p)});if(set.count()!=1||set.allObjects().count()!=1)throw Error('dedup failed');context.document.currentPage().changeSelectionBySelectingLayers(set.allObjects());}`
 const r=await openPlugin(e,makeBundle(code),{command:'run'})
 try{expect(e.state.selection).toEqual([f.id]);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)}finally{r.close();e.dispose()}
})
test('bounded set rejects nil instead of treating it as a layer',async()=>{
 const e=new Editor(blank())
 try{await expect(openPlugin(e,makeBundle("function onRun(){NSMutableSet.alloc().init().addObject(null)}"),{command:'run'})).rejects.toThrow(/does not accept nil/)}finally{e.dispose()}
})
