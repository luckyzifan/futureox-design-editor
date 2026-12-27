// Focused regression checks for #6087. Real Editor/WASM + mounted menu; no GPU/GUI claim.
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, node, stroke } from './model'
import { interfacePreference } from './interface-preference'
import { FigmaMainMenuSections } from './FigmaMainMenuSections'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { resolveShortcut, shortcutLabel, shortcutLabels, type ShortcutContext } from './shortcut-profiles'
import { geometry_json } from './generated/design-kernel/design_kernel'

let dom: any, root: Root | undefined
const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 6087')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

afterEach(async () => {
  for (const mountedRoot of roots.splice(0)) await act(async () => mountedRoot.unmount())
  root = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  dom?.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  roots.push(root)
  return { host, render: (next: React.ReactNode = element) => act(async () => { root!.render(next) }) }
}

function key(value: string, overrides: Record<string, unknown> = {}) {
  return { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false,
    isComposing: false, defaultPrevented: false, target: null, preventDefault() {}, ...overrides }
}
function click(element: Element) {
  element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
}

test('macOS Figma maps ⇧⌘O to Outline Stroke and ⌘Y / ⇧O to Show Outlines', async () => {
  const context: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  expect(resolveShortcut(key('O', { code: 'KeyO', metaKey: true, shiftKey: true }), context)?.command).toBe('outline-stroke')
  expect(resolveShortcut(key('y', { code: 'KeyY', metaKey: true }), context)?.command).toBe('toggle-outlines')
  expect(resolveShortcut(key('O', { code: 'KeyO', shiftKey: true }), context)?.command).toBe('toggle-outlines')
  expect(resolveShortcut(key('ø', { code: 'KeyO', metaKey: true, altKey: true }), context)).toBeNull()
  expect(shortcutLabel('outline-stroke', context)).toBe('⇧⌘O')
  expect(shortcutLabels('toggle-outlines', context)).toBe('⌘Y / ⇧O')

  const doc = blank('macOS shortcuts'), shape = node('rectangle', 0, 0, 92, 68)
  shape.fills = []
  shape.strokes = [stroke('#234567', 3)]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  Object.assign(editor, { runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))) })
  editor.select([shape.id])
  const before = editor.state.doc
  expect(await dispatchEditorShortcut(editor, key('O', { code: 'KeyO', metaKey: true, shiftKey: true }), context)).toBe(true)
  expect(!!editor.state.outlines).toBe(false)
  const outlinedId = editor.state.selection[0]
  expect(outlinedId).not.toBe(shape.id)
  expect(editor.state.doc.nodes[outlinedId].kind).toBe('vector')
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  await dispatchEditorShortcut(editor, key('y', { code: 'KeyY', metaKey: true }), context)
  expect(editor.state.outlines).toBe(true)
  await dispatchEditorShortcut(editor, key('O', { code: 'KeyO', shiftKey: true }), context)
  expect(editor.state.outlines).toBe(false)
  expect(editor.state.doc).toEqual(before)
})

test('mounted Figma main menu gates Reverse Path Direction, toggles Remove Auto Layout, and labels shortcuts', async () => {
  const doc = blank('Menu sections')
  const frame = node('frame', 0, 0, 200, 120)
  frame.fills = []
  const rectA = node('rectangle', 10, 10, 20, 20)
  const rectB = node('rectangle', 50, 10, 20, 20)
  const path = node('vector', 100, 10, 60, 40)
  path.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 60, y: 20 }, { id: 'c', x: 0, y: 40 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
  }
  doc.nodes = { [frame.id]: frame, [rectA.id]: rectA, [rectB.id]: rectB, [path.id]: path }
  doc.pages[0].children = [frame.id, rectA.id, rectB.id, path.id]
  const editor = makeEditor(doc)
  const context: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  const { host, render } = mount(<FigmaMainMenuSections editor={editor} locale="zh-CN"
    shortcutContext={context} close={() => {}} openSettings={() => {}} />)
  await render()
  const openSection = async (id: string) => {
    const trigger = host.querySelector<HTMLButtonElement>(`[data-figma-submenu-trigger="${id}"]`)!
    expect(trigger).not.toBeNull()
    if (trigger.getAttribute('aria-expanded') !== 'true') {
      await act(async () => click(trigger))
    }
  }
  const button = (command: string) => host.querySelector<HTMLButtonElement>(`[data-menu-command="${command}"]`)
  await openSection('text')
  expect(button('text-bullet-list')?.querySelector('kbd')?.textContent).toBeTruthy()
  expect(button('text-numbered-list')?.querySelector('kbd')?.textContent).toBeTruthy()
  expect(button('text-bold')?.querySelector('kbd')?.textContent).toBe('⌘B')
  expect(button('text-italic')?.querySelector('kbd')?.textContent).toBe('⌘I')
  expect(button('text-underline')?.querySelector('kbd')?.textContent).toContain('⌘U')
  expect(button('text-strikethrough')?.querySelector('kbd')?.textContent).toBe('⇧⌘X')
  await openSection('edit')
  expect(button('find-and-replace')?.querySelector('kbd')?.textContent).toBe('⌥⌘F')
  await openSection('view')
  expect(button('toggle-layout-grids')?.querySelector('kbd')?.textContent).toBe('⇧G')

  await openSection('vector')
  await act(async () => editor.select([rectA.id, rectB.id]))
  expect(button('reverse-order')?.disabled).toBe(true)
  const orderBefore = [...editor.state.doc.pages[0].children], version = editor.state.version
  await act(async () => { await dispatchEditorCommand(editor, 'reverse-order') })
  expect(editor.state.version).toBe(version)
  expect(editor.state.doc.pages[0].children).toEqual(orderBefore)

  await act(async () => editor.select([path.id]))
  expect(button('reverse-order')?.disabled).toBe(false)
  const edgesBefore = editor.state.doc.nodes[path.id].network!.edges.map(edge => edge.id)
  await act(async () => click(button('reverse-order')!))
  expect(editor.state.doc.nodes[path.id].network!.edges.map(edge => edge.id)).toEqual([...edgesBefore].reverse())
  expect(editor.state.doc.pages[0].children).toEqual(orderBefore)

  await openSection('object')
  await act(async () => editor.select([frame.id]))
  const add = button('auto-layout')!
  expect(add.textContent).toContain('添加自动布局')
  expect(add.querySelector('kbd')?.textContent).toBeTruthy()
  await act(async () => click(add))
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
  const remove = button('remove-auto-layout')!
  expect(button('auto-layout')).toBeNull()
  expect(remove.textContent).toContain('移除自动布局')
  expect(remove.querySelector('kbd')?.textContent).toBe('⌥⇧A')
  expect(remove.disabled).toBe(false)
  await act(async () => click(remove))
  expect(editor.state.doc.nodes[frame.id].layout).toBeUndefined()
})
