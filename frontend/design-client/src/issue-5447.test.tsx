// Focused regression checks for #5447. jsdom + real Editor/WASM; no GPU/GUI claim.
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, defaultLayout, node, paint, stroke, validateDocument, type Paint } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { buildAppMenuBarModel } from './app-menu-bar'
import { commandSearchEntries } from './command-search'
import { FigmaMainMenuSections } from './FigmaMainMenuSections'
import { GradientPaintDialog } from './ColorPickerPopover'
import { pickerOpacityPercent } from './color-field'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { ComponentPanel } from './ComponentPanel'
import { Layers } from './Layers'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { LayoutPanel } from './LayoutPanel'
import { CanvasScrollbars } from './CanvasScrollbars'
import { Inspector } from './Inspector'
import { documentFromLibraryTemplate, documentFromTemplate, figmaTemplateSummaries, insertFigmaTemplate, listCustomTemplates, removeCustomTemplate, saveCustomTemplate } from './figma-templates'
import { emptySystem } from './design-system'
import { defaultColorSettings } from './color'

let dom: any, root: Root | undefined
const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 5447')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

afterEach(async () => {
  for (const mountedRoot of roots.splice(0)) await act(async () => mountedRoot.unmount())
  root = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  dom?.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  roots.push(root)
  return { host, render: (next: React.ReactNode = element) => act(async () => { root!.render(next) }) }
}

function setValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function press(input: Element, key: string) {
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

function click(element: Element) {
  element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
}

test('Figma command search and top menus expose rasterize and shared text commands without Sketch-only edit bitmap', () => {
  const editor = makeEditor()
  const platform = 'mac' as const
  const context = { profile: 'figma-like' as const, platform, desktop: true, uiMode: 'figma' as const }
  const entries = commandSearchEntries(editor, context, 'zh-CN')
  for (const id of [
    'flatten-to-bitmap', 'increase-font-size', 'decrease-font-size', 'decrease-letter-spacing',
    'increase-letter-spacing', 'text-case-none', 'text-case-upper', 'text-case-lower',
    'text-list-none', 'text-numbered-list', 'text-bullet-list', 'text-align-top',
    'text-align-middle', 'text-align-bottom', 'toggle-text-direction',
  ]) expect(entries.some(entry => entry.id === id), id).toBe(true)
  for (const query of ['光栅化', 'Rasterize', '大写']) {
    expect(commandSearchEntries(editor, context, 'zh-CN').some(entry =>
      [entry.label, ...entry.aliases].some(value => value.toLocaleLowerCase().includes(query.toLocaleLowerCase()))), query).toBe(true)
  }
  const menus = buildAppMenuBarModel('figma')
  const commands = (id: string) => menus.find(menu => menu.id === id)!.items.flatMap(item =>
    item.type === 'command' ? [item.command] : [])
  expect(commands('object')).toEqual(expect.arrayContaining([
    'auto-layout', 'combine-variants', 'flatten-to-bitmap', 'go-to-main-component', 'reset-instance',
  ]))
  expect(commands('object')).not.toContain('edit-bitmap')
  expect(commands('text')).toEqual(expect.arrayContaining([
    'text-align-justify', 'text-align-top', 'text-align-middle', 'text-align-bottom',
    'increase-font-size', 'decrease-font-size', 'text-case-upper', 'text-case-lower',
    'text-list-none', 'text-numbered-list', 'text-bullet-list', 'toggle-text-direction',
  ]))
})

test('Figma F menu reflects disabled actions and checked view toggles', async () => {
  const doc = blank('Menu')
  const item = node('rectangle', 0, 0, 20, 20)
  doc.nodes[item.id] = item
  doc.pages[0].children = [item.id]
  const editor = makeEditor(doc)
  const { host, render } = mount(<FigmaMainMenuSections editor={editor} locale="zh-CN"
    shortcutContext={{ profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }}
    close={() => {}} openSettings={() => {}} />)
  await render()
  const button = (command: string) => host.querySelector<HTMLButtonElement>(`[data-menu-command="${command}"]`)!
  expect(button('undo').disabled).toBe(true)
  expect(button('redo').disabled).toBe(true)
  expect(button('delete').disabled).toBe(true)
  expect(button('group').disabled).toBe(true)
  expect(button('text-bold').disabled).toBe(true)
  expect(button('toggle-pixel-grid').getAttribute('aria-checked')).toBe('true')
  expect(button('toggle-rulers').getAttribute('aria-checked')).toBe('false')
  await act(async () => editor.select([item.id]))
  expect(button('delete').disabled).toBe(false)
  expect(button('group').disabled).toBe(false)
  await act(async () => click(button('toggle-rulers')))
  expect(editor.state.rulers).toBe(true)
})

test('gradient stop opacity and offset inputs stay drafted and allow reordering stops', async () => {
  const button = document.createElement('button')
  document.body.append(button)
  const trigger = { current: button }
  let latest: Paint = { ...paint('#ff0000'), kind: 'linear', stops: [
    { offset: 0, color: '#ff0000' }, { offset: .5, color: '#00ff00' }, { offset: 1, color: '#0000ff' },
  ] }
  const changes: any[] = []
  const { render } = mount(<GradientPaintDialog trigger={trigger as any} paint={latest}
    onChange={next => { latest = next; changes.push(next) }} onKind={() => {}} onClose={() => {}} />)
  await render()
  const opacity = document.querySelector<HTMLInputElement>('.popover-gradient-stop-opacity')!
  await act(async () => setValue(opacity, ''))
  expect(latest.stops[0].color).toBe('#ff0000')
  await act(async () => setValue(opacity, '50'))
  await act(async () => press(opacity, 'Enter'))
  expect(pickerOpacityPercent(latest.stops[0].color)).toBe('50')
  const offsets = [...document.querySelectorAll<HTMLInputElement>('.popover-gradient-stop-offset')]
  await act(async () => setValue(offsets[0], '90'))
  await act(async () => press(offsets[0], 'Enter'))
  expect(latest.stops.map(stop => stop.offset).sort((a, b) => a - b)).toEqual([.5, .9, 1])
  expect(changes.length).toBeGreaterThanOrEqual(2)
})

test('color picker libraries expose color variables and shared style picker respects ancestor locks', async () => {
  const doc = blank('Libraries'), frame = node('frame', 0, 0, 100, 100), child = node('rectangle', 10, 10, 40, 40)
  frame.children = [child.id]
  frame.component = { variants: {}, properties: {} }
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  const system = doc.designSystem = emptySystem()
  doc.schemaVersion = 6
  doc.rasterProfile = 'figma'
  doc.colorManagement = defaultColorSettings()
  system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: 'color(display-p3 0.2 0.4 0.8 / 0.5)' } }
  const editor = makeEditor(doc)
  editor.select([frame.id])
  const { host, render } = mount(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  await render()
  await act(async () => click(host.querySelector<HTMLButtonElement>('.color-swatch-trigger')!))
  await act(async () => click([...document.querySelectorAll<HTMLButtonElement>('.property-color-tabs button')].find(button => button.textContent === '资料库')!))
  const variable = document.querySelector<HTMLButtonElement>('[data-testid="color-library-variables"] button[data-variable-id="brand"]')
  expect(variable).toBeTruthy()
  await act(async () => click(variable!))
  expect(editor.state.doc.nodes[frame.id].bindings?.['fills.0.color']).toBe('brand')

  const lockedDoc = blank('Locked picker'), lockFrame = node('frame', 0, 0, 120, 80), inner = node('rectangle', 10, 10, 40, 40)
  lockFrame.locked = true
  lockFrame.children = [inner.id]
  lockedDoc.nodes = { [lockFrame.id]: lockFrame, [inner.id]: inner }
  lockedDoc.pages[0].children = [lockFrame.id]
  const lockedEditor = makeEditor(lockedDoc)
  await render(<PendingEditContext.Provider value={lockedEditor}><FigmaSharedStylePicker editor={lockedEditor} node={inner} field="fills" /></PendingEditContext.Provider>)
  expect(document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.disabled).toBe(true)
})

test('prototype popover drafts URL edits, edits trigger parameters and overlay fields, and supports multiple actions', async () => {
  const doc = blank('Proto'), src = node('frame', 0, 0, 120, 120), dst = node('frame', 200, 0, 120, 120)
  doc.schemaVersion = 39
  doc.nodes = { [src.id]: src, [dst.id]: dst }
  doc.pages[0].children = [src.id, dst.id]
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
  system.variables.count = { name: 'Count', kind: 'number', collection: 'theme', values: { Light: 1 } }
  doc.prototype = { interactions: { [src.id]: [{
    trigger: 'click',
    actions: [{ kind: 'open-link', url: 'https://example.com', openInNewTab: true }],
  }] } }
  const editor = makeEditor(doc)
  const link = { id: 'wire', sourceId: src.id, targetId: dst.id, from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, c1: { x: 40, y: 0 }, c2: { x: 60, y: 0 }, offPage: false }
  const { host, render } = mount(<CanvasPrototypeInteractionPopover editor={editor} link={link}
    interaction={doc.prototype.interactions[src.id][0]} action={doc.prototype.interactions[src.id][0].actions[0]}
    sourceId={src.id} eventIdx={0} actionIdx={0} document={doc} displayView={{ x: 0, y: 0, zoom: 1 }}
    size={{ width: 800, height: 600 }} uiMode="figma" rulers={false} locale="en" onClose={() => {}} />)
  await render()
  const url = () => host.querySelector<HTMLInputElement>('[data-testid="prototype-open-link-url"]')!
  const action0 = () => editor.state.doc.prototype!.interactions[src.id][0].actions[0]
  const version = editor.state.version
  await act(async () => setValue(url(), 'https://futureox.dev'))
  expect(action0().url).toBe('https://example.com')
  expect(editor.state.version).toBe(version)
  await act(async () => press(url(), 'Enter'))
  expect(action0().url).toBe('https://futureox.dev')
  expect(editor.state.version).toBe(version + 1)

  const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="Trigger"]')!
  await act(async () => click(trigger()))
  await act(async () => click(document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Trigger"] [role="option"][data-value="after-delay"]')!))
  const delay = host.querySelector<HTMLInputElement>('input[aria-label="Delay (ms)"]')!
  expect(delay).toBeTruthy()
  await act(async () => setValue(delay, '500'))
  await act(async () => press(delay, 'Enter'))
  expect(editor.state.doc.prototype!.interactions[src.id][0].delayMs).toBe(500)

  const actionSelect = () => host.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!
  await act(async () => click(actionSelect()))
  await act(async () => click(document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Action"] [role="option"][data-value="overlay"]')!))
  expect(action0().kind).toBe('overlay')
  expect(host.querySelector('input[aria-label="Overlay X"]')).toBeNull()
  await act(async () => click(host.querySelector<HTMLButtonElement>('button[aria-label="Overlay position"]')!))
  await act(async () => click(document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Overlay position"] [role="option"][data-value="manual"]')!))
  const overlayX = host.querySelector<HTMLInputElement>('input[aria-label="Overlay X"]')!
  await act(async () => setValue(overlayX, '24'))
  await act(async () => press(overlayX, 'Enter'))
  expect(action0().overlayPosition?.x).toBe(24)
  const background = host.querySelector<HTMLInputElement>('input[aria-label="Overlay background"]')!
  await act(async () => click(background))
  expect(action0().overlayPosition?.background).toBe(false)
  const outside = host.querySelector<HTMLInputElement>('input[aria-label="Close when clicking outside"]')!
  await act(async () => click(outside))
  expect(action0().overlayPosition?.closeOnOutsideClick).toBe(false)

  await act(async () => click(host.querySelector<HTMLButtonElement>('[data-testid="prototype-action-add"]')!))
  expect(editor.state.doc.prototype!.interactions[src.id][0].actions).toHaveLength(2)
  expect(host.querySelectorAll('.prototype-action-list [role="tab"]')).toHaveLength(2)
  await act(async () => click(actionSelect()))
  await act(async () => click(document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Action"] [role="option"][data-value="set-variable"]')!))
  const second = () => editor.state.doc.prototype!.interactions[src.id][0].actions[1]
  expect(second().kind).toBe('set-variable')
  expect(second().target).toBe('count')
  expect(second().value).toBe(0)

  const chooseAction = async (kind: string) => {
    await act(async () => click(actionSelect()))
    await act(async () => click(document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="Action"] [role="option"][data-value="${kind}"]`)!))
  }
  await act(async () => click(host.querySelector<HTMLButtonElement>('[data-testid="prototype-action-add"]')!))
  expect(editor.state.doc.prototype!.interactions[src.id][0].actions).toHaveLength(3)
  const third = () => editor.state.doc.prototype!.interactions[src.id][0].actions[2]
  await chooseAction('media')
  expect(third().kind).toBe('media')
  expect(third().mediaAction).toBe('toggle')
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)
  expect(host.querySelector('button[aria-label="Media command"]')).toBeTruthy()
  await chooseAction('set-visibility')
  expect(third().kind).toBe('set-visibility')
  expect(third().target).toBe(src.id)
  expect(host.querySelector('button[aria-label="Visibility mode"]')).toBeTruthy()
  await chooseAction('if')
  expect(third().kind).toBe('if')
  expect(third().expression).toEqual({ kind: 'literal', value: true })
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(15)
  expect(host.querySelector('.prototype-interaction-condition')).toBeTruthy()
})

test('prototype flow description persists and flow start picker uses an in-app listbox', async () => {
  const doc = blank('Flows'), frame = node('frame', 0, 0, 100, 100)
  doc.schemaVersion = 35
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.prototype = { flows: [{ id: 'flow-1', name: 'Flow 1', startNode: frame.id }], interactions: {} }
  const editor = makeEditor(doc)
  const { host, render } = mount(<PendingEditContext.Provider value={editor}><PrototypeFlowsPanel editor={editor}
    doc={editor.state.doc} pageId={doc.pages[0].id} selection={[frame.id]} onPreview={() => {}} /></PendingEditContext.Provider>)
  await render()
  expect(host.querySelector('select')).toBeNull()
  const description = host.querySelector<HTMLInputElement>('input[aria-label="流程描述 · Flow 1"]')!
  expect(description).toBeTruthy()
  await act(async () => setValue(description, 'Checkout flow'))
  await act(async () => press(description, 'Enter'))
  expect(editor.state.doc.prototype!.flows![0].description).toBe('Checkout flow')
  expect(validateDocument(editor.state.doc).prototype!.flows![0].description).toBe('Checkout flow')
})

test('component panel supports main-component properties and variant axis reorder/delete', async () => {
  const main = node('frame', 0, 0, 160, 80); main.name = 'Button'
  const label = node('text', 12, 12, 100, 24); label.name = 'Label'; label.text = 'Click'
  main.children = [label.id]
  const variantB = node('frame', 0, 0, 160, 80); variantB.name = 'B'; variantB.component = { variants: { A: 'one', B: 'two' }, properties: {} }
  const set = node('frame', 0, 0, 400, 200); set.name = 'Set'; set.componentSet = true; set.children = [variantB.id]
  const doc = blank('Components')
  doc.nodes = { [main.id]: main, [label.id]: label, [variantB.id]: variantB, [set.id]: set }
  doc.pages[0].children = [main.id, set.id]
  const editor = makeEditor(doc)
  editor.select([main.id]); editor.createComponent()
  const mainId = editor.state.selection[0]
  const mounted = mount(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={editor.state.doc.nodes[mainId]} ids={[mainId]} /></PendingEditContext.Provider>)
  await mounted.render()
  const nameInput = mounted.host.querySelector<HTMLInputElement>('[data-testid="add-component-property"] input')!
  await act(async () => setValue(nameInput, 'Label'))
  await act(async () => click(mounted.host.querySelector<HTMLButtonElement>('[data-testid="add-root-component-property"]')!))
  const props = Object.values(editor.state.doc.nodes[mainId].component!.properties)
  expect(props.some(prop => prop.name === 'Label')).toBe(true)

  const setView = mount(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={editor.state.doc.nodes[set.id]} ids={[set.id]} /></PendingEditContext.Provider>)
  const renderSet = () => setView.render(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={editor.state.doc.nodes[set.id]} ids={[set.id]} /></PendingEditContext.Provider>)
  await renderSet()
  const axisOrder = () => [...setView.host.querySelectorAll<HTMLElement>('.figma-variant-axis-row')]
    .map(el => el.dataset.testid!.replace('figma-variant-axis-', ''))
  expect(axisOrder()).toEqual(['A', 'B'])
  expect(setView.host.querySelector('[data-testid="figma-variant-axis-delete-A"]')).toBeTruthy()
  await act(async () => click(setView.host.querySelector<HTMLButtonElement>('[data-testid="figma-variant-axis-down-A"]')!))
  await renderSet()
  expect(axisOrder()).toEqual(['B', 'A'])
  await act(async () => click(setView.host.querySelector<HTMLButtonElement>('[data-testid="figma-variant-axis-delete-B"]')!))
  await renderSet()
  expect(Object.keys(editor.state.doc.nodes[variantB.id].component!.variants)).toEqual(['A'])
  expect(axisOrder()).toEqual(['A'])
})

test('Figma layer tree Enter selects children and F2 renames', async () => {
  const doc = blank('Layers'), frame = node('frame', 0, 0, 100, 100), child = node('rectangle', 0, 0, 20, 20)
  frame.children = [child.id]; frame.name = 'Parent'; child.name = 'Child'
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  const { host, render } = mount(<PendingEditContext.Provider value={editor}><Layers editor={editor} showPages={false} /></PendingEditContext.Provider>)
  await render()
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)!
  row(frame.id).focus()
  await act(async () => press(row(frame.id), 'Enter'))
  expect(editor.state.selection).toEqual([child.id])
  await act(async () => editor.select([frame.id]))
  await act(async () => press(row(frame.id), 'F2'))
  expect(editor.state.renamingLayer).toBe(frame.id)
})

test('vector point controls work in pen/bend tools, edit anchor coordinates and endpoint stroke markers', async () => {
  const shape = node('vector', 0, 0, 100, 20)
  shape.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  const lineStroke = stroke('#111111', 2)
  lineStroke.cap = 'butt'
  shape.strokes = [lineStroke]
  const doc = blank('Vector points')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  editor.set({ tool: 'bend', editingVertex: 'a', editingVertices: ['a'] })
  function LiveVector() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <PendingEditContext.Provider value={editor}><FigmaVectorPointControls editor={editor}
      node={state.doc.nodes[shape.id]} styleScale={1} /></PendingEditContext.Provider>
  }
  const { host, render } = mount(<LiveVector />)
  await render()
  expect(host.querySelector<HTMLButtonElement>('[data-testid="vector-point-mode-mirrored"]')!.disabled).toBe(false)
  const x = host.querySelector<HTMLInputElement>('input[aria-label="锚点 X"]')!
  await act(async () => setValue(x, '20'))
  await act(async () => press(x, 'Enter'))
  expect(editor.state.doc.nodes[shape.id].network!.vertices[0].x).toBe(20)
  expect(host.querySelector('[data-testid="vector-point-endpoint-start"]')).toBeTruthy()
  await act(async () => click(host.querySelector<HTMLButtonElement>('[data-testid="vector-point-cap-start-square"]')!))
  expect(editor.state.doc.nodes[shape.id].strokes[0].startCap).toBe('square')
  expect(editor.state.doc.nodes[shape.id].strokes[0].cap).toBe('butt')
  await act(async () => click(host.querySelector<HTMLButtonElement>('[data-testid="vector-point-marker-start"]')!))
  await act(async () => click(document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="arrow"]')!))
  expect(editor.state.doc.nodes[shape.id].strokes[0].startMarker).toBe('arrow')
})

test('layout panel hides wrap spacing until wrap is enabled and edits grid row count', async () => {
  const frame = node('frame', 0, 0, 300, 200)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', wrap: false }
  const doc = blank('Layout')
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  const view = mount(<PendingEditContext.Provider value={editor}><LayoutPanel editor={editor} node={editor.state.doc.nodes[frame.id]} ids={[frame.id]} /></PendingEditContext.Provider>)
  await view.render()
  expect(view.host.querySelector('input[aria-label="换行间距"]')).toBeNull()
  await act(async () => {
    editor.updateProperties([frame.id], node => { node.layout = { ...defaultLayout(), mode: 'grid', columns: 2 } }, 'grid')
  })
  await view.render(<PendingEditContext.Provider value={editor}><LayoutPanel editor={editor} node={editor.state.doc.nodes[frame.id]} ids={[frame.id]} /></PendingEditContext.Provider>)
  const rows = view.host.querySelector<HTMLInputElement>('input[aria-label="行数"]')!
  expect(rows).toBeTruthy()
  await act(async () => setValue(rows, '3'))
  await act(async () => press(rows, 'Enter'))
  expect(editor.state.doc.nodes[frame.id].layout?.gridRows).toHaveLength(3)
})

test('scrollbars ignore keys on a non-scrollable axis and render a counter-scaled capsule fill', async () => {
  const editor = makeEditor()
  const blankView = mount(<CanvasScrollbars editor={editor} entries={[]} view={editor.state.view} size={{ width: 800, height: 600 }} />)
  await blankView.render()
  const hiddenBar = blankView.host.querySelector<HTMLElement>('.horizontal')!
  const initialX = editor.state.view.x
  await act(async () => press(hiddenBar, 'ArrowRight'))
  expect(editor.state.view.x).toBe(initialX)
  const entry = { id: 'frame', parent: 'page', matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number], bounds: { x: 0, y: 0, width: 2000, height: 1600 }, depth: 0, ancestors: [], locked: false }
  const scrollable = mount(<CanvasScrollbars editor={editor} entries={[entry]} view={editor.state.view} size={{ width: 800, height: 600 }} />)
  await scrollable.render()
  const bar = scrollable.host.querySelector<HTMLElement>('.horizontal')!
  expect(bar.getAttribute('data-scrollable')).toBe('true')
  const fill = bar.querySelector<HTMLElement>('.canvas-scrollbar-thumb-fill')!
  expect(fill).toBeTruthy()
  expect(fill.style.transform).toContain('scaleX(')
  const before = editor.state.view.x
  await act(async () => press(bar, 'ArrowRight'))
  expect(editor.state.view.x).not.toBe(before)
})

test('built-in Figma template library, custom template persistence and canvas insertion are local and validated', () => {
  const summaries = figmaTemplateSummaries('en')
  expect(summaries.some(item => item.category === 'ui-kit')).toBe(true)
  expect(summaries.some(item => item.category === 'wireframe')).toBe(true)
  for (const summary of summaries) {
    const doc = documentFromLibraryTemplate(summary.id, 'en')
    expect(doc).toBeTruthy()
    expect(validateDocument(doc!).pages[0].children.length).toBeGreaterThan(0)
  }
  const source = documentFromLibraryTemplate('figma-ui-kit-components', 'zh-CN')!
  const saved = saveCustomTemplate(source, 'Team Kit', 'zh-CN')
  expect(listCustomTemplates().map(item => item.id)).toContain(saved.id)
  const opened = documentFromTemplate(saved.id, 'zh-CN')
  expect(opened.name).toBe('Team Kit')
  expect(opened.id).not.toBe(source.id)
  const editor = makeEditor(blank('Insert'))
  expect(insertFigmaTemplate(editor, 'figma-wireframe-mobile', { locale: 'zh-CN', position: { x: 40, y: 60 } })).toBe(true)
  expect(editor.state.selection.length).toBeGreaterThan(0)
  expect(editor.state.doc.pages[0].children.length).toBeGreaterThan(0)
  expect(removeCustomTemplate(saved.id)).toBe(true)
  expect(listCustomTemplates()).toHaveLength(0)
})
