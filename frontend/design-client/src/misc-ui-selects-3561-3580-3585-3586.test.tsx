// @vitest-environment jsdom
// Regression contracts for #3561 #3580 #3585 #3586: the scale inspector
// scale preset, batch rename numbering position, animation panel current animation and Sketch zoom menu
// pixel preview dropdowns use the app-owned AppSelect listbox in both layouts
// instead of an OS-native <select> popup on Linux Electron.
// jsdom DOM contracts only: no real Linux Electron window or pixel/visual
// acceptance was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AnimationPanel } from './AnimationPanel'
import { BatchRenameDialog } from './BatchRenameDialog'
import { createClip } from './animation'
import { closeBatchRename } from './batch-rename-session'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { ScaleInspector } from './ScaleInspector'
import { selectionScaleFrame } from './selection-scale'
import { ViewControls } from './ViewControls'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="mock-kernel-surface" />,
}))
vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = vi.fn()
    dispose = vi.fn()
  },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  if (editor) {
    closeBatchRename(editor)
    editor.dispose()
    editor = undefined
  }
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function trigger(scope: ParentNode, label: string) {
  return scope.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
}

function triggerLabel(button: HTMLButtonElement) {
  return button.querySelector('.app-select-label')!.textContent
}

function menu(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

function options(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => ({
    value: option.dataset.value,
    label: option.textContent,
    selected: option.getAttribute('aria-selected'),
    disabled: option.disabled,
  }))
}

