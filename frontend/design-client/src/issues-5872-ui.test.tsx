// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { buildAppMenuBarModel, appMenuLabel } from './app-menu-bar'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { Editor } from './engine'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  editor?.dispose()
  root = editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

function fixture(count = 2) {
  const doc = blank('Multi-pin')
  doc.schemaVersion = 31
  const frame = node('frame', 0, 0, 300, 200)
  const children = Array.from({ length: count }, (_, index) => {
    const child = node('rectangle', 20 + index * 90, 30, 40, 30)
    doc.nodes[child.id] = child
    return child
  })
  frame.children = children.map(child => child.id)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const instance = editor = new Editor(doc)
  instance.select(children.map(child => child.id))
  return { doc, frame, children, editor: instance }
}

function LiveMulti({ instance }: { instance: Editor }) {
  const state = useSyncExternalStore(instance.subscribe, instance.snapshot)
  return <PendingEditContext.Provider value={instance}>
    <MultiSelectionLayoutControls editor={instance} nodes={state.selection.map(id => state.doc.nodes[id]).filter(Boolean)} sketch />
  </PendingEditContext.Provider>
}

async function renderMulti(instance: Editor, children: ReturnType<typeof node>[]) {
  instance.select(children.map(child => child.id))
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<LiveMulti instance={instance} />) })
}

test('#5872 Sketch multi-selection shows the Sketch pin box + Auto Pin instead of Figma constraint selects', async () => {
  const { editor: instance, children } = fixture()
  await renderMulti(instance, children)
  const box = document.querySelector<HTMLElement>('.constraint-box.sketch-constraint-box')
  expect(box).not.toBeNull()
  expect(document.querySelector('.figma-constraints-selects')).toBeNull()
  expect(document.querySelector('button[aria-label="水平约束"]')).toBeNull()
  expect(document.querySelector('button[aria-label="垂直约束"]')).toBeNull()
  expect([...box!.querySelectorAll<HTMLButtonElement>('.constraint-edge')].map(button => button.getAttribute('aria-label')))
    .toEqual(['顶部', '左侧', '右侧', '底部', '自动固定选区'])

  const right = box!.querySelector<HTMLButtonElement>('.edge-right')!
  const left = box!.querySelector<HTMLButtonElement>('.edge-left')!
  expect(left.getAttribute('aria-pressed')).toBe('true')
  expect(right.getAttribute('aria-pressed')).toBe('false')
  await act(async () => right.click())
  for (const child of children) {
    // Untouched vertical axis keeps the kernel's default 'start' pin (#7086).
    expect(instance.state.doc.nodes[child.id].constraints).toMatchObject({ horizontal: 'stretch', vertical: 'start' })
    expect(instance.state.doc.nodes[child.id].bindings?.sketchFixedUnpinnedAxes).toBeUndefined()
  }
  expect(right.getAttribute('aria-pressed')).toBe('true')
  await act(async () => left.click())
  for (const child of children) {
    expect(instance.state.doc.nodes[child.id].constraints).toMatchObject({ horizontal: 'end', vertical: 'start' })
    expect(instance.state.doc.nodes[child.id].bindings?.sketchFixedUnpinnedAxes).toBeUndefined()
  }
  await act(async () => instance.undo())
  await act(async () => instance.undo())
  expect(children.every(child => instance.state.doc.nodes[child.id].constraints === undefined)).toBe(true)

  const autoPin = box!.querySelector<HTMLButtonElement>('.edge-center')!
  expect(autoPin.disabled).toBe(false)
  await act(async () => { autoPin.click(); await Promise.resolve() })
  for (const child of children) expect(instance.state.doc.nodes[child.id].constraints).toMatchObject({ horizontal: 'start', vertical: 'start' })
  await act(async () => instance.undo())
  expect(children.every(child => instance.state.doc.nodes[child.id].constraints === undefined)).toBe(true)
})

