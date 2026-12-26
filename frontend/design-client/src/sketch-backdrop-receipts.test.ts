import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { blank, node, paint, stroke, type DesignDocument, type Matrix } from './model'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'

const transform: Matrix = [-1.025, 0, 0, -1.025, 1.0125, 1.0125]
function source() {
  const doc = blank()
  doc.schemaVersion = 40
  const frame = node('frame', 20, 20, 410, 100)
  const child = node('rectangle', 4, 4, 80, 80)
  child.blend = 'screen'
  frame.children = [child.id]
  frame.blend = 'pass-through'
  frame.name = 'Panel'
  frame.strokes = [{
    ...stroke('#112233', 2), align: 'inside',
    paint: { ...paint('#000000', 'angular'), angle: 0, transform, stops: [
      { color: '#ffffff', offset: 0 }, { color: '#000000', offset: 1 },
    ] },
  }]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  return doc
}

function read(bytes: Uint8Array) {
  const doc = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
  const panel = Object.values(doc.nodes).find(n => n.name === 'Panel')
  if (!panel) throw Error('Missing panel')
  return { panel, doc }
}

test('angular stroke basis and pass-through survive two Sketch exchanges', () => {
  let doc = source()
  for (let i = 0; i < 2; i++) {
    const result = read(export_sketch_json(serializeDocumentJson(doc)))
    expect(result.panel.blend).toBe('pass-through')
    expect(result.panel.strokes[0].paint.transform).toEqual(transform)
    doc = result.doc
  }
})

test('Sketch edits to the blend or gradient take precedence over private appearance metadata', () => {
  const files = unzipSync(export_sketch_json(serializeDocumentJson(source())))
  const path = Object.keys(files).find(key => key.startsWith('pages/'))
  if (!path) throw Error('Missing page')
  const page = JSON.parse(strFromU8(files[path]))
  const style = page.layers[0].style
  style.contextSettings.blendMode = 2
  style.borders[0].gradient.to = '{0.25, 1}'
  files[path] = strToU8(JSON.stringify(page))
  const { panel } = read(zipSync(files))
  expect(panel.blend).not.toBe('pass-through')
  expect(panel.strokes[0].paint.kind).toBe('angular')
  expect(panel.strokes[0].paint.transform).not.toEqual(transform)
})
