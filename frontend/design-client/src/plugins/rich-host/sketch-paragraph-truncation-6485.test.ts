import {readFileSync} from 'node:fs'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,defaultTextStyle,defaultSizing,validateDocument,type DesignDocument} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {VectorEngine} from '../../generated/design-kernel/design_kernel'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const plugin=(body:string)=>buildSketchPluginBundle({name:'Paragraph truncation',identifier:'qa.sketch.para.truncation',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(){var t=require('sketch').getSelectedDocument().selectedLayers.layers[0].sketchObject,p=t.paragraphStyle();${body}}`]]))
function px(doc:DesignDocument){const k=new VectorEngine();try{k.load_font(readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf',import.meta.url)));k.load_document(JSON.stringify(doc));return new Uint8Array(k.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:300,height:200,view:{x:10,y:10,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})))}finally{k.free()}}
for(const initial of ['none','ending'] as const)test('paragraph ending truncation modifies actual CPU pixels and persists: '+initial,async()=>{
 const d=blank('Truncation');d.schemaVersion=43;const n=node('text',10,10,70,24);n.text='This text runs beyond the fixed box 中文';n.fontSize=16;n.textStyle={...defaultTextStyle(),truncation:initial,wrap:true,...(initial==='ending'?{maxLines:1}:{})};n.sizing={...defaultSizing(),width:'fixed',height:'fixed'};d.nodes[n.id]=n;d.pages[0].children=[n.id]
 const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument),beforePx=px(e.authoredDocument)
 try{
  const r=await openPlugin(e,plugin(`p.setLineBreakMode(${initial==='none'?'NSLineBreakByTruncatingTail':'null'});p.setAllowsDefaultTighteningForTruncation(false);p.setTighteningFactorForTruncation(0);t.addAttribute_value(NSParagraphStyleAttributeName,p)`));r.close()
  const doc=e.authoredDocument,a=doc.nodes[n.id],fd=encodeDocumentBinary(doc),afterPx=px(doc);expect(a.textStyle?.truncation).toBe(initial==='none'?'ending':'none');expect(a.textStyle?.maxLines).toBeUndefined();expect(a.text).toBe(n.text);expect(a.transform).toEqual(n.transform);expect([a.width,a.height]).toEqual([n.width,n.height]);expect(afterPx).not.toEqual(beforePx);expect(px(validateDocument(decodeDocumentBinary(fd)))).toEqual(afterPx);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)
 }finally{e.dispose()}
})
for(const body of ['p.setLineBreakMode(NSLineBreakByTruncatingHead)','p.setLineBreakMode(NSLineBreakByTruncatingMiddle)','p.setAllowsDefaultTighteningForTruncation(true)','p.setTighteningFactorForTruncation(1)'])test('unsupported paragraph styles fail explicitly: '+body,async()=>{
 const d=blank(),n=node('text',0,0,30,30);n.text='abc';d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{await expect(openPlugin(e,plugin(body))).rejects.toMatchObject({code:'unsupported_api'});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
const legacyPlugin=(body:string)=>buildSketchPluginBundle({name:'Legacy paragraph truncation',identifier:'qa.sketch.para.legacy',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){var t=context.selection[0],p=t.paragraphStyle();${body}}`]]))
test('legacy context.selection[0].paragraphStyle() bridges ending and NSLineBreakByWordWrapping truncation (#6485)',async()=>{
 const d=blank('Legacy truncation');d.schemaVersion=43;const n=node('text',10,10,70,24);n.text='This text runs beyond the fixed box 中文';n.fontSize=16;n.textStyle={...defaultTextStyle(),truncation:'none',wrap:true};n.sizing={...defaultSizing(),width:'fixed',height:'fixed'};d.nodes[n.id]=n;d.pages[0].children=[n.id]
 const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument),beforePx=px(e.authoredDocument)
 try{
  const r1=await openPlugin(e,legacyPlugin(`if(p.lineBreakMode()!==NSLineBreakByWordWrapping)throw Error('initial');p.setLineBreakMode(NSLineBreakByTruncatingTail);if(p.lineBreakMode()!==NSLineBreakByTruncatingTail)throw Error('tail');t.addAttribute_value(NSParagraphStyleAttributeName,p)`));r1.close()
  expect(e.authoredDocument.nodes[n.id].textStyle?.truncation).toBe('ending')
  const tailPx=px(e.authoredDocument);expect(tailPx).not.toEqual(beforePx)
  const r2=await openPlugin(e,legacyPlugin(`if(p.lineBreakMode()!==NSLineBreakByTruncatingTail)throw Error('read-tail');p.setLineBreakMode(NSLineBreakByWordWrapping);t.addAttribute_value(NSParagraphStyleAttributeName,p)`));r2.close()
  expect(e.authoredDocument.nodes[n.id].textStyle?.truncation).toBe('none')
  expect(px(e.authoredDocument)).toEqual(beforePx)
  await expect(openPlugin(e,legacyPlugin(`p.setLineBreakMode(NSLineBreakByTruncatingHead)`))).rejects.toMatchObject({code:'unsupported_api'})
  await expect(openPlugin(e,legacyPlugin(`p.setLineBreakMode(NSLineBreakByTruncatingMiddle)`))).rejects.toMatchObject({code:'unsupported_api'})
  e.undo();e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose()}
})
