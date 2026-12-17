// Regression contract for issue #3808: in the Export Images dialog's
// "Selection / Frame" asset grid, long 1x/2x/3x filenames overflowed their
// cards and overlapped adjacent filenames. These assertions pin the CSS
// containment/truncation contract and the tooltip/download markup; they do
// not replace a visual Linux Electron check.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import postcss, { type Declaration, type Rule } from 'postcss'

const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
const declarations = (rule: Rule) => Object.fromEntries(rule.nodes
  .filter((node): node is Declaration => node.type === 'decl')
  .map(node => [node.prop, node.value]))
const ruleFor = (root: postcss.Root, selector: string) => {
  const matches: Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector) matches.push(rule)
  })
  expect(matches, selector).toHaveLength(1)
  return matches[0]
}

const modalCss = postcss.parse(source('./modal-system.css'))

test('#3808 export asset cards cannot grow grid tracks past their column', () => {
  expect(declarations(ruleFor(modalCss, '.export-assets-grid'))).toMatchObject({
    display: 'grid',
    'min-width': '0',
  })
  expect(declarations(ruleFor(modalCss, '.export-assets-grid figure'))).toMatchObject({
    'min-width': '0',
    'max-width': '100%',
    'box-sizing': 'border-box',
  })
})

test('#3808 download links truncate long filenames inside their cards', () => {
  expect(declarations(ruleFor(modalCss, '.export-assets-grid a'))).toMatchObject({
    display: 'block',
    width: '100%',
    'max-width': '100%',
    'min-width': '0',
    'box-sizing': 'border-box',
    overflow: 'hidden',
    'text-overflow': 'ellipsis',
    'white-space': 'nowrap',
  })
})

test('#3808 native save buttons truncate long filenames inside their cards', () => {
  const button = ruleFor(
    modalCss,
    '.feature-backdrop .design-tools.export-panel .export-assets-grid figure > button.dialog-btn',
  )
  expect(declarations(button)).toMatchObject({
    display: 'block',
    width: '100%',
    'max-width': '100%',
    'min-width': '0',
    'box-sizing': 'border-box',
    overflow: 'hidden',
    'text-overflow': 'ellipsis',
    'white-space': 'nowrap',
  })
  // The selector must outrank the shared modal `.dialog-btn` inline-flex rule
  // from earlier in the same stylesheet (4 classes + 2 elements).
  expect(button.selector).toContain('.feature-backdrop')
  expect(button.selector).toContain('.design-tools.export-panel')
})

test('#3808 export card markup keeps the full filename in title and download attributes', () => {
  const component = source('./ExportPanel.tsx')
  expect(component).toContain('className="feature-backdrop"')
  expect(component).toContain('className="design-tools export-panel"')
  expect(component).toContain("title={`${tx('保存', 'Save')} ${asset.name}`}")
  expect(component).toContain("title={`${tx('下载', 'Download')} ${asset.name}`}")
  expect(component).toContain('download={asset.name}')
})
