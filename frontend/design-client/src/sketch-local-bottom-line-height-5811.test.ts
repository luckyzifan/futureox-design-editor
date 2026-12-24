import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { blank, node, defaultTextStyle, validateDocument } from './model'
import { VectorEngine, export_sketch_report_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { parseDocumentJson } from './document-compact-json'
import { unzipSync, strFromU8 } from 'fflate'

const font = readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url))
function render(doc: ReturnType<typeof blank>) {
  const e = new VectorEngine()
  try {
    e.load_font(font); e.load_document(JSON.stringify(doc))
    return e.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 256, height: 96, view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic' }))
  } finally { e.free() }
}
for(const explicit of [true,false])test(`Sketch native multiple vs Auto (#5811) ${explicit}`,()=>{
 const doc=blank('Line height'),n=node('text',8,8,225,50);doc.schemaVersion=38;n.text='-3 Label';n.fontSize=30;n.textStyle={...defaultTextStyle(),align:'center',verticalAlign:'bottom',lineHeight:1.35,...(explicit?{}:{lineHeightAuto:true})};doc.pages[0].children=[n.id];doc.nodes[n.id]=n
 const [bytes]=export_sketch_report_json(JSON.stringify(doc)),zip=unzipSync(bytes),pageName=Object.keys(zip).find(k=>k.startsWith('pages/')&&k.endsWith('.json'))!,page=JSON.parse(strFromU8(zip[pageName])),layer=page.layers.find((l:any)=>l._class==='text'),para=layer.attributedString.attributes[0].attributes.paragraphStyle
 if(explicit){expect(para.lineHeightMultiple).toBe(1.35);expect(para.minimumLineHeight).toBeUndefined()}else expect(para.lineHeightMultiple).toBeUndefined()
 const out=validateDocument(parseDocumentJson(import_sketch_json(bytes)).document),text=Object.values(out.nodes).find(n=>n.kind==='text')!
 expect(Boolean(text.textStyle?.lineHeightAuto)).toBe(!explicit);expect(text.textStyle?.verticalAlign).toBe('bottom');expect(text.textStyle?.lineHeight).toBeCloseTo(1.35,6);expect(render(out)).toEqual(render(doc))
})

for(const mode of ['ratio','auto','fixed-px','sketch-fixed','figma-leading','figma-metrics'] as const) for(const align of ['top','bottom'] as const)test(`native Sketch line box guard ${mode}/${align}`,()=>{
 const doc=blank('Line box control'),n=node('text',8,8,225,70);doc.schemaVersion=38;n.text='-3 Label\nSecond';n.fontSize=23;n.textStyle={...defaultTextStyle(),align:'center',verticalAlign:align,lineHeight:1.35,...(mode==='auto'?{lineHeightAuto:true}:mode==='fixed-px'?{lineHeightPixels:31}:mode==='sketch-fixed'?{lineHeightPixels:31,lineBoxBaseline:'sketch-fixed-advance'}:mode==='figma-leading'?{lineHeightPixels:31,lineBoxBaseline:'figma-pixel-leading'}:mode==='figma-metrics'?{lineBoxBaseline:'figma-font-metrics',lineHeightAuto:true}:{})};doc.pages[0].children=[n.id];doc.nodes[n.id]=n
 const [bytes]=export_sketch_report_json(JSON.stringify(doc)),zip=unzipSync(bytes),pageName=Object.keys(zip).find(k=>k.startsWith('pages/')&&k.endsWith('.json'))!,page=JSON.parse(strFromU8(zip[pageName])),layer=page.layers.find((l:any)=>l._class==='text'),para=layer.attributedString.attributes[0].attributes.paragraphStyle
 if(mode==='ratio')expect(para.lineHeightMultiple).toBe(1.35)
 const out=validateDocument(parseDocumentJson(import_sketch_json(bytes)).document),t=Object.values(out.nodes).find(n=>n.kind==='text')!
 expect(render(out)).toEqual(render(doc));
 expect(t.textStyle?.verticalAlign??'top').toBe(align);if(mode==='fixed-px'||mode==='sketch-fixed'||mode==='figma-leading')expect(para.minimumLineHeight).toBe(31)
 if(mode==='auto'||mode==='figma-metrics')expect(para.lineHeightMultiple).toBeUndefined()
})
