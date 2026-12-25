import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
import { LocalHome } from './LocalHome'
import type { HomeEntry, HomeListCursor, HomeListPage, HomeSource } from './local-home-source'
import { loadHomeOrganization, saveHomeOrganization, toggleHomeStar, createHomeFolder, moveHomeEntries } from './home-organization'
import { createLocalHomeMetaStore, localHomeMetaStorageKey } from './local-home-meta'
import { WorkspaceRootControls } from './WorkspaceRootControls'
import { interfacePreference } from './interface-preference'

let dom: any, root: Root, mount: HTMLElement

beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'StorageEvent', 'localStorage'])
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  localStorage.clear()
  const { createRoot } = await import('react-dom/client')
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  localStorage.clear()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

const flush = async () => { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }) }
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(text))!
const names = () => [...document.querySelectorAll('.local-home-file strong')].map(node => node.textContent)

function pager(rows: HomeEntry[]) {
  return vi.fn(async (request: { limit: number; cursor?: HomeListCursor }): Promise<HomeListPage> => {
    const start = request.cursor ? rows.findIndex(row => row.id === request.cursor!.id) + 1 : 0
    const page = rows.slice(start, start + request.limit)
    const hasMore = start + request.limit < rows.length
    const last = page.at(-1)
    return { entries: page, hasMore, ...(hasMore && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) }
  })
}

