import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, type DesignDocument, type DesignNode } from './model'
import { syncCodeBlockHeight } from './board-tools'
import * as picking from './kernel/picking'

afterEach(() => vi.restoreAllMocks())

function loadEditor(document: DesignDocument) {
  const editor = new Editor(blank('empty'))
  editor.load(document)
  return editor
}

function documentWith(nodes: DesignNode[], roots: string[], schemaVersion: DesignDocument['schemaVersion'] = 41) {
  const document = blank('derived engine')
  document.schemaVersion = schemaVersion
  document.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  document.pages[0].children = [...roots]
  return document
}

function freeWire(x: number, y: number) {
  const wire = node('vector', x, y, 40, 10)
  wire.name = 'Wire'
  wire.connector = { from: { point: { x: 10, y: 20 } }, to: { point: { x: 50, y: 20 } }, style: 'straight' }
  return wire
}

test('free connector endpoints follow moved ancestors through cached scans, undo and redo', () => {
  const frame = node('frame', 0, 0, 300, 200)
  frame.name = 'Frame'
  const free = freeWire(10, 20)
  const outside = node('rectangle', 400, 0, 40, 40)
  outside.name = 'Outside target'
  const partial = node('vector', 0, 0, 20, 10)
  partial.name = 'Partial'
  partial.connector = {
    from: { point: { x: 0, y: 0 }, nodeId: outside.id, anchor: { x: 0.5, y: 0.5 } },
    to: { point: { x: 20, y: 10 } },
    style: 'elbow',
  }
  const anchored = node('vector', 0, 0, 20, 10)
  anchored.name = 'Anchored'
  anchored.connector = {
    from: { point: { x: 0, y: 0 }, nodeId: outside.id, anchor: { x: 0, y: 0 } },
    to: { point: { x: 20, y: 10 }, nodeId: outside.id, anchor: { x: 1, y: 1 } },
    style: 'straight',
  }
  frame.children = [free.id, partial.id, anchored.id]
  const editor = loadEditor(documentWith([frame, free, partial, anchored, outside], [frame.id, outside.id]))
  try {
    const start = editor.state.doc
    const frameId = frame.id, freeId = free.id, partialId = partial.id, anchoredId = anchored.id
    const anchoredConnector = start.nodes[anchoredId].connector

    expect(editor.change('Move frame', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 30, 40] }).status).toBe('committed')
    const moved = editor.state.doc
    expect(moved.nodes[freeId].connector).toMatchObject({ from: { point: { x: 40, y: 60 } }, to: { point: { x: 80, y: 60 } } })
    expect(moved.nodes[partialId].connector).toMatchObject({
      from: { point: { x: 0, y: 0 }, nodeId: outside.id, anchor: { x: 0.5, y: 0.5 } },
      to: { point: { x: 50, y: 50 } },
    })
    expect(moved.nodes[anchoredId].connector).toEqual(anchoredConnector)

    // Second edit reuses the cached free-connector set of the moved snapshot.
    expect(editor.change('Move frame again', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 0, 0] }).status).toBe('committed')
    const returned = editor.state.doc
    expect(returned.nodes[freeId].connector).toMatchObject({ from: { point: { x: 10, y: 20 } }, to: { point: { x: 50, y: 20 } } })
    expect(returned.nodes[partialId].connector).toMatchObject({ to: { point: { x: 20, y: 10 } } })

    editor.undo()
    expect(editor.state.doc).toBe(moved)
    editor.redo()
    expect(editor.state.doc).toBe(returned)
    expect(editor.change('Move frame third', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 5, 7] }).status).toBe('committed')
    expect(editor.state.doc.nodes[freeId].connector).toMatchObject({ from: { point: { x: 15, y: 27 } }, to: { point: { x: 55, y: 27 } } })
    expect(editor.state.doc.nodes[partialId].connector).toMatchObject({ to: { point: { x: 25, y: 17 } } })
  } finally {
    editor.dispose()
  }
})

