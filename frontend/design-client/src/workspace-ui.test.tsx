// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { MultiStylePanel } from './MultiStylePanel'
import { describe, expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { layerSelection } from './layer-selection'
import { commonValue, selectionMetric } from './selection-properties'
import { MixedNumberField } from './MixedNumberField'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { blank, node, paint } from './model'
import { Editor } from './engine'
import React from 'react'
import { Layers } from './Layers'
import { WorkspaceLibrary } from './WorkspaceLibrary'
import type { DesktopSession } from './desktop-session'

const browserBootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  return dom
})
browserBootstrap.window.close()
vi.unstubAllGlobals()

function find(tree: any, predicate: (value: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return
  if (predicate(tree)) return tree
  for (const child of [tree.props?.children].flat(Infinity)) { const match = find(child, predicate); if (match) return match }
}
function textContent(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (!React.isValidElement<{ children?: React.ReactNode }>(tree)) return ''
  return React.Children.toArray(tree.props.children).map(textContent).join('')
}
function fixture() {
  const doc = blank(), a = node('rectangle', 10, 20, 100, 80), b = node('rectangle', 150, 20, 240, 120)
  a.fills = [paint('#ff0000')]; b.fills = [paint('#0000ff')]
  doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc); editor.select([a.id, b.id])
  const panel = () => <MultiSelectionInspector editor={editor} nodes={editor.state.selection.map((id) => editor.state.doc.nodes[id])} />
  return { editor, ids: [a.id, b.id], panel }
}
async function mountStylePanel(editor: Editor, nodes: Parameters<typeof MultiStylePanel>[0]['nodes']) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'localStorage']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  const mount = document.getElementById('root')!, root = createRoot(mount)
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><MultiStylePanel editor={editor} nodes={nodes} field="fills" /></PendingEditContext.Provider>))
  return {
    field: mount.querySelector<HTMLInputElement>('input[aria-label="填充 1 颜色"]')!,
    async enter(field: HTMLInputElement, value: string) {
      await act(async () => { field.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) })
      await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    },
    async close() { await act(async () => root.unmount()); dom.window.close(); vi.unstubAllGlobals() },
  }
}

let nextHarnessId = 0
function componentHarness() {
  const slots: any[] = []; let cursor = 0
  const instanceId = ++nextHarnessId
  const hooks = {
    useState(initial: any) { const at = cursor++; if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial; return [slots[at], (value: any) => { slots[at] = typeof value === 'function' ? value(slots[at]) : value }] },
    useRef(initial: any) { const at = cursor++; return slots[at] ??= { current: initial } },
    useId() { const at = cursor++; if (!(at in slots)) slots[at] = `test-${instanceId}-${at}`; return slots[at] },
    useEffect() { cursor++ },
    useLayoutEffect() { cursor++ },
    useCallback(fn: () => any) { cursor++; return fn },
    useMemo(fn: () => any) { cursor++; return fn() },
    useSyncExternalStore(_subscribe: any, snapshot: () => any) { cursor++; return snapshot() },
  }
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  return { render(fn: () => any) { cursor = 0; const old = internals.H; internals.H = hooks; try { return fn() } finally { internals.H = old } } }
}

test('#4827 trashed documents do not expose the history restore bypass', async () => {
  const { dom } = installCanvasGestureDom()
  interfacePreference.set({ locale: 'zh-CN' })
  const trashed = { id: 'deleted-document', name: '已删设计', revision: 2, hash: 'hash', updatedAt: 1, deleted: true }
  const listWorkspace = vi.fn(async (_includeDeleted: boolean, _limit: number, _cursor: unknown, deletedOnly: boolean) =>
    ({ status: 'ok', documents: deletedOnly ? [trashed] : [], hasMore: false }))
  const session = {
    activeDocumentId: 'other', status: { error: '' }, listWorkspace,
    listRevisions: vi.fn(async () => ({ status: 'ok', revisions: [trashed], hasMore: false })),
  } as unknown as DesktopSession
  const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
  const buttonByText = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
  try {
    await act(async () => root.render(<WorkspaceLibrary session={session} onClose={() => {}} />))
    expect(buttonByText('回收站')).toBeDefined()
    expect(listWorkspace).toHaveBeenLastCalledWith(false, 50, undefined, false)
    await act(async () => { buttonByText('回收站')?.click() })
    await vi.waitFor(() => expect(buttonByText('恢复')).toBeDefined())
    expect(document.body.textContent).toContain(trashed.name)
    expect(listWorkspace).toHaveBeenLastCalledWith(true, 50, undefined, true)
    expect(buttonByText('历史版本')).toBeUndefined()
    expect(session.listRevisions).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount()); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals()
  }
})

