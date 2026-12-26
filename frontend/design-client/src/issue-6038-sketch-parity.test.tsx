// @vitest-environment jsdom
import { act, useState, useSyncExternalStore, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { adjustLayoutHandle, type LayoutHandle } from './canvas-layout-handles'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, paint, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { SketchStackControls } from './SketchStackControls'
import { alignmentAvailability, alignSelection } from './alignment-availability'
import { exportReviewsToCsv } from './review-export'
import { applySketchGrid, bindMakeGridDialog, requestMakeGrid, type MakeGridTarget } from './sketch-make-grid'
import { dispatchEditorCommand } from './editor-commands'
import { appendDroppedFiles } from './append-drop-files'
import { SketchTemplateBrowser } from './SketchTemplateBrowser'
import { findSketchTemplatePreviewFrame, sketchTemplatePreview } from './sketch-template-preview'
import { LayoutPanel } from './LayoutPanel'
import { ComponentPanel } from './ComponentPanel'
import { Layers } from './Layers'
import { SketchSymbolDialog } from './SketchSymbolDialog'
import { insertInstance } from './components'
import { applySketchSmartLayoutDirection, readSketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import { detachSketchSymbols } from './sketch-detach'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { resizeSelectionToOriginalSize } from './bitmap-pixel-edit'

let root: Root | undefined
const editors: Editor[] = []
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  document.body.replaceChildren()
  interfacePreference.reset()
})
function mount(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(element))
  return host
}
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
function typeValue(field: HTMLInputElement, value: string) {
  act(() => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
}

test('#6038 stack spacing and wrap spacing read Auto under distributed alignment', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  let layout: import('./model').AutoLayout = { ...defaultLayout(), mode: 'horizontal', gap: 12, lineGap: 18, justify: 'space-between', wrap: true, sketchWrapAlignment: 'space-evenly' }
  function Harness() {
    return <SketchStackControls layout={layout} units={{ x: 1, y: 1 }} suggestions={null}
      update={patch => { layout = { ...layout, ...patch } }} setOrder={() => {}} remove={() => {}} />
  }
  mount(<Harness />)
  expect(input('Spacing')?.value).toBe('Auto')
  expect(input('Spacing')?.disabled).toBe(true)
  expect(input('Line spacing')?.value).toBe('Auto')
  expect(input('Line spacing')?.disabled).toBe(true)
})

test('#6038 linked padding shows horizontal placeholder and unpairs on vertical edit', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  let current: import('./model').AutoLayout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 20, 10, 20] }
  function Harness() {
    const [layout, setLayout] = useState<import('./model').AutoLayout>(current)
    current = layout
    return <SketchStackControls layout={layout} units={{ x: 1, y: 1 }} suggestions={null}
      update={patch => setLayout(previous => ({ ...previous, ...patch }))} setOrder={() => {}} remove={() => {}} />
  }
  mount(<Harness />)
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Link padding values"]')!.click())
  expect(current.padding).toEqual([10, 10, 10, 10])
  expect(input('Vertical padding')?.placeholder).toBe('10')
  typeValue(input('Vertical padding')!, '16')
  expect(current.padding).toEqual([16, 10, 16, 10])
})

test('#6038 canvas padding handles follow individual, linked and unpaired modes', () => {
  const base = { ...defaultLayout(), mode: 'horizontal' as const, padding: [10, 20, 30, 40] as [number, number, number, number] }
  const top: LayoutHandle = { key: 'padding-top', padding: 0, axis: 'y', value: 10, sign: -1, point: { x: 0, y: 0 }, band: { x: 0, y: 0, width: 100, height: 10 } }
  const opts = { alt: false, shift: false, ctrl: true, gapMin: 0 }
  expect(adjustLayoutHandle(base, top, 5, { ...opts, paddingMode: 'individual' }).padding).toEqual([5, 20, 30, 40])
  expect(adjustLayoutHandle(base, top, 5, { ...opts, paddingMode: 'paired' }).padding).toEqual([5, 5, 5, 5])
  expect(adjustLayoutHandle(base, top, 5, { ...opts, paddingMode: 'unpaired' }).padding).toEqual([5, 20, 5, 40])
  expect(adjustLayoutHandle(base, top, 5, { ...opts, alt: true }).padding).toEqual([5, 20, 5, 40])
  expect(adjustLayoutHandle(base, top, 5, { ...opts, alt: true, shift: true }).padding).toEqual([5, 5, 5, 5])
})

