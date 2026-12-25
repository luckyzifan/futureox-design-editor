import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,defaultSizing,defaultTextStyle,validateDocument} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const plugin=(body:string)=>buildSketchPluginBundle({name:'Text behaviour',identifier:'qa.sketch.text.behaviour',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){var t=context.selection[0];${body}}`]]))
for(const [from,to] of [[0,1],[1,0],[2,0],[0,2],[1,2]])test('local native textBehaviour '+from+' → '+to,async()=>{
 const d=blank('Text behavior'),n=node('text',20,40,80,90);n.text='Hello 中文 overflow test';n.textStyle={...defaultTextStyle(),wrap:from!==0};n.sizing={...defaultSizing(),width:from===0?'hug':'fixed',height:from===2?'fixed':'hug'}
 d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument),initial=e.authoredDocument.nodes[n.id]
 try{
  const run=await openPlugin(e,plugin(`if(t.textBehaviour()!==${from})throw Error('initial');t.setTextBehaviour(${to});if(t.textBehaviour()!==${to})throw Error('staged');t.setTextBehaviour(${to});`));run.close()
  const after=e.authoredDocument.nodes[n.id],fd=encodeDocumentBinary(e.authoredDocument)
  expect(after.sizing?.width).toBe(to===0?'hug':'fixed');expect(after.sizing?.height).toBe(to===2?'fixed':'hug');expect(after.textStyle?.wrap).toBe(to!==0);expect(after.text).toBe(initial.text);expect(after.textRuns).toEqual(initial.textRuns);expect(after.transform).toEqual(initial.transform)
  if(to!==0)expect(after.width).toBeCloseTo(initial.width,6)
  expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)
 }finally{e.dispose()}
})
for(const value of [3,-1,'"1"'])test('invalid behavior fails atomically '+value,async()=>{
 const d=blank(),n=node('text',0,0,80,40);n.text='abc';d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{await expect(openPlugin(e,plugin('t.setTextBehaviour('+value+')'))).rejects.toMatchObject({code:'invalid_value'});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
