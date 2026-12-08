// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createDesignAutomation } from './automation/core'
import { DevInspector } from './DevInspector'
import { devStatusApplies, readyForDevelopment, setDevStatus } from './dev-status'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { Editor } from './engine'
import { stampKeys, insertInstance } from './components'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { Layers } from './Layers'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { blank, defaultLayout, defaultSizing, node, validateDocument, type DesignDocument } from './model'
import type { AutomationPermissionPolicy } from './automation/permissions'
import type { AutomationResponse } from './automation/types'

let root: Root | undefined
let editor: Editor | undefined
beforeEach(() => {
  interfacePreference.reset()
  resetFigmaDevMode()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver !== 'function')
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  resetFigmaDevMode()
  interfacePreference.reset()
})

function Host({ editor }: { editor: Editor }) {
  const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const { locale } = useInterfacePreferences()
  return <>
    <DevInspector editor={editor} document={snap.doc} page={snap.page} selection={snap.selection} locale={locale} />
    <Layers editor={editor} />
  </>
}
function mount(next: Editor) {
  editor = next
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => { root!.render(<Host editor={next} />) })
}
function handoffFrame() {
  const doc = blank('交付状态')
  const master = node('frame', 0, 0, 392, 96)
  master.name = 'Frame 1'
  master.layout = { ...defaultLayout(), mode: 'horizontal', gap: 24, lineGap: 24 }
  master.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  master.component = { variants: {}, properties: {} }
  const left = node('rectangle', 0, 0, 80, 40)
  const right = node('rectangle', 0, 0, 80, 40)
  master.children = [left.id, right.id]
  doc.nodes[master.id] = master
  doc.nodes[left.id] = left
  doc.nodes[right.id] = right
  doc.pages[0].children = [master.id]
  stampKeys(doc, master.id)
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 480, y: 32 })
  doc.nodes[instanceId].name = 'Frame 1'
  const section = node('section', 40, 200, 400, 240)
  section.name = '分区'
  doc.nodes[section.id] = section
  doc.pages[0].children.push(section.id)
  const other = { id: crypto.randomUUID(), name: '第二页', children: [] as string[], background: '#ffffff' }
  const offscreen = node('frame', 12, 16, 200, 80)
  offscreen.name = '另一页画板'
  doc.pages.push(other)
  doc.nodes[offscreen.id] = offscreen
  other.children.push(offscreen.id)
  return { doc, master, instanceId, section, offscreen, other }
}
const toggle = () => document.querySelector<HTMLInputElement>('[data-testid="dev-status-toggle"]')
const readyList = () => document.querySelector<HTMLElement>('[data-testid="ready-for-development"]')

test('hover and selection reuse the handoff list while edits refresh its labels', async () => {
  const fixture = handoffFrame()
  fixture.doc.schemaVersion = 37
  fixture.section.devStatus = 'ready'
  setFigmaDevMode(true)
  const current = new Editor(fixture.doc)
  const scan = vi.spyOn(await import('./dev-status'), 'readyForDevelopment')
  try {
    mount(current)
    const entry = () => readyList()!.querySelector('button')!
    expect(entry().textContent).toContain(fixture.section.name)
    expect(scan).toHaveBeenCalled()
    scan.mockClear()
    act(() => current.hoverLayer(fixture.section.id, 'layers'))
    expect(document.querySelector('[data-hovered="true"]')?.getAttribute('data-layer-id')).toBe(fixture.section.id)
    act(() => current.select([fixture.section.id]))
    expect(entry().getAttribute('aria-current')).toBe('true')
    expect(scan).not.toHaveBeenCalled()
    act(() => { current.change('重命名分区', document => { document.nodes[fixture.section.id].name = '已改名' }) })
    expect(entry().textContent).toContain('已改名')
    act(() => { current.undo() })
    expect(entry().textContent).toContain(fixture.section.name)
  } finally { scan.mockRestore() }
})

