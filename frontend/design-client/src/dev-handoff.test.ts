import { expect, test } from 'vitest'
import { devBoxModel, devHandoffCode, devTokenRows } from './dev-handoff'
import { emptySystem } from './design-system'
import { blank, defaultLayout, node, stroke } from './model'

test('dev handoff shows padding, border, gap, live CSS, SwiftUI, and Compose from the layer', () => {
  const doc = blank('交接')
  doc.schemaVersion = 6
  const frame = node('frame', 8, 12, 392, 96)
  frame.name = '卡片'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 12, 14, 16], gap: 24 }
  frame.strokes = [stroke('#111111', 2)]
  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'Color', modes: ['Mode 1'], defaultMode: 'Mode 1' }
  doc.designSystem.variables.ink = {
    name: 'Ink', kind: 'color', collection: 'c',
    codeSyntax: { WEB: 'ink', iOS: 'Color.ink', ANDROID: 'Ink' },
    values: { 'Mode 1': '#111111' },
  }
  frame.bindings = { 'fills.0.color': 'ink' }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]

  expect(devBoxModel(frame)).toMatchObject({
    width: 392, height: 96, padding: [10, 12, 14, 16], border: 2, gap: 24,
  })
  expect(devTokenRows(doc, frame)).toEqual([{ path: 'fills.0.color', name: 'Ink', web: 'ink', ios: 'Color.ink', android: 'Ink' }])
  const css = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'css')
  expect(css.error).toBeUndefined()
  expect(css.text).toContain('392px')
  expect(css.text).toContain('gap:12px 24px')
  const swift = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'swiftui').text
  expect(swift).toContain('.frame(width: 392, height: 96)')
  expect(swift).toContain('leading: 16')
  expect(swift).toContain('Color.ink')
  const compose = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'compose').text
  expect(compose).toContain('.size(392.dp, 96.dp)')
  expect(compose).toContain('Ink')
})

test('mobile snippets preserve quotes, interpolation characters and line breaks as literals', () => {
  const doc = blank('Text literal')
  const text = node('text', 0, 0, 160, 80)
  text.name = 'Text\nrole'
  text.text = 'He said "price: $value"\\(name)\nsecond line\tend'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const swift = devHandoffCode(doc, doc.pages[0].id, [text.id], 'swiftui').text
  expect(swift).toContain(String.raw`Text(verbatim: "He said \"price: $value\"\\(name)\nsecond line\tend")`)
  const compose = devHandoffCode(doc, doc.pages[0].id, [text.id], 'compose').text
  expect(compose).toContain(String.raw`text = "He said \"price: \$value\"\\(name)\nsecond line\tend",`)
  expect(swift).toContain('// Text role\n')
  expect(compose).toContain('// Text role\n')
})
