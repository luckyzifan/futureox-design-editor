// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'
import { interfacePreference } from './interface-preference'
import { clearAiCheckpoints, recordAiTurnCheckpoint } from './design-ai/ai-checkpoints'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: ({ document, pageId }: { document: DesignDocument; pageId: string }) =>
    <div data-testid="history-kernel-surface" data-page-id={pageId} data-document={document.name} />,
}))

import { DocumentHistoryDialog } from './DocumentHistoryDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const
const sessions: DesktopSession[] = []

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  clearAiCheckpoints()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  sessions.splice(0).forEach(s => s.dispose())
  clearAiCheckpoints()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function createSessionFixture() {
  const initial = blank('History Lock Doc')
  const r1Rect = node('rectangle', 10, 10, 100, 60)
  initial.nodes = { [r1Rect.id]: r1Rect }
  initial.pages[0].children = [r1Rect.id]

  const rows = new Map<string, WorkspaceOpened>()
  const revisions = new Map<string, WorkspaceOpened[]>()
  const mutations: string[] = []

  const recordRow = (doc: DesignDocument, revision: number, name = doc.name): WorkspaceOpened => {
    const documentJson = JSON.stringify(doc)
    const row: WorkspaceOpened = {
      id: doc.id,
      name,
      revision,
      hash: `hash-${revision}`,
      updatedAt: revision * 1000,
      deleted: false,
      documentJson,
    }
    rows.set(doc.id, row)
    revisions.set(doc.id, [row, ...(revisions.get(doc.id) ?? []).filter(entry => entry.revision !== revision)])
    return row
  }

  const commit = vi.fn(async (request: { documentJson: string; expectedRevision: number | null }) => {
    mutations.push('commit')
    const doc = JSON.parse(request.documentJson) as DesignDocument
    const prior = rows.get(doc.id)
    if ((prior?.revision ?? null) !== request.expectedRevision)
      return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision changed' }
    return { ...ok, ...recordRow(doc, (prior?.revision ?? 0) + 1) }
  })
  const restore = vi.fn(async (request: { id: string; revision: number; expectedRevision: number }) => {
    mutations.push('restore')
    const row = rows.get(request.id)
    const target = revisions.get(request.id)?.find(entry => entry.revision === request.revision)
    if (!row || !target) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    const doc = JSON.parse(target.documentJson) as DesignDocument
    return { ...ok, ...recordRow(doc, Math.max(row.revision, request.expectedRevision) + 1) }
  })
  const labelRevision = vi.fn(async (request: { id: string; revision: number; title: string; note?: string }) => {
    mutations.push('labelRevision')
    return { ...ok, id: request.id, revision: request.revision, milestoneTitle: request.title, milestoneNote: request.note, isMilestone: true }
  })
  const createMilestone = vi.fn(async (request: { documentJson: string; expectedRevision: number | null; title: string }) => {
    mutations.push('createMilestone')
    const doc = JSON.parse(request.documentJson) as DesignDocument
    const prior = rows.get(doc.id)
    return { ...ok, ...recordRow(doc, (prior?.revision ?? 0) + 1, doc.name), milestoneTitle: request.title, isMilestone: true }
  })
  const duplicateRevision = vi.fn(async (request: { sourceId: string; revision: number; newId: string; newName: string }) => {
    mutations.push('duplicateRevision')
    const target = revisions.get(request.sourceId)?.find(entry => entry.revision === request.revision)
    const doc = target ? JSON.parse(target.documentJson) as DesignDocument : blank(request.newName)
    return { ...ok, ...recordRow({ ...doc, id: request.newId, name: request.newName }, 1, request.newName) }
  })

  const store = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()] })),
    open: vi.fn(async ({ id, revision }: { id: string; revision?: number }) => {
      const row = rows.get(id)
      if (!row) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      if (revision !== undefined) {
        const found = revisions.get(id)?.find(entry => entry.revision === revision)
        return found ? { ...ok, ...found } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing rev' }
      }
      return { ...ok, ...row }
    }),
    commit,
    trash: vi.fn(async () => cancelled),
    revisions: vi.fn(async ({ id }: { id: string }) => ({ ...ok, revisions: revisions.get(id) ?? [], hasMore: false })),
    restore,
    labelRevision,
    createMilestone,
    duplicateRevision,
  } as unknown as WorkspaceBridge

  const claimWrite = vi.fn(async () => ({ ...ok, writable: true }))
  const bridge = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    workspace: store,
    live: { initial: vi.fn(async () => ({ ...ok, canOpenWindow: true })), claimWrite },
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    acceptDocument: vi.fn(async () => ok),
    openDocument: vi.fn(async () => cancelled),
    saveDocument: vi.fn(async () => cancelled),
  } as unknown as DesktopBridge

  const editor = new Editor(initial)
  const confirm = vi.fn(async () => 'discard' as const)
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)

  const seedTwoRevisions = async () => {
    await session.start()
    expect(await session.save()).toBe(true)
    editor.change('Add second rect', draft => {
      const r2 = node('rectangle', 140, 10, 80, 60)
      draft.nodes[r2.id] = r2
      draft.pages[0].children.push(r2.id)
    })
    expect(await session.save()).toBe(true)
    mutations.length = 0
  }

  return { editor, session, store, rows, revisions, recordRow, mutations, confirm, claimWrite, seedTwoRevisions }
}

