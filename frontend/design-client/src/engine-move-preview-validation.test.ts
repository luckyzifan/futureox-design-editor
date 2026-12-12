// A drag preview that moves a node to another parent is checked through the
// lists it changed (validateMovedStructure) instead of the whole document.
// The published document must still satisfy validateStructure, whichever
// check ran, and a placement that is not such a fresh draft keeps the
// whole-document check.
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { allParents, apply, multiply, worldMatrix } from './geometry'
import * as model from './model'
import { blank, node, validateStructure } from './model'

function fixture() {
  const d = blank(), board = node('frame', 0, 0, 600, 400), item = node('rectangle', 20, 30, 90, 20), other = node('frame', 900, 200, 300, 200)
  board.children = [item.id]; d.nodes = Object.fromEntries([board, item, other].map(n => [n.id, n])); d.pages[0].children = [board.id, other.id]
  return { d, board, item, other }
}

test('a reparenting drag preview is checked through its changed lists and publishes a valid document', () => {
  const f = fixture(), editor = new Editor(f.d), id = f.item.id
  const scoped = vi.spyOn(model, 'validateMovedStructure'), whole = vi.spyOn(model, 'validateStructure')
  try {
    editor.select([id]); editor.begin('Move')
    const start = worldMatrix(editor.state.doc, id, allParents(editor.state.doc))
    const sample = (dx: number, dy: number) => {
      const world = multiply([1, 0, 0, 1, dx, dy], start)
      return { patches: { [id]: { transform: world } }, move: { ids: [id], point: apply(world, { x: 33.5, y: 10 }), force: false, preserveParent: false } }
    }
    const parentsOf = () => editor.state.doc.nodes[f.board.id].children.includes(id) ? 'board' : editor.state.doc.nodes[f.other.id].children.includes(id) ? 'other' : 'page'
    scoped.mockClear(); whole.mockClear()
    // Straight to the page: the item leaves the board.
    const out = sample(700, 480)
    expect(editor.preview(out.patches, out.move)).toBe(true)
    expect(parentsOf()).toBe('page')
    expect(scoped.mock.calls.length).toBe(1)
    expect(whole.mock.calls.length).toBe(0)
    validateStructure(editor.state.doc)
    // Repeated, then into the other frame, then back into the board: each
    // published document is valid, and each reparent ran the scoped check.
    const scopedAfter = scoped.mock.calls.length
    for (const [dx, dy] of [[700, 480], [700, 480], [950, 250], [960, 260], [30, 40], [40, 50]]) {
      const next = sample(dx, dy)
      expect(editor.preview(next.patches, next.move)).toBe(true)
      validateStructure(editor.state.doc)
    }
    expect(parentsOf()).toBe('board')
    expect(scoped.mock.calls.length).toBeGreaterThan(scopedAfter)
  } finally { scoped.mockRestore(); whole.mockRestore(); editor.dispose() }
})

test('a preview that edits topology outside a move keeps the whole-document check', () => {
  const f = fixture(), editor = new Editor(f.d)
  const scoped = vi.spyOn(model, 'validateMovedStructure'), whole = vi.spyOn(model, 'validateStructure')
  try {
    editor.select([f.item.id]); editor.begin('Resize')
    scoped.mockClear(); whole.mockClear()
    // Children patches are a topology edit, not a move: checked against the
    // whole document. Moving the item by its lists alone keeps it referenced.
    expect(editor.preview({ [f.board.id]: { children: [] as string[] }, [f.other.id]: { children: [f.item.id] } })).toBe(true)
    expect(editor.state.doc.nodes[f.other.id].children).toEqual([f.item.id])
    expect(whole.mock.calls.length).toBeGreaterThan(0)
    expect(scoped.mock.calls.length).toBe(0)
    validateStructure(editor.state.doc)
  } finally { scoped.mockRestore(); whole.mockRestore(); editor.dispose() }
})
