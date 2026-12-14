import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, type DesignDocument } from './model'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import type { DesktopBridge, WorkspaceOpened } from './desktop'

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function fixture() {
  const alpha = blank('Alpha'), beta = blank('Beta'), editor = new Editor(blank()), rows = new Map<string, WorkspaceOpened>()
  const row = (document: DesignDocument, revision = 1) => ({
    id: document.id, name: document.name, revision, hash: `hash-${revision}`, updatedAt: revision,
    deleted: false, documentJson: JSON.stringify(document),
  })
  rows.set(alpha.id, row(alpha)); rows.set(beta.id, row(beta))
  const open = vi.fn(async ({ id }: { id: string }) => rows.has(id)
    ? { ...ok, ...rows.get(id)! }
    : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' })
  const decode = vi.fn(async (json: string) => JSON.parse(json))
  const bridge = {
    version: 1,
    documentCodec: { decode, encode: async (document: DesignDocument) => JSON.stringify(document) },
    workspace: {
      open,
      commit: async () => ({ ...ok, ...row(alpha, 2) }),
      list: async () => ({ ...ok, documents: [] }),
    },
    readRecovery: async () => ({ status: 'cancelled' }),
    clearRecovery: async () => ok,
    writeRecovery: async () => ok,
    setDirty: async () => {},
  } as unknown as DesktopBridge
  const session = new DesktopSession(bridge, editor, async (): Promise<LeaveDecision> => 'discard')
  sessions.push(session)
  return { alpha, beta, editor, rows, open, session }
}

afterEach(() => { sessions.splice(0).forEach(session => session.dispose()); vi.restoreAllMocks() })

test('#3066 open in new tab adds an inactive tab without reopening or replacing the active document', async () => {
  const f = fixture()
  await f.session.start(undefined, { deferLatest: true })
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  const active = f.editor.state.doc
  const opens = f.open.mock.calls.length

  expect(f.session.addWorkspaceTab(f.beta.id, 'Beta')).toBe(true)
  // The document was not read and the canvas still shows the active tab.
  expect(f.open.mock.calls.length).toBe(opens)
  expect(f.editor.state.doc).toBe(active)
  expect(f.editor.state.doc.id).toBe(f.alpha.id)
  expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([f.alpha.id, f.beta.id])
  expect(f.session.tabsSnapshot().find(tab => tab.id === f.beta.id)).toMatchObject({ name: 'Beta', persisted: true })

  // Reusing the same document must not add a duplicate tab.
  expect(f.session.addWorkspaceTab(f.beta.id, 'Beta again')).toBe(true)
  expect(f.session.tabsSnapshot().filter(tab => tab.id === f.beta.id)).toHaveLength(1)
  expect(f.session.tabsSnapshot().find(tab => tab.id === f.beta.id)!.name).toBe('Beta')

  await flush()
  expect(f.editor.state.doc.id).toBe(f.alpha.id)
})

test('#3066 the added tab opens on demand and the active tab still owns plain open', async () => {
  const f = fixture()
  await f.session.start(undefined, { deferLatest: true })
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  expect(f.session.addWorkspaceTab(f.beta.id, 'Beta')).toBe(true)
  expect(await f.session.requestWorkspaceTab(f.beta.id)).toBe(true)
  expect(f.editor.state.doc.id).toBe(f.beta.id)
  // Ordinary open keeps replacing the canvas while retaining both tabs.
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  expect(f.editor.state.doc.id).toBe(f.alpha.id)
  expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([f.alpha.id, f.beta.id])
})

test('#3066 a missing name never creates an unusable phantom tab and the active document is not duplicated', async () => {
  const f = fixture()
  await f.session.start(undefined, { deferLatest: true })
  expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
  expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([f.alpha.id])
  expect(f.session.addWorkspaceTab(f.alpha.id, 'Current')).toBe(true)
  expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([f.alpha.id])
  expect(f.session.addWorkspaceTab(f.beta.id, '   ')).toBe(false)
  expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([f.alpha.id])
})
