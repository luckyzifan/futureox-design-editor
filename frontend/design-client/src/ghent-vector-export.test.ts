import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { defaultColorSettings } from './color'
import { blank, effect, node, paint, type DesignDocument } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { setSketchExportTrim, setSketchFrameFillIncludedInExport } from './export-metadata'
import { exportImage, exportPdfVector, pdfVectorIssues, rasterExportBounds, svgExportIssues, svgSource } from './export'

function fixture() {
  const doc = blank('Vector trim')
  const page = doc.pages[0]
  const frame = node('frame', 12, 16, 64, 64), ink = node('rectangle', 7, 11, 48, 36)
  frame.fills = []
  frame.strokes = ink.strokes = []
  frame.clip = true
  frame.children = [ink.id]
  ink.fills = [paint('#ff0000')]
  doc.nodes[ink.id] = ink
  doc.nodes[frame.id] = frame
  page.children = [frame.id]
  const target = { kind: 'selection' as const, nodeIds: [frame.id] }
  setSketchExportTrim(doc, frame, true)
  return { doc, page, frame, ink, target }
}

test('Sketch SVG trim uses painted geometry, integer document edges and the logical 1x viewport', async () => {
  const { doc, frame, page, target, ink } = fixture()
  expect(svgSource(doc, page.id, target, 2).box).toEqual({ x: 19, y: 27, width: 48, height: 36 })
  for (const scale of [1, 2, 50/64]) {
    const { blob } = await exportImage(doc, page.id, 'svg', scale, undefined, undefined, target)
    const svg = await blob.text()
    expect(svg).toMatch(/width="48" height="36" viewBox="0 0 48 36"/)
    expect(svg).toContain('translate(-19 -27)')
    expect(svg).toContain('<path')
    expect(svg).not.toContain('<image')
  }
  frame.transform[4] += 0.7
  ink.transform[4] = 7.9
  ink.width = 48.09
  expect(svgSource(doc, page.id, target).box).toEqual({ x: 20, y: 27, width: 49, height: 36 })
})

test('disabled, invisible, clipped and omitted frame fills match Sketch vector extents', () => {
  const { doc, page, target, frame, ink } = fixture()
  const svg = () => svgSource(structuredClone(doc), page.id, target)
  ink.opacity = 0
  expect(svg().box.width).toBe(48)
  ink.opacity = 1
  ink.fills[0].visible = false
  expect(svg().box.width).toBe(0)
  ink.fills[0].visible = true
  ink.visible = false
  expect(svg().box.height).toBe(0)
  ink.visible = true
  ink.transform[4] = 52
  expect(svg().box.width).toBe(12)
  frame.clip = false
  expect(svg().box.width).toBe(48)
  frame.clip = true
  frame.fills = [paint('#ababab')]
  setSketchFrameFillIncludedInExport(doc, frame, false)
  expect(svg().box.width).toBe(64)
  expect(svg().source).not.toContain('#ababab')
  setSketchExportTrim(doc, frame, false)
  expect(svg().box).toEqual({ x: 12, y: 16, width: 64, height: 64 })
})

test('a vector Fade is one user-space opacity mask around the complete isolated layer', async () => {
  const { doc, frame, page, target } = fixture()
  doc.schemaVersion = 38
  frame.sketchFade = { enabled: true, radial: false, from: [0, .5], to: [1, .5], ellipse: 0,
    stops: [{ position: 0, alpha: 1 }, { position: .4, alpha: .75 }, { position: 1, alpha: 0 }] }
  const { source, issues } = svgSource(doc, page.id, target)
  expect(issues).toEqual([])
  expect(source).toContain('gradientUnits="userSpaceOnUse" x1="0" y1="32" x2="64" y2="32"')
  expect(source).toContain(`mask="url(#fade-${frame.id})"`)
  expect(source).toContain('stop-opacity="0.75"')
  expect(source).not.toContain('<image')
  const pdf = await exportImage(doc,page.id,'pdf-vector',1,undefined,undefined,target)
  const tokens = await pdf.blob.text()
  expect(pdf.fallback).toBeFalsy()
  expect(tokens).toContain('/SMask << /S /Luminosity')
  expect(tokens).toContain('/FunctionType 3')
  expect(tokens).not.toContain('/Subtype /Image')
  frame.sketchFade.enabled = false
  expect(svgSource(structuredClone(doc),page.id,target).source).not.toContain(`id="fade-${frame.id}"`)
})

