import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { blank, node, defaultSizing, paint, type DesignDocument } from './model'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { export_sketch_json } from './generated/design-kernel/design_kernel'
import { canConvertToSlot,canConvertSlotToFrame,canWrapInNewSlot } from './component-slot-commands'
import { declareSlot, assignSlot, removeSlot } from './component-slots'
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

test('Sketch cross-family swap preserves FD slot content by matching host and declaration, with undo', async()=>{
  const {interfacePreference}=await import('./interface-preference')
  const {slotFixture}=await import('../scripts/parity-slot-fixture')
  const {variantId:id}=await import('../scripts/ghent-variant-fixture')
  const {import_sketch_json,forma_encode_json,forma_decode_json}=await import('./generated/design-kernel/design_kernel')
  const editor=new Editor(slotFixture(import_sketch_json))
  interfacePreference.set({uiMode:'sketch'})
  try {
    editor.assignComponentSlot(id(8),'left',[id(110)])
    const before=editor.authoredDocument
    expect(before.nodes[id(8)].instance!.slotContents).toEqual({left:[id(110)]})
    expect(editor.swapInstance(id(8),id(92)).status).toBe('committed')
    const after=editor.authoredDocument
    expect(after.nodes[id(8)].instance!.slotContents).toEqual({right:[id(110)]})
    const host=after.nodes[after.nodes[id(8)].children[0]]
    expect(host.instanceOrigin?.source).toBe(id(64))
    expect(host.children).toEqual([id(110)])
    expect(after.nodes[id(110)]).toEqual(before.nodes[id(110)])
    expect(after.nodes[id(110)].transform).toEqual([1,0,0,1,4,4])
    const payload=forma_decode_json(forma_encode_json(JSON.stringify(after)))
    const restored=parseDocumentJson(payload)
    expect(restored.nodes[id(8)].instance.slotContents.right).toEqual([id(110)])
    expect(()=>export_sketch_json(payload)).toThrow(/assigned component slot/)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.change('Change host',doc=>{doc.nodes[id(64)].name='Elsewhere'})
    const current=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).not.toBe('committed')
    expect(editor.authoredDocument).toBe(current)
  }finally{ editor.dispose(); interfacePreference.reset() }
})

test('#7672 an assigned slot cannot be redirected and clearing never strands a root',()=>{
  const { d,main,instance,content }=fixture()
  const second=node('frame')
  d.nodes[second.id]=second
  main.children.push(second.id)
  assignSlot(d,instance.id,'body',[content.id])
  content.sizing={...defaultSizing(),alignSelf:'stretch'}
  const prior=structuredClone(d)
  expect(()=>declareSlot(d,second.id,'Replacement','body')).toThrow()
  expect(d).toEqual(prior)
  assignSlot(d,instance.id,'body',[])
  expect(d.pages[0].children).toContain(content.id)
  expect(Object.hasOwn(content.sizing,'alignSelf')).toBe(false)
  expect(instance.instance?.slotContents).toEqual({})
  removeSlot(d,main.id,'body')
  expect(main.component?.slots).toEqual({})
})

test('#7672 inherited keys and nested slices reject without moving content',()=>{
  const {d,main,instance,content,child}=fixture()
  child.kind='slice'
  const before=structuredClone(d)
  for(const id of ['__proto__','constructor','toString']) {
    expect(()=>assignSlot(d,instance.id,id,null)).toThrow()
    expect(()=>removeSlot(d,main.id,id)).toThrow()
  }
  expect(()=>assignSlot(d,instance.id,'body',[content.id])).toThrow()
  expect(d).toEqual(before)
})

test('#7672 prevent one-way conversions for tints, mask roots and locked group children',()=>{
  const {d,host,main,fallback}=fixture()
  host.kind='group'
  host.fills=[]
  fallback.locked=true
  expect(canConvertSlotToFrame(d,[host.id])).toMatchObject({ok:false,reason:'locked'})
  fallback.locked=false
  removeSlot(d,main.id,'body')
  host.fills=[paint('#00ff00')]
  expect(canConvertToSlot(d,[host.id])).toMatchObject({ok:false,reason:'group-tint'})
  host.mask=true
  expect(canWrapInNewSlot(d,[host.id]).ok).toBe(false)
})
