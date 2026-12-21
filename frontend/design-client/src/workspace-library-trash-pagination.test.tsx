// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WorkspaceLibrary } from './WorkspaceLibrary'
import type { DesktopSession } from './desktop-session'
import type { WorkspaceDocument } from './desktop'

let root: Root
let host: HTMLElement

const active = (id: string, name: string, updatedAt: number): WorkspaceDocument => ({
  id, name, revision: 1, hash: 'h', updatedAt, deleted: false,
})
const trashed = (id: string, name: string, updatedAt: number): WorkspaceDocument => ({
  id, name, revision: 2, hash: 'h', updatedAt, deleted: true,
})

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const flush = async () => {
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
  await vi.waitFor(() => {
    if (!document.querySelector('.workspace-library')) throw new Error('library not mounted')
  })
}

function visibleButton(text: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes(text))
}

test('library trash supports cursor pages, confirmed permanent delete and empty trash', async () => {
  const activeFirst = active('doc-1', 'Active one', 3000)
  const activeSecond = active('doc-2', 'Active two', 2500)
  const trashFirst = trashed('trash-1', 'Trash one', 2200)
  const trashSecond = trashed('trash-2', 'Trash two', 2100)
  const listWorkspace = vi.fn(async (includeDeleted: boolean, limit: number, cursor?: { updatedAt: number; id: string }, deletedOnly?: boolean) => {
    expect(limit).toBe(50)
    if (deletedOnly || includeDeleted) {
      expect(includeDeleted).toBe(true)
      return cursor
        ? { status: 'ok' as const, documents: [trashSecond], hasMore: false }
        : { status: 'ok' as const, documents: [trashFirst], hasMore: true, nextBeforeUpdatedAt: 2200, nextBeforeId: 'trash-1' }
    }
    return cursor
      ? { status: 'ok' as const, documents: [activeSecond], hasMore: false }
      : { status: 'ok' as const, documents: [activeFirst], hasMore: true, nextBeforeUpdatedAt: 3000, nextBeforeId: 'doc-1' }
  })
  const purgeWorkspaceFile = vi.fn(async (document: WorkspaceDocument) => ({ status: 'ok' as const, ...document }))
  const emptyWorkspaceTrash = vi.fn(async () => ({ purged: 1, reclaimedBytes: 4096 }))
  const session = {
    activeDocumentId: 'other',
    status: { error: '' },
    listWorkspace,
    listRevisions: vi.fn(async () => ({ status: 'ok' as const, revisions: [], hasMore: false })),
    openWorkspace: vi.fn(async () => false),
    trashWorkspace: vi.fn(async () => ({ status: 'cancelled' as const })),
    restoreWorkspace: vi.fn(async () => false),
    purgeWorkspaceFile,
    emptyWorkspaceTrash,
  } as unknown as DesktopSession
  await act(async () => { root.render(<WorkspaceLibrary session={session} onClose={() => {}} />) })
  await flush()
  expect(document.body.textContent).toContain('Active one')
  expect(listWorkspace).toHaveBeenLastCalledWith(false, 50, undefined, false)
  await act(async () => { visibleButton('加载更多')!.click() })
  await flush()
  expect(document.body.textContent).toContain('Active two')
  expect(listWorkspace).toHaveBeenLastCalledWith(false, 50, { updatedAt: 3000, id: 'doc-1' }, false)
  await act(async () => { visibleButton('回收站')!.click() })
  await flush()
  expect(document.body.textContent).toContain('Trash one')
  expect(listWorkspace).toHaveBeenLastCalledWith(true, 50, undefined, true)
  expect(visibleButton('清空回收站')).toBeDefined()
  await act(async () => { visibleButton('加载更多')!.click() })
  await flush()
  expect(document.body.textContent).toContain('Trash two')
  expect(listWorkspace).toHaveBeenLastCalledWith(true, 50, { updatedAt: 2200, id: 'trash-1' }, true)
  await act(async () => { visibleButton('永久删除')!.click() })
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
  expect(purgeWorkspaceFile).not.toHaveBeenCalled()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="library-confirm-purge"]')!.click() })
  await flush()
  expect(purgeWorkspaceFile).toHaveBeenCalledWith(trashFirst)
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  await act(async () => { visibleButton('清空回收站')!.click() })
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
  expect(emptyWorkspaceTrash).not.toHaveBeenCalled()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="library-confirm-purge"]')!.click() })
  await flush()
  expect(emptyWorkspaceTrash).toHaveBeenCalledOnce()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})
