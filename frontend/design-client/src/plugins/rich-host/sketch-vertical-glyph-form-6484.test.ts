import {readFileSync} from 'node:fs'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,defaultTextStyle,defaultSizing,validateDocument,type DesignDocument} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {VectorEngine} from '../../generated/design-kernel/design_kernel'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const plugin=(body:string)=>buildSketchPluginBundle({name:'Vertical glyph',identifier:'qa.sketch.vertical.glyph',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){var t=context.selection[0];${body}}`]]))
function px(doc:DesignDocument){const k=new VectorEngine();try{k.load_font(readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf',import.meta.url)));k.load_document(JSON.stringify(doc));return new Uint8Array(k.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:240,height:240,view:{x:10,y:10,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})))}finally{k.free()}}
for(const initial of [0,1])test('vertical glyph form changes real CPU pixels and preserves text/rotation: '+initial,async()=>{
 const d=blank('Vertical glyph');d.schemaVersion=43;const n=node('text',20,20,90,120);n.text='中文 ABC';n.fontSize=22;n.textStyle={...defaultTextStyle(),writingMode:initial?'vertical':'horizontal'};n.sizing={...defaultSizing(),width:'fixed',height:'fixed'};n.textRuns=[{start:0,end:2,color:'#dd0000',fontSize:24}];d.nodes[n.id]=n;d.pages[0].children=[n.id]
 const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument),initialNode=e.authoredDocument.nodes[n.id],beforePx=px(e.authoredDocument)
 try{
  const r=await openPlugin(e,plugin(`if(t.attributeForKey(NSVerticalGlyphFormAttributeName)!==${initial})throw Error('initial');t.addAttribute_value(NSVerticalGlyphFormAttributeName,${1-initial});if(t.attributeForKey(NSVerticalGlyphFormAttributeName)!==${1-initial})throw Error('live');`));r.close()
  const doc=e.authoredDocument,a=doc.nodes[n.id],fd=encodeDocumentBinary(doc),afterPx=px(doc);expect(a.textStyle?.writingMode).toBe(initial?'horizontal':'vertical');expect(a.textRuns).toEqual(initialNode.textRuns);expect(a.text).toBe(n.text);expect(a.transform).toEqual(initialNode.transform);expect([a.width,a.height]).toEqual([n.width,n.height]);expect(afterPx).not.toEqual(beforePx);expect(px(validateDocument(decodeDocumentBinary(fd)))).toEqual(afterPx);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)
 }finally{e.dispose()}
})
for(const body of ["t.addAttribute_value(NSVerticalGlyphFormAttributeName,2)","t.addAttribute_value('ArbitraryNativeAttribute',1)"])test('unsupported vertical attribute mutation fails closed: '+body,async()=>{
 const d=blank(),n=node('text',0,0,30,30);n.text='abc';d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{await expect(openPlugin(e,plugin(body))).rejects.toBeDefined();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
