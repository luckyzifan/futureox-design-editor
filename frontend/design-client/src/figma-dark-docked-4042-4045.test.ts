// #4042: Figma dark appearance must reach docked panels and body-portaled
// settings/export dialogs. #4045: at 860-880px both side panels stay docked
// full-height beside the canvas instead of inheriting compact overlay slots.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import postcss, { type Declaration, type Root, type Rule } from 'postcss'

const read = (name: string) => postcss.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'))
const styles = read('styles.css'), figma = read('figma-editor-workspace.css'), modals = read('modal-system.css')

const selectorText = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declarations = (rule: Rule) => Object.fromEntries(rule.nodes
  .filter((node): node is Declaration => node.type === 'decl')
  .map(node => [node.prop, node.value]))
const mediaScope = (rule: Rule) => {
  for (let node = rule.parent; node && node.type !== 'root'; node = node.parent)
    if (node.type === 'atrule' && node.name === 'media') return node.params
  return ''
}
function rules(root: Root, match: (selector: string, media: string) => boolean) {
  const found: Rule[] = []
  root.walkRules(rule => { if (match(selectorText(rule), mediaScope(rule))) found.push(rule) })
  return found
}

test('#4042 Figma dark appearance overrides body-portaled dialogs and menus', () => {
  const dark = rules(modals, selector =>
    selector.startsWith(':root[data-figma-appearance="dark"] body[data-ui-mode="figma"] :is(') &&
    selector.includes('.settings-backdrop') && selector.includes('.feature-backdrop') &&
    selector.includes('.modal-backdrop') && selector.includes('.page-menu'))
  expect(dark).toHaveLength(1)
  expect(declarations(dark[0])).toMatchObject({
    '--workspace-panel': '#2c2c2c',
    '--workspace-text': '#ffffff',
    '--workspace-border': 'rgba(255, 255, 255, 0.12)',
    '--workspace-field': '#383838',
    '--panel': '#2c2c2c',
    '--text': '#ffffff',
  })
  const alert = rules(modals, selector => selector.includes(':root[data-figma-appearance="dark"] body[data-ui-mode="figma"]') &&
    selector.includes('[role="alert"]'))
  expect(alert.length).toBeGreaterThan(0)
  expect(alert.some(rule => declarations(rule).background === '#3b1619')).toBe(true)
})

test('#4042 Figma panels and toolbar consume theme tokens instead of hardcoded white', () => {
  for (const suffix of [
    '.editor-shell[data-ui-mode="figma"] .layer-heading',
    '.editor-shell[data-ui-mode="figma"] .layers-panel .pages-heading',
    '.editor-shell[data-ui-mode="figma"] .layers-document-title',
    '.editor-shell[data-ui-mode="figma"] .figma-properties-actions',
    '.editor-shell[data-ui-mode="figma"] .figma-workspace-tools.floating-toolbar',
    '.editor-shell[data-ui-mode="figma"] .figma-help-trigger',
    '.editor-shell[data-ui-mode="figma"] .canvas-workspace .canvas-panel-toggle',
  ]) {
    const found = rules(figma, selector => selector === suffix)
      .filter(rule => 'background' in declarations(rule))
    expect(found.length, suffix).toBeGreaterThan(0)
    expect(declarations(found[found.length - 1]).background, suffix).toContain('var(--workspace-panel)')
  }
  const surfaces = rules(figma, selector => selector.startsWith('.editor-shell[data-ui-mode="figma"] :is(') &&
    selector.includes('.adaptive-layers-shell') && selector.includes('.properties-content'))
  expect(surfaces).toHaveLength(1)
  expect(declarations(surfaces[0]).background).toBe('var(--workspace-panel)')
  for (const selector of ['.layers-panel', '.inspector']) {
    const base = rules(styles, value => value === selector)[0]!
    expect(declarations(base).background, selector).toContain('var(--workspace-panel')
  }
})

