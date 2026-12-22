import { afterEach, beforeAll, expect, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { Editor } from './engine'
import { initializePicking } from './kernel/picking'
import { blank, defaultLayout, defaultTextStyle, node, paint, stroke, validateDocument } from './model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { allParents } from './geometry'
import { emptySystem, installLibrary, prepareDesignLibrary, uninstallLibrary } from './design-system'
import { userPages } from './fig-document'
import { movePaintRow, removePaintRow, removePaintRowById } from './paint-row-clipboard'
import { variableVisibleForBinding } from './variable-editing'
import {
  createMain, insertInstance, resetInstance, switchVariant,
} from './components'
import { assignSlot, declareSlot } from './component-slots'
import { componentFixture, originNode } from './component-fixtures'

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(await readFile(new URL('./generated/design-kernel/design_kernel_bg.wasm', import.meta.url))),
    font: new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
  })
})
afterEach(() => interfacePreference.reset())

function maskFixture() {
  const doc = blank('mask grouping'), behind = node('rectangle', 0, 0, 28, 16)
  const mask = node('rectangle', 8, 4, 8, 8)
  const selected = node('rectangle', 0, 0, 28, 16)
  const unrelated = node('rectangle', 60, 40, 20, 20)
  behind.fills = [paint('#ff0000')]
  mask.fills = [paint('#ffffff')]
  selected.fills = [paint('#0000ff')]
  unrelated.fills = [paint('#00ff00')]
  doc.nodes = Object.fromEntries([behind, mask, selected, unrelated].map(layer => [layer.id, layer]))
  doc.pages[0].children = [behind.id, mask.id, selected.id, unrelated.id]
  return { doc, mask, selected, unrelated }
}

test('#2621 Figma multi-selection creates a Mask group from selected layers only and ungroups cleanly', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, mask, selected, unrelated } = maskFixture()
  const editor = new Editor(doc)
  try {
    const before = editor.authoredDocument
    editor.select([selected.id, mask.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    const after = editor.authoredDocument
    const groupId = allParents(after).get(mask.id)!
    expect(groupId).toBe(allParents(after).get(selected.id))
    expect(after.nodes[groupId]).toMatchObject({ kind: 'group', children: [mask.id, selected.id] })
    expect(after.nodes[groupId].name).toMatch(/蒙版组|Mask group/)
    expect(after.nodes[mask.id]).toMatchObject({ mask: true, maskType: 'alpha', maskChain: 'start' })
    expect(after.pages[0].children).toEqual([before.pages[0].children[0], groupId, unrelated.id])
    expect(after.nodes[unrelated.id]).toEqual(before.nodes[unrelated.id])
    editor.select([groupId])
    editor.ungroup()
    expect(editor.authoredDocument.nodes[mask.id]).toMatchObject({ mask: false })
    expect(editor.authoredDocument.nodes[mask.id].maskType).toBeUndefined()
    expect(editor.authoredDocument.nodes[mask.id].maskChain).toBeUndefined()
    expect(editor.authoredDocument.nodes[unrelated.id]).toEqual(before.nodes[unrelated.id])
  } finally {
    editor.dispose()
  }
})

test('#2621 repeating the multiselection mask command clears the mask without nesting wrappers', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, mask, selected } = maskFixture()
  const editor = new Editor(doc)
  try {
    editor.select([mask.id, selected.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    const holder = allParents(editor.authoredDocument).get(mask.id)!
    await dispatchEditorCommand(editor, 'mask-selection')
    const after = editor.authoredDocument
    expect(after.nodes[holder].children).toEqual([mask.id, selected.id])
    expect(after.nodes[mask.id]).toMatchObject({ mask: false })
    expect(after.nodes[mask.id].maskType).toBeUndefined()
    expect(after.nodes[mask.id].maskChain).toBeUndefined()
  } finally {
    editor.dispose()
  }
})

