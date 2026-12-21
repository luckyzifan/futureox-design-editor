// @vitest-environment jsdom
// Regression contracts for #3601 #3602 #3603 #3605: Sketch asset view source
// and thumbnail-size pickers plus the Sketch/Figma boolean-operation picker are
// app-owned AppSelect listboxes, never native <select> popups that Linux
// Electron draws as OS lists. jsdom DOM contracts only: no real Linux Electron
// window or pixel/visual acceptance was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { SketchComponentsView } from './SketchComponentsView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assetsDocument() {
  const doc = blank('Resource pickers')
  doc.schemaVersion = 4
  const local = node('frame', 0, 0, 80, 40)
  local.name = 'Local Button'
  local.component = { variants: {}, properties: {} }
  const external = node('frame', 120, 0, 80, 40)
  external.name = 'UIKit Card'
  external.component = { variants: {}, properties: {} }
  doc.nodes[local.id] = local
  doc.nodes[external.id] = external
  doc.pages[0].children = [local.id, external.id]
  doc.designSystem = emptySystem()
  doc.designSystem.libraries['lib-uikit'] = {
    name: 'UIKit',
    version: 1,
    digest: 'd1',
    componentIds: [external.id],
    nodeMap: { orig: external.id },
    pageId: doc.pages[0].id,
  }
  return { doc, local, external }
}

async function mountAssets(locale: 'zh-CN' | 'en') {
  interfacePreference.set({ locale, uiMode: 'sketch' })
  const { doc } = assetsDocument()
  const editor = makeEditor(doc)
  await act(async () => {
    root!.render(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="symbols"
        onCategory={() => {}}
        searchField={React.createRef<HTMLInputElement>()}
        onInsert={() => {}}
      />,
    )
  })
  return { editor, view: host!.querySelector<HTMLElement>('.sketch-components-view')! }
}

function listbox(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

async function openTrigger(trigger: HTMLButtonElement) {
  await act(async () => { trigger.click() })
}

async function pressEscape(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  })
}

describe('#3601 #3602 Sketch asset view resource source and thumbnail size', () => {
  test('source file has no native select for the asset view controls', () => {
    const source = readFileSync(new FileURL('./SketchComponentsView.tsx', import.meta.url), 'utf8')
    expect(source).toContain('<AppSelect')
    expect(source).not.toContain('<select')
  })

  test('#3601 source filter is an app listbox with library options, repeat-trigger and Escape dismissal, and filters assets', async () => {
    const { view } = await mountAssets('zh-CN')
    expect(view.querySelectorAll('select')).toHaveLength(0)
    const trigger = view.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-label')).toBe('资源来源')
    expect(trigger.textContent).toContain('全部资源库')
    expect(view.textContent).toContain('Local Button')
    expect(view.textContent).toContain('UIKit Card')

    await openTrigger(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const menu = listbox('资源来源')!
    expect(menu).not.toBeNull()
    expect(menu.classList.contains('app-select-menu')).toBe(true)
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['all', '全部资源库'],
      ['document', '当前文档'],
      ['lib-uikit', 'UIKit'],
    ])
    expect(options[0].getAttribute('aria-selected')).toBe('true')

    // Clicking the trigger again dismisses the list without changing the source.
    await openTrigger(trigger)
    expect(listbox('资源来源')).toBeNull()
    expect(trigger.textContent).toContain('全部资源库')
    expect(view.textContent).toContain('UIKit Card')

    // Escape dismisses the list without changing the source or the filter.
    await openTrigger(trigger)
    expect(listbox('资源来源')).not.toBeNull()
    await pressEscape(trigger)
    expect(listbox('资源来源')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('全部资源库')
    expect(view.textContent).toContain('Local Button')
    expect(view.textContent).toContain('UIKit Card')

    await openTrigger(trigger)
    await act(async () => {
      listbox('资源来源')!.querySelector<HTMLButtonElement>('[data-value="document"]')!.click()
    })
    expect(listbox('资源来源')).toBeNull()
    expect(trigger.textContent).toContain('当前文档')
    expect(view.textContent).toContain('Local Button')
    expect(view.textContent).not.toContain('UIKit Card')

    await openTrigger(trigger)
    await act(async () => {
      listbox('资源来源')!.querySelector<HTMLButtonElement>('[data-value="lib-uikit"]')!.click()
    })
    expect(trigger.textContent).toContain('UIKit')
    expect(view.textContent).not.toContain('Local Button')
    expect(view.textContent).toContain('UIKit Card')
  })

  test('#3601 #3602 English copy and option order are preserved', async () => {
    const { view } = await mountAssets('en')
    const source = view.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!
    expect(source.getAttribute('aria-label')).toBe('Component source')
    expect(source.textContent).toContain('All Libraries')
    await openTrigger(source)
    expect([...listbox('Component source')!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .map(option => [option.dataset.value, option.textContent])).toEqual([
      ['all', 'All Libraries'],
      ['document', 'Current Document'],
      ['lib-uikit', 'UIKit'],
    ])
    await pressEscape(source)

    const size = view.querySelector<HTMLButtonElement>('[data-testid="sketch-components-size"]')!
    expect(size.getAttribute('aria-label')).toBe('Thumbnail size')
    expect(size.textContent).toContain('Regular')
    await openTrigger(size)
    expect([...listbox('Thumbnail size')!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .map(option => [option.dataset.value, option.textContent])).toEqual([
      ['list', 'Compact'],
      ['grid', 'Regular'],
    ])
  })

  test('#3602 thumbnail size is an app listbox that updates view mode and ignores repeat-trigger/Escape dismissal', async () => {
    const { view } = await mountAssets('zh-CN')
    const trigger = view.querySelector<HTMLButtonElement>('[data-testid="sketch-components-size"]')!
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-label')).toBe('缩略图大小')
    expect(trigger.textContent).toContain('标准')
    expect(view.dataset.viewMode).toBe('grid')
    expect(view.querySelector('select[aria-label="缩略图大小"]')).toBeNull()

    await openTrigger(trigger)
    const menu = listbox('缩略图大小')!
    expect(menu.classList.contains('app-select-menu')).toBe(true)
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['list', '紧凑'],
      ['grid', '标准'],
    ])
    expect(options[1].getAttribute('aria-selected')).toBe('true')

    await openTrigger(trigger)
    expect(listbox('缩略图大小')).toBeNull()
    expect(trigger.textContent).toContain('标准')
    expect(view.dataset.viewMode).toBe('grid')

    await openTrigger(trigger)
    await pressEscape(trigger)
    expect(listbox('缩略图大小')).toBeNull()
    expect(trigger.textContent).toContain('标准')
    expect(view.dataset.viewMode).toBe('grid')

    await openTrigger(trigger)
    await act(async () => {
      listbox('缩略图大小')!.querySelector<HTMLButtonElement>('[data-value="list"]')!.click()
    })
    expect(listbox('缩略图大小')).toBeNull()
    expect(trigger.textContent).toContain('紧凑')
    expect(view.dataset.viewMode).toBe('list')
  })
})

