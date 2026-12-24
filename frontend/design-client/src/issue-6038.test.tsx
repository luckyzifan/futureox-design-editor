// @vitest-environment jsdom
import { act, useSyncExternalStore, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { LayoutPanel } from './LayoutPanel'
import { AlignmentControls } from './AlignmentControls'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node } from './model'
import { adjustLayoutHandle, layoutHandles } from './canvas-layout-handles'
import { sketchPaddingSelection } from './sketch-padding'
import { canFitFrameContents } from './selection-properties'
import { canResizeBitmapToOriginalSize } from './bitmap-pixel-edit'
import { dispatchEditorCommand } from './editor-commands'
import { detachSketchSymbols } from './sketch-detach'
import { setSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { stampKeys } from './components'
import { alignmentAvailability } from './alignment-availability'
import { sketchConstraintGuideSegments } from './figma-constraint-guides'
import { sketchFrameNestingDepth, sketchNestedFrameFill } from './sketch-frame-fill'
import { appendDroppedFiles } from './append-drop-files'
import { CanvasGuides } from './CanvasGuides'
import { rulerTicks } from './canvas-ruler'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
const editors: Editor[] = []

function mount(element: ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(element))
  return host
}

beforeEach(() => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
})
afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  host = undefined
  editor?.dispose()
  editor = undefined
  editors.splice(0).forEach(item => item.dispose())
  document.body.replaceChildren()
  interfacePreference.reset()
})

function layoutHarness(source: Editor, id: string, embedded = true) {
  function Harness() {
    const state = useSyncExternalStore(source.subscribe, source.panelSnapshot)
    return <LayoutPanel editor={source} node={state.doc.nodes[id]} ids={[id]} uiMode="sketch" embedded={embedded} />
  }
  return <Harness />
}

