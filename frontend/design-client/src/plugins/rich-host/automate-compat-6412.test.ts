import { randomUUID } from 'node:crypto'
import { strToU8,zipSync } from 'fflate'
import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromZip} from './index'
it('legacy exportOptions exposes a read-only preset collection, not implicit slice exportability',async()=>{
 const d=blank('Local export presets');d.schemaVersion=10
 const g=node('group',0,0,200,200),p=node('rectangle',0,0,50,50),s=node('slice',50,50,20,20),r=node('rectangle',80,0,20,20)
 p.name='Preset';s.name='Slice';r.name='Plain';p.exportSettings=[{id:randomUUID(),format:'png',scale:2,suffix:'@2x'},{id:randomUUID(),format:'svg',scale:1,suffix:''}]
 g.children=[p.id,s.id,r.id];d.nodes=Object.fromEntries([g,p,s,r].map(n=>[n.id,n]));d.pages[0].children=[g.id]
 const e=new Editor(d);e.select([g.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{
  const prefix='Test.sketchplugin/Contents/Sketch/'
  const bundle=await pluginBundleFromZip(zipSync({
   [prefix+'manifest.json']:strToU8(JSON.stringify({name:'Export presets read',identifier:'qa.legacy.export.presets',commands:[{name:'Read',identifier:'read',script:'main.js'}]})),
   [prefix+'main.js']:strToU8(`function onRun(context) {
    const page=context.document.currentPage(),g=context.selection.firstObject(),layers=g.children()
    const preset=layers.firstObject(), slice=layers.objectAtIndex(1), plain=layers.objectAtIndex(2)
    const list=preset.exportOptions().exportFormats()
    if (list.count()!==2 || list.firstObject().fileFormat!=='png' || list.firstObject().suffix!=='@2x' ||
        list.lastObject().fileFormat!=='svg' || slice.exportOptions().exportFormats().count()!==0 ||
        plain.exportOptions().exportFormats().count()!==0 || page.exportOptions().exportFormats().count()!==0)
      throw Error('unexpected legacy preset projection')
    const it=list.objectEnumerator();if(it.nextObject().size!=='2x'||it.nextObject().size!=='1x'||it.nextObject()!==null)throw Error('enumeration')
    list.firstObject().suffix='guest-local'; list.pop()
    if(preset.exportOptions().exportFormats().count()!==2||preset.exportOptions().exportFormats().firstObject().suffix!=='@2x')
      throw Error('guest modified preset source')
    const sketch=require('sketch'),modern=sketch.getSelectedDocument().getLayerWithID(preset.objectID())
    if(modern.exportFormats.length!==2 || modern.exportFormats[0].suffix!=='@2x')throw Error('modern API changed')
    page.deselectAllLayers();preset.select_byExtendingSelection(true,true)
   }`),
  }))
  const run=await openPlugin(e,bundle,{command:'read'});run.close()
  expect(e.state.selection).toEqual([p.id]);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{e.dispose()}
})
