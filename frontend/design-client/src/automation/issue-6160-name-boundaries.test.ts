import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { createDesignAutomation } from './core'
import type { AutomationResponse } from './types'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()) })

function fixture() {
  const doc = blank('Automation'), rectangle = node('rectangle', 10, 20, 30, 40)
  doc.nodes[rectangle.id] = rectangle
  doc.pages[0].children.push(rectangle.id)
  const editor = new Editor(doc)
  editors.push(editor)
  const api = createDesignAutomation(editor)
  const call = (method: string, params: Record<string, unknown> = {}) => api.execute({ method, params,
    expectedRevision: editor.state.version, documentId: editor.state.doc.id, session: editor.sessionGeneration })
  return { editor, api, rectangle, call }
}

function failure(response: AutomationResponse, code = 'invalid_params') {
  expect(response.ok, JSON.stringify(response)).toBe(false)
  if (!response.ok) expect(response.error.code).toBe(code)
}

const badNames = ['\u0000', 'A\u0000B', 'A\u0007B', 'A\u000bB', 'A\u000cB', 'A\u001fB', 'A\u007fB', 'A\u0085B', 'A\u009fB']

describe('issue #6160: document, page and layer name write boundaries', () => {
  it('document.rename rejects NUL and control characters atomically', () => {
    const { editor, call } = fixture(), before = editor.state.doc, revision = editor.state.version
    for (const name of badNames) failure(call('document.rename', { name }))
    failure(call('document.rename', { name: '   ' }))
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(revision)
    expect(editor.canUndo).toBe(false)
    const ok = call('document.rename', { name: 'Valid 文档' })
    expect(ok.ok).toBe(true)
    expect(editor.state.doc.name).toBe('Valid 文档')
  })

  it('page.update rejects blank and control names without mutating other fields', () => {
    const { editor, call } = fixture(), page = editor.state.doc.pages[0]
    const before = editor.state.doc, revision = editor.state.version
    for (const name of ['   ', '\t', '\n', ...badNames]) failure(call('page.update', { id: page.id, patch: { name } }))
    failure(call('page.update', { id: page.id, patch: { name: '   ', background: '#123456' } }))
    failure(call('page.update', { id: page.id, patch: { name: 'Valid', background: '#123\u0000456' } }))
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(revision)
    expect(editor.state.doc.pages[0].name).toBe(page.name)
    expect(editor.state.doc.pages[0].background).toBe(page.background)

    const ok = call('page.update', { id: page.id, patch: { name: 'Renamed page', background: '#123456', guides: [] } })
    expect(ok.ok, JSON.stringify(ok)).toBe(true)
    expect(editor.state.doc.pages[0]).toMatchObject({ name: 'Renamed page', background: '#123456' })
  })

  it('page.create and page.duplicate reject control names', () => {
    const { editor, call } = fixture(), page = editor.state.doc.pages[0]
    const before = editor.state.doc, revision = editor.state.version
    for (const name of badNames) failure(call('page.create', { name }))
    for (const name of [...badNames, '   ']) failure(call('page.duplicate', { id: page.id, name }))
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(revision)
  })

  it('node.update, node.create and granular node.patch reject layer-name controls', () => {
    const { editor, rectangle, call } = fixture()
    const before = editor.state.doc, revision = editor.state.version
    for (const name of badNames) failure(call('node.update', { ids: [rectangle.id], patch: { name } }))
    for (const name of badNames) failure(call('node.create', { kind: 'frame', patch: { name } }))
    for (const name of badNames) failure(call('node.patch', { ids: [rectangle.id], patch: { name } }))
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(revision)
    expect(editor.state.doc.nodes[rectangle.id].name).toBe(rectangle.name)
    expect(editor.state.doc.pages[0].children).toEqual([rectangle.id])
    expect(call('node.update', { ids: [rectangle.id], patch: { name: 'Valid layer' } }).ok).toBe(true)
    expect(editor.state.doc.nodes[rectangle.id].name).toBe('Valid layer')
  })
})
