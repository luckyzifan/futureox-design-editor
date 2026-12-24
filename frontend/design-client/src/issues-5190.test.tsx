// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { AssetsPanel } from './AssetsPanel'
import { ComponentPanel } from './ComponentPanel'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { blank, defaultLayoutGrid, node, uid, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { insertInstance } from './components'
import { quickInsertEntries, runCommandSearch } from './command-search'
import { interfacePreference } from './interface-preference'
import type { ShortcutContext } from './shortcut-profiles'

const editors: Editor[] = []
let host: HTMLDivElement
let root: Root

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('Issue #5190', () => {
  test('5190.1: component-set context menu renames the set and deletes all variants', async () => {
    const doc = blank('Component set actions')
    const set = node('frame', 0, 0, 240, 120)
    set.name = 'PillSet'
    set.componentSet = true
    const first = node('frame', 10, 10, 100, 40)
    first.name = 'State=Off'
    first.component = { variants: { State: 'Off' }, properties: {} }
    const second = node('frame', 120, 10, 100, 40)
    second.name = 'State=On'
    second.component = { variants: { State: 'On' }, properties: {} }
    set.children = [first.id, second.id]
    for (const item of [set, first, second]) doc.nodes[item.id] = item
    doc.pages[0].children = [set.id]
    const editor = makeEditor(doc)
    await act(async () => {
      root.render(<AssetsPanel editor={editor} />)
    })

    const openSetMenu = async () => {
      const card = host.querySelector<HTMLButtonElement>('[data-testid="component-set-group"] .component-asset')
      expect(card).not.toBeNull()
      await act(async () => {
        card?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60, button: 2 }))
      })
    }

    await openSetMenu()
    const rename = document.querySelector<HTMLButtonElement>('[data-menu-command="rename-component"]')
    expect(rename).not.toBeNull()
    await act(async () => rename?.click())
    const form = host.querySelector<HTMLElement>('[data-testid="asset-rename-form"]')
    expect(form).not.toBeNull()
    const input = form?.querySelector<HTMLInputElement>('input')
    expect(input?.value).toBe('PillSet')
    await act(async () => {
      if (input) setInputValue(input, 'PillSetRenamed')
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[set.id].name).toBe('PillSetRenamed')
    expect(host.querySelector('[data-testid="asset-rename-form"]')).toBeNull()

    await openSetMenu()
    const remove = document.querySelector<HTMLButtonElement>('[data-menu-command="delete-component"]')
    expect(remove).not.toBeNull()
    await act(async () => remove?.click())
    expect(editor.state.doc.nodes[set.id]).toBeUndefined()
    expect(editor.state.doc.nodes[first.id]).toBeUndefined()
    expect(editor.state.doc.nodes[second.id]).toBeUndefined()
  })

  test('5190.2: goToMain centers the real rotated world AABB in the viewport across pages', () => {
    const doc = blank('Locate rotated main components')
    const page1 = doc.pages[0]
    const page2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#f5f5f5' }
    doc.pages.push(page2)

    const rot180 = node('frame', 0, 0, 240, 140)
    rot180.name = 'RotMaster'
    rot180.transform = [-1, 0, 0, -1, 500, 500]
    rot180.component = { variants: {}, properties: {} }
    const rot90 = node('frame', 0, 0, 120, 60)
    rot90.name = 'Rot90'
    rot90.transform = [0, 1, -1, 0, 600, 100]
    rot90.component = { variants: {}, properties: {} }
    doc.nodes[rot180.id] = rot180
    doc.nodes[rot90.id] = rot90
    page1.children = [rot180.id, rot90.id]

    const instance180 = node('frame', 0, 0, 240, 140)
    instance180.name = 'RotMaster instance'
    instance180.instance = { componentId: rot180.id, overrides: {}, propertyValues: {} }
    const instance90 = node('frame', 0, 0, 120, 60)
    instance90.name = 'Rot90 instance'
    instance90.instance = { componentId: rot90.id, overrides: {}, propertyValues: {} }
    doc.nodes[instance180.id] = instance180
    doc.nodes[instance90.id] = instance90
    page2.children = [instance180.id, instance90.id]

    const editor = makeEditor(doc)
    editor.setViewportSize(1000, 800)
    editor.switchPage(page2.id)

    const expectCentered = (instanceId: string, box: { x: number; y: number; width: number; height: number }) => {
      editor.select([instanceId])
      editor.goToMain(instanceId)
      expect(editor.state.page).toBe(page1.id)
      const { view } = editor.state
      expect(view.zoom).toBe(1)
      expect((box.x + box.width / 2) * view.zoom + view.x).toBeCloseTo(500)
      expect((box.y + box.height / 2) * view.zoom + view.y).toBeCloseTo(400)
      expect(box.x * view.zoom + view.x).toBeGreaterThan(0)
      expect((box.x + box.width) * view.zoom + view.x).toBeLessThan(1000)
      expect(box.y * view.zoom + view.y).toBeGreaterThan(0)
      expect((box.y + box.height) * view.zoom + view.y).toBeLessThan(800)
    }

    expectCentered(instance180.id, { x: 260, y: 360, width: 240, height: 140 })
    expectCentered(instance90.id, { x: 540, y: 100, width: 60, height: 120 })
  })

  test('5190.3: instance swap search filters candidates without clearing the trigger label', async () => {
    const doc = blank('Instance swap search')
    const rot = node('frame', 0, 0, 160, 80)
    rot.name = 'RotMaster'
    rot.component = { variants: {}, properties: {} }
    const icon = node('frame', 0, 140, 80, 80)
    icon.name = 'IconMaster'
    icon.component = { variants: {}, properties: {} }
    doc.nodes[rot.id] = rot
    doc.nodes[icon.id] = icon
    doc.pages[0].children = [rot.id, icon.id]
    const instanceId = insertInstance(doc, rot.id, doc.pages[0].id, { x: 240, y: 0 })
    const editor = makeEditor(doc)
    editor.select([instanceId])
    await act(async () => {
      root.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} />)
    })

    const trigger = () => document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="替换组件"]')
    expect(trigger()?.textContent).toContain('RotMaster')
    // The swap search lives inside the single dropdown menu, not squeezed beside
    // the trigger in a 240px inspector row (#6098).
    expect(document.querySelector('[data-testid="instance-swap-search"]')).toBeNull()
    await act(async () => trigger()?.click())
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="替换组件"]')!
    expect(menu).not.toBeNull()
    const search = menu.querySelector<HTMLInputElement>('[data-testid="instance-swap-search"]')
    expect(search).not.toBeNull()
    await act(async () => {
      if (search) setInputValue(search, 'Icon')
    })
    expect(trigger()?.textContent).toContain('RotMaster')
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="替换组件"] [role="option"]')]
    expect(options.some(option => option.textContent?.includes('IconMaster'))).toBe(true)
    expect(options.some(option => option.textContent?.includes('RotMaster'))).toBe(false)
  })

  test('5190.4: Figma local library modal has one import entry and no Sketch-only empty-state copy', async () => {
    const editor = makeEditor(blank('Figma libraries'))
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><DesignTools editor={editor} onClose={() => {}} initialTab="libraries" /></PendingEditContext.Provider>)
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('添加本地 .sketch 库')
    expect(text).not.toContain('导入 / 更新组件库')
    expect(text).toContain('还没有组件库')
    const importButtons = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .filter(button => button.textContent?.trim() === '添加组件库…')
    expect(importButtons).toHaveLength(1)
    expect(document.querySelectorAll('[data-testid="sketch-library-file-input"]')).toHaveLength(1)
  })

  test('5190.5: quick insert disables layout-grid styles for unsupported layers and keeps them for containers', async () => {
    const doc = blank('Quick insert grid styles')
    doc.schemaVersion = 12
    doc.designSystem = emptySystem()
    doc.designSystem.styles.gridStyle = { name: 'GridStyle', kind: 'grid', value: [defaultLayoutGrid()] }
    const frame = node('frame', 0, 0, 200, 120)
    frame.name = 'GridFrame'
    const rect = node('rectangle', 0, 160, 200, 120)
    rect.name = 'PlainRect'
    const master = node('frame', 0, 320, 120, 80)
    master.name = 'GridComponent'
    master.component = { variants: {}, properties: {} }
    doc.nodes[frame.id] = frame
    doc.nodes[rect.id] = rect
    doc.nodes[master.id] = master
    doc.pages[0].children = [frame.id, rect.id, master.id]
    const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 320 })
    doc.nodes[instanceId].name = 'GridInstance'
    const editor = makeEditor(doc)
    const styleEntry = () => quickInsertEntries(editor, 'en').find(entry => entry.id === 'apply-style-gridStyle')
    const context: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }

    editor.select([rect.id])
    const rectEntry = styleEntry()
    expect(rectEntry?.disabled).toBe(true)
    expect(rectEntry?.reason).toBeTruthy()
    const beforeRect = editor.state.doc
    await runCommandSearch(editor, rectEntry!, context)
    expect(editor.state.doc).toBe(beforeRect)
    expect(editor.state.doc.nodes[rect.id].styleRefs?.layoutGrids).toBeUndefined()

    for (const id of [frame.id, master.id, instanceId]) {
      editor.select([id])
      const entry = styleEntry()
      expect(entry?.disabled, id).toBe(false)
      expect(entry?.reason, id).toBeUndefined()
      await runCommandSearch(editor, entry!, context)
      expect(editor.state.doc.nodes[id].styleRefs?.layoutGrids, id).toBe('gridStyle')
    }
  })
})
