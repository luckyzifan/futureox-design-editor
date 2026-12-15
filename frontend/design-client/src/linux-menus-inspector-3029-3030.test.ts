import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import postcss from 'postcss'

const css = (file: string) => postcss.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
const declaration = (root: postcss.Root, selector: string, property: string) => {
  const rules: postcss.Rule[] = []
  root.walkRules(rule => { if (rule.selector === selector) rules.push(rule) })
  return rules.at(-1)?.nodes.filter((node): node is postcss.Declaration => node.type === 'decl' && node.prop === property).at(-1)?.value
}
const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

test('shortcut command names never break between CJK characters (#3030)', () => {
  const styles = css('./styles.css')
  expect(declaration(styles, '.shortcut-reference dt', 'word-break')).toBe('keep-all')
  expect(declaration(styles, '.shortcut-reference dl > div', 'display')).toBe('flex')
  // #3260 keeps the label and the three-chord key group on one aligned row;
  // only the key column (`dd`) wraps its own keycaps when a row is too narrow.
  expect(declaration(styles, '.shortcut-reference dl > div', 'flex-wrap')).toBe('nowrap')
  expect(declaration(styles, '.shortcut-reference dd', 'flex-wrap')).toBe('wrap')
})

test('the agent file picker hides the native browser button (#3024)', () => {
  const panel = source('./design-ai/DesignAgentPanel.tsx')
  expect(panel).toContain("className=\"design-agent-file\"")
  expect(panel).toContain("{comparisonFile?.name ?? tr('未选择文件')}")
  const agent = css('./design-ai/design-agent.css')
  expect(declaration(agent, '.design-agent-file input', 'position')).toBe('absolute')
  expect(declaration(agent, '.design-agent-file input', 'opacity')).toBe('0')
  expect(declaration(agent, '.design-agent-file-name', 'text-overflow')).toBe('ellipsis')
})

test('assistant search, protocol and model fields claim the full settings row (#3029)', () => {
  const agent = css('./design-ai/design-agent.css')
  expect(declaration(agent, '.nomi-preset-search', 'flex')).toBe('1 1 100%')
  const controls = agent.nodes.find((node): node is postcss.Rule =>
    node.type === 'rule' && node.selector === '.agent-settings input, .agent-settings select, .agent-settings textarea')
  expect(controls).toBeDefined()
  expect(declaration(agent, '.agent-settings input, .agent-settings select, .agent-settings textarea', 'min-width')).toBe('0')
  expect(declaration(agent, '.agent-settings input, .agent-settings select, .agent-settings textarea', 'width')).toBe('100%')
  const markup = source('./design-ai/AgentSettings.tsx')
  expect(markup).toContain("label className=\"is-wide\">{tr('上游协议')}")
  expect(markup).toContain("label className=\"is-wide\">{tr('模型')}")
})
