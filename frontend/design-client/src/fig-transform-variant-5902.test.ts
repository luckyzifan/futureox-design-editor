import { expect, test } from 'vitest'
import { applyFigDocumentSemantics } from './import-fig-document'
import { applyFigFacet, type FigReceipts } from './import-fig-nodes'
import { blank, node } from './model'

test('#5902 TRANSFORM host keeps its original modifier order and payload as inert receipt', () => {
  const sink = { add() { return undefined } }
  const receipts: FigReceipts = new Map()
  const host = node('group')
  const modifiers = [
    { type: 'REPEAT', visible: true, repeatType: 'LINEAR', axis: 'X', count: 4, offset: { x: 30, y: 0 }, unitType: 'PIXELS', order: 'FORWARD' },
    { type: 'REPEAT', visible: true, repeatType: 'RADIAL', count: 8, order: 'REVERSE' },
  ]
  applyFigFacet(host, { type: 'TRANSFORM', transformModifiers: modifiers }, () => undefined, receipts, sink)
  expect(JSON.parse(receipts.get(host.id)?.figTransformModifiers ?? 'null')).toEqual(modifiers)
})

test('#5902 component set variant axis order is retained as inert metadata', () => {
  const doc = blank('Variants')
  const setNode = node('frame', 0, 0, 240, 40)
  setNode.name = 'Control'
  const segmented = node('frame', 0, 0, 120, 24)
  segmented.name = 'Type=Segmented, State=Selected Default'
  segmented.component = { variants: {}, properties: {} }
  const input = node('frame', 0, 0, 120, 24)
  input.name = 'Type=Input, State=Default'
  input.component = { variants: {}, properties: {} }
  setNode.children = [segmented.id, input.id]
  doc.nodes = { [setNode.id]: setNode, [segmented.id]: segmented, [input.id]: input }
  doc.pages[0].children = [setNode.id]
  const records = new Map<string, Record<string, any>>([
    ['1:1', { type: 'DOCUMENT', guid: { sessionID: 1, localID: 1 } }],
    ['1:2', { type: 'CANVAS', guid: { sessionID: 1, localID: 2 } }],
    ['1:3', { type: 'COMPONENT_SET', name: 'Control', guid: { sessionID: 1, localID: 3 } }],
    ['1:4', { type: 'SYMBOL', name: segmented.name, guid: { sessionID: 1, localID: 4 } }],
    ['1:5', { type: 'SYMBOL', name: input.name, guid: { sessionID: 1, localID: 5 } }],
  ])
  const ids = new Map([
    ['1:2', doc.pages[0].id],
    ['1:3', setNode.id],
    ['1:4', segmented.id],
    ['1:5', input.id],
  ])
  const guid = (value: unknown) => {
    const g = value as { sessionID?: number; localID?: number } | undefined
    return `${g?.sessionID ?? 0}:${g?.localID ?? 0}`
  }
  applyFigDocumentSemantics(
    doc,
    records,
    ids,
    guid,
    { toPaint: () => undefined, effectsOf: () => [], strokesOf: () => [], fallbackName: 'Variants' },
    { add() { return undefined } },
  )
  expect(setNode.componentSet).toBe(true)
  expect(Object.keys(segmented.component!.variants)).toEqual(['Type', 'State'])
  expect(Object.keys(input.component!.variants)).toEqual(['Type', 'State'])
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }>
  expect(metadata[segmented.id]?.bindings?.figVariantOrder).toBe('["Type","State"]')
  expect(metadata[input.id]?.bindings?.figVariantOrder).toBe('["Type","State"]')
})
