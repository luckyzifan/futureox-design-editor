// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Inspector } from './Inspector'
import { acceptCanvasColor } from './canvas-color-picker'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { inspectorDockLeft, placeColorPopover } from './ColorPickerPopover'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
  host?.remove()
  host = null
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

function mount(editor: Editor, node: ReactNode = <Inspector editor={editor} />) {
  host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = 'figma'
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const content = document.createElement('div')
  content.className = 'properties-content'
  workspace.append(content)
  host.append(workspace)
  document.body.append(host)
  root = createRoot(content)
  act(() => { root!.render(<PendingEditContext.Provider value={editor}>{node}</PendingEditContext.Provider>) })
  return content
}

function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.getAttribute('aria-label') === label || item.textContent === label)
}

test('color popover docks to the inspector edge and ignores a full-bleed rect', () => {
  expect(placeColorPopover({ triggerLeft: 1218, triggerTop: 180, panelHeight: 420, viewportWidth: 1440, viewportHeight: 940, inspectorLeft: 1200 }))
    .toEqual({ left: 940, top: 180 })
  expect(940 + 252).toBeLessThanOrEqual(1200 - 8)
  expect(placeColorPopover({ triggerLeft: 1100, triggerTop: 700, panelHeight: 300, viewportWidth: 1200, viewportHeight: 800 }))
    .toEqual({ left: 840, top: 492 })
  const wide = document.createElement('div')
  wide.className = 'properties-workspace'
  wide.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  document.body.append(wide)
  expect(inspectorDockLeft(1100, 1200)).toBeUndefined()
  wide.getBoundingClientRect = () => ({ left: 1200, top: 0, right: 1440, bottom: 940, width: 240, height: 940, x: 1200, y: 0, toJSON() {} })
  expect(inspectorDockLeft(1218, 1440)).toBe(1200)
  expect(inspectorDockLeft(40, 1440)).toBeUndefined()
  wide.remove()
})

test('switching to a linear gradient keeps the popover open and replaces the solid readout', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Gradient popover')
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.fills = [paint('#d9d9d9')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editor.select([rect.id])
  const container = mount(editor)
  await act(async () => button('颜色')!.click())
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => button('渐变')!.click())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  expect(dialog).not.toBeNull()
  expect(dialog!.querySelector('[data-testid="popover-gradient-stops"]')).not.toBeNull()
  expect(dialog!.querySelector('button[aria-label="翻转渐变"]')).not.toBeNull()
  expect(dialog!.querySelector('button[aria-label="旋转渐变 90°"]')).not.toBeNull()
  expect(dialog!.querySelectorAll('.gradient-stop-thumb').length).toBeGreaterThanOrEqual(2)
  const fill = editor.state.doc.nodes[rect.id].fills[0]
  expect(fill.kind).toBe('linear')
  expect(fill.stops[0].color.toLowerCase()).toBe('#d9d9d9')
  expect(fill.stops).toEqual([
    { offset: 0, color: '#d9d9d9' },
    { offset: 1, color: '#d9d9d9' },
  ])
  expect(container.querySelector('.paint-gradient-name')!.textContent).toBe('线性渐变')
  expect(container.querySelector('.paint-inline-color')).toBeNull()
  expect(container.querySelector('.paint-color-row')!.textContent).not.toContain('D9D9D9')
  const angle = fill.angle
  await act(async () => button('旋转渐变 90°')!.click())
  expect(editor.state.doc.nodes[rect.id].fills[0].angle).toBe((angle + 90) % 360)
  const before = editor.state.doc.nodes[rect.id].fills[0].stops.map(stop => stop.color)
  await act(async () => button('翻转渐变')!.click())
  expect(editor.state.doc.nodes[rect.id].fills[0].stops.map(stop => stop.color)).toEqual([...before].reverse())
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true })))
  expect(editor.state.doc.nodes[rect.id].fills[0].stops.map(stop => stop.color)).toEqual(before)
  editor.dispose()
})

