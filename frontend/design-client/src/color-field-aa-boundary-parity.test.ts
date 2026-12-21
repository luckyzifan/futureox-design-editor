import { expect, test } from 'vitest'
import { aaBoundary, contrastRatio, hsbToRgb, srgbLuminance, type PickerSpace } from './color-field'

function referenceSrgbLuminance(rgb: readonly [number, number, number]) {
  const linear = rgb.map(channel => {
    const value = Math.min(1, Math.max(0, channel))
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

function referenceContrastRatio(foreground: readonly [number, number, number], background: readonly [number, number, number]) {
  const lighter = Math.max(referenceSrgbLuminance(foreground), referenceSrgbLuminance(background))
  const darker = Math.min(referenceSrgbLuminance(foreground), referenceSrgbLuminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

const P3_Y: readonly [number, number, number] = [0.2289745640697488, 0.6917385218365064, 0.079286914093745]
function referenceP3Luminance(rgb: readonly [number, number, number]) {
  const linear = rgb.map(channel => {
    const value = Math.max(0, channel)
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return Math.max(0, P3_Y[0] * linear[0] + P3_Y[1] * linear[1] + P3_Y[2] * linear[2])
}
function referenceAaBoundary(hue: number, space: PickerSpace, background: readonly [number, number, number], target = 4.5) {
  const points: string[] = []
  const backgroundLuminance = referenceSrgbLuminance(background)
  const at = (saturation: number, brightness: number) => {
    const rgb = hsbToRgb(hue, saturation, brightness).map(channel => channel / 255) as [number, number, number]
    const foregroundLuminance = space === 'srgb' ? referenceSrgbLuminance(rgb) : referenceP3Luminance(rgb)
    const lighter = Math.max(foregroundLuminance, backgroundLuminance)
    const darker = Math.min(foregroundLuminance, backgroundLuminance)
    return (lighter + 0.05) / (darker + 0.05)
  }
  for (let step = 0; step <= 24; step++) {
    const brightness = step / 24
    const low = at(0, brightness)
    const high = at(1, brightness)
    if ((low - target) * (high - target) > 0) continue
    let start = 0
    let end = 1
    for (let pass = 0; pass < 10; pass++) {
      const mid = (start + end) / 2
      if ((at(mid, brightness) >= target) === (high >= target)) end = mid
      else start = mid
    }
    points.push(`${((start + end) / 2 * 100).toFixed(2)},${((1 - brightness) * 100).toFixed(2)}`)
  }
  return points.join(' ')
}

test('scalar srgbLuminance preserves clamping and exact arithmetic across edge channels', () => {
  const values = [-Infinity, -1, -0, 0, 0.04044, 0.04045, 0.04046, 0.5, 1, 1.5, Infinity, Number.NaN]
  for (const r of values) {
    for (const g of values) {
      for (const b of values) {
        const expected = referenceSrgbLuminance([r, g, b])
        const actual = srgbLuminance(r, g, b)
        expect(Object.is(actual, expected), `luminance(${r}, ${g}, ${b})`).toBe(true)
      }
    }
  }
  for (const foreground of [[0.2, 0.4, 0.8], [1, 1, 1], [0, 0, 0], [-0.5, 1.2, 0.3]] as const) {
    for (const background of [[1, 1, 1], [0, 0, 0], [0.11764705882352941, 0.2, 0.33]] as const) {
      const expected = referenceContrastRatio(foreground, background)
      expect(Object.is(contrastRatio(foreground, background), expected), `contrast(${foreground}, ${background})`).toBe(true)
    }
  }
})

test('aaBoundary stays byte-identical to the reference implementation for every hue, space, background, and target', () => {
  const spaces: PickerSpace[] = ['srgb', 'display-p3']
  const backgrounds: readonly (readonly [number, number, number])[] = [
    [1, 1, 1],
    [0, 0, 0],
    [0.11764705882352941, 0.2, 0.33],
    [0.96, 0.94, 0.9],
  ]
  const targets = [3, 4.5, 7]
  for (const space of spaces) {
    for (const background of backgrounds) {
      for (const target of targets) {
        for (let hue = 0; hue < 360; hue++) {
          const actual = aaBoundary(hue, space, background, target)
          const expected = referenceAaBoundary(hue, space, background, target)
          expect(actual, `hue=${hue} space=${space} bg=${background} target=${target}`).toBe(expected)
        }
      }
    }
  }
  const edgeHues = [-30, -0, 0.5, 59.5, 119.5, 179.5, 239.5, 299.5, 359.5, 360, 725.25]
  for (const space of spaces) {
    for (const hue of edgeHues) {
      expect(aaBoundary(hue, space, backgrounds[2], 4.5), `hue=${hue} space=${space}`)
        .toBe(referenceAaBoundary(hue, space, backgrounds[2], 4.5))
    }
  }
})
