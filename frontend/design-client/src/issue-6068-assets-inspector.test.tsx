// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AssetsPanel } from './AssetsPanel'
import { componentPreviewShapes } from './component-chrome'
import { componentDragSnapshot, endComponentDrag } from './component-drag'
import { publishLibrary } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import {
  registerSketchLibrary,
  resetSketchLibraryRegistry,
} from './sketch-library-registry'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  mount?.remove()
  mount = undefined
  endComponentDrag()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function readCss(file: string) {
  return readFileSync(new URL(file, import.meta.url), 'utf8')
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function MultiHarness({ source, ids }: { source: Editor; ids: string[] }) {
  const state = useSyncExternalStore(source.subscribe, source.panelSnapshot)
  return <PendingEditContext.Provider value={source}>
    <MultiSelectionInspector editor={source} nodes={ids.map(id => state.doc.nodes[id]).filter(Boolean)} />
  </PendingEditContext.Provider>
}

test('Figma assets use component purple titles and source-faithful text, vector, gradient, and image previews', async () => {
  const figmaCss = readCss('./figma-editor-workspace.css')
  expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\] \.component-asset strong\s*\{[^}]*color:\s*var\(--figma-component-purple,\s*#9747ff\)/)

  const doc = blank('Asset previews')
  doc.schemaVersion = 16
  const comp = node('frame', 0, 0, 220, 140)
  comp.name = 'Primary Button'
  comp.component = { variants: {}, properties: {} }
  comp.fills = [paint('#ffffff')]
  const label = node('text', 20, 20, 140, 24)
  label.name = 'Label'
  label.text = 'Primary Button'
  label.fontSize = 16
  label.fills = [paint('#111827')]
  const star = node('star', 20, 60, 40, 40)
  star.name = 'Star'
  star.points = 5
  star.innerRadius = 0.5
  star.fills = [paint('#f59e0b')]
  const gradient = node('rectangle', 80, 60, 60, 40)
  gradient.name = 'Gradient'
  gradient.fills = [{
    ...paint('#ff0000', 'linear'),
    angle: 0,
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  const vector = node('vector', 150, 60, 40, 40)
  vector.name = 'Vector'
  vector.fills = [paint('#10b981')]
  vector.vectorGeometry = {
    fillRule: 'nonzero',
    fill: [{ move: [0, 0] }, { line: [40, 0] }, { line: [20, 40] }, 'close'],
  }
  const image = node('rectangle', 150, 10, 40, 40)
  image.name = 'Image'
  image.fills = [{
    ...paint('#9ca3af', 'image'),
    image: 'data:image/png;base64,iVBORw0KGgo=',
  }]
  comp.children = [label.id, star.id, gradient.id, vector.id, image.id]
  doc.nodes = Object.fromEntries([comp, label, star, gradient, vector, image].map(item => [item.id, item]))
  doc.pages[0].children = [comp.id]
  const ed = new Editor(doc)
  editor = ed

  const shapes = componentPreviewShapes(doc, comp.id)
  expect(shapes.some(shape => shape.kind === 'text' && shape.text === 'Primary Button')).toBe(true)
  expect(shapes.some(shape => shape.kind === 'path' && shape.path?.startsWith('M'))).toBe(true)
  expect(shapes.some(shape => shape.gradient?.stops.length === 2)).toBe(true)
  expect(shapes.some(shape => shape.image?.href === 'data:image/png;base64,iVBORw0KGgo=')).toBe(true)

  await act(async () => {
    root!.render(<PendingEditContext.Provider value={ed}><AssetsPanel editor={ed} /></PendingEditContext.Provider>)
  })
  const card = mount!.querySelector<HTMLElement>('.component-asset')!
  const preview = card.querySelector<SVGElement>('[data-testid="component-asset-preview"]')!
  expect(preview.querySelector('text')?.textContent).toBe('Primary Button')
  expect(preview.querySelector('path')?.getAttribute('d')).toMatch(/^M/)
  expect(preview.querySelector('linearGradient')?.querySelectorAll('stop')).toHaveLength(2)
  expect(preview.querySelector('image')?.getAttribute('href')).toBe('data:image/png;base64,iVBORw0KGgo=')
  expect(preview.innerHTML).not.toContain('#9747ff')
})

test('enabled local libraries render inline with previews, search, drag and click insertion', async () => {
  const source = blank('UIKit')
  source.schemaVersion = 4
  const libComp = node('frame', 0, 0, 120, 48)
  libComp.name = 'Lib Button'
  libComp.component = { variants: {}, properties: {} }
  libComp.fills = [paint('#ffffff')]
  const libLabel = node('text', 12, 12, 96, 24)
  libLabel.name = 'Lib Label'
  libLabel.text = 'Click'
  libLabel.fontSize = 14
  libLabel.fills = [paint('#111827')]
  libComp.children = [libLabel.id]
  source.nodes = { [libComp.id]: libComp, [libLabel.id]: libLabel }
  source.pages[0].children = [libComp.id]
  const pkg = await publishLibrary(source, 1, false)
  registerSketchLibrary({
    id: pkg.id, name: pkg.name, version: pkg.version, digest: pkg.digest, package: pkg, enabled: true,
  })

  const consumer = blank('Consumer')
  const local = node('frame', 0, 0, 100, 40)
  local.name = 'Local Card'
  local.component = { variants: {}, properties: {} }
  consumer.nodes[local.id] = local
  consumer.pages[0].children = [local.id]
  const ed = new Editor(consumer)
  editor = ed

  await act(async () => {
    root!.render(<PendingEditContext.Provider value={ed}><AssetsPanel editor={ed} /></PendingEditContext.Provider>)
  })
  const group = mount!.querySelector<HTMLElement>('[data-testid="component-library-group"]')!
  expect(group).not.toBeNull()
  expect(group.dataset.libraryId).toBe(pkg.id)
  expect(group.textContent).toContain(pkg.name)
  expect(group.textContent).toContain('Lib Button')
  expect(group.querySelector('[data-testid="component-asset-preview"] text')?.textContent).toBe('Click')
  expect(mount!.textContent).toContain('Local Card')
  expect(group.querySelectorAll('.component-asset')).toHaveLength(1)

  const search = mount!.querySelector<HTMLInputElement>('input[aria-label="搜索组件"]')!
  await act(async () => { setInputValue(search, 'lib button') })
  expect(mount!.querySelector('[data-testid="component-library-group"]')).not.toBeNull()
  await act(async () => { setInputValue(search, 'missing-component') })
  expect(mount!.querySelector('[data-testid="component-library-group"]')).toBeNull()
  expect(mount!.querySelector('.assets-empty')).not.toBeNull()
  await act(async () => { setInputValue(search, '') })

  const card = mount!.querySelector<HTMLButtonElement>('[data-library-id] .component-asset')!
  const transferData = new Map<string, string>()
  const dragEvent = new Event('dragstart', { bubbles: true, cancelable: true })
  Object.defineProperty(dragEvent, 'dataTransfer', {
    value: { setData: (key: string, value: string) => transferData.set(key, value), effectAllowed: '' },
  })
  await act(async () => { card.dispatchEvent(dragEvent) })
  const drag = componentDragSnapshot()
  expect(drag?.componentId).toBeTruthy()
  const localId = drag!.componentId
  expect(ed.state.doc.nodes[localId]?.component).toBeTruthy()
  expect(transferData.get('application/x-forma-component')).toBe(localId)
  endComponentDrag()

  const before = Object.keys(ed.state.doc.nodes).length
  await act(async () => { card.click() })
  expect(Object.keys(ed.state.doc.nodes).length).toBeGreaterThan(before)
  expect(Object.values(ed.state.doc.nodes).some(item => item.instance?.componentId === localId)).toBe(true)
})

test('multi-selection inspector keeps the 68px constraint box, collapses bounds and smoothing, and uses compact title-bar visibility/lock actions', async () => {
  const figmaCss = readCss('./figma-editor-workspace.css')
  expect(figmaCss).toMatch(/\.figma-constraints-body \.constraint-box\s*\{[^}]*width:\s*68px;[^}]*height:\s*68px;/)

  const doc = blank('Multi inspector')
  const frame = node('frame', 0, 0, 400, 300)
  const a = node('rectangle', 20, 20, 60, 60)
  const b = node('rectangle', 120, 30, 60, 60)
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frame.id]
  const ed = new Editor(doc)
  editor = ed
  ed.select([a.id, b.id])
  await act(async () => {
    root!.render(<MultiHarness source={ed} ids={[a.id, b.id]} />)
  })

  const disclosure = mount!.querySelector<HTMLDetailsElement>('details.figma-constraints-disclosure')!
  expect(disclosure).not.toBeNull()
  expect(disclosure.open).toBe(true)
  const box = disclosure.querySelector<HTMLElement>('.constraint-box')!
  expect(box).not.toBeNull()
  expect(box.querySelectorAll('.constraint-edge')).toHaveLength(5)
  expect(box.querySelectorAll('.constraint-center-axis')).toHaveLength(2)
  expect(disclosure.querySelector('.figma-constraints-badge')?.textContent).toBe('左侧 · 顶部')
  expect(disclosure.querySelectorAll('select')).toHaveLength(0)
  expect(disclosure.querySelectorAll('button[aria-haspopup="listbox"][aria-label="水平约束"]')).toHaveLength(1)
  expect(disclosure.querySelectorAll('button[aria-haspopup="listbox"][aria-label="垂直约束"]')).toHaveLength(1)

  await act(async () => { box.querySelector<HTMLButtonElement>('.edge-right')!.click() })
  expect(ed.state.doc.nodes[a.id].constraints).toMatchObject({ horizontal: 'end', vertical: 'start', referenceWidth: 400, referenceHeight: 300 })
  expect(ed.state.doc.nodes[b.id].constraints).toMatchObject({ horizontal: 'end', vertical: 'start', referenceWidth: 400, referenceHeight: 300 })
  expect(disclosure.querySelector('.figma-constraints-badge')?.textContent).toBe('右侧 · 顶部')
  await act(async () => { ed.undo() })
  expect(ed.state.doc.nodes[a.id].constraints).toBeUndefined()
  expect(ed.state.doc.nodes[b.id].constraints).toBeUndefined()

  await act(async () => { box.querySelector<HTMLButtonElement>('.edge-center-horizontal')!.click() })
  expect(ed.state.doc.nodes[a.id].constraints?.horizontal).toBe('center')
  expect(ed.state.doc.nodes[b.id].constraints?.horizontal).toBe('center')
  await act(async () => { box.querySelector<HTMLButtonElement>('.edge-center')!.click() })
  expect(ed.state.doc.nodes[a.id].constraints).toMatchObject({ horizontal: 'center', vertical: 'center' })
  expect(ed.state.doc.nodes[b.id].constraints).toMatchObject({ horizontal: 'center', vertical: 'center' })
  expect(disclosure.querySelector('.figma-constraints-badge')?.textContent).toBe('居中 · 居中')

  const minMax = mount!.querySelector<HTMLDetailsElement>('.figma-minmax-disclosure')!
  expect(minMax).not.toBeNull()
  expect(minMax.open).toBe(false)
  const smoothing = mount!.querySelector<HTMLDetailsElement>('[data-testid="multi-corner-smoothing"]')!
  expect(smoothing).not.toBeNull()
  expect(smoothing.tagName).toBe('DETAILS')
  expect(smoothing.open).toBe(false)
  expect(smoothing.querySelector('summary')?.textContent).toBe('圆角平滑')
  await act(async () => {
    ed.updateProperties([a.id], target => { target.smoothing = 0.4 }, '测试平滑')
  })
  expect(mount!.querySelector<HTMLDetailsElement>('[data-testid="multi-corner-smoothing"]')!.open).toBe(true)

  const actions = mount!.querySelector<HTMLElement>('.property-context-actions')!
  const visibility = actions.querySelector<HTMLButtonElement>('[data-testid="multi-visibility-toggle"]')!
  const lock = actions.querySelector<HTMLButtonElement>('[data-testid="multi-lock-toggle"]')!
  expect(visibility).not.toBeNull()
  expect(lock).not.toBeNull()
  expect(visibility.querySelector('svg')).not.toBeNull()
  expect(lock.querySelector('svg')).not.toBeNull()
  expect(mount!.querySelector('.selection-actions button[aria-label="隐藏所选图层"]')).toBeNull()
  expect(mount!.querySelector('.selection-actions button[aria-label="锁定所选图层"]')).toBeNull()
  await act(async () => { visibility.click() })
  expect(ed.state.doc.nodes[a.id].visible).toBe(false)
  expect(ed.state.doc.nodes[b.id].visible).toBe(false)
  await act(async () => { lock.click() })
  expect(ed.state.doc.nodes[a.id].locked).toBe(true)
  expect(ed.state.doc.nodes[b.id].locked).toBe(true)
})

test('multi-selected primitive stars collapse corner smoothing by default in Figma mode', async () => {
  const doc = blank('Multi stars')
  const frame = node('frame', 0, 0, 200, 120)
  const first = node('star', 20, 20, 40, 40)
  const second = node('star', 100, 20, 40, 40)
  frame.children = [first.id, second.id]
  doc.nodes = { [frame.id]: frame, [first.id]: first, [second.id]: second }
  doc.pages[0].children = [frame.id]
  const ed = new Editor(doc)
  editor = ed
  ed.select([first.id, second.id])
  await act(async () => {
    root!.render(<MultiHarness source={ed} ids={[first.id, second.id]} />)
  })
  const smoothing = mount!.querySelector<HTMLDetailsElement>('[data-testid="multi-primitive-smoothing"]')!
  expect(smoothing).not.toBeNull()
  expect(smoothing.open).toBe(false)
  expect(smoothing.querySelector('input[aria-label="圆角平滑 %"]')).not.toBeNull()
})
