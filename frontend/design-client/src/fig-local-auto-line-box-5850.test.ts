import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { blank, node, defaultTextStyle, validateDocument } from './model'
import { VectorEngine, export_fig_report_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'

const font = readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url))
function render(doc: ReturnType<typeof blank>) {
  const e = new VectorEngine()
  try {
    e.load_font(font); e.load_document(JSON.stringify(doc))
    return e.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 256, height: 96, view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic' }))
  } finally { e.free() }
}

for(const ratio of [1,1.35]) for(const align of ['top','bottom'] as const)test(`local Auto ratio ${ratio}/${align} retains pixels (#5850)`,()=>{
 const d=blank('Local Auto'),n=node('text',8,8,225,70);d.schemaVersion=38;n.text='-3 Label\nSecond';n.fontSize=23;n.textStyle={...defaultTextStyle(),align:'center',verticalAlign:align,lineHeight:ratio,lineHeightAuto:true,wrap:true};d.pages[0].children=[n.id];d.nodes[n.id]=n
 const [bytes,,notes]=export_fig_report_json(JSON.stringify(d),undefined,font),files=unzipSync(bytes),meta=JSON.parse(strFromU8(files['meta.json']))
 expect(Object.values(meta.futureox_local_auto_line_heights)).toEqual([ratio]);expect(notes).toContain('text-local-auto-line-box-retained-for-futureox')
 const out=validateDocument(importFig(bytes).document),t=Object.values(out.nodes).find(n=>n.kind==='text')!;expect(t.textStyle?.lineHeightAuto).toBe(true);expect(t.textStyle?.lineHeight).toBe(ratio);expect(t.textStyle?.lineBoxBaseline).toBeFalsy();expect(render(out)).toEqual(render(d))
 const key=Object.keys(meta.futureox_local_auto_line_heights)[0]
 for(const guard of ['foreign','invalid'] as const){
  const changed=structuredClone(meta);if(guard==='foreign')changed.generator='external-fixture';else changed.futureox_local_auto_line_heights[key]=1e30
  files['meta.json']=strToU8(JSON.stringify(changed));const f=Object.values(validateDocument(importFig(zipSync(files)).document).nodes).find(n=>n.kind==='text')!
  delete changed.futureox_local_auto_line_heights;files['meta.json']=strToU8(JSON.stringify(changed))
  const control=Object.values(validateDocument(importFig(zipSync(files)).document).nodes).find(n=>n.kind==='text')!
  expect(f.textStyle).toEqual(control.textStyle);expect(f.textStyle?.lineBoxBaseline).toBeTruthy()
 }
})
test('genuine Figma default Auto remains native',()=>{
 const d=blank(),n=node('text',8,8,225,70);d.schemaVersion=38;n.text='Native Auto';n.textStyle={...defaultTextStyle(),lineHeightAuto:true,lineHeight:1,wrap:true,lineBoxBaseline:'figma-font-metrics'};d.pages[0].children=[n.id];d.nodes[n.id]=n
 const [bytes,,notes]=export_fig_report_json(JSON.stringify(d),undefined,font),meta=JSON.parse(strFromU8(unzipSync(bytes)['meta.json']));expect(meta.futureox_local_auto_line_heights).toBeUndefined();expect(notes).not.toContain('text-local-auto-line-box-retained-for-futureox')
 const out=Object.values(validateDocument(importFig(bytes).document).nodes).find(n=>n.kind==='text')!;expect(out.textStyle?.lineBoxBaseline).toBe('figma-font-metrics')
})
