import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const sketchCss = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')

function block(css: string, opening: string) {
  const start = css.indexOf(opening)
  expect(start, opening).toBeGreaterThanOrEqual(0)
  let depth = 1
  for (let index = css.indexOf('{', start) + 1; index < css.length; index++) {
    if (css[index] === '{') depth++
    else if (css[index] === '}') depth--
    if (depth === 0) return css.slice(start, index + 1)
  }
  throw new Error(`Unclosed block ${opening}`)
}

function channel(value: number) {
  const scaled = value / 255
  return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
}

function luminance(rgb: readonly [number, number, number]) {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
}

function contrast(rgb: readonly [number, number, number], background: readonly [number, number, number]) {
  const a = luminance(rgb), b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function composite(rgb: readonly [number, number, number], opacity: number, background: readonly [number, number, number]): readonly [number, number, number] {
  return [
    rgb[0] * opacity + background[0] * (1 - opacity),
    rgb[1] * opacity + background[1] * (1 - opacity),
    rgb[2] * opacity + background[2] * (1 - opacity),
  ]
}

test('#4741 Sketch dark disabled menus and dialog buttons use one readable light ink layer', () => {
  const dark = block(sketchCss, ':root[data-sketch-appearance="dark"] {')
  // The previous dark gray (#77777f) combined with opacity .42/.45 measured
  // ~1.6:1 on the dark surfaces (#242424 and #36363a).
  expect(dark).not.toContain('#77777f')
  const disabledRule = dark.match(/button:disabled,\s*\[aria-disabled="true"\]\s*\{([^}]*)\}/)
  expect(disabledRule, 'dark disabled button rule').not.toBeNull()
  expect(disabledRule![1]).toMatch(/color:\s*rgba\(255,\s*255,\s*255,\s*0\.45\)/)
  expect(disabledRule![1]).toMatch(/opacity:\s*1\b/)
  expect(dark).toMatch(/\.canvas-context-menu\[data-ui-mode=sketch\] button:disabled\s*\{[^}]*color:\s*rgba\(255,\s*255,\s*255,\s*0\.45\);[^}]*opacity:\s*1;/)
  expect(dark).toMatch(/\.canvas-context-menu\[data-ui-mode=sketch\] button:disabled kbd\s*\{[^}]*opacity:\s*1;/)
  expect(dark).toMatch(/\.remote-modal/)
  expect(dark).toMatch(/:is\(\.dialog-segmented > button:disabled,\s*\.dialog-segmented > label:has\(input:disabled\)\)\s*\{[^}]*opacity:\s*1;/)

  const ink: readonly [number, number, number] = [255, 255, 255]
  const alpha = 0.45
  for (const background of [[36, 36, 36], [54, 54, 58]] as const) {
    const ratio = contrast(composite(ink, alpha, background), background)
    expect(ratio, `disabled contrast on ${background.join(',')}`).toBeGreaterThanOrEqual(3)
  }
  // Negative control: the old dark-gray text plus alpha stayed far below 3:1.
  expect(contrast(composite([119, 119, 127], 0.42, [36, 36, 36]), [36, 36, 36])).toBeLessThan(2)
  expect(contrast(composite([119, 119, 127], 0.45, [54, 54, 58]), [54, 54, 58])).toBeLessThan(2)
})
