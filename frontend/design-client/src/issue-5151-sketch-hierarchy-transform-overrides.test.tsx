// @vitest-environment jsdom
// Issue #5151: Sketch hierarchy editing, transform, overrides, smart layout,
// scaling sentinels, Data, text-on-path, multi-selection, masks/slices/corners/detach.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { prepareSelectionScaleBake } from './selection-scale'
import { movedQuad, quadAffine, quadTransformPatch, type Quad } from './quad-transform'
import { cancelQuadTransform, endQuadTransform, finishQuadDrag, moveQuadCorner, requestQuadTransform } from './quad-transform-session'
import { sketchSourceDisabledFields, sketchSourceOverrideInventory } from './sketch-source-overrides'
import { setSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { insertInstance } from './components'
import { ComponentPanel } from './ComponentPanel'
import { defaultSketchFade } from './sketch-shared-fade'
import { dispatchEditorCommand } from './editor-commands'
import { sketchFrameAdjustsContent, sketchFrameContentPatches, setSketchFrameAdjustsContent } from './sketch-frame-resize'
import { prepareBooleanCreate } from './commands/boolean-command'
import { Inspector } from './Inspector'
import { replaceSelectionColor, selectionColors } from './selection-colors'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { sizeSelectionToFill, canSizeToFill } from './sketch-sizing-commands'
import { SketchPinControls } from './SketchPinControls'
import { LayoutPanel } from './LayoutPanel'
import { populateSketchData, registerSketchDataset } from './sketch-data'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { bindSketchSymbolDialog } from './sketch-symbol'
import { bindSketchDetachPrompt } from './sketch-detach'
import { Layers } from './Layers'
import { NodeExportPanel } from './NodeExportPanel'
import { canDetachSketchSymbols, detachSketchSymbols } from './sketch-detach'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []
const hostRoots = new Map<HTMLElement, Root>()
const previous = interfacePreference.getSnapshot()
const imageA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lT7j5QAAAABJRU5ErkJggg=='
const imageB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvzZVwAAAABJRU5ErkJggg=='

beforeEach(() => {
  document.body.replaceChildren()
  interfacePreference.reset()
})

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
    hostRoots.delete(host)
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set(previous)
  document.body.replaceChildren()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  hostRoots.set(host, root)
  act(() => { root.render(element) })
  return host
}

function rerender(host: HTMLElement, element: React.ReactElement) {
  const root = hostRoots.get(host)
  if (!root) throw new Error('Missing root')
  act(() => { root.render(element) })
}

async function render(root: Root, element: React.ReactElement) {
  await act(async () => { root.render(element) })
}

async function setSelect(trigger: HTMLElement, value: string) {
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)!
  expect(option).not.toBeNull()
  await act(async () => { option.click() })
}

test('#5151.1 Scale K preserves the Sketch Max radius sentinel and clamps ordinary radii', () => {
  const doc = blank('Scale Max')
  const capsule = node('rectangle', 0, 0, 200, 80)
  capsule.radii = [1e7, 1e7, 1e7, 1e7]
  const rounded = node('rectangle', 220, 0, 100, 100)
  rounded.radii = [4, 8, 12, 16]
  doc.nodes[capsule.id] = capsule
  doc.nodes[rounded.id] = rounded
  doc.pages[0].children = [capsule.id, rounded.id]

  const up = prepareSelectionScaleBake(doc, doc.pages[0].id, [capsule.id], 2)
  expect(up.patches[capsule.id].radii).toEqual([1e7, 1e7, 1e7, 1e7])
  const down = prepareSelectionScaleBake(doc, doc.pages[0].id, [capsule.id], 0.5)
  expect(down.patches[capsule.id].radii).toEqual([1e7, 1e7, 1e7, 1e7])
  const ordinary = prepareSelectionScaleBake(doc, doc.pages[0].id, [rounded.id], 2)
  expect(ordinary.patches[rounded.id].radii).toEqual([8, 16, 24, 32])

  const editor = editorFor(structuredClone(doc))
  editor.select([capsule.id])
  expect(editor.scaleSelection(2)).toBe(true)
  expect(editor.state.doc.nodes[capsule.id].radii).toEqual([1e7, 1e7, 1e7, 1e7])
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toBeTruthy()
})

test('#5151.2 single-corner transform makes an affine quad for every layer kind and guards invalid targets', () => {
  const base: Quad = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]
  const moved = movedQuad(base, 0, { x: 15, y: 0 })
  expect(quadAffine(100, 100, moved)).not.toBeNull()
  const frame = node('frame', 0, 0, 100, 100)
  expect(quadTransformPatch(frame, moved).transform).toBeDefined()
  const image = node('rectangle', 0, 0, 100, 100)
  image.fills = [{ ...paint('#ffffff', 'image'), image: imageA }]
  expect(quadTransformPatch(image, moved).transform).toBeDefined()
  const gradient = node('rectangle', 0, 0, 100, 100)
  gradient.fills = [{ ...paint('#ff0000'), kind: 'linear', stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
  expect(quadTransformPatch(gradient, moved).transform).toBeDefined()
  const rounded = node('rectangle', 0, 0, 100, 100)
  rounded.radii = [8, 8, 8, 8]
  expect(quadTransformPatch(rounded, moved).transform).toBeDefined()
  const text = node('text', 0, 0, 100, 100)
  text.text = 'Hello'
  expect(quadTransformPatch(text, moved).transform).toBeDefined()

  const doc = blank('Quad')
  const rect = node('rectangle', 20, 30, 100, 100)
  const locked = node('rectangle', 200, 0, 100, 100)
  locked.locked = true
  const parent = node('frame', 0, 200, 200, 200)
  const inherited = node('rectangle', 10, 10, 50, 50)
  parent.children = [inherited.id]
  parent.locked = true
  const section = node('section', 300, 0, 120, 120)
  const master = node('frame', 0, 500, 80, 80)
  master.component = { variants: {}, properties: {} }
  const masterRect = node('rectangle', 0, 0, 40, 40)
  master.children = [masterRect.id]
  const instance = node('frame', 200, 500, 80, 80)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  doc.nodes = { [rect.id]: rect, [locked.id]: locked, [parent.id]: parent, [inherited.id]: inherited, [section.id]: section,
    [master.id]: master, [masterRect.id]: masterRect, [instance.id]: instance }
  doc.pages[0].children = [rect.id, locked.id, parent.id, section.id, master.id, instance.id]
  const editor = editorFor(doc)
  editor.select([locked.id])
  expect(requestQuadTransform(editor)).toBe(false)
  editor.select([inherited.id])
  expect(requestQuadTransform(editor)).toBe(false)
  editor.select([section.id])
  expect(requestQuadTransform(editor)).toBe(false)
  const instanceChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instance.id && n.instanceOrigin.source === masterRect.id)!
  expect(instanceChild).toBeTruthy()
  editor.select([instanceChild.id])
  expect(requestQuadTransform(editor)).toBe(false)

  editor.select([rect.id])
  const before = editor.state.doc
  expect(requestQuadTransform(editor)).toBe(true)
  moveQuadCorner(editor, 0, { x: 15, y: 0 })
  expect(editor.state.doc.nodes[rect.id].transform).not.toEqual(before.nodes[rect.id].transform)
  finishQuadDrag(editor)
  cancelQuadTransform(editor)
  expect(editor.state.doc.nodes[rect.id].transform).toEqual(before.nodes[rect.id].transform)
  expect(editor.canUndo).toBe(false)

  expect(requestQuadTransform(editor)).toBe(true)
  moveQuadCorner(editor, 0, { x: 15, y: 0 })
  finishQuadDrag(editor)
  endQuadTransform(editor)
  expect(editor.canUndo).toBe(true)
  expect(editor.state.doc.nodes[rect.id].transform).not.toEqual(before.nodes[rect.id].transform)
})

