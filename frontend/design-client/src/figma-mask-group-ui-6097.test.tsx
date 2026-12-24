// Mounted Inspector/Layers + real Editor coverage for #6097. No native
// Electron window or browser layout acceptance is claimed beyond the CSS and
// DOM assertions here.
import { readFileSync } from 'node:fs'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { canvasMenuItems } from './canvas-menu-model'
import { allParents } from './geometry'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]

beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function maskFixture() {
  const doc = blank('Figma mask 6097')
  doc.schemaVersion = 4
  const base = node('rectangle', 0, 0, 80, 60)
  const top = node('ellipse', 20, 10, 80, 60)
  doc.nodes = { [base.id]: base, [top.id]: top }
  doc.pages[0].children = [base.id, top.id]
  return { doc, base, top }
}

test('Figma multi-selection mask selects the mask group, exposes mask type, and a second toggle dissolves it', async () => {
  const { doc, base, top } = maskFixture()
  editor = new Editor(doc)
  editor.select([base.id, top.id])
  await dispatchEditorCommand(editor, 'mask-selection')
  const masked = editor.state.doc
  const groupId = allParents(masked).get(base.id)!
  expect(allParents(masked).get(top.id)).toBe(groupId)
  expect(masked.nodes[groupId].name).toBe('蒙版组')
  expect(editor.state.selection).toEqual([groupId])
  expect(masked.nodes[base.id]).toMatchObject({ mask: true, maskType: 'alpha', maskChain: 'start' })
  expect(editor.state.message).toBe('用作蒙版')
  expect(canvasMenuItems(editor).find(item => item.command === 'mask-selection')?.label).toBe('移除蒙版')

  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} />
    </PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const quickMask = mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-mask"]')!
  expect(quickMask.getAttribute('aria-pressed')).toBe('true')
  expect(quickMask.getAttribute('aria-label')).toBe('移除蒙版')
  const maskType = mount.querySelector<HTMLButtonElement>('button[aria-label="蒙版类型"]')!
  expect(maskType).not.toBeNull()
  expect(maskType.querySelector('.app-select-label')?.textContent).toBe('透明度')
  await act(async () => { maskType.click() })
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="蒙版类型"]')!
  expect(menu).not.toBeNull()
  expect([...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.dataset.value)).toEqual(['alpha', 'outline', 'luminance'])
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-value="luminance"]')!.click() })
  expect(editor.state.doc.nodes[base.id]).toMatchObject({ mask: true, maskType: 'luminance', maskChain: 'start' })
  maskType.blur()

  await act(async () => {
    await dispatchEditorCommand(editor, 'mask-selection')
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const after = editor.state.doc
  expect(after.nodes[groupId]).toBeUndefined()
  expect(editor.state.message).toBe('移除蒙版')
  expect(allParents(after).get(base.id)).toBe(doc.pages[0].id)
  expect(after.pages[0].children).toEqual([base.id, top.id])
  expect(editor.state.selection).toEqual([base.id, top.id])
  expect(after.nodes[base.id]).toMatchObject({ mask: false })
  expect(after.nodes[base.id].maskType).toBeUndefined()
  expect(after.nodes[base.id].maskChain).toBeUndefined()
  expect(mount.querySelector('button[aria-label="蒙版类型"]')).toBeNull()
})

test('Figma Layers section jump renders the icon trigger popup with contained overlay CSS', async () => {
  const doc = blank('Section jump 6097')
  doc.schemaVersion = 4
  const section = node('section', 0, 0, 300, 220)
  section.name = '封面'
  doc.nodes[section.id] = section
  doc.pages[0].children = [section.id]
  editor = new Editor(doc)
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}>
      <Layers editor={editor} showPages={false} />
    </PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const jump = mount.querySelector('.layer-heading > .sketch-section-jump')
  expect(jump).not.toBeNull()
  expect(jump?.querySelector('svg')).not.toBeNull()
  const trigger = jump?.querySelector<HTMLButtonElement>('button.app-select-trigger[aria-label="转到分区…"]')
  expect(trigger).not.toBeNull()
  expect(jump?.querySelector('select')).toBeNull()
  await act(async () => { trigger?.click() })
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="转到分区…"]')
  expect(menu).not.toBeNull()
  const options = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])].map(option => option.textContent)
  expect(options).toContain('封面')
  const sectionOption = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
    .find(option => option.textContent === '封面')
  expect(sectionOption).toBeDefined()
  await act(async () => { sectionOption?.click(); await Promise.resolve() })
  expect(editor.state.selection).toContain(section.id)

  const sketchCss = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
  const figmaCss = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')
  expect(sketchCss).not.toContain('.sketch-section-jump select {')
  expect(sketchCss).toContain('.sketch-section-jump > .app-select { position: absolute; inset: 0;')
  expect(sketchCss).toContain('.sketch-section-jump > .app-select > .app-select-trigger {')
  expect(sketchCss).toContain('overflow: hidden; box-sizing: border-box;')
  expect(figmaCss).toContain('.editor-shell[data-ui-mode="figma"] .layer-heading > .sketch-section-jump')
  expect(figmaCss).toContain('height: 24px;')
})
