import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test } from 'vitest'
import { blank, defaultTextStyle, node } from './model'
import { decodeFig } from './import-fig'
import { export_fig_json, export_sketch_json } from './generated/design-kernel/design_kernel'
import { serializeDocumentJson } from './document-compact-json'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

test('named variable Montserrat instances retain the corresponding PostScript face and axis through FD export', () => {
  const doc = blank()
  doc.schemaVersion = 40
  const data = readFileSync(new URL('../public/fonts/montserrat/Montserrat-Variable.ttf', import.meta.url)).toString('base64')
  doc.fonts = { variable: { family: 'Montserrat', index: 0, postscript: 'Montserrat-Thin', data } }
  const weights = [[200, 'ExtraLight'], [400, 'Regular'], [600, 'SemiBold'], [700, 'Bold'], [555, 'Thin']] as const
  for (const [weight] of weights) {
    const n = node('text', 0, weight, 200, 30)
    n.name = n.text = 'Face-' + weight
    n.textStyle = { ...defaultTextStyle(), weight, fontId: 'variable' }
    doc.pages[0].children.push(n.id)
    doc.nodes[n.id] = n
  }
  const json = serializeDocumentJson(decodeDocumentBinary(encodeDocumentBinary(doc)))
  const sk = unzipSync(export_sketch_json(json))
  const page = Object.keys(sk).find(k => k.startsWith('pages/'))
  if (!page) throw Error('No Sketch page')
  const layers = JSON.parse(strFromU8(sk[page])).layers
  const records = decodeFig(export_fig_json(json)).data.nodeChanges
  for (const [weight, name] of weights) {
    const layer = layers.find((l: { name: string }) => l.name === 'Face-' + weight)
    const native = layer.attributedString.attributes[0].attributes.MSAttributedStringFontAttribute.attributes
    expect(native.variation['2003265652']).toBe(weight)
    expect(native.name).toBe('Montserrat-' + name)
    const record = records.find((l: { name: string }) => l.name === 'Face-' + weight)
    expect(record.fontName.postscript).toBe('Montserrat-' + name)
  }
})