test('#5151.3 source override inventory resolves nested groups/frames/stacks/instances and respects locks', () => {
  const doc = blank('Overrides')
  const nestedMaster = node('frame', 0, 0, 80, 40)
  nestedMaster.name = 'Nested'
  nestedMaster.component = { variants: {}, properties: {} }
  const nestedText = node('text', 0, 0, 80, 20)
  nestedText.name = 'NestedText'
  nestedText.text = 'Nested'
  nestedMaster.children = [nestedText.id]
  const master = node('frame', 0, 80, 200, 120)
  master.name = 'CardSym'
  master.component = { variants: {}, properties: {} }
  const group = node('group', 0, 0, 120, 60)
  group.name = 'InnerGroup'
  const nestedTitle = node('text', 0, 0, 80, 20)
  nestedTitle.name = 'TitleText'
  nestedTitle.text = 'Title'
  group.children = [nestedTitle.id]
  const stack = node('frame', 0, 40, 150, 40)
  stack.name = 'StackFrame'
  stack.layout = { ...defaultLayout(), mode: 'horizontal' }
  const stackedText = node('text', 0, 0, 80, 20)
  stackedText.name = 'StackText'
  stackedText.text = 'Stack'
  stack.children = [stackedText.id]
  const direct = node('text', 0, 80, 80, 20)
  direct.name = 'DirectText'
  direct.text = 'Direct'
  const nestedInstance = node('frame', 120, 0, 80, 40)
  nestedInstance.name = 'NestedInstance'
  nestedInstance.instance = { componentId: nestedMaster.id, overrides: {}, propertyValues: {} }
  master.children = [group.id, stack.id, direct.id, nestedInstance.id]
  for (const item of [master, group, nestedTitle, stack, stackedText, direct, nestedInstance, nestedMaster, nestedText]) doc.nodes[item.id] = item
  doc.pages[0].children = [master.id, nestedMaster.id]

  const inventory = sketchSourceOverrideInventory(doc, master)
  expect(inventory).toBeTruthy()
  const fields = inventory!.rows.map(row => [row.name, row.field, row.targetKey])
  expect(fields.some(([name, field]) => name.includes('TitleText') && field === 'stringValue')).toBe(true)
  expect(fields.some(([name, field]) => name.includes('StackText') && field === 'stringValue')).toBe(true)
  expect(fields.some(([name, field]) => name.includes('DirectText') && field === 'stringValue')).toBe(true)
  expect(fields.some(([name, field]) => name.includes('NestedText') && field === 'stringValue')).toBe(true)

  const entries = inventory!.entries.map(entry => entry.overrideName.includes(nestedTitle.id) && entry.overrideName.endsWith('_stringValue')
    ? { ...entry, canOverride: false } : entry)
  setSketchNodeBinding(doc, master, 'sketchOverrideProperties', JSON.stringify(entries))
  expect(sketchSourceDisabledFields(doc, master, nestedTitle.id).has('stringValue')).toBe(true)
  expect(sketchSourceDisabledFields(doc, master, direct.id).has('stringValue')).toBe(false)

  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const editor = editorFor(doc)
  editor.select([master.id])
  const host = mount(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={master} ids={[master.id]} /></PendingEditContext.Provider>)
  expect(host.querySelector('[data-testid="sketch-manage-overrides"]')).toBeNull()
  expect(host.querySelector('.sketch-source-override-settings')).not.toBeNull()
})

