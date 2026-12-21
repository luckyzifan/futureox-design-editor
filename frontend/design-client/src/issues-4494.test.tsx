// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank, node, paint, stroke, effect, validateDocument, type DesignDocument } from './model'
import { emptySystem, variableValue } from './design-system'
import { clearBindingOverride } from './components'
import { variableReferences, deleteVariable } from './variable-editing'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'
import { duplicatePaintRow, movePaintRow, reconcilePaintRowBindings, removeEffectRow } from './paint-row-clipboard'
import { SolidFillColorInput } from './ColorPickerPopover'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
})

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  roots.push({ root, host })
  return host
}

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

test('#4494-1 cornerRadius number binding resolves rectangle/frame/section radii and polygon scalar', () => {
  const doc = blank('Corner binding')
  doc.schemaVersion = 42
  const system = (doc.designSystem = emptySystem())
  system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.c = 'Default'
  system.variables.r = { name: 'Radius', collection: 'c', kind: 'number', values: { Default: 12 } }
  const rect = node('rectangle', 0, 0, 80, 40)
  const frame = node('frame', 100, 0, 80, 40)
  const section = node('section', 200, 0, 80, 40)
  const polygon = node('polygon', 300, 0, 80, 40)
  polygon.points = 5
  for (const item of [rect, frame, section, polygon]) {
    item.bindings = { cornerRadius: 'r' }
    doc.nodes[item.id] = item
  }
  doc.pages[0].children = [rect.id, frame.id, section.id, polygon.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const state = editor.state.doc
  expect(state.nodes[rect.id].radii).toEqual([12, 12, 12, 12])
  expect(state.nodes[frame.id].radii).toEqual([12, 12, 12, 12])
  expect(state.nodes[section.id].radii).toEqual([12, 12, 12, 12])
  expect(state.nodes[polygon.id].cornerRadius).toBe(12)
  expect(() => validateDocument(state)).not.toThrow()
})

test('#4494-2 clearBindingOverride clears a stored compound override ancestor for the bound path', () => {
  const doc = blank('Clear override')
  const instance = node('frame', 0, 0, 100, 100)
  instance.instance = {
    componentId: 'main',
    propertyValues: {},
    overrides: {
      rect: {
        fills: [paint('#ff0000')],
        opacity: 0.5,
        'fills.0.color': 'stale',
      },
    },
  }
  const generated = node('rectangle', 0, 0, 50, 50)
  generated.instanceOrigin = { owner: instance.id, key: 'rect', source: 'rect' }
  doc.nodes[instance.id] = instance
  doc.nodes[generated.id] = generated
  doc.pages[0].children = [instance.id]

  clearBindingOverride(doc, generated.id, 'fills.0.color')
  expect(doc.nodes[instance.id].instance?.overrides.rect).toEqual({ opacity: 0.5 })
  clearBindingOverride(doc, generated.id, 'opacity')
  expect(doc.nodes[instance.id].instance?.overrides.rect).toBeUndefined()
})

test('#4494-2 componentOverrides binding drives instance property values in the kernel', () => {
  const doc = blank('Component override binding')
  doc.schemaVersion = 4
  const main = node('frame', 0, 0, 120, 60)
  main.component = { variants: {}, properties: {} }
  const label = node('rectangle', 10, 10, 60, 30)
  main.children = [label.id]
  label.componentKey = 'shape'
  const instance = node('frame', 200, 0, 120, 60)
  instance.instance = {
    componentId: main.id,
    propertyValues: {},
    overrides: {},
  }
  instance.bindings = { 'componentOverrides.show': 'flag' }
  const system = (doc.designSystem = emptySystem())
  system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.c = 'Default'
  system.variables.flag = { name: 'Flag', collection: 'c', kind: 'boolean', values: { Default: false } }
  main.component.properties.show = { name: 'Show', kind: 'boolean', targetKey: 'shape', defaultValue: true }
  doc.nodes[main.id] = main
  doc.nodes[label.id] = label
  doc.nodes[instance.id] = instance
  doc.pages[0].children = [main.id, instance.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const state = editor.state.doc
  expect(state.nodes[instance.id].instance?.propertyValues.show).toBe(false)
  const child = Object.values(state.nodes).find(item => item.instanceOrigin?.owner === instance.id)!
  expect(child.visible).toBe(false)
  expect(() => validateDocument(state)).not.toThrow()

  const rootOverrideDoc = structuredClone(doc)
  const rootInstance = rootOverrideDoc.nodes[instance.id]
  delete rootInstance.bindings
  rootInstance.instance!.overrides.$root = { bindings: { 'componentOverrides.show': 'flag' } }
  const second = new Editor(rootOverrideDoc)
  editors.push(second)
  expect(second.state.doc.nodes[instance.id].instance?.propertyValues.show).toBe(false)
  const secondChild = Object.values(second.state.doc.nodes).find(item => item.instanceOrigin?.owner === instance.id)!
  expect(secondChild.visible).toBe(false)
})


test('#4494-2 editing an overridden instance fill opacity keeps its bound color variable live across modes', () => {
  const doc = blank('Overridden bound fill')
  doc.schemaVersion = 6
  const system = (doc.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.ink = { name: 'Ink', kind: 'color', collection: 'theme', values: { Light: '#00aa00', Dark: '#0000ff' } }
  const main = node('frame', 0, 0, 120, 80)
  main.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 60, 40)
  child.fills = [paint('#00aa00')]
  child.bindings = { 'fills.0.color': 'ink' }
  main.children = [child.id]
  doc.nodes[main.id] = main
  doc.nodes[child.id] = child
  doc.pages[0].children = [main.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([main.id])
  editor.createComponent()
  editor.insertComponent(editor.state.selection[0])
  const instanceId = editor.state.selection[0]
  const generated = () => Object.values(editor.state.doc.nodes).find(item => item.instanceOrigin?.owner === instanceId && item.kind === 'rectangle')!
  expect(generated().fills[0].color).toBe('#00aa00')
  editor.updateProperties([generated().id], item => { item.fills[0].opacity = 0.5 }, '修改填充不透明度')
  expect(generated().fills[0].opacity).toBe(0.5)
  expect(generated().fills[0].color).toBe('#00aa00')
  editor.change('切换暗色模式', draft => { draft.designSystem!.activeModes.theme = 'Dark' })
  expect(generated().fills[0].color).toBe('#0000ff')
  expect(generated().fills[0].opacity).toBe(0.5)
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#4494-3 cross-collection alias second hop uses the active extended collection override', () => {
  const doc = blank('Alias')
  const system = (doc.designSystem = emptySystem())
  system.collections.baseA = { name: 'Base A', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.collections.childA = { name: 'Child A', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'baseA' }
  system.collections.baseB = { name: 'Base B', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.collections.childB = {
    name: 'Child B', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'baseB',
    overrides: { semanticB: { Dark: '#00ff00' } },
  }
  system.activeModes = { baseA: 'Light', childA: 'Dark', baseB: 'Light', childB: 'Dark' }
  system.variables.semanticA = {
    name: 'A', collection: 'baseA', kind: 'color',
    values: { Light: { alias: 'semanticB' }, Dark: { alias: 'semanticB' } },
  }
  system.variables.semanticB = {
    name: 'B', collection: 'baseB', kind: 'color', values: { Light: '#0000ff', Dark: '#0000ff' },
  }
  expect(variableValue(system, 'semanticA')).toBe('#00ff00')

  const plain = blank('Doc mode')
  const s = (plain.designSystem = emptySystem())
  s.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  s.collections.brand = {
    name: 'Brand', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'base',
    overrides: { blue: { Dark: '#ff3300' } },
  }
  s.activeModes = { base: 'Light', brand: 'Light' }
  s.variables.blue = { name: 'Blue', collection: 'base', kind: 'color', values: { Light: '#0055ff', Dark: '#4488ff' } }
  expect(variableValue(s, 'blue')).toBe('#0055ff')
  s.activeModes.brand = 'Dark'
  expect(variableValue(s, 'blue')).toBe('#ff3300')
})

test('#4494-3 variableReferences and deleteVariable include extended collection overrides', () => {
  const doc = blank('Delete parent variable')
  const system = (doc.designSystem = emptySystem())
  system.collections.base = { name: 'Base', modes: ['Light'], defaultMode: 'Light' }
  system.collections.child = {
    name: 'Child', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'base',
    overrides: { parent: { Light: '#112233' } },
  }
  system.activeModes = { base: 'Light', child: 'Light' }
  system.variables.parent = { name: 'Parent', collection: 'base', kind: 'color', values: { Light: '#000000' } }
  system.variables.alias = { name: 'Alias', collection: 'base', kind: 'color', values: { Light: { alias: 'parent' } } }
  expect(variableReferences(doc, 'parent').length).toBeGreaterThanOrEqual(2)
  expect(() => deleteVariable(doc, 'parent')).toThrow()
  system.variables.alias.values.Light = '#ffffff'
  expect(() => deleteVariable(doc, 'parent')).toThrow()
})

test('#4494-4 variable token import adds a mode safely and round-trips easing and timing defaults', () => {
  const doc = blank('Tokens')
  doc.schemaVersion = 36
  const system = (doc.designSystem = emptySystem())
  system.collections.c = { name: 'Primitives', modes: ['Mode 1'], defaultMode: 'Mode 1' }
  system.activeModes.c = 'Mode 1'
  system.variables.gap = { name: 'Gap', kind: 'number', collection: 'c', values: { 'Mode 1': 16 } }
  system.variables.ease = { name: 'Ease', kind: 'easing', collection: 'c', values: { 'Mode 1': 'ease-in' } }
  system.variables.delay = { name: 'Delay', kind: 'timing', collection: 'c', values: { 'Mode 1': 20 } }
  const exported = exportVariableModeTokens(doc, 'c', 'Mode 1')
  const parsed = JSON.parse(exported.json)
  parsed.$extensions['com.figma.modeName'] = 'Mode 2'
  parsed['New Motion'] = {
    $type: 'duration', $value: { value: 40, unit: 'ms' },
    $extensions: { 'com.futureox.variableKind': 'timing' },
  }
  parsed['New Ease'] = {
    $type: 'cubicBezier', $value: 'ease-in',
    $extensions: { 'com.futureox.variableKind': 'easing' },
  }
  const editor = new Editor(doc)
  editors.push(editor)
  editor.change('导入变量模式', draft => importVariableModeTokens(draft, 'c', JSON.stringify(parsed)))
  const state = editor.state.doc
  expect(state.designSystem!.collections.c.modes).toEqual(['Mode 1', 'Mode 2'])
  expect(state.designSystem!.variables.gap.values['Mode 2']).toBe(16)
  expect(state.designSystem!.variables.ease.values['Mode 2']).toBe('ease-in')
  expect(Object.values(state.designSystem!.variables).find(v => v.name === 'New Motion')?.values['Mode 2']).toBe(40)
  expect(Object.values(state.designSystem!.variables).find(v => v.name === 'New Ease')?.values['Mode 2']).toBe('ease-in')
  expect(() => validateDocument(state)).not.toThrow()
})

test('#4494-4 paint rows duplicate/move bindings, clean effect bindings, and drop stale stop bindings', () => {
  const shape = node('rectangle')
  shape.fills = [paint('#111111', 'linear'), paint('#222222')]
  shape.fills[0].stops = [{ offset: 0, color: '#111111' }, { offset: 1, color: '#333333' }]
  shape.strokes = [stroke('#444444', 2), stroke('#555555', 3)]
  shape.effects = [effect('shadow'), effect('blur')]
  shape.bindings = {
    'fills.0.color': 'a', 'fills.1.color': 'b',
    'fills.0.stops.0.color': 'stop-a', 'fills.1.stops.0.color': 'stale-stop',
    'strokes.0.paint.color': 's-a', 'strokes.1.width': 's-b',
    'effects.0.color': 'fx-a', 'effects.1.radius': 'fx-b',
  }
  expect(duplicatePaintRow(shape, 'fills', 0)).toBe(1)
  expect(shape.bindings?.['fills.0.color']).toBe('a')
  expect(shape.bindings?.['fills.1.color']).toBe('a')
  expect(shape.bindings?.['fills.2.color']).toBe('b')
  expect(movePaintRow(shape, 'strokes', 0, 1)).toBe(true)
  expect(shape.bindings?.['strokes.0.width']).toBe('s-b')
  expect(shape.bindings?.['strokes.1.paint.color']).toBe('s-a')
  // Range shift: moving row 0 to row 2 moves 0->2 and shifts 1->0, 2->1.
  const moved = node('rectangle')
  moved.fills = [paint('#111111'), paint('#222222'), paint('#333333')]
  moved.bindings = { 'fills.0.color': 'a', 'fills.1.color': 'b', 'fills.2.color': 'c' }
  expect(movePaintRow(moved, 'fills', 0, 2)).toBe(true)
  expect(moved.bindings).toEqual({ 'fills.0.color': 'b', 'fills.1.color': 'c', 'fills.2.color': 'a' })
  expect(removeEffectRow(shape, 0)).toBe(true)
  expect(shape.bindings?.['effects.0.color']).toBeUndefined()
  expect(shape.bindings?.['effects.0.radius']).toBe('fx-b')
  shape.fills[0].kind = 'solid'
  reconcilePaintRowBindings(shape, 'fills', 0)
  expect(shape.bindings?.['fills.0.stops.0.color']).toBeUndefined()
  expect(shape.bindings?.['fills.0.color']).toBe('a')
})

test('#4494-4 color picker update variable writes the node effective mode instead of defaultMode', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Mode update')
  doc.schemaVersion = 6
  const system = (doc.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#0000ff' } }
  const shape = node('rectangle', 0, 0, 60, 60)
  shape.fills = [paint('#ff0000')]
  shape.bindings = { 'fills.0.color': 'brand' }
  shape.variableModes = { theme: 'Dark' }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editors.push(editor)
  expect(editor.state.doc.nodes[shape.id].fills[0].color).toBe('#0000ff')
  const host = mount(
    <PendingEditContext.Provider value={editor}>
      <SolidFillColorInput target={{ kind: 'solid-fill', nodeId: shape.id, fillId: shape.fills[0].id, fillIndex: 0 }}
        value="#0000ff" label="颜色" />
    </PendingEditContext.Provider>,
  )
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="颜色"]')!.click() })
  const colorInput = document.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
  await act(async () => setInput(colorInput, '#00ff00'))
  const update = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '更新变量')!
  await act(async () => { update.click() })
  const values = editor.state.doc.designSystem!.variables.brand.values
  expect(values.Dark).toBe('#00ff00')
  expect(values.Light).toBe('#ff0000')
  expect(editor.state.doc.nodes[shape.id].fills[0].color).toBe('#00ff00')
})
