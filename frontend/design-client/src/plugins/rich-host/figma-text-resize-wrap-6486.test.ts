import {appendFileSync,readFileSync} from 'node:fs'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,defaultSizing,defaultTextStyle,validateDocument} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {VectorEngine} from '../../generated/design-kernel/design_kernel'
import {activateDocumentFonts,kernelTextLayout} from '../../kernel/picking'
import {openPlugin,parsePluginManifest} from './index'
function pixels(doc:ReturnType<typeof blank>){const k=new VectorEngine();try{k.load_font(readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf',import.meta.url)));k.load_document(JSON.stringify(doc));return new Uint8Array(k.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:450,height:350,view:{x:10,y:10,zoom:1},transparent:true,grid:false,rasterProfile:'figma'})))}finally{k.free()}}
for(const mode of ['WIDTH_AND_HEIGHT','HEIGHT','NONE','TRUNCATE'] as const)test('Figma textAutoResize writes both wrap and sizing: '+mode,async()=>{
 const d=blank('Figma wrap'),t=node('text',10,20,70,90);t.text='long text beyond width 中文';t.textStyle={...defaultTextStyle(),wrap:mode==='WIDTH_AND_HEIGHT'||mode==='TRUNCATE'};t.sizing={...defaultSizing(),width:'fixed',height:'fixed'};d.nodes[t.id]=t;d.pages[0].children=[t.id];const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument)
 const manifest=parsePluginManifest({name:'Text Resize',id:'qa.figma.resize.wrap',api:'1.0.0',main:'code.js',editorType:['figma'],networkAccess:{allowedDomains:['none']}})
 const main=`const t=figma.getNodeById('${t.id}');t.textAutoResize='${mode}';console.log(JSON.stringify({auto:t.textAutoResize,width:t.width,height:t.height}));figma.closePlugin();`
 try{const r=await openPlugin(e,{manifest,main,ui:null});const diag=JSON.parse(r.logs[0]);r.close();const n=e.authoredDocument.nodes[t.id];const expected=mode==='HEIGHT'||mode==='NONE';if(process.env.QA_CORPUS_OUTPUT)appendFileSync(process.env.QA_CORPUS_OUTPUT,JSON.stringify({mode,expected,wrap:n.textStyle?.wrap,sizing:n.sizing,diag})+'\n');expect(n.textStyle?.wrap).toBe(expected);expect(n.sizing?.width).toBe(mode==='WIDTH_AND_HEIGHT'?'hug':'fixed');expect(n.sizing?.height).toBe(mode==='WIDTH_AND_HEIGHT'||mode==='HEIGHT'?'hug':'fixed');expect(diag.auto).toBe(mode);activateDocumentFonts(e.authoredDocument);const m=kernelTextLayout(n);expect(m.lines.length).toBeGreaterThanOrEqual(expected?2:1);if(!expected)expect(m.lines).toHaveLength(1);if(mode==='HEIGHT')expect(n.height).toBeGreaterThan(37.8);const fd=encodeDocumentBinary(e.authoredDocument);const cold=validateDocument(decodeDocumentBinary(fd));expect(encodeDocumentBinary(cold)).toEqual(fd)
 const rgba=pixels(e.authoredDocument);expect(rgba.some((v,i)=>i%4===3&&v!==0)).toBe(true);expect(pixels(cold)).toEqual(rgba)
 const oracle=structuredClone(d),on=oracle.nodes[t.id];on.textStyle={...on.textStyle!,wrap:expected};on.sizing={...defaultSizing(),width:mode==='WIDTH_AND_HEIGHT'?'hug':'fixed',height:mode==='WIDTH_AND_HEIGHT'||mode==='HEIGHT'?'hug':'fixed'}
 const control=new Editor(oracle);try{expect(pixels(control.authoredDocument)).toEqual(rgba)}finally{control.dispose()}
 e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)}finally{e.dispose()}
})
