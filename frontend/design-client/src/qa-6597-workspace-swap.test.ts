import { zlibSync, strToU8 } from 'fflate'
import { expect, test } from 'vitest'
import { WorkspacePager, type WorkspacePageText } from './workspace-pager'
import { materializeDocumentJson, hasMaterializedDocumentJson } from './resident-document-encoder'
import { Editor } from './engine'
import { blank, node } from './model'

const makePager = () => new WorkspacePager({ ramMaxEntries: 1, ramMaxBytes: 32 * 1024 * 1024, swapMaxEntries: 4, swapMaxBytes: 8 * 1024 * 1024 })
const entry = (snapshot: WorkspacePageText) => ({ revision: 2, name: 'Page', hash: 'a'.repeat(64), updatedAt: 1, bytes: snapshot.bytes, snapshot })
const plain = (json: string): WorkspacePageText => ({ bytes: json.length * 2, read: () => ({ json }), swapSource: { kind: 'json', json } })
const makeDoc = () => {
  const doc = blank('布局🙂')
  const rect = node('rectangle')
  rect.name = 'Shape ' + 'a'.repeat(4096)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = new Editor(doc)
  return JSON.stringify(editor.state.doc)
}

test('zlib page-in creates a registered lazy document and preserves exact validated content', async () => {
  const json = makeDoc()
  const bytes = zlibSync(strToU8(json))
  const pager = makePager()
  pager.put('a', entry({ bytes: bytes.byteLength, read: () => ({ json }), swapSource: { kind: 'deflate', bytes } }))
  pager.put('b', entry(plain(json)))
  const first = pager.get('a', 2)!
  expect(pager.stats().swapPageIns).toBe(1)
  const text = await first.snapshot.read()
  expect(hasMaterializedDocumentJson(text)).toBe(false)
  expect(await materializeDocumentJson(text)).toBe(json)
  expect(new Editor(JSON.parse(await materializeDocumentJson(text))).state.doc.name).toBe('布局🙂')
  pager.put('a', first)
  pager.put('b', entry(plain(json)))
  expect(await materializeDocumentJson(await pager.get('a', 2)!.snapshot.read())).toBe(json)
})

test('raw-deflate survives three repeated paging cycles without becoming a zlib envelope', async () => {
  const json = makeDoc(), pager = makePager()
  pager.put('a', entry(plain(json)))
  for (let i = 0; i < 3; i++) {
    pager.put('b', entry(plain(json)))
    const a = pager.get('a', 2)!
    expect(await materializeDocumentJson(await a.snapshot.read())).toBe(json)
    pager.put('a', a)
  }
  expect(pager.stats().swapPageIns).toBe(3)
})
