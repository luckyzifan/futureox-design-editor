
import {strToU8,zipSync} from 'fflate'
import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromFiles,pluginBundleFromZip} from './index'
const manifest={name:'Script URL fixture',identifier:'qa.script.url',version:'1',commands:[
 {name:'Root',identifier:'root',script:'main.js',handler:'run'},
 {name:'Nested',identifier:'nested',script:'sub/entry.js',handler:'run'}
]}
const program=`function run(context){
 var url=coscript.env().scriptURL
 var path=url.path(),parent=path.stringByDeletingLastPathComponent()
 figma.ui.postMessage({path:String(path),context:String(context.scriptPath),parent:String(parent),name:url.lastPathComponent(),ext:url.pathExtension(),second:String(coscript.env().scriptURL.path())})
}`
const prefix='Script URL.sketchplugin/Contents/Sketch/'
const entries=Object.fromEntries(Object.entries({'manifest.json':JSON.stringify(manifest),'main.js':program,'sub/entry.js':program}).map(([name,value])=>[prefix+name,strToU8(value)]))
for(const route of ['zip','directory'] as const)for(const command of ['root','nested'])it('legacy coscript scriptURL exposes selected virtual script metadata '+route+' '+command,async()=>{
 const bundle=route==='zip'?pluginBundleFromZip(zipSync(entries)):await pluginBundleFromFiles(Object.entries(entries).map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>new TextDecoder().decode(bytes),arrayBuffer:async()=>bytes.slice().buffer})))
 const editor=new Editor(blank('Script URL')),before=encodeDocumentBinary(editor.authoredDocument)
 const messages:unknown[]=[]
 try{
  const run=await openPlugin(editor,bundle,{command,onPostMessage:m=>messages.push(m)})
  try{
   const path=command==='root'?'Contents/Sketch/main.js':'Contents/Sketch/sub/entry.js'
   expect(messages).toEqual([{path,context:path,parent:path.slice(0,path.lastIndexOf('/')),name:path.split('/').at(-1),ext:'js',second:path}])
   expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  }finally{run.close()}
 }finally{editor.dispose()}
})
