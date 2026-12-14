import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import postcss from 'postcss'

const root = postcss.parse(readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8'))
const rule = (selector: string) => {
  const found: postcss.Rule[] = []
  root.walkRules(candidate => { if (candidate.selector === selector) found.push(candidate) })
  return found
}
const value = (candidate: postcss.Rule, property: string) =>
  candidate.nodes.filter((node): node is postcss.Declaration => node.type === 'decl' && node.prop === property).at(-1)?.value

test('the Figma floating toolbar never paints the shared toolbar scrollbar (#2993)', () => {
  const pills = rule('.editor-shell[data-ui-mode="figma"] .figma-workspace-tools.floating-toolbar')
  // The unconditional rule must win at every width, not only inside the
  // >=901px media query: a HiDPI window can give a 1440px screenshot a compact
  // CSS viewport, where the shared .toolbar scroll container used to show.
  const pill = pills.filter(candidate => candidate.parent?.type !== 'atrule')
  expect(pill).toHaveLength(1)
  expect(value(pill[0], 'overflow')).toBe('visible')
  expect(value(pill[0], 'scrollbar-width')).toBe('none')
  const hidden = rule('.editor-shell[data-ui-mode="figma"] .figma-workspace-tools.floating-toolbar::-webkit-scrollbar')
  expect(hidden.length).toBeGreaterThan(0)
  expect(value(hidden.at(-1)!, 'display')).toBe('none')
  const group = rule('.editor-shell[data-ui-mode="figma"] .figma-workspace-tools.floating-toolbar > .tool-group::-webkit-scrollbar')
  expect(value(group.at(-1)!, 'display')).toBe('none')
})
