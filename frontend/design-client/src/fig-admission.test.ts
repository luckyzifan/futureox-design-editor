import { afterEach, expect, test, vi } from 'vitest'
import { admitImportedFig, admitDocumentSync, admittedDocumentJson } from './document-admission'
import { validationTicket } from './fig-admission'
import { blank, node } from './model'
import { prepareDocumentForEditing, prepareFigForEditing } from './kernel/picking'
import { freezeOwnedDocument, indexPreparedRows } from './immutable-document'
import { retainImmutableDocument } from './prepared-document'
import { buildWorkspacePageEntry, immutableDocumentMemoryBytes } from './desktop-workspace-cache'
import type { WorkspaceDocument } from './desktop'
import { utf8Bytes } from './document-capacity'
import { peekChangedNodes } from './document-patch'

afterEach(() => { vi.useRealTimers() })

function fixture() {
  const d = blank(), group = node('frame')
  d.nodes[group.id] = group
  d.pages[0].children.push(group.id)
  for (let i = 0; i < 520; i++) {
    const child = node('rectangle', i, 0, 1, 1)
    d.nodes[child.id] = child
    group.children.push(child.id)
  }
  return d
}

test('an imported snapshot is captured before yielding and has the ordinary TS and WASM admission result', async () => {
  const doc = fixture()
  const admitted = admitDocumentSync(doc)
  const pending = admitImportedFig(doc)
  doc.name = 'mutated while waiting'
  const fresh = await pending
  expect(fresh).toEqual(admitted)
  expect(admittedDocumentJson(fresh)).toBe(admittedDocumentJson(admitted))
  let output = '', reference = ''
  const expected = prepareDocumentForEditing(doc, json => { reference = json })
  const result = await prepareFigForEditing(doc, json => { output = json })
  expect(result).toEqual(expected)
  expect(output).toBe(reference)
  doc.pages[0].children.push('missing')
  await expect(admitImportedFig(doc)).rejects.toThrow()
})

test.each(['ack', 'timeout', 'cancel', 'bad', 'crash', 'clone'])('a private check admits only an explicit positive result (%s)', async mode => {
  vi.useFakeTimers()
  const terminate = vi.fn()
  const worker = { postMessage() { if (mode === 'clone') throw Error('unavailable') }, terminate } as unknown as Worker
  const ticket = validationTicket(worker, {})
  if (mode === 'cancel') ticket.close()
  else if (mode === 'timeout') vi.advanceTimersByTime(15001)
  else if (mode === 'crash') worker.onmessageerror?.(new MessageEvent('messageerror'))
  else worker.onmessage?.(new MessageEvent('message', { data: mode === 'ack' ? true : 'true' }))
  expect(await ticket.ready).toBe(mode === 'ack')
  ticket.close()
  expect(terminate).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test('workspace model charge equals the exact UTF-8 minimum on both sides of the size shortcut', () => {
  const doc = fixture()
  expect(freezeOwnedDocument(doc)).toBe(true)
  indexPreparedRows(doc)
  const head = { id: doc.id, revision: 1, name: doc.name } as WorkspaceDocument
  for (const json of ['a'.repeat(600), '图😀'.repeat(12000), 'a'.repeat(600000), '图'.repeat(2_200_000)]) {
    const entry = buildWorkspacePageEntry(head, { json }, async () => ({json}), retainImmutableDocument(doc, json))
    const expected = immutableDocumentMemoryBytes(doc, utf8Bytes(json))
    expect(entry?.prepared?.validatedJson !== undefined).toBe(json.length * 2 <= 4 * 1024 * 1024)
    expect(entry?.snapshot.swapSource?.kind).toBe('json')
    expect(entry?.snapshot.bytes).toBe(json.length * 2)
    expect(entry?.bytes).toBe(expected + json.length * 2)
  }
})

test('a mutable pose is rescanned when an equal-size roster is replaced or reordered', () => {
  const d = fixture()
  const ids = Object.keys(d.nodes)
  const next = { ...d, nodes: { ...d.nodes } }
  const replacement = { ...next.nodes[ids[0]], opacity: 0.33 }
  next.nodes[ids[0]] = replacement
  expect(peekChangedNodes(d, next)).toEqual({ [ids[0]]: replacement })
  delete next.nodes[ids[1]]
  const added = node('ellipse')
  next.nodes[added.id] = added
  expect(peekChangedNodes(d, next)).toEqual({ [ids[0]]: replacement, [ids[1]]: null, [added.id]: added })
  next.nodes = Object.fromEntries(Object.entries(d.nodes).reverse())
  expect(peekChangedNodes(d, next)).toEqual({})
})