function makeEntries(count: number, prefix = 'doc', deleted = false): HomeEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`, name: index === 59 ? 'A deep design' : `Design ${String(index).padStart(2, '0')}`,
    revision: 1, updatedAt: 10_000 - index, deleted,
  }))
}

function sourceList(rows: HomeEntry[]): HomeSource {
  return { kind: 'web-local', list: vi.fn(async () => rows), open: vi.fn(async () => true), openInNewTab: vi.fn(async () => true), ops: { rename: vi.fn(async () => true), duplicate: vi.fn(async () => true), trash: vi.fn(async () => true), restore: vi.fn(async () => true) } }
}

async function renderHome(source: HomeSource, workspaceId?: string | null) {
  await act(async () => {
    root.render(<LocalHome source={source} ready workspaceId={workspaceId} currentName="Current" onResume={() => {}} onNew={async () => true} onOpenFile={async () => 'pending'} onSettings={() => {}} />)
    await Promise.resolve()
  })
  await flush()
}

function fillSearch(value: string) {
  const input = document.querySelector<HTMLInputElement>('[aria-label="搜索最近设计"]')!
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

test('#6008 home organization and metadata storage keys are workspace-scoped and fail closed without a scope', () => {
  const storage = new Map<string, string>()
  const memory = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } }
  const org = toggleHomeStar(createHomeFolder({ folders: [], membership: {}, starred: [] }, 'Client', 'f1'), 'a')
  expect(saveHomeOrganization(memory, moveHomeEntries(org, ['a'], 'f1'), 'workspace-a')).toBe(true)
  expect(loadHomeOrganization(memory, 'workspace-a').folders).toEqual([{ id: 'f1', name: 'Client' }])
  expect(loadHomeOrganization(memory, 'workspace-b')).toEqual({ folders: [], membership: {}, starred: [] })
  expect(storage.has('futureox.home.organization.v1')).toBe(false)
  expect([...storage.keys()].every(key => key.includes('workspace-a'))).toBe(true)
  expect(saveHomeOrganization(memory, org, null)).toBe(false)
  expect(saveHomeOrganization(memory, org, '../escape')).toBe(false)
  const meta = createLocalHomeMetaStore(() => memory, 'workspace-a')
  meta.setEntryFormat('a', 'fig')
  expect(localHomeMetaStorageKey('workspace-a')).toContain('workspace-a')
  expect(meta.getSnapshot().formats.a).toBe('fig')
  meta.setScope('workspace-b')
  expect(meta.getSnapshot().formats).toEqual({})
  expect(localHomeMetaStorageKey(null)).toBeUndefined()
})

test('#6008 LocalHome folders are isolated per workspace and never touch the legacy global key', async () => {
  await renderHome(sourceList([{ id: 'a', name: 'Alpha', revision: 1, updatedAt: 1, deleted: false }]), 'workspace-a')
  await act(async () => button('项目 / 文件夹').click())
  await act(async () => button('新建文件夹').click())
  const input = document.querySelector<HTMLInputElement>('[aria-label="文件夹名称"]')!
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Workspace A Folder')
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(loadHomeOrganization(localStorage, 'workspace-a').folders.map(folder => folder.name)).toEqual(['Workspace A Folder'])
  expect(localStorage.getItem('futureox.home.organization.v1')).toBeNull()
  await act(async () => root.unmount())
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
  await renderHome(sourceList([{ id: 'b', name: 'Beta', revision: 1, updatedAt: 1, deleted: false }]), 'workspace-b')
  await act(async () => button('项目 / 文件夹').click())
  expect(document.querySelector('.local-home-folders')?.textContent).toContain('还没有文件夹')
  expect(loadHomeOrganization(localStorage, 'workspace-a').folders).toHaveLength(1)
})

test('#6008 stale folder undo is cleared by the next unrelated notice', async () => {
  const source = sourceList([{ id: 'a', name: 'Alpha', revision: 1, updatedAt: 1, deleted: false }])
  await renderHome(source, 'workspace-a')
  await act(async () => button('项目 / 文件夹').click())
  await act(async () => button('新建文件夹').click())
  const input = document.querySelector<HTMLInputElement>('[aria-label="文件夹名称"]')!
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'TempFolder')
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="删除文件夹 · TempFolder"]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-folder-delete"]')!.click())
  expect(document.querySelector('[data-home-command="undo-folder-delete"]')).not.toBeNull()
  await act(async () => button('最近').click())
  await act(async () => document.querySelector<HTMLButtonElement>('.local-home-entry-menu')!.click())
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === '在新标签页中打开')!.click())
  await flush()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('已在新标签页中打开')
  expect(document.querySelector('[data-home-command="undo-folder-delete"]')).toBeNull()
})

test('#6008 search, starred, project folders and name sort cover entries beyond the first 48', async () => {
  const rows = makeEntries(60)
  saveHomeOrganization(localStorage, moveHomeEntries(toggleHomeStar(createHomeFolder({ folders: [], membership: {}, starred: [] }, 'Deep', 'f1'), 'doc-59'), ['doc-59'], 'f1'), 'workspace-a')
  const source = { ...sourceList(rows), listPage: pager(rows) }
  await renderHome(source, 'workspace-a')
  await act(async () => fillSearch('deep'))
  await flush()
  expect(names()).toEqual(['A deep design'])
  await act(async () => fillSearch(''))
  await act(async () => button('星标').click())
  await flush()
  expect(names()).toEqual(['A deep design'])
  await act(async () => button('项目 / 文件夹').click())
  await flush()
  expect(document.querySelector('.local-home-folder-meta small')?.textContent).toBe('1 个设计')
  await act(async () => button('最近').click())
  await act(async () => button('名称').click())
  await flush()
  expect(names()[0]).toBe('A deep design')
})

test('#6008 an operation after loading page 2 keeps the loaded pages instead of resetting to 48', async () => {
  const rows = makeEntries(60)
  const rename = vi.fn(async () => true)
  const source = { ...sourceList(rows), listPage: pager(rows), ops: { ...sourceList(rows).ops, rename } }
  await renderHome(source, 'workspace-a')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-load-more"]')!.click())
  await flush()
  expect(document.querySelector('[data-testid="home-load-more"]')).toBeNull()
  const entry = [...document.querySelectorAll('.local-home-entry')].find(node => node.textContent?.includes('Design 00'))!
  await act(async () => { entry.querySelector<HTMLButtonElement>('.local-home-entry-menu')!.click() })
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === '重命名')!.click())
  const input = document.querySelector<HTMLInputElement>('[aria-label="设计名称"]')!
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Design 00 renamed')
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  await flush()
  expect(rename).toHaveBeenCalledWith('doc-0', 'Design 00 renamed')
  expect(document.querySelector('[data-testid="home-load-more"]')).toBeNull()
})

test('#6008 emptying a paginated trash cleans organization metadata for every deleted page', async () => {
  const deleted = makeEntries(60, 'trash', true)
  let live = [...deleted]
  const listDeletedPage = vi.fn(async (request: { limit: number; cursor?: HomeListCursor }): Promise<HomeListPage> => {
    const start = request.cursor ? live.findIndex(row => row.id === request.cursor!.id) + 1 : 0
    const page = live.slice(start, start + request.limit)
    const hasMore = start + request.limit < live.length
    const last = page.at(-1)
    return { entries: page, hasMore, ...(hasMore && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) }
  })
  saveHomeOrganization(localStorage, moveHomeEntries(toggleHomeStar(createHomeFolder({ folders: [], membership: {}, starred: [] }, 'Deep', 'f1'), 'trash-59'), ['trash-59'], 'f1'), 'workspace-a')
  const source: HomeSource = {
    ...sourceList([]),
    listDeletedPage,
    ops: { trash: vi.fn(async () => true), restore: vi.fn(async () => true), emptyTrash: vi.fn(async () => { live = []; return { purged: 60, reclaimedBytes: 0 } }) },
  }
  await renderHome(source, 'workspace-a')
  await act(async () => button('回收站').click())
  await flush()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-purge"]')!.click())
  await flush()
  const organization = loadHomeOrganization(localStorage, 'workspace-a')
  expect(organization.membership).toEqual({})
  expect(organization.starred).toEqual([])
})

test('#6008 workspace switch failures render an inline alert inside the settings control', async () => {
  const bridge = {
    status: vi.fn(async () => ({ status: 'ok' as const, displayName: 'Project', isDefault: false, canSwitch: true })),
    select: vi.fn(), useDefault: vi.fn(), activate: vi.fn(),
  }
  await act(async () => {
    root.render(<WorkspaceRootControls bridge={bridge as never} busy={false} onChoose={async () => '无法读写工作区，请检查目录权限。原工作区与设计已保留。'} />)
    await Promise.resolve()
  })
  await flush()
  await act(async () => button('切换本地工作区').click())
  await flush()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('无法读写工作区，请检查目录权限。原工作区与设计已保留。')
})
