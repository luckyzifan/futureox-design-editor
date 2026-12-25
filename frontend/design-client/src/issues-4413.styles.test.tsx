// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, effect, node, paint, stroke, validateDocument } from './model'
import { emptySystem } from './design-system'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { interfacePreference } from './interface-preference'
import { insertInstance, stampKeys } from './components'
import { export_fig_json, validate_document_json } from './generated/design-kernel/design_kernel'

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
function styleFixture() {
  const doc = blank('Shared styles')
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  const system = doc.designSystem
  system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.fillVar = { name: 'Fill brand', kind: 'color', collection: 'theme', values: { Light: '#112233' } }
  system.variables.strokeVar = { name: 'Stroke brand', kind: 'color', collection: 'theme', values: { Light: '#445566' } }
  system.styles.fillStyle = { name: 'Brand fill', kind: 'paint', value: [paint('#00aa55')] }
  const source = node('rectangle', 0, 0, 100, 80)
  source.name = 'Source'
  source.fills = [paint('#ff0000')]
  source.strokes = [stroke('#111111', 2)]
  source.effects = [effect('shadow')]
  source.bindings = { 'fills.0.color': 'fillVar', 'strokes.0.paint.color': 'strokeVar' }
  const linked = node('rectangle', 140, 0, 100, 80)
  linked.name = 'Linked'
  linked.fills = [paint('#00aa55')]
  linked.strokes = [stroke('#0000ff', 4)]
  linked.effects = []
  linked.styleRefs = { fills: 'fillStyle' }
  doc.nodes = { [source.id]: source, [linked.id]: linked }
  doc.pages[0].children = [source.id, linked.id]
  return { doc, source, linked, styleId: 'fillStyle' }
}

test('#4413 updating a Figma fill style never writes strokes/effects and cleans polluted fields', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, source, linked, styleId } = styleFixture()
  const editor = makeEditor(doc)
  mount(<FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[source.id]} field="fills" />)
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click() })
  const update = () => act(() => { document.querySelector<HTMLButtonElement>(`[data-testid="shared-style-update-${styleId}"]`)!.click() })
  update()
  let style = editor.state.doc.designSystem!.styles[styleId]
  expect(style.value).toEqual(editor.state.doc.nodes[source.id].fills)
  expect(style.strokes).toBeUndefined()
  expect(style.effects).toBeUndefined()
  expect(style.bindings).toEqual({ 'fills.0.color': 'fillVar' })
  expect(editor.state.doc.nodes[linked.id].strokes).toEqual(linked.strokes)
  expect(editor.state.doc.nodes[linked.id].effects).toEqual([])

  // Cross-format Sketch layer styles carrying strokes/effects keep those
  // unrelated fields and bindings intact when only the fills palette updates (#6842).
  const carried = styleFixture()
  const carriedStrokes = [stroke('#000000', 3)]
  const carriedEffects = [effect('shadow')]
  carried.doc.designSystem!.styles[carried.styleId].strokes = carriedStrokes
  carried.doc.designSystem!.styles[carried.styleId].effects = carriedEffects
  carried.doc.designSystem!.styles[carried.styleId].bindings = { 'fills.0.color': 'fillVar', 'strokes.0.paint.color': 'strokeVar' }
  carried.doc.nodes[carried.source.id].strokes = []
  carried.doc.nodes[carried.source.id].effects = []
  carried.doc.nodes[carried.source.id].bindings = { 'fills.0.color': 'fillVar' }
  const cleanEditor = makeEditor(carried.doc)
  mount(<FigmaSharedStylePicker editor={cleanEditor} node={cleanEditor.state.doc.nodes[carried.source.id]} field="fills" />)
  const triggers = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')]
  act(() => { triggers[triggers.length - 1]!.click() })
  const updates = [...document.querySelectorAll<HTMLButtonElement>(`[data-testid="shared-style-update-${carried.styleId}"]`)]
  act(() => { updates[updates.length - 1]!.click() })
  style = cleanEditor.state.doc.designSystem!.styles[carried.styleId]
  expect(style.strokes).toEqual(carriedStrokes)
  expect(style.effects).toEqual(carriedEffects)
  expect(style.bindings).toEqual({ 'fills.0.color': 'fillVar', 'strokes.0.paint.color': 'strokeVar' })
  expect(() => validateDocument(cleanEditor.authoredDocument)).not.toThrow()
})

test('#4413 deleting a style clears node and instance-override style refs atomically', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Shared style deletion')
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.styles.fillStyle = { name: 'Brand fill', kind: 'paint', value: [paint('#00aa55')] }
  const main = node('frame', 0, 0, 160, 100)
  main.name = 'Card'
  main.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 80, 40)
  child.name = 'Surface'
  child.fills = [paint('#00aa55')]
  main.children = [child.id]
  doc.nodes[main.id] = main
  doc.nodes[child.id] = child
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const instanceId = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 })
  doc.nodes[instanceId].instance!.overrides[child.componentKey!] = { styleRefs: { fills: 'fillStyle' } }
  const linked = node('rectangle', 400, 0, 100, 80)
  linked.fills = [paint('#00aa55')]
  linked.styleRefs = { fills: 'fillStyle' }
  doc.nodes[linked.id] = linked
  doc.pages[0].children.push(linked.id)
  const editor = makeEditor(doc)
  mount(<FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[main.id]} field="fills" />)
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click() })
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-delete-fillStyle"]')!.click() })
  expect(editor.state.doc.designSystem!.styles.fillStyle).toBeUndefined()
  expect(editor.state.doc.nodes[linked.id].styleRefs?.fills).toBeUndefined()
  const authored = editor.authoredDocument
  for (const layer of Object.values(authored.nodes)) {
    expect(layer.styleRefs?.fills).not.toBe('fillStyle')
    for (const fields of Object.values(layer.instance?.overrides ?? {})) {
      const refs = fields.styleRefs as Record<string, string> | undefined
      expect(refs?.fills).not.toBe('fillStyle')
    }
  }
  expect(Object.values((editor.state.doc.nodes[instanceId].instance?.overrides[child.componentKey!]?.styleRefs as Record<string, string>) ?? {})).not.toContain('fillStyle')
  expect(() => validateDocument(authored)).not.toThrow()
  expect(() => validate_document_json(JSON.stringify(authored))).not.toThrow()
  expect(() => export_fig_json(JSON.stringify(authored))).not.toThrow()
})