test('#6038 stack child cross-axis alignment sets alignSelf', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('stack-align')
  doc.schemaVersion = 40
  const stack = node('frame', 0, 0, 240, 120)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0] }
  const child = node('rectangle', 10, 10, 60, 30)
  child.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  stack.children = [child.id]
  doc.nodes = { [stack.id]: stack, [child.id]: child }
  doc.pages[0].children = [stack.id]
  const editor = makeEditor(doc)
  editor.select([child.id])
  expect(alignmentAvailability(editor).align).toBe(true)
  alignSelection(editor, 'y', 'center')
  expect(editor.state.doc.nodes[child.id].sizing?.alignSelf).toBe('center')
})

test('#6038 comments CSV includes nearest Section and Frame names', () => {
  const doc = blank('comments')
  const section = node('section', 0, 0, 500, 400)
  const frame = node('frame', 40, 40, 200, 200)
  const rect = node('rectangle', 10, 10, 20, 20)
  section.name = 'Marketing'
  frame.name = 'Hero'
  section.children = [frame.id]
  frame.children = [rect.id]
  doc.nodes = { [section.id]: section, [frame.id]: frame, [rect.id]: rect }
  doc.pages[0].children = [section.id]
  doc.reviews = [{
    id: 'r1', kind: 'comment', resolved: false, pageId: doc.pages[0].id, nodeId: rect.id,
    position: { x: 1, y: 2 }, messages: [{ id: 'm1', author: 'A', createdAt: 1, text: 'Hi' }],
  }]
  const csv = exportReviewsToCsv(doc, doc.reviews!)
  expect(csv.split('\r\n')[0]).toBe('Thread ID,Page,Section,Frame,Type,Status,X,Y,Message #,Author,Created At,Edited At,Message,Layer,Category,Pinned Properties')
  expect(csv).toContain(`r1,${doc.pages[0].name},Marketing,Hero,Comment,Open,51,52,1,A,`)
})

test('#6038 style-add-fill uses white for unstyled frames and sections', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('fills')
  doc.schemaVersion = 40
  const frame = node('frame', 0, 0, 100, 100)
  frame.fills = []
  const section = node('section', 120, 0, 100, 100)
  section.fills = []
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.fills = []
  doc.nodes = { [frame.id]: frame, [section.id]: section, [rect.id]: rect }
  doc.pages[0].children = [frame.id, section.id, rect.id]
  const editor = makeEditor(doc)
  for (const id of [frame.id, section.id, rect.id]) {
    editor.select([id])
    await dispatchEditorCommand(editor, 'style-add-fill')
  }
  expect(editor.state.doc.nodes[frame.id].fills[0].color).toBe('#ffffff')
  expect(editor.state.doc.nodes[section.id].fills[0].color).toBe('#ffffff')
  expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#d9d9d9')
})

test('#6038 Make Grid grows its freeform outer Section and stops at Stack section', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('grid section')
  doc.schemaVersion = 40
  const inner = node('section', 10, 10, 120, 120)
  const outer = node('section', 0, 0, 200, 200)
  const a = node('rectangle', 50, 50, 20, 20)
  const b = node('rectangle', 90, 50, 20, 20)
  inner.children = [a.id, b.id]
  outer.children = [inner.id]
  doc.nodes = { [outer.id]: outer, [inner.id]: inner, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [outer.id]
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])
  let target: MakeGridTarget | undefined
  const unbind = bindMakeGridDialog(editor, next => { target = next })
  requestMakeGrid(editor)
  unbind()
  expect(target?.source.parentId).toBe(inner.id)
  expect(applySketchGrid(editor, target!, { rows: 2, columns: 3, gapX: 10, gapY: 10 })?.status).toBe('committed')
  expect(editor.state.doc.nodes[inner.id].width).toBeGreaterThan(120)
  expect(editor.state.doc.nodes[outer.id].width).toBeGreaterThan(200)
})

