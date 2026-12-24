import { afterEach, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank, node, stroke, effect, validateDocument } from '../model'
import { createEditorDesignAutomation } from './index'

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).reverse().forEach(dispose => dispose()))

it('#5888 selection.scale bakes text and style metrics so the document still exports as a real .sketch archive', () => {
  const doc = blank('Baked scale export')
  const frame = node('frame', 10, 20, 100, 80), child = node('text', 8, 12, 40, 30)
  child.text = 'Scale'; child.fontSize = 12
  child.strokes = [{ ...stroke(), width: 2 }]
  child.effects = [{ ...effect('shadow'), radius: 3, x: 2, y: 4, spread: 1 }]
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc), api = createEditorDesignAutomation(editor)
  cleanup.push(() => { api.dispose(); editor.dispose() })
  const fence = () => ({ documentId: doc.id, session: editor.sessionGeneration, expectedRevision: editor.state.version })

  const scaled = api.execute({ method: 'selection.scale', params: { ids: [frame.id], factor: 2, anchor: 0 }, ...fence() })
  expect(scaled.ok, JSON.stringify(scaled)).toBe(true)
  const after = editor.state.doc
  expect(after.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 10, 20])
  expect(after.nodes[frame.id].width).toBe(200)
  expect(after.nodes[frame.id].height).toBe(160)
  expect(after.nodes[child.id].transform).toEqual([1, 0, 0, 1, 16, 24])
  expect(after.nodes[child.id].width).toBe(80)
  expect(after.nodes[child.id].height).toBe(60)
  expect(after.nodes[child.id].fontSize).toBe(24)
  expect(after.nodes[child.id].strokes[0].width).toBe(4)
  expect(after.nodes[child.id].effects[0]).toMatchObject({ radius: 6, x: 4, y: 8, spread: 2 })
  expect(validateDocument(JSON.parse(JSON.stringify(after)))).toEqual(after)

  const exported = api.execute({ method: 'sketch.export', params: {}, ...fence() })
  expect(exported.ok, JSON.stringify(exported)).toBe(true)
  if (!exported.ok) throw Error(exported.error.message)
  const archive = exported.result as { format: string; encoding: string; base64: string; bytes: number }
  expect(archive.format).toBe('futureox.design-sketch.v1')
  expect(archive.encoding).toBe('base64')
  expect(archive.bytes).toBeGreaterThan(0)
  expect(archive.base64.length).toBeGreaterThan(0)
})
