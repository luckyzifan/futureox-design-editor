import { expect, test, vi } from 'vitest'
import React from 'react'
import { blank } from './model'
const mock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => mock.api }))
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
function find(tree: any, predicate: (v: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return
  if (predicate(tree)) return tree
  for (const child of [tree.props?.children].flat(Infinity)) { const match = find(child, predicate); if (match) return match }
}
function text(tree: any): string { return typeof tree === 'string' || typeof tree === 'number' ? String(tree) : [tree?.props?.children].flat(Infinity).map(v => v ? text(v) : '').join('') }
function fixture(unsaved = false, beforeLocalRestore?: () => () => boolean, selection?: string[]) {
  const doc = blank(), api = {
    route: 'local', list: vi.fn(async () => ({ entries: [{ revision: 2, createdAt: 2 }, { revision: 1, createdAt: 1 }], hasMore: false })),
    load: vi.fn(async (_id: string, revision: number) => ({ document: { ...doc, name: `Version ${revision}` }, revision })),
    restore: vi.fn(async () => ({ document: doc, revision: 3, adopted: false, restored: true })),
  }
  mock.api = api
  const slots: any[] = []; let cursor = 0
  const hooks = { useId() { return 'history-' + cursor++ }, useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (v: any) => slots[i] = v] }, useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial } }, useMemo(fn: any) { cursor++; return fn() }, useEffect() { cursor++ }, useLayoutEffect() { cursor++ }, useSyncExternalStore(_subscribe: any, snapshot: () => any) { cursor++; return snapshot() } }
  const onClose = vi.fn(), onLocalAdopt = vi.fn(async () => true)
  const render = () => { cursor = 0; const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, old = internals.H; internals.H = hooks; try { return DocumentHistoryDialog({ selection, documentId: doc.id, documentName: doc.name, unsaved, beforeLocalRestore, onClose, onLocalAdopt }) } finally { internals.H = old } }
  const button = (name: string) => find(render(), v => v.type === 'button' && (v.props['aria-label'] === name || text(v) === name))
  const ready = async () => { button('刷新').props.onClick(); await vi.waitFor(() => expect(button('恢复版本 1')).toBeDefined()) }
  return { doc, api, render, button, ready, onClose, onLocalAdopt }
}
test('shared history compares snapshots, confirms unsaved discard and passes the viewed CAS', async () => {
  const f = fixture(true); await f.ready()
  f.button('比较版本 2').props.onClick()
  await vi.waitFor(() => expect(text(f.render())).toContain('版本 1 → 2'))
  expect(text(f.render())).toContain('Version 1 → Version 2')
  f.button('恢复版本 1').props.onClick(); expect(f.api.restore).not.toHaveBeenCalled()
  f.button('保留修改，取消恢复').props.onClick(); expect(f.api.restore).not.toHaveBeenCalled()
  f.button('恢复版本 1').props.onClick(); f.button('丢弃修改并恢复').props.onClick()
  await vi.waitFor(() => expect(f.onClose).toHaveBeenCalledTimes(1))
  expect(f.api.restore).toHaveBeenCalledWith(f.doc.id, 1, 2)
})
test('restore failure remains visible and repeated clicks are locked synchronously', async () => {
  const f = fixture(); await f.ready()
  let reject!: (e: Error) => void
  f.api.restore.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail }))
  const click = f.button('恢复版本 1').props.onClick
  click(); click(); expect(f.api.restore).toHaveBeenCalledTimes(1)
  reject(new Error('Storage unavailable'))
  await vi.waitFor(() => expect(text(f.render())).toContain('Storage unavailable'))
  expect(f.onClose).not.toHaveBeenCalled(); expect(f.onLocalAdopt).not.toHaveBeenCalled()
})
test('new input during restore preserves current editor, pending input blocks writes', async () => {
  let current = true
  const f = fixture(false, () => () => current); await f.ready()
  f.api.restore.mockImplementation(async () => { current = false; return { document: f.doc, revision: 3, adopted: false, restored: true } })
  f.button('恢复版本 1').props.onClick()
  await vi.waitFor(() => expect(text(f.render())).toContain('当前画布已保留'))
  expect(f.onLocalAdopt).not.toHaveBeenCalled()
  const g = fixture(false, () => { throw new Error('Finish pending input') }); await g.ready()
  g.button('恢复版本 1').props.onClick()
  await vi.waitFor(() => expect(text(g.render())).toContain('Finish pending input'))
  expect(g.api.restore).not.toHaveBeenCalled()
})

