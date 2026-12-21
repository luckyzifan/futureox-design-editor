import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,type DesignDocument} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromFiles} from '../rich-host'
async function guest(e:Editor,id:string,source:string){
 const f=[['manifest.json',JSON.stringify({name:id,id,api:'1.0.0',main:'main.js',networkAccess:{allowedDomains:['none']}})],['main.js',source]]
 const p=await pluginBundleFromFiles(f.map(([name,value])=>({name,webkitRelativePath:name,size:Buffer.byteLength(value),text:async()=>value,arrayBuffer:async()=>new TextEncoder().encode(value).buffer})))
 const run=await openPlugin(e,p)
 try{return run.closeMessage}finally{run.close()}
}
const existing="const s=figma.getLocalPaintStyles().find(x=>x.name==='Card');"
const read=existing+"figma.closePlugin(s.getPluginData('key')+'|'+s.getPluginDataKeys().join(','));"
const from=(d:Editor)=>new Editor(decodeDocumentBinary(encodeDocumentBinary(d.authoredDocument)) as DesignDocument)
it('stores paint metadata only for the same manifest ID and restores it from FD',async()=>{
 const e=new Editor(blank('Local style metadata and FD'))
 try{
  const first=await guest(e,'alpha', "const s=figma.createPaintStyle();s.name='Card';s.setPluginData('key','中文');figma.closePlugin(s.getPluginData('key')+'|'+s.getPluginDataKeys());")
  expect(first).toBe('中文|key')
  expect(await guest(e,'beta',read)).toBe('|')
  const cold=from(e)
  try{
   expect(await guest(cold,'alpha',read)).toBe('中文|key')
   expect(await guest(cold,'beta',read)).toBe('|')
   expect(await guest(cold,'alpha',existing+"s.setPluginData('key','');figma.closePlugin(s.getPluginData('key')+'|'+s.getPluginDataKeys());")).toBe('|')
   cold.undo();expect(await guest(cold,'alpha',read)).toBe('中文|key')
   cold.redo();expect(await guest(cold,'alpha',read)).toBe('|')
  }finally{cold.dispose()}
 }finally{e.dispose()}
})
it('removes metadata when its style is deleted without removing another style',async()=>{
 const e=new Editor(blank('Style metadata target cleanup'))
 try{
  await guest(e,'alpha',"const s=figma.createPaintStyle();s.name='Card';s.setPluginData('key','a');const t=figma.createPaintStyle();t.name='Keep';t.setPluginData('key','b');figma.closePlugin();")
  const before=encodeDocumentBinary(e.authoredDocument)
  await guest(e,'alpha',existing+"s.remove();figma.closePlugin();")
  const cold=from(e)
  try{
   expect(await guest(cold,'alpha',"const a=figma.getLocalPaintStyles();figma.closePlugin(a.map(x=>x.name+':'+x.getPluginData('key')).join(','));")).toBe('Keep:b')
  }finally{cold.dispose()}
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose()}
})
