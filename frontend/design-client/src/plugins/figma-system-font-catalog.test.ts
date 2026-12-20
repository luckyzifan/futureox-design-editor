import { expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import {encodeDocumentBinary} from '../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './rich-host'

const inter={id:'qa-inter-system',family:'Inter',style:'Regular',index:0,weight:400,italic:false}
const copy={...inter,id:'qa-inter-duplicate',family:'inter'}
const builtin={...inter,id:'qa-noto',family:'Noto Sans SC'}
const bundle={
 manifest:parsePluginManifest({id:'qa.font.catalog.boundaries',name:'Font catalog tests',main:'code.js',api:'1.0.0',editorType:['figma']}),
 main:`(async()=>{ const names=(list)=>list.map(f=>f.fontName.family+' '+f.fontName.style);
 const [firstList,secondList]=await Promise.all([figma.listAvailableFontsAsync(),figma.listAvailableFontsAsync()]);
 const first=names(firstList),second=names(secondList)
 firstList[0].fontName.family='Changed by plugin'
 const third=names(await figma.listAvailableFontsAsync())
 figma.ui.postMessage({same:JSON.stringify(first)===JSON.stringify(second) && JSON.stringify(first)===JSON.stringify(third),
  builtin:first.filter(n=>n==='Noto Sans SC Regular').length,
  inter:first.filter(n=>n.toLowerCase()==='inter regular').length,
  cap:first.filter(n=>n.startsWith('Synthetic Face ')).length});figma.closePlugin() })()`,ui:null,
}
it.each(['none','rejects','deduplicates','cap'] as const)('reads a bounded local font catalog: %s',async scenario=>{
 const editor=new Editor(blank('Font catalog'))
 const before=encodeDocumentBinary(editor.authoredDocument)
 let lists=0,reads=0;const posts:any[]=[]
 const adapter=scenario==='none'?undefined:{
  list:async()=>{lists++;if(scenario==='rejects')throw Error('Catalog temporarily unavailable')
   if(scenario==='cap')return Array.from({length:4150},(_,i)=>({...inter,id:'face-'+i,family:'Synthetic Face '+i}))
   return [inter,copy,builtin]},
  read:async()=>{reads++;return null},
 }
 try{
  const run=await openPlugin(editor,bundle,{systemFonts:adapter,onPostMessage:m=>posts.push(m)})
  try{
   expect(posts).toHaveLength(1)
   expect(posts[0]).toEqual({same:true,builtin:1,inter:scenario==='deduplicates'?1:0,cap:scenario==='cap'?4096:0})
   expect(lists).toBe(scenario==='none'?0:1);expect(reads).toBe(0)
   expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before);expect(editor.canUndo).toBe(false)
  }finally{run.close()}
 }finally{editor.dispose()}
})
