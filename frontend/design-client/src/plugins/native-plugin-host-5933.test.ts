import { afterEach, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { createNativeDocumentTransaction, writeNativeDocument } from './native-plugin-rpc'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function createEditor() {
  const document = blank('Native 5933')
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = 'Frame'
  const child = node('rectangle', 10, 20, 30, 40)
  child.name = 'Child'
  const unlocked = node('rectangle', 50, 60, 30, 40)
  unlocked.name = 'Unlocked'
  const locked = node('rectangle', 100, 120, 30, 40)
  locked.name = 'Locked'
  locked.locked = true
  frame.children = [child.id]
  document.nodes[frame.id] = frame
  document.nodes[child.id] = child
  document.nodes[unlocked.id] = unlocked
  document.nodes[locked.id] = locked
  document.pages[0].children.push(frame.id, unlocked.id, locked.id)
  const editor = new Editor(document)
  editors.push(editor)
  return { editor, frame, child, unlocked, locked }
}

it('#5933 document.write rejects locked targets and locked ancestors without mutating', () => {
  const { editor, unlocked, locked } = createEditor()
  const before = structuredClone(editor.authoredDocument)
  for (const operation of [
    { type: 'update', id: locked.id, changes: { name: 'MutatedWhileLocked', x: 777 } },
  ]) {
    let rejection: unknown
    try { writeNativeDocument(editor, { operations: [operation] }) } catch (error) { rejection = error }
    expect(rejection).toMatchObject({ code: 'NATIVE_NODE_LOCKED' })
  }
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.authoredDocument.nodes[unlocked.id].name).toBe('Unlocked')
  expect(editor.authoredDocument.nodes[locked.id].name).toBe('Locked')

  const lockedDocument = blank('Locked frame 5933')
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = 'Locked Frame'
  frame.locked = true
  const child = node('rectangle', 10, 20, 30, 40)
  child.name = 'Child'
  frame.children = [child.id]
  lockedDocument.nodes[frame.id] = frame
  lockedDocument.nodes[child.id] = child
  lockedDocument.pages[0].children.push(frame.id)
  const lockedEditor = new Editor(lockedDocument)
  editors.push(lockedEditor)
  const beforeLockedFrame = structuredClone(lockedEditor.authoredDocument)
  let updateError: unknown
  try {
    writeNativeDocument(lockedEditor, {
      operations: [{ type: 'update', id: child.id, changes: { name: 'DeepChildOfLockedFrame' } }],
    })
  } catch (error) { updateError = error }
  expect(updateError).toMatchObject({ code: 'NATIVE_NODE_LOCKED' })
  let createError: unknown
  try {
    writeNativeDocument(lockedEditor, {
      operations: [{ type: 'create', kind: 'rectangle', name: 'InsideLockedFrame', parentId: frame.id }],
    })
  } catch (error) { createError = error }
  expect(createError).toMatchObject({ code: 'NATIVE_NODE_LOCKED' })
  expect(lockedEditor.authoredDocument).toEqual(beforeLockedFrame)
})

it('#5933 native document transaction rolls back failed-run writes without an undo step', () => {
  const { editor, child, unlocked } = createEditor()
  const before = editor.authoredDocument
  const transaction = createNativeDocumentTransaction(editor)
  const created = transaction.write({
    operations: [
      { type: 'update', id: unlocked.id, changes: { name: 'Ghost Updated' } },
      { type: 'create', kind: 'rectangle', name: 'GhostFromFailedRun', x: 200, y: 200, width: 20, height: 20 },
    ],
  })
  expect(created.applied).toBe(2)
  expect(editor.authoredDocument.nodes[unlocked.id].name).toBe('Ghost Updated')
  expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'GhostFromFailedRun')).toBe(true)
  expect(transaction.rollback()).toBe(true)
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.authoredDocument.nodes[child.id].name).toBe('Child')
  expect(editor.canUndo).toBe(false)
  expect(() => transaction.write({ operations: [{ type: 'update', id: unlocked.id, changes: { name: 'Late' } }] })).toThrow(/no longer active/i)
})

it('#5933 native document transaction keeps successful writes on commit', () => {
  const { editor, unlocked } = createEditor()
  const transaction = createNativeDocumentTransaction(editor)
  const result = transaction.write({ operations: [{ type: 'update', id: unlocked.id, changes: { name: 'Committed' } }] })
  expect(result.applied).toBe(1)
  expect(transaction.commit()).toBe(true)
  expect(transaction.rollback()).toBe(false)
  expect(editor.authoredDocument.nodes[unlocked.id].name).toBe('Committed')
  expect(editor.canUndo).toBe(true)
})