test('#6038 dropped SVG becomes a Graphic in Sketch mode', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const editor = makeEditor(blank('drop graphic'))
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#ff0000"/></svg>'
  const file = new File([source], 'icon.svg', { type: 'image/svg+xml' })
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(source).buffer })
  const result = await appendDroppedFiles(editor, [file], { x: 10, y: 10 }, async () => ({ uri: 'data:image/png;base64,AA==', width: 1, height: 1 }))
  expect(result.status).toBe('committed')
  const rootId = editor.state.doc.pages[0].children[0]
  const rootNode = editor.state.doc.nodes[rootId]
  expect(rootNode.kind).toBe('frame')
  expect(rootNode.graphic).toBe(true)
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(23)
})

test('#6038 template previews match Previews/ frames and render thumbnails', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('templates')
  doc.schemaVersion = 40
  const template = node('frame', 0, 0, 120, 80)
  template.name = 'Hero Card'
  template.sketchTemplate = true
  const preview = node('frame', 0, 120, 160, 100)
  preview.name = 'Previews/Hero_Card'
  const swatch = node('rectangle', 10, 10, 40, 40)
  swatch.fills = [paint('#ff5500')]
  preview.children = [swatch.id]
  doc.nodes = { [template.id]: template, [preview.id]: preview, [swatch.id]: swatch }
  doc.pages[0].children = [template.id, preview.id]
  expect(findSketchTemplatePreviewFrame(doc, template)?.node.id).toBe(preview.id)
  const model = sketchTemplatePreview(doc, template)
  expect(model?.frameId).toBe(preview.id)
  expect(model?.url.startsWith('data:image/svg+xml')).toBe(true)
  const editor = makeEditor(doc)
  const host = mount(<SketchTemplateBrowser editor={editor} graphic={false}><span /></SketchTemplateBrowser>)
  const library = host.querySelector<HTMLButtonElement>('button[aria-label="Template Library"]')!
  act(() => library.click())
  const local = document.querySelector<HTMLButtonElement>('[role="option"][data-value="local"]')!
  act(() => local.click())
  const button = host.querySelector<HTMLButtonElement>('[data-template-source]')!
  expect(button.querySelector('img')?.getAttribute('src')?.startsWith('data:image/svg+xml')).toBe(true)
  expect(button.querySelector('[data-template-preview-frame]')?.getAttribute('data-template-preview-frame')).toBe(preview.id)
})


test('#6038 Constrain Size remembers values and only shows non-fixed axes', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('constrain')
  doc.schemaVersion = 40
  const frame = node('frame', 0, 0, 100, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0] }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug' }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <LayoutPanel editor={editor} node={state.doc.nodes[frame.id]} ids={[frame.id]} uiMode="sketch" />
  }
  const host = mount(<Harness />)
  const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="sketch-constrain-size-toggle"]')!
  expect(toggle()).not.toBeNull()
  expect(toggle().disabled).toBe(false)
  act(() => toggle().click())
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  expect(input('Minimum height')).not.toBeNull()
  expect(input('Minimum width')).toBeNull()
  typeValue(input('Minimum height')!, '40')
  expect(editor.state.doc.nodes[frame.id].sizing?.minHeight).toBeCloseTo(40, 3)
  const heightMode = host.querySelector<HTMLButtonElement>('button[aria-label="Height mode"]')!
  act(() => heightMode.click())
  act(() => document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="fixed"]')!.click())
  expect(toggle().disabled).toBe(true)
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(input('Minimum height')).toBeNull()
  const heightMode2 = host.querySelector<HTMLButtonElement>('button[aria-label="Height mode"]')!
  act(() => heightMode2.click())
  act(() => document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="hug"]')!.click())
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  expect(input('Minimum height')?.value).toBe('40')
  act(() => toggle().click())
  expect(editor.state.doc.nodes[frame.id].sizing?.minHeight).toBeCloseTo(0.01, 4)
})

