import {strToU8,zipSync,strFromU8} from 'fflate'
import {expect,test} from 'vitest'
import {pluginBundleFromFiles,pluginBundleFromZip} from './index'
const manifest=(identifier='test.sketch')=>JSON.stringify({name:'Test Sketch',identifier,commands:[{name:'Run',identifier:'run',script:'main.js',handler:'onRun'}]})
function bare(path:string,id='test.sketch',marker='source marker'){return {[path+'manifest.json']:strToU8(manifest(id)),[path+'main.js']:strToU8('function onRun(){ console.log('+JSON.stringify(marker)+') }')}}
const source=bare('Repo/src/'),built=bare('Repo/Test.sketchplugin/Contents/Sketch/','test.sketch','built marker')
for(const route of ['zip','directory'] as const){
 const load=(e:Record<string,Uint8Array>)=>route==='zip'?Promise.resolve().then(()=>pluginBundleFromZip(zipSync(e))):pluginBundleFromFiles(Object.entries(e).map(([name,b])=>({name,webkitRelativePath:name,size:b.length,text:async()=>strFromU8(b),arrayBuffer:async()=>b.slice().buffer})))
 test(route+' picks unique built Sketch bundle next to same-identifier src manifest',async()=>{
  const b=await load({...source,...built});expect(b.main).toContain('built marker');expect(b.main).not.toContain('source marker')
 })
 test(route+' retains explicit top-level Figma manifest even with nested Sketch bundle',async()=>{
  const b=await load({'Repo/manifest.json':strToU8(JSON.stringify({name:'Figma explicit',id:'figma-1',api:'1.0.0',main:'code.js',editorType:['figma']})),'Repo/code.js':strToU8("figma.closePlugin('explicit marker')"),...built});expect(b.manifest.name).toBe('Figma explicit');expect(b.main).toContain('explicit marker')
 })
 test(route+' retains source-only package',async()=>{expect((await load(source)).main).toContain('source marker')})
 test(route+' does not auto-pick another repository bundle',async()=>{
  const b=await load({...source,...bare('Other/Foreign.sketchplugin/Contents/Sketch/','test.sketch','foreign marker')});expect(b.main).toContain('source marker')
 })
 test(route+' rejects ambiguous built bundles',async()=>{await expect(load({...source,...built,...bare('Repo/Second.sketchplugin/Contents/Sketch/')})).rejects.toThrow('multiple Sketch plugin bundles')})
 test(route+' rejects mismatched identifiers',async()=>{await expect(load({...source,...bare('Repo/Test.sketchplugin/Contents/Sketch/','different')})).rejects.toThrow('same identifier')})
 test(route+' rejects invalid competing source manifest instead of silently using built',async()=>{await expect(load({...source,'Repo/src/manifest.json':strToU8('{invalid'),...built})).rejects.toThrow(/manifest/i)})
}
