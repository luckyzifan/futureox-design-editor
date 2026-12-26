// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, validateDocument } from './model'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { deleteSharedStyleInDraft } from './shared-style-apply'
import { DesignTools } from './DesignTools'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { interfacePreference } from './interface-preference'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const editors: Editor[] = []
const mounts: { host: HTMLDivElement; root: Root }[] = []
afterEach(() => {
  while (mounts.length) {
    const { host, root } = mounts.pop()!
    act(() => root.unmount())
    host.remove()
  }
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})
function makeEditor(doc: ReturnType<typeof blank>) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounts.push({ host, root })
  return host
}
function fixture() {
  const doc = blank('Shared style delete')
  doc.schemaVersion = 26
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#2563eb', Dark: '#1d4ed8' } }
  system.variables.weight = { name: 'Weight', kind: 'number', collection: 'theme', values: { Light: 700, Dark: 600 } }
  system.styles.fillStyle = {
    name: 'Brand fill', kind: 'paint', value: [paint('#2563eb')],
    bindings: { 'fills.0.color': 'brand' },
  }
  system.styles.heading = {
    name: 'Heading', kind: 'text', value: { ...defaultTextStyle(), weight: 700, fontSize: 22 },
    bindings: { 'textStyle.weight': 'weight' },
  }
  const main = node('frame', 0, 0, 160, 100)
  main.name = 'Card'
  main.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 80, 40)
  child.name = 'Surface'
  child.fills = [paint('#00aa55')]
  main.children = [child.id]
  const linked = node('rectangle', 200, 0, 80, 40)
  linked.name = 'Linked'
  linked.fills = [paint('#00aa55')]
  linked.styleRefs = { fills: 'fillStyle' }
  const heading = node('text', 200, 80, 120, 24)
  heading.name = 'Heading'
  heading.text = 'Title'
  heading.textStyle = defaultTextStyle()
  heading.styleRefs = { textStyle: 'heading' }
  const overriddenHeading = node('text', 200, 120, 120, 24)
  overriddenHeading.name = 'Overridden Heading'
  overriddenHeading.text = 'Custom'
  overriddenHeading.fontSize = 36
  overriddenHeading.textStyle = { ...defaultTextStyle(), weight: 600 }
  overriddenHeading.styleRefs = { textStyle: 'heading' }
  overriddenHeading.sketchTextStyleOverridden = true
  doc.nodes = {
    [main.id]: main,
    [child.id]: child,
    [linked.id]: linked,
    [heading.id]: heading,
    [overriddenHeading.id]: overriddenHeading,
  }
  doc.pages[0].children = [main.id, linked.id, heading.id, overriddenHeading.id]
  stampKeys(doc, main.id)
  const instanceId = insertInstance(doc, main.id, doc.pages[0].id, { x: 0, y: 140 })
  doc.nodes[instanceId].instance!.overrides[child.componentKey!] = { styleRefs: { fills: 'fillStyle' } }
  return { doc, main, child, linked, heading, overriddenHeading, instanceId }
}

