// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, uid } from './model'
import { resetAgentDockForTests } from './design-ai/design-agent-dock'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  Element.prototype.scrollTo = () => {}
  resetAgentDockForTests()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  resetAgentDockForTests()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function fixture(pages = 1) {
  const doc = blank('Canvas menu issues')
  doc.pages[0].name = 'Page 1'
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 100, 0, 60, 40)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  for (let index = 1; index < pages; index++)
    doc.pages.push({ id: uid(), name: `Page ${index + 1}`, children: [], background: '#ffffff' })
  editor = new Editor(doc)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return { editor, a, b }
}

async function openMenu(origin: 'canvas' | 'layers' = 'canvas') {
  await act(async () => {
    root!.render(<CanvasContextMenu editor={editor!} x={40} y={40} worldPoint={{ x: 0, y: 0 }}
      origin={origin} onClose={() => root!.render(null)} />)
  })
  return document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
}

test('#4387 Figma canvas and multi-selection menus include Cut, Duplicate and Delete with shortcuts', async () => {
  const { editor, a, b } = fixture()
  const openMore = async (menu: HTMLElement) => {
    await act(async () => { menu.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click() })
    return document.querySelector<HTMLElement>('.canvas-context-submenu')!
  }
  editor.select([a.id])
  let menu = await openMenu()
  let more = await openMore(menu)
  for (const [command, label] of [['cut', '剪切'], ['duplicate', '创建副本'], ['delete', '删除']] as const) {
    const item = more.querySelector<HTMLButtonElement>(`[data-menu-command="${command}"]`)!
    expect(item, command).toBeTruthy()
    expect(item.textContent).toContain(label)
    expect(item.disabled).toBe(false)
    expect(item.querySelector('kbd')?.textContent).toBeTruthy()
  }
  expect(more.querySelector('[data-menu-command="cut"] kbd')?.textContent).toBe('⌘X')
  expect(more.querySelector('[data-menu-command="duplicate"] kbd')?.textContent).toBe('⌘D')
  expect(more.querySelector('[data-menu-command="delete"] kbd')?.textContent).toBe('⌫')
  await act(async () => { more.querySelector<HTMLButtonElement>('[data-menu-command="duplicate"]')!.click() })
  await vi.waitFor(() => expect(Object.keys(editor.state.doc.nodes)).toHaveLength(3))
  expect(editor.state.selection).toHaveLength(1)
  expect(editor.state.selection[0]).not.toBe(a.id)
  await act(async () => { editor.undo() })
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(2)

  await act(async () => { editor.select([a.id, b.id]) })
  menu = await openMenu()
  more = await openMore(menu)
  for (const command of ['cut', 'duplicate', 'delete'] as const) {
    const item = more.querySelector<HTMLButtonElement>(`[data-menu-command="${command}"]`)!
    expect(item, command).toBeTruthy()
    expect(item.disabled).toBe(false)
  }
  await act(async () => { more.querySelector<HTMLButtonElement>('[data-menu-command="delete"]')!.click() })
  await vi.waitFor(() => expect(Object.keys(editor.state.doc.nodes)).toHaveLength(0))
  expect(editor.state.doc.pages[0].children).toEqual([])
  await act(async () => { editor.undo() })
  expect(editor.state.doc.pages[0].children).toEqual([a.id, b.id])

  await act(async () => { editor.update([a.id], { locked: true }, 'lock') })
  await act(async () => { editor.select([a.id]) })
  menu = await openMenu()
  more = await openMore(menu)
  for (const command of ['cut', 'duplicate', 'delete'] as const)
    expect(more.querySelector<HTMLButtonElement>(`[data-menu-command="${command}"]`)?.disabled, command).toBe(true)
})

test('#4385 Move to page lists only real pages and rejects dividers', async () => {
  const { editor, a, b } = fixture(2)
  const divider = { id: uid(), name: '---', children: [], background: '#ffffff' }
  editor.change('add divider', draft => { draft.pages.splice(1, 0, divider) })
  editor.select([a.id])
  const menu = await openMenu()
  const picker = menu.querySelector<HTMLButtonElement>('[data-page-picker]')!
  expect(picker).toBeTruthy()
  expect(picker.disabled).toBe(false)
  await act(async () => { picker.click() })
  const submenu = document.querySelector<HTMLElement>('.canvas-context-submenu')!
  expect(submenu).toBeTruthy()
  const rows = [...submenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  expect(rows.map(row => row.textContent)).toEqual(['Page 1', 'Page 2'])
  expect(rows.some(row => row.textContent === '---')).toBe(false)
  expect(rows[0].disabled).toBe(true)
  expect(rows[1].disabled).toBe(false)
  await act(async () => { rows[1].click() })
  await vi.waitFor(() => expect(editor.state.doc.pages[2].children).toEqual([a.id]))
  expect(editor.state.page).toBe(editor.state.doc.pages[0].id)
  await act(async () => { editor.undo() })
  expect(editor.state.doc.pages[0].children).toEqual([a.id, b.id])
})

test('#4385 Move to page is disabled when only one real page remains beside a divider', async () => {
  const { editor, a } = fixture(1)
  editor.change('add divider', draft => {
    draft.pages.push({ id: uid(), name: '---', children: [], background: '#ffffff' })
  })
  editor.select([a.id])
  const menu = await openMenu()
  const picker = menu.querySelector<HTMLButtonElement>('[data-page-picker]')!
  expect(picker).toBeTruthy()
  expect(picker.disabled).toBe(true)
})
