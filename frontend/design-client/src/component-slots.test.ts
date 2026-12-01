import { expect, test } from 'vitest'
import { blank, node, type DesignDocument } from './model'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { export_sketch_json } from './generated/design-kernel/design_kernel'
import { declareSlot, assignSlot } from './component-slots'
import { captureOverrides, remapInstance } from './components'
function fixture() {
  const d = blank(), main = node('frame'), host = node('frame'), fallback = node('text'), instance = node('frame'), generated = node('frame'), content = node('frame'), child = node('text')
  main.component = { variants: {}, properties: {} }; main.children = [host.id]; host.children = [fallback.id]; host.componentKey = 'body'
  instance.instance = { componentId: main.id, overrides: {}, propertyValues: {} }; instance.children = [generated.id]
  generated.instanceOrigin = { owner: instance.id, key: 'body', source: host.id }
  content.children = [child.id]
  for (const n of [main, host, fallback, instance, generated, content, child]) d.nodes[n.id] = n
  d.pages[0].children = [main.id, instance.id, content.id]
  declareSlot(d, host.id, 'Body', 'body')
  return { d, main, host, fallback, instance, generated, content, child }
}
test('declares fallback container and moves arbitrary subtree with stable IDs', () => {
  const { d, host, fallback, instance, generated, content, child } = fixture()
  const before = structuredClone(d)
  assignSlot(d, instance.id, 'body', [content.id]); captureOverrides(before, d)
  expect(host.children).toEqual([fallback.id]); expect(content.children).toEqual([child.id])
  expect(generated.children).toEqual([content.id]); expect(d.pages[0].children).not.toContain(content.id)
  expect(instance.instance!.slotContents).toEqual({ body: [content.id] })
  assignSlot(d, instance.id, 'body', null)
  expect(d.pages[0].children).toContain(content.id); expect(instance.instance!.slotContents).toEqual({})
})
test('rejects missing IDs, source ancestry cycles, locks and overlapping roots', () => {
  for (const type of ['missing', 'cycle', 'lock', 'overlap']) {
    const { d, main, instance, content, child } = fixture()
    if (type === 'lock') child.locked = true
    const ids = type === 'missing' ? ['missing'] : type === 'cycle' ? [main.id] : type === 'overlap' ? [content.id, child.id] : [content.id]
    expect(() => assignSlot(d, instance.id, 'body', ids)).toThrow()
  }
})
test('variant remap preserves slot identity, rejects dropped assignment', () => {
  const { d, main, instance, content } = fixture(); assignSlot(d, instance.id, 'body', [content.id])
  const variant = structuredClone(main); variant.id = 'variant'; d.nodes[variant.id] = variant
  expect(remapInstance(d, instance.instance!, variant.id).slotContents).toEqual({ body: [content.id] })
  variant.component!.slots = {}
  expect(() => remapInstance(d, instance.instance!, variant.id)).toThrow(/matching content slot/)
})

test.each([false, true].flatMap(responsive => [
  { responsive, pose: 'rigid', shear: 0, scale: 1 },
  { responsive, pose: 'scaled', shear: 0, scale: 0.75 },
  { responsive, pose: 'sheared', shear: 0.25, scale: 1 },
]))('Sketch export checks the $pose authored slot layer (responsive $responsive)', ({ responsive, shear, scale }) => {
  const { d, main, instance, content } = fixture()
  assignSlot(d, instance.id, 'body', [content.id])
  d.schemaVersion = 38
  d.designSystem = emptySystem()
  d.designSystem.sketchContainers = {
    nodeMetadata: { [instance.id]: { bindings: { instanceOf: main.id, sketchResponsiveSymbolInstance: String(responsive) } } },
  }
  content.transform = [1, 0, shear, scale, 0, 0]
  const editor = new Editor(d)
  try {
    const resolved = editor.state.doc
    expect(resolved.nodes[content.id].instanceOrigin).toBeUndefined()
    expect(resolved.nodes[content.id].transform).toEqual(content.transform)
    expect(resolved.nodes[instance.id].instance?.slotContents?.body).toEqual([content.id])
    const reopened = decodeDocumentBinary(encodeDocumentBinary(resolved)) as DesignDocument
    expect(reopened.nodes[content.id].transform).toEqual(content.transform)
    expect(reopened.nodes[content.id].children).toEqual(content.children)
    expect(reopened.nodes[instance.id].instance?.slotContents).toEqual(resolved.nodes[instance.id].instance?.slotContents)
    const exportNative = () => export_sketch_json(JSON.stringify(resolved))
    if (shear || scale !== 1) {
      expect(exportNative).toThrow(new RegExp('scaled or sheared.*' + content.id))
    } else {
      expect(exportNative).toThrow(new RegExp('assigned component slot.*' + instance.id))
    }
  } finally {
    editor.dispose()
  }
})