function styleFixture() {
  const doc = blank('Instance styles')
  doc.schemaVersion = 42
  const system = (doc.designSystem = emptySystem())
  system.styles.masterText = { name: 'Master Text', kind: 'text', value: { ...defaultTextStyle(), weight: 400, fontSize: 16 } }
  system.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), weight: 700, fontSize: 24 } }
  system.styles.masterLayer = {
    name: 'Master Layer', kind: 'paint', value: [paint('#123456')],
    sketchCorners: { enabled: true, radii: [2, 2, 2, 2], style: 0, smoothing: 0, prefersConcentric: false },
  }
  system.styles.fancy = {
    name: 'Fancy', kind: 'paint', value: [paint('#00aa00')],
    sketchCorners: { enabled: true, radii: [4, 8, 12, 16], style: 0, smoothing: 0, prefersConcentric: false },
  }
  system.sketchContainers = { ...(system.sketchContainers ?? {}), sharedStyleFades: { fancy: defaultSketchFade() } }
  const master = node('frame', 0, 0, 160, 80)
  master.name = 'Button'
  master.component = { variants: {}, properties: {} }
  const label = node('text', 8, 8, 120, 24)
  label.name = 'Label'
  label.text = 'Hello'
  label.fontSize = 16
  label.textStyle = { ...defaultTextStyle(), weight: 400 }
  label.styleRefs = { textStyle: 'masterText' }
  const bg = node('rectangle', 8, 40, 100, 30)
  bg.name = 'Background'
  bg.fills = [paint('#123456')]
  bg.styleRefs = { fills: 'masterLayer' }
  master.children = [label.id, bg.id]
  doc.nodes[master.id] = master
  doc.nodes[label.id] = label
  doc.nodes[bg.id] = bg
  doc.pages[0].children = [master.id]
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = editorFor(doc)
  const childBySource = (id: string) => Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === id)!
  return { editor, instanceId, label, bg, childBySource }
}

test('#5151.3 style override Default removes the override and restores inheritance; shared corners and fade override', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { editor, instanceId, label, bg, childBySource } = styleFixture()
  editor.select([instanceId])
  const host = mount(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} /></PendingEditContext.Provider>)
  const textChild = childBySource(label.id)
  const bgChild = childBySource(bg.id)
  const textSelect = host.querySelector<HTMLButtonElement>(`button[aria-label="Text style override ${textChild.name}"]`)!
  await setSelect(textSelect, 'body')
  const textOverride = editor.state.doc.nodes[instanceId].instance!.overrides[textChild.instanceOrigin!.key]
  expect((textOverride.styleRefs as Record<string, string>).textStyle).toBe('body')
  let reopened = editorFor(JSON.parse(JSON.stringify(editor.authoredDocument)))
  let reopenedText = Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === label.id)!
  expect(reopenedText.styleRefs?.textStyle).toBe('body')
  expect(reopenedText.fontSize).toBe(24)
  expect(reopenedText.textStyle?.weight).toBe(700)

  await setSelect(textSelect, '')
  const cleared = editor.state.doc.nodes[instanceId].instance!.overrides[textChild.instanceOrigin!.key]
  expect(cleared?.styleRefs).toBeUndefined()
  reopened = editorFor(JSON.parse(JSON.stringify(editor.authoredDocument)))
  reopenedText = Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === label.id)!
  expect(reopenedText.styleRefs?.textStyle).toBe('masterText')
  expect(reopenedText.fontSize).toBe(16)
  expect(reopenedText.textStyle?.weight).toBe(400)

  const layerSelect = host.querySelector<HTMLButtonElement>(`button[aria-label="Layer style override ${bgChild.name}"]`)!
  await setSelect(layerSelect, 'fancy')
  const layerOverride = editor.state.doc.nodes[instanceId].instance!.overrides[bgChild.instanceOrigin!.key]
  expect((layerOverride.styleRefs as Record<string, string>).fills).toBe('fancy')
  expect((layerOverride.sketchFade as { enabled?: boolean } | null)?.enabled).toBe(true)
  reopened = editorFor(JSON.parse(JSON.stringify(editor.authoredDocument)))
  let reopenedBg = Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === bg.id)!
  expect(reopenedBg.fills[0].color).toBe('#00aa00')
  expect(reopenedBg.radii).toEqual([4, 8, 12, 16])
  expect(reopenedBg.sketchFade?.enabled).toBe(true)

  await setSelect(layerSelect, '')
  const resetLayer = editor.state.doc.nodes[instanceId].instance!.overrides[bgChild.instanceOrigin!.key]
  expect(resetLayer?.styleRefs).toBeUndefined()
  expect(resetLayer?.sketchFade).toBeUndefined()
  reopened = editorFor(JSON.parse(JSON.stringify(editor.authoredDocument)))
  reopenedBg = Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === bg.id)!
  expect(reopenedBg.fills[0].color).toBe('#123456')
  expect(reopenedBg.radii).toEqual([2, 2, 2, 2])
})

test('#5151.3 color variable Default removes the override and restores inherited binding', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Variable override')
  doc.schemaVersion = 42
  const system = (doc.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.theme = 'Default'
  system.variables.masterVar = { name: 'Master', kind: 'color', collection: 'theme', values: { Default: '#112233' } }
  system.variables.altVar = { name: 'Alt', kind: 'color', collection: 'theme', values: { Default: '#445566' } }
  const master = node('frame', 0, 0, 160, 80)
  master.name = 'Button'
  master.component = { variants: {}, properties: {} }
  const bg = node('rectangle', 8, 8, 100, 30)
  bg.name = 'Background'
  bg.fills = [paint('#112233')]
  bg.bindings = { 'fills.0.color': 'masterVar' }
  master.children = [bg.id]
  doc.nodes[master.id] = master
  doc.nodes[bg.id] = bg
  doc.pages[0].children = [master.id]
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = editorFor(doc)
  const child = () => Object.values(editor.state.doc.nodes)
    .find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === bg.id)!
  expect(child().fills[0].color).toBe('#112233')
  editor.select([instanceId])
  const host = mount(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} /></PendingEditContext.Provider>)
  const select = host.querySelector<HTMLButtonElement>(`button[aria-label="Color variable override ${child().name}"]`)!
  await setSelect(select, 'altVar')
  expect(child().fills[0].color).toBe('#445566')
  expect(editor.state.doc.nodes[instanceId].instance!.overrides[child().instanceOrigin!.key].bindings).toEqual({ 'fills.0.color': 'altVar' })
  await setSelect(select, '')
  expect(editor.state.doc.nodes[instanceId].instance!.overrides[child().instanceOrigin!.key]).toBeUndefined()
  expect(child().fills[0].color).toBe('#112233')
})