test.each(['figma', 'sketch'] as const)('%s admits gradients from imported solids without stored stops', async uiMode => {
  interfacePreference.set({ locale: 'zh-CN', uiMode })
  const doc = blank('Imported solid fill')
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.fills = [{ ...paint('#d9d9d9'), stops: [] }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    const container = mount(editor)
    host!.dataset.uiMode = uiMode
    await act(async () => container.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('.property-color-popover button[aria-label="渐变"]')?.click())
    for (const [label, kind] of [
      ['线性渐变', 'linear'], ['径向渐变', 'radial'], ['角度渐变', 'angular'], ['菱形渐变', 'diamond'],
    ]) {
      const kindButton = document.querySelector<HTMLButtonElement>(`.property-color-popover button[aria-label="${label}"]`)
      if (uiMode === 'sketch' && kind === 'diamond') {
        expect(kindButton).toBeNull()
        continue
      }
      await act(async () => kindButton?.click())
      expect(container.querySelector('.paint-gradient-name')?.textContent).toBe(label)
      expect(document.querySelectorAll('.property-color-popover .gradient-stop-thumb')).toHaveLength(2)
      const fill = editor.authoredDocument.nodes[rect.id].fills[0]
      expect(fill.kind).toBe(kind)
      expect(fill.stops[0]).toEqual({ offset: 0, color: '#d9d9d9' })
    }
  } finally { editor.dispose() }
})

test('a full ellipse shows 360 sweep and compact arc captions', () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Ellipse arc')
  const ellipse = node('ellipse', 10, 10, 80, 80)
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]
  const editor = new Editor(doc)
  editor.select([ellipse.id])
  const container = mount(editor)
  const sweep = container.querySelector<HTMLInputElement>('input[aria-label="圆弧扫过 °"]')!
  expect(sweep.value).toBe('360')
  const fields = container.querySelector('.ellipse-arc-fields')!
  expect(fields.querySelector('input[aria-label="圆弧起始 °"]')).not.toBeNull()
  expect(fields.querySelector('input[aria-label="圆环内径 %"]')).not.toBeNull()
  expect([...fields.querySelectorAll('.number-scrub')].map(item => item.textContent)).toEqual(['⌒', '◡', '◎'])
  editor.dispose()
})

test('#4492 an open ellipse arc exposes a corner-radius field while a full ellipse does not', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Open arc corner')
  const ellipse = node('ellipse', 10, 10, 120, 80)
  ellipse.arc = { startAngle: 0, sweepAngle: Math.PI, innerRadius: 0 }
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]
  const editor = new Editor(doc)
  try {
    editor.select([ellipse.id])
    const container = mount(editor)
    const input = container.querySelector<HTMLInputElement>('input[aria-label="圆角"]')
    expect(input).not.toBeNull()
    expect(input?.value).toBe('0')
    await act(async () => {
      input?.focus()
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, '12')
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(editor.state.doc.nodes[ellipse.id].cornerRadius).toBe(12)
    await act(async () => root?.unmount())
    root = null
    host?.remove()
    host = null
    editor.change('Close arc', draft => { draft.nodes[ellipse.id].arc = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0 } })
    const closed = mount(editor)
    expect(closed.querySelector<HTMLInputElement>('input[aria-label="圆角"]')).toBeNull()
  } finally {
    editor.dispose()
  }
})

test('multi-select fill stays one row and applies sampled colors to the selection in one undo', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Multi fill')
  const nodes = [0, 1, 2].map(index => {
    const rect = node('rectangle', index * 40, 0, 30, 30)
    rect.fills = [paint('#d9d9d9')]
    doc.nodes[rect.id] = rect
    return rect
  })
  doc.pages[0].children = nodes.map(item => item.id)
  const editor = new Editor(doc)
  editor.select(nodes.map(item => item.id))
  const container = mount(editor, <MultiSelectionInspector editor={editor} nodes={nodes.map(item => editor.state.doc.nodes[item.id])} />)
  const row = container.querySelector('.multi-fill-row')!
  expect(row.querySelector('.color-swatch-trigger')).not.toBeNull()
  expect(row.querySelector<HTMLInputElement>('.multi-fill-hex')!.value).toBe('D9D9D9')
  expect(row.querySelector('input[aria-label="填充 1 不透明度 %"]')).not.toBeNull()
  expect(row.querySelector('button[aria-label="隐藏填充 1"]')).not.toBeNull()
  expect(row.querySelector('button[aria-label="删除填充 1"]')).not.toBeNull()
  expect(container.querySelector('select[aria-label="填充 1 混合模式"]')).toBeNull()
  const blend = container.querySelector<HTMLButtonElement>('button[aria-label="填充 1 混合模式"]')!
  expect(blend.classList.contains('app-select-trigger')).toBe(true)
  expect(blend.closest('label')!.querySelector('span')!.textContent).toBe('填充 1 混合模式')
  expect(container.querySelector('.multi-appearance-row input[aria-label="透明度 %"]')).not.toBeNull()
  expect(container.querySelector('.multi-appearance-row .number-scrub')!.textContent).toBe('◐')
  const before = editor.authoredDocument
  await act(async () => row.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
  await act(async () => button('从画布取色')!.click())
  expect(editor.state.tool).toBe('eyedropper')
  await act(async () => acceptCanvasColor(editor, '#cc2211'))
  expect(nodes.map(n => editor.state.doc.nodes[n.id].fills[0].color)).toEqual(Array(3).fill('#cc2211'))
  await act(async () => { editor.undo() })
  expect(editor.authoredDocument).toEqual(before)
  editor.dispose()
})