test('Dev Mode toggles delivery status, lists it, saves, reopens, and undoes it', async () => {
  const fixture = handoffFrame()
  setFigmaDevMode(true)
  const current = new Editor(fixture.doc)
  current.select([fixture.instanceId])
  mount(current)
  expect(toggle()).not.toBeNull()
  expect(toggle()!.checked).toBe(false)
  expect(toggle()!.getAttribute('aria-label')).toBe('切换待开发状态')
  expect(readyList()?.getAttribute('aria-label')).toBe('待开发')
  expect(readyList()?.textContent).toContain('没有标为待开发的图层。')

  await act(async () => { toggle()!.click() })
  expect(current.state.doc.schemaVersion).toBe(37)
  expect(current.state.doc.nodes[fixture.instanceId].devStatus).toBe('ready')
  expect(current.state.doc.nodes[fixture.master.id].devStatus).toBeUndefined()
  expect(current.state.doc.nodes[fixture.instanceId].width).toBe(392)
  expect(current.state.doc.nodes[fixture.instanceId].height).toBe(96)
  expect(current.state.doc.nodes[fixture.instanceId].layout?.gap).toBe(24)
  expect(toggle()!.checked).toBe(true)
  expect(readyForDevelopment(current.state.doc).map(node => node.id)).toEqual([fixture.instanceId])
  expect(readyList()?.textContent).toContain('Frame 1')
  expect(readyList()?.textContent).toContain('待开发')

  const generated = document.querySelector('[data-testid="dev-code"]')!.textContent!
  expect(generated).toContain('392px')
  expect(generated).toContain('gap:24px')
  expect(document.querySelector('[data-testid="dev-box-model"]')?.getAttribute('data-gap')).toBe('24')
  expect([...document.querySelectorAll('button')].some(button => button.textContent === '复制 CSS')).toBe(true)
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="dev-syntax-swiftui"]')!.click() })
  expect(document.querySelector('[data-testid="dev-code"]')!.textContent).toContain('.frame(width:')

  const reopened = new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(current.state.doc))) as DesignDocument)
  try {
    expect(reopened.state.doc.schemaVersion).toBe(37)
    expect(reopened.state.doc.nodes[fixture.instanceId].devStatus).toBe('ready')
    expect(reopened.state.doc.nodes[fixture.master.id].devStatus).toBeUndefined()
    expect(readyForDevelopment(reopened.state.doc).map(node => node.id)).toEqual([fixture.instanceId])
  } finally { reopened.dispose() }

  await act(async () => { current.undo() })
  expect(current.state.doc.nodes[fixture.instanceId].devStatus).toBeUndefined()
  expect(current.canUndo).toBe(false)
  expect(toggle()!.checked).toBe(false)
  expect(readyList()?.textContent).toContain('没有标为待开发的图层。')
  await act(async () => { current.redo() })
  expect(current.state.doc.nodes[fixture.instanceId].devStatus).toBe('ready')
  expect(toggle()!.checked).toBe(true)

  await act(async () => { setDevStatus(current, [fixture.section.id, fixture.offscreen.id], 'ready') })
  expect(readyForDevelopment(current.state.doc).map(node => node.name)).toEqual(['Frame 1', '分区', '另一页画板'])
  const offscreenButton = [...readyList()!.querySelectorAll('button')].find(button => button.textContent?.includes('另一页画板'))!
  await act(async () => { offscreenButton.click() })
  expect(current.state.page).toBe(fixture.other.id)
  expect(current.state.selection).toEqual([fixture.offscreen.id])

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  expect(toggle()!.getAttribute('aria-label')).toBe('Toggle ready for dev status')
  expect(readyList()?.getAttribute('aria-label')).toBe('Ready for development')
  expect(readyList()?.querySelector('h2')?.textContent).toBe('Ready for development')
})