test('#5151.3 ancestor locks disable override reset and inputs', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { editor, instanceId, label, childBySource } = styleFixture()
  const textChild = childBySource(label.id)
  editor.updateProperties([instanceId], draft => {
    draft.instance!.overrides[textChild.instanceOrigin!.key] = { text: 'Changed' }
  })
  const frame = node('frame', 500, 0, 200, 100)
  frame.locked = true
  editor.change('wrap locked', draft => {
    draft.nodes[frame.id] = frame
    draft.nodes[instanceId].transform = [1, 0, 0, 1, 500, 0]
    frame.children = [instanceId]
    const page = draft.pages[0]
    page.children = page.children.filter(id => id !== instanceId)
    page.children.push(frame.id)
  })
  editor.select([instanceId])
  const host = mount(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} /></PendingEditContext.Provider>)
  const reset = host.querySelector<HTMLButtonElement>('[data-testid="sketch-reset-overrides"]')!
  expect(reset.disabled).toBe(true)
  const textInput = host.querySelector<HTMLInputElement>(`input[aria-label="Text override ${textChild.name}"]`)
  if (textInput) expect(textInput.disabled).toBe(true)
})

test('#5151.4 unchecking adjust-content-resize preserves relative sizing and frame presets keep ratios', () => {
  const doc = blank('FrameResize')
  doc.schemaVersion = 31
  const frame = node('frame', 0, 0, 400, 400)
  const child = node('rectangle', 0, 0, 200, 100)
  child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  setSketchFrameAdjustsContent(doc, frame, false)
  expect(sketchFrameAdjustsContent(doc, frame)).toBe(false)
  const patches = sketchFrameContentPatches(doc, frame.id, { width: 500, height: 400 })
  expect(patches![child.id].sizing).toMatchObject({ width: 'relative', height: 'fixed' })
  expect(patches![child.id].sizing!.widthRatio).toBeCloseTo(0.4, 8)

  const stackDoc = blank('FrameResizeStack')
  stackDoc.schemaVersion = 31
  const stackFrame = node('frame', 0, 0, 400, 400)
  stackFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 30, 0, 20], gap: 0 }
  const stackChild = node('rectangle', 0, 0, 175, 100)
  stackChild.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
  stackFrame.children = [stackChild.id]
  stackDoc.nodes[stackFrame.id] = stackFrame
  stackDoc.nodes[stackChild.id] = stackChild
  stackDoc.pages[0].children = [stackFrame.id]
  setSketchFrameAdjustsContent(stackDoc, stackFrame, false)
  const stackPatches = sketchFrameContentPatches(stackDoc, stackFrame.id, { width: 500, height: 400 })
  expect(stackPatches![stackChild.id].sizing!.widthRatio).toBeCloseTo(175 / 450, 8)

  const editor = editorFor(doc)
  editor.updateProperties([frame.id], (target, draft) => {
    target.width = 500
    const resizePatches = sketchFrameContentPatches(doc, frame.id, { width: 500, height: 400, sizing: target.sizing })
    for (const [patchId, patch] of Object.entries(resizePatches ?? {})) {
      if (patchId !== frame.id && draft.nodes[patchId]) Object.assign(draft.nodes[patchId], patch)
    }
  }, 'Resize')
  const after = editor.state.doc.nodes[child.id]
  expect(after.width).toBeCloseTo(200, 4)
  expect(after.sizing?.width).toBe('relative')
  expect(after.sizing?.widthRatio).toBeCloseTo(0.4, 6)
})

test('#5151.4 Sketch booleans inherit bottom style and Add Shapes dropdown remains switchable after Union', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Boolean style')
  doc.schemaVersion = 4
  const bottom = node('rectangle', 0, 0, 80, 80)
  bottom.fills = [paint('#ff0000')]
  const top = node('ellipse', 30, 0, 80, 80)
  top.fills = [paint('#0000ff')]
  doc.nodes[bottom.id] = bottom
  doc.nodes[top.id] = top
  doc.pages[0].children = [bottom.id, top.id]
  const plan = prepareBooleanCreate(doc, [bottom.id, top.id], { operation: 'union' }, { fresh: true }, 'existing-fill')
  expect(plan.wrapper.fills[0].color).toBe('#ff0000')

  const boolDoc = blank('Boolean picker')
  boolDoc.schemaVersion = 16
  const wrapper = node('vector', 0, 0, 100, 100)
  wrapper.booleanOperation = 'compoundEvenodd'
  const a = node('rectangle', 0, 0, 100, 100)
  const b = node('ellipse', 20, 20, 60, 60)
  wrapper.children = [a.id, b.id]
  boolDoc.nodes = { [wrapper.id]: wrapper, [a.id]: a, [b.id]: b }
  boolDoc.pages[0].children = [wrapper.id]
  const editor = editorFor(boolDoc)
  editor.select([wrapper.id])
  const host = mount(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  const section = host.querySelector<HTMLElement>('[data-testid="boolean-inspector-section"]')!
  expect(section.querySelector('button[role="combobox"]')).not.toBeNull()
  const union = section.querySelector<HTMLButtonElement>('[data-boolean-op="union"]')!
  await act(async () => { union.click() })
  expect(editor.state.doc.nodes[wrapper.id].booleanOperation).toBe('union')
  const trigger = section.querySelector<HTMLButtonElement>('button[aria-label="Boolean operation"]')
  expect(trigger).not.toBeNull()
  await act(async () => { trigger!.click() })
  const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Boolean operation"] [data-value="compoundEvenodd"]')!
  await act(async () => { option.click() })
  expect(editor.state.doc.nodes[wrapper.id].booleanOperation).toBe('compoundEvenodd')
})