test('#5872 Sketch multi-selection Auto Pin pins constrained edges and centered layers with fixed-size receipts in one undo step', async () => {
  const { editor: instance, children } = fixture(2)
  await act(async () => {
    instance.update([children[0].id], target => { target.transform = [1, 0, 0, 1, 130, 30] }, 'move')
    instance.update([children[1].id], target => { target.transform = [1, 0, 0, 1, 240, 140] }, 'move')
  })
  await renderMulti(instance, children)
  const autoPin = document.querySelector<HTMLButtonElement>('.constraint-box .edge-center')!
  const revision = instance.state.version
  await act(async () => { autoPin.click(); await Promise.resolve() })
  expect(instance.state.version).toBe(revision + 1)
  expect(instance.state.doc.nodes[children[0].id].constraints).toMatchObject({ horizontal: 'scale', vertical: 'start' })
  expect(instance.state.doc.nodes[children[0].id].bindings?.sketchFixedUnpinnedAxes).toBe('[true,false]')
  expect(instance.state.doc.nodes[children[1].id].constraints).toMatchObject({ horizontal: 'end', vertical: 'end' })
  await act(async () => instance.undo())
  expect(instance.state.doc.nodes[children[0].id].constraints).toBeUndefined()
  expect(instance.state.doc.nodes[children[1].id].constraints).toBeUndefined()
})

test('#5872 command bar includes Auto Pin and Auto Pin Contents with Chinese and English aliases', async () => {
  const { editor: instance, children } = fixture(1)
  const context = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
  const entries = commandSearchEntries(instance, context, 'zh-CN')
  const byId = (id: string) => entries.find(entry => entry.id === id)!
  expect(byId('auto-pin-selection')).toMatchObject({ label: '自动固定', disabled: false })
  expect(byId('auto-pin-contents')).toMatchObject({ label: '自动固定内容' })
  expect(byId('auto-pin-selection').shortcut).toBe('⇧A')
  expect(byId('auto-pin-contents').shortcut).toBe('⌥⇧A')
  expect(filterCommandSearch(entries, '自动固定').map(entry => entry.id))
    .toEqual(expect.arrayContaining(['auto-pin-selection', 'auto-pin-contents']))
  expect(filterCommandSearch(entries, 'auto pin').map(entry => entry.id))
    .toEqual(expect.arrayContaining(['auto-pin-selection', 'auto-pin-contents']))

  // Figma layout keeps its own command catalog without Sketch Auto Pin.
  const figma = commandSearchEntries(instance, { ...context, profile: 'figma-like', uiMode: 'figma' }, 'en')
  expect(figma.some(entry => entry.id === 'auto-pin-selection' || entry.id === 'auto-pin-contents')).toBe(false)

  await runCommandSearch(instance, byId('auto-pin-selection'), context)
  expect(instance.state.doc.nodes[children[0].id].constraints).toMatchObject({ horizontal: 'start', vertical: 'start' })
  await act(async () => instance.undo())
  expect(instance.state.doc.nodes[children[0].id].constraints).toBeUndefined()
  await act(async () => instance.select([instance.state.doc.pages[0].children[0]]))
  const contents = commandSearchEntries(instance, context, 'zh-CN').find(entry => entry.id === 'auto-pin-contents')!
  expect(contents.disabled).toBe(false)
  await runCommandSearch(instance, contents, context)
  expect(instance.state.doc.nodes[children[0].id].constraints).toMatchObject({ horizontal: 'start', vertical: 'start' })
})

test('#5872 Windows/Linux Sketch Layer menu includes the native Pin group and Auto Pin commands', () => {
  const model = buildAppMenuBarModel('sketch')
  const layer = model.find(menu => menu.id === 'layer')!
  const rows = layer.items.filter(item => item.type === 'command')
  const pins = rows.filter(item => item.type === 'command' && item.group?.en === 'Pin')
  expect(pins.map(item => item.type === 'command' ? item.command : ''))
    .toEqual([
      'auto-pin-selection', 'auto-pin-contents',
      'pin-left', 'pin-right', 'pin-top', 'pin-bottom', 'pin-all', 'pin-none', 'reset-pins',
    ])
  for (const item of pins) {
    if (item.type !== 'command' || !item.group) continue
    expect(appMenuLabel(item.group, 'zh-CN')).toBe('固定')
    expect(appMenuLabel(item.group, 'en')).toBe('Pin')
  }
  const autoPin = pins.find(item => item.type === 'command' && item.command === 'auto-pin-selection')!
  expect(autoPin.type === 'command' && appMenuLabel(autoPin.label, 'zh-CN')).toBe('自动固定')
  expect(autoPin.type === 'command' && appMenuLabel(autoPin.label, 'en')).toBe('Auto Pin')
})