function buttonByLabel(label: string) {
  return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

function buttonByText(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
}

describe('#6598 DesktopSession history operations enforce Figma Dev Mode & workspace-observer locks', () => {
  test('Figma Dev Mode blocks all history mutations and automation writes without corrupting fileReadonly or workspaceWriteBlocked', async () => {
    const f = createSessionFixture()
    await f.seedTwoRevisions()
    const id = f.editor.state.doc.id
    expect(Object.keys(f.editor.state.doc.nodes)).toHaveLength(2)

    f.editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    expect(f.editor.readOnly).toBe(true)
    expect(f.session.isReadOnlyDocument(id)).toBe(true)
    expect(f.editor.change('Blocked edit', draft => { draft.name = 'Nope' })?.status).toBe('rejected')

    expect(await f.session.restoreWorkspace(id, 1, 2)).toBe(false)
    await expect(f.session.labelWorkspaceRevision(id, 1, 'Dev Label')).rejects.toThrow(/只读|锁定/)
    await expect(f.session.createWorkspaceMilestone(f.editor.state.doc, 2, 'Dev Milestone')).rejects.toThrow(/只读|锁定/)
    await expect(f.session.duplicateWorkspaceRevision(id, 1, 'Dev Copy')).rejects.toThrow(/只读|锁定/)

    const guard = { documentId: id, session: f.editor.sessionGeneration, expectedRevision: f.editor.state.version }
    await expect(
      f.session.automationWorkspace('workspace.restore', { id, revision: 1, expectedStorageRevision: 2, mutationId: 'auto-dev-restore' }, guard, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'EDITOR_READ_ONLY' })
    await expect(
      f.session.automationWorkspace('workspace.save', { expectedStorageRevision: 2, mutationId: 'auto-dev-save' }, guard, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'EDITOR_READ_ONLY' })

    expect(f.mutations).toEqual([])
    expect(Object.keys(f.editor.state.doc.nodes)).toHaveLength(2)
    expect(f.session.status.fileReadonly).toBe(false)
    expect(f.session.status.workspaceObserver).toBe(false)

    // Exiting Dev Mode immediately restores normal editing, saving, and history operations.
    f.editor.setMutationRestriction(undefined, 'figma-dev')
    expect(f.editor.readOnly).toBe(false)
    expect(f.session.isReadOnlyDocument(id)).toBe(false)
    expect(f.editor.change('Allowed after dev mode', draft => { draft.name = 'Writable Again' })?.status).toBe('committed')
    expect(await f.session.save()).toBe(true)
    expect(await f.session.labelWorkspaceRevision(id, 1, 'Now Writable')).toMatchObject({ revision: 1, milestoneTitle: 'Now Writable' })
  })

  test('workspace-observer blocks all history mutations and never strips the observer lock across refresh, reload, or clearHistoryConflict', async () => {
    const f = createSessionFixture()
    await f.seedTwoRevisions()
    const id = f.editor.state.doc.id

    f.session.noteWorkspaceLease(false)
    expect(f.session.status.workspaceObserver).toBe(true)
    expect(f.editor.readOnly).toBe(true)
    expect(f.session.isReadOnlyDocument(id)).toBe(true)
    expect(await f.session.save()).toBe(false)

    // All 4 history mutations and automation writes must fail closed with zero SQLite mutations.
    await expect(f.session.labelWorkspaceRevision(id, 1, 'Observer Label')).rejects.toThrow(/只读|锁定/)
    await expect(f.session.createWorkspaceMilestone(f.editor.state.doc, 2, 'Observer Milestone')).rejects.toThrow(/只读|锁定/)
    await expect(f.session.duplicateWorkspaceRevision(id, 1, 'Observer Copy')).rejects.toThrow(/只读|锁定/)
    expect(await f.session.restoreWorkspace(id, 1, 2)).toBe(false)

    const guard = { documentId: id, session: f.editor.sessionGeneration, expectedRevision: f.editor.state.version }
    await expect(
      f.session.automationWorkspace('workspace.restore', { id, revision: 1, expectedStorageRevision: 2, mutationId: 'auto-obs-restore' }, guard, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'WORKSPACE_LOCKED' })

    expect(f.mutations).toEqual([])
    expect(f.session.status.workspaceObserver).toBe(true)
    expect(f.editor.readOnly).toBe(true)

    // Clearing history conflict never clears observer write block.
    f.session.clearHistoryConflict()
    expect(f.session.status.workspaceObserver).toBe(true)
    expect(f.editor.readOnly).toBe(true)
    expect(await f.session.save()).toBe(false)

    // Remote head refresh and explicit reload on the same document MUST preserve workspace-observer lock.
    const rev3Doc = { ...f.editor.state.doc, name: 'Writer Rev 3' }
    f.recordRow(rev3Doc, 3)
    expect(await f.session.refreshLocalHead(id, 3)).toBe(true)
    expect(f.editor.state.doc.name).toBe('Writer Rev 3')
    expect(f.session.status.workspaceObserver).toBe(true)
    expect(f.editor.readOnly).toBe(true)
    expect(await f.session.save()).toBe(false)

    expect(await f.session.reloadWorkspaceHead()).toBe(true)
    expect(f.session.status.workspaceObserver).toBe(true)
    expect(f.editor.readOnly).toBe(true)
    expect(await f.session.restoreWorkspace(id, 1, 3)).toBe(false)
    expect(f.mutations).toEqual([])

    // Only explicit lease takeover unlocks editing and history writes.
    expect(await f.session.claimWorkspaceWrite()).toBe(true)
    expect(f.session.status.workspaceObserver).toBe(false)
    expect(f.editor.readOnly).toBe(false)
    expect(await f.session.restoreWorkspace(id, 1, 3)).toMatchObject({ revision: 4 })
  })

  test('TOCTOU guard: losing write lease while restore confirmation dialog is open blocks restore before writing SQLite', async () => {
    const f = createSessionFixture()
    await f.seedTwoRevisions()
    const id = f.editor.state.doc.id
    f.editor.change('Dirty edit', draft => { draft.name = 'Dirty before lease loss' })
    f.confirm.mockImplementationOnce(async () => {
      f.session.noteWorkspaceLease(false)
      return 'discard'
    })
    expect(await f.session.restoreWorkspace(id, 1, 2)).toBe(false)
    expect(f.mutations).toEqual([])
    expect(f.session.status.workspaceObserver).toBe(true)
    expect(f.editor.readOnly).toBe(true)
  })
})

describe('#6598 DocumentHistoryDialog enforces read-only UI for workspaceObserver, Figma Dev Mode, and non-desktop readOnly', () => {
  test('disables all history mutations when session.status.workspaceObserver is true without explicit readOnly prop', async () => {
    const f = createSessionFixture()
    await f.seedTwoRevisions()
    f.session.noteWorkspaceLease(false)
    const doc = f.editor.state.doc

    await act(async () => {
      root!.render(
        <DocumentHistoryDialog
          session={f.session}
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          initialCreateMilestone
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    await vi.waitFor(() => expect(buttonByLabel('恢复版本 1')).not.toBeNull())

    expect(host!.querySelector('[data-history-readonly="true"]')).not.toBeNull()
    expect(host!.querySelector('form[aria-label="创建命名版本"]')).toBeNull()
    expect(buttonByText(host!, '创建版本…')!.disabled).toBe(true)
    expect(buttonByLabel('编辑版本 2 备注')!.disabled).toBe(true)
    expect(buttonByLabel('编辑版本 1 备注')!.disabled).toBe(true)
    expect(buttonByLabel('从版本 2 另存为新设计')!.disabled).toBe(true)
    expect(buttonByLabel('从版本 1 另存为新设计')!.disabled).toBe(true)
    expect(buttonByLabel('恢复版本 1')!.disabled).toBe(true)
    expect(buttonByLabel('预览版本 1')!.disabled).toBe(false)
    expect(f.mutations).toEqual([])
  })

  test('enters read-only mode when session editor is in Figma Dev Mode even without explicit readOnly prop', async () => {
    const f = createSessionFixture()
    await f.seedTwoRevisions()
    f.editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    const doc = f.editor.state.doc

    await act(async () => {
      root!.render(
        <DocumentHistoryDialog
          session={f.session}
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    await vi.waitFor(() => expect(buttonByLabel('恢复版本 1')).not.toBeNull())

    expect(host!.querySelector('[data-history-readonly="true"]')).not.toBeNull()
    expect(buttonByText(host!, '创建版本…')!.disabled).toBe(true)
    expect(buttonByLabel('编辑版本 1 备注')!.disabled).toBe(true)
    expect(buttonByLabel('从版本 1 另存为新设计')!.disabled).toBe(true)
    expect(buttonByLabel('恢复版本 1')!.disabled).toBe(true)
  })

  test('honors readOnly={true} on local (non-desktop) route and closes active inline forms when readOnly flips true', async () => {
    const f = createSessionFixture()
    await f.seedTwoRevisions()
    const doc = f.editor.state.doc
    recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 'session-dev-local',
      turnId: 'turn-1',
      prompt: 'Dev mode AI checkpoint',
      changes: [],
      before: JSON.parse(JSON.stringify(doc)),
      snapshot: JSON.parse(JSON.stringify(doc)),
    })

    const onRollbackAiCheckpoint = vi.fn(() => ({ ok: true }))
    // Non-desktop (local) route with readOnly={true} must still enforce read-only UI.
    await act(async () => {
      root!.render(
        <DocumentHistoryDialog
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          readOnly
          initialCreateMilestone
          onRollbackAiCheckpoint={onRollbackAiCheckpoint}
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    await vi.waitFor(() => expect(host!.querySelector('[data-history-readonly="true"]')).not.toBeNull())
    expect(host!.querySelector('form[aria-label="创建命名版本"]')).toBeNull()
    expect(buttonByText(host!, '创建版本…')!.disabled).toBe(true)
    const rollbackBtn = document.querySelector<HTMLButtonElement>('[data-checkpoint-rollback-btn]')
    expect(rollbackBtn).not.toBeNull()
    expect(rollbackBtn!.disabled).toBe(true)
    await act(async () => { rollbackBtn!.click() })
    expect(onRollbackAiCheckpoint).not.toHaveBeenCalled()

    // Dynamic lock transition closes an already-open inline form.
    await act(async () => {
      root!.render(
        <DocumentHistoryDialog
          session={f.session}
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          readOnly={false}
          initialCreateMilestone
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    await vi.waitFor(() => expect(host!.querySelector('form[aria-label="创建命名版本"]')).not.toBeNull())
    await act(async () => {
      root!.render(
        <DocumentHistoryDialog
          session={f.session}
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          readOnly
          initialCreateMilestone
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    expect(host!.querySelector('form[aria-label="创建命名版本"]')).toBeNull()
    expect(host!.querySelector('[data-history-readonly="true"]')).not.toBeNull()
  })

  test('App.tsx wires readOnly prop from figmaDev, workspaceObserver, fileReadonly, and editor.readOnly into DocumentHistoryDialog', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8')
    const match = source.match(/<DocumentHistoryDialog[\s\S]{0,2500}?\/>/)
    expect(match).not.toBeNull()
    expect(match![0]).toMatch(/readOnly=\{[^}]*figmaDev[^}]*workspaceObserver[^}]*fileReadonly[^}]*editor\.readOnly[^}]*\}/)
  })
})
