import { expect, test } from 'vitest'
import { blank, node, validateDocument } from './model'
import { applyFigFacet, figNodeKind, importFigPrototype, parkFigReceipts, type FigReceipts } from './import-fig-nodes'

const warnings = () => {
  const messages: string[] = []
  return { messages, add(message: string) { messages.push(message) } }
}

test('component sets map to frames natively and unsupported shapes or tables are named', () => {
  const sink = warnings()
  expect(figNodeKind({ type: 'COMPONENT_SET' }, sink)).toBe('frame')
  expect(sink.messages).toEqual([])
  expect(figNodeKind({ type: 'SHAPE_WITH_TEXT', shapeWithTextType: 'HEXAGON' }, sink)).toBe('group')
  expect(() => figNodeKind({ type: 'SHAPE_WITH_TEXT', shapeWithTextType: 'UNKNOWN_FUTURE_SHAPE' }, sink)).toThrow(/UNKNOWN_FUTURE_SHAPE/)
  expect(() => figNodeKind({ type: 'TABLE' }, sink)).toThrow(/TABLE\(0x0/)
  expect(figNodeKind({
    type: 'TABLE',
    tableRowHeights: { entries: [10, 10] },
    tableColumnWidths: { entries: [20] },
  }, sink)).toBe('frame')
})

test('plaintext code blocks stay executable and prototype clicks become playable', () => {
  const sink = warnings()
  const receipts: FigReceipts = new Map()
  const code = node('group')
  applyFigFacet(code, { type: 'CODE_BLOCK', codeBlockLanguage: 'PLAINTEXT' }, () => undefined, receipts, sink)
  expect(code.board).toEqual({ kind: 'code-block', language: 'plain' })
  expect(sink.messages).toEqual([])
  const doc = blank()
  const layer = node('rectangle')
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const records = new Map([['1:3', { prototypeInteractions: [{ event: { interactionType: 'ON_CLICK' }, actions: [{ navigationType: 'NAVIGATE', transitionNodeID: { sessionID: 1, localID: 3 }, transitionDuration: 0.3 }] }] }]])
  const ids = new Map([['1:3', layer.id]])
  importFigPrototype(records, ids, doc, receipts)
  parkFigReceipts(doc, receipts)
  expect(doc.prototype?.interactions[layer.id]).toEqual([{
    trigger: 'click', actions: [{ kind: 'navigate', target: layer.id, durationMs: 300 }],
  }])
  const stored = (doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { prototypeFlow?: string } }> | undefined)?.[layer.id]
  expect(stored?.bindings?.prototypeFlow).toBeUndefined()
  expect(layer.bindings).toBeUndefined()
  doc.schemaVersion = 4
  expect(() => validateDocument(doc)).not.toThrow()
})
