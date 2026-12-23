// @vitest-environment jsdom
// Focused regression contract for Linux multi-select inspector dropdowns
// (#3551 #3553 #3556 #3557): text alignment, Sketch export presets, export
// scale and effect add use the in-app AppSelect listbox in both Figma and
// Sketch layouts instead of OS-native <select> popups. They keep option
// values, order, labels, mixed-state semantics and zh-CN/en copy, and state
// updates plus Escape/repeated-trigger dismissal still work.
// jsdom DOM contracts only: no Linux Electron window or visual acceptance.
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference, type InterfaceLocale, type UiMode } from './interface-preference'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { blank, defaultTextStyle, node, type DesignNode, type TextStyle } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function textNode(name: string, x: number, align: TextStyle['align']) {
  const item = node('text', x, 0, 120, 40)
  item.name = name
  item.text = name
  item.textStyle = { ...defaultTextStyle(), fontId: 'default', align }
  return item
}

/** The Inspector re-renders from the editor snapshot and passes fresh node
 * snapshots to MultiSelectionInspector; mirror that so labels follow edits. */
function InspectorHarness({ editor, ids }: { editor: Editor; ids: string[] }) {
  const { doc } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return <MultiSelectionInspector editor={editor} nodes={nodes} />
}

async function mountInspector(uiMode: UiMode, locale: InterfaceLocale, nodes: DesignNode[]) {
  interfacePreference.set({ uiMode, locale })
  const doc = blank('Multi-select inspector selects')
  for (const item of nodes) doc.nodes[item.id] = item
  doc.pages[0].children = nodes.map(item => item.id)
  editor = new Editor(doc)
  editor.select(nodes.map(item => item.id))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor!}>
        <InspectorHarness editor={editor!} ids={nodes.map(item => item.id)} />
      </PendingEditContext.Provider>,
    )
  })
  return { editor: editor!, host: host }
}

function trigger(label: string) {
  const button = host!.querySelector<HTMLButtonElement>(
    `button.app-select-trigger[aria-label="${label}"]`,
  )
  expect(button, `${label} trigger`).not.toBeNull()
  expect(button!.getAttribute('role')).toBe('combobox')
  expect(button!.getAttribute('aria-haspopup')).toBe('listbox')
  expect(host!.querySelector(`select[aria-label="${label}"]`), `${label} native select`).toBeNull()
  return button!
}

function labelOf(controlLabel: string) {
  return trigger(controlLabel).querySelector('.app-select-label')?.textContent ?? ''
}

function menuOf(controlLabel: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${controlLabel}"]`)
}

async function openMenu(controlLabel: string) {
  await act(async () => { trigger(controlLabel).click() })
  const menu = menuOf(controlLabel)
  expect(menu, `${controlLabel} listbox`).not.toBeNull()
  expect(menu!.className).toContain('app-select-menu')
  return menu!
}

function options(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
}

