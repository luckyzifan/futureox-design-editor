import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import type { DesktopBridge, WorkspaceOpened } from './desktop'
import * as artifacts from './startup-artifact-cache'
import * as preparation from './document-preparation-identity'
import { readDesktopWorkspacePreview, type WorkspacePreviewHead } from './startup-preview'

const ok = { status: 'ok' } as const
const sessions: DesktopSession[] = []
afterEach(() => {
  vi.restoreAllMocks()
  sessions.splice(0).forEach(session => session.dispose())
})

function fixture() {
  const docs = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(name => {
    const document = blank(name)
    const shape = node('rectangle', 10, 20, 40, 40)
    document.nodes[shape.id] = shape
    document.pages[0].children = [shape.id]
    return document
  })
  const rows = new Map<string, WorkspaceOpened>()
  const row = (document: DesignDocument): WorkspaceOpened => ({
    id: document.id, name: document.name, revision: 1, hash: 'hash', updatedAt: 1,
    deleted: false, documentJson: JSON.stringify(document),
  })
  for (const document of docs) rows.set(document.id, row(document))
  const bridge = {
    version: 1,
    documentCodec: { decode: async (json: string) => JSON.parse(json), encode: async (document: DesignDocument) => JSON.stringify(document) },
    workspace: {
      list: async () => ({ ...ok, documents: [] }),
      open: async ({ id }: { id: string }) => rows.has(id)
        ? { ...ok, ...rows.get(id)! }
        : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' },
      commit: async () => ({ ...ok, ...row(docs[0]) }),
    },
    readRecovery: async () => ({ status: 'cancelled' as const }),
    clearRecovery: async () => ok,
    writeRecovery: async () => ok,
    setDirty: async () => {},
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  const session = new DesktopSession(bridge, editor, async (): Promise<LeaveDecision> => 'discard')
  sessions.push(session)
  return { docs, editor, session, rows }
}
function preview(document: DesignDocument) {
  return {
    image: new Blob(['preview'], { type: 'image/webp' }),
    pageId: document.pages[0].id,
    view: { x: 0, y: 0, zoom: 1 },
    width: 800, height: 600, background: '#ffffff',
  }
}

test('#3758 open-tab previews survive cycling across more than two tabs and never leak to another document', async () => {
  const f = fixture()
  for (const document of f.docs.slice(0, 3)) {
    expect(await f.session.openWorkspace(document.id)).toBe(true)
    f.session.retainWorkspacePreview(f.editor.state.doc, f.editor.state.version, preview(f.editor.state.doc))
  }
  expect(await f.session.requestWorkspaceTab(f.docs[0].id)).toBe(true)
  const visited = f.session.workspaceVisitPreview(f.editor.state.doc)
  expect(visited?.documentId).toBe(f.docs[0].id)
  expect(visited?.pageId).toBe(f.docs[0].pages[0].id)
  // A document without a retained preview must not inherit the previous visit's pixels.
  expect(await f.session.requestWorkspaceTab(f.docs[3].id)).toBe(true)
  expect(f.session.workspaceVisitPreview(f.editor.state.doc)).toBeUndefined()
})

test('#8067 the workspace preview retains only identity after reading a full revision', async () => {
  const { session, editor, docs, rows } = fixture()
  const id = docs[0].id, row = rows.get(id)!
  row.cacheScope = 'c'.repeat(64)
  row.hash = 'd'.repeat(64)
  row.milestoneNote = 'metadata outside the preview'
  // Make the stored text distinct from the prepared serialization.
  row.documentJson += ' '.repeat(64 * 1024)
  const stored = row.documentJson
  expect(await session.openWorkspace(id)).toBe(true)
  const retained = session as unknown as { previewHead?: WorkspacePreviewHead }
  const identity = { id, revision: row.revision, deleted: false, cacheScope: row.cacheScope, hash: row.hash }
  expect(Object.keys(retained.previewHead ?? {}).sort()).toEqual(Object.keys(identity).sort())
  expect(retained.previewHead).toEqual(identity)
  expect(row.documentJson).toBe(stored)
  expect(editor.state.doc.name).toBe(row.name)

  const sourceSha256 = 'a'.repeat(64), wasmSha256 = 'b'.repeat(64), fontSha256 = 'f'.repeat(64)
  vi.spyOn(preparation, 'documentPreparationRuntime').mockReturnValue({
    build: { sourceSha256, wasmInputSha256: wasmSha256 }, wasmSha256, fontSha256,
  })
  const write = vi.spyOn(artifacts, 'writeStartupArtifact').mockResolvedValue(undefined)
  const snapshot = preview(editor.state.doc)
  session.retainWorkspacePreview(editor.state.doc, editor.state.version - 1, snapshot)
  expect(write).not.toHaveBeenCalled()
  session.retainWorkspacePreview(editor.state.doc, editor.state.version, snapshot)
  const key = [row.cacheScope, id, sourceSha256, wasmSha256, fontSha256].join('/')
  const pixels = { ...snapshot, documentId: id, revision: row.revision, hash: row.hash }
  expect(write).toHaveBeenCalledExactlyOnceWith('preview', key, pixels, snapshot.image.size, row.revision)

  const read = vi.spyOn(artifacts, 'readStartupArtifact').mockResolvedValue(pixels)
  expect(await readDesktopWorkspacePreview(retained.previewHead!)).toEqual(pixels)
  expect(await readDesktopWorkspacePreview({ ...identity, hash: 'e'.repeat(64) })).toBeUndefined()
  expect(await readDesktopWorkspacePreview({ ...identity, revision: row.revision + 1 })).toBeUndefined()
  read.mockClear()
  expect(await readDesktopWorkspacePreview({ ...identity, deleted: true })).toBeUndefined()
  expect(await readDesktopWorkspacePreview({ ...identity, cacheScope: undefined })).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
})