test('#4418 Figma dark appearance covers floating comment/toolbar surfaces and excludes light-only inspector colors', () => {
  const popover = rules(figma, selector => selector === ':root[data-figma-appearance="dark"] :is(.comment-popover, .rich-text-toolbar)')
  expect(popover).toHaveLength(1)
  expect(declarations(popover[0])).toMatchObject({
    background: 'var(--workspace-panel)',
    color: 'var(--workspace-text)',
    'border-color': 'var(--workspace-border)',
  })
  const buttons = rules(figma, selector => selector === ':root[data-figma-appearance="dark"] :is(.comment-popover, .rich-text-toolbar) button')
  expect(buttons).toHaveLength(1)
  expect(declarations(buttons[0])).toMatchObject({
    background: 'var(--workspace-field)',
    color: 'var(--workspace-text)',
  })
  const fields = rules(figma, selector => selector === '.comment-popover textarea' || selector.includes('.rich-text-toolbar :is(input, select)'))
  expect(fields.length).toBeGreaterThan(0)
  expect(fields.some(rule => declarations(rule).background === 'var(--workspace-field)' && declarations(rule).color === 'var(--workspace-text)')).toBe(true)

  const muted = rules(styles, selector => selector.includes('data-sketch-appearance="dark"') && selector.includes('data-figma-appearance="dark"') && selector.includes('.inspector') && selector.includes('.muted'))
  expect(muted.length).toBeGreaterThan(0)
  const placeholders = rules(styles, selector => selector.includes('data-sketch-appearance="dark"') && selector.includes('data-figma-appearance="dark"') && selector.includes('::placeholder'))
  expect(placeholders.length).toBeGreaterThan(0)
  expect(rules(styles, selector => selector.startsWith(':root:not([data-sketch-appearance="dark"]) ') && selector.includes('.inspector') && selector.includes('.muted'))).toHaveLength(0)

  const polish = read('chrome-polish.css')
  const banner = rules(polish, selector => selector === '.document-transition.activity-banner')
  expect(banner).toHaveLength(1)
  expect(declarations(banner[0]).background).toContain('var(--workspace-panel')
  expect(declarations(banner[0]).background).not.toContain('#fffc')
})

test('#4045 docked narrow panels stay full-height and the Figma toolbar stays centered in the canvas', () => {
  const media = '(min-width: 781px) and (max-width: 900px)'
  const inspector = rules(styles, (selector, scope) => scope === media &&
    selector === '.editor-shell[data-side-panels-docked] .properties-workspace')
  expect(inspector).toHaveLength(1)
  expect(declarations(inspector[0])).toMatchObject({
    'grid-column': '4', 'grid-row': '3', 'align-self': 'stretch',
    height: 'auto', overflow: 'visible',
  })
  const layers = rules(styles, (selector, scope) => scope === media &&
    selector === '.editor-shell[data-side-panels-docked] .adaptive-layers-shell')
  expect(layers).toHaveLength(1)
  expect(declarations(layers[0])).toMatchObject({
    'grid-column': '2', 'grid-row': '3', 'align-self': 'stretch',
    height: 'auto', overflow: 'visible',
  })
  const contents = rules(styles, (selector, scope) => scope === media &&
    selector.includes('.editor-shell[data-side-panels-docked]') && selector.endsWith('> .properties-content'))
  expect(contents.some(rule => {
    const decl = rule.nodes.find(node => node.type === 'decl' && node.prop === 'min-height')
    return decl?.type === 'decl' && decl.value === '0' && decl.important
  })).toBe(true)
  const toolbar = rules(styles, (selector, scope) => scope === media &&
    selector.includes('[data-side-panels-docked]') && selector.endsWith('.canvas-workspace > .floating-toolbar.figma-workspace-tools'))
  expect(toolbar.length).toBeGreaterThan(0)
  expect(declarations(toolbar[toolbar.length - 1])).toMatchObject({ left: '50%', 'max-width': 'calc(100% - 16px)' })
})