describe('#3603 #3605 Sketch and Figma inspector boolean operation picker', () => {
  test('#3603 #4662 sketch boolean uses single segmented strip with Sketch terminology and app listbox for compound paths', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Boolean picker')
    doc.schemaVersion = 4
    const a = node('rectangle', 0, 0, 80, 80)
    const b = node('ellipse', 30, 30, 80, 80)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    dispatchEditorCommand(editor, 'boolean-union')
    const booleanId = editor.state.selection[0]
    expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('union')

    await act(async () => { root!.render(<Inspector editor={editor} />) })
    const section = host!.querySelector<HTMLElement>('[data-testid="boolean-inspector-section"]')!
    expect(section).not.toBeNull()
    expect(section.querySelectorAll('select')).toHaveLength(0)
    // Standard 4 boolean operations in Sketch show ONLY the segmented strip (no duplicate AppSelect below).
    expect(section.querySelector('button[role="combobox"]')).toBeNull()
    const stripButtons = [...section.querySelectorAll<HTMLButtonElement>('.boolean-op-strip button')]
    expect(stripButtons.map(btn => [btn.dataset.booleanOp, btn.textContent])).toEqual([
      ['union', '合并'],
      ['subtract', '减去'],
      ['intersect', '交集'],
      ['exclude', '差集'],
    ])
    expect(stripButtons[0].getAttribute('aria-pressed')).toBe('true')
    await act(async () => { stripButtons[1].click() })
    expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('subtract')
    expect(section.dataset.booleanOperation).toBe('subtract')

    // Compound paths still surface the AppSelect listbox (without native <select>) with Sketch labels.
    await act(async () => {
      editor.change('复合路径', draft => { draft.nodes[booleanId].booleanOperation = 'compoundEvenodd' })
    })
    const trigger = section.querySelector<HTMLButtonElement>('button[aria-label="布尔运算"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.textContent).toContain('复合路径（奇偶规则）')
    await openTrigger(trigger)
    const options = [...listbox('布尔运算')!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['compoundNonzero', '复合路径（非零绕组）'],
      ['compoundEvenodd', '复合路径（奇偶规则）'],
      ['union', '合并'],
      ['subtract', '减去'],
      ['intersect', '交集'],
      ['exclude', '差集'],
    ])
    await pressEscape(trigger)

    await act(async () => interfacePreference.set({ locale: 'en', uiMode: 'sketch' }))
    const enTrigger = section.querySelector<HTMLButtonElement>('button[aria-label="Boolean operation"]')!
    expect(enTrigger).not.toBeNull()
    expect(enTrigger.textContent).toContain('Compound path (even-odd)')
    await openTrigger(enTrigger)
    const enOptions = [...listbox('Boolean operation')!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(enOptions.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['compoundNonzero', 'Compound path (nonzero winding)'],
      ['compoundEvenodd', 'Compound path (even-odd)'],
      ['union', 'Union'],
      ['subtract', 'Subtract'],
      ['intersect', 'Intersect'],
      ['exclude', 'Exclude'],
    ])
    await pressEscape(enTrigger)
  })

  test('#3605 #4792 figma boolean uses the segmented strip for standard operations and a listbox only for compound paths', async () => {
    const uiMode = 'figma' as const
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const doc = blank('Boolean picker')
    doc.schemaVersion = 4
    const a = node('rectangle', 0, 0, 80, 80)
    const b = node('ellipse', 30, 30, 80, 80)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    dispatchEditorCommand(editor, 'boolean-union')
    const booleanId = editor.state.selection[0]
    expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('union')

    await act(async () => { root!.render(<Inspector editor={editor} />) })
    const section = host!.querySelector<HTMLElement>('[data-testid="boolean-inspector-section"]')!
    expect(section).not.toBeNull()
    expect(section.querySelectorAll('select')).toHaveLength(0)
    expect(section.querySelector('button[role="combobox"]')).toBeNull()
    const stripButtons = [...section.querySelectorAll<HTMLButtonElement>('.boolean-op-strip button')]
    expect(stripButtons.map(btn => [btn.dataset.booleanOp, btn.textContent])).toEqual([
      ['union', '联集'],
      ['subtract', '减去'],
      ['intersect', '相交'],
      ['exclude', '排除'],
    ])
    expect(stripButtons[0].getAttribute('aria-pressed')).toBe('true')
    await act(async () => { stripButtons[1].click() })
    expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('subtract')
    expect(section.dataset.booleanOperation).toBe('subtract')

    // Compound paths still surface the app listbox (without native <select>) and hide it again for standard ops.
    await act(async () => {
      editor.change('复合路径', draft => { draft.nodes[booleanId].booleanOperation = 'compoundEvenodd' })
    })
    const trigger = section.querySelector<HTMLButtonElement>('button[aria-label="布尔运算"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.textContent).toContain('复合路径（奇偶规则）')
    await openTrigger(trigger)
    const menu = listbox('布尔运算')!
    expect(menu).not.toBeNull()
    expect(menu.classList.contains('app-select-menu')).toBe(true)
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['compoundNonzero', '复合路径（非零绕组）'],
      ['compoundEvenodd', '复合路径（奇偶规则）'],
      ['union', '联集'],
      ['subtract', '减去'],
      ['intersect', '相交'],
      ['exclude', '排除'],
    ])
    expect(options[1].getAttribute('aria-selected')).toBe('true')

    // Repeat-trigger dismissal and Escape close only the list without changing the compound operation.
    await openTrigger(trigger)
    expect(listbox('布尔运算')).toBeNull()
    await openTrigger(trigger)
    await pressEscape(trigger)
    expect(listbox('布尔运算')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('compoundEvenodd')

    // Selecting a standard operation returns to the segmented strip.
    await openTrigger(trigger)
    await act(async () => {
      listbox('布尔运算')!.querySelector<HTMLButtonElement>('[data-value="union"]')!.click()
    })
    expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('union')
    expect(section.querySelector('button[role="combobox"]')).toBeNull()

    await act(async () => {
      editor.change('复合路径', draft => { draft.nodes[booleanId].booleanOperation = 'compoundEvenodd' })
    })
    await act(async () => interfacePreference.set({ locale: 'en', uiMode }))
    const enTrigger = section.querySelector<HTMLButtonElement>('button[aria-label="Boolean operation"]')!
    expect(enTrigger).not.toBeNull()
    expect(enTrigger.textContent).toContain('Compound path (even-odd)')
    await openTrigger(enTrigger)
    const enOptions = [...listbox('Boolean operation')!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(enOptions.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['compoundNonzero', 'Compound path (nonzero winding)'],
      ['compoundEvenodd', 'Compound path (even-odd)'],
      ['union', 'Union'],
      ['subtract', 'Subtract'],
      ['intersect', 'Intersect'],
      ['exclude', 'Exclude'],
    ])
    await pressEscape(enTrigger)
  })
})
