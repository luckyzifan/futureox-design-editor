import {expect,it} from 'vitest'
import {strToU8,zipSync} from 'fflate'
import {Editor} from '../../engine'
import {blank} from '../../model'
import {openPlugin,pluginBundleFromFiles,pluginBundleFromZip} from './index'
import {parsePluginManifest} from './manifest'
const manifest={name:'Bundled local panel',id:'ui-bundle-compat-test',api:'1.0.0',main:'code.js',ui:'build/ui.js',networkAccess:{allowedDomains:['none']}}
for(const mode of ['zip','directory'])it('passes a single local .js UI asset as text through '+mode,async()=>{
 const source='void "ui-panel-text";\n'
 const files=[['manifest.json',JSON.stringify(manifest)],['code.js','figma.showUI("<script>"+__html__+"</script>",{width:320,height:180});'],['build/ui.js',source]]
 const p=mode==='zip'?await pluginBundleFromZip(zipSync(Object.fromEntries(files.map(([n,v])=>[n,strToU8(v)])))):await pluginBundleFromFiles(files.map(([n,v])=>({name:n.split('/').at(-1)!,webkitRelativePath:'Bundle/'+n,size:Buffer.byteLength(v),text:async()=>v,arrayBuffer:async()=>strToU8(v).buffer})))
 expect(p.ui).toBe(source)
 const ed=new Editor(blank('Local UI asset'))
 try{
  const run=await openPlugin(ed,p)
  try{expect(run.ui?.html).toBe('<script>'+source+'</script>')}finally{run.close()}
 }finally{ed.dispose()}
})
it('keeps other UI formats and named entries on their declared contract',()=>{
 expect(parsePluginManifest({...manifest,ui:'page.html'}).ui).toBe('page.html')
 expect(parsePluginManifest({...manifest,ui:{main:'page.html'}}).uiFiles).toEqual({main:'page.html'})
 expect(parsePluginManifest({...manifest,ui:{main:'panel.js'}}).uiFiles).toEqual({main:'panel.js'})
 expect(()=>parsePluginManifest({...manifest,ui:{main:'panel.css'}})).toThrow(/must end/)
 expect(()=>parsePluginManifest({...manifest,ui:'panel.css'})).toThrow(/must end/)
})
