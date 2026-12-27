import { deflateSync, inflateSync } from 'node:zlib'
import { afterEach, expect, test, vi } from 'vitest'
import type { DesktopBridge, WorkspaceBridge, WorkspaceDocument } from './desktop'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, type DesignDocument, type Matrix } from './model'
import { emptySystem } from './design-system'
import * as compact from './document-compact-json'
import type { CodecDelta } from './resident-document-encoder'
// @ts-expect-error ESM desktop worker codec module.
import { ResidentDocumentCodec } from '../../design-desktop/src/resident-document-codec.mjs'

const ok = { status: 'ok' } as const
const sessions: DesktopSession[] = []

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  vi.restoreAllMocks()
})

const rasterKey = (index: number) =>
  `fd-raster:00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`

function largeNoteDocument() {
  const doc = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 42
  doc.designSystem = emptySystem()
  doc.designSystem.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle() } }
  doc.designSystem.rasterAssets = Object.fromEntries(Array.from({ length: 32 }, (_, i) =>
    [rasterKey(i), 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==']))
  const page = doc.pages[0]
  page.name = 'Typography'
  const board = node('frame', 0, 0, 1440, 2400)
  board.name = 'Plugin sample'
  const note = node('frame', 212, 32, 160, 96)
  note.name = 'Note'
  note.fills = [paint('#2f6bff')]
  note.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 1440, referenceHeight: 2400 }
  const label = node('text', 10, 8, 120, 24)
  label.name = 'Futureox'
  label.text = 'Futureox'
  label.textStyle = { ...defaultTextStyle() }
  label.fills = [paint('#ffffff')]
  note.children = [label.id]
  board.children = [note.id]
  doc.nodes[board.id] = board
  doc.nodes[note.id] = note
  doc.nodes[label.id] = label
  page.children = [board.id]
  for (let i = 0; i < 2100; i++) {
    const cold = node('rectangle', (i % 40) * 36, Math.floor(i / 40) * 24, 24, 16)
    cold.name = `Cold ${i}`
    doc.nodes[cold.id] = cold
    page.children.push(cold.id)
  }
  doc.pages.push({ ...blank('p2').pages[0], name: 'Components', children: [] })
  return { doc, note, label, board }
}

function workspaceSession(doc: DesignDocument) {
  const row = (name: string, revision: number): WorkspaceDocument =>
    ({ id: doc.id, name, revision, hash: 'a'.repeat(64), updatedAt: revision, deleted: false })
  const codec = new ResidentDocumentCodec(8 * 1024 * 1024)
  const reset = vi.fn(async () => { codec.reset(); return true })
  const encodeRequests: CodecDelta[] = []
  const installs: boolean[] = []
  const deflateCommits: Uint8Array[] = []
  const encodeIncremental = vi.fn(async (request: CodecDelta) => {
    encodeRequests.push(request)
    installs.push(request.install)
    const { owner, sequence, json } = codec.encode(request)
    return { owner, sequence, documentDeflate: new Uint8Array(deflateSync(json)) }
  })
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [] })),
    open: vi.fn(async () => ({ ...ok, ...row(doc.name, 1), documentJson: JSON.stringify(doc) })),
    commit: vi.fn(async () => { throw new Error('json commit should not be used') }),
    commitDeflate: vi.fn(async ({ documentDeflate, expectedRevision }) => {
      deflateCommits.push(documentDeflate)
      const parsed = JSON.parse(inflateSync(documentDeflate).toString('utf8')) as DesignDocument
      return { ...ok, ...row(parsed.name, expectedRevision + 1), documentJson: JSON.stringify(parsed) }
    }),
    trash: vi.fn(async () => { throw new Error('unused') }),
    revisions: vi.fn(async () => ({ ...ok, revisions: [] })),
    restore: vi.fn(async () => { throw new Error('unused') }),
  }
  const bridge = {
    version: 1,
    documentCodec: Object.freeze({
      encoding: 'json-stringify-v1' as const,
      decoding: 'json-parse-v1' as const,
      encode: vi.fn(async (value: unknown) => JSON.stringify(value)),
      decode: vi.fn(async (json: string) => JSON.parse(json)),
      encodeIncremental,
      reset,
    }),
    workspace: store,
    readRecovery: vi.fn(async () => ({ status: 'cancelled' as const })),
    acceptRecovery: vi.fn(async () => ok),
    writeRecovery: vi.fn(async () => ok),
    writeRecoveryDeflate: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'export:1', displayName: 'export.fd' })),
    setDirty: vi.fn(async () => {}),
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  const confirm = vi.fn(async (): Promise<LeaveDecision> => 'discard')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  return { editor, session, reset, codec, installs, encodeRequests, deflateCommits, encodeIncremental }
}

function dragNote(editor: Editor, noteId: string, transform: Matrix) {
  editor.begin('移动')
  expect(editor.preview({ [noteId]: { transform } })).toBe(true)
  editor.commit()
  expect(editor.state.doc.nodes[noteId].transform).toEqual(transform)
}

