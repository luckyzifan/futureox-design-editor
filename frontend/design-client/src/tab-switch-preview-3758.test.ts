import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import type { DesktopBridge, WorkspaceOpened } from './desktop'

const ok = { status: 'ok' } as const
const sessions: DesktopSession[] = []
afterEach(() => { sessions.splice(0).forEach(session => session.dispose()) })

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
