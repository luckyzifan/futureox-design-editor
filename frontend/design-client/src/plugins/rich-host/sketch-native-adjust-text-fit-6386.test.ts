import {expect,test} from 'vitest'
import {readFileSync} from 'node:fs'
import {Editor} from '../../engine'
import {blank,node,defaultSizing,defaultTextStyle,validateDocument} from '../../model'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {activateDocumentFonts,kernelTextLayout} from '../../kernel/picking'
import {VectorEngine} from '../../generated/design-kernel/design_kernel'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const bundle=(body:string)=>buildSketchPluginBundle({name:'Text fit',identifier:'qa.sketch.adjust.text-fit',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){var t=context.selection[0];${body}}`]]))
function pixels(doc:ReturnType<typeof blank>){const k=new VectorEngine();try{k.load_font(readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf',import.meta.url)));k.load_document(JSON.stringify(doc));return new Uint8Array(k.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:320,height:200,view:{x:20,y:20,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})))}finally{k.free()}}
for(const mode of ['fixed','hug','empty','rich-rotated','constrained'])test('legacy explicit text fit preserves mode, text and styles: '+mode,async()=>{
 const d=blank('Fit text');d.schemaVersion=10
 const t=node('text',40,40,70,10),other=node('rectangle',200,100,20,20)
 t.text=mode==='empty'?'':'Hello world 中文';t.fontSize=16;t.textStyle={...defaultTextStyle(),wrap:mode!=='hug'}
 t.sizing={...defaultSizing(),width:mode==='hug'?'hug':'fixed',height:mode==='hug'?'hug':'fixed'}
 if(mode==='constrained'){t.sizing.maxHeight=35;t.sizing.minHeight=20}
 if(mode==='rich-rotated'){t.textRuns=[{start:0,end:5,fontSize:22,color:'#ff0000'},{start:5,end:14,fontSize:14,color:'#0033ff'}];t.transform=[0,1,-1,0,100,20]}
 d.nodes={[t.id]:t,[other.id]:other};d.pages[0].children=[t.id,other.id]
 const e=new Editor(d);e.select([t.id]);const before=encodeDocumentBinary(e.authoredDocument),initial=e.authoredDocument.nodes[t.id]
 try{
  const run=await openPlugin(e,bundle('t.adjustFrameToFit(); t.adjustFrameToFit();'));run.close()
  const doc=e.authoredDocument,after=doc.nodes[t.id],fd=encodeDocumentBinary(doc);activateDocumentFonts(doc);const measured=kernelTextLayout(after)
  expect(after.height).toBeCloseTo(mode==='constrained'?Math.min(35,Math.max(20,measured.height)):Math.max(.01,measured.height),6)
  expect(after.width).toBeCloseTo(mode==='hug'?Math.max(.01,measured.width):initial.width,6)
  expect(after.transform).toEqual(initial.transform);expect(after.textRuns).toEqual(initial.textRuns);expect(after.textStyle).toEqual(initial.textStyle);expect(after.sizing).toEqual(initial.sizing);expect(after.text).toBe(initial.text);expect(doc.nodes[other.id]).toEqual(other)
  const cold=validateDocument(decodeDocumentBinary(fd));expect(encodeDocumentBinary(cold)).toEqual(fd)
  if(mode!=='empty'){const rgba=pixels(doc);expect(rgba.some((v,i)=>i%4===3&&v!==0)).toBe(true);expect(pixels(cold)).toEqual(rgba)}
  const again=await openPlugin(e,bundle('t.adjustFrameToFit()'));again.close();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)
  if(!Buffer.from(fd).equals(Buffer.from(before))){e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)}
  else expect(e.canUndo).toBe(false)
 }finally{e.dispose()}
})
for(const mode of ['rectangle','vertical','locked','fill-height'])test('legacy text fit fails closed when unsupported or locked: '+mode,async()=>{
 const d=blank('Fit reject');const n=node(mode==='rectangle'?'rectangle':'text',0,0,50,10);if(n.kind==='text'){n.text='Long text to fit';n.textStyle={...defaultTextStyle(),...(mode==='vertical'?{writingMode:'vertical' as const}:{})}}if(mode==='locked')n.locked=true;if(mode==='fill-height')n.sizing={...defaultSizing(),height:'fill'}
 d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{await expect(openPlugin(e,bundle('t.adjustFrameToFit()'))).rejects.toMatchObject({code:mode==='rectangle'?'invalid_value':mode==='locked'?'locked_node':'unsupported_api'});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