test('trim isolates its frame even beside an unrelated schema 38 sibling', async () => {
  const { doc, page, target } = fixture()
  const extra = node('rectangle', 150, 130, 32, 32)
  extra.cornerStyle = 'angled'
  doc.nodes[extra.id] = extra
  page.children.push(extra.id)
  doc.schemaVersion = 38
  const before = structuredClone(doc)
  const svg = await (await exportImage(doc, page.id, 'svg', 1, undefined, undefined, target)).blob.text()
  expect(svg).toContain('viewBox="0 0 48 36"')
  expect(svg).not.toContain(extra.id)
  expect(doc).toEqual(before)
})

test('a faded shape mask preserves the clipped sibling viewport in PNG, SVG and vector PDF', async () => {
  const { doc, page, frame, ink, target } = fixture()
  doc.schemaVersion = 38
  const mask = node('rectangle', 8, 8, 48, 48)
  mask.mask = true
  mask.maskType = 'shape'
  mask.maskChain = 'start'
  mask.opacity = 1 // Uniform opacity multiplies the shared progressive ramp, so test a visible mask.
  mask.sketchFade = { enabled: true, radial: false, from: [0,.5], to: [1,.5], ellipse: 0,
    stops: [{position: 0, alpha: 1}, {position: 1, alpha: 0}] }
  doc.nodes[mask.id] = mask
  frame.children.unshift(mask.id)
  ink.transform[4] = 0
  ink.transform[5] = 12
  ink.width = 64
  ink.height = 24
  const sibling = {kind:'selection' as const, nodeIds:[ink.id]}
  const pngBox = () => rasterExportBounds(structuredClone(doc), page.id, sibling)
  expect(pngBox()).toEqual({x:20,y:28,width:48,height:24})
  expect(pdfVectorIssues(doc,page.id,target)).toEqual([])
  const combined = await exportPdfVector(doc,page.id,target)
  expect(combined.fallback).toBeFalsy()
  const alphaAt = (document: DesignDocument) => {
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(document))
      const rgba = engine.render_rgba(JSON.stringify({
        pageId: page.id, width: 96, height: 96, view: { x: 0, y: 0, zoom: 1 },
        rasterProfile: 'analytic', transparent: true, grid: false,
      }))
      return rgba[(32 * 96 + 30) * 4 + 3]
    } finally { engine.free() }
  }
  const full = alphaAt(doc)
  expect(full).toBeGreaterThan(100)
  const halfOpacity = structuredClone(doc)
  halfOpacity.nodes[mask.id].opacity = .5
  expect(Math.abs(alphaAt(halfOpacity) - full / 2)).toBeLessThanOrEqual(2)
  const zeroOpacity = structuredClone(doc)
  zeroOpacity.nodes[mask.id].opacity = 0
  expect(alphaAt(zeroOpacity)).toBe(0)
  const halfPdf = await exportPdfVector(halfOpacity,page.id,target)
  expect(halfPdf.fallback).toBeFalsy()
  const halfText = await halfPdf.blob.text()
  expect(halfText).toContain('/SMask << /S /Alpha')
  expect(halfText).toContain('/SMask << /S /Luminosity')
  expect(halfText).not.toContain('/Subtype /Image')
  const emptyPdf = await exportPdfVector(zeroOpacity,page.id,target)
  expect(emptyPdf.fallback).toBeFalsy()
  expect(await emptyPdf.blob.text()).not.toContain('/SMask')

  const source = await combined.blob.text()
  expect(source).toContain('/SMask << /S /Alpha')
  expect(source).toContain('/SMask << /S /Luminosity')
  expect(source).not.toContain('/Subtype /Image')
  expect(svgExportIssues(doc,page.id)).toEqual([])
  const composite = await (await exportImage(doc,page.id,'svg',1,undefined,undefined,target)).blob.text()
  expect(composite).not.toContain('<image')
  expect(composite.match(/<linearGradient id="fade-stops-/g)).toHaveLength(1)
  expect(composite.match(/mask="url\(#fade-/g)).toHaveLength(1)
  expect(composite).toContain('mask="url(#mask-')
  const dependent = structuredClone(doc)
  const multiply = structuredClone(doc)
  multiply.nodes[mask.id].blend = 'multiply'
  expect(svgExportIssues(multiply,page.id)).toEqual([])
  expect(pdfVectorIssues(multiply,page.id,target)).toEqual([])
  const blended = await exportPdfVector(multiply,page.id,target)
  expect(await blended.blob.text()).toContain('/BM /Multiply /SMask << /S /Luminosity')
  dependent.nodes[mask.id].blend = 'color-dodge'
  expect(svgExportIssues(dependent,page.id)).toContain('Sketch Fade')
  expect(pdfVectorIssues(dependent,page.id,target)).toContain('蒙版混合效果')
  const wide = structuredClone(doc)
  wide.rasterProfile = 'figma'
  wide.colorManagement = {...defaultColorSettings(), documentSpace:'display-p3'}
  wide.nodes[ink.id].fills[0].color = 'color(display-p3 1.4 0 0)'
  expect(pdfVectorIssues(wide,page.id,target)).toContain('线性光广色域/HDR 合成')
  await expect(exportPdfVector(wide,page.id,target)).rejects.toThrow('HDR')
  const p3 = structuredClone(wide)
  p3.colorManagement!.compositingSpace = 'display-p3'
  expect(pdfVectorIssues(p3,page.id,target)).toContain('线性光广色域/HDR 合成')
  p3.nodes[ink.id].fills[0].color = 'color(display-p3 0 1 0)'
  const bounded = structuredClone(p3)
  expect(pdfVectorIssues(bounded,page.id,target)).toEqual([])
  await expect(exportImage(bounded,page.id,'pdf-vector',1,{space:'srgb',toneMap:'clip'},undefined,target))
    .rejects.toThrow('Display P3')
  const tagged = await exportPdfVector(bounded,page.id,target)
  expect(tagged.fallback).toBeFalsy()
  const taggedSource = await tagged.blob.text()
  expect(taggedSource).toContain('/Group << /S /Transparency /CS [/ICCBased')
  expect(taggedSource).toContain('0 1 0 rg')
  const svg = await (await exportImage(doc, page.id, 'svg', 2, undefined, undefined, sibling)).blob.text()
  expect(svg).toContain('width="48" height="24" viewBox="0 0 48 24"')
  expect(svg).not.toContain('<image')
  expect(svg).not.toContain('mask="url(#fade-')
  const pdf = await exportPdfVector(doc, page.id, sibling)
  expect(pdf.fallback).toBeFalsy()
  expect(await pdf.blob.text()).toContain('/MediaBox [0 0 48 24]')
  mask.radii[0] = 8
  expect(pdfVectorIssues(doc, page.id, sibling)).toContain('蒙版')
  expect(() => svgSource(structuredClone(doc), page.id, sibling)).toThrow('蒙版')
  mask.radii[0] = 0
  ink.maskChain = 'break'
  expect(pngBox().width).toBe(64)
  delete ink.maskChain
  mask.maskType = 'outline'
  expect(pngBox().width).toBe(64)
  mask.maskType = 'shape'
  mask.sketchFade.enabled = false
  expect(pngBox().width).toBe(64)
  mask.sketchFade.enabled = true
  page.children = frame.children
  delete doc.nodes[frame.id]
  expect(pngBox()).toEqual({x:8,y:12,width:48,height:24})
  frame.transform = [1, 0, 0, 1, 0, 0]
  frame.children = [ink.id]
  page.children = [mask.id, frame.id]
  doc.nodes[frame.id] = frame
  expect(pngBox()).toEqual({x:8,y:12,width:48,height:24})
  expect(svgSource(structuredClone(doc),page.id,sibling).box).toEqual(pngBox())
})

test('#5942 vector PDF honors explicit sRGB/Display P3 output and rejects sRGB on P3 documents', async () => {
  const { doc, page, target, ink } = fixture()
  ink.fills = [paint('#ff0000')]
  const srgb = await (await exportPdfVector(doc, page.id, target, undefined, { space: 'srgb', toneMap: 'clip' })).blob.text()
  expect(srgb).toContain('1 0 0 rg')
  const p3 = await (await exportPdfVector(doc, page.id, target, undefined, { space: 'display-p3', toneMap: 'clip' })).blob.text()
  expect(p3).toContain('/Group << /S /Transparency /CS [/ICCBased')
  expect(p3).toContain('1 0 0 rg')
  const managed = structuredClone(doc)
  managed.schemaVersion = 38
  managed.rasterProfile = 'figma'
  managed.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  await expect(exportPdfVector(managed, page.id, target, undefined, { space: 'srgb', toneMap: 'clip' })).rejects.toThrow('Display P3')
})

test('SVG retains an alpha mask with its own opacity ramp even when its underpaint is hidden', async () => {
  const { doc,page,frame,ink,target } = fixture()
  doc.schemaVersion = 38
  const mask = node('rectangle',0,0,60,60)
  mask.mask = true
  mask.maskType = 'alpha'
  mask.maskChain = 'start'
  mask.visible = false
  mask.opacity = 0
  mask.sketchFade = { enabled:true, radial:true, ellipse:0.7, from:[.5,.5], to:[1,.5],
    stops:[{position:0,alpha:1},{position:1,alpha:0}] }
  ink.fills = [paint('color(srgb 0 0 1 / 1)')]
  doc.nodes[mask.id] = mask
  frame.children.unshift(mask.id)
  const before = structuredClone(doc)
  const svg = await (await exportImage(doc,page.id,'svg',1,undefined,undefined,target)).blob.text()
  expect(svg).toContain('fill="rgb(0%,0%,100%)"')
  expect(svg.match(/<radialGradient id="fade-stops-/g)).toHaveLength(1)
  expect(svg).toContain('mask="url(#mask-')
  expect(svg).not.toContain('<image')
  expect(doc).toEqual(before)
  const vector = await exportPdfVector(doc,page.id,target)
  expect(vector.fallback).toBeFalsy()
  expect(await vector.blob.text()).toContain('/SMask << /S /Alpha')
  mask.effects.push(effect('blur'))
  expect(pdfVectorIssues(structuredClone(doc), page.id, target)).toContain('滤镜效果')
  expect(svgExportIssues(structuredClone(doc), page.id)).toContain('滤镜效果')
})

test('Classic transparent stops remain vector paint; unsupported interpolation stays disabled', async () => {
  const { doc,page,frame,ink,target } = fixture()
  doc.schemaVersion = 38
  setSketchExportTrim(doc,frame,false)
  const gradient = paint('#000000','linear')
  gradient.colorInterpolation = 'rgb'
  gradient.transform = [1,0,0,1,0,0]
  gradient.stops = [
    {offset:0,color:'color(srgb 1 0 0 / 0)'},
    {offset:0.5,color:'#00ff00'},
    {offset:1,color:'color(srgb 0 0 1 / 0.5)'},
  ]
  ink.fills = [gradient]
  expect(svgExportIssues(doc,page.id)).toEqual([])
  const svg = await (await exportImage(doc,page.id,'svg',1,undefined,undefined,target)).blob.text()
  expect(svg).toContain('stop-color="rgb(100%,0%,0%)" stop-opacity="0"')
  expect(svg).toContain('stop-color="rgb(0%,0%,100%)" stop-opacity="0.5"')
  expect(pdfVectorIssues(doc,page.id,target)).toEqual([])
  const vector = await exportPdfVector(doc,page.id,target)
  const bytes = await vector.blob.text()
  expect(vector.fallback).toBeFalsy()
  expect(bytes).toContain('/ShadingType 2 /ColorSpace /DeviceGray')
  expect(bytes).toContain('/C0 [1 0 0] /C1 [0 1 0]')
  expect(bytes).not.toContain('/Subtype /Image')
  for (const mode of ['oklab','oklch'] as const) {
    const perceptual = structuredClone(doc)
    perceptual.nodes[ink.id].fills[0].colorInterpolation = mode
    expect(pdfVectorIssues(perceptual,page.id,target)).toEqual([])
    const pdf = await exportPdfVector(perceptual,page.id,target)
    expect(pdf.fallback).toBeFalsy()
    const functions = await pdf.blob.text()
    expect(functions).toContain('/FunctionType 4')
    expect(functions).not.toContain('/Subtype /Image')
    expect(svgExportIssues(perceptual,page.id)).toContain('扩展渐变或图片裁切')
  }
})

test('ordered SVG masks use their local viewport for distant page coordinates', () => {
  const doc = blank()
  doc.schemaVersion = 38
  const region = { x:234567, y:-123456, width:64, height:64 }
  const mask = node('rectangle',region.x+8,region.y+8,48,48)
  mask.mask = true
  mask.maskType = 'shape'
  mask.maskChain = 'start'
  mask.sketchFade = {enabled:true,radial:false,ellipse:0,from:[0,0.5],to:[1,0.5],
    stops:[{position:0,alpha:1},{position:1,alpha:0}]}
  const ink = node('rectangle',region.x,region.y,64,64)
  doc.nodes[mask.id] = mask
  doc.nodes[ink.id] = ink
  doc.pages[0].children = [mask.id,ink.id]
  const {source, issues} = svgSource(doc,doc.pages[0].id,{kind:'slice',bounds:region})
  expect(issues).toEqual([])
  expect(source).toMatch(/<mask id="mask-[^"]+" maskUnits="userSpaceOnUse" x="234567" y="-123456" width="64" height="64"/)
})

test('encoded Sketch P3 exports straight SVG colors and opacity without quantizing the stops',async()=>{
  const {doc,page,ink,target}=fixture()
  doc.schemaVersion=38
  doc.rasterProfile='figma'
  doc.colorManagement={...defaultColorSettings(),documentSpace:'display-p3',compositingSpace:'display-p3'}
  ink.fills=[{...paint('#ff0000'),kind:'linear',colorInterpolation:'rgb',stops:[
    {offset:0,color:'#ff0000'},
    {offset:.5,color:'color(display-p3 0.214123456789 0.75 0.3 / 0.7)'},
    {offset:1,color:'color(display-p3 0 0 1 / 0)'},
  ]}]
  const original=structuredClone(doc)
  expect(svgExportIssues(doc,page.id)).toEqual([])
  const asset=await exportImage(doc,page.id,'svg',1,{space:'display-p3',toneMap:'clip'},undefined,target)
  const svg=await asset.blob.text()
  expect(svg).toContain('stop-color="color(display-p3 1 0 0)"')
  expect(svg).toContain('stop-color="color(display-p3 0.214123456789 0.75 0.3)" stop-opacity="0.7"')
  expect(svg).toContain('stop-color="color(display-p3 0 0 1)" stop-opacity="0"')
  expect(svg).not.toContain('<image')
  expect(doc).toEqual(original)
  await expect(exportImage(doc,page.id,'svg',1,{space:'srgb',toneMap:'clip'},undefined,target)).rejects.toThrow('Display P3')
  for(const unsupported of ['color(display-p3 -0.01 0 1)','color(display-p3 0 1.00001 0)']) {
    const hdr=structuredClone(doc)
    hdr.nodes[ink.id].fills[0].stops[0].color=unsupported
    expect(svgExportIssues(hdr,page.id)).toContain('线性光广色域/HDR 合成')
  }
  const blend=structuredClone(doc)
  blend.nodes[ink.id].blend='multiply'
  expect(svgExportIssues(blend,page.id)).toContain('Display P3 混合效果')
})

test('rotated uniform Sketch rounded masks preserve the native SVG rect and its clip', () => {
  const {doc,page,ink,frame,target} = fixture()
  doc.schemaVersion = 38
  const mask = node('rectangle',8,8,48,48)
  mask.maskType = 'shape'
  mask.mask = true
  mask.maskChain = 'start'
  mask.radii = [6,6,6,6]
  mask.sketchFade = {enabled:true,radial:false,from:[0,.5],to:[1,.5],ellipse:0,
    stops:[{position:0,alpha:1},{position:1,alpha:0}]}
  const angle = -21*Math.PI/180, c = Math.cos(angle), s = Math.sin(angle)
  mask.transform = [c,s,-s,c,32-24*c+24*s,32-24*s-24*c]
  doc.nodes[mask.id] = mask
  frame.children = [mask.id,ink.id]
  const output = () => svgSource(structuredClone(doc),page.id,target).source
  const svg = output()
  expect(svg.match(/rx="6" ry="6"/g)).toHaveLength(1)
  mask.fills.push(paint('#aa2244'))
  expect(output().match(/rx="6" ry="6"/g)).toHaveLength(3)
  mask.fills.pop()
  expect(svg).not.toContain('<image')
  mask.radii[2] = 5
  expect(output()).not.toContain('rx="6"')
  mask.radii[2] = 6
  delete mask.sketchFade
  mask.maskType = 'outline'
  delete mask.maskChain
  expect(output()).not.toContain('rx="6"')
})
test('an extended sRGB source is never silently flattened by vector output',async()=>{
  const {sketchColors,colorId}=await import('../scripts/sketch-color-fixture')
  const {import_sketch_json}=await import('./generated/design-kernel/design_kernel')
  const doc=parseDocumentJson(import_sketch_json(sketchColors(1))).document
  const page=colorId(2), id=colorId(6), target={kind:'selection' as const,nodeIds:[id]}
  expect(svgExportIssues(doc,page)).toContain('扩展 sRGB 预览')
  await expect(exportPdfVector(doc,page,target)).rejects.toThrow('扩展 sRGB')
  await expect(exportImage(doc,page,'svg',1,undefined,undefined,target)).rejects.toThrow('扩展 sRGB')
  const changed=structuredClone(doc)
  changed.nodes[id].fills[0].color='color(srgb 0.9 0 0.625 / 1)'
  expect(pdfVectorIssues(changed,page,target)).toEqual([])
  await exportImage(changed,page,'svg',1,undefined,undefined,target)
})