test.each(['figma', 'sketch'] as const)('%s gradient insertion and drag have independent history with stale capture notification and true capture loss', async uiMode => {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  const doc = blank(), rect = node('rectangle', 0, 0, 96, 72)
  rect.fills = [{ ...paint('#ff0000'), kind: 'linear', stops: [0, .29, 1].map((offset, i) =>
    ({ offset, color: ['#ff0000', '#00ff00', '#0000ff'][i] })) }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editor.select([rect.id])
  mount(editor)
  const offsets = () => editor.state.doc.nodes[rect.id].fills[0].stops.map(stop => stop.offset)
  let capture: number | null = null
  const pointer = async (target: Element, type: string, clientX: number) => act(async () => {
    Object.assign(target, {
      setPointerCapture: (id: number) => { capture = id },
      hasPointerCapture: (id: number) => capture === id,
      releasePointerCapture: () => { capture = null },
    })
    const event = new MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 7 } })
    target.dispatchEvent(event)
  })
  try {
    await act(async () => button('颜色')!.click())
    const bar = document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')!
    bar.getBoundingClientRect = () => ({ left: 0, width: 100 } as DOMRect)
    await pointer(bar, 'pointerdown', 82)
    await pointer(bar, 'pointerup', 82)
    expect(offsets()).toEqual([0, .29, .82, 1])
    const thumb = bar.querySelectorAll('button')[1]
    await pointer(thumb, 'pointerdown', 29)
    await pointer(thumb, 'pointermove', 60)
    expect(capture).toBe(7)
    expect(offsets()).toEqual([0, .6, .82, 1])
    // The pending owner still holds capture; this notification is stale.
    await pointer(thumb, 'lostpointercapture', 60)
    await pointer(thumb, 'pointerup', 60)
    expect(offsets()).toEqual([0, .6, .82, 1])
    const committed = editor.authoredDocument
    const version = editor.state.version
    await pointer(thumb, 'pointerdown', 60)
    await pointer(thumb, 'pointermove', 75)
    expect(offsets()).toEqual([0, .75, .82, 1])
    capture = null
    await pointer(thumb, 'lostpointercapture', 75)
    await pointer(thumb, 'pointerup', 75)
    expect(editor.authoredDocument).toEqual(committed)
    expect(editor.state.version).toBe(version)
    expect(editor.interactionActive).toBe(false)
    await pointer(thumb, 'pointerdown', 60)
    await pointer(thumb, 'pointermove', 85)
    await pointer(thumb, 'pointercancel', 85)
    expect(offsets()).toEqual([0, .6, .82, 1])
    await pointer(thumb, 'pointerdown', 60)
    await pointer(thumb, 'pointermove', 85)
    await pointer(thumb, 'pointerup', 88)
    await pointer(thumb, 'lostpointercapture', 88)
    expect(offsets()).toEqual([0, .82, .88, 1])
    await act(async () => { editor.undo() })
    expect(offsets()).toEqual([0, .6, .82, 1])
    await act(async () => { editor.undo() })
    expect(offsets()).toEqual([0, .29, .82, 1])
    await act(async () => { editor.undo() })
    expect(offsets()).toEqual([0, .29, 1])
  } finally { editor.dispose() }
})
