import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { VectorEngine } from '../generated/design-kernel/design_kernel'

const font = readFileSync(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url))
const base = { id: 'text', kind: 'text', text: 'Figma 设计 · abc 123\nQWERTY', fontSize: 23, width: 245, height: 87,
  transform: [1, 0, 0, 1, 19.375, 21.125], fills: [{ kind: 'solid', color: '#302c88' }] }
const options = { pageId: 'p', width: 384, height: 216, view: { x: .25, y: .375, zoom: 1.25 }, rasterProfile: 'analytic', grid: false }
const create = (doc: object, on: boolean) => {
  const e = new VectorEngine()
  e.load_font(font); e.set_text_quantization(on); e.load_document(JSON.stringify(doc))
  return e
}
const render = (e: VectorEngine, opts = options) => createHash('sha256').update(e.render_rgba(JSON.stringify(opts))).digest('hex')
// The query also contains painted outline paths and bounds, which are meant to change.
const metrics = (raw: string) => { const {width,height,lines,glyphs,listMarkers}=JSON.parse(raw); return {width,height,lines,glyphs,listMarkers} }
for (const [label, runs] of [
  ['plain', []],
  ['colored', [{ start: 0, end: 5, color: '#ff3300' }]],
  ['underlined', [{ start: 0, end: 5, underline: true }]],
  ['styled color and underline', [{ start: 0, end: 5, color: '#ff3300', underline: true }]],
] as const) for (const initial of [false, true]) {
  test(`static ${label} text quantization toggles from ${initial} without reloading authored data`, () => {
    const text = { ...base, textRuns: runs }
    const doc = { schemaVersion: 4, id: 'rich', name: 'rich', pages: [{ id: 'p', name: 'p', children: ['text'], background: '#ffffff' }], nodes: { text } }
    const off = create(doc, false), on = create(doc, true), e = create(doc, initial)
    try {
      const refs = [render(off), render(on)]
      expect(refs[0]).not.toEqual(refs[1])
      const layout = metrics(e.text_layout(JSON.stringify(text)))
      const caretLayout = metrics(e.editing_text_layout(JSON.stringify(text)))
      for (const value of [initial, !initial, initial, !initial]) {
        e.set_text_quantization(value)
        expect(render(e)).toEqual(refs[Number(value)])
        expect(metrics(e.text_layout(JSON.stringify(text)))).toEqual(layout)
        expect(metrics(e.editing_text_layout(JSON.stringify(text)))).toEqual(caretLayout)
      }
    } finally { off.free(); on.free(); e.free() }
  })
}
test('quantization refreshes two previously resolved rich text pages without losing page data', () => {
  const text = { ...base, textRuns: [{ start: 0, end: 5, color: '#ff3300' }] }
  const text2 = { ...text, id: 'text2', text: 'Figma 设计 · abc 123\nQWERTY', transform: [1, 0, 0, 1, 11.125, 16.375] }
  const doc = { schemaVersion: 4, id: 'pages', name: 'pages',
    pages: [{ id: 'p', name: 'p', children: ['text'], background: '#ffffff' }, { id: 'q', name: 'q', children: ['text2'], background: '#ffffff' }],
    nodes: { text, text2 } }
  const e = create(doc, false), off = create(doc, false), on = create(doc, true)
  try {
    const opts = [options, { ...options, pageId: 'q' }]
    const refs = [opts.map(o => render(off, o)), opts.map(o => render(on, o))]
    expect(refs[0][0]).not.toEqual(refs[1][0]); expect(refs[0][1]).not.toEqual(refs[1][1])
    for (const value of [false, true, false]) {
      e.set_text_quantization(value)
      for (const i of [1, 0, 1]) expect(render(e, opts[i])).toEqual(refs[Number(value)][i])
    }
  } finally { e.free(); off.free(); on.free() }
})
