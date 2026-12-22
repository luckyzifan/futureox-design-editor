// Issue #5154 CSS contracts: asset-view controls/outlines, narrow header and
// overflow rules, docked-compact header exclusions, deep-layer scroll styles,
// dark in-window prototype contrast, and removal of badge backdrop blur.
import { readFileSync } from 'node:fs'
import postcss, { type Declaration, type Rule } from 'postcss'
import { describe, expect, test } from 'vitest'

const readCss = (relative: string) => postcss.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'))
const declarations = (rule: Rule): Record<string, string> => Object.fromEntries(
  rule.nodes.filter((item): item is Declaration => item.type === 'decl').map(item => [item.prop, item.value]),
)
const declarationsFor = (css: ReturnType<typeof readCss>, selectorPart: string) => {
  const result: Record<string, string> = {}
  css.walkRules(rule => {
    const selectors = rule.selector.split(',').map(selector => selector.trim().replace(/\s+/g, ' '))
    if (!selectors.includes(selectorPart)) return
    Object.assign(result, declarations(rule))
  })
  return result
}

function contrastRatio(foreground: string, background: string) {
  const rgb = (hex: string) => {
    const value = hex.replace('#', '')
    const full = value.length === 3 ? value.split('').map(char => char + char).join('') : value
    return [0, 2, 4].map(index => parseInt(full.slice(index, index + 2), 16) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  }
  const luminance = (hex: string) => {
    const [r, g, b] = rgb(hex)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const a = luminance(foreground), b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

describe('#5154 CSS contracts', () => {
  test('library import/manage controls are bounded sidebar buttons and asset popovers have outlines', () => {
    const css = readCss('./sketch-assets.css')
    for (const selector of ['.sketch-components-library-import', '.sketch-components-library-manage']) {
      const style = declarationsFor(css, selector)
      expect(style.position).toBe('absolute')
      expect(style.width).toContain('var(--asset-left)')
      expect(style.width).not.toBe('100%')
      expect(style['max-width']).toBeTruthy()
      expect(style.border).toContain('var(--workspace-border)')
    }
    expect(declarationsFor(css, '.sketch-components-library-import').left).toBe('8px')
    expect(declarationsFor(css, '.sketch-components-library-manage').left).toContain('var(--asset-left)')
    expect(declarationsFor(css, '.layer-tabs').border).toContain('var(--workspace-border)')
    expect(declarationsFor(css, '.sketch-color-variable-form').border).toContain('var(--workspace-border)')
  })

  test('narrow Sketch headers exclude docked compact state and overflow appears with collapsed tiers', () => {
    const sketch = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
    expect(sketch).toMatch(/@container\s*\(width\s*<\s*910px\)\s*\{[\s\S]*sketch-toolbar-overflow[^}]*display:\s*inline-grid/)
    expect(sketch).toMatch(/@container\s*\(width\s*<\s*410px\)\s*\{[\s\S]*sketch-toolbar-overflow[^}]*display:\s*inline-grid/)
    expect(sketch).toContain('&:not([data-docked-sketch-compact]) .editor-header .sketch-workspace-switch')
    expect(sketch).toContain('&:not([data-docked-sketch-compact]) .editor-header .header-right')
    expect(sketch).toMatch(/@media \(max-width: 900px\)\s*\{\s*&:not\(\[data-docked-sketch-compact\]\) \.editor-header \.sketch-workspace-switch/)
  })

  test('deep Sketch layers allow horizontal scrolling and provide a breadcrumb style', () => {
    const sketch = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
    expect(sketch).toContain('.layers-panel .layer-list { overflow-x: auto; overflow-y: auto; }')
    expect(sketch).toContain('.sketch-layer-breadcrumb')
  })

  test('dark Sketch in-window prototype surfaces use readable dark contrast and no badge blur', () => {
    const prototyping = readCss('./sketch-prototyping.css')
    const player = declarationsFor(prototyping, '.prototype-sketch-backdrop .prototype-player[data-sketch-preview]')
    expect(player.background).toBe('#191919')
    expect(player.color).toBe('#ededee')
    expect(contrastRatio(player.color, player.background)).toBeGreaterThanOrEqual(4.5)
    const header = declarationsFor(prototyping, '.prototype-sketch-backdrop .prototype-player[data-sketch-preview] > header')
    expect(header.background).toBe('#242426')
    expect(contrastRatio(player.color, header.background)).toBeGreaterThanOrEqual(4.5)
    const settings = declarationsFor(prototyping, '.prototype-sketch-backdrop .prototype-window-settings[open] > div')
    expect(settings.border).toContain('#3a3a3e')

    const workspace = readCss('./sketch-workspace.css')
    workspace.walkRules(rule => {
      if (!rule.selector.includes('.pixel-preview-badge')) return
      expect(declarations(rule)['backdrop-filter'] ?? 'none', rule.selector).not.toMatch(/blur/i)
    })
  })
})
