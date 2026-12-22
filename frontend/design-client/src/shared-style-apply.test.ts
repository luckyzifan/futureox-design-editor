import { expect, test } from 'vitest'
import { applyDesignSystemOperation } from './automation/design-system'
import { blank, node, paint, stroke } from './model'
import { detachSharedStyleFieldInDraft } from './shared-style-apply'

function paintOnlyStrokeDoc() {
  const d = blank('Paint-only stroke detach')
  d.schemaVersion = 12
  const n = node('rectangle', 0, 0, 40, 40)
  n.strokes = [
    { ...stroke('#111111', 7), align: 'inside', dash: '4 3', cap: 'butt', join: 'bevel' },
    { ...stroke('#222222', 3), align: 'outside', dash: '2 1', cap: 'square', join: 'miter' },
  ]
  n.styleRefs = { strokes: 'paint' }
  d.nodes[n.id] = n
  d.pages[0].children = [n.id]
  d.designSystem = {
    collections: {}, variables: {}, activeModes: {}, libraries: {},
    styles: { paint: { name: 'Paint', kind: 'paint', value: [paint('#00ff00'), paint('#00ffff')] } },
  }
  return { d, n }
}

const geometry = [
  { width: 7, align: 'inside', dash: '4 3', cap: 'butt', join: 'bevel' },
  { width: 3, align: 'outside', dash: '2 1', cap: 'square', join: 'miter' },
]

test('detaching a paint-only stroke style preserves every local stroke geometry and applies every paint', () => {
  const { d, n } = paintOnlyStrokeDoc()
  const target = d.nodes[n.id]
  detachSharedStyleFieldInDraft(target, 'strokes', d)
  expect(target.styleRefs).toBeUndefined()
  expect(target.strokes).toMatchObject(geometry)
  expect(target.strokes.map(item => item.paint.color)).toEqual(['#00ff00', '#00ffff'])
})

test('unapplying a paint-only stroke style materializes resolved stroke paints without changing local geometry', () => {
  const { d, n } = paintOnlyStrokeDoc()
  const { document } = applyDesignSystemOperation(d, 'style.unapply', { nodeId: n.id, field: 'strokes' })
  const target = document.nodes[n.id]
  expect(target.styleRefs?.strokes).toBeUndefined()
  expect(target.strokes).toMatchObject(geometry)
  expect(target.strokes.map(item => item.paint.color)).toEqual(['#00ff00', '#00ffff'])
})

test('detaching a full stroke style still applies the complete shared stroke geometry', () => {
  const d = blank('Full stroke detach')
  d.schemaVersion = 12
  const n = node('rectangle', 0, 0, 40, 40)
  n.strokes = [{ ...stroke('#000000', 2) }]
  n.styleRefs = { strokes: 'full' }
  d.nodes[n.id] = n
  d.pages[0].children = [n.id]
  d.designSystem = {
    collections: {}, variables: {}, activeModes: {}, libraries: {},
    styles: {
      full: {
        name: 'Full', kind: 'paint', value: [],
        strokes: [{ ...stroke('#aa0000', 9), align: 'inside', dash: '6 2', cap: 'square', join: 'bevel' }],
      },
    },
  }
  const target = d.nodes[n.id]
  detachSharedStyleFieldInDraft(target, 'strokes', d)
  expect(target.styleRefs).toBeUndefined()
  expect(target.strokes).toMatchObject([
    { width: 9, align: 'inside', dash: '6 2', cap: 'square', join: 'bevel', paint: { color: '#aa0000' } },
  ])
})