test.each([false, true])('free connector cache updates for added, removed, pasted and retargeted connectors (paste in place: %s)', (inPlace) => {
  const frame = node('frame', 0, 0, 300, 200)
  frame.name = 'Frame'
  const targetA = node('rectangle', 500, 0, 40, 40)
  const targetB = node('rectangle', 600, 0, 40, 40)
  const editor = loadEditor(documentWith([frame, targetA, targetB], [frame.id, targetA.id, targetB.id]))
  try {
    const frameId = frame.id
    expect(editor.change('Move empty frame', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 10, 10] }).status).toBe('committed')

    const added = freeWire(5, 6)
    expect(editor.change('Add free wire', d => {
      d.nodes[added.id] = added
      d.nodes[frameId].children = [...d.nodes[frameId].children, added.id]
    }).status).toBe('committed')
    const addedId = added.id
    expect(editor.change('Move frame with added wire', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 20, 15] }).status).toBe('committed')
    expect(editor.state.doc.nodes[addedId].connector).toMatchObject({ from: { point: { x: 20, y: 25 } }, to: { point: { x: 60, y: 25 } } })

    // Copy and paste a free connector under the same frame.
    editor.select([addedId])
    editor.copy()
    const offset = inPlace ? 0 : 10
    // Paste in place without an open target can use the page root. Explicitly
    // open the same destination frame to exercise its cached descendants.
    if (inPlace) editor.select([frameId])
    editor.paste(inPlace)
    const pastedId = editor.state.selection[0]
    expect(pastedId).not.toBe(addedId)
    expect(editor.state.doc.nodes[frameId].children).toContain(pastedId)
    expect(editor.state.doc.nodes[pastedId]?.connector).toBeDefined()
    expect(editor.state.doc.nodes[pastedId].connector!.from.nodeId).toBeUndefined()
    expect(editor.state.doc.nodes[pastedId].connector!.from.point).toEqual({ x: 20 + offset, y: 25 + offset })
    expect(editor.state.doc.nodes[pastedId].connector!.to.point).toEqual({ x: 60 + offset, y: 25 + offset })
    expect(editor.change('Move frame with pasted wire', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 35, 25] }).status).toBe('committed')
    const pastedConnector = editor.state.doc.nodes[pastedId].connector!
    const original = editor.state.doc.nodes[addedId].connector!
    expect(pastedConnector.from.point).toEqual({ x: original.from.point.x + offset, y: original.from.point.y + offset })
    expect(pastedConnector.to.point).toEqual({ x: original.to.point.x + offset, y: original.to.point.y + offset })
    expect(original.from.point).toEqual({ x: 35, y: 35 })

    // Remove the original wire; its cached id must drop and undo must restore it.
    const beforeRemove = editor.state.doc
    editor.select([addedId])
    editor.remove()
    expect(editor.state.doc.nodes[addedId]).toBeUndefined()
    expect(editor.change('Move frame without wire', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 0, 0] }).status).toBe('committed')
    expect(editor.state.doc.nodes[pastedId].connector!.from.point).toEqual({ x: offset, y: 10 + offset })
    expect(editor.state.doc.nodes[pastedId].connector!.to.point).toEqual({ x: 40 + offset, y: 10 + offset })
    editor.undo()
    editor.undo()
    expect(editor.state.doc).toBe(beforeRemove)
    expect(editor.change('Move frame after undo remove', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 3, 4] }).status).toBe('committed')
    expect(editor.state.doc.nodes[addedId].connector).toMatchObject({ from: { point: { x: 3, y: 14 } }, to: { point: { x: 43, y: 14 } } })
    expect(editor.state.doc.nodes[pastedId].connector).toMatchObject({ from: { point: { x: 3 + offset, y: 14 + offset } }, to: { point: { x: 43 + offset, y: 14 + offset } } })

    // Make an anchored connector free by deleting one of its target nodes.
    const anchored = node('vector', 0, 0, 20, 10)
    anchored.connector = {
      from: { point: { x: 0, y: 0 }, nodeId: targetA.id, anchor: { x: 0, y: 0 } },
      to: { point: { x: 20, y: 10 }, nodeId: targetB.id, anchor: { x: 1, y: 1 } },
      style: 'straight',
    }
    expect(editor.change('Add anchored wire', d => {
      d.nodes[anchored.id] = anchored
      d.nodes[frameId].children = [...d.nodes[frameId].children, anchored.id]
    }).status).toBe('committed')
    editor.select([targetB.id])
    editor.remove()
    const freed = editor.state.doc.nodes[anchored.id].connector!
    expect(freed.to.nodeId).toBeUndefined()
    const freedPoint = { ...freed.to.point }
    expect(editor.change('Move frame after target deletion', d => { d.nodes[frameId].transform = [1, 0, 0, 1, 9, 11] }).status).toBe('committed')
    const movedConnector = editor.state.doc.nodes[anchored.id].connector!
    expect(movedConnector.from.nodeId).toBe(targetA.id)
    expect(movedConnector.to.nodeId).toBeUndefined()
    expect(movedConnector.to.point).toEqual({ x: freedPoint.x + 6, y: freedPoint.y + 7 })
  } finally {
    editor.dispose()
  }
})

