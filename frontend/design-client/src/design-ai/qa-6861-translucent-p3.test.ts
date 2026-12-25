import { expect, test } from 'vitest'
import { blank, node, paint, type DesignDocument } from '../model'
import { defaultColorSettings } from '../color'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { lintDesignDocument } from './design-linter'
import { decodePngRgba8 } from '../../scripts/lib/png-rgba'
function decode(c: number) { return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4 }
function luma(pixel: Uint8Array) { return .2289745640697488 * decode(pixel[0]/255) + .6917385218365064 * decode(pixel[1]/255) + .079286914093745 * decode(pixel[2]/255) }
function cpuPixel(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    const png=engine.render_region_png(JSON.stringify({pageId:doc.pages[0].id,bounds:{x:0,y:0,width:32,height:32},scale:1,bitDepth:8,includePageBackground:true,rasterProfile:'figma',colorOutput:{space:'display-p3',toneMap:'clip'}}))
    const raw=decodePngRgba8(Buffer.from(png),{width:32,height:32})
    return raw.slice((16*32+16)*4,(16*32+16)*4+4)
  } finally { engine.free() }
}
for (const profile of ['linear','encoded'] as const) for (const style of ['paint-alpha','layer-alpha','run-alpha'] as const)
test(`#6861 ${profile} P3 ${style} contrast agrees with actual CPU compositing`, () => {
  const doc=blank(); doc.schemaVersion=4;doc.rasterProfile='figma'
  doc.colorManagement={...defaultColorSettings(),documentSpace:'display-p3',...(profile==='encoded'?{compositingSpace:'display-p3' as const}:{})}
  const page=doc.pages[0];page.background='color(display-p3 0 0 0)'
  const layer=node('text',0,0,32,32);layer.fontSize=14;layer.text='QA'
  layer.fills=[paint(style==='paint-alpha'?'color(display-p3 1 0 0 / .5)':'color(display-p3 1 0 0)')];layer.strokes=[]
  if(style==='layer-alpha')layer.opacity=.5
  if(style==='run-alpha') { layer.fills=[paint('color(display-p3 0 0 0)')]; layer.textRuns=[{start:0,end:2,color:'color(display-p3 1 0 0 / .5)'}] }
  doc.nodes[layer.id]=layer;page.children=[layer.id]
  const measured=structuredClone(doc);const solid=node('rectangle',0,0,32,32);solid.strokes=[]
  solid.id=layer.id;solid.fills=[paint(style==='layer-alpha'?'color(display-p3 1 0 0)':'color(display-p3 1 0 0 / .5)')]
  solid.opacity=style==='layer-alpha'?.5:1;measured.nodes[layer.id]=solid
  const actual=cpuPixel(measured);expect(actual[3]).toBe(255)
  const ratio=(luma(actual)+.05)/.05
  const expected=profile==='linear' ? (.2289745640697488*.5+.05)/.05 : (.2289745640697488*decode(.5)+.05)/.05
  expect(Math.abs(ratio-expected)).toBeLessThan(.04)
  const finding=lintDesignDocument(doc,{contrast:'AAA',rules:['wcag-contrast']}).findings.find(item=>item.rule==='wcag-contrast')
  expect(finding).toBeTruthy()
  const reported=Number(finding?.message.match(/Contrast ratio ([0-9.]+):1/)?.[1])
  expect(Math.abs(reported-expected)).toBeLessThan(.015)
})

for (const profile of ['linear','encoded'] as const)
test(`#6861 ${profile} managed P3 inherited translucent surface and untagged color follow CPU appearance`, () => {
  const doc=blank();doc.schemaVersion=4;doc.rasterProfile='figma'
  doc.colorManagement={...defaultColorSettings(),documentSpace:'display-p3',...(profile==='encoded'?{compositingSpace:'display-p3' as const}:{})}
  const page=doc.pages[0];page.background='color(display-p3 0 0 0)'
  const frame=node('frame',0,0,32,32), text=node('text',0,0,32,32)
  frame.fills=[paint('color(display-p3 0 1 0 / .4)')];frame.strokes=[]
  text.text='QA';text.fontSize=14;text.fills=[paint('#ff0000')];text.opacity=.5;text.strokes=[]
  frame.children=[text.id];doc.nodes[frame.id]=frame;doc.nodes[text.id]=text;page.children=[frame.id]
  const background=structuredClone(doc);background.nodes[frame.id].children=[];delete background.nodes[text.id]
  const foreground=structuredClone(doc);const square=node('rectangle',0,0,32,32);square.id=text.id;square.fills=[paint('#ff0000')];square.opacity=.5;square.strokes=[];foreground.nodes[text.id]=square
  const bg=luma(cpuPixel(background)),fg=luma(cpuPixel(foreground))
  const actual=(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)
  const finding=lintDesignDocument(doc,{contrast:'AAA',rules:['wcag-contrast']}).findings.find(item=>item.rule==='wcag-contrast')
  expect(finding).toBeTruthy()
  const reported=Number(finding?.message.match(/Contrast ratio ([0-9.]+):1/)?.[1])
  expect(Math.abs(reported-actual)).toBeLessThan(.04)
})
