import { afterEach, expect, test } from 'vitest'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Editor } from './engine'
import { blank, node } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge } from './desktop'

const cleanup: (() => unknown | Promise<unknown>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function testWorkspace() {
  const { Sidecar } = await import(new URL('../../design-desktop/src/sidecar.mjs', import.meta.url).href)
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'futureox-undo-autosave-')))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const sidecar = new Sidecar(process.env.FUTUREOX_BACKEND_TEST_BINARY, path.join(directory, 'recovery'), {
    workspaceDb: path.join(directory, 'workspace.sqlite3'), catalogDb: path.join(directory, 'catalog.sqlite3'),
  })
  cleanup.push(() => sidecar.stop())
  const request = async (method: string, params: unknown) => {
    try {
      const result = await sidecar.request(method, params)
      return { status: 'ok' as const, ...result, ...(result.document ? { documentJson: JSON.stringify(result.document) } : {}) }
    } catch (cause) {
      const error = cause as { code: string; message: string }
      return { status: error.code === 'WORKSPACE_CONFLICT' ? 'conflict' as const : 'error' as const, code: error.code, message: error.message }
    }
  }
  return { Sidecar, sidecar, request, directory }
}

test.skipIf(!process.env.FUTUREOX_BACKEND_TEST_BINARY)('real Editor and SQLite persist full property undo after a held native read rejects autosave as BUSY', async () => {
  const { Sidecar, sidecar, request, directory } = await testWorkspace()
  // Model main.mjs's existing exclusive host gate around a real native read.
  // Editor/history and all admitted commits/reads use real WASM and SQLite.
  let holdRead = false, nativeReadBusy = false, releaseRead!: () => void
  const gate = new Promise<void>(resolve => { releaseRead = resolve })
  cleanup.push(() => releaseRead())
  const commits: Parameters<WorkspaceBridge['commit']>[0][] = []
  const workspace: WorkspaceBridge = {
    list: p => request('workspace.list', p), revisions: p => request('workspace.revisions', p),
    restore: p => request('workspace.restore', p), trash: p => request('workspace.trash', p),
    open: async p => {
      if (!holdRead) return request('workspace.open', p)
      nativeReadBusy = true
      try { const value = await request('workspace.open', p); await gate; return value }
      finally { nativeReadBusy = false }
    },
    commit: async p => {
      commits.push({ ...p })
      if (nativeReadBusy) return { status: 'error', code: 'BUSY', message: 'Another file operation is in progress' }
      return request('workspace.commit', { document: JSON.parse(p.documentJson), expectedRevision: p.expectedRevision, mutationId: p.mutationId })
    },
  }
  const bridge = { workspace, version: 1, readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }), clearRecovery: async () => ({ status: 'ok' }), setDirty: async () => {},
    renderPolicy: { cpuOnly: true } } as unknown as DesktopBridge
  const doc = blank('Fractional X undo'), text = node('text', 75.85958862304688, 0, 120, 30)
  text.text = 'Preserve exact authored X'; doc.nodes[text.id] = text; doc.pages[0].children = [text.id]
  const editor = new Editor(doc); cleanup.push(() => editor.dispose())
  const session = new DesktopSession(bridge, editor, async () => 'discard'); cleanup.push(() => session.dispose())
  await session.start()
  const saved = await session.save(); expect(saved, JSON.stringify(session.status)).toBe(true)
  const original = await workspace.open({ id: doc.id }); expect(original.status).toBe('ok')
  if (original.status !== 'ok') throw Error('Original durable snapshot unavailable')
  editor.change('X property', d => { d.nodes[text.id].transform[4] = 99.86 })
  await expect.poll(() => session.status, { timeout: 8000 }).toMatchObject({ dirty: false, revision: 2 })
  const edited = await workspace.open({ id: doc.id }); expect(edited.status).toBe('ok')
  if (edited.status !== 'ok') throw Error('Edited durable snapshot unavailable')
  expect(JSON.parse(edited.documentJson).nodes[text.id].transform[4]).toBe(99.86)
  holdRead = true; const reading = workspace.open({ id: doc.id })
  expect(nativeReadBusy).toBe(true)
  editor.undo(); expect(editor.state.doc.nodes[text.id].transform[4]).toBe(75.85958862304688)
  await expect.poll(() => commits.length, { timeout: 8000 }).toBeGreaterThanOrEqual(3)
  expect(session.dirty).toBe(true)
  expect((await request('workspace.open', { id: doc.id })).documentJson).toBe(edited.documentJson)
  releaseRead(); await reading
  await expect.poll(() => session.status, { timeout: 8000 }).toMatchObject({ dirty: false, revision: 3, error: undefined })
  const restored = await request('workspace.open', { id: doc.id })
  expect(restored.documentJson).toBe(original.documentJson)
  expect(commits.at(-1)).toEqual(commits[2])
  expect(restored.revision).toBe(3)
  await sidecar.stop()
  const reopened = new Sidecar(process.env.FUTUREOX_BACKEND_TEST_BINARY, path.join(directory, 'recovery'), {
    workspaceDb: path.join(directory, 'workspace.sqlite3'), catalogDb: path.join(directory, 'catalog.sqlite3'),
  })
  cleanup.push(() => reopened.stop())
  const durable = await reopened.request('workspace.open', { id: doc.id })
  expect(JSON.stringify(durable.document)).toBe(original.documentJson)
  expect(durable.revision).toBe(3)
}, 20_000)

