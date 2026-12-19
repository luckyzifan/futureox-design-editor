import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { binfmt_encode, export_sketch_json, forma_decode_json, forma_encode_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { blank, defaultTextStyle, node, validateDocument, type DesignDocument, type TextRun } from './model'
import { applyWholeTextStyle, setWholeTextFontSize, styleTextRange } from './text'
import { setSketchNodeBinding } from './sketch-node-bindings'

function fixture() {
  const doc = blank(), n = node('text', 0, 0, 300, 72)
  n.text = 'AABB'
  n.textStyle = { ...defaultTextStyle(), variations: [{ tag: 'wdth', value: 1.26 }] }
  n.textRuns = [{ start: 0, end: 2, weight: 2.7, variations: [{ tag: 'wdth', value: 0.74 }] },
    { start: 2, end: 4, weight: 1.3 }]
  doc.nodes[n.id] = n
  doc.pages[0].children = [n.id]
  setSketchNodeBinding(doc, n, 'sketchSourceFonts', JSON.stringify({ style: 'Skia-Regular' }))
  doc.schemaVersion = 38
  return { doc, n }
}

function faces(doc: DesignDocument) {
  const archive = unzipSync(export_sketch_json(JSON.stringify(doc)))
  const page = JSON.parse(strFromU8(archive[Object.keys(archive).find(key => key.startsWith('pages/'))!]))
  return page.layers[0].attributedString.attributes.map((run: any) => run.attributes.MSAttributedStringFontAttribute.attributes)
}

test('FD and Sketch keep range axes, explicit clears and inheritance through formatting', () => {
  const { doc, n } = fixture()
  const reopened = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(doc))))
  expect(reopened.nodes[n.id].textRuns).toEqual(n.textRuns)
  expect(faces(reopened).map((f: any) => f.variation)).toEqual([
    { '2003265652': 2.7, '2003072104': .74 }, { '2003265652': 1.3, '2003072104': 1.26 },
  ])
  styleTextRange(n, 0, 1, { variations: [] })
  setWholeTextFontSize(n, 32)
  const runs = faces(doc)
  expect(runs.map((f: any) => f.variation?.['2003072104'])).toEqual([undefined, .74, 1.26])
  expect(runs.every((f: any) => f.size === 32)).toBe(true)
  applyWholeTextStyle(n, { weight: 400, variations: [] })
  const result = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document
  expect(faces(result).every((f: any) => !f.variation)).toBe(true)
})

test('range axes have the same strict limits in document admission and the kernel', () => {
  const { doc, n } = fixture()
  const run = n.textRuns![0]
  const rejected = () => {
    expect(() => validateDocument(doc)).toThrow()
    expect(() => binfmt_encode(JSON.stringify(doc))).toThrow()
  }
  doc.schemaVersion = 37
  rejected()
  doc.schemaVersion = 38
  const valid = { tag: 'opsz', value: 0 }
  for (const malformed of [null, {}, [valid, valid], [{ tag: 'wght', value: 450 }],
    [{ tag: 'size!', value: 12 }], [{ tag: 'wdth', value: 10001 }], [{ tag: 'wdth', value: null }],
    Array.from({ length: 17 }, (_, i) => ({ tag: 'T' + String(i).padStart(3, '0'), value: 2 })),
  ]) {
    run.variations = malformed as TextRun['variations']
    rejected()
  }
  run.variations = []
  expect(() => validateDocument(doc)).not.toThrow()
  expect(() => binfmt_encode(JSON.stringify(doc))).not.toThrow()
})