test('#5287 dragging Note after host memory reclaim recovers the encoder without full renderer serialization', async () => {
  const { doc, note } = largeNoteDocument()
  const h = workspaceSession(doc)
  await h.session.start()
  expect(await h.session.openWorkspace(doc.id)).toBe(true)
  const editor = h.editor
  editor.select([note.id])
  const before = editor.state.doc
  const initialTransform = [...before.nodes[note.id].transform] as Matrix
  const coldCount = Object.keys(before.nodes).length

  const serial = vi.spyOn(compact, 'serializeDocumentJson')
  h.reset.mockClear()
  expect(h.session.reclaimInactiveMemory()).toBe(true)
  expect(h.reset).toHaveBeenCalledOnce()

  const moved: Matrix = [1, 0, 0, 1, 236, 48]
  dragNote(editor, note.id, moved)
  expect(h.session.dirty).toBe(true)
  for (const [input] of serial.mock.calls) {
    const candidate = input as DesignDocument
    expect(Object.keys(candidate.nodes).length).toBeLessThan(100)
    expect(candidate.pages).toHaveLength(1)
    expect(Object.keys(candidate.designSystem?.rasterAssets ?? {})).toHaveLength(0)
  }
  serial.mockClear()

  expect(await h.session.save()).toBe(true)
  expect(h.installs.at(-1)).toBe(true)
  expect(h.encodeRequests.at(-1)?.installJson).toBeUndefined()
  expect(h.encodeRequests.at(-1)?.nodes.length).toBe(coldCount)
  expect(serial).not.toHaveBeenCalled()
  expect(h.session.dirty).toBe(false)
  expect(h.deflateCommits).toHaveLength(1)
  const saved = JSON.parse(inflateSync(h.deflateCommits[0]!).toString('utf8')) as DesignDocument
  expect(saved.nodes[note.id].transform).toEqual(moved)
  expect(Object.keys(saved.nodes)).toHaveLength(coldCount)
  expect(Object.keys(saved.designSystem?.rasterAssets ?? {})).toHaveLength(32)

  editor.undo()
  expect(editor.state.doc.nodes[note.id].transform).toEqual(initialTransform)
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(coldCount)
  expect(editor.state.doc.designSystem?.rasterAssets).toHaveProperty('fd-raster:00000000-0000-4000-8000-000000000000')
})

test('#5287 a retired worker codec after a drag save re-installs from field/node values without renderer JSON', async () => {
  const { doc, note } = largeNoteDocument()
  const h = workspaceSession(doc)
  await h.session.start()
  expect(await h.session.openWorkspace(doc.id)).toBe(true)
  const editor = h.editor
  editor.select([note.id])
  const before = editor.state.doc
  const initialTransform = [...before.nodes[note.id].transform] as Matrix

  const firstMove: Matrix = [1, 0, 0, 1, 228, 44]
  dragNote(editor, note.id, firstMove)
  expect(await h.session.save()).toBe(true)
  expect(h.deflateCommits).toHaveLength(1)
  expect(h.installs.at(-1)).toBe(true)
  expect(h.encodeRequests.at(-1)?.installJson).toBeDefined()
  expect(h.session.dirty).toBe(false)

  // Undo returns to the pre-drag document without losing the large doc.
  editor.undo()
  expect(editor.state.doc.nodes[note.id].transform).toEqual(initialTransform)
  editor.redo()
  expect(editor.state.doc.nodes[note.id].transform).toEqual(firstMove)

  // The host codec worker vanished without the renderer session learning of
  // it (the exact CODEC_BASE_MISSING path logged by the desktop host).
  h.codec.reset()
  const secondMove: Matrix = [1, 0, 0, 1, 252, 64]
  dragNote(editor, note.id, secondMove)
  expect(h.session.dirty).toBe(true)
  const serial = vi.spyOn(compact, 'serializeDocumentJson')
  serial.mockClear()
  const requestsBefore = h.encodeRequests.length
  expect(await h.session.save()).toBe(true)
  const attempts = h.encodeRequests.slice(requestsBefore)
  expect(attempts).toHaveLength(2)
  expect(attempts[0]?.install).toBe(false)
  expect(attempts[1]?.install).toBe(true)
  expect(attempts[1]?.installJson).toBeUndefined()
  expect(attempts[1]?.nodes.length).toBe(Object.keys(editor.state.doc.nodes).length)
  expect(serial).not.toHaveBeenCalled()
  expect(h.session.dirty).toBe(false)
  expect(h.deflateCommits).toHaveLength(2)
  const saved = JSON.parse(inflateSync(h.deflateCommits[1]!).toString('utf8')) as DesignDocument
  expect(saved.nodes[note.id].transform).toEqual(secondMove)
  expect(saved.nodes[note.id].children).toEqual(editor.state.doc.nodes[note.id].children)
  expect(Object.keys(saved.nodes)).toHaveLength(Object.keys(editor.state.doc.nodes).length)
})