test.skipIf(!process.env.FUTUREOX_BACKEND_TEST_BINARY)('#3226 SQLite takeover delayed across a newer write lease cannot unlock the editor', async () => {
  const { request } = await testWorkspace()
  const doc = blank('Saved document')
  const first = crypto.randomUUID(), second = crypto.randomUUID()
  const observe = (id: string) => request('workspace.observe', {
    control: { messageType: 'subscribe', view_name: 'workspace', view_hash: '' },
    presence: { id, name: 'Local window', documentId: doc.id, pageId: doc.pages[0].id, view: [0, 0, 1], cursor: null, selection: [] },
  })
  const claim = (id: string) => request('workspace.claimWrite', { documentId: doc.id, id })
  expect(await request('workspace.commit', { document: doc, expectedRevision: null, mutationId: crypto.randomUUID() }))
    .toMatchObject({ status: 'ok', revision: 1 })
  expect(await observe(first)).toMatchObject({ writable: true })
  expect(await observe(second)).toMatchObject({ writable: false })

  // Only delay delivery to the second window. Both grants come from SQLite.
  let release!: () => void, granted!: () => void
  const delivery = new Promise<void>(resolve => { release = resolve })
  const received = new Promise<void>(resolve => { granted = resolve })
  cleanup.push(() => release())
  const bridge = {
    version: 1,
    live: {
      initial: async () => ({ status: 'ok', documentId: doc.id }),
      claimWrite: async () => {
        const result = await claim(second)
        granted()
        await delivery
        return result
      },
    },
    workspace: {
      open: (params: { id: string }) => request('workspace.open', params),
      commit: (params: Parameters<WorkspaceBridge['commit']>[0]) => request('workspace.commit', {
        document: JSON.parse(params.documentJson), expectedRevision: params.expectedRevision,
        mutationId: params.mutationId, sessionId: second,
      }),
    },
    writeRecovery: async () => ({ status: 'ok' }), clearRecovery: async () => ({ status: 'ok' }), setDirty: async () => {},
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  cleanup.push(() => editor.dispose())
  const session = new DesktopSession(bridge, editor, async () => 'cancel')
  cleanup.push(() => session.dispose())
  await session.start()
  expect(editor.state.doc.id).toBe(doc.id)
  session.noteWorkspaceLease(false)
  const pending = session.claimWorkspaceWrite()
  await received
  expect(await observe(second)).toMatchObject({ writable: true })
  expect(await claim(first)).toMatchObject({ writable: true })
  const newer = await observe(second)
  expect(newer.writable).toBe(false)
  session.noteWorkspaceLease(newer.writable)
  release()
  expect(await pending).toBe(false)
  expect(editor.readOnly).toBe(true)
  expect(await session.save()).toBe(false)
  expect(await session.reloadWorkspaceHead()).toBe(true)
  expect(editor.readOnly).toBe(true)
  expect(await session.claimWorkspaceWrite()).toBe(true)
  expect(editor.readOnly).toBe(false)
  editor.change('Rename', draft => { draft.name = 'After takeover' })
  expect(await session.save()).toBe(true)
  expect(await request('workspace.open', { id: doc.id })).toMatchObject({ name: 'After takeover', revision: 2 })
}, 20_000)

test.skipIf(!process.env.FUTUREOX_BACKEND_TEST_BINARY)('#3226 a second SQLite writer cannot supply an inactive FD save', async () => {
  const { request } = await testWorkspace()
  const original = blank('Disk file'), other = blank('Other tab')
  const workspace: WorkspaceBridge = {
    list: p => request('workspace.list', p), revisions: p => request('workspace.revisions', p),
    restore: p => request('workspace.restore', p), trash: p => request('workspace.trash', p),
    open: p => request('workspace.open', p),
    commit: p => request('workspace.commit', {
      document: JSON.parse(p.documentJson), expectedRevision: p.expectedRevision, mutationId: p.mutationId,
    }),
  }
  const writes: string[] = []
  const bridge = {
    workspace, version: 1, renderPolicy: { cpuOnly: true },
    openDocument: async () => ({ status: 'ok', documentJson: JSON.stringify(original), handle: 'disk', displayName: 'Design.fd' }),
    acceptDocument: async () => ({ status: 'ok' }),
    source: { save: async ({ documentJson }: { documentJson: string }) => {
      writes.push(documentJson)
      return { status: 'ok', displayName: 'Design.fd' }
    } },
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
    clearRecovery: async () => ({ status: 'ok' }), setDirty: async () => {},
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  cleanup.push(() => editor.dispose())
  const session = new DesktopSession(bridge, editor, async () => {
    const head = await request('workspace.open', { id: original.id })
    expect(head.document.name).toBe('Confirmed edit')
    const change = await request('workspace.commit', {
      document: { ...head.document, name: 'Later version' }, expectedRevision: head.revision, mutationId: crypto.randomUUID(),
    })
    expect(change).toMatchObject({ status: 'ok', revision: head.revision + 1 })
    return 'save'
  })
  cleanup.push(() => session.dispose())
  await session.start()
  expect(await session.open()).toBe(true)
  editor.change('Rename', doc => { doc.name = 'Confirmed edit' })
  expect(await request('workspace.commit', { document: other, expectedRevision: null, mutationId: crypto.randomUUID() }))
    .toMatchObject({ status: 'ok' })
  expect(await session.openWorkspace(other.id)).toBe(true)
  expect(await session.closeWorkspaceTab(original.id)).toBe(false)
  expect(writes).toHaveLength(0)
  expect(editor.state.doc.id).toBe(other.id)
  expect(session.workspaceSourceForTransfer(original.id)).toMatchObject({ handle: 'disk', dirty: true })
  expect(await workspace.open({ id: original.id })).toMatchObject({ status: 'ok', name: 'Later version' })
})
