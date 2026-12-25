import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {emptySystem} from '../../design-system'
import {sourceFonts} from '../../font-matching'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const bundle=(text:string)=>buildSketchPluginBundle({name:'Set text',identifier:'qa.sketch.rich-space',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){context.selection[0].setStringValue(${JSON.stringify(text)})}`]]))
const fixture=(text='中文ABC中文')=>{
 const doc=blank('Rich spaces');doc.schemaVersion=10
 const t=node('text',0,0,200,60);t.text=text
 t.textRuns=text==='中文ABC中文'?[{start:0,end:2,color:'#cc0000',fontSize:16},{start:2,end:5,color:'#0033dd',fontSize:20,underline:true},{start:5,end:7,color:'#cc0000',fontSize:16}]:[{start:0,end:2,color:'#cc0000'},{start:2,end:text.length,color:'#0033dd',underline:true}]
 doc.nodes[t.id]=t;doc.pages[0].children=[t.id];doc.designSystem=emptySystem();doc.designSystem.fontSources={[t.id]:{runs:Object.fromEntries(t.textRuns!.map((_,i)=>[i,'Source Font '+i]))}};const e=new Editor(doc);e.select([t.id]);return {e,t}
}
for(const [text,value,expected] of [
 ['中文ABC中文','中文 ABC 中文',[[0,2],[2,6],[6,9]]],
 ['😀中文','😀 中文',[[0,2],[2,5]]],
 ['a b','a b',[[0,2],[2,3]]],
] as const)test('remaps insertion-only spaces without dropping rich style: '+text,async()=>{
 const {e,t}=fixture(text),before=encodeDocumentBinary(e.authoredDocument),original=e.authoredDocument.nodes[t.id]
 try{
  const run=await openPlugin(e,bundle(value));run.close()
  const d=e.authoredDocument,n=d.nodes[t.id],fd=encodeDocumentBinary(d)
  expect(n.text).toBe(value);expect(n.textRuns?.map(r=>[r.start,r.end])).toEqual(expected)
  expect(n.textRuns?.map(({start,end,...style})=>style)).toEqual(original.textRuns?.map(({start,end,...style})=>style))
  expect(n.textStyle).toEqual(original.textStyle);expect(sourceFonts(d,n)).toEqual({runs:Object.fromEntries(t.textRuns!.map((_,i)=>[i,'Source Font '+i]))})
  expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd)
  if(value!==text){e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)}
  else expect(e.canUndo).toBe(false)
 }finally{e.dispose()}
})
for(const value of [' 中文ABC中文','中文ABC中文 ','中文  ABC中文','中文ABC文','中文XABC中文','中文\tABC中文'])test('still rejects ambiguous edits atomically: '+JSON.stringify(value),async()=>{
 const {e}=fixture(),before=encodeDocumentBinary(e.authoredDocument)
 try{await expect(openPlugin(e,bundle(value))).rejects.toMatchObject({code:'unsupported_api'});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