test.each(['figma', 'sketch'] as const)('#2621 new %s containers use their compositing mode', mode => {
  interfacePreference.set({ uiMode: mode })
  const editor = new Editor(blank())
  try {
    const bounds = { x: 0, y: 0, width: 100, height: 60 }
    const frame = editor.add('frame', bounds)
    const section = editor.add('section', bounds)
    const shape = editor.add('rectangle', bounds)
    editor.select([shape])
    const component = editor.createComponent()
    const { nodes } = editor.authoredDocument
    expect(nodes[frame].blend).toBe('pass-through')
    expect(nodes[section].blend).toBe('pass-through')
    expect(nodes[component].blend).toBe('pass-through')
    expect(nodes[shape].blend).toBe('normal')
  } finally {
    editor.dispose()
  }
})

test.each(['figma', 'sketch'] as const)('#5149 new %s stack wrappers and instances pass through', mode => {
  interfacePreference.set({ uiMode: mode })
  const editor = new Editor(blank())
  try {
    const a = editor.add('rectangle', { x: 0, y: 0, width: 20, height: 20 })
    const b = editor.add('rectangle', { x: 30, y: 0, width: 20, height: 20 })
    editor.select([a, b])
    expect(editor.autoLayout('horizontal')).toMatchObject({ status: 'committed' })
    const wrapper = Object.values(editor.authoredDocument.nodes).find(n => n.kind === 'frame' && n.layout)!
    expect(wrapper.blend).toBe('pass-through')
    const component = editor.createComponent()
    expect(editor.authoredDocument.nodes[component].blend).toBe('pass-through')
    const instanceDoc = structuredClone(editor.authoredDocument)
    const instance = insertInstance(instanceDoc, component, editor.state.page, { x: 200, y: 0 })
    expect(instanceDoc.nodes[instance].blend).toBe('pass-through')
  } finally {
    editor.dispose()
  }
})

test('#2622 paint row deletion and reordering move variable bindings with their row', () => {
  const shape = node('rectangle')
  shape.fills = [paint('#111111'), paint('#222222')]
  shape.strokes = [stroke('#333333', 2), stroke('#444444', 4)]
  shape.bindings = {
    'fills.0.color': 'fill-a', 'fills.1.color': 'fill-b',
    'strokes.0.paint.color': 'stroke-a', 'strokes.1.width': 'stroke-b',
  }
  expect(movePaintRow(shape, 'fills', 0, 1)).toBe(true)
  expect(shape.bindings).toMatchObject({ 'fills.0.color': 'fill-b', 'fills.1.color': 'fill-a' })
  expect(movePaintRow(shape, 'strokes', 1, 0)).toBe(true)
  expect(shape.bindings).toMatchObject({ 'strokes.0.width': 'stroke-b', 'strokes.1.paint.color': 'stroke-a' })
  expect(removePaintRow(shape, 'fills', 0)).toBe(true)
  expect(shape.bindings?.['fills.0.color']).toBe('fill-a')
  expect(shape.bindings?.['fills.1.color']).toBeUndefined()
  expect(removePaintRowById(shape, 'strokes', shape.strokes[0].id)).toBe(true)
  expect(shape.bindings?.['strokes.0.paint.color']).toBe('stroke-a')
  expect(shape.bindings?.['strokes.1.width']).toBeUndefined()
  const single = node('rectangle')
  single.fills = [paint()]
  single.bindings = { 'fills.0.color': 'only' }
  expect(removePaintRow(single, 'fills', 0)).toBe(true)
  expect(single.bindings).toBeUndefined()
})

test('#2622 removing auto layout clears bound gap/padding instead of rejecting the edit', () => {
  const doc = blank('bound layout'), frame = node('frame', 20, 20, 240, 120), child = node('rectangle', 10, 10, 40, 30)
  frame.children = [child.id]
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  frame.bindings = { 'layout.gap': 'gap', 'layout.padding.0': 'padding' }
  doc.schemaVersion = 6
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['day'], defaultMode: 'day' }
  doc.designSystem.variables.gap = { name: 'Gap', collection: 'theme', kind: 'number', values: { day: 12 } }
  doc.designSystem.variables.padding = { name: 'Padding', collection: 'theme', kind: 'number', values: { day: 16 } }
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    editor.autoLayout('none')
    expect(editor.state.doc.nodes[frame.id].layout).toBeUndefined()
    expect(editor.state.doc.nodes[frame.id].bindings).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[frame.id].layout).toBeDefined()
    expect(editor.state.doc.nodes[frame.id].bindings).toEqual({ 'layout.gap': 'gap', 'layout.padding.0': 'padding' })
  } finally {
    editor.dispose()
  }
})

