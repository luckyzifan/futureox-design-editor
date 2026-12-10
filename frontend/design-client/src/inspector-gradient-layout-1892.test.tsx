// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Inspector } from './Inspector'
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
  await act(async () => button('线性渐变')!.click())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  expect(dialog).not.toBeNull()
  expect(dialog!.querySelector('[data-testid="popover-gradient-stops"]')).not.toBeNull()
  expect(dialog!.querySelector('button[aria-label="翻转渐变"]')).not.toBeNull()
  expect(dialog!.querySelector('button[aria-label="旋转渐变 90°"]')).not.toBeNull()
  expect(dialog!.querySelectorAll('.gradient-stop-thumb').length).toBeGreaterThanOrEqual(2)
  const fill = editor.state.doc.nodes[rect.id].fills[0]
  expect(fill.kind).toBe('linear')
  expect(fill.stops[0].color.toLowerCase()).toBe('#d9d9d9')
  expect(fill.stops).toEqual(rect.fills[0].stops)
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