test('desktop restore waits for completion before closing and keeps conflict errors visible (#2635)', async () => {
  const doc = blank()
  let resolveRestore!: (value: any) => void
  const session: any = { status: { error: undefined as string | undefined } }
  const api = {
    route: 'desktop',
    list: vi.fn(async () => ({ entries: [{ revision: 2, createdAt: 2 }, { revision: 1, createdAt: 1 }], hasMore: false })),
    load: vi.fn(async (_id: string, revision: number) => ({ document: doc, revision })),
    restore: vi.fn(() => new Promise(resolve => { resolveRestore = resolve })),
  }
  mock.api = api
  const slots: any[] = []; let cursor = 0
  const hooks = { useId() { return 'history-' + cursor++ }, useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (v: any) => slots[i] = v] }, useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial } }, useMemo(fn: any) { cursor++; return fn() }, useEffect() { cursor++ }, useLayoutEffect() { cursor++ }, useSyncExternalStore(_subscribe: any, snapshot: () => any) { cursor++; return snapshot() } }
  const onClose = vi.fn(), onLocalAdopt = vi.fn(async () => true)
  const render = () => { cursor = 0; const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, old = internals.H; internals.H = hooks; try { return DocumentHistoryDialog({ session, documentId: doc.id, documentName: doc.name, unsaved: true, onClose, onLocalAdopt }) } finally { internals.H = old } }
  const button = (name: string) => find(render(), v => v.type === 'button' && (v.props['aria-label'] === name || text(v) === name))
  button('刷新').props.onClick()
  await vi.waitFor(() => expect(button('恢复版本 1')).toBeDefined())

  // 1. While desktop restore is awaiting leave confirmation, dialog must NOT unmount early
  button('恢复版本 1').props.onClick()
  expect(api.restore).toHaveBeenCalledTimes(1)
  expect(onClose).not.toHaveBeenCalled()

  // User cancels the desktop leave confirmation -> returns false without error -> dialog stays open
  resolveRestore(false)
  await vi.waitFor(() => expect(button('刷新').props.disabled).toBe(false))
  expect(onClose).not.toHaveBeenCalled()

  // 2. WORKSPACE_CONFLICT returns false and sets session.status.error -> dialog stays open with error & Refresh button
  api.restore.mockImplementationOnce(async () => {
    session.status.error = '历史列表已过期，请刷新后再恢复；当前画布已保留'
    return false
  })
  button('恢复版本 1').props.onClick()
  await vi.waitFor(() => expect(text(render())).toContain('历史列表已过期，请刷新后再恢复'))
  expect(onClose).not.toHaveBeenCalled()
  expect(button('刷新')).toBeDefined()

  // 3. Only when restore succeeds does the dialog close
  session.status.error = undefined
  api.restore.mockImplementationOnce(async () => ({ restored: true, document: doc, revision: 3, adopted: true }))
  button('恢复版本 1').props.onClick()
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
})

test('#4450 version comparison reads revisions sequentially to avoid concurrent host transfer conflicts', async () => {
  const f = fixture(); await f.ready()
  let resolveFirst: (value: any) => void = () => {}
  let resolveSecond: (value: any) => void = () => {}
  const first = new Promise<any>(resolve => { resolveFirst = resolve })
  const second = new Promise<any>(resolve => { resolveSecond = resolve })
  let calls = 0
  Object.assign(f.api, { load: () => (++calls === 1 ? first : second) })
  f.button('对比所选版本').props.onClick()
  expect(calls).toBe(1)
  resolveFirst({ document: f.doc, revision: 1 })
  await vi.waitFor(() => expect(calls).toBe(2))
  resolveSecond({ document: { ...f.doc, name: 'Updated' }, revision: 2 })
  await vi.waitFor(() => expect(text(f.render())).toContain('版本 1 → 2'))
})

