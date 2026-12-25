import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { allParents, subtreeWorldBox } from './geometry'
import { interfacePreference } from './interface-preference'
import { encodeDocumentBinary } from './kernel/binfmt'
import type { DesignDocument } from './model'

const fixture = new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url)
const font = new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)
const operands = ['EBCA93AA-25C6-4E51-8DB2-32669BB02362', '0D8C0734-DFAC-4C2B-AC1A-D719D21C6CA5']

test('real Sketch disjoint open borders preserve editable centerlines and CPU pixels for union and exclude (#6296, #6280)', () => {
  const raw = readFileSync(fixture)
  if (raw.subarray(0, 40).toString().startsWith('version https://git-lfs')) return
  expect(createHash('sha256').update(raw).digest('hex')).toBe('d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
  const doc = parseDocumentJson(import_sketch_json(raw)).document
  const parent = allParents(doc)
  const ids = operands.map(id => Object.keys(doc.nodes).find(key => key.toLowerCase() === id.toLowerCase())!)
  expect(ids.every(Boolean)).toBe(true)
  expect(parent.get(ids[0])).toBe(parent.get(ids[1]))
  const boxes = ids.map(id => subtreeWorldBox(doc, id, parent)!)
  const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y))
  const right = Math.max(...boxes.map(b => b.x + b.width)), bottom = Math.max(...boxes.map(b => b.y + b.height))
  const zoom = 3, margin = 12
  const options = {
    pageId: doc.pages[0].id, width: Math.ceil((right - left) * zoom) + margin * 2,
    height: Math.ceil((bottom - top) * zoom) + margin * 2,
    view: { x: margin - left * zoom, y: margin - top * zoom, zoom },
    transparent: true, rasterProfile: 'analytic',
  }
  const render = (d: DesignDocument) => {
    const engine = new VectorEngine()
    try {
      engine.load_font(readFileSync(font))
      engine.load_document(JSON.stringify(d))
      return engine.render_rgba(JSON.stringify(options))
    } finally { engine.free() }
  }
  const preference = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  try {
    for (const op of ['union', 'exclude', 'intersect'] as const) {
      const editor = new Editor(structuredClone(doc))
      try {
        const before = encodeDocumentBinary(editor.authoredDocument)
        const reference = render(editor.state.doc)
        editor.select(ids)
        editor.group(false, op)
        const id = editor.state.selection[0], result = editor.state.doc.nodes[id]
        expect(result.booleanOperation).toBe(op)
        expect(allParents(editor.state.doc).get(id)).toBe(parent.get(ids[0]))
        expect(new Set(result.children)).toEqual(new Set(ids))
        const pixels = render(editor.state.doc)
        if (op === 'intersect') {
          expect(result.network?.vertices).toHaveLength(0)
          expect(result.network?.edges).toHaveLength(0)
          expect(pixels).not.toEqual(reference)
        } else {
          expect(result.network?.vertices).toHaveLength(6)
          expect(result.network?.edges).toHaveLength(4)
          expect(pixels).toEqual(reference)
        }
        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(render(editor.state.doc)).toEqual(reference)
        editor.redo()
        expect(render(editor.state.doc)).toEqual(pixels)
      } finally { editor.dispose() }
    }
  } finally { interfacePreference.set(preference) }
}, 120000)