test('#5151.5 selection colors preserve independent run typography and respect component override locks', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Selection colors')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.designSystem.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 24 } }
  const text = node('text', 0, 0, 120, 30)
  text.text = 'Hello'
  text.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
  text.styleRefs = { textStyle: 'body' }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const groups = selectionColors(doc, [text.id], { separateStyles: true })
  const red = groups.find(group => group.color === '#ff0000')!
  expect(red.styleId).toBeUndefined()
  expect(red.uses[0].linked).toBe(false)
  const editDoc = structuredClone(doc)
  replaceSelectionColor(editDoc.nodes[text.id], red.uses, '#00ff00', false, editDoc)
  expect(editDoc.nodes[text.id].styleRefs?.textStyle).toBe('body')
  expect(editDoc.nodes[text.id].textRuns?.[0].color).toBe('#00ff00')

  const master = node('frame', 0, 200, 120, 80)
  master.component = { variants: {}, properties: {} }
  const rect = node('rectangle', 10, 10, 80, 40)
  rect.fills = [paint('#336699')]
  master.children = [rect.id]
  doc.nodes[master.id] = master
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(master.id)
  setSketchNodeBinding(doc, master, 'sketchOverrideProperties', JSON.stringify([
    { _class: 'overrideProperty', overrideName: `${rect.id}_fillColor`, canOverride: false },
  ]))
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 20 })
  const editor = editorFor(doc)
  editor.select([instanceId])
  const host = mount(<PendingEditContext.Provider value={editor}><SelectionColorsPanel editor={editor} /></PendingEditContext.Provider>)
  const row = [...host.querySelectorAll<HTMLElement>('.selection-color-row')].find(item => item.dataset.selectionColor === '#336699')!
  expect(row).toBeTruthy()
  expect(row.querySelector('fieldset.sketch-locked-fieldset')).not.toBeNull()
  const materialized = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === rect.id)!
  expect(materialized.fills[0].color).toBe('#336699')
})

test('#5151.5 Size to Fill scales vector vertices and group children and guards locked ancestors', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Fill geometry')
  const frame = node('frame', 0, 0, 400, 300)
  const vector = node('vector', 10, 20, 100, 50)
  vector.fills = [paint('#ff0000')]
  vector.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }, { id: 'c', x: 100, y: 50 }, { id: 'd', x: 0, y: 50 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'cd', from: 'c', to: 'd' }, { id: 'da', from: 'd', to: 'a' }],
  }
  const group = node('group', 10, 120, 100, 50)
  const groupChild = node('rectangle', 0, 0, 100, 50)
  group.children = [groupChild.id]
  frame.children = [vector.id, group.id]
  doc.nodes = { [frame.id]: frame, [vector.id]: vector, [group.id]: group, [groupChild.id]: groupChild }
  doc.pages[0].children = [frame.id]
  const editor = editorFor(doc)
  editor.select([vector.id])
  expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)
  let filled = editor.state.doc.nodes[vector.id]
  expect(filled.width).toBeCloseTo(400, 5)
  expect(filled.height).toBeCloseTo(300, 5)
  expect(filled.network!.vertices.find(v => v.id === 'c')).toMatchObject({ x: 400, y: 300 })
  editor.select([group.id])
  expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)
  filled = editor.state.doc.nodes[group.id]
  expect(filled.width).toBeCloseTo(400, 5)
  expect(filled.height).toBeCloseTo(300, 5)
  expect(editor.state.doc.nodes[groupChild.id].width).toBeCloseTo(400, 3)
  expect(editor.state.doc.nodes[groupChild.id].height).toBeCloseTo(300, 3)

  const grand = node('frame', 500, 0, 400, 300)
  grand.locked = true
  const parent = node('frame', 0, 0, 400, 300)
  const leaf = node('rectangle', 10, 10, 40, 40)
  parent.children = [leaf.id]
  grand.children = [parent.id]
  doc.nodes[grand.id] = grand
  doc.nodes[parent.id] = parent
  doc.nodes[leaf.id] = leaf
  doc.pages[0].children.push(grand.id)
  editor.load(doc)
  expect(canSizeToFill(editor.state.doc, [leaf.id], editor.parentMap())).toBe(false)
  editor.select([leaf.id])
  const before = editor.state.doc
  expect(sizeSelectionToFill(editor)).toBe(false)
  expect(editor.state.doc).toBe(before)
})

test('#5151.5 pinning releases stretch, stack relative conversion uses current size, auto-pin syncs unpinned axes', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Pins')
  doc.schemaVersion = 31
  const frame = node('frame', 0, 0, 200, 200)
  const child = node('rectangle', 20, 30, 40, 50)
  child.constraints = { horizontal: 'stretch', vertical: 'start', referenceWidth: 200, referenceHeight: 200 }
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  const editor = editorFor(doc)
  editor.select([child.id])
  const host = mount(<SketchPinControls editor={editor} node={editor.state.doc.nodes[child.id]} disabled={false} />)
  const widthBtn = host.querySelector<HTMLButtonElement>('.pin-sizing-width')!
  expect(widthBtn.getAttribute('aria-pressed')).toBe('false')
  await act(async () => { widthBtn.click() })
  expect(editor.state.doc.nodes[child.id].constraints?.horizontal).not.toBe('stretch')
  expect(editor.state.doc.nodes[child.id].sizing?.width ?? 'fixed').toBe('fixed')
  rerender(host, <SketchPinControls editor={editor} node={editor.state.doc.nodes[child.id]} disabled={false} />)
  expect(host.querySelector<HTMLButtonElement>('.pin-sizing-width')!.getAttribute('aria-pressed')).toBe('true')

  const stackDoc = blank('Stack relative')
  stackDoc.schemaVersion = 31
  const stack = node('frame', 0, 0, 400, 400)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
  const stackChild = node('rectangle', 0, 0, 100, 100)
  stack.children = [stackChild.id]
  stackDoc.nodes[stack.id] = stack
  stackDoc.nodes[stackChild.id] = stackChild
  stackDoc.pages[0].children = [stack.id]
  const stackEditor = editorFor(stackDoc)
  stackEditor.select([stackChild.id])
  const panel = mount(<LayoutPanel editor={stackEditor} node={stackEditor.state.doc.nodes[stackChild.id]} ids={[stackChild.id]} uiMode="sketch" />)
  const trigger = panel.querySelector<HTMLButtonElement>('button[aria-label="Width mode"]')!
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Width mode"] [data-value="relative"]')!
  await act(async () => { option.click() })
  expect(stackEditor.state.doc.nodes[stackChild.id].sizing?.width).toBe('relative')
  expect(stackEditor.state.doc.nodes[stackChild.id].sizing?.widthRatio).toBeCloseTo(0.25, 6)

  const cmdDoc = blank('Command relative')
  cmdDoc.schemaVersion = 31
  const cmdStack = node('frame', 0, 0, 400, 400)
  cmdStack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
  const cmdChild = node('rectangle', 0, 0, 100, 100)
  cmdStack.children = [cmdChild.id]
  cmdDoc.nodes[cmdStack.id] = cmdStack
  cmdDoc.nodes[cmdChild.id] = cmdChild
  cmdDoc.pages[0].children = [cmdStack.id]
  const cmdEditor = editorFor(cmdDoc)
  cmdEditor.select([cmdChild.id])
  await dispatchEditorCommand(cmdEditor, 'sketch-width-relative')
  expect(cmdEditor.state.doc.nodes[cmdChild.id].sizing?.widthRatio).toBeCloseTo(0.25, 6)

  const autoDoc = blank('Auto pin')
  autoDoc.schemaVersion = 31
  const autoFrame = node('frame', 0, 0, 300, 200)
  const autoChild = node('rectangle', 246, 137, 40, 30)
  autoChild.constraints = { horizontal: 'scale', vertical: 'scale' }
  autoChild.bindings = { sketchFixedUnpinnedAxes: '[true,true]' }
  autoFrame.children = [autoChild.id]
  autoDoc.nodes[autoFrame.id] = autoFrame
  autoDoc.nodes[autoChild.id] = autoChild
  autoDoc.pages[0].children = [autoFrame.id]
  const autoEditor = editorFor(autoDoc)
  autoEditor.select([autoChild.id])
  await dispatchEditorCommand(autoEditor, 'auto-pin-selection')
  expect(autoEditor.state.doc.nodes[autoChild.id].bindings?.sketchFixedUnpinnedAxes).toBeUndefined()
})

