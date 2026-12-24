// @vitest-environment jsdom
// Issue #4861: dark-mode gaps across Figma/Sketch shape-builder HUD, mesh
// gradient presets, dialog alerts/status badges, AI badges, and Sketch variant pills.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Rule } from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MeshGradientEditor } from './MeshGradientEditor'
import { createMeshPreset, type MeshGradient } from './mesh-gradient'
import { interfacePreference } from './interface-preference'

const readCss = (rel: string) => postcss.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'))
const normSelector = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declsOf = (rule: Rule) => Object.fromEntries(
  rule.nodes.filter((node): node is Declaration => node.type === 'decl').map(node => [node.prop, node.value]),
)

function findRules(css: ReturnType<typeof readCss>, predicate: (selector: string) => boolean) {
  const found: Rule[] = []
  css.walkRules(rule => {
    if (predicate(normSelector(rule))) found.push(rule)
  })
  return found
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  const full = clean.length === 3 ? clean.split('').map(char => char + char).join('') : clean
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

function rgbLuminance([r, g, b]: [number, number, number]) {
  const linear = [r, g, b].map(channel => {
    const scaled = channel / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

function contrast(a: string, b: string) {
  const la = rgbLuminance(parseHexRgb(a))
  const lb = rgbLuminance(parseHexRgb(b))
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function compositeOver(color: string, backdropHex: string): string {
  const rgba = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/)
  if (!rgba) return color
  const alpha = rgba[4] === undefined ? 1 : Number(rgba[4])
  const bg = parseHexRgb(backdropHex)
  const mixed = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])].map((channel, index) =>
    Math.round(channel * alpha + bg[index] * (1 - alpha)))
  return `#${mixed.map(channel => channel.toString(16).padStart(2, '0')).join('')}`
}

const DARK_ROOTS = [':root[data-sketch-appearance="dark"]', ':root[data-figma-appearance="dark"]'] as const
const hasDarkRule = (css: ReturnType<typeof readCss>, root: string, suffix: string): Rule => {
  const rule = findRules(css, selector => selector === `${root} ${suffix}`)[0]
  expect(rule, `${root} ${suffix}`).toBeDefined()
  return rule!
}

describe('#4861 CSS dark-mode rules', () => {
  test('shape-builder HUD overrides both Figma and Sketch dark appearance with accessible surfaces', () => {
    const css = readCss('./shape-builder.css')
    for (const root of DARK_ROOTS) {
      const badgeDecls = declsOf(hasDarkRule(css, root, '.shape-builder-canvas-hud [data-badge]'))
      expect(badgeDecls).toMatchObject({ background: '#12263a', color: '#bfdbfe' })
      expect(contrast(badgeDecls.color, badgeDecls.background)).toBeGreaterThanOrEqual(4.5)

      const erase = hasDarkRule(css, root, '.shape-builder-canvas-hud [data-badge="erase"]')
      expect(declsOf(erase)).toMatchObject({ background: '#3b1619', color: '#fca5a5' })
      expect(contrast(declsOf(erase).color, declsOf(erase).background)).toBeGreaterThanOrEqual(4.5)

      const button = hasDarkRule(css, root, '.shape-builder-canvas-hud button')
      expect(declsOf(button)).toMatchObject({ background: '#2e2e30', color: '#ededee', 'border-color': '#424247' })
      expect(contrast(declsOf(button).color, declsOf(button).background)).toBeGreaterThanOrEqual(4.5)

      const hover = hasDarkRule(css, root, '.shape-builder-canvas-hud button:hover:not(:disabled)')
      expect(declsOf(hover)).toMatchObject({ background: '#3a3a3e', color: '#ffffff' })
      expect(contrast(declsOf(hover).color, declsOf(hover).background)).toBeGreaterThanOrEqual(4.5)

      const primary = hasDarkRule(css, root, '.shape-builder-canvas-hud button[data-primary="true"]')
      expect(declsOf(primary)).toMatchObject({ background: '#2563eb', color: '#fff' })
      expect(contrast(declsOf(primary).color, declsOf(primary).background)).toBeGreaterThanOrEqual(4.5)

      const warning = hasDarkRule(css, root, '.shape-builder-canvas-warnings')
      expect(declsOf(warning).color).toBe('#fde68a')
      expect(contrast(declsOf(warning).color, '#2c2c2c')).toBeGreaterThanOrEqual(4.5)
    }
  })

  test('dialog alerts cover all seven missing backdrops and success badges use dark contrast', () => {
    const modalCss = readCss('./modal-system.css')
    const figmaAlert = findRules(modalCss, selector =>
      selector.includes(':root[data-figma-appearance="dark"]') &&
      selector.includes('body[data-ui-mode="figma"]') &&
      selector.includes('.modal-backdrop') &&
      selector.includes('[role="alert"]'))
    expect(figmaAlert).toHaveLength(1)
    const alertSelector = normSelector(figmaAlert[0])
    for (const backdrop of [
      '.plugin-panel-backdrop',
      '.batch-rename-backdrop',
      '.shape-builder-backdrop',
      '.frame-preset-backdrop',
      '.specification-backdrop',
      '.check-designs-backdrop',
      '.nomi-settings-backdrop',
    ]) expect(alertSelector).toContain(backdrop)
    for (const panel of ['.specification-editor', '.check-designs-panel', '.nomi-settings-modal']) {
      expect(alertSelector).toContain(panel)
    }
    const alertDecls = declsOf(figmaAlert[0])
    expect(alertDecls).toMatchObject({ background: '#3b1619', 'border-color': '#7f2a2f', color: '#ffb4b4' })
    expect(contrast(alertDecls.color, alertDecls.background)).toBeGreaterThanOrEqual(4.5)

    const sketchCss = readCss('./sketch-workspace.css').toString()
    for (const backdrop of [
      '.plugin-panel-backdrop',
      '.batch-rename-backdrop',
      '.shape-builder-backdrop',
      '.frame-preset-backdrop',
      '.specification-backdrop',
      '.check-designs-backdrop',
      '.nomi-settings-backdrop',
    ]) expect(sketchCss).toContain(backdrop)

    for (const root of DARK_ROOTS) {
      const success = hasDarkRule(modalCss, root, '.dialog-badge.is-success')
      expect(success).toBeDefined()
      const successDecls = declsOf(success)
      expect(successDecls).toMatchObject({ background: '#16351f', color: '#86efac' })
      expect(contrast(successDecls.color, successDecls.background)).toBeGreaterThanOrEqual(4.5)
    }
  })

  test('AI capability/status badges cover Figma dark and maintain contrast on both dark panels', () => {
    const css = readCss('./design-ai/design-agent.css')
    const checks: Array<{ suffix: string; color: string }> = [
      { suffix: '.nomi-cap-tag.is-vision', color: '#bfdbfe' },
      { suffix: '.nomi-cap-tag.is-reason', color: '#e9d5ff' },
      { suffix: ':is(.nomi-preset-badge, .nomi-nav-badge, .nomi-badge-info)', color: '#c7d2fe' },
      { suffix: '.nomi-fallback-rank', color: '#c7d2fe' },
      { suffix: '.nomi-badge-ok', color: '#86efac' },
      { suffix: '.nomi-badge-warn', color: '#fde68a' },
      { suffix: '.nomi-badge-danger', color: '#fca5a5' },
    ]
    for (const { suffix, color } of checks) {
      for (const root of [':root[data-sketch-appearance="dark"]', ':root[data-figma-appearance="dark"]']) {
        const rule = findRules(css, selector => selector.startsWith(`${root} `) && selector.includes(suffix))[0]
        expect(rule, `${root} ${suffix}`).toBeDefined()
        const decls = declsOf(rule)
        expect(decls.color).toBe(color)
        if (decls.background) {
          for (const panel of ['#2c2c2c', '#191919']) {
            const bg = compositeOver(decls.background, panel)
            expect(contrast(decls.color, bg), `${suffix} on ${panel}`).toBeGreaterThanOrEqual(4.5)
          }
        } else {
          expect(contrast(decls.color, '#2c2c2c')).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  test('Sketch variant labels keep dark overrides out of the light palette', () => {
    const css = readCss('./sketch-variants.css')
    const containers = findRules(css, selector => selector === '.sketch-variant-pills')
    expect(containers).toHaveLength(1)
    const items = findRules(css, selector => selector === '.sketch-variant-pills :is(span, button, input)')
    expect(declsOf(items[0]).color).toBe('inherit')
    expect(contrast(declsOf(containers[0]).color, declsOf(items[0]).background)).toBeGreaterThanOrEqual(4.5)
  })

  test('Sketch variant pills and inputs have dark readable colors', () => {
    const css = readCss('./sketch-variants.css')
    for (const root of DARK_ROOTS) {
      const container = hasDarkRule(css, root, '.sketch-variant-pills')
      expect(container).toBeDefined()
      expect(contrast(declsOf(container).color, '#1e1e1f')).toBeGreaterThanOrEqual(4.5)

      const pills = hasDarkRule(css, root, '.sketch-variant-pills :is(span, button, input)')
      expect(declsOf(pills)).toMatchObject({ background: '#38383d', color: '#e4e4e7' })
      expect(contrast(declsOf(pills).color, declsOf(pills).background)).toBeGreaterThanOrEqual(4.5)

      const button = hasDarkRule(css, root, '.sketch-variant-pills button')
      expect(declsOf(button)).toMatchObject({ background: '#33244a', color: '#e9d5ff' })
      expect(contrast(declsOf(button).color, declsOf(button).background)).toBeGreaterThanOrEqual(4.5)

      const input = hasDarkRule(css, root, '.sketch-variant-pills input')
      expect(declsOf(input)).toMatchObject({ background: '#2e2e30', color: '#f3f3f6' })
      expect(contrast(declsOf(input).color, declsOf(input).background)).toBeGreaterThanOrEqual(4.5)

      const missing = hasDarkRule(css, root, '.sketch-variant-pills [data-missing-value]')
      expect(declsOf(missing).background).toBe('transparent')
    }
  })
})

describe('#4861 MeshGradientEditor presets', () => {
  let host: HTMLDivElement
  let root: Root
  const onChange = vi.fn()

  beforeEach(() => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    onChange.mockClear()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    interfacePreference.reset()
    vi.restoreAllMocks()
  })

  function renderEditor(mesh: MeshGradient, nodeId = 'layer-a', paintId = 'paint-a') {
    root.render(
      <MeshGradientEditor
        mesh={mesh}
        nodeId={nodeId}
        paintId={paintId}
        onChange={onChange}
      />,
    )
  }

  function pressedButtons() {
    return [...host.querySelectorAll<HTMLButtonElement>('.mesh-preset-button')]
      .filter(button => button.getAttribute('aria-pressed') === 'true')
      .map(button => button.getAttribute('data-mesh-preset'))
  }

  test('active preset mix uses the panel token instead of white in both CSS and inline style', async () => {
    const css = readCss('./styles.css')
    const pressedRule = findRules(css, selector =>
      selector === '.mesh-gradient-editor .mesh-preset-button[aria-pressed="true"]')[0]
    expect(pressedRule).toBeDefined()
    expect(declsOf(pressedRule).background).toContain('var(--workspace-panel)')
    expect(declsOf(pressedRule).background).not.toContain('#fff')

    await act(async () => { renderEditor(createMeshPreset('ocean')) })
    const aurora = host.querySelector<HTMLButtonElement>('[data-mesh-preset="aurora"]')!
    await act(async () => { aurora.click() })
    const pressed = host.querySelector<HTMLButtonElement>('[data-mesh-preset="aurora"]')!
    expect(pressed.style.background).toContain('var(--workspace-panel)')
    expect(pressed.style.background).not.toContain('#fff')
  })

  test('stale chosenPreset clears when nodeId, paintId, or rawMesh changes', async () => {
    await act(async () => { renderEditor(createMeshPreset('ocean'), 'layer-a', 'paint-a') })
    expect(pressedButtons()).toEqual(['ocean'])

    // Manually choose Aurora while the prop still carries Ocean.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-mesh-preset="aurora"]')!.click()
    })
    expect(pressedButtons()).toEqual(['aurora'])

    // Switching layers/paints must not keep the previous layer's highlight.
    await act(async () => { renderEditor(createMeshPreset('ocean'), 'layer-b', 'paint-b') })
    expect(pressedButtons()).toEqual(['ocean'])

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-mesh-preset="aurora"]')!.click()
    })
    expect(pressedButtons()).toEqual(['aurora'])

    // A replacement mesh prop for the same layer also recalculates the highlight.
    await act(async () => { renderEditor(createMeshPreset('sunset'), 'layer-b', 'paint-b') })
    expect(pressedButtons()).toEqual(['sunset'])
  })
})