async function choose(controlLabel: string, value: string) {
  const menu = await openMenu(controlLabel)
  const option = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${controlLabel}=${value} option`).not.toBeNull()
  await act(async () => { option!.click() })
  expect(menuOf(controlLabel)).toBeNull()
}

async function assertEscapeAndRepeatDismiss(controlLabel: string, initialLabel: string) {
  // Repeated trigger click closes only the listbox.
  await openMenu(controlLabel)
  await act(async () => { trigger(controlLabel).click() })
  expect(menuOf(controlLabel)).toBeNull()
  expect(labelOf(controlLabel)).toBe(initialLabel)
  expect(trigger(controlLabel).getAttribute('aria-expanded')).toBe('false')

  // Escape closes only the listbox and restores focus, without changing state.
  await openMenu(controlLabel)
  await act(async () => {
    trigger(controlLabel).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(menuOf(controlLabel)).toBeNull()
  expect(labelOf(controlLabel)).toBe(initialLabel)
  expect(trigger(controlLabel).getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger(controlLabel))
}

test('#3551 multi-select text alignment is an app listbox in both layouts and updates every text layer', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    const founder = textNode('Founder', 0, 'center')
    const jemima = textNode('Jemima', 140, 'center')
    const mounted = await mountInspector(uiMode, 'zh-CN', [founder, jemima])

    expect(labelOf('文字对齐')).toBe('居中')
    expect(trigger('文字对齐').getAttribute('role')).toBe('combobox')
    expect(mounted.host.querySelector('select[aria-label="文字对齐"]')).toBeNull()

    const menu = await openMenu('文字对齐')
    expect(options(menu).map(option => option.dataset.value)).toEqual(['', 'start', 'center', 'end', 'justify'])
    expect(options(menu).map(option => option.textContent)).toEqual(['混合', '起始', '居中', '末尾', '两端对齐'])
    expect(options(menu).map(option => option.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false', 'false'])
    expect(options(menu).find(option => option.dataset.value === '')?.disabled).toBe(true)
    await act(async () => { options(menu)[2].click() })
    expect(menuOf('文字对齐')).toBeNull()

    await assertEscapeAndRepeatDismiss('文字对齐', '居中')
    expect(editor!.state.doc.nodes[founder.id].textStyle?.align).toBe('center')
    expect(editor!.state.doc.nodes[jemima.id].textStyle?.align).toBe('center')

    await choose('文字对齐', 'end')
    expect(labelOf('文字对齐')).toBe('末尾')
    expect(editor!.state.doc.nodes[founder.id].textStyle?.align).toBe('end')
    expect(editor!.state.doc.nodes[jemima.id].textStyle?.align).toBe('end')
    await act(async () => { editor!.undo() })
    // One batched undo restores both text layers together.
    expect(editor!.state.doc.nodes[founder.id].textStyle?.align).toBe('center')
    expect(editor!.state.doc.nodes[jemima.id].textStyle?.align).toBe('center')

    await act(async () => root!.unmount())
    root = undefined
    editor!.dispose()
    editor = undefined
    mounted.host.remove()
    host = undefined
  }
})

test('#3551 mixed text alignment starts on disabled 混合 and choosing align applies to the whole selection', async () => {
  const left = textNode('Founder', 0, 'start')
  const right = textNode('Jemima', 140, 'center')
  await mountInspector('figma', 'zh-CN', [left, right])

  expect(labelOf('文字对齐')).toBe('混合')
  const menu = await openMenu('文字对齐')
  expect(options(menu)[0].dataset.value).toBe('')
  expect(options(menu)[0].getAttribute('aria-selected')).toBe('true')
  expect(options(menu)[0].disabled).toBe(true)
  expect(options(menu)[1].disabled).toBe(false)
  await act(async () => { options(menu)[3].click() })
  expect(menuOf('文字对齐')).toBeNull()
  expect(labelOf('文字对齐')).toBe('末尾')
  expect(editor!.state.doc.nodes[left.id].textStyle?.align).toBe('end')
  expect(editor!.state.doc.nodes[right.id].textStyle?.align).toBe('end')
})

test('#3551 English text alignment listbox keeps its copy', async () => {
  const founder = textNode('Founder', 0, 'center')
  const jemima = textNode('Jemima', 140, 'center')
  await mountInspector('sketch', 'en', [founder, jemima])

  expect(labelOf('Text alignment')).toBe('Center')
  const menu = await openMenu('Text alignment')
  expect(options(menu).map(option => option.textContent)).toEqual(['Mixed', 'Start', 'Center', 'End', 'Justify'])
  expect(options(menu)[0].disabled).toBe(true)
  expect(options(menu).map(option => option.dataset.value)).toEqual(['', 'start', 'center', 'end', 'justify'])
  await act(async () => { options(menu)[4].click() })
  expect(labelOf('Text alignment')).toBe('Justify')
  expect(editor!.state.doc.nodes[founder.id].textStyle?.align).toBe('justify')
  expect(editor!.state.doc.nodes[jemima.id].textStyle?.align).toBe('justify')
})

test('#3556 multi-select export scale is an app listbox in both layouts and applies the preset', async () => {
  for (const uiMode of ['sketch', 'figma'] as const) {
    const founder = textNode('Founder', 0, 'center')
    const jemima = textNode('Jemima', 140, 'center')
    const mounted = await mountInspector(uiMode, 'zh-CN', [founder, jemima])

    expect(trigger('所选图层导出倍率').getAttribute('role')).toBe('combobox')
    expect(mounted.host.querySelector('select[aria-label="所选图层导出倍率"]')).toBeNull()
    expect(labelOf('所选图层导出倍率')).toBe('倍率…')

    const menu = await openMenu('所选图层导出倍率')
    expect(options(menu).map(option => option.dataset.value)).toEqual([
      '', '0.5x', '0.75x', '1x', '1.5x', '2x', '3x', '4x', '512w', '512h',
    ])
    expect(options(menu).map(option => option.textContent)).toEqual([
      '倍率…', '0.5x', '0.75x', '1x', '1.5x', '2x', '3x', '4x', '512w', '512h',
    ])
    expect(options(menu)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => { options(menu)[0].click() })
    expect(menuOf('所选图层导出倍率')).toBeNull()
    expect(editor!.state.doc.nodes[founder.id].exportSettings).toBeUndefined()

    await assertEscapeAndRepeatDismiss('所选图层导出倍率', '倍率…')
    expect(editor!.state.doc.nodes[founder.id].exportSettings).toBeUndefined()
    expect(editor!.state.doc.nodes[jemima.id].exportSettings).toBeUndefined()

    await choose('所选图层导出倍率', '2x')
    expect(labelOf('所选图层导出倍率')).toBe('倍率…')
    for (const id of [founder.id, jemima.id]) {
      expect(editor!.state.doc.nodes[id].exportSettings?.[0]).toMatchObject({ format: 'png', scale: 2, suffix: '@2x' })
    }

    await act(async () => root!.unmount())
    root = undefined
    editor!.dispose()
    editor = undefined
    mounted.host.remove()
    host = undefined
  }
})

test('#3556 English export scale listbox keeps its copy in Figma layout', async () => {
  const founder = textNode('Founder', 0, 'center')
  const jemima = textNode('Jemima', 140, 'center')
  await mountInspector('figma', 'en', [founder, jemima])

  expect(labelOf('Export scale for selection')).toBe('Scale…')
  const menu = await openMenu('Export scale for selection')
  expect(options(menu).map(option => option.textContent)).toEqual([
    'Scale…', '0.5x', '0.75x', '1x', '1.5x', '2x', '3x', '4x', '512w', '512h',
  ])
  await act(async () => { options(menu)[5].click() })
  expect(labelOf('Export scale for selection')).toBe('Scale…')
  expect(editor!.state.doc.nodes[founder.id].exportSettings?.[0]).toMatchObject({ scale: 2, suffix: '@2x' })
})

test('#3553 Sketch multi-select export presets is an app listbox and applies the preset', async () => {
  const founder = textNode('Founder', 0, 'center')
  const jemima = textNode('Jemima', 140, 'center')
  const mounted = await mountInspector('sketch', 'zh-CN', [founder, jemima])

  expect(trigger('所选图层导出预设').getAttribute('role')).toBe('combobox')
  expect(mounted.host.querySelector('select[aria-label="所选图层导出预设"]')).toBeNull()
  expect(labelOf('所选图层导出预设')).toBe('预设…')

  const menu = await openMenu('所选图层导出预设')
  expect(options(menu).map(option => option.dataset.value)).toEqual(['', 'ios', 'android', 'web'])
  expect(options(menu).map(option => option.textContent)).toEqual([
    '预设…', 'iOS (@1x/@2x/@3x)', 'Android (mdpi–xxxhdpi)', 'Web (1x/2x WebP+PNG)',
  ])
  expect(options(menu)[0].getAttribute('aria-selected')).toBe('true')
  await act(async () => { options(menu)[0].click() })
  expect(menuOf('所选图层导出预设')).toBeNull()
  expect(editor!.state.doc.nodes[founder.id].exportSettings).toBeUndefined()

  await assertEscapeAndRepeatDismiss('所选图层导出预设', '预设…')
  expect(editor!.state.doc.nodes[founder.id].exportSettings).toBeUndefined()
  expect(editor!.state.doc.nodes[jemima.id].exportSettings).toBeUndefined()

  await choose('所选图层导出预设', 'ios')
  expect(labelOf('所选图层导出预设')).toBe('预设…')
  for (const id of [founder.id, jemima.id]) {
    const settings = editor!.state.doc.nodes[id].exportSettings ?? []
    expect(settings.map(item => [item.format, item.scale, item.suffix])).toEqual([
      ['png', 1, ''], ['png', 2, '@2x'], ['png', 3, '@3x'],
    ])
  }
})

test('#3553 English export presets listbox keeps its copy in both Sketch and Figma layouts (#4645)', async () => {
  const founder = textNode('Founder', 0, 'center')
  const jemima = textNode('Jemima', 140, 'center')
  await mountInspector('sketch', 'en', [founder, jemima])

  expect(labelOf('Export presets for selection')).toBe('Presets…')
  const menu = await openMenu('Export presets for selection')
  expect(options(menu).map(option => option.textContent)).toEqual([
    'Presets…', 'iOS (@1x/@2x/@3x)', 'Android (mdpi–xxxhdpi)', 'Web (1x/2x WebP+PNG)',
  ])
  await act(async () => { options(menu)[1].click() })
  expect(labelOf('Export presets for selection')).toBe('Presets…')
  expect(editor!.state.doc.nodes[founder.id].exportSettings?.map(item => item.scale)).toEqual([1, 2, 3])

  await act(async () => root!.unmount())
  root = undefined
  editor!.dispose()
  editor = undefined
  host!.remove()
  host = undefined

  await mountInspector('figma', 'en', [founder, jemima])
  expect(host!.querySelector('button[aria-label="Export presets for selection"]')).not.toBeNull()
  expect(host!.querySelector('select[aria-label="Export presets for selection"]')).toBeNull()
})

test('#3557 multi-select effect add is an app listbox in both layouts and adds the chosen effect', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    const founder = textNode('Founder', 0, 'center')
    const jemima = textNode('Jemima', 140, 'center')
    const mounted = await mountInspector(uiMode, 'zh-CN', [founder, jemima])

    expect(trigger('添加效果').getAttribute('role')).toBe('combobox')
    expect(mounted.host.querySelector('select[aria-label="添加效果"]')).toBeNull()
    expect(labelOf('添加效果')).toBe('＋ 添加')

    const menu = await openMenu('添加效果')
    const expected = uiMode === 'figma' ? [
      ['shadow', '投影'], ['inner-shadow', '内阴影'], ['blur', '图层模糊'], ['background-blur', '背景模糊'],
      ['glass', '玻璃'], ['noise', '噪声'], ['texture', '纹理'],
    ] : [
      ['shadow', '投影'], ['inner-shadow', '内阴影'], ['background-blur', '背景模糊'],
      ['glass', '玻璃'], ['noise', '噪声'], ['texture', '纹理'], ['color-controls', '颜色调整'],
      ['gaussian-blur', '图层模糊'], ['motion-blur', '运动和缩放模糊'],
    ]
    expect(options(menu).map(option => [option.dataset.value, option.textContent])).toEqual(expected)
    expect(options(menu).every(option => !option.disabled)).toBe(true)
    expect(options(menu).some(option => option.getAttribute('aria-selected') === 'true')).toBe(false)
    await act(async () => { trigger('添加效果').click() })
    expect(menuOf('添加效果')).toBeNull()
    expect(editor!.state.doc.nodes[founder.id].effects).toEqual([])

    await assertEscapeAndRepeatDismiss('添加效果', '＋ 添加')
    expect(editor!.state.doc.nodes[founder.id].effects).toEqual([])
    expect(editor!.state.doc.nodes[jemima.id].effects).toEqual([])

    await choose('添加效果', 'shadow')
    expect(labelOf('添加效果')).toBe('＋ 添加')
    expect(editor!.state.doc.nodes[founder.id].effects.map(item => item.kind)).toEqual(['shadow'])
    expect(editor!.state.doc.nodes[jemima.id].effects.map(item => item.kind)).toEqual(['shadow'])
    await act(async () => { editor!.undo() })
    expect(editor!.state.doc.nodes[founder.id].effects).toEqual([])
    expect(editor!.state.doc.nodes[jemima.id].effects).toEqual([])

    await act(async () => root!.unmount())
    root = undefined
    editor!.dispose()
    editor = undefined
    mounted.host.remove()
    host = undefined
  }
})

test('#3557 English effect add listbox keeps its copy in Sketch layout', async () => {
  const founder = textNode('Founder', 0, 'center')
  const jemima = textNode('Jemima', 140, 'center')
  await mountInspector('sketch', 'en', [founder, jemima])

  expect(labelOf('Add effect')).toBe('＋ Add')
  const menu = await openMenu('Add effect')
  expect(options(menu).map(option => option.textContent)).toEqual([
    'Drop shadow', 'Inner shadow', 'Background blur', 'Glass', 'Noise',
    'Texture', 'Color adjustments', 'Layer blur', 'Motion & Zoom Blur',
  ])
  await act(async () => { options(menu)[0].click() })
  expect(labelOf('Add effect')).toBe('＋ Add')
  expect(editor!.state.doc.nodes[founder.id].effects.map(item => item.kind)).toEqual(['shadow'])
  expect(editor!.state.doc.nodes[jemima.id].effects.map(item => item.kind)).toEqual(['shadow'])
})

test('#5445 multi-select export scale updates every executable preset row and leaves Figma vector presets fixed', async () => {
  const founder = textNode('Founder', 0, 'start')
  founder.exportSettings = [
    { id: 'one', format: 'png', scale: 1, suffix: '' },
    { id: 'two', format: 'png', scale: 2, suffix: '@2x' },
    { id: 'vector', format: 'svg', scale: 1, suffix: '.svg' },
  ]
  const jemima = textNode('Jemima', 140, 'start')
  jemima.exportSettings = [{ id: 'jpg', format: 'jpeg', scale: 1, suffix: '' }]
  await mountInspector('figma', 'zh-CN', [founder, jemima])

  await choose('所选图层导出倍率', '3x')
  expect(editor!.state.doc.nodes[founder.id].exportSettings).toMatchObject([
    { format: 'png', scale: 3, suffix: '@3x' },
    { format: 'png', scale: 3, suffix: '@3x' },
    { format: 'svg', scale: 1, suffix: '.svg' },
  ])
  expect(editor!.state.doc.nodes[jemima.id].exportSettings).toMatchObject([
    { format: 'jpeg', scale: 3, suffix: '@3x' },
  ])
})

test('#5381 nested selection edits in frame coordinates and clean step fields route undo to the document', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Nested inspector')
  const frame = node('frame', 100, 120, 500, 400)
  const group = node('group', 200, 50, 100, 100)
  const a = node('rectangle', 210, 70, 30, 30)
  const b = node('rectangle', 10, 20, 30, 30)
  doc.pages[0].children = [frame.id]
  frame.children = [a.id, group.id]
  group.children = [b.id]
  for (const layer of [frame, group, a, b]) doc.nodes[layer.id] = layer
  const current = editor = new Editor(doc)
  const ids = [b.id, a.id]
  current.select(ids)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(
    <PendingEditContext.Provider value={current}><InspectorHarness editor={current} ids={ids} /></PendingEditContext.Provider>,
  ))
  const field = (axis: string) => host!.querySelector<HTMLInputElement>('input[aria-label="' + axis + '"]')!
  const x = field('X')
  expect(x.value).toBe('210')
  expect(field('Y').value).toBe('70')
  const key = async (key: string, metaKey = false) => {
    await act(async () => { x.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey, bubbles: true, cancelable: true })) })
  }
  const positions = () => ids.map(id => current.authoredDocument.nodes[id].transform[4])
  await act(async () => x.focus())
  await key('Enter')
  expect(positions()).toEqual([10, 210])
  expect(current.canUndo).toBe(false)
  await act(async () => x.focus())
  for (let step = 1; step <= 3; step++) {
    await key('ArrowUp')
    expect(positions()).toEqual([10 + step, 210 + step])
  }
  await key('z', true)
  expect(positions()).toEqual([12, 212])
  await act(async () => dispatchEditorCommand(current, 'undo'))
  expect(positions()).toEqual([11, 211])
  await key('z', true)
  expect(positions()).toEqual([10, 210])
  expect(current.canUndo).toBe(false)
  await act(async () => dispatchEditorCommand(current, 'redo'))
  expect(positions()).toEqual([11, 211])
  await act(async () => {
    x.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(x, '+10r')
    x.dispatchEvent(new Event('input', { bubbles: true }))
    x.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(positions()).toEqual([1, 201])
  await act(async () => current.undo())
  expect(positions()).toEqual([11, 211])
})