function codeBlockFixture() {
  const code = node('frame', 0, 0, 240, 120)
  code.name = 'Code'
  code.board = { kind: 'code-block', language: 'javascript' }
  code.clip = true
  const text = node('text', 0, 0, 200, 80)
  text.name = 'Code text'
  text.text = 'const value = 1\nconsole.log(value)'
  text.textStyle = { ...defaultTextStyle(), lineHeight: 1.4 }
  text.textRuns = [{ start: 0, end: 5, italic: true }]
  code.children = [text.id]
  const other = node('rectangle', 300, 0, 40, 40)
  other.name = 'Other'
  return { code, text, other, document: documentWith([code, text, other], [code.id, other.id]) }
}

function referenceCodeBlock(
  document: DesignDocument,
  id: string,
  textId: string,
  mutate: (copy: DesignDocument) => void,
) {
  const copy = structuredClone(document) as DesignDocument
  mutate(copy)
  syncCodeBlockHeight(copy, id)
  return codeBlockSnapshot(copy, id, textId)
}

function codeBlockSnapshot(document: DesignDocument, id: string, textId: string) {
  const root = document.nodes[id], text = document.nodes[textId]
  return { height: root.height, width: root.width, clip: root.clip, textWidth: text.width, textHeight: text.height, textTransform: text.transform }
}

test('code block height sync follows width and child text edits with exact cached detection', () => {
  const fixture = codeBlockFixture()
  const editor = loadEditor(fixture.document)
  try {
    const codeId = fixture.code.id, textId = fixture.text.id
    const before = editor.state.doc

    // Width resize hits the cached code-block set built from the loaded snapshot.
    expect(editor.change('Narrow code', d => { d.nodes[codeId].width = 120 }).status).toBe('committed')
    const narrowed = editor.state.doc
    expect(codeBlockSnapshot(narrowed, codeId, textId)).toEqual(
      referenceCodeBlock(before, codeId, textId, copy => { copy.nodes[codeId].width = 120 }),
    )
    expect(narrowed.nodes[codeId].height).toBeGreaterThan(before.nodes[codeId].height)

    // Editing only the text child leaves the board record unchanged; the cached
    // code-block id must still be inspected and clear language textRuns.
    const editedText = 'const value = 1\nconsole.log(value)\n// a much longer third line that wraps inside the narrow block'
    expect(editor.change('Edit code text', d => { d.nodes[textId].text = editedText }).status).toBe('committed')
    const edited = editor.state.doc
    expect(codeBlockSnapshot(edited, codeId, textId)).toEqual(
      referenceCodeBlock(narrowed, codeId, textId, copy => { copy.nodes[textId].text = editedText }),
    )
    expect(edited.nodes[textId].textRuns?.some(run => run.italic)).not.toBe(true)
    expect(edited.nodes[codeId].height).toBeGreaterThan(narrowed.nodes[codeId].height)

    // Unrelated edits leave the code block untouched.
    const beforeOther = edited.nodes[codeId]
    expect(editor.change('Rename other', d => { d.nodes[fixture.other.id].name = 'Renamed other' }).status).toBe('committed')
    expect(editor.state.doc.nodes[codeId]).toBe(beforeOther)

    editor.undo()
    editor.undo()
    editor.undo()
    expect(editor.state.doc).toBe(before)
    editor.redo()
    editor.redo()
    expect(editor.state.doc).toBe(edited)
    expect(editor.change('Widen code again', d => { d.nodes[codeId].width = 300 }).status).toBe('committed')
    expect(codeBlockSnapshot(editor.state.doc, codeId, textId)).toEqual(
      referenceCodeBlock(edited, codeId, textId, copy => { copy.nodes[codeId].width = 300 }),
    )
  } finally {
    editor.dispose()
  }
})

