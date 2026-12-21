import { expect, test } from 'vitest'
import { captureOverrides, insertInstance, stampKeys } from './components'
import { Editor } from './engine'
import { originNode } from './component-fixtures'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { blank, node, type DesignDocument } from './model'

function fixture() {
  const d = blank('Component aspect capture')
  if (d.schemaVersion < 7) d.schemaVersion = 7
  const main = node('frame', 0, 0, 120, 100)
  const child = node('rectangle', 8, 6, 50, 25)
  main.component = { variants: {}, properties: {} }
  main.children = [child.id]
  child.constrainProportions = true
  child.targetAspectRatio = [2, 1]
  d.nodes[main.id] = main
  d.nodes[child.id] = child
  d.pages[0].children = [main.id]
  stampKeys(d, main.id)
  const owner = insertInstance(d, main.id, d.pages[0].id, { x: 180, y: 20 })
  const sibling = insertInstance(d, main.id, d.pages[0].id, { x: 360, y: 20 })
  const editor = new Editor(d)
  try { return { d: structuredClone(editor.state.doc) as DesignDocument, child: child.id, owner, sibling } }
  finally { editor.dispose() }
}

test('ordinary node name capture remains a positive control', () => {
  const { d, child, owner, sibling } = fixture()
  const copy = structuredClone(d) as DesignDocument
  const id = originNode(d,owner,child).id
  copy.nodes[id].name = 'Renamed only in instance'
  captureOverrides(d,copy)
  expect(copy.nodes[owner].instance?.overrides[child]?.name).toBe('Renamed only in instance')
  expect(copy.nodes[sibling].instance?.overrides[child]).toBeUndefined()
})

test.each([{value:[3,1]}, {value:[5,4]}, {value:null}] as const)('local captured target ratio $value is not lost', ({value}) => {
  const { d, child, owner, sibling } = fixture()
  const copy = structuredClone(d) as DesignDocument
  const id = originNode(d,owner,child).id
  const before = d.nodes[id]
  expect(before.targetAspectRatio).toEqual([2,1])
  const n = copy.nodes[id]
  if (value === null) delete n.targetAspectRatio
  else n.targetAspectRatio = [value[0],value[1]]
  captureOverrides(d,copy)
  expect((copy.nodes[child]).targetAspectRatio).toEqual([2,1])
  expect(copy.nodes[sibling].instance?.overrides[child]).toBeUndefined()
  expect((copy.nodes[owner].instance?.overrides[child] as Record<string,unknown> | undefined)?.targetAspectRatio).toEqual(value)
  const edited = new Editor(copy)
  let reopened: Editor | undefined
  try {
    const bytes = encodeDocumentBinary(edited.authoredDocument)
    const persisted = decodeDocumentBinary(bytes) as DesignDocument
    expect((persisted.nodes[owner].instance?.overrides[child] as Record<string,unknown>)?.targetAspectRatio).toEqual(value)
    reopened = new Editor(persisted)
    expect((originNode(reopened.state.doc, owner, child)).targetAspectRatio).toEqual(value ?? undefined)
    expect((originNode(reopened.state.doc, sibling, child)).targetAspectRatio).toEqual([2,1])
    expect(encodeDocumentBinary(reopened.authoredDocument)).toEqual(bytes)
  } finally { reopened?.dispose(); edited.dispose() }
})
