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
for(const selected of [false,true])test('legacy page and group descendants show hidden layers without crossing scope '+selected,async()=>{
 const d=blank(),g=node('group',0,0,80,80),a=node('rectangle',0,0,20,20),other=node('rectangle',100,0,20,20),second=node('rectangle',200,0,20,20)
 a.visible=false;other.visible=false;second.visible=false;g.children=[a.id]
 for(const n of [g,a,other,second])d.nodes[n.id]=n
 d.pages[0].children=[g.id,other.id];d.pages.push({...d.pages[0],id:uid(),name:'Other',children:[second.id]})
 const e=new Editor(d);if(selected)e.select([g.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const code=`function onRun(){var sketch=require('sketch');var d=sketch.getSelectedDocument();var selected=d.selectedLayers.layers;var xs=selected.length?selected[0].sketchObject.children():d.selectedPage.sketchObject.children();xs.forEach(function(x){if(!x.isVisible())x.setIsVisible(true)});}`
 const r=await openPlugin(e,makeBundle(code),{command:'run'})
 try{expect(e.authoredDocument.nodes[a.id].visible).not.toBe(false);expect(e.authoredDocument.nodes[other.id].visible===false).toBe(selected);expect(e.authoredDocument.nodes[second.id].visible).toBe(false);r.close();const after=encodeDocumentBinary(e.authoredDocument);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)}finally{r.close();e.dispose()}
})
