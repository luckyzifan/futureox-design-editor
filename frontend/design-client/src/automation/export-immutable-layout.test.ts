import { expect, test } from 'vitest'
import { blank, node, paint } from '../model'
import { captureImmutable, immutableDocument } from '../immutable-document'
import { exportDesignCode } from './export'
import { generateDevCode } from '../dev-codegen'

function fixture() {
  const doc = blank('Immutable export')
  const frame = node('frame', 10, 20, 200, 100)
  const text = node('text', 8, 6, 120, 30)
  text.text = 'Hello <export>'
  frame.children = [text.id]
  frame.fills = [paint('#123456')]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  return doc
}

test('immutable exported documents reuse their resolved layout with identical output', () => {
  const source = fixture()
  const frozen = captureImmutable(structuredClone(source))!
  const mutable = structuredClone(source)
  expect(immutableDocument(frozen)).toBe(true)
  const immutableResult = exportDesignCode(frozen)
  const mutableResult = exportDesignCode(mutable)
  expect(immutableResult.html).toBe(mutableResult.html)
  expect(immutableResult.css).toBe(mutableResult.css)
  expect(immutableResult.warnings).toEqual(mutableResult.warnings)
  expect(immutableResult.nodeIdMap).toEqual(mutableResult.nodeIdMap)
})

test('dev code generation returns the requested SCSS output', () => {
  const doc = fixture()
  const expected = exportDesignCode(doc, {
    pageId: doc.pages[0].id,
    nodeIds: [doc.pages[0].children[0]],
    syntax: 'scss',
    keepBoxPaint: true,
  })
  expect(generateDevCode(doc, {
    pageId: doc.pages[0].id,
    nodeIds: [doc.pages[0].children[0]],
    platform: 'scss',
    unit: 'px',
    unitScale: 1,
  })).toBe(expected.scss ?? expected.css)
})
