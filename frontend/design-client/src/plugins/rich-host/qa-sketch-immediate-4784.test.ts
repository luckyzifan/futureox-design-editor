import { expect,it } from 'vitest'
import { strToU8,zipSync } from 'fflate'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin,pluginBundleFromZip } from './index'
const manifest={name:'Sketch bounded immediates',identifier:'qa.local.sketch.immediate',commands:[{name:'Run',identifier:'immediates',script:'main.js',handlers:{run:'onRun'}}]}
const make=(main:string)=>pluginBundleFromZip(zipSync({
 'Tracked.sketchplugin/Contents/Sketch/manifest.json':strToU8(JSON.stringify(manifest)),
 'Tracked.sketchplugin/Contents/Sketch/main.js':strToU8(main)
}))
it('delivers Sketch immediates with arguments in sequence and cancels handles',async()=>{
 const a=new Editor(blank('A')),b=new Editor(blank('B'))
 const earlier=encodeDocumentBinary(a.authoredDocument),foreign=encodeDocumentBinary(b.authoredDocument)
 try{
  const target=await make(`var onRun=function(){
   var sketch=require('sketch'), UI=require('sketch/ui')
   var canceled=setImmediate(function(){ UI.message('canceled ran') })
   clearImmediate(canceled)
   setImmediate(function(a,b){UI.message(a+b);setImmediate(function(x){UI.message(x)},'nested')},'immediate ','args')
  }`)
  const passive=await make(`var onRun=function(){var UI=require('sketch/ui');setImmediate(function(){UI.message('other')})}`)
  const [first,second]=await Promise.all([openPlugin(a,target,{command:'immediates'}),openPlugin(b,passive,{command:'immediates'})])
  try{
   expect(first.notifications).toEqual(['immediate args','nested'])
   expect(second.notifications).toEqual(['other'])
   expect(encodeDocumentBinary(a.authoredDocument)).toEqual(earlier)
   expect(encodeDocumentBinary(b.authoredDocument)).toEqual(foreign)
  }finally{first.close();second.close()}
 }finally{a.dispose();b.dispose()}
})
it('observes no remaining callback from a cancelled Sketch command over repeat launches',async()=>{
 const bundle=await make(`var onRun=function(){
  var UI=require('sketch/ui')
  var cancelled=setImmediate(function(){UI.message('cancelled')})
  clearImmediate(cancelled)
  UI.message('ordinary completion')
 }`)
 for(let round=0;round<12;round++){
  const editor=new Editor(blank('Isolated immediate run'))
  try{
   const h=await openPlugin(editor,bundle,{command:'immediates'})
   try{expect(h.notifications).toEqual(['ordinary completion'])}finally{h.close()}
  }finally{editor.dispose()}
 }
},45000)
it('cancels Sketch timeout and immediate handles without granting extra host capabilities',async()=>{
 const editor=new Editor(blank('Sketch timer cancellation')),earlier=encodeDocumentBinary(editor.authoredDocument)
 try{
  const bundle=await make(`var onRun=function(){
   var UI=require('sketch/ui')
   var timeout=setTimeout(function(){UI.message('timeout leaked')},10)
   clearTimeout(timeout)
   var immediate=setImmediate(function(){UI.message('immediate leaked')})
   clearImmediate(immediate)
   setImmediate(function(){UI.message('kept immediate')})
  }`)
  expect(bundle.manifest.permissionsIgnored).toEqual([])
  expect(bundle.manifest.networkDomains).toEqual([])
  expect(bundle.manifest.capabilities).toEqual([])
  const handle=await openPlugin(editor,bundle,{command:'immediates'})
  try{expect(handle.notifications).toEqual(['kept immediate'])}finally{handle.close()}
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(earlier)
 }finally{editor.dispose()}
})
it('releases pending Sketch timeout and immediate callbacks when the command closes the session',async()=>{
 const editor=new Editor(blank('Sketch timers released on close')),earlier=encodeDocumentBinary(editor.authoredDocument)
 const notices:string[]=[]
 try{
  const bundle=await make(`var onRun=function(){
   var UI=require('sketch/ui')
   setTimeout(function(){UI.message('timeout leaked')},0)
   setImmediate(function(){UI.message('immediate leaked')})
   figma.closePlugin('closed before timers')
  }`)
  const handle=await openPlugin(editor,bundle,{command:'immediates',onNotify:message=>notices.push(message)})
  try{expect(handle.closeMessage).toBe('closed before timers')}finally{handle.close()}
  await new Promise(resolve=>setTimeout(resolve,20))
  expect(notices).toEqual([])
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(earlier)
 }finally{editor.dispose()}
})