test('#5151.5 Sketch Data traverses nested components, respects override locks, preserves fill stacks, and handles frame avatar slots', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Data nested')
  doc.schemaVersion = 42
  const nestedMaster = node('frame', 0, 0, 120, 40)
  nestedMaster.name = 'Badge'
  nestedMaster.component = { variants: {}, properties: {} }
  const nestedText = node('text', 0, 0, 120, 24)
  nestedText.name = 'name'
  nestedText.text = 'Default'
  nestedMaster.children = [nestedText.id]
  const master = node('frame', 0, 60, 200, 160)
  master.name = 'Card'
  master.component = { variants: {}, properties: {} }
  const nestedInstance = node('frame', 0, 0, 120, 40)
  nestedInstance.name = 'BadgeSlot'
  nestedInstance.instance = { componentId: nestedMaster.id, overrides: {}, propertyValues: {} }
  const photo = node('rectangle', 0, 60, 80, 80)
  photo.name = 'photo'
  photo.fills = [{ ...paint('#ff0000') }, { ...paint('#ffffff', 'image'), image: imageA, fit: 'cover' }]
  master.children = [nestedInstance.id, photo.id]
  for (const item of [master, nestedInstance, nestedMaster, nestedText, photo]) doc.nodes[item.id] = item
  doc.pages[0].children = [master.id, nestedMaster.id]
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 250, y: 0 })
  const editor = editorFor(doc)
  const dataset = registerSketchDataset(editor, {
    id: 'team-5151', name: 'Team', kind: 'json', items: ['Alice'], fields: ['name', 'photo'],
    records: [{ name: 'Alice', photo: imageB }],
  })
  populateSketchData(editor, { datasetId: dataset.id, targetIds: [instanceId], order: 'sequential', seed: 1 })
  const nestedTextChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === nestedText.id)
  expect(nestedTextChild?.text).toBe('Alice')
  const photoChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.source === photo.id)!
  expect(photoChild.fills).toHaveLength(2)
  expect(photoChild.fills[0].color).toBe('#ff0000')
  expect((photoChild.fills[1] as { image?: string }).image).toBe(imageB)

  // Disabled override skips the target.
  const lockedDoc = blank('Data lock')
  lockedDoc.schemaVersion = 42
  const lockedMaster = node('frame', 0, 0, 120, 40)
  lockedMaster.component = { variants: {}, properties: {} }
  const lockedText = node('text', 0, 0, 120, 24)
  lockedText.name = 'name'
  lockedText.text = 'Original'
  lockedMaster.children = [lockedText.id]
  lockedDoc.nodes[lockedMaster.id] = lockedMaster
  lockedDoc.nodes[lockedText.id] = lockedText
  lockedDoc.pages[0].children = [lockedMaster.id]
  setSketchNodeBinding(lockedDoc, lockedMaster, 'sketchOverrideProperties', JSON.stringify([
    { _class: 'overrideProperty', overrideName: `${lockedText.id}_stringValue`, canOverride: false },
  ]))
  const lockedInstance = insertInstance(lockedDoc, lockedMaster.id, lockedDoc.pages[0].id, { x: 200, y: 0 })
  const lockedEditor = editorFor(JSON.parse(JSON.stringify(lockedDoc)))
  expect(() => populateSketchData(lockedEditor, { datasetId: dataset.id, targetIds: [lockedInstance], order: 'sequential', seed: 1 })).toThrow()
  const lockedChild = Object.values(lockedEditor.state.doc.nodes).find(n => n.instanceOrigin?.source === lockedText.id)!
  expect(lockedChild.text).toBe('Original')

  // Frame card explicit field updates one text slot and still fills Frame avatar.
  const cardDoc = blank('Data card')
  cardDoc.schemaVersion = 42
  const card = node('frame', 0, 0, 300, 200)
  const title = node('text', 10, 10, 120, 24)
  title.name = 'Title'
  title.text = 'Old title'
  const subtitle = node('text', 10, 40, 120, 24)
  subtitle.name = 'Subtitle'
  subtitle.text = 'Old subtitle'
  const avatar = node('frame', 180, 10, 60, 60)
  avatar.name = 'Avatar'
  avatar.fills = [paint('#cccccc')]
  card.children = [title.id, subtitle.id, avatar.id]
  cardDoc.nodes = { [card.id]: card, [title.id]: title, [subtitle.id]: subtitle, [avatar.id]: avatar }
  cardDoc.pages[0].children = [card.id]
  const cardEditor = editorFor(cardDoc)
  const cardDataset = registerSketchDataset(cardEditor, {
    id: 'member-5151', name: 'Members', kind: 'json', items: ['Alice'], fields: ['member', 'role', 'avatar'],
    records: [{ member: 'Alice', role: 'Designer', avatar: imageB }],
  })
  populateSketchData(cardEditor, { datasetId: cardDataset.id, targetIds: [card.id], field: 'member', order: 'sequential', seed: 1 })
  expect(cardEditor.state.doc.nodes[title.id].text).toBe('Alice')
  expect(cardEditor.state.doc.nodes[subtitle.id].text).toBe('Old subtitle')
  expect(cardEditor.state.doc.nodes[avatar.id].fills.some(fill => fill.kind === 'image')).toBe(true)
})

