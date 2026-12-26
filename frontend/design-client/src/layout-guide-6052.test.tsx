// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayoutGrid, node } from './model'
import { PendingEditContext } from './pending-edit-context'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  host?.remove()
  editor?.dispose()
  root = undefined; host = undefined; editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
})

function mountPanel(doc: ReturnType<typeof blank>, frameId: string, compact = false) {
  editor = new Editor(doc)
  editor.select([frameId])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const render = async () => {
    await act(async () => {
      root!.render(<Host />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
  }
  function Host() {
    const state = useSyncExternalStore(editor!.subscribe, editor!.snapshot)
    const frame = state.doc.nodes[frameId]
    return <PendingEditContext.Provider value={editor!}>
      {frame && <LayoutGuidePanel compact={compact} editor={editor!} frame={frame} ids={[frameId]} />}
    </PendingEditContext.Provider>
  }
  return { render, host }
}

test('#6052 layout guide fields expose layoutGrids variable slots and label start/end offset correctly', async () => {
  const doc = blank('Layout guide variables')
  doc.schemaVersion = 43
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.variables.count = { name: 'Grid count', kind: 'number', collection: 'theme', values: { Light: 8 } }
  doc.designSystem.variables.size = { name: 'Grid size', kind: 'number', collection: 'theme', values: { Light: 24 } }
  doc.designSystem.variables.gutter = { name: 'Grid gutter', kind: 'number', collection: 'theme', values: { Light: 16 } }
  doc.designSystem.variables.offset = { name: 'Grid offset', kind: 'number', collection: 'theme', values: { Light: 32 } }
  doc.designSystem.variables.color = { name: 'Grid color', kind: 'color', collection: 'theme', values: { Light: '#ff3366' } }
  const frame = node('frame', 0, 0, 400, 300)
  frame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', count: 12, gutter: 20, margin: 16, sectionSize: 24, color: '#ff0000', opacity: 0.1 }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const panel = mountPanel(doc, frame.id)
  await panel.render()
  const paths = [...panel.host.querySelectorAll<HTMLElement>('.layout-grid-editor [data-variable-path]')].map(el => el.dataset.variablePath)
  expect(paths).toEqual(expect.arrayContaining([
    'layoutGrids.0.count', 'layoutGrids.0.sectionSize', 'layoutGrids.0.gutterSize', 'layoutGrids.0.offset', 'layoutGrids.0.color',
  ]))
  expect(panel.host.querySelector('input[aria-label="边距"]')).not.toBeNull()
  await act(async () => {
    editor!.change('start alignment', draft => {
      draft.nodes[frame.id].layoutGrids = [{ ...draft.nodes[frame.id].layoutGrids![0], alignment: 'start' }]
    })
  })
  await panel.render()
  expect(panel.host.querySelector('input[aria-label="偏移"]')).not.toBeNull()
  expect(panel.host.querySelector('input[aria-label="边距"]')).toBeNull()

  // Binding the count field writes the engine's layoutGrids.<idx>.count path.
  const openCount = panel.host.querySelector<HTMLButtonElement>('button[aria-label="应用数量变量"]')!
  await act(async () => { openCount.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const option = document.body.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="count"]')!
  expect(option).not.toBeNull()
  await act(async () => { option.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(editor!.state.doc.nodes[frame.id].bindings?.['layoutGrids.0.count']).toBe('count')

  const openColor = panel.host.querySelector<HTMLButtonElement>('button[aria-label="应用网格颜色变量"]')!
  await act(async () => { openColor.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const colorOption = document.body.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="color"]')!
  expect(colorOption).not.toBeNull()
  await act(async () => { colorOption.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(editor!.state.doc.nodes[frame.id].bindings?.['layoutGrids.0.color']).toBe('color')
})

test('#7801 leaving the application closes the layout guide popover', async () => {
  const doc = blank(), frame = node('frame')
  frame.layoutGrids = [defaultLayoutGrid()]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const panel = mountPanel(doc, frame.id, true)
  await panel.render()
  act(() => panel.host.querySelector<HTMLButtonElement>('.layout-guide-trigger')!.click())
  expect(document.querySelector('.layout-guide-popover')).toBeTruthy()
  act(() => { window.dispatchEvent(new Event('blur')) })
  expect(document.querySelector('.layout-guide-popover')).toBeNull()
})
