// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint } from './model'
import { emptySystem } from './design-system'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []

afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function makeEditor(doc: ReturnType<typeof blank>) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  roots.push({ root, host })
  return host
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, right: left + width, bottom: top + height, width, height,
    x: left, y: top, toJSON() {},
  } as DOMRect
}

function crossParentFixture() {
  const doc = blank('Cross-parent #4858')
  const group = node('group', 10, 10, 120, 100)
  group.name = 'L4 Group'
  const leaf = node('rectangle', 8, 12, 40, 30)
  leaf.name = 'L5 Leaf Alpha'
  leaf.fills = [paint('#ef4444')]
  group.children = [leaf.id]

  const frame = node('frame', 220, 10, 140, 100)
  frame.name = 'Other Frame'
  frame.fills = [paint('#ffffff')]
  const other = node('rectangle', 14, 18, 36, 28)
  other.name = 'Other Leaf'
  other.fills = [paint('#3b82f6')]
  frame.children = [other.id]

  doc.nodes = Object.fromEntries([group, leaf, frame, other].map(item => [item.id, item]))
  doc.pages[0].children = [group.id, frame.id]
  const editor = makeEditor(doc)
  return { editor, group, leaf, frame, other }
}

function commandG() {
  return {
    key: 'g', code: 'KeyG', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: null,
    preventDefault() {},
  }
}

test('#4858.1 shared style picker docks left of the inspector and reveals row actions only on hover/focus', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Dock styles')
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.styles.brand = { name: 'Brand fill', kind: 'paint', value: [paint('#0d99ff')] }
  const rectNode = node('rectangle', 0, 0, 100, 80)
  rectNode.fills = [paint('#ff0000')]
  doc.nodes[rectNode.id] = rectNode
  doc.pages[0].children = [rectNode.id]
  const editor = makeEditor(doc)

  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
  const inspector = document.createElement('div')
  inspector.className = 'properties-workspace'
  document.body.append(inspector)
  const inspectorRect = rect(1200, 40, 240, 860)
  const triggerRect = rect(1210, 200, 22, 22)
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === inspector) return inspectorRect
    if (this.classList.contains('figma-shared-style-trigger')) return triggerRect
    if (this.classList.contains('figma-shared-style-popover')) return rect(0, 0, 236, 240)
    return original.call(this)
  })

  mount(<FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[rectNode.id]} field="fills" />)
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click() })
  const popover = document.querySelector<HTMLElement>('.figma-shared-style-popover')!
  expect(popover).not.toBeNull()
  expect(parseFloat(popover.style.left)).toBe(1200 - 8 - 236)
  inspector.remove()

  const css = readFileSync(resolve(process.cwd(), 'src/figma-editor-workspace.css'), 'utf8')
  expect(css).toMatch(/\.figma-shared-style-row-actions\s*\{[^}]*display:\s*none/)
  expect(css).toMatch(/\.figma-shared-style-row:is\(:hover,\s*:focus-within\)\s*>\s*\.figma-shared-style-row-actions\s*\{[^}]*display:\s*inline-flex/)
})

test('#4858.2 cross-parent Cmd+G groups into the nearest common ancestor and rejected moves announce a localized reason', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { editor, group, leaf, frame, other } = crossParentFixture()
  editor.select([leaf.id, other.id])
  await dispatchEditorShortcut(editor, commandG() as never, { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true })
  expect(editor.state.selection).toHaveLength(1)
  const wrapper = editor.state.doc.nodes[editor.state.selection[0]]
  expect(wrapper.kind).toBe('group')
  expect(new Set(wrapper.children)).toEqual(new Set([leaf.id, other.id]))
  expect(editor.state.doc.pages[0].children).toContain(wrapper.id)
  expect(editor.state.doc.nodes[group.id].children).toEqual([])
  expect(editor.state.doc.nodes[frame.id].children).toEqual([])

  const blocked = crossParentFixture()
  blocked.editor.change('enable layout', draft => {
    draft.nodes[blocked.frame.id].layout = { ...defaultLayout(), mode: 'horizontal' }
  })
  blocked.editor.select([blocked.leaf.id, blocked.other.id])
  const before = blocked.editor.state.doc
  await dispatchEditorShortcut(blocked.editor, commandG() as never, { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true })
  expect(blocked.editor.state.doc).toBe(before)
  expect(blocked.editor.state.message).toContain('自动布局内编组需要使用布局感知操作')
})
