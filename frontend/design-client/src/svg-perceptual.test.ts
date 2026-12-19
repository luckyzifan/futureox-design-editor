import { parseDocumentJson } from './document-compact-json'
import {expect, test} from 'vitest'
import {sketchColors,colorId as id} from '../scripts/sketch-color-fixture'
import {compatibleSketchSvg,exportImage} from './export'
import {import_sketch_json,export_sketch_json} from './generated/design-kernel/design_kernel'
import {importSvg} from './import-svg'
import {svgGradientOption} from './svg-perceptual'
import {effect,stroke,validateDocument} from './model'

const fixture=(space:1|2=1,borders=false)=>validateDocument(parseDocumentJson(import_sketch_json(sketchColors(space,borders))).document)
const target=(n:number)=>({kind:'selection' as const,nodeIds:[id(n)]})

test.each([4,5,8,9])('case %s has an opt-in portable vector representation with recoverable original stops',async n=>{
  const doc=fixture(), source=doc.nodes[id(n)].fills[0]
  const original=structuredClone(doc)
  expect(svgGradientOption(doc,id(n))).toBe('available')
  await expect(exportImage(doc,id(2),'svg',1,undefined,undefined,target(n))).rejects.toThrow(/扩展渐变/)
  const svg=await compatibleSketchSvg(doc,id(2),target(n)).blob.text()
  expect(svg).toContain('0.5/255')
  expect(svg).not.toMatch(/<image|<foreignObject|<script|<filter/)
  expect((svg.match(/<stop /g)??[]).length).toBeGreaterThan(3)
  const restored=validateDocument(importSvg(svg).document)
  const paint=Object.values(restored.nodes).flatMap(n=>n.fills).find(p=>!!p.colorInterpolation)!
  const layer=Object.values(restored.nodes).find(n=>n.fills.includes(paint))!
  expect([layer.width,layer.height]).toEqual([128,32])
  expect(restored.schemaVersion).toBe(38)
  expect(restored.designSystem!.sketchContainers!.sketchDocumentColorSpace).toBe(1)
  expect(paint).toMatchObject({kind:source.kind,colorInterpolation:source.colorInterpolation,stops:source.stops})
  expect(export_sketch_json(JSON.stringify(restored)).length).toBeGreaterThan(0)
  expect(doc).toEqual(original)
  expect(()=>importSvg(svg.replace('stop-opacity="1"','stop-opacity="0.5"'))).toThrow(/无法安全恢复/)
  expect(()=>importSvg(svg.replace('fill-opacity="1"','fill-opacity="0.5"'))).toThrow(/无法安全恢复/)
  expect(()=>importSvg(svg.replace('gradientTransform="matrix(', 'gradientTransform="translate(1) matrix('))).toThrow(/无法安全恢复/)
  expect(()=>importSvg(svg.replace(/stop-color="[^"]+"/,'stop-color="#000000"'))).toThrow(/无法安全恢复/)
  const changed=importSvg(svg.replace(/(<g [^>]* opacity=")1"/,'$10.7"')).document
  expect(Object.values(changed.nodes).some(n=>n.opacity===0.7)).toBe(true)
  expect(()=>importSvg(svg.replace('stop-color="','style="stop-opacity:.5" stop-color="'))).toThrow()
  expect(()=>importSvg(svg.replace('<defs>', '<defs><style>stop{stop-color:blue!important}</style>'))).toThrow()
  expect(()=>importSvg(svg.replace('data-futureox-gradient=', 'class="changed" data-futureox-gradient='))).toThrow()
  expect(()=>importSvg(svg.replace('<stop ', '<stop class="changed" '))).toThrow()
  expect(()=>importSvg(svg.replace('style="mix-blend-mode:normal"', 'style="mix-blend-mode:normal;fill-opacity:0.2"'))).toThrow()
})

test('P3, effects, blends, angular paints and combined gradient paints stay blocked',()=>{
  const wide=fixture(2)
  expect(svgGradientOption(wide,id(4))).toBe('blocked')
  expect(()=>compatibleSketchSvg(wide,id(2),target(4))).toThrow()
  const cases=Array.from({length:5},()=>fixture())
  cases[0].nodes[id(4)].effects=[effect('shadow')]
  cases[1].nodes[id(4)].blend='multiply'
  cases[2].nodes[id(4)].fills[0].kind='angular'
  const edge=stroke()
  edge.paint=cases[3].nodes[id(4)].fills[0]
  cases[3].nodes[id(4)].strokes=[edge]
  cases[4].nodes[id(4)].fills[0].stops[0].color='color(srgb 1.01 0 0)'
  for(const doc of cases) {
    expect(svgGradientOption(doc,id(4))).toBe('blocked')
    expect(()=>compatibleSketchSvg(doc,id(2),target(4))).toThrow()
  }
  expect(svgGradientOption(fixture(),id(3))).toBe('none')
})

test.each([4,5,8,9])('border %s restores the actual centered Sketch stroke and its original stops',async n=>{
  const doc=fixture(1,true), edge=doc.nodes[id(n)].strokes[0]
  const original=structuredClone(doc)
  expect(svgGradientOption(doc,id(n))).toBe('available')
  await expect(exportImage(doc,id(2),'svg',1,undefined,undefined,target(n))).rejects.toThrow(/扩展渐变/)
  const svg=await compatibleSketchSvg(doc,id(2),target(n)).blob.text()
  expect(svg).toContain(`stroke="url(#stroke-${id(n)}-0)"`)
  expect(svg).toContain('width="136" height="40"')
  expect(svg).toContain('0.5/255')
  expect(svg).not.toMatch(/<image|<foreignObject|<script|<filter/)
  expect((svg.match(/<stop /g)??[]).length).toBeGreaterThan(3)
  const restored=validateDocument(importSvg(svg).document)
  const layer=Object.values(restored.nodes).find(n=>n.strokes.length)!
  expect([layer.kind,layer.width,layer.height]).toEqual(['rectangle',128,32])
  expect(layer.strokes[0]).toMatchObject({align:'center',width:8,join:'miter',miterLimit:10,centerDashes:true,paint:{
    kind:edge.paint.kind,colorInterpolation:edge.paint.colorInterpolation,stops:edge.paint.stops,
  }})
  expect(svgGradientOption(restored,layer.id)).toBe('available')
  expect(export_sketch_json(JSON.stringify(restored)).length).toBeGreaterThan(0)
  expect(doc).toEqual(original)
  for(const [old,value] of [
    ['stroke-opacity="1"','stroke-opacity="0.5"'], ['stop-opacity="1"','stop-opacity="0.5"'],
    ['gradientTransform="matrix(','gradientTransform="scale(2) matrix('],
  ])expect(()=>importSvg(svg.replace(old,value))).toThrow(/无法安全恢复/)
  const changed = importSvg(svg.replace('stroke-width="8"','stroke-width="5" stroke-dasharray="2,3"'))
  const live = Object.values(changed.document.nodes).flatMap(n=>n.strokes)[0]
  expect(live.width).toBe(5)
  expect(live.centerDashes).toBeFalsy()
  expect(()=>importSvg(svg.replace('stroke-miterlimit="10"','stroke-miterlimit="0x10"'))).toThrow(/stroke-miterlimit/)
})

test('plain Classic borders keep their gradient bounds with the Sketch dash preference enabled',async()=>{
  const doc=fixture(1,true)
  expect(svgGradientOption(doc,id(3))).toBe('none')
  const svg=await (await exportImage(doc,id(2),'svg',1,undefined,undefined,target(3))).blob.text()
  expect(svg).toContain(`stroke="url(#stroke-${id(3)}-0)"`)
  expect(svg).not.toContain('data-futureox-gradient')
})

test('complex or wide-gamut perceptual borders are not offered via the sRGB option',()=>{
  const key=id(4)
  const cases=Array.from({length:10},()=>fixture(1,true))
  cases[0].nodes[key].strokes[0].align='inside'
  cases[1].nodes[key].strokes[0].align='outside'
  cases[2].nodes[key].strokes[0].sideWeights=[1,2,1,2]
  cases[3].nodes[key].strokes[0].dash='1 2'
  cases[4].nodes[key].mask=true
  cases[5].nodes[key].radii[0]=4
  cases[6].nodes[key].strokes.push(stroke())
  cases[7].nodes[key].strokes[0].paint.stops[0].color='color(srgb 1.01 0 0)'
  cases[8].nodes[key].kind='ellipse'
  cases[9].nodes[key].strokes[0].paint.kind='angular'
  for(const doc of [...cases,fixture(2,true)]) {
    expect(svgGradientOption(doc,key)).toBe('blocked')
    expect(()=>compatibleSketchSvg(doc,id(2),target(4))).toThrow()
  }
})
