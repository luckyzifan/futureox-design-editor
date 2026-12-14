// Issue #2881: after Shift+2 on one artboard in the docked Figma layout, the
// neighbouring artboard painted over the right inspector on Linux CPU Electron.
// The canvas box does not overlap the inspector: `.canvas` and
// `.canvas-workspace` clip, and the shell grid keeps column 3 left of column 4.
// What is missing is stacking containment. `.canvas` is not a stacking
// context, so the workspace's positioned layers (stage z 3, floating toolbar
// z 20, panel toggles z 35) are ordered against the side panels in the shell's
// context. The docked panels are positioned with `z-index: auto`, so any paint
// that leaves the clip during a presented-surface swap lands above them.
// Paint order is not observable in jsdom, so the contract is asserted on the
// stylesheet and on the shell's DOM order.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import postcss, { type Rule } from 'postcss'

const stylesRoot = postcss.parse(readFileSync(new URL('./styles.css', import.meta.url), 'utf8'))
const figmaRoot = postcss.parse(readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8'))

const selectorText = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declarations = (rule: Rule) => Object.fromEntries(rule.nodes
  .filter(node => node.type === 'decl')
  .map(node => [node.prop, node.value]))
const mediaScope = (rule: Rule) => {
  for (let node = rule.parent; node && node.type !== 'root'; node = node.parent)
    if (node.type === 'atrule' && node.name === 'media') return node.params
  return ''
}
const rules = (root: postcss.Root, selector: string, media?: string) => {
  const found: Rule[] = []
  root.walkRules(rule => {
    if (selectorText(rule) === selector && mediaScope(rule) === (media ?? '')) found.push(rule)
  })
  return found
}
const zIndexedCanvasRules = (root: postcss.Root) => {
  const found: { selector: string; media: string; zIndex: string }[] = []
  root.walkRules(rule => {
    if (!selectorText(rule).endsWith('.canvas-workspace')) return
    const zIndex = rule.nodes.find(node => node.type === 'decl' && node.prop === 'z-index')
    if (zIndex && zIndex.type === 'decl') found.push({ selector: selectorText(rule), media: mediaScope(rule), zIndex: zIndex.value })
  })
  return found
}

test('#2881 the canvas keeps both clipping ancestors', () => {
  for (const selector of ['.canvas', '.canvas-workspace']) {
    const clipped = rules(stylesRoot, selector).filter(rule => 'overflow' in declarations(rule))
    // The presented kernel surface is placed with transforms that reach past
    // its host. Containment must sit on top of that clip, never replace it.
    expect(clipped, selector).toHaveLength(1)
    expect(declarations(clipped[0])).toMatchObject({ position: 'relative', overflow: 'hidden' })
  }
})

test('#2881 the docked Figma layout makes the canvas one stacking context', () => {
  const containment = zIndexedCanvasRules(figmaRoot)
  expect(containment).toEqual([
    {
      selector: '.editor-shell[data-ui-mode="figma"] .canvas-workspace',
      media: '(min-width: 901px)', zIndex: '0',
    },
    {
      selector: '.editor-shell[data-ui-mode="figma"][data-side-panels-docked] .canvas-workspace',
      media: '(min-width: 781px) and (max-width: 900px)', zIndex: '0',
    },
  ])
  // z-index only creates the context because the workspace is positioned.
  const workspace = rules(stylesRoot, '.canvas-workspace').filter(rule => 'position' in declarations(rule))
  expect(workspace).toHaveLength(1)
  expect(declarations(workspace[0]).position).toBe('relative')
})

test('#2881 canvas layers still order themselves above each other inside the context', () => {
  // These positive levels are canvas-local ordering. They are exactly the
  // layers that escaped the workspace box in the report, so containment is
  // only correct while the panel boxes are not ordered below them.
  const toolbar = rules(stylesRoot, '.floating-toolbar').filter(rule => 'z-index' in declarations(rule))
  expect(toolbar.some(rule => declarations(rule)['z-index'] === '20')).toBe(true)
  const toggles = rules(stylesRoot, '.canvas-panel-toggles')
  expect(toggles).toHaveLength(1)
  expect(declarations(toggles[0])['z-index']).toBe('35')
})

test('#2881 narrow overlay drawers keep their own order above the canvas', () => {
  const drawers = rules(stylesRoot, '.editor-shell:where(:not([data-docked-sketch-compact])) .adaptive-layers-shell',
    '(max-width: 900px)')
  const inspector = rules(stylesRoot, '.editor-shell:where(:not([data-docked-sketch-compact])) .properties-workspace',
    '(max-width: 900px)')
  expect(drawers.map(rule => declarations(rule)['z-index'])).toEqual(['35'])
  expect(inspector.map(rule => declarations(rule)['z-index'])).toEqual(['36'])
  // The containment above is scoped away from that layout on purpose: the
  // compact floating toolbar is ordered above the drawers (z 37), and that
  // ordering only holds while the canvas is not a stacking context.
  expect(zIndexedCanvasRules(figmaRoot).every(rule => rule.media !== '(max-width: 900px)')).toBe(true)
})

test('#2881 the shell paints the inspector after the canvas in tree order', () => {
  const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  const canvas = app.indexOf('className="canvas-workspace"')
  const inspector = app.indexOf('<PropertiesWorkspace')
  expect(canvas).toBeGreaterThan(-1)
  expect(inspector).toBeGreaterThan(canvas)
  const hosts = readFileSync(new URL('./WorkspaceLayoutHosts.tsx', import.meta.url), 'utf8')
  expect(hosts).toContain('className="adaptive-layers-shell"')
  expect(hosts).toContain('className="properties-workspace"')
})
