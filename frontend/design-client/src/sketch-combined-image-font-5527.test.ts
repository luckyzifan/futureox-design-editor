import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import {
  VectorEngine,
  encode_png_rgba,
  export_sketch_image_appearance_json,
  export_sketch_image_appearance_compatible_json,
  export_sketch_json,
  export_sketch_baked_report_json,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { blank, defaultImageAdjust, defaultTextStyle, node, paint, type DesignDocument, type DesignNode } from './model'

function fixture(): DesignDocument {
  const rgba = new Uint8Array(4 * 4 * 4)
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    rgba.set([32 + x * 48, 24 + y * 56, 80 + (x + y) * 16, 255], (y * 4 + x) * 4)
  }
  const png = encode_png_rgba(4, 4, rgba)
  const image = `data:image/png;base64,${Buffer.from(png).toString('base64')}`
  const doc = blank('WASM image appearance 3646')
  doc.schemaVersion = 13
  doc.pages[0].background = '#ffffff'
  const layer = node('rectangle', 0, 0, 64, 52)
  layer.name = 'Synthetic exposure'
  layer.fills = [{ ...paint('#000000', 'image'), image, fit: 'cover',
    adjust: { ...defaultImageAdjust(), exposure: 0.23 } }]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  return doc
}

function render(doc: DesignDocument): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 64, height: 52,
      view: { x: 0, y: 0, zoom: 1 }, transparent: false }))
  } finally { engine.free() }
}

function differentPixels(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length)
  let count = 0
  for (let index = 0; index < a.length; index += 4) {
    if (a[index] !== b[index] || a[index + 1] !== b[index + 1] ||
        a[index + 2] !== b[index + 2] || a[index + 3] !== b[index + 3]) count++
  }
  return count
}

function reopenedLayer(bytes: Uint8Array, source: DesignDocument): { document: DesignDocument; layer: DesignNode } {
  const report = parseDocumentJson(import_sketch_json(bytes))
  const sourceLayer = Object.values(source.nodes)[0]
  const imported = report.document.nodes[sourceLayer.id] ?? Object.values(report.document.nodes)
    .find((item: any) => item.name === sourceLayer.name)
  expect(imported).toBeTruthy()
  const document = blank('reopened image appearance')
  document.schemaVersion = 13
  document.pages[0].background = '#ffffff'
  const layer = node('rectangle', 0, 0, 64, 52)
  layer.id = sourceLayer.id
  layer.name = sourceLayer.name
  layer.fills = imported.fills
  document.nodes = { [layer.id]: layer }
  document.pages[0].children = [layer.id]
  return { document, layer }
}


const regular = readFileSync(fileURLToPath(new URL('../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url))).toString('base64')
const medium = readFileSync(fileURLToPath(new URL('../public/fonts/poppins/Poppins-Medium.ttf', import.meta.url))).toString('base64')

for (const imageAdjust of [false, true]) for (const duplicateFonts of [false, true]) {
  test(`#5527 explicit combined export: image-adjust=${imageAdjust} duplicate-fonts=${duplicateFonts}`, () => {
    const doc=fixture()
    doc.schemaVersion=38
    const layer=Object.values(doc.nodes)[0]
    if (!imageAdjust) delete layer.fills[0].adjust
    doc.fonts={
      'poppins-copy-a': { family:'Poppins', postscript:'Poppins-Regular', data:regular },
      ...(duplicateFonts ? {'poppins-copy-b':{family:'Poppins',postscript:'Poppins-Regular',data:medium}} : {})
    }
    const title=node('text',100,0,200,40)
    title.text='Hello Poppins'
    title.textStyle={...defaultTextStyle(),fontId:'poppins-copy-a'}
    doc.nodes[title.id]=title
    doc.pages[0].children.push(title.id)
    const before=JSON.stringify(doc)
    if(imageAdjust) {
      expect(()=>export_sketch_json(before)).toThrow(/image transform\/adjust/)
      expect(()=>export_sketch_baked_report_json(before,'{}')).toThrow(/image transform\/adjust/)
    } else if (duplicateFonts) {
      expect(()=>export_sketch_json(before)).toThrow(/Poppins-Regular/)
      const [bytes, , notices] = export_sketch_baked_report_json(before,'{}') as [Uint8Array,number,string[]]
      expect(notices.join(' ')).toContain('duplicate-embedded-font-dropped:Poppins-Regular')
      const reopened=parseDocumentJson(import_sketch_json(bytes)).document
      expect(Object.values(reopened.nodes).some((n:any)=>n.text==='Hello Poppins')).toBe(true)
    } else {
      expect(export_sketch_json(before).length).toBeGreaterThan(100)
      expect((export_sketch_baked_report_json(before,'{}') as [Uint8Array,number,string[]])[0].length).toBeGreaterThan(100)
    }
    if(duplicateFonts) {
      expect(()=>export_sketch_image_appearance_json(before)).toThrow(/Poppins-Regular/)
    } else {
      const [bytes,diagnostics] = export_sketch_image_appearance_json(before) as [Uint8Array,string]
      expect(JSON.parse(diagnostics)).toHaveLength(imageAdjust?1:0)
      expect(differentPixels(render(doc),render(reopenedLayer(bytes,doc).document))).toBe(0)
    }
    const [combined, diagnostics, notices] = export_sketch_image_appearance_compatible_json(before, '{}') as [Uint8Array,string,string[]]
    expect(JSON.parse(diagnostics)).toHaveLength(imageAdjust?1:0)
    expect(notices.some(note=>note.includes('duplicate-embedded-font-dropped:Poppins-Regular'))).toBe(duplicateFonts)
    expect(differentPixels(render(doc),render(reopenedLayer(combined,doc).document))).toBe(0)
    const reopened = parseDocumentJson(import_sketch_json(combined)).document
    expect(Object.values(reopened.nodes).some((n:any)=>n.text==='Hello Poppins')).toBe(true)
    expect(JSON.stringify(doc)).toBe(before)
  })
}