test('code block cache tracks added, pasted, removed and restored nodes', () => {
  const fixture = codeBlockFixture()
  const editor = loadEditor(fixture.document)
  try {
    const otherId = fixture.other.id
    const added = node('frame', 0, 260, 180, 90)
    added.board = { kind: 'code-block' }
    added.clip = true
    const addedText = node('text', 0, 0, 140, 40)
    addedText.text = 'first\nsecond\nthird'
    addedText.textStyle = { ...defaultTextStyle(), lineHeight: 1.4 }
    added.children = [addedText.id]
    const expectedAdded = referenceCodeBlock(
      documentWith([fixture.code, fixture.text, fixture.other, added, addedText], [fixture.code.id, fixture.other.id, added.id]),
      added.id, addedText.id, () => {},
    )

    // A newly inserted code block is recognized and height-synced on creation.
    expect(editor.change('Add code block', d => {
      d.nodes[added.id] = added
      d.nodes[addedText.id] = addedText
      d.pages[0].children = [...d.pages[0].children, added.id]
    }).status).toBe('committed')
    const addedDoc = editor.state.doc
    expect(codeBlockSnapshot(addedDoc, added.id, addedText.id)).toEqual(expectedAdded)
    const addedEditedText = 'first\nsecond\nthird\nfourth and a much longer line to force wrapping in the block'
    expect(editor.change('Edit added text', d => { d.nodes[addedText.id].text = addedEditedText }).status).toBe('committed')
    const editedAdded = editor.state.doc
    expect(codeBlockSnapshot(editedAdded, added.id, addedText.id)).toEqual(
      referenceCodeBlock(addedDoc, added.id, addedText.id, copy => { copy.nodes[addedText.id].text = addedEditedText }),
    )

    // Copy/paste carries the board; editing the pasted child still syncs it.
    editor.select([added.id])
    editor.copy()
    editor.paste()
    const pastedId = editor.state.selection[0]
    expect(pastedId).not.toBe(added.id)
    const pasted = editor.state.doc.nodes[pastedId]
    expect(pasted.board?.kind).toBe('code-block')
    const pastedText = pasted.children.map(id => editor.state.doc.nodes[id]).find(n => n.kind === 'text')!
    expect(pastedText).toBeDefined()
    const beforePastedEdit = editor.state.doc
    const pastedEditedText = `${pastedText.text}\n${'wrapped '.repeat(40)}`
    expect(editor.change('Edit pasted text', d => { d.nodes[pastedText.id].text = pastedEditedText }).status).toBe('committed')
    expect(editor.state.doc.nodes[pastedId].height).toBeGreaterThan(beforePastedEdit.nodes[pastedId].height)
    expect(codeBlockSnapshot(editor.state.doc, pastedId, pastedText.id)).toEqual(
      referenceCodeBlock(beforePastedEdit, pastedId, pastedText.id, copy => { copy.nodes[pastedText.id].text = pastedEditedText }),
    )

    // Removing the original block drops its cached id; undo restores behavior.
    const beforeRemove = editor.state.doc
    editor.select([added.id])
    editor.remove()
    expect(editor.state.doc.nodes[added.id]).toBeUndefined()
    expect(editor.change('Edit other while block absent', d => { d.nodes[otherId].name = 'Other 2' }).status).toBe('committed')
    editor.undo()
    editor.undo()
    expect(editor.state.doc).toBe(beforeRemove)
    const restoredText = 'restored text that is long enough to wrap inside the block width'
    expect(editor.change('Edit restored block text', d => { d.nodes[addedText.id].text = restoredText }).status).toBe('committed')
    expect(codeBlockSnapshot(editor.state.doc, added.id, addedText.id)).toEqual(
      referenceCodeBlock(beforeRemove, added.id, addedText.id, copy => { copy.nodes[addedText.id].text = restoredText }),
    )
  } finally {
    editor.dispose()
  }
})

