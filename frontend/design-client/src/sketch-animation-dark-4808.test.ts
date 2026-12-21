// Issue #4808: Sketch animation panel dark-mode tokens and chart readability.
// Pure CSS/source contract with computed WCAG contrast; no Electron or GPU run.
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { expect, test } from 'vitest'

const animationCss = readFileSync(new URL('./animation.css', import.meta.url), 'utf8')
const sketchCss = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
const animationPanel = readFileSync(new URL('./AnimationPanel.tsx', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('./EasingControls.tsx', import.meta.url), 'utf8')
const animationRoot = postcss.parse(animationCss)

function declaration(selector: string, prop: string) {
  let value: string | undefined
  const target = selector.replace(/\s+/g, ' ').trim()
  animationRoot.walkRules(rule => {
    if (rule.selector.replace(/\s+/g, ' ').trim() !== target) return
    rule.walkDecls(decl => { if (decl.prop === prop) value = decl.value })
  })
  expect(value, `${selector} ${prop}`).toBeDefined()
  return value!.toLowerCase()
}

function rgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}
function luminance(color: [number, number, number]) {
  const lin = color.map(channel => {
    const scaled = channel / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}
function contrast(fg: [number, number, number], bg: [number, number, number]) {
  const a = luminance(fg), b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
function mix(fg: [number, number, number], ratio: number, bg: [number, number, number]): [number, number, number] {
  return [0, 1, 2].map(index => Math.round(fg[index] * ratio + bg[index] * (1 - ratio))) as [number, number, number]
}
function darkBlock() {
  const start = sketchCss.indexOf(':root[data-sketch-appearance="dark"] {')
  expect(start).toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let index = sketchCss.indexOf('{', start); index < sketchCss.length; index++) {
    if (sketchCss[index] === '{') depth++
    else if (sketchCss[index] === '}') depth--
    if (depth === 0) return sketchCss.slice(start, index + 1)
  }
  throw new Error('unclosed Sketch dark block')
}

test('animation.css uses dark-safe semantic tokens instead of light-only colors', () => {
  for (const forbidden of ['#fff', '#fafbfc', '#1e40af', '#8a4b08']) {
    expect(animationCss.toLowerCase()).not.toContain(forbidden)
  }
  expect(declaration('.animation-panel', 'background')).toContain('var(--workspace-panel)')
  expect(declaration('.animation-panel .app-select-trigger', 'background')).toContain('var(--workspace-field)')
  expect(declaration('.animation-panel .app-select-trigger', 'color')).toContain('var(--workspace-text)')
  expect(declaration('.animation-panel input,\n.animation-panel select,\n.animation-transport select', 'background')).toContain('var(--workspace-field)')
  const activeBg = animationRoot.nodes
    .filter((node): node is postcss.Rule => node.type === 'rule' && node.selector.includes('button[aria-pressed="true"]'))[0]
  expect(activeBg).toBeDefined()
  const activeProps = Object.fromEntries(activeBg.nodes.filter((n): n is postcss.Declaration => n.type === 'decl').map(n => [n.prop, n.value]))
  expect(activeProps.background).toContain('var(--workspace-panel)')
  expect(activeProps.color).toContain('var(--workspace-text)')
  expect(declaration('.animation-keyframe-badge', 'color')).toContain('var(--workspace-text)')
  expect(declaration('.animation-graph-container', 'background')).toContain('var(--workspace-field)')
  expect(declaration('.animation-graph-svg', 'background')).toContain('var(--workspace-panel)')
  expect(declaration('.animation-curve-svg', 'background')).toContain('var(--workspace-panel)')
  expect(declaration('.animation-export-warnings', 'color')).toContain('var(')
})

test('Sketch dark animation surfaces and chart colors meet WCAG AA contrast', () => {
  const dark = darkBlock()
  for (const selector of [
    '.animation-panel .app-select-trigger',
    '.animation-graph-container',
    '.animation-graph-svg',
    '.animation-keyframe-badge',
    '.animation-export-warnings',
    '.animation-panel button[aria-pressed="true"]',
  ]) expect(dark).toContain(selector)

  const panel = rgb('#191919')
  const field = rgb('#252525')
  const ink = rgb('#ededee')
  const muted = rgb('#a6a6ac')
  const accent = rgb('#8586ff')
  const warn = rgb('#fde68a')
  const activeBg = mix(accent, 0.16, panel)
  const badgeBg = mix(accent, 0.16, panel)
  expect(contrast(ink, field), 'select trigger ink on dark field').toBeGreaterThanOrEqual(4.5)
  expect(contrast(ink, activeBg), 'active button ink on dark mix').toBeGreaterThanOrEqual(4.5)
  expect(contrast(ink, badgeBg), 'keyframe badge ink').toBeGreaterThanOrEqual(4.5)
  expect(contrast(muted, panel), 'chart labels on dark chart').toBeGreaterThanOrEqual(4.5)
  expect(contrast(accent, panel), 'curve stroke on dark chart').toBeGreaterThanOrEqual(4.5)
  expect(contrast(warn, field), 'export warning on dark field').toBeGreaterThanOrEqual(4.5)
  // Negative control: the old white select surface with dark ink text.
  expect(contrast(ink, rgb('#ffffff'))).toBeLessThan(1.2)
})

test('AnimationPanel charts use themed classes instead of hardcoded light SVG colors', () => {
  expect(animationPanel).not.toContain('#ffffff')
  expect(animationPanel).not.toContain('#e5e7eb')
  expect(animationPanel).not.toContain('#cbd5e1')
  expect(animationPanel).not.toContain('#64748b')
  for (const className of [
    'animation-curve-frame', 'animation-curve-path', 'animation-curve-anchor',
    'animation-graph-axis', 'animation-graph-grid', 'animation-graph-label',
    'animation-graph-path', 'animation-graph-keyframe',
  ]) expect(animationPanel).toContain(className)
})
