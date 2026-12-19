import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { applyFixtureOrigin, fixtureView, mcpReferenceCases } from '../scripts/lib/figma-pixel-cases'
import { figmaFixture } from './figma-fixtures'

test('#2478 MCP references keep each frame world origin instead of dropping it', () => {
  const provenance = JSON.parse(readFileSync(new URL('../public/fidelity/mcp-2026-10-06/provenance.json', import.meta.url), 'utf8'))
  const cases = mcpReferenceCases(provenance)
  expect(cases.map(item => [item.id, item.origin])).toEqual([
    ['shadow', { x: 224, y: 0 }],
    ['layer-blur', { x: 400, y: 0 }],
    ['backdrop-blur', { x: 576, y: 0 }],
    ['mask-half-overlap', { x: 1026, y: 0 }],
  ])
  const shadow = cases.find(item => item.id === 'shadow')!
  const doc = figmaFixture('shadow')
  applyFixtureOrigin(doc, shadow.origin)
  const root = doc.nodes[doc.pages[0].children[0]]!
  expect(root.transform.slice(4)).toEqual([224, 0])
  expect(fixtureView(shadow.origin, 1)).toEqual({ x: -224, y: 0, zoom: 1 })
  // Screen coordinates of the 128×128 export stay identical after translation.
  const untranslated = figmaFixture('shadow')
  expect(untranslated.nodes[untranslated.pages[0].children[0]].transform.slice(4)).toEqual([0, 0])
})
