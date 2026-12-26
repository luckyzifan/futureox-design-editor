import { expect, test, vi } from 'vitest'
import { serializeDocumentJson as hostCodec } from '../../../design-desktop/src/document-compact-json.mjs'
import { serializePatchForWorker } from './client'
import { blank, node, type DesignDocument } from '../model'
import { emptySystem } from '../design-system'
import { freezeOwnedDocument } from '../immutable-document'
import type { DocumentPatch } from '../document-patch'

function pair(count: number, key: 'nodeMetadata' | 'textSourceLayouts') {
  const before = blank()
  const root = node('frame'), child = node('rectangle')
  root.children.push(child.id)
  before.pages[0].children.push(root.id)
  before.nodes = { [root.id]: root, [child.id]: child }
  const rows = Object.fromEntries(Array.from({length: count}, (_, i) =>
    [String(i), { text: '中😀"\\\n', hidden: false, styles: [] }]))
  const after: DesignDocument = { ...before, nodes: { [root.id]: {...root, children: []} },
    designSystem: {...emptySystem(), sketchContainers:{ [key]: rows } } }
  const patch: DocumentPatch = {nodes: {[root.id]: after.nodes[root.id], [child.id]: null},
    fields: {designSystem: after.designSystem}}
  return { before, after, patch }
}

test.each(['nodeMetadata', 'textSourceLayouts'] as const)('large %s changes use identical compact bytes without a second object transfer', async key => {
  const {before, after, patch} = pair(512,key)
  const serialize = vi.fn(async (value: unknown) => hostCodec(value))
  const expected = hostCodec(patch)
  expect(freezeOwnedDocument(before) && freezeOwnedDocument(after)).toBe(true)
  const wire = serializePatchForWorker(patch, serialize, before, after)
  expect(serialize).not.toHaveBeenCalled()
  expect(wire).toBe(expected)
  expect(JSON.parse(String(wire)).nodes[before.pages[0].children[0]].children).toEqual([])
  await serializePatchForWorker(patch,serialize,before)
  await serializePatchForWorker(patch,serialize,before,{...after})
  await serializePatchForWorker({...patch, fields:{...patch.fields, pages:after.pages}},serialize,before,after)
  await serializePatchForWorker({...patch, fields:{designSystem:{...after.designSystem}}},serialize,before,after)
  expect(serialize).toHaveBeenCalledTimes(4)
})

test('a small import keeps the ordinary serializer', async () => {
  const {before,after,patch}=pair(511,'nodeMetadata')
  expect(freezeOwnedDocument(before) && freezeOwnedDocument(after)).toBe(true)
  const serialize=vi.fn(async (value:unknown) => hostCodec(value))
  expect(await serializePatchForWorker(patch,serialize,before,after)).toBe(hostCodec(patch))
  expect(serialize).toHaveBeenCalledOnce()
})