test('delivery status stays queryable and keeps existing read and write permissions', () => {
  const fixture = handoffFrame()
  const current = new Editor(fixture.doc)
  try {
    current.select([fixture.instanceId])
    const write = createDesignAutomation(current)
    const fence = () => ({ documentId: current.state.doc.id, session: current.sessionGeneration, expectedRevision: current.state.version })
    const call = (api: ReturnType<typeof createDesignAutomation>, method: string, params: Record<string, unknown> = {}) =>
      api.execute({ method, params, ...fence() })
    const result = (response: AutomationResponse) => {
      expect(response.ok).toBe(true)
      if (!response.ok) throw new Error(response.error.message)
      return response.result as { node?: { devStatus?: string }; nodes?: { id: string; devStatus?: string }[]; total?: number }
    }
    result(call(write, 'node.update', { ids: [fixture.instanceId], patch: { devStatus: 'ready' } }))
    expect(current.state.doc.schemaVersion).toBe(37)
    expect(result(call(write, 'node.get', { id: fixture.instanceId })).node?.devStatus).toBe('ready')
    const listed = result(call(write, 'node.find', { hasDevStatus: true, allPages: true }))
    expect(listed.nodes?.map(node => node.id)).toEqual([fixture.instanceId])
    expect(listed.nodes?.[0].devStatus).toBe('ready')
    result(call(write, 'node.update', { ids: [fixture.instanceId], patch: { devStatus: 'completed' } }))
    expect(current.state.doc.nodes[fixture.instanceId].devStatus).toBe('completed')
    expect(result(call(write, 'node.find', { devStatus: 'completed', allPages: true })).total).toBe(1)
    result(call(write, 'history.undo'))
    expect(current.state.doc.nodes[fixture.instanceId].devStatus).toBe('ready')

    const shape = node('rectangle', 0, 0, 20, 20)
    current.change('添加矩形', document => {
      document.nodes[shape.id] = shape
      document.pages[0].children.push(shape.id)
    })
    const rejected = call(write, 'node.update', { ids: [shape.id], patch: { devStatus: 'ready' } })
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.error.code).toBe('commit_failed')
    expect(current.state.doc.nodes[shape.id].devStatus).toBeUndefined()
    current.update([fixture.section.id], { locked: true })
    const locked = call(write, 'node.update', { ids: [fixture.section.id], patch: { devStatus: 'ready' } })
    expect(locked.ok).toBe(false)
    if (!locked.ok) expect(locked.error.code).toBe('locked_node')

    const policy: AutomationPermissionPolicy = {
      grants: [{ resource: { documentId: current.state.doc.id, session: current.sessionGeneration }, operations: ['node.get', 'node.find', 'node.update', 'document.get'], access: 'read' }],
    }
    const readOnly = createDesignAutomation(current, [], [], policy)
    expect(call(readOnly, 'node.get', { id: fixture.instanceId }).ok).toBe(true)
    expect(call(readOnly, 'node.find', { hasDevStatus: true, allPages: true }).ok).toBe(true)
    const denied = call(readOnly, 'node.update', { ids: [fixture.instanceId], patch: { devStatus: null } })
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.error.code).toBe('permission_denied')
    expect(current.state.doc.nodes[fixture.instanceId].devStatus).toBe('ready')
    readOnly.dispose()
    write.dispose()
  } finally { current.dispose() }
})

test('a rectangle has no delivery toggle and a generated instance child cannot store one', () => {
  const fixture = handoffFrame()
  const shape = node('rectangle', 8, 8, 20, 20)
  fixture.doc.nodes[shape.id] = shape
  fixture.doc.pages[0].children.push(shape.id)
  setFigmaDevMode(true)
  const current = new Editor(fixture.doc)
  current.select([shape.id])
  mount(current)
  expect(toggle()).toBeNull()
  expect(readyList()).not.toBeNull()
  const generated = Object.values(current.state.doc.nodes).find(node => node.instanceOrigin)
  expect(generated).toBeTruthy()
  expect(devStatusApplies(generated)).toBe(false)
  expect(setDevStatus(current, [generated!.id], 'ready').status).toBe('rejected')
  expect(current.state.doc.nodes[generated!.id].devStatus).toBeUndefined()
})