test('#2622 variable scopes cover layout.padding and respect the target layer type', () => {
  const gap = { kind: 'number', scopes: ['GAP'] }
  expect(variableVisibleForBinding(gap, 'layout.gap')).toBe(true)
  expect(variableVisibleForBinding(gap, 'layout.padding.0')).toBe(true)
  expect(variableVisibleForBinding(gap, 'layout.padding.3', 'frame')).toBe(true)
  expect(variableVisibleForBinding(gap, 'layout.padding.0', 'rectangle')).toBe(false)
  const textFill = { kind: 'color', scopes: ['TEXT_FILL'] }
  expect(variableVisibleForBinding(textFill, 'fills.0.color')).toBe(false)
  expect(variableVisibleForBinding(textFill, 'fills.0.color', 'rectangle')).toBe(false)
  expect(variableVisibleForBinding(textFill, 'fills.0.color', 'text')).toBe(true)
  const shapeFill = { kind: 'color', scopes: ['SHAPE_FILL'] }
  expect(variableVisibleForBinding(shapeFill, 'fills.0.color', 'rectangle')).toBe(true)
  expect(variableVisibleForBinding(shapeFill, 'fills.0.color', 'text')).toBe(false)
})

test('#2622 shared text styles carry their font size into the resolved node', () => {
  const doc = blank('shared text style'), text = node('text', 0, 0, 200, 60)
  text.text = 'Heading'
  text.fontSize = 16
  text.textStyle = defaultTextStyle()
  text.styleRefs = { textStyle: 'heading' }
  doc.schemaVersion = 4
  doc.designSystem = emptySystem()
  doc.designSystem.styles.heading = {
    name: 'Heading 48', kind: 'text', value: { ...defaultTextStyle(), weight: 700, fontSize: 48 },
  }
  doc.nodes = { [text.id]: text }
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  try {
    expect(editor.state.doc.nodes[text.id].fontSize).toBe(48)
    expect(editor.state.doc.nodes[text.id].textStyle?.weight).toBe(700)
  } finally {
    editor.dispose()
  }
})

test('#2623 multi-selection creates a component from every editable ordinary layer', () => {
  const doc = blank('components from shapes'), a = node('rectangle', 0, 0, 80, 40), b = node('text', 120, 0, 120, 40)
  b.text = 'Label'
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  try {
    editor.select([a.id, b.id])
    const result = editor.createSelectedComponents(false)
    expect(result.status).toBe('committed')
    const components = Object.values(editor.state.doc.nodes).filter(layer => layer.component)
    expect(components).toHaveLength(2)
    for (const component of components) {
      expect(component.kind).toBe('frame')
      expect(component.children).toHaveLength(1)
    }
    expect(editor.state.selection).toHaveLength(2)
  } finally {
    editor.dispose()
  }
})

test('#2623 reset instance clears assigned slots and returns their content to the page', () => {
  const d = blank('slots'), main = node('frame'), host = node('frame'), content = node('text')
  main.children = [host.id]
  content.text = 'Free content'
  for (const layer of [main, host, content]) d.nodes[layer.id] = layer
  d.pages[0].children = [main.id, content.id]
  createMain(d, [main.id], d.pages[0].id)
  declareSlot(d, host.id, 'Body', 'body')
  d.schemaVersion = 15
  const id = insertInstance(d, main.id, d.pages[0].id, { x: 300, y: 0 })
  assignSlot(d, id, 'body', [content.id])
  expect(d.nodes[id].instance?.slotContents).toEqual({ body: [content.id] })
  resetInstance(d, id)
  expect(d.nodes[id].instance?.slotContents || {}).toEqual({})
  expect(d.pages[0].children).toContain(content.id)
  expect(d.nodes[content.id].text).toBe('Free content')
})