test('#5151.5 text-on-path rejects locked, hidden, instance, busy, and boolean shapes', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Path guards')
  doc.schemaVersion = 20
  const shape = node('ellipse', 40, 40, 180, 180)
  const text = node('text', 40, 40, 140, 20)
  text.text = 'Curved'
  doc.nodes[shape.id] = shape
  doc.nodes[text.id] = text
  doc.pages[0].children = [shape.id, text.id]
  const editor = editorFor(doc)
  editor.select([shape.id, text.id])
  editor.set({ busy: true })
  await dispatchEditorCommand(editor, 'sketch-text-on-path')
  expect(editor.state.doc.nodes[text.id].textPath).toBeUndefined()
  editor.set({ busy: false })

  const lockedDoc = structuredClone(doc)
  const parent = node('frame', 0, 0, 300, 300)
  parent.locked = true
  lockedDoc.nodes[parent.id] = parent
  parent.children = [shape.id, text.id]
  lockedDoc.pages[0].children = [parent.id]
  const lockedEditor = editorFor(lockedDoc)
  lockedEditor.select([shape.id, text.id])
  await dispatchEditorCommand(lockedEditor, 'sketch-text-on-path')
  expect(lockedEditor.state.doc.nodes[text.id].textPath).toBeUndefined()

  const hiddenDoc = structuredClone(doc)
  hiddenDoc.nodes[shape.id].visible = false
  const hiddenEditor = editorFor(hiddenDoc)
  hiddenEditor.select([text.id])
  await dispatchEditorCommand(hiddenEditor, 'sketch-text-on-path')
  expect(hiddenEditor.state.doc.nodes[text.id].textPath).toBeUndefined()

  const boolDoc = blank('Path boolean')
  boolDoc.schemaVersion = 20
  const boolWrapper = node('vector', 40, 40, 180, 180)
  boolWrapper.booleanOperation = 'union'
  const b1 = node('rectangle', 0, 0, 100, 100)
  const b2 = node('ellipse', 50, 0, 100, 100)
  boolWrapper.children = [b1.id, b2.id]
  const boolText = node('text', 40, 40, 140, 20)
  boolText.text = 'Curved'
  boolDoc.nodes = { [boolWrapper.id]: boolWrapper, [b1.id]: b1, [b2.id]: b2, [boolText.id]: boolText }
  boolDoc.pages[0].children = [boolWrapper.id, boolText.id]
  const boolEditor = editorFor(boolDoc)
  boolEditor.select([boolWrapper.id, boolText.id])
  await dispatchEditorCommand(boolEditor, 'sketch-text-on-path')
  expect(boolEditor.state.doc.nodes[boolText.id].textPath).toBeUndefined()

  const instDoc = blank('Path instance')
  instDoc.schemaVersion = 20
  const master = node('frame', 0, 0, 200, 200)
  master.component = { variants: {}, properties: {} }
  const mShape = node('ellipse', 10, 10, 100, 100)
  const mText = node('text', 10, 10, 100, 20)
  mText.text = 'Inside'
  master.children = [mShape.id, mText.id]
  instDoc.nodes = { [master.id]: master, [mShape.id]: mShape, [mText.id]: mText }
  instDoc.pages[0].children = [master.id]
  const instId = insertInstance(instDoc, master.id, instDoc.pages[0].id, { x: 250, y: 0 })
  const instEditor = editorFor(instDoc)
  const childShape = Object.values(instEditor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === mShape.id)!
  const childText = Object.values(instEditor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === mText.id)!
  instEditor.select([childShape.id, childText.id])
  await dispatchEditorCommand(instEditor, 'sketch-text-on-path')
  expect(instEditor.state.doc.nodes[childText.id].textPath).toBeUndefined()
})

test('#5151.6 multi-selection Sketch inspector exposes layout/sizing/pin/corner-style controls and routes create component', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Multi sketch')
  const frame = node('frame', 0, 0, 400, 300)
  const a = node('rectangle', 20, 20, 80, 60)
  const b = node('rectangle', 120, 20, 80, 60)
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frame.id]
  const editor = editorFor(doc)
  editor.select([a.id, b.id])
  const host = mount(<PendingEditContext.Provider value={editor}><MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} /></PendingEditContext.Provider>)
  const position = host.querySelector<HTMLElement>('section[data-property-section="position"]')!
  expect(position).not.toBeNull()
  expect(host.querySelector('.figma-sizing-modes')).toBeNull()
  expect(position.querySelector('.constraint-box.sketch-constraint-box')).not.toBeNull()
  expect(position.querySelector('button[aria-label="Auto Pin Selection"]')).not.toBeNull()
  expect(host.querySelector('button[aria-label="Horizontal constraints"]')).toBeNull()
  expect(host.querySelector('button[aria-label="Corner style"]')).not.toBeNull()

  editor.select([a.id, b.id])
  let opened = 0
  const unbind = bindSketchSymbolDialog(editor, () => { opened += 1; return true })
  const create = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Create Component'))!
  await act(async () => { create.click() })
  expect(opened).toBe(1)
  expect(editor.state.doc.nodes[a.id].component).toBeUndefined()
  unbind()
})

