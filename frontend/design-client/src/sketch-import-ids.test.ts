import { expect, test } from 'vitest'
import { blank, isDocumentUuid, node, validateDocument } from './model'
import { prepareSketchLayers } from './sketch-import-ids'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

test('only the fresh Sketch graph gets local layer IDs, without rewriting symbol keys or text', () => {
  const doc = blank()
  const master = node('frame'), label = node('text'), instance = node('group')
  master.id = 'short-master'
  master.component = { variants: {}, properties: {} }
  master.componentKey = master.id
  label.id = 'label'
  label.componentKey = label.id
  label.text = 'short-master'
  master.children.push(label.id)
  instance.instance = { componentId: master.id, propertyValues: {}, overrides: { label: { text: 'label' } } }
  const fixed = instance.id
  doc.nodes = Object.fromEntries([master, label, instance].map(n => [n.id, n]))
  doc.pages[0].children = [master.id, fixed]
  expect(() => validateDocument(doc)).toThrow()
  prepareSketchLayers(doc)
  expect(doc.pages[0].children).toEqual([master.id, fixed])
  expect(isDocumentUuid(master.id)).toBe(true)
  expect(isDocumentUuid(label.id)).toBe(true)
  expect(master.children).toEqual([label.id])
  expect(doc.nodes[fixed].instance?.componentId).toBe(master.id)
  expect(doc.nodes[fixed].instance?.overrides).toEqual({ label: { text: 'label' } })
  expect(doc.nodes[label.id].text).toBe('short-master')
  expect(master.componentKey).toBe('short-master')
  expect(label.componentKey).toBe('label')
  const roundTrip = validateDocument(decodeDocumentBinary(encodeDocumentBinary(validateDocument(doc))))
  expect(roundTrip.nodes[fixed].instance?.componentId).toBe(master.id)
  expect(roundTrip.nodes[master.id].children).toEqual([label.id])
})

test('preserves valid IDs and refuses inconsistent source identities', () => {
  const doc = blank(), child = node('rectangle')
  const id = child.id
  doc.nodes[id] = child
  prepareSketchLayers(doc)
  expect(doc.nodes[id].id).toBe(id)
  doc.nodes.alias = child
  expect(() => prepareSketchLayers(doc)).toThrow(/标识/)
})
