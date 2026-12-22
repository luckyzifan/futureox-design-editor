// Eyedropper readout and clipboard format expectations for packaged Electron
// checks (#5331). The current canvas loupe and unselected-copy clipboard both
// use the compact Mac-style readout (`RGB 245 245 245`, `HSL 0° 0 96`,
// `HSB 0° 0 96`) and uppercase `#RRGGBB` for HEX.
import assert from 'node:assert/strict'

export const SAMPLE_COLOR_MODELS = Object.freeze(['HEX', 'RGB', 'HSL', 'HSB'])

/** Expected user-visible readout and clipboard text for one sampled #rrggbb color. */
export function expectedSampleColorText(hex, model) {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `Expected a #rrggbb sample color, got ${JSON.stringify(hex)}`)
  assert.ok(SAMPLE_COLOR_MODELS.includes(model), `Unsupported sample color model: ${JSON.stringify(model)}`)
  if (model === 'HEX') return hex.toUpperCase()
  const rgb = [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16))
  if (model === 'RGB') return `RGB ${rgb.join(' ')}`
  const [r, g, b] = rgb.map(value => value / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b), span = max - min
  const hue = span === 0 ? 0
    : ((max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4) * 60 + 360) % 360
  if (model === 'HSL') {
    const light = (max + min) / 2
    const saturation = span === 0 ? 0 : span / (1 - Math.abs(2 * light - 1))
    return `HSL ${Math.round(hue)}° ${Math.round(saturation * 100)} ${Math.round(light * 100)}`
  }
  const saturation = max === 0 ? 0 : span / max
  return `HSB ${Math.round(hue)}° ${Math.round(saturation * 100)} ${Math.round(max * 100)}`
}

/**
 * Exercise the unselected eyedropper Tab rotation and verify both the visible
 * readout and the real clipboard text after clicking in every mode, then cycle
 * HSB back to HEX and cancel with Escape.
 */
export async function verifyUnselectedColorSampling({
  page, expect, key, mouse, canvas, samplePoint, hex, assertDocumentUnchanged,
} = {}) {
  assert.equal(typeof key, 'function', 'Color sampling requires the key helper')
  assert.equal(typeof mouse, 'function', 'Color sampling requires the mouse helper')
  assert.equal(typeof assertDocumentUnchanged, 'function', 'Color sampling requires a document-unchanged assertion')
  const label = page.getByTestId('color-sample-label')
  const clipboardText = () => page.evaluate(async () => (await window.coreDesktop.clipboard.read()).text)
  const readouts = []
  for (const [index, model] of SAMPLE_COLOR_MODELS.entries()) {
    const expected = expectedSampleColorText(hex, model)
    await key('i')
    await mouse('move', samplePoint)
    if (index > 0) await key('Tab')
    await expect(label).toHaveText(expected)
    await mouse('click', samplePoint)
    await expect(canvas).toHaveClass(/canvas-select/)
    await expect.poll(clipboardText).toBe(expected)
    await assertDocumentUnchanged({ model, expected, phase: 'copy' })
    readouts.push({ model, text: expected })
  }
  // Final rotation check without copying: HSB -> HEX, then cancel the picker.
  const hexadecimal = expectedSampleColorText(hex, 'HEX')
  await key('i')
  await mouse('move', samplePoint)
  await key('Tab')
  await expect(label).toHaveText(hexadecimal)
  await key('Escape')
  await expect(canvas).toHaveClass(/canvas-select/)
  await assertDocumentUnchanged({ model: 'HEX', expected: hexadecimal, phase: 'escape' })
  return readouts
}