async function press(target: HTMLElement, key: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

test('#3561 #3580 #3585 #3586 target sources use AppSelect instead of native selects', () => {
  const read = (file: string) => readFileSync(new FileURL(`./${file}`, import.meta.url), 'utf8')
  expect(read('ScaleInspector.tsx')).toContain('<AppSelect')
  expect(read('ScaleInspector.tsx')).not.toContain('<select')
  expect(read('BatchRenameDialog.tsx')).toContain('<AppSelect')
  expect(read('BatchRenameDialog.tsx')).not.toContain('<select')
  expect(read('ViewControls.tsx')).toContain('<AppSelect')
  expect(read('ViewControls.tsx')).not.toContain('<select')
  expect(read('AnimationPanel.tsx')).toContain("ariaLabel={tr('当前动画')}")
  expect(read('AnimationPanel.tsx')).not.toContain("aria-label={tr('当前动画')}")
})

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3561 ${uiMode} scale preset is an app listbox and scales once`, async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const doc = blank('scale presets')
    const shape = node('rectangle', 10, 20, 100, 80)
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor = new Editor(doc)
    editor.select([shape.id])
    editor.set({ tool: 'scale' })
    await act(async () => root!.render(<ScaleInspector editor={editor!} />))

    const panel = host!.querySelector<HTMLElement>('.scale-inspector')!
    expect(panel.querySelector('select')).toBeNull()
    const preset = trigger(panel, '倍率预设')!
    expect(preset).not.toBeNull()
    expect(preset.getAttribute('aria-expanded')).toBe('false')
    expect(triggerLabel(preset)).toBe('预设')

    await act(async () => preset.click())
    expect(preset.getAttribute('aria-expanded')).toBe('true')
    const list = menu('倍率预设')!
    expect(list).not.toBeNull()
    expect(list.className).toContain('app-select-menu')
    const expectedPresets = uiMode === 'sketch'
      ? [
          ['', '预设', 'true'],
          ['0.5', '50%', 'false'],
          ['0.75', '75%', 'false'],
          ['1', '100%', 'false'],
          ['1.5', '150%', 'false'],
          ['2', '200%', 'false'],
          ['3', '300%', 'false'],
          ['4', '400%', 'false'],
        ]
      : [
          ['', '预设', 'true'],
          ['0.5', '0.5x', 'false'],
          ['0.75', '0.75x', 'false'],
          ['1', '1x', 'false'],
          ['1.5', '1.5x', 'false'],
          ['2', '2x', 'false'],
          ['3', '3x', 'false'],
          ['4', '4x', 'false'],
        ]
    expect(options(list).map(option => [option.value, option.label, option.selected])).toEqual(expectedPresets)

    const before = editor.state.doc
    await press(preset, 'Escape')
    expect(menu('倍率预设')).toBeNull()
    expect(editor.state.doc).toBe(before)
    expect(editor.state.tool).toBe('scale')
    expect(triggerLabel(preset)).toBe('预设')

    await act(async () => preset.click())
    expect(menu('倍率预设')).not.toBeNull()
    await act(async () => preset.click())
    expect(menu('倍率预设')).toBeNull()
    expect(editor.state.doc).toBe(before)
    expect(triggerLabel(preset)).toBe('预设')

    await act(async () => preset.click())
    await act(async () => {
      menu('倍率预设')!.querySelector<HTMLButtonElement>('[role="option"][data-value="2"]')!.click()
    })
    expect(menu('倍率预设')).toBeNull()
    expect(document.activeElement).toBe(preset)
    expect(triggerLabel(preset)).toBe('预设')
    const frame = selectionScaleFrame(editor.state.doc, editor.state.page, [shape.id])
    expect(frame.width).toBe(200)
    expect(frame.height).toBe(160)
    expect(editor.state.tool).toBe('scale')

    editor.undo()
    expect(editor.state.doc).toBe(before)
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const english = trigger(panel, 'Scale presets')!
    expect(english).not.toBeNull()
    expect(triggerLabel(english)).toBe('Preset')
    await act(async () => english.click())
    expect(options(menu('Scale presets')!).map(option => option.label)).toEqual(
      uiMode === 'sketch'
        ? ['Preset', '50%', '75%', '100%', '150%', '200%', '300%', '400%']
        : ['Preset', '0.5x', '0.75x', '1x', '1.5x', '2x', '3x', '4x'],
    )
    await press(english, 'Escape')
    expect(menu('Scale presets')).toBeNull()

    await act(async () => {
      editor!.set({ busy: true })
      root!.render(<ScaleInspector editor={editor!} />)
    })
    const busy = trigger(panel, 'Scale presets')!
    expect(busy).not.toBeNull()
    expect(busy.disabled).toBe(true)
    await act(async () => busy.click())
    expect(menu('Scale presets')).toBeNull()
    await act(async () => editor!.set({ busy: false }))
  })

  test(`#3580 ${uiMode} batch rename number position is an app listbox and updates preview`, async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const doc = blank('rename position')
    const first = node('rectangle')
    const second = node('rectangle')
    first.name = 'Item A'
    second.name = 'Item B'
    doc.nodes = { [first.id]: first, [second.id]: second }
    doc.pages[0].children = [first.id, second.id]
    editor = new Editor(doc)
    editor.select([first.id, second.id])
    await act(async () => root!.render(<BatchRenameDialog editor={editor!} />))
    await act(async () => { await dispatchEditorCommand(editor!, 'rename') })

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    const numbered = [...dialog.querySelectorAll<HTMLLabelElement>('.batch-rename-toggle')]
      .find(label => label.textContent === '添加连续编号')!.querySelector<HTMLInputElement>('input')!
    await act(async () => numbered.click())
    expect(dialog.querySelector('select')).toBeNull()

    const position = trigger(dialog, '编号位置')!
    expect(position).not.toBeNull()
    expect(position.getAttribute('role')).toBe('combobox')
    expect(triggerLabel(position)).toBe('名称之后')
    await act(async () => position.click())
    const list = menu('编号位置')!
    expect(list).not.toBeNull()
    expect(list.className).toContain('app-select-menu')
    expect(list.closest('[role="dialog"]')).toBe(dialog)
    expect(options(list).map(option => [option.value, option.label, option.selected])).toEqual([
      ['suffix', '名称之后', 'true'],
      ['prefix', '名称之前', 'false'],
    ])

    const before = editor.state.doc
    await press(position, 'Escape')
    expect(menu('编号位置')).toBeNull()
    expect(dialog.isConnected).toBe(true)
    expect(triggerLabel(position)).toBe('名称之后')
    expect(editor.state.doc).toBe(before)

    await act(async () => position.click())
    expect(menu('编号位置')).not.toBeNull()
    await act(async () => position.click())
    expect(menu('编号位置')).toBeNull()
    expect(triggerLabel(position)).toBe('名称之后')
    expect(editor.state.doc).toBe(before)

    await act(async () => position.click())
    await act(async () => {
      menu('编号位置')!.querySelector<HTMLButtonElement>('[role="option"][data-value="prefix"]')!.click()
    })
    expect(menu('编号位置')).toBeNull()
    expect(triggerLabel(position)).toBe('名称之前')
    expect(document.activeElement).toBe(position)
    expect([...dialog.querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent))
      .toEqual(['01 Item B', '02 Item A'])
    expect(editor.state.doc).toBe(before)

    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const english = trigger(dialog, 'Number position')!
    expect(english).not.toBeNull()
    expect(triggerLabel(english)).toBe('Before the name')
    await act(async () => english.click())
    expect(options(menu('Number position')!).map(option => option.label)).toEqual([
      'After the name', 'Before the name',
    ])
    await press(english, 'Escape')
    expect(menu('Number position')).toBeNull()

    await act(async () => {
      editor!.select([first.id])
      editor!.select([first.id, second.id])
    })
    expect(english.disabled).toBe(true)
    expect(menu('Number position')).toBeNull()
  })
}

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3585 ${uiMode} animation current clip is an app listbox with empty and multi-clip states`, async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const emptyDoc = blank('animation empty')
    const emptyShape = node('rectangle', 0, 0, 80, 60)
    emptyDoc.nodes[emptyShape.id] = emptyShape
    emptyDoc.pages[0].children = [emptyShape.id]
    editor = new Editor(emptyDoc)
    editor.select([emptyShape.id])
    await act(async () => root!.render(<AnimationPanel editor={editor!} onClose={() => {}} />))

    let panel = host!.querySelector<HTMLElement>('.animation-panel')!
    expect(panel.querySelector('select[aria-label="当前动画"]')).toBeNull()
    let current = trigger(panel, '当前动画')!
    expect(current).not.toBeNull()
    expect(triggerLabel(current)).toBe('尚未创建动画')
    await act(async () => current.click())
    const emptyList = menu('当前动画')!
    expect(emptyList).not.toBeNull()
    expect(emptyList.className).toContain('app-select-menu')
    expect(options(emptyList).map(option => [option.value, option.label, option.selected])).toEqual([
      ['', '尚未创建动画', 'true'],
    ])
    const emptyBefore = editor.state.doc
    await press(current, 'Escape')
    expect(menu('当前动画')).toBeNull()
    expect(editor.state.doc).toBe(emptyBefore)
    expect(triggerLabel(current)).toBe('尚未创建动画')
    await act(async () => current.click())
    expect(menu('当前动画')).not.toBeNull()
    await act(async () => current.click())
    expect(menu('当前动画')).toBeNull()
    expect(triggerLabel(current)).toBe('尚未创建动画')
    expect(editor.state.doc).toBe(emptyBefore)

    await act(async () => root!.render(null))
    editor.dispose()
    editor = undefined

    const doc = blank('animation clips')
    const shape = node('rectangle', 0, 0, 80, 60)
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const clipA = createClip(doc, doc.pages[0].id, [shape.id])
    clipA.name = 'Clip A'
    const clipB = createClip(doc, doc.pages[0].id, [shape.id])
    clipB.name = 'Clip B'
    doc.animations = [clipA, clipB]
    editor = new Editor(doc)
    editor.select([shape.id])
    await act(async () => root!.render(<AnimationPanel editor={editor!} onClose={() => {}} />))

    panel = host!.querySelector<HTMLElement>('.animation-panel')!
    current = trigger(panel, '当前动画')!
    expect(triggerLabel(current)).toBe('Clip A')
    await act(async () => current.click())
    const list = menu('当前动画')!
    expect(list).not.toBeNull()
    expect(options(list).map(option => [option.value, option.label, option.selected])).toEqual([
      [clipA.id, 'Clip A', 'true'],
      [clipB.id, 'Clip B', 'false'],
    ])
    const docBefore = editor.state.doc
    await press(current, 'Escape')
    expect(menu('当前动画')).toBeNull()
    expect(triggerLabel(current)).toBe('Clip A')
    expect(editor.state.doc).toBe(docBefore)

    await act(async () => current.click())
    await act(async () => {
      menu('当前动画')!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${clipB.id}"]`)!.click()
    })
    expect(menu('当前动画')).toBeNull()
    expect(triggerLabel(current)).toBe('Clip B')
    expect(document.activeElement).toBe(current)
    expect(panel.querySelector<HTMLInputElement>('input[aria-label="动画名称"]')!.value).toBe('Clip B')
    await act(async () => current.click())
    expect(menu('当前动画')).not.toBeNull()
    await act(async () => current.click())
    expect(menu('当前动画')).toBeNull()
    expect(triggerLabel(current)).toBe('Clip B')
    expect(editor.state.doc).toBe(docBefore)

    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const english = trigger(panel, 'Current animation')!
    expect(english).not.toBeNull()
    expect(triggerLabel(english)).toBe('Clip B')
    await act(async () => english.click())
    expect(options(menu('Current animation')!).map(option => option.label)).toEqual(['Clip A', 'Clip B'])
  })
}