test('document history loads older pages without hiding the current versions', async () => {
  const current = { id: 'local-document', name: '历史设计', revision: 1002, hash: 'hash', updatedAt: 1, deleted: false }
  const revision = (number: number) => ({ ...current, revision: number })
  const session = {
    listWorkspace: vi.fn(async () => ({ status: 'ok', documents: [current] })),
    listRevisions: vi.fn(async (_id: string, before?: number) => before === undefined
      ? { status: 'ok', revisions: [revision(1002), revision(1001)], hasMore: true, nextBeforeRevision: 1001 }
      : { status: 'ok', revisions: [revision(1000)], hasMore: false }),
  } as unknown as DesktopSession
  const harness = componentHarness(), render = () => harness.render(() => WorkspaceLibrary({ session, onClose() {} }))
  const button = (name: string) => find(render(), value => value.type === 'button' && textContent(value) === name)
  const headingId = find(render(), value => value.props?.role === 'dialog').props['aria-labelledby']
  expect(find(render(), value => value.type === 'h2').props.id).toBe(headingId)
  button('刷新').props.onClick()
  await vi.waitFor(() => expect(button('历史版本')).toBeDefined())
  button('历史版本').props.onClick()
  await vi.waitFor(() => expect(button('加载更早版本')).toBeDefined())
  button('加载更早版本').props.onClick()
  await vi.waitFor(() => expect(button('加载更早版本')).toBeUndefined())
  expect(session.listRevisions).toHaveBeenLastCalledWith(current.id, 1001)
  const history = find(render(), value => value.props?.['aria-label'] === '文档历史版本')
  expect(find(render(), value => value.props?.role === 'dialog').props['aria-labelledby']).toBe(headingId)
  expect(history.props.children.flat().filter((value: any) => value?.type === 'div').map((value: any) => value.key)).toEqual(['1002', '1001', '1000'])
})

describe('layer selection follows displayed tree order', () => {
  const rows = ['top', 'child', 'middle', 'bottom']
  test('Shift selects a continuous range in both directions', () => {
    expect(layerSelection(rows, ['top'], 'middle', 'top', { range: true })).toEqual(['top', 'child', 'middle'])
    expect(layerSelection(rows, ['bottom'], 'child', 'bottom', { range: true })).toEqual(['child', 'middle', 'bottom'])
  })
  test('Command toggles and Command+Shift extends without losing the prior selection', () => {
    expect(layerSelection(rows, ['top', 'middle'], 'top', 'middle', { toggle: true })).toEqual(['middle'])
    expect(layerSelection(rows, ['top'], 'bottom', 'middle', { toggle: true, range: true })).toEqual(['top', 'middle', 'bottom'])
  })
  test('Command-click never keeps a parent next to its child', () => {
    expect(layerSelection(rows, ['top'], 'child', 'top', { toggle: true, family: new Set(['top']) })).toEqual(['child'])
    expect(layerSelection(rows, ['child'], 'top', 'child', { toggle: true, family: new Set(['child']) })).toEqual(['top'])
  })
  test('a hidden or removed anchor cannot select an unrelated range', () => {
    expect(layerSelection(rows, ['top'], 'bottom', 'removed', { range: true })).toEqual(['bottom'])
  })
  test('actual layer rows use Shift ranges, Command toggles and inline rename', async () => {
    const { dom, frames } = installCanvasGestureDom()
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const canvas = document.createElement('div'); canvas.dataset.testid = 'canvas'; canvas.tabIndex = 0
    const mount = document.createElement('div'); document.body.append(canvas, mount)
    const root = createRoot(mount)
    const { editor, ids } = fixture()
    const third = editor.add('rectangle', { x: 400, y: 20, width: 80, height: 80 })
    const row = (id: string) => mount.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)
    const frameFlush = async () => { await act(async () => { for (const [id, callback] of [...frames]) { frames.delete(id); callback(0) } }) }
    const click = async (id: string, init: MouseEventInit = {}) => {
      expect(row(id)).toBeTruthy()
      await act(async () => row(id)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })))
    }
    try {
      await act(async () => root.render(<Layers editor={editor} showPages={false} />))
      await frameFlush()
      await click(third); expect(document.activeElement).toBe(canvas)
      await click(ids[0], { shiftKey: true }); expect(document.activeElement).toBe(canvas)
      expect(editor.state.selection).toEqual([third, ids[1], ids[0]])
      await click(ids[1], { metaKey: true }); expect(document.activeElement).toBe(canvas)
      expect(editor.state.selection).toEqual([third, ids[0]])
      const name = row(ids[1])?.querySelector('.layer-name:not(.layer-rename)')
      expect(name).toBeTruthy()
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => name })
      await act(async () => row(ids[1])?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })))
      const rename = mount.querySelector<HTMLInputElement>('input[aria-label="重命名图层"]')
      expect(rename).toBeTruthy(); expect(document.activeElement).toBe(rename)
      if (!rename) throw new Error('rename input missing')
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(rename, '已命名图层'); rename.dispatchEvent(new Event('input', { bubbles: true })) })
      await act(async () => rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
      expect(editor.state.doc.nodes[ids[1]].name).toBe('已命名图层')
      expect(editor.state.doc.nodes[ids[0]].name).not.toBe('已命名图层')
      expect(mount.querySelector('input[aria-label="重命名图层"]')).toBeNull()
      await frameFlush(); expect(document.activeElement).toBe(canvas)
      await act(async () => editor.undo()); expect(editor.state.doc.nodes[ids[1]].name).not.toBe('已命名图层')
    } finally {
      await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals(); vi.restoreAllMocks()
    }
  })

})

