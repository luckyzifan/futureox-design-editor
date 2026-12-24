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
test('Futureox local bottom-aligned ratio labels retain their own baseline in FIG (#5810)', () => {
  const doc = blank('Local bottom baseline'), text = node('text', 8, 8, 225, 50)
  doc.schemaVersion = 38; text.text = '-3 Label'; text.fontSize = 30
  text.textStyle = { ...defaultTextStyle(), align: 'center', verticalAlign: 'bottom', lineHeight: 1.35 }
  doc.nodes[text.id] = text; doc.pages[0].children = [text.id]
  const [bytes,,notes] = export_fig_report_json(JSON.stringify(doc), undefined, font)
  const meta = JSON.parse(strFromU8(unzipSync(bytes)['meta.json']))
  expect(Object.values(meta.futureox_text_line_box_baselines)).toEqual(['futureox-default'])
  expect(notes).toContain('text-default-baseline-retained-for-futureox')
  const reopened = validateDocument(importFig(bytes).document), label = Object.values(reopened.nodes).find(n => n.kind === 'text')!
  expect(label.textStyle?.lineBoxBaseline).toBeFalsy()
  expect(label.textStyle?.verticalAlign).toBe('bottom')
  expect(render(reopened)).toEqual(render(doc))
})
test('native Figma pixel-leading and Auto are not relabelled as local default', () => {
  const doc = blank(), text = node('text'), auto = node('text')
  doc.schemaVersion = 38; text.text='Native'; auto.text='Auto'; text.textStyle = {...defaultTextStyle(), lineHeight: 1.35, verticalAlign:'bottom',lineBoxBaseline:'figma-pixel-leading'}
  auto.textStyle = {...defaultTextStyle(),lineHeightAuto:true,verticalAlign:'bottom',lineBoxBaseline:'figma-font-metrics'}
  doc.nodes[text.id]=text;doc.nodes[auto.id]=auto;doc.pages[0].children=[text.id,auto.id]
  const [bytes,,notes]=export_fig_report_json(JSON.stringify(doc),undefined,font)
  expect(notes).not.toContain('text-default-baseline-retained-for-futureox')
  const out=validateDocument(importFig(bytes).document),a=Object.values(out.nodes).find(n=>n.text==='Native')!,b=Object.values(out.nodes).find(n=>n.text==='Auto')!
  expect(a.textStyle?.lineBoxBaseline).toBe('figma-pixel-leading');expect(b.textStyle?.lineHeightAuto).toBe(true)
})

for (const fixed of [false,true]) test(`local bottom multiline ${fixed?'fixed pixels':'ratio'} preserves only the own FIG metric`,()=>{
 const d=blank('Local line box'),n=node('text',8,8,225,70);d.schemaVersion=38;n.text='-3 Label\nSecond';n.fontSize=23;n.textStyle={...defaultTextStyle(),align:'center',verticalAlign:'bottom',lineHeight:1.35,...(fixed?{lineHeightPixels:31}:{})};d.pages[0].children=[n.id];d.nodes[n.id]=n
 const [bytes,,notes]=export_fig_report_json(JSON.stringify(d),undefined,font),files=unzipSync(bytes),meta=JSON.parse(strFromU8(files['meta.json']))
 expect(Object.values(meta.futureox_text_line_box_baselines)).toEqual(['futureox-default']);expect(notes).toContain('text-default-baseline-retained-for-futureox')
 const local=validateDocument(importFig(bytes).document);expect(render(local)).toEqual(render(d))
 const l=Object.values(local.nodes).find(n=>n.kind==='text')!;expect(l.textStyle?.lineBoxBaseline).toBeFalsy()
 meta.generator='external-fixture';files['meta.json']=strToU8(JSON.stringify(meta))
 const foreign=validateDocument(importFig(zipSync(files)).document),f=Object.values(foreign.nodes).find(n=>n.kind==='text')!
 expect(f.textStyle?.lineBoxBaseline).toBe('figma-pixel-leading')
})
