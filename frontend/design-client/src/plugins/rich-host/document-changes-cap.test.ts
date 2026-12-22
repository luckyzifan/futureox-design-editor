import { expect, it } from 'vitest'
import { blank, node } from '../../model'
import { emptySystem } from '../../design-system'
import { pluginDocumentChanges } from './document-changes'

it.each([255, 256, 257, 4096])('preserves the first events and exact cap flag for %i property edits', count => {
  const prior = blank('Document changes cap')
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const layer = node('rectangle')
    prior.nodes[layer.id] = layer
    ids.push(layer.id)
  }
  prior.pages[0].children = ids
  const next = {
    ...prior,
    nodes: Object.fromEntries(ids.map(id => [id, { ...prior.nodes[id], name: 'Changed' }])),
  }
  const changes = ids.slice(0, 256).map(id => ({ type: 'PROPERTY_CHANGE', id, properties: ['name'] }))
  expect(pluginDocumentChanges(prior, next)).toEqual(count > 256
    ? { documentChanges: changes, truncated: true }
    : { documentChanges: changes })
  // A late style change at an exactly-full cap must still set truncation.
  const system = emptySystem()
  system.styles.added = { kind: 'paint', name: 'Added', value: [] }
  const withStyle = pluginDocumentChanges(prior, { ...next, designSystem: system })
  expect(withStyle.documentChanges).toEqual(count < 256
    ? [...changes, { type: 'STYLE_CREATE', id: 'added' }]
    : changes)
  expect(withStyle.truncated).toBe(count >= 256 ? true : undefined)
})