test('RevisionPreview defaults to first user-visible page instead of hidden Internal Only Canvas (#2635)', async () => {
  const base = blank('Imported Fig')
  const internalPage = { id: 'page-internal-0', name: 'Internal Only Canvas', children: [] }
  const firstUserPage = { id: 'page-user-1', name: 'Home', children: [] }
  const secondUserPage = { id: 'page-user-2', name: 'Settings', children: [] }
  const figSingleUserPage = {
    ...base,
    pages: [internalPage, firstUserPage],
    designSystem: {
      ...base.designSystem,
      sketchContainers: { figDocument: { source: 'figma' as const, internalPages: [internalPage.id] } },
    },
  }
  const figTwoUserPages = {
    ...figSingleUserPage,
    pages: [internalPage, firstUserPage, secondUserPage],
  }

  const renderPreviewFor = async (snapshotDoc: typeof figSingleUserPage) => {
    const api = {
      route: 'local',
      list: vi.fn(async () => ({ entries: [{ revision: 1, createdAt: 1 }], hasMore: false })),
      load: vi.fn(async () => ({ document: snapshotDoc, revision: 1 })),
      restore: vi.fn(async () => ({ document: snapshotDoc, revision: 2, adopted: false, restored: true })),
    }
    mock.api = api
    const slots: any[] = []; let cursor = 0
    const hooks = { useId() { return 'history-' + cursor++ }, useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (v: any) => slots[i] = v] }, useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial } }, useMemo(fn: any) { cursor++; return fn() }, useEffect() { cursor++ }, useLayoutEffect() { cursor++ }, useSyncExternalStore(_subscribe: any, snapshot: () => any) { cursor++; return snapshot() } }
    const render = () => { cursor = 0; const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, old = internals.H; internals.H = hooks; try { return DocumentHistoryDialog({ documentId: snapshotDoc.id, documentName: snapshotDoc.name, unsaved: false, onClose: vi.fn(), onLocalAdopt: vi.fn(async () => true) }) } finally { internals.H = old } }
    const button = (name: string) => find(render(), v => v.type === 'button' && (v.props['aria-label'] === name || text(v) === name))
    button('刷新').props.onClick()
    await vi.waitFor(() => expect(button('预览版本 1')).toBeDefined())
    button('预览版本 1').props.onClick()
    await vi.waitFor(() => expect(find(render(), v => typeof v.type === 'function' && v.type.name === 'RevisionPreview')).toBeDefined())
    const previewEl = find(render(), v => typeof v.type === 'function' && v.type.name === 'RevisionPreview')
    const previewSlots: any[] = []; let pCursor = 0
    const pHooks = { useState(initial: any) { const i = pCursor++; if (!(i in previewSlots)) previewSlots[i] = initial; return [previewSlots[i], (v: any) => previewSlots[i] = v] }, useRef(initial: any) { const i = pCursor++; return previewSlots[i] ??= { current: initial } }, useMemo(fn: any) { pCursor++; return fn() }, useEffect() { pCursor++ }, useLayoutEffect() { pCursor++ }, useSyncExternalStore(_subscribe: any, snapshot: () => any) { pCursor++; return snapshot() } }
    const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, old = internals.H
    internals.H = pHooks
    try { return previewEl.type(previewEl.props) } finally { internals.H = old }
  }

  const singleTree = await renderPreviewFor(figSingleUserPage)
  const singleSurface = find(singleTree, v => typeof v.type === 'function' && v.type.name === 'KernelSurface')
  expect(singleSurface.props.pageId).toBe(firstUserPage.id)
  // Single visible page must not show a page switcher button for Internal Only Canvas or redundant 1-page bar
  expect(find(singleTree, v => v.type === 'button' && text(v) === internalPage.name)).toBeUndefined()
  expect(find(singleTree, v => v.type === 'button' && text(v) === firstUserPage.name)).toBeUndefined()

  const multiTree = await renderPreviewFor(figTwoUserPages)
  const multiSurface = find(multiTree, v => typeof v.type === 'function' && v.type.name === 'KernelSurface')
  expect(multiSurface.props.pageId).toBe(firstUserPage.id)
  expect(find(multiTree, v => v.type === 'button' && text(v) === internalPage.name)).toBeUndefined()
  const homeBtn = find(multiTree, v => v.type === 'button' && text(v) === firstUserPage.name)
  const settingsBtn = find(multiTree, v => v.type === 'button' && text(v) === secondUserPage.name)
  expect(homeBtn.props['aria-pressed']).toBe(true)
  expect(settingsBtn.props['aria-pressed']).toBe(false)
})

test('selected layer comparison reads only projected rows and keeps missing revisions out of the editor', async () => {
  const f = fixture(false, undefined, ['layer'])
  const loadNodes = vi.fn(async (_id: string, revision: number) =>
    ({ layer: { id: 'layer', name: 'Card', width: revision * 100 } }) as Record<string, unknown> | null)
  Object.assign(f.api, { route: 'desktop', loadNodes })
  await f.ready()
  f.button('只对比所选图层属性').props.onClick()
  await vi.waitFor(() => expect(text(f.render())).toContain('100 → 200'))
  expect(loadNodes.mock.calls).toEqual([[f.doc.id, 1, ['layer']], [f.doc.id, 2, ['layer']]])
  expect(f.button('并排对比')).toBeUndefined()
  loadNodes.mockResolvedValueOnce(null)
  f.button('只对比所选图层属性').props.onClick()
  await vi.waitFor(() => expect(text(f.render())).toContain('未同时出现在两个版本中'))
  expect(f.api.load).not.toHaveBeenCalled()
  expect(f.onLocalAdopt).not.toHaveBeenCalled()
})