test('#6038 legacy Smart Layout dialog applies direction to the created component source', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('symbol dialog')
  doc.schemaVersion = 40
  const button = node('frame', 0, 0, 120, 40)
  const label = node('rectangle', 10, 10, 60, 20)
  button.children = [label.id]
  doc.nodes = { [button.id]: button, [label.id]: label }
  doc.pages[0].children = [button.id]
  const editor = makeEditor(doc)
  editor.select([button.id])
  mount(<SketchSymbolDialog editor={editor} target={{ ids: [button.id], documentId: doc.id, page: editor.state.page, generation: editor.sessionGeneration }} onClose={() => {}} />)
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Smart Layout"]')!
  act(() => trigger.click())
  const option = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="ttb"]')!
  act(() => option.click())
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')!
  await act(async () => { form.requestSubmit() })
  const created = editor.state.doc.nodes[editor.state.selection[0]]
  const source = created.instance ? editor.state.doc.nodes[created.instance.componentId] : created
  expect(readSketchSmartLayoutDirection(editor.state.doc, source)).toBe('ttb')
  expect(readSketchNodeBinding(editor.state.doc, source, 'sketchSmartLayout')).toBeTruthy()
})

test('#7634 Create Component lists the existing Components destination once', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Component destination')
  const layer = node('rectangle', 0, 0, 80, 40)
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  doc.pages.push({ ...blank().pages[0], name: 'Components' })
  const editor = makeEditor(doc)
  editor.select([layer.id])
  mount(<SketchSymbolDialog editor={editor} target={{ ids: [layer.id], documentId: doc.id, page: editor.state.page, generation: editor.sessionGeneration }} onClose={() => {}} />)
  const page = document.querySelector<HTMLButtonElement>('button[aria-label="Page"]')!
  act(() => page.click())
  const destinations = [...document.querySelectorAll('[role="listbox"] [role="option"]')]
  expect(destinations.filter(option => option.textContent?.trim() === 'Components')).toHaveLength(1)
})

test('#6038 detaching a Sketch Smart Layout instance keeps the layout binding', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('detach smart')
  doc.schemaVersion = 40
  const root = node('frame', 0, 0, 100, 40)
  root.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 40, 20)
  root.children = [child.id]
  doc.nodes = { [root.id]: root, [child.id]: child }
  doc.pages[0].children = [root.id]
  applySketchSmartLayoutDirection(doc, root, 'ltr')
  const instanceId = insertInstance(doc, root.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = makeEditor(doc)
  editor.select([instanceId])
  const result = detachSketchSymbols(editor, 'instance', [instanceId])
  expect(result?.status, editor.state.message).toBe('committed')
  const detached = editor.state.doc.nodes[instanceId]
  expect(readSketchNodeBinding(editor.state.doc, detached, 'sketchInferredGroupLayout')).toBeTruthy()
  expect(readSketchNodeBinding(editor.state.doc, detached, 'sketchSmartLayout')).toBeTruthy()
})

test('#6038 Smart Layout layer icons expose direction glyph', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('layer icons')
  doc.schemaVersion = 40
  const group = node('group', 0, 0, 120, 40)
  const child = node('rectangle', 0, 0, 40, 20)
  group.children = [child.id]
  doc.nodes = { [group.id]: group, [child.id]: child }
  doc.pages[0].children = [group.id]
  applySketchSmartLayoutDirection(doc, group, 'h-center')
  const editor = makeEditor(doc)
  mount(<Layers editor={editor} showPages={false} />)
  const row = document.querySelector(`[data-testid="layer-${group.id}"]`)!
  expect(row.querySelector('[data-sketch-glyph="smart-h-center"]')).not.toBeNull()
})

test('#6038 Smart Layout instance inspector fits instance content and restores original size', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('instance fit')
  doc.schemaVersion = 40
  const master = node('frame', 0, 0, 100, 40)
  master.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 60, 20)
  master.children = [child.id]
  doc.nodes = { [master.id]: master, [child.id]: child }
  doc.pages[0].children = [master.id]
  applySketchSmartLayoutDirection(doc, master, 'ltr')
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  doc.nodes[instanceId].width = 260
  doc.nodes[instanceId].instance!.overrides.$root = { width: 260 }
  const editor = makeEditor(doc)
  editor.select([instanceId])
  const host = mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} />)
  const button = host.querySelector<HTMLButtonElement>('[data-testid="sketch-size-instance-to-fit-content"]')!
  expect(button).not.toBeNull()
  await act(async () => { button.click() })
  expect(editor.state.doc.nodes[instanceId].instance?.overrides.$root?.width).toBeUndefined()
  expect(editor.state.doc.nodes[instanceId].width).toBeLessThan(260)
})