test('#5151.7 Sketch layer tree shows mask/crop/slice indicators and slice creation guards instances/component sets', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Layer indicators')
  doc.schemaVersion = 16
  const mask = node('ellipse', 0, 0, 100, 100)
  mask.mask = true
  mask.maskType = 'alpha'
  mask.maskChain = 'start'
  const clipped = node('rectangle', 0, 0, 100, 100)
  clipped.fills = [paint('#ff0000')]
  const slice = node('slice', 0, 0, 100, 100)
  doc.nodes = { [mask.id]: mask, [clipped.id]: clipped, [slice.id]: slice }
  doc.pages[0].children = [mask.id, clipped.id, slice.id]
  const editor = editorFor(doc)
  const host = mount(<Layers editor={editor} showPages={false} />)
  expect(host.querySelector(`[data-testid="layer-${mask.id}"]`)?.getAttribute('data-mask-role')).toBe('mask')
  expect(host.querySelector(`[data-testid="layer-${clipped.id}"]`)?.getAttribute('data-mask-crop')).toBe('up')
  expect(host.querySelector(`[data-testid="layer-${clipped.id}"] [data-testid="mask-crop-arrow"]`)).not.toBeNull()
  expect(host.querySelector(`[data-testid="layer-${slice.id}"]`)?.getAttribute('data-slice-role')).toBe('slice')

  const compDoc = blank('Slice guards')
  compDoc.schemaVersion = 16
  const master = node('frame', 0, 0, 120, 80)
  master.component = { variants: {}, properties: {} }
  const rect = node('rectangle', 10, 10, 60, 40)
  master.children = [rect.id]
  compDoc.nodes = { [master.id]: master, [rect.id]: rect }
  compDoc.pages[0].children = [master.id]
  const instId = insertInstance(compDoc, master.id, compDoc.pages[0].id, { x: 200, y: 0 })
  const compEditor = editorFor(compDoc)
  const instChild = Object.values(compEditor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === rect.id)!
  const instHost = mount(<NodeExportPanel editor={compEditor} node={instChild} figmaMode={false} />)
  const sliceBtn = instHost.querySelector<HTMLButtonElement>('button[aria-label="Create Slice"]')!
  expect(sliceBtn.disabled).toBe(true)
  expect(compEditor.change('noop', () => {}).status).toBe('unchanged')

  const setDoc = blank('Slice set')
  setDoc.schemaVersion = 16
  const set = node('section', 0, 0, 200, 120)
  set.componentSet = true
  const variant = node('frame', 0, 0, 100, 100)
  variant.component = { variants: { State: 'Default' }, properties: {} }
  const vrect = node('rectangle', 0, 0, 40, 40)
  variant.children = [vrect.id]
  set.children = [variant.id]
  setDoc.nodes = { [set.id]: set, [variant.id]: variant, [vrect.id]: vrect }
  setDoc.pages[0].children = [set.id]
  const setEditor = editorFor(setDoc)
  const setHost = mount(<NodeExportPanel editor={setEditor} node={variant} figmaMode={false} />)
  expect(setHost.querySelector<HTMLButtonElement>('button[aria-label="Create Slice"]')!.disabled).toBe(true)
})

test('#5151.7 single-corner rounded keeps other smooth corners and detach guards sectioned variants and keeps set properties', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Corner smoothing')
  doc.schemaVersion = 42
  const rect = node('rectangle', 0, 0, 120, 120)
  rect.radii = [16, 16, 16, 16]
  rect.smoothing = 0.6
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = editorFor(doc)
  editor.select([rect.id])
  const host = mount(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  const independent = host.querySelector<HTMLButtonElement>('button[aria-label="Independent corners"]')!
  act(() => { independent.click() })
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Top left"]')!
  act(() => { input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
  const rounded = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Rounded"]')!
  act(() => { rounded.click() })
  const edited = editor.authoredDocument.nodes[rect.id]
  expect(edited.smoothing).toBeCloseTo(0.6, 6)
  expect(edited.cornerStyles?.[0]).toBe('rounded')
  expect(edited.cornerStyles?.[1]).toBeNull()
  expect(() => validateDocument(JSON.parse(JSON.stringify(editor.authoredDocument)))).not.toThrow()

  const setDoc = blank('Variant section detach')
  setDoc.schemaVersion = 16
  const set = node('section', 0, 0, 300, 200)
  set.componentSet = true
  set.componentSetProperties = {
    label: { name: 'Label', kind: 'text', targetKey: 'missing', defaultValue: 'x' },
  }
  const section = node('section', 10, 10, 200, 150)
  const variant = node('frame', 0, 0, 100, 100)
  variant.component = { variants: { State: 'Default' }, properties: {} }
  const keepVariant = node('frame', 220, 10, 60, 100)
  keepVariant.component = { variants: { State: 'Hover' }, properties: {} }
  const vtext = node('text', 0, 0, 60, 20)
  vtext.text = 'V'
  variant.children = [vtext.id]
  section.children = [variant.id]
  set.children = [section.id, keepVariant.id]
  setDoc.nodes = { [set.id]: set, [section.id]: section, [variant.id]: variant, [keepVariant.id]: keepVariant, [vtext.id]: vtext }
  setDoc.pages[0].children = [set.id]
  const setEditor = editorFor(setDoc)
  let confirm: (() => void) | undefined
  const close = bindSketchDetachPrompt(setEditor, prompt => { confirm = prompt.remove })
  expect(canDetachSketchSymbols(setEditor, [variant.id])).toBe(true)
  setEditor.select([variant.id])
  expect(detachSketchSymbols(setEditor, 'instance', [variant.id])).toBeUndefined()
  expect(confirm).toBeDefined()
  confirm!()
  expect(setEditor.state.doc.nodes[variant.id].component).toBeUndefined()
  expect(setEditor.state.doc.nodes[set.id].componentSetProperties).toEqual(set.componentSetProperties)
  expect(setEditor.state.doc.nodes[section.id].children).not.toContain(variant.id)
  expect(setEditor.state.doc.pages[0].children).toContain(variant.id)
  setEditor.undo()
  expect(setEditor.state.doc.nodes[variant.id].component).toEqual(variant.component)
  expect(setEditor.state.doc.nodes[section.id].children).toEqual([variant.id])
  close()
})