test('#3586 sketch pixel preview is an app listbox and keeps keyboard selection working', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('pixel preview')
  const shape = node('rectangle')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, pixelPreview: 0 })
  await act(async () => {
    root!.render(<ViewControls editor={editor!} size={{ width: 1200, height: 800 }} fit={() => {}} />)
  })
  const controls = host!.querySelector<HTMLElement>('.canvas-controls')!
  const details = controls.querySelector<HTMLDetailsElement>('details.view-menu')!
  await act(async () => {
    details.open = true
    details.dispatchEvent(new Event('toggle'))
  })
  const menuBody = controls.querySelector<HTMLElement>('.view-menu-body')!
  expect(menuBody.querySelector('select')).toBeNull()
  const pixel = trigger(menuBody, '像素预览')!
  expect(pixel).not.toBeNull()
  expect(triggerLabel(pixel)).toBe('关闭 · 矢量')

  // ViewControls arrow-key capture must leave the AppSelect combobox alone.
  await press(pixel, 'ArrowDown')
  expect(menu('像素预览')).not.toBeNull()
  expect(pixel.getAttribute('aria-expanded')).toBe('true')
  await press(pixel, 'ArrowDown')
  const active = menu('像素预览')!.querySelector<HTMLButtonElement>('.app-select-option.is-active')!
  expect(active.dataset.value).toBe('1')
  await press(pixel, 'Enter')
  expect(menu('像素预览')).toBeNull()
  expect(editor.state.pixelPreview).toBe(1)
  expect(triggerLabel(pixel)).toBe('1×')

  await act(async () => editor!.set({ pixelPreview: 0 }))
  expect(triggerLabel(pixel)).toBe('关闭 · 矢量')
  await act(async () => pixel.click())
  const list = menu('像素预览')!
  expect(list).not.toBeNull()
  expect(list.className).toContain('app-select-menu')
  expect(options(list).map(option => [option.value, option.label, option.selected])).toEqual([
    ['0', '关闭 · 矢量', 'true'],
    ['1', '1×', 'false'],
    ['2', '2×', 'false'],
  ])
  const before = editor.state.pixelPreview
  await press(pixel, 'Escape')
  expect(menu('像素预览')).toBeNull()
  expect(editor.state.pixelPreview).toBe(before)
  expect(details.open).toBe(true)
  expect(triggerLabel(pixel)).toBe('关闭 · 矢量')

  await act(async () => pixel.click())
  expect(menu('像素预览')).not.toBeNull()
  await act(async () => pixel.click())
  expect(menu('像素预览')).toBeNull()
  expect(editor.state.pixelPreview).toBe(before)
  expect(triggerLabel(pixel)).toBe('关闭 · 矢量')

  await act(async () => pixel.click())
  await act(async () => {
    menu('像素预览')!.querySelector<HTMLButtonElement>('[role="option"][data-value="2"]')!.click()
  })
  expect(menu('像素预览')).toBeNull()
  expect(editor.state.pixelPreview).toBe(2)
  expect(editor.state.lastPixelPreview).toBe(2)
  expect(triggerLabel(pixel)).toBe('2×')
  expect(document.activeElement).toBe(pixel)

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  const english = trigger(menuBody, 'Pixel preview')!
  expect(english).not.toBeNull()
  expect(triggerLabel(english)).toBe('2×')
  await act(async () => english.click())
  expect(options(menu('Pixel preview')!).map(option => option.label)).toEqual([
    'Off · Vector', '1×', '2×',
  ])
})

test('#3586 figma pixel preview keeps its app-owned submenu without a native select', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('pixel preview figma')
  const shape = node('rectangle')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  await act(async () => {
    root!.render(<ViewControls editor={editor!} size={{ width: 1200, height: 800 }} fit={() => {}} />)
  })
  const menuBody = host!.querySelector<HTMLElement>('.view-menu-body')!
  expect(menuBody.querySelector('select')).toBeNull()
  const submenu = menuBody.querySelector<HTMLElement>('.pixel-preview-submenu')!
  expect(submenu).not.toBeNull()
  expect(submenu.querySelector('button')!.getAttribute('aria-haspopup')).toBe('menu')
  expect(trigger(menuBody, '像素预览')).toBeNull()
})
