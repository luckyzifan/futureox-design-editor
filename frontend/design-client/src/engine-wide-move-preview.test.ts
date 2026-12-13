import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import * as picking from './kernel/picking'
import { movePreviewPoseLimit } from './kernel/render-flag-policy'
import { blank, defaultSizing, node, type DesignDocument } from './model'

const flag = 'VITE_DESIGN_WIDE_MOVE_PREVIEW'
afterEach(() => vi.unstubAllEnvs())

function board() {
  const doc = blank('Wide move')
  const frame = node('frame', 0, 0, 1600, 1000)
  frame.sizing = defaultSizing()
  doc.nodes[frame.id] = frame
  for (let i = 0; i < 520; i++) {
    const mark = node('rectangle', (i % 50) * 25, Math.floor(i / 50) * 25, 12, 16)
    doc.nodes[mark.id] = mark
    frame.children.push(mark.id)
  }
  doc.pages[0].children.push(frame.id)
  return { doc, selected: frame.children }
}

function translate(doc: DesignDocument, ids: string[], value: '0' | '1') {
  vi.stubEnv(flag, value)
  expect(import.meta.env.VITE_DESIGN_WIDE_MOVE_PREVIEW).toBe(value)
  const editor = new Editor(blank())
  const layout = vi.spyOn(picking, 'kernelLayout')
  try {
    expect(editor.load(structuredClone(doc))).toBe(true)
    editor.select(ids)
    const before = editor.authoredDocument
    const transforms = Object.fromEntries(ids.map(id => [id, editor.state.doc.nodes[id].transform]))
    editor.begin('Wide move')
    const frames = []
    layout.mockClear()
    for (const dx of [5, 10, 15, 20]) {
      const patches = Object.fromEntries(ids.map(id => {
        const [a, b, c, d, x, y] = transforms[id]
        return [id, { transform: [a, b, c, d, x + dx, y] as (typeof transforms)[string] }]
      }))
      const intent = { ids, point: { x: 160 + dx, y: 160 }, force: false, preserveParent: true }
      expect(editor.preview(patches, intent)).toBe(true)
      frames.push(JSON.stringify(editor.state.doc))
    }
    const layouts = layout.mock.calls.length
    expect(editor.commit()?.status).toBe('committed')
    const committed = editor.authoredDocument
    expect(committed).not.toEqual(before)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    expect(editor.authoredDocument).toEqual(committed)
    return { frames, committed, layouts }
  } finally {
    layout.mockRestore()
    editor.dispose()
    vi.unstubAllEnvs()
  }
}

test('the wide pose bound accepts only the explicit host opt-in', () => {
  for (const value of [undefined, 1, true, 'true', '0', ' '])
    expect(movePreviewPoseLimit(value)).toBe(256)
  expect(movePreviewPoseLimit('1')).toBe(4096)
})

test('wide translation skips full layout and preserves every authored frame and history entry', () => {
  const { doc, selected } = board()
  const base = translate(doc, selected, '0')
  const wide = translate(doc, selected, '1')
  expect(wide.frames).toEqual(base.frames)
  expect(wide.committed).toEqual(base.committed)
  expect(base.layouts).toBe(4)
  expect(wide.layouts).toBe(0)
})