test('#6038 Size to Fit works for layout instances and Original Size restores layoutless instances', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('instance sizing')
  doc.schemaVersion = 40
  const master = node('frame', 0, 0, 100, 40)
  master.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 60, 20)
  master.children = [child.id]
  const plain = node('frame', 0, 100, 120, 60)
  plain.component = { variants: {}, properties: {} }
  const plainChild = node('rectangle', 10, 10, 40, 20)
  plain.children = [plainChild.id]
  doc.nodes = { [master.id]: master, [child.id]: child, [plain.id]: plain, [plainChild.id]: plainChild }
  doc.pages[0].children = [master.id, plain.id]
  applySketchSmartLayoutDirection(doc, master, 'ltr')
  const fitId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  doc.nodes[fitId].width = 300
  doc.nodes[fitId].instance!.overrides.$root = { width: 300 }
  const plainId = insertInstance(doc, plain.id, doc.pages[0].id, { x: 400, y: 100 })
  doc.nodes[plainId].width = 260
  doc.nodes[plainId].height = 180
  doc.nodes[plainId].instance!.overrides.$root = { width: 260, height: 180 }
  const editor = makeEditor(doc)
  editor.select([fitId])
  await dispatchEditorCommand(editor, 'fit-frame-content')
  expect(editor.state.doc.nodes[fitId].width).toBeLessThan(300)
  expect(editor.state.doc.nodes[fitId].instance?.overrides.$root?.width).toBeUndefined()
  editor.select([plainId])
  expect(await resizeSelectionToOriginalSize(editor)).toBe(true)
  expect(editor.state.doc.nodes[plainId].width).toBeCloseTo(120, 4)
  expect(editor.state.doc.nodes[plainId].height).toBeCloseTo(60, 4)
  expect(editor.state.doc.nodes[plainId].instance?.overrides.$root?.width).toBeUndefined()
})


test('#6038 pasting SVG into Sketch mode creates a Graphic frame', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const editor = makeEditor(blank('paste svg'))
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#ff0000"/></svg>'
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => svg } })
  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pasted.kind).toBe('frame')
  expect(pasted.graphic).toBe(true)
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(23)
})


test('#6038 size-instance-to-fit-content lets Smart Layout reflow child overrides', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('reflow instance')
  doc.schemaVersion = 40
  const master = node('frame', 0, 0, 200, 40)
  master.component = { variants: {}, properties: {} }
  const bg = node('rectangle', 0, 0, 200, 40)
  const icon = node('rectangle', 10, 10, 40, 20)
  const label = node('rectangle', 60, 10, 130, 20)
  master.children = [bg.id, icon.id, label.id]
  doc.nodes = { [master.id]: master, [bg.id]: bg, [icon.id]: icon, [label.id]: label }
  doc.pages[0].children = [master.id]
  applySketchSmartLayoutDirection(doc, master, 'ltr')
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 0 })
  const editor = makeEditor(doc)
  const derivedIcon = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === icon.id)!
  expect(derivedIcon).toBeTruthy()
  editor.updateProperties([derivedIcon.id], { visible: false }, 'hide icon')
  editor.updateProperties([instanceId], { width: 260 }, 'resize instance')
  expect(editor.state.doc.nodes[instanceId].instance?.overrides.$root?.width).toBeCloseTo(260, 3)
  editor.select([instanceId])
  const host = mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} />)
  const button = host.querySelector<HTMLButtonElement>('[data-testid="sketch-size-instance-to-fit-content"]')!
  await act(async () => { button.click() })
  expect(editor.state.doc.nodes[instanceId].instance?.overrides.$root?.width).toBeUndefined()
  expect(editor.state.doc.nodes[instanceId].width).toBeCloseTo(150, 2)
})
