import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
  VectorEngine, export_sketch_json, export_sketch_report_json, forma_decode_json, forma_encode_json, import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { sketchExportNoticeText } from './sketch-export-failure-text'
import { importFig } from './import-fig'
import type { DesignDocument } from './model'

test('Sketch round-trip keeps the open strokes of the FIG compound without adding closing chords', () => {
  const file = new URL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig', import.meta.url)
  const source = importFig(readFileSync(file), 'vector').document
  const font = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
  const reopened: DesignDocument = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(source)))).document
  const render = (doc: DesignDocument) => {
    const engine = new VectorEngine()
    try {
      engine.load_font(font)
      engine.load_document(JSON.stringify(doc))
      return Buffer.from(engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width: 224, height: 168, transparent: true, grid: false,
        rasterProfile: 'analytic', view: { x: 213.70634920634922, y: 156.46031746031747, zoom: 0.873015873015873 },
      })))
    } finally { engine.free() }
  }
  const before = render(source)
  expect(before.some((byte, index) => index % 4 === 3 && byte > 0)).toBe(true)
  expect(render(reopened).equals(before)).toBe(true)
})

test('#7595 FIG via FD discloses editable Sketch contours before export and keeps them independently selectable', () => {
  const file = new URL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig', import.meta.url)
  const source = importFig(readFileSync(file), 'vector').document
  const fd = forma_encode_json(JSON.stringify(source))
  const [bytes, notes] = export_sketch_report_json(forma_decode_json(fd)) as [Uint8Array, string[]]
  const split = 'Sketch: network-contours-split-into-layers'
  expect(notes.filter(note => note === split)).toEqual([split])
  expect(sketchExportNoticeText(split, 'en')).toContain('separately')
  expect(sketchExportNoticeText(split, 'zh-CN')).toContain('子图层')
  const reopened: DesignDocument = parseDocumentJson(import_sketch_json(bytes)).document
  const group = Object.values(reopened.nodes).find(node =>
    node.kind === 'vector' && node.children.length >= 2 && node.children.every(id => reopened.nodes[id].network))
  expect(group).toBeDefined()
  const [first, other] = group!.children
  const editor = new Editor(reopened)
  try {
    const original = editor.state.doc.nodes[first].name
    const sibling = editor.state.doc.nodes[other].name
    editor.select([first])
    expect(editor.state.selection).toEqual([first])
    editor.update([first], { name: 'Edited contour' })
    expect(editor.state.doc.nodes[first].name).toBe('Edited contour')
    expect(editor.state.doc.nodes[other].name).toBe(sibling)
    editor.undo()
    expect(editor.state.doc.nodes[first].name).toBe(original)
    expect(editor.state.doc.nodes[group!.id].children).toEqual(group!.children)
  } finally { editor.dispose() }
})