function spatialFixture() {
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = 'Stage'
  const text = node('text', 40, 30, 220, 80)
  text.name = 'Tilted copy'
  text.text = 'Perspective'
  text.fontSize = 32
  text.fills = [{ id: 'fill', kind: 'solid', color: '#112233', opacity: 1, visible: true, angle: 90, stops: [], fit: 'cover', blend: 'normal' }]
  frame.children = [text.id]
  return { document: documentWith([frame, text], [frame.id], 41), frame, text }
}

const perspectiveSpatial = { perspective: { distance: 500, visible: true } }
const poseSpatial = { pose: { rotateX: 22, rotateY: 18, rotateZ: 0, depth: 60, origin: [0.5, 0.5] as [number, number], visible: true, backfaceVisible: true } }

test('spatial admission cache tracks spatial presence across edits, undo and redo', () => {
  const fixture = spatialFixture()
  const editor = loadEditor(fixture.document)
  try {
    const frameId = fixture.frame.id, textId = fixture.text.id
    const real = picking.kernelSpatialDocument
    const spy = vi.spyOn(picking, 'kernelSpatialDocument').mockImplementation(real)

    // No spatial nodes: admission skips the spatial handoff entirely.
    expect(editor.change('Rename before spatial', d => { d.nodes[frameId].name = 'Stage 1' }).status).toBe('committed')
    expect(spy).not.toHaveBeenCalled()

    // Adding spatial nodes updates the cached count and forces admission.
    expect(editor.change('Add spatial', d => {
      d.nodes[frameId].spatial = perspectiveSpatial
      d.nodes[textId].spatial = poseSpatial
    }).status).toBe('committed')
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockClear()
    expect(editor.change('Rename with spatial', d => { d.nodes[frameId].name = 'Stage 2' }).status).toBe('committed')
    const renamedSpatial = editor.state.doc
    expect(spy).toHaveBeenCalled()

    // A throwing admission rejects while spatial nodes exist, then stops firing
    // after they are removed and the cache updates back to zero.
    spy.mockImplementation(() => { throw new Error('spatial admission rejected') })
    expect(editor.change('Rejected with spatial', d => { d.nodes[frameId].name = 'Stage 3' })).toMatchObject({ status: 'rejected', message: 'spatial admission rejected' })
    expect(editor.state.doc).toBe(renamedSpatial)
    spy.mockImplementation(real)
    expect(editor.change('Remove spatial', d => {
      d.nodes[frameId].spatial = undefined
      d.nodes[textId].spatial = undefined
    }).status).toBe('committed')
    const noSpatialDoc = editor.state.doc
    expect(noSpatialDoc.nodes[frameId].spatial).toBeUndefined()
    spy.mockClear()
    spy.mockImplementation(() => { throw new Error('must not run') })
    expect(editor.change('Rename after removing spatial', d => { d.nodes[frameId].name = 'Stage 4' }).status).toBe('committed')
    expect(spy).not.toHaveBeenCalled()
    spy.mockImplementation(real)

    // Undo restores snapshots with their original admission behavior.
    editor.undo()
    editor.undo()
    expect(editor.state.doc).toBe(renamedSpatial)
    spy.mockClear()
    expect(editor.change('Rename after undo spatial', d => { d.nodes[frameId].name = 'Stage 5' }).status).toBe('committed')
    expect(spy).toHaveBeenCalled()
    editor.undo()
    editor.undo()
    editor.undo()
    expect(editor.state.doc.nodes[frameId].name).toBe('Stage 1')
    spy.mockClear()
    spy.mockImplementation(() => { throw new Error('must not run') })
    expect(editor.change('Rename after undo to plain', d => { d.nodes[frameId].name = 'Stage 6' }).status).toBe('committed')
    expect(spy).not.toHaveBeenCalled()
  } finally {
    editor.dispose()
  }
})