function input(label: string) {
  return document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
}
function enterField(field: HTMLInputElement, value: string) {
  act(() => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}
async function choose(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(trigger, `${label} trigger`).not.toBeNull()
  await act(async () => trigger!.click())
  const menu = document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
  const option = menu?.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${label}=${value}`).not.toBeNull()
  await act(async () => option!.click())
}

test('#6038 stack spacing is read-only Auto under distribution and paired padding stays shared with canvas handles', async () => {
  const doc = blank('Stack controls')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 320, 140)
  frame.layout = {
    ...defaultLayout(), mode: 'horizontal', gap: 8, lineGap: 12, padding: [10, 20, 10, 20],
    justify: 'space-between', wrap: true, sketchWrapAlignment: 'space-around',
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  mount(layoutHarness(editor, frame.id))
  const gap = input('项目间距')!
  const lineGap = input('换行间距')!
  expect(gap.disabled).toBe(true)
  expect(gap.readOnly).toBe(true)
  expect(gap.value).toBe('Auto')
  expect(lineGap.disabled).toBe(true)
  expect(lineGap.readOnly).toBe(true)
  expect(lineGap.value).toBe('Auto')

  expect(sketchPaddingSelection(editor.state.doc, editor.state.doc.nodes[frame.id], frame.layout)).toBe(1)
  const vertical = input('垂直内边距')!
  const horizontal = input('水平内边距')!
  expect(vertical.value).toBe('10')
  expect(horizontal.value).toBe('20')
  const link = document.querySelector<HTMLButtonElement>('button[aria-label="成对填充值"]')!
  await act(async () => link.click())
  expect(link.getAttribute('aria-pressed')).toBe('true')
  expect(editor.state.doc.nodes[frame.id].layout?.padding).toEqual([20, 20, 20, 20])
  expect(sketchPaddingSelection(editor.state.doc, editor.state.doc.nodes[frame.id], editor.state.doc.nodes[frame.id].layout!)).toBe(0)
  expect(input('垂直内边距')?.value).toBe('')
  expect(input('垂直内边距')?.placeholder).toBe('20')
  expect(input('水平内边距')?.value).toBe('20')

  enterField(input('垂直内边距')!, '30')
  expect(editor.state.doc.nodes[frame.id].layout?.padding).toEqual([30, 20, 30, 20])
  expect(sketchPaddingSelection(editor.state.doc, editor.state.doc.nodes[frame.id], editor.state.doc.nodes[frame.id].layout!)).toBe(1)
  expect(link.getAttribute('aria-pressed')).toBe('false')
  expect(input('水平内边距')?.value).toBe('20')
  expect(input('垂直内边距')?.value).toBe('30')

  // Shared canvas handle behavior follows the same paddingSelection mode.
  const top = layoutHandles(editor.state.doc, frame.id).find(handle => handle.key === 'top')!
  const paired = adjustLayoutHandle(editor.state.doc.nodes[frame.id].layout!, top, 5, {
    alt: false, shift: false, ctrl: true, gapMin: 0,
    paddingSelection: sketchPaddingSelection(editor.state.doc, editor.state.doc.nodes[frame.id], editor.state.doc.nodes[frame.id].layout!),
  })
  expect(paired.padding).toEqual([35, 20, 35, 20])
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="切换单独填充"]')!.click()
  })
  expect(sketchPaddingSelection(editor.state.doc, editor.state.doc.nodes[frame.id], editor.state.doc.nodes[frame.id].layout!)).toBe(2)
  const individual = adjustLayoutHandle(editor.state.doc.nodes[frame.id].layout!, top, 5, {
    alt: false, shift: false, ctrl: true, gapMin: 0, paddingSelection: 2,
  })
  expect(individual.padding).toEqual([35, 20, 30, 20])

  // Undo/redo keep the persisted padding mode and values intact.
  await act(async () => editor!.undo())
  expect(editor.state.doc.nodes[frame.id].layout?.padding).toEqual([30, 20, 30, 20])
})

test('#6038 Constrain Size is a real toggle, disables fixed axes, clears when closed and remembers values across Fixed', async () => {
  const doc = blank('Constrain size')
  const frame = node('frame', 0, 0, 200, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [0, 0, 0, 0] }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  mount(layoutHarness(editor, frame.id))
  const toggle = () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-constrain-size"]')!
  expect(toggle().disabled).toBe(true)
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(input('最小宽度')).toBeNull()

  await act(async () => editor!.updateProperties([frame.id], target => {
    target.sizing = { ...defaultSizing(), ...target.sizing, width: 'hug', height: 'hug' }
  }, 'Fit'))
  expect(toggle().disabled).toBe(false)
  await act(async () => toggle().click())
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  enterField(input('最小宽度')!, '120')
  enterField(input('最大宽度')!, '400')
  expect(editor.state.doc.nodes[frame.id].sizing).toMatchObject({ minWidth: 120, maxWidth: 400 })

  await choose('宽度模式', 'fixed')
  expect(editor.state.doc.nodes[frame.id].sizing).toMatchObject({ width: 'fixed', minWidth: 0.01, maxWidth: 1e7 })
  expect(input('最小宽度')?.disabled).toBe(true)
  expect(input('最大宽度')?.disabled).toBe(true)
  expect(input('最小高度')?.disabled).toBe(false)
  await choose('宽度模式', 'hug')
  expect(editor.state.doc.nodes[frame.id].sizing).toMatchObject({ width: 'hug', minWidth: 120, maxWidth: 400 })

  await act(async () => toggle().click())
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(editor.state.doc.nodes[frame.id].sizing).toMatchObject({ minWidth: 0.01, maxWidth: 1e7 })
  expect(input('最小宽度')).toBeNull()
  await act(async () => editor!.undo())
  expect(editor.state.doc.nodes[frame.id].sizing).toMatchObject({ minWidth: 120, maxWidth: 400 })
})

test('#6038 Sketch top alignment controls override a stack child cross-axis via alignSelf', async () => {
  const doc = blank('Stack alignment')
  const parent = node('frame', 0, 0, 300, 120)
  parent.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
  const child = node('rectangle', 10, 10, 60, 30)
  parent.children = [child.id]
  doc.nodes[parent.id] = parent
  doc.nodes[child.id] = child
  doc.pages[0].children = [parent.id]
  editor = new Editor(doc)
  editor.select([child.id])
  mount(<AlignmentControls editor={editor} compact />)
  expect(alignmentAvailability(editor).align).toBe(true)
  const left = document.querySelector<HTMLButtonElement>('.alignment-controls button[aria-label="左对齐"]')!
  const top = document.querySelector<HTMLButtonElement>('.alignment-controls button[aria-label="顶对齐"]')!
  const middle = document.querySelector<HTMLButtonElement>('.alignment-controls button[aria-label="垂直居中"]')!
  expect(left.disabled).toBe(true)
  expect(top.disabled).toBe(false)
  expect(middle.disabled).toBe(false)
  await act(async () => middle.click())
  expect(editor.state.doc.nodes[child.id].sizing?.alignSelf).toBe('center')
  await act(async () => editor!.undo())
  expect(editor.state.doc.nodes[child.id].sizing?.alignSelf ?? null).toBeNull()
})

test('#6038 Size to Fit supports layout component instances and Original Size restores non-layout instances', async () => {
  const doc = blank('Instance sizes')
  const master = node('frame', 0, 0, 120, 80)
  master.name = 'Card'
  master.component = { variants: {}, properties: {} }
  const label = node('rectangle', 20, 20, 40, 20)
  master.children = [label.id]
  const layoutMaster = node('frame', 0, 200, 120, 60)
  layoutMaster.name = 'StackCard'
  layoutMaster.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [8, 8, 8, 8] }
  layoutMaster.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  layoutMaster.component = { variants: {}, properties: {} }
  const layoutChild = node('rectangle', 0, 0, 30, 20)
  layoutMaster.children = [layoutChild.id]
  doc.nodes = { [master.id]: master, [label.id]: label, [layoutMaster.id]: layoutMaster, [layoutChild.id]: layoutChild }
  doc.pages[0].children = [master.id, layoutMaster.id]
  stampKeys(doc, master.id)
  stampKeys(doc, layoutMaster.id)
  editor = new Editor(doc)
  editors.push(editor)
  const instanceId = editor.insertComponent(master.id, { x: 300, y: 40 })
  const layoutInstanceId = editor.insertComponent(layoutMaster.id, { x: 500, y: 40 })
  const instance = editor.state.doc.nodes[instanceId]
  expect(instance.instance).toBeTruthy()
  expect(canFitFrameContents(editor.state.doc, instance, true)).toBe(false)
  editor.select([instanceId])
  expect(canResizeBitmapToOriginalSize(editor)).toBe(true)
  await act(async () => {
    editor!.updateProperties([instanceId], target => { target.width = 240; target.height = 160 }, 'Resize')
  })
  expect(editor.state.doc.nodes[instanceId].width).toBe(240)
  await dispatchEditorCommand(editor, 'resize-to-original-size')
  expect(editor.state.doc.nodes[instanceId].width).toBe(120)
  expect(editor.state.doc.nodes[instanceId].height).toBe(80)
  editor.undo()
  expect(editor.state.doc.nodes[instanceId].width).toBe(240)

  const layoutInstance = editor.state.doc.nodes[layoutInstanceId]
  expect(layoutInstance.layout?.mode).toBe('horizontal')
  editor.updateProperties([layoutInstanceId], target => {
    target.sizing = { ...defaultSizing(), ...target.sizing, width: 'fixed', height: 'fixed' }
  }, 'Fixed')
  expect(canFitFrameContents(editor.state.doc, editor.state.doc.nodes[layoutInstanceId], true)).toBe(true)
  editor.select([layoutInstanceId])
  await dispatchEditorCommand(editor, 'fit-frame-content')
  expect(editor.state.doc.nodes[layoutInstanceId].sizing).toMatchObject({ width: 'hug', height: 'hug' })
})

test('#6038 detaching a Smart Layout component copies its layout metadata to the group and nested groups', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Smart detach')
  const master = node('frame', 0, 0, 200, 80)
  master.name = 'Smart'
  master.component = { variants: {}, properties: {} }
  const nested = node('group', 10, 10, 120, 40)
  nested.name = 'Nested'
  const leaf = node('rectangle', 4, 4, 30, 20)
  nested.children = [leaf.id]
  master.children = [nested.id]
  doc.nodes = { [master.id]: master, [nested.id]: nested, [leaf.id]: leaf }
  doc.pages[0].children = [master.id]
  const inferred = JSON.stringify({ _class: 'MSImmutableInferredGroupLayout', axis: 0, layoutAnchor: 0, minSize: 0, maxSize: 0 })
  const modelReceipt = JSON.stringify({ groupSize: 120, direction: 0 })
  setSketchNodeBinding(doc, master, 'sketchInferredGroupLayout', inferred)
  setSketchNodeBinding(doc, master, 'sketchSmartLayout', modelReceipt)
  setSketchNodeBinding(doc, nested, 'sketchInferredGroupLayout', inferred)
  setSketchNodeBinding(doc, nested, 'sketchSmartLayout', modelReceipt)
  stampKeys(doc, master.id)
  editor = new Editor(doc)
  editors.push(editor)
  const instanceId = editor.insertComponent(master.id, { x: 300, y: 40 })
  editor.select([instanceId])
  const result = detachSketchSymbols(editor, 'instance')
  expect(result?.status).toBe('committed')
  const detached = editor.state.doc.nodes[instanceId]
  expect(detached.kind).toBe('group')
  expect(readSketchNodeBinding(editor.state.doc, detached, 'sketchInferredGroupLayout')).toBe(inferred)
  expect(readSketchNodeBinding(editor.state.doc, detached, 'sketchSmartLayout')).toBe(modelReceipt)
  const detachedNested = Object.values(editor.state.doc.nodes).find(n => n.id === nested.id || (n.name === 'Nested' && n.id !== master.id && n.id !== nested.id))
  expect(detachedNested).toBeTruthy()
  expect(readSketchNodeBinding(editor.state.doc, detachedNested!, 'sketchInferredGroupLayout')).toBe(inferred)
  expect(readSketchNodeBinding(editor.state.doc, detachedNested!, 'sketchSmartLayout')).toBe(modelReceipt)
})

test('#6038 Sketch SVG paste and drop create Graphic roots', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const pasteDoc = blank('Paste SVG')
  const pasteEditor = new Editor(pasteDoc)
  editors.push(pasteEditor)
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, clipboard: { read: async () => ({ status: 'ok', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24"><rect width="40" height="24" fill="#f00"/></svg>' }) } },
  })
  try {
    await dispatchEditorCommand(pasteEditor, 'paste')
    const pasted = Object.values(pasteEditor.state.doc.nodes).find(n => n.graphic)
    expect(pasted).toMatchObject({ kind: 'frame', graphic: true })
    expect(pasteEditor.state.doc.schemaVersion).toBeGreaterThanOrEqual(23)
  } finally {
    delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  }

  const dropDoc = blank('Drop SVG')
  const dropEditor = new Editor(dropDoc)
  editors.push(dropEditor)
  const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"><circle cx="10" cy="10" r="8"/></svg>'
  const file = {
    name: 'icon.svg', type: 'image/svg+xml', size: svgText.length,
    arrayBuffer: async () => new TextEncoder().encode(svgText).buffer,
  } as unknown as File
  const dropped = await appendDroppedFiles(dropEditor, [file], { x: 60, y: 40 })
  expect(dropped.status).toBe('committed')
  const graphic = Object.values(dropEditor.state.doc.nodes).find(n => n.graphic)
  expect(graphic).toMatchObject({ kind: 'frame', graphic: true })
  expect(dropEditor.state.doc.schemaVersion).toBeGreaterThanOrEqual(23)
})

test('#6038 Sketch nested frames get alternating blue fills and fixed-edge guides', () => {
  const doc = blank('Nested frame fills')
  const outer = node('frame', 0, 0, 400, 300)
  const nested = node('frame', 20, 20, 200, 160)
  const deep = node('frame', 10, 10, 80, 60)
  outer.children = [nested.id]
  nested.children = [deep.id]
  doc.nodes = { [outer.id]: outer, [nested.id]: nested, [deep.id]: deep }
  doc.pages[0].children = [outer.id]
  expect(sketchFrameNestingDepth(doc, outer.id)).toBe(1)
  expect(sketchFrameNestingDepth(doc, nested.id)).toBe(2)
  expect(sketchNestedFrameFill(0)).toBe('#ffffff')
  expect(sketchNestedFrameFill(1)).toBe('#d6defd')
  expect(sketchNestedFrameFill(2)).toBe('#88a1ff')
  const parent = { width: 200, height: 120, matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number] }
  const child = { x: 10, y: 20, width: 40, height: 30 }
  expect(sketchConstraintGuideSegments(parent, child, { horizontal: 'start', vertical: 'end' }).map(s => s.key))
    .toEqual(['h-left', 'v-bottom'])
  expect(sketchConstraintGuideSegments(parent, child, { horizontal: 'scale', vertical: 'scale' })).toEqual([])
  expect(sketchConstraintGuideSegments(parent, child, { horizontal: 'stretch', vertical: 'start' }).map(s => s.key))
    .toEqual(['h-left', 'h-right', 'v-top'])
})

test('#6038 Sketch ruler origin follows the selected layer closest frame', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Ruler frame origin')
  const frame = node('frame', 120, 80, 300, 200)
  const nested = node('frame', 20, 10, 160, 100)
  const child = node('rectangle', 15, 25, 40, 30)
  nested.children = [child.id]
  frame.children = [nested.id]
  doc.nodes = { [frame.id]: frame, [nested.id]: nested, [child.id]: child }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editors.push(editor)
  editor.set({ rulers: true })
  editor.select([child.id])
  const size = { width: 800, height: 600 }, view = { x: 0, y: 0, zoom: 1 }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  mount(<CanvasGuides editor={editor} view={view} size={size} intercept={() => false} />)
  const origin = document.querySelector<HTMLElement>('[data-testid="ruler-origin"]')!
  expect(origin.dataset.originX).toBe('140')
  expect(origin.dataset.originY).toBe('90')
  expect(origin.dataset.originAuto).toBe('true')
  const expected = rulerTicks('x', view, size, { x: 140, y: 90 }, 1).find(tick => tick.label === 0)
  expect(expected?.at).toBe(140)
})