test('#6158 deleteSharedStyleInDraft materializes direct and override appearances, bindings, and override flags', () => {
  const { doc, linked, heading, overriddenHeading, instanceId, child } = fixture()
  deleteSharedStyleInDraft(doc, 'fillStyle')
  expect(doc.designSystem!.styles.fillStyle).toBeUndefined()
  expect(linked.styleRefs?.fills).toBeUndefined()
  expect(linked.fills[0].color).toBe('#2563eb')
  expect(linked.bindings?.['fills.0.color']).toBe('brand')
  expect(linked.sketchLayerStyleOverridden).toBeUndefined()
  const override = doc.nodes[instanceId].instance!.overrides[child.componentKey!]
  expect((override.styleRefs as Record<string, string> | undefined)?.fills).toBeUndefined()
  expect((override.fills as ReturnType<typeof paint>[])[0].color).toBe('#2563eb')
  expect((override.bindings as Record<string, string> | undefined)?.['fills.0.color']).toBe('brand')
  deleteSharedStyleInDraft(doc, 'heading')
  expect(heading.styleRefs?.textStyle).toBeUndefined()
  expect(heading.sketchTextStyleOverridden).toBeUndefined()
  expect(heading.fontSize).toBe(22)
  expect(heading.textStyle?.weight).toBe(700)
  expect(heading.bindings?.['textStyle.weight']).toBe('weight')
  // Sketch-overridden layers keep their local overrides when the style is deleted (#7252).
  expect(overriddenHeading.styleRefs?.textStyle).toBeUndefined()
  expect(overriddenHeading.sketchTextStyleOverridden).toBeUndefined()
  expect(overriddenHeading.fontSize).toBe(36)
  expect(overriddenHeading.textStyle?.weight).toBe(600)
  expect(overriddenHeading.bindings?.['textStyle.weight']).toBeUndefined()
  expect(() => validateDocument(doc)).not.toThrow()
})

test('#6158 both DesignTools and FigmaSharedStylePicker delete paths preserve bindings and instance override values', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const toolsFixture = fixture()
  const toolsEditor = makeEditor(toolsFixture.doc)
  mount(<DesignTools editor={toolsEditor} onClose={() => {}} initialTab="styles" />)
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="design-tools-style-delete-fillStyle"]')!.click() })
  const toolsLinked = toolsEditor.state.doc.nodes[toolsFixture.linked.id]
  expect(toolsLinked.fills[0].color).toBe('#2563eb')
  expect(toolsLinked.bindings?.['fills.0.color']).toBe('brand')
  expect(toolsLinked.styleRefs?.fills).toBeUndefined()
  expect(toolsEditor.state.doc.designSystem!.styles.fillStyle).toBeUndefined()
  expect(() => validateDocument(toolsEditor.state.doc)).not.toThrow()
  document.body.innerHTML = ''

  const pickerFixture = fixture()
  const pickerEditor = makeEditor(pickerFixture.doc)
  mount(<FigmaSharedStylePicker editor={pickerEditor} node={pickerEditor.state.doc.nodes[pickerFixture.main.id]} field="fills" />)
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click() })
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-delete-fillStyle"]')!.click() })
  const override = pickerEditor.state.doc.nodes[pickerFixture.instanceId].instance!.overrides[pickerFixture.child.componentKey!]
  expect((override.styleRefs as Record<string, string> | undefined)?.fills).toBeUndefined()
  expect((override.fills as ReturnType<typeof paint>[])[0].color).toBe('#2563eb')
  expect((override.bindings as Record<string, string> | undefined)?.['fills.0.color']).toBe('brand')
  const generated = Object.values(pickerEditor.state.doc.nodes).find(node =>
    node.instanceOrigin?.owner === pickerFixture.instanceId && node.instanceOrigin.key === pickerFixture.child.componentKey)
  expect(generated?.fills[0].color).toBe('#2563eb')
  expect(() => validateDocument(pickerEditor.state.doc)).not.toThrow()
})

test('#6158 style deletion ignores stale Sketch references and preserves authored bindings', () => {
  const { doc, overriddenHeading, linked } = fixture()
  doc.designSystem!.sketchContainers = { nodeMetadata: {
    [overriddenHeading.id]: { styleRefs: { textStyle: 'older' } },
    [linked.id]: { styleRefs: { fills: 'fillStyle' } },
  } }
  doc.designSystem!.variables.local = { ...doc.designSystem!.variables.brand, name: 'Local' }
  linked.sketchLayerStyleOverridden = true
  linked.bindings = { 'fills.0.color': 'local' }
  deleteSharedStyleInDraft(doc, 'heading')
  deleteSharedStyleInDraft(doc, 'fillStyle')
  expect(overriddenHeading.bindings).toBeUndefined()
  expect(overriddenHeading.textStyle?.weight).toBe(600)
  expect(linked.bindings).toEqual({ 'fills.0.color': 'local' })
})