describe('mixed selection properties', () => {
  test('batch text fill changes rendered color overrides and preserves unrelated rich text', async () => {
    const doc = blank(), a = node('text', 0, 0, 100, 40), b = node('text', 120, 0, 100, 40)
    for (const n of [a, b]) { n.text = 'A'; n.fills = [paint('#ffffff')]; n.textRuns = [{ start: 0, end: 1, color: '#ffffff', weight: 700, underline: true }] }
    doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
    const editor = new Editor(doc), mounted = await mountStylePanel(editor, [a, b])
    try {
      const before = editor.state.doc
      expect(mounted.field).not.toBeNull()
      await mounted.enter(mounted.field, '#ffcc00')
      for (const id of [a.id, b.id]) {
        const n = editor.state.doc.nodes[id]
        expect(n.fills[0].color).toBe('#ffcc00')
        expect(n.textRuns?.[0]).toMatchObject({ weight: 700, underline: true })
        expect(n.textRuns?.[0].color).toBeUndefined()
      }
      await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
    } finally { await mounted.close(); editor.dispose() }
  })
  test('differing values display Mixed with no first-node number', () => {
    const html = renderToStaticMarkup(<MixedNumberField label="W" value={commonValue([100, 240])} onChange={() => {}} />)
    expect(html).toContain('placeholder="混合"')
    expect(html).toContain('value=""')
    expect(html).not.toContain('value="100"')
    expect(commonValue([0, 0])).toBe(0)
    expect(commonValue([false, true])).toBeUndefined()
  })
  test('one explicit width edit updates both selected shapes and has one undo boundary', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
    for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'localStorage']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {})
    interfacePreference.reset()
    const { editor, ids, panel } = fixture(), mount = document.getElementById('root')!, root = createRoot(mount)
    try {
      await act(async () => root.render(<PendingEditContext.Provider value={editor}>{panel()}</PendingEditContext.Provider>))
      const field = mount.querySelector<HTMLInputElement>('input[aria-label="W"]')!
      expect(field).not.toBeNull()
      expect(field.value).toBe('')
      expect(field.placeholder).toBe('混合')
      await act(async () => {
        field.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '160')
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
      expect(ids.map((id) => selectionMetric(editor.state.doc.nodes[id], 'width'))).toEqual([160, 160])
      expect(ids.map((id) => editor.state.doc.nodes[id].fills[0].color)).toEqual(['#ff0000', '#0000ff'])
      await act(async () => editor.undo())
      expect(ids.map((id) => selectionMetric(editor.state.doc.nodes[id], 'width'))).toEqual([100, 240])
      expect(editor.canUndo).toBe(false)
    } finally { await act(async () => root.unmount()); editor.dispose(); dom.window.close(); vi.unstubAllGlobals() }
  })
  test('mixed solid colors stay blank until the user supplies a shared value', async () => {
    const { editor, ids } = fixture(), mounted = await mountStylePanel(editor, ids.map(id => editor.state.doc.nodes[id]))
    try {
      const field = mounted.field
      expect(field).not.toBeNull()
      expect(field.value).toBe('')
      expect(field.placeholder).toBe('混合')
      await mounted.enter(field, '#00ff00')
      expect(ids.map((id) => editor.state.doc.nodes[id].fills[0].color)).toEqual(['#00ff00', '#00ff00'])
      await act(async () => editor.undo())
      expect(ids.map((id) => editor.state.doc.nodes[id].fills[0].color)).toEqual(['#ff0000', '#0000ff'])
    } finally { await mounted.close(); editor.dispose() }
  })
})
