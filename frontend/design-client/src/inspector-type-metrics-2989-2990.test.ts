import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import postcss from 'postcss'

const rules = (file: string, selector: string) => {
  const root = postcss.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
  const found: postcss.Rule[] = []
  root.walkRules(rule => { if (rule.selector === selector) found.push(rule) })
  return found
}
const declaration = (rule: postcss.Rule, property: string) =>
  rule.nodes.filter((node): node is postcss.Declaration => node.type === 'decl' && node.prop === property).at(-1)?.value

test('Sketch type metrics give each control the full inspector row (#2990)', () => {
  const [metrics] = rules('./sketch-workspace.css', '.editor-shell[data-ui-mode="sketch"] .inspector .field-grid.figma-type-metrics')
  expect(metrics, 'missing Sketch type-metrics row layout').toBeDefined()
  expect(declaration(metrics, 'grid-template-columns')).toBe('minmax(0, 1fr)')
})

test('font style and size stack so long style names are not clipped (#2989)', () => {
  const matches = rules('./figma-editor-workspace.css', '.figma-type-weight-size')
  expect(matches.length).toBeGreaterThan(0)
  expect(declaration(matches.at(-1)!, 'grid-template-columns')).toBe('minmax(0, 1fr)')
})
