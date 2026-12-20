import {readFileSync} from 'node:fs'
import {expect,it} from 'vitest'
import {Editor} from '../engine'
import {blank} from '../model'
import {openPlugin,parsePluginManifest} from './rich-host'
it('lists a host-admitted Inter face before it is loaded into the file',async()=>{
 const editor=new Editor(blank('System-font catalog test'));const messages:any[]=[]
 const face={id:'qa-inter-system',family:'Inter',style:'Regular',index:0,weight:400,italic:false}
 const data=readFileSync(new URL('../../public/fonts/inter/Inter-Regular.ttf',import.meta.url)).toString('base64')
 let readCalls=0
 try{
  const run=await openPlugin(editor,{
   manifest:parsePluginManifest({id:'qa.mixfonts.catalog',name:'Font catalog probe',main:'code.js',api:'1.0.0',editorType:['figma']}),
   main:`(async () => {
    const format=(font)=>font.family+' '+font.style
    const before=(await figma.listAvailableFontsAsync()).map(x=>format(x.fontName))
    let load='ok'
    try {await figma.loadFontAsync({family:'Inter',style:'Regular'})}catch(e){load=String(e)}
    figma.ui.postMessage({before,load})
    figma.closePlugin()
   })()`,ui:null,
  },{systemFonts:{list:async()=>[face],read:async({id})=>{if(id!==face.id)return null;readCalls++;return {face,data}}},onPostMessage:m=>messages.push(m)})
  try{
   expect(messages).toHaveLength(1);expect(messages[0].load).toBe('ok');expect(readCalls).toBe(1)
   console.log('FONT_CATALOG_TRACE',JSON.stringify({hostCanLoad:messages[0].load==='ok',readCalls,listed:messages[0].before.includes('Inter Regular'),includedBuiltin:messages[0].before.includes('Noto Sans SC Regular')}))
   expect(messages[0].before).toContain('Inter Regular')
  }finally{run.close()}
 }finally{editor.dispose()}
})
