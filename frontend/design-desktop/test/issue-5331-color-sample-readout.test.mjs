// Focused helper and source contracts for #5331: the unselected eyedropper
// readout and real clipboard text use the compact RGB/HSL/HSB formats and
// uppercase HEX; Tab rotation is verified for every mode. No live Electron GUI.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import {
  SAMPLE_COLOR_MODELS,
  expectedSampleColorText,
  verifyUnselectedColorSampling,
} from '../scripts/lib/color-sample-readout.mjs'

test('#5331 compact color readouts match the current loupe and clipboard formats', () => {
  assert.deepEqual(SAMPLE_COLOR_MODELS, ['HEX', 'RGB', 'HSL', 'HSB'])
  assert.equal(expectedSampleColorText('#f5f5f5', 'HEX'), '#F5F5F5')
  assert.equal(expectedSampleColorText('#f5f5f5', 'RGB'), 'RGB 245 245 245')
  assert.equal(expectedSampleColorText('#f5f5f5', 'HSL'), 'HSL 0° 0 96')
  assert.equal(expectedSampleColorText('#f5f5f5', 'HSB'), 'HSB 0° 0 96')
  assert.equal(expectedSampleColorText('#ff0000', 'HSL'), 'HSL 0° 100 50')
  assert.equal(expectedSampleColorText('#00ff00', 'HSL'), 'HSL 120° 100 50')
  assert.equal(expectedSampleColorText('#0000ff', 'HSB'), 'HSB 240° 100 100')
  assert.equal(expectedSampleColorText('#000000', 'HSB'), 'HSB 0° 0 0')
  assert.equal(expectedSampleColorText('#ffffff', 'HSL'), 'HSL 0° 0 100')
  assert.throws(() => expectedSampleColorText('red', 'HEX'), /#rrggbb/)
  assert.throws(() => expectedSampleColorText('#f5f5f5', 'CMYK'), /Unsupported sample color model/)
})

function colorSamplingFixture({
  hex = '#f5f5f5',
  mismatchLabel,
  wrongClipboard,
} = {}) {
  const state = {
    mode: 'select', model: 'HEX', clipboard: 'previous clipboard', log: [], documentChecks: [],
  }
  const samplePoint = { x: 321, y: 456 }
  const labelText = () => mismatchLabel?.(state.model) ?? expectedSampleColorText(hex, state.model)
  const label = { testId: 'color-sample-label' }
  const canvas = {
    get className() {
      return state.mode === 'eyedropper' ? 'canvas canvas-eyedropper' : 'canvas canvas-select'
    },
  }
  const page = {
    getByTestId(testId) {
      assert.equal(testId, 'color-sample-label')
      return label
    },
    evaluate: async fn => runInNewContext(`(${fn})()`, {
      window: { coreDesktop: { clipboard: { read: async () => ({ status: 'ok', text: state.clipboard }) } } },
    }, { timeout: 1000 }),
  }
  const expect = target => {
    if (target === label) return {
      async toHaveText(expected) {
        const actual = labelText()
        if (actual !== expected) throw new Error(`label expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
        state.log.push(`label:${expected}`)
      },
    }
    if (target === canvas) return {
      async toHaveClass(pattern) {
        if (!pattern.test(canvas.className)) throw new Error(`canvas class ${canvas.className} does not match ${pattern}`)
        state.log.push(`class:${pattern}`)
      },
    }
    throw new Error('Unexpected expect target')
  }
  expect.poll = fn => ({
    async toBe(expected) {
      const actual = await fn()
      if (actual !== expected) throw new Error(`clipboard expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
      state.log.push(`clipboard:${expected}`)
    },
  })
  const key = async value => {
    state.log.push(`key:${value}`)
    if (value === 'i') {
      assert.equal(state.mode, 'select', 'eyedropper activation requires select mode')
      state.mode = 'eyedropper'
    } else if (value === 'Tab') {
      assert.equal(state.mode, 'eyedropper', 'Tab rotation requires the active picker')
      const index = SAMPLE_COLOR_MODELS.indexOf(state.model)
      state.model = SAMPLE_COLOR_MODELS[(index + 1) % SAMPLE_COLOR_MODELS.length]
    } else if (value === 'Escape') {
      assert.equal(state.mode, 'eyedropper', 'Escape cancels the active picker')
      state.mode = 'select'
    } else throw new Error(`Unexpected key ${value}`)
  }
  const mouse = async (operation, point) => {
    assert.deepEqual(point, samplePoint)
    state.log.push(`mouse:${operation}`)
    if (operation === 'move') {
      assert.equal(state.mode, 'eyedropper', 'pointer move requires the active picker')
    } else if (operation === 'click') {
      assert.equal(state.mode, 'eyedropper', 'sampling click requires the active picker')
      state.clipboard = wrongClipboard?.(state.model) ?? labelText()
      state.mode = 'select'
    } else throw new Error(`Unexpected mouse operation ${operation}`)
  }
  const assertDocumentUnchanged = async context => {
    state.documentChecks.push({ ...context, clipboard: state.clipboard, pickerMode: state.mode })
  }
  return { page, expect, key, mouse, canvas, samplePoint, state, assertDocumentUnchanged }
}

test('#5331 unselected sampling verifies visible readouts and clipboard text across all modes', async () => {
  const fixture = colorSamplingFixture()
  const readouts = await verifyUnselectedColorSampling({
    page: fixture.page,
    expect: fixture.expect,
    key: fixture.key,
    mouse: fixture.mouse,
    canvas: fixture.canvas,
    samplePoint: fixture.samplePoint,
    hex: '#f5f5f5',
    assertDocumentUnchanged: fixture.assertDocumentUnchanged,
  })
  assert.deepEqual(readouts, [
    { model: 'HEX', text: '#F5F5F5' },
    { model: 'RGB', text: 'RGB 245 245 245' },
    { model: 'HSL', text: 'HSL 0° 0 96' },
    { model: 'HSB', text: 'HSB 0° 0 96' },
  ])
  assert.deepEqual(fixture.state.documentChecks.map(check => ({
    model: check.model, phase: check.phase, expected: check.expected, clipboard: check.clipboard,
  })), [
    { model: 'HEX', phase: 'copy', expected: '#F5F5F5', clipboard: '#F5F5F5' },
    { model: 'RGB', phase: 'copy', expected: 'RGB 245 245 245', clipboard: 'RGB 245 245 245' },
    { model: 'HSL', phase: 'copy', expected: 'HSL 0° 0 96', clipboard: 'HSL 0° 0 96' },
    { model: 'HSB', phase: 'copy', expected: 'HSB 0° 0 96', clipboard: 'HSB 0° 0 96' },
    { model: 'HEX', phase: 'escape', expected: '#F5F5F5', clipboard: 'HSB 0° 0 96' },
  ])
  assert.equal(fixture.state.documentChecks[4].pickerMode, 'select')
  assert.equal(fixture.state.model, 'HEX')
  assert.equal(fixture.state.log.filter(entry => entry === 'key:i').length, 5)
  assert.equal(fixture.state.log.filter(entry => entry === 'key:Tab').length, 4)
  assert.equal(fixture.state.log.filter(entry => entry === 'key:Escape').length, 1)
  assert.equal(fixture.state.log.filter(entry => entry === 'mouse:click').length, 4)
})

test('#5331 unselected sampling fails closed on stale RGB display text or clipboard format', async () => {
  const staleLabel = colorSamplingFixture({
    mismatchLabel: model => model === 'RGB' ? 'rgb(245, 245, 245)' : undefined,
  })
  await assert.rejects(
    verifyUnselectedColorSampling({
      page: staleLabel.page, expect: staleLabel.expect, key: staleLabel.key, mouse: staleLabel.mouse,
      canvas: staleLabel.canvas, samplePoint: staleLabel.samplePoint, hex: '#f5f5f5',
      assertDocumentUnchanged: staleLabel.assertDocumentUnchanged,
    }),
    /RGB 245 245 245.*rgb\(245, 245, 245\)/,
  )
  assert.equal(staleLabel.state.log.filter(entry => entry === 'mouse:click').length, 1)

  const wrongClipboard = colorSamplingFixture({
    wrongClipboard: model => model === 'HSL' ? 'hsl(0, 0%, 96%)' : undefined,
  })
  await assert.rejects(
    verifyUnselectedColorSampling({
      page: wrongClipboard.page, expect: wrongClipboard.expect, key: wrongClipboard.key, mouse: wrongClipboard.mouse,
      canvas: wrongClipboard.canvas, samplePoint: wrongClipboard.samplePoint, hex: '#f5f5f5',
      assertDocumentUnchanged: wrongClipboard.assertDocumentUnchanged,
    }),
    /clipboard expected "HSL 0° 0 96", got "hsl\(0, 0%, 96%\)"/,
  )
  assert.equal(wrongClipboard.state.documentChecks.length, 2, 'A bad clipboard format must stop before the next mode')

  const fixture = colorSamplingFixture()
  await assert.rejects(
    verifyUnselectedColorSampling({
      page: fixture.page, expect: fixture.expect, key: fixture.key, mouse: null,
      canvas: fixture.canvas, samplePoint: fixture.samplePoint, hex: '#f5f5f5',
      assertDocumentUnchanged: fixture.assertDocumentUnchanged,
    }),
    /requires the mouse helper/,
  )
})

test('#5331 source contracts preserve current readout, clipboard format and all mode checks', async () => {
  const [script, helper, picker, colorField] = await Promise.all([
    readFile(new URL('../scripts/check-local-tools.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../scripts/lib/color-sample-readout.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../../design-client/src/canvas-color-picker.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../design-client/src/color-field.ts', import.meta.url), 'utf8'),
  ])
  assert.match(script, /import \{ verifyUnselectedColorSampling \} from '\.\/lib\/color-sample-readout\.mjs'/)
  assert.equal(script.includes('rgb(245, 245, 245)'), false, 'The stale CSS-style RGB expectation must be gone')
  assert.equal(script.includes('hsl(0, 0%, 96%)'), false, 'The stale CSS-style HSL expectation must be gone')
  assert.equal(script.includes('hsb(0, 0%, 96%)'), false, 'The stale CSS-style HSB expectation must be gone')
  const samplingCall = script.indexOf('verifyUnselectedColorSampling(')
  const checkedCall = script.indexOf("checked('unselected eyedropper copies the sampled value to the real clipboard; Tab cycles HEX/RGB/HSL/HSB without document edits'")
  assert.ok(samplingCall > 0 && checkedCall > samplingCall)
  for (const preserved of [
    'I eyedropper samples the actual published pixel',
    'property eyedropper writes only the requested color through real canvas input',
    'Escape cancels the canvas picker without creating a revision',
    "if(oldClipboard.status==='ok')await page.evaluate(value=>window.coreDesktop.clipboard.write(value)",
  ]) assert.ok(script.includes(preserved), `Missing preserved check: ${preserved}`)
  assert.match(script, /assertDocumentUnchanged:async\s+\(\{model,phase\}\)=>\{[\s\S]*?assert\.deepEqual\(state\.document,noSelection/)
  assert.match(script, /assert\.equal\(state\.revision,samplingBefore\.revision/)
  assert.match(helper, /SAMPLE_COLOR_MODELS = Object\.freeze\(\['HEX', 'RGB', 'HSL', 'HSB'\]\)/)
  assert.match(helper, /await mouse\('move', samplePoint\)/)
  assert.match(helper, /await key\('Tab'\)/)
  assert.match(helper, /await expect\(label\)\.toHaveText\(expected\)/)
  assert.match(helper, /await expect\.poll\(clipboardText\)\.toBe\(expected\)/)
  assert.match(helper, /await key\('Escape'\)/)
  assert.ok(picker.includes("export type SampleColorModel = 'HEX' | 'RGB' | 'HSL' | 'HSB'"))
  assert.ok(picker.includes("export const sampleColorModels: SampleColorModel[] = ['HEX','RGB','HSL','HSB']"))
  assert.ok(picker.includes("return model === 'HEX' ? color.toUpperCase() : eyedropperReadout(color, model)"))
  assert.ok(picker.includes("const text = sampledColorDisplayText(picked, models.get(editor) || 'HEX')"))
  assert.ok(picker.includes('clipboard.write({text})'))
  assert.ok(picker.includes("const label=hover?sampledColorDisplayText(hover.color,model):''"))
  assert.ok(picker.includes('models.set(editor,next);setModel(next)'))
  assert.ok((picker.match(/sampledColorDisplayText\(/g) || []).length >= 3,
    'Readout and unselected clipboard copy must share sampledColorDisplayText')
  assert.ok(colorField.includes("if (notation === 'RGB') return `RGB ${rgb.map(value => Math.round(value)).join(' ')}`"))
  assert.ok(colorField.includes("return `HSL ${Math.round(hsl.h)}° ${Math.round(hsl.s * 100)} ${Math.round(hsl.l * 100)}`"))
  assert.ok(colorField.includes("return `HSB ${Math.round(hsb.h)}° ${Math.round(hsb.s * 100)} ${Math.round(hsb.b * 100)}`"))
})