test('#2623 replacing a nested instance updates the parent instance-swap property value', () => {
  const { doc, ids } = componentFixture()
  const editor = new Editor(doc)
  try {
    const key = editor.state.doc.nodes[ids.slot].componentKey!
    const nested = originNode(editor.state.doc, ids.a, key)
    editor.swapInstance(nested.id, ids.iconB)
    expect(editor.authoredDocument.nodes[ids.a].instance?.propertyValues[ids.icon]).toBe(ids.iconB)
  } finally {
    editor.dispose()
  }
})

test('#2623 Sketch variant switching honors preserve-instance-size', () => {
  const doc = blank('variant size'), first = node('frame', 0, 0, 80, 40), second = node('frame', 0, 80, 200, 100)
  first.component = { variants: { State: 'A' }, properties: {} }
  second.component = { variants: { State: 'B' }, properties: {} }
  const set = node('section', 0, 0, 320, 240)
  set.componentSet = true
  set.children = [first.id, second.id]
  const instance = node('frame', 500, 0, 300, 150)
  instance.instance = { componentId: first.id, overrides: {}, propertyValues: {} }
  for (const layer of [first, second, set, instance]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [set.id, instance.id]
  switchVariant(doc, instance.id, 'State', 'B', 'en', true)
  expect(doc.nodes[instance.id].width).toBe(300)
  expect(doc.nodes[instance.id].height).toBe(150)
  expect(doc.nodes[instance.id].instance?.componentId).toBe(second.id)
})

test('#2623 installed library pages stay out of the page list and uninstall removes the release', async () => {
  const source = blank('Mounted library'), button = node('frame', 0, 0, 120, 40)
  button.name = 'Button'
  button.component = { variants: {}, properties: {} }
  button.componentKey = '$root'
  source.nodes[button.id] = button
  source.pages[0].children = [button.id]
  const target = blank('Consumer')
  const library = await prepareDesignLibrary(source, target)
  installLibrary(target, library)
  expect(Object.keys(target.designSystem!.libraries)).toHaveLength(1)
  expect(userPages(target).map(page => page.name)).toEqual(['页面 1'])
  const installedPage = target.designSystem!.libraries[source.id].pageId
  expect(target.pages.some(page => page.id === installedPage)).toBe(true)
  const installedButton = target.designSystem!.libraries[source.id].nodeMap[button.id]
  const local = node('rectangle')
  target.nodes[local.id] = local
  target.nodes[installedButton].children.push(local.id)
  const beforeRejectedUninstall = structuredClone(target)
  expect(() => uninstallLibrary(target, source.id)).toThrow(/本地编辑的图层/)
  expect(target).toEqual(beforeRejectedUninstall)
  target.nodes[installedButton].children.pop()
  target.pages[0].children.push(local.id)
  uninstallLibrary(target, source.id)
  expect(target.designSystem?.libraries ?? {}).toEqual({})
  expect(target.nodes[installedButton]).toBeUndefined()
  expect(target.pages.some(page => page.id === installedPage)).toBe(false)
  expect(Object.keys(target.nodes)).toEqual([local.id])
  expect(() => validateDocument(target)).not.toThrow()
})

test('#2621 an unlocked empty-alpha mask group stays selectable after deselection', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('empty mask hit'), group = node('group', 0, 0, 64, 64)
  const mask = node('rectangle', 0, 0, 64, 64), content = node('rectangle', 0, 0, 64, 64)
  mask.mask = true
  mask.fills = []
  content.fills = []
  group.children = [mask.id, content.id]
  doc.nodes = { [group.id]: group, [mask.id]: mask, [content.id]: content }
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)
  try {
    editor.select([])
    expect(editor.hit({ x: 32, y: 32 }, false)).toBe(group.id)
    editor.select([group.id])
    editor.select([])
    expect(editor.hit({ x: 32, y: 32 }, false)).toBe(group.id)
    // Outside the mask bounds nothing is picked.
    expect(editor.hit({ x: 90, y: 90 }, false)).toBe(null)
  } finally {
    editor.dispose()
  }
})
