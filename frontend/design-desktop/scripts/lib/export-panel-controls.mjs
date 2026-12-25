import assert from 'node:assert/strict'

/**
 * Explicitly switch the editor shell to the requested UI layout ('figma' | 'sketch')
 * and verify the active layout attribute so export checks never fail due to
 * drifting default layouts (#5048).
 */
export async function ensureEditorLayout(page, expect, mode) {
  assert.ok(mode === 'figma' || mode === 'sketch', `Unsupported UI mode: ${mode}`)
  const label = mode === 'sketch' ? 'Sketch' : 'Figma'
  const button = page.locator('.ui-mode-switch').getByRole('button', { name: label, exact: true })
  if (await button.isVisible().catch(() => false)) await button.click()
  await expect(page.locator(`.editor-shell[data-ui-mode="${mode}"]`)).toBeVisible({ timeout: 20000 })
}

/**
 * Select a value from NodeExportPanel's export format control.
 * Supports both the current custom MenuSelect button (`aria-haspopup="listbox"`,
 * `data-value`) and a legacy native `<select>` without failing with
 * `Element is not a <select> element` (#5048).
 */
export async function selectNodeExportFormat(page, panel, expect, value, label = '导出格式 1') {
  const control = panel.getByLabel(label, { exact: true })
  await control.waitFor({ state: 'visible', timeout: 15000 })
  const info = await control.evaluate(el => ({
    tag: el.tagName.toLowerCase(),
    hasPopup: el.getAttribute('aria-haspopup'),
    value: el.getAttribute('data-value'),
  }))
  if (info.tag === 'select') {
    await control.selectOption(value)
    return
  }
  assert.equal(
    info.hasPopup,
    'listbox',
    `Export UI control "${label}" is neither a <select> nor a listbox trigger (tag=${info.tag})`,
  )
  if (info.value !== value) {
    await control.click()
    const listbox = page.getByRole('listbox', { name: label, exact: true })
    await listbox.waitFor({ state: 'visible', timeout: 10000 })
    const option = listbox.locator(`[role="option"][data-value="${value}"]`)
    await option.waitFor({ state: 'visible', timeout: 10000 })
    await option.click()
  }
  await expect(control).toHaveAttribute('data-value', value, { timeout: 10000 })
}

const FIGMA_LIVE_PREVIEW_MAX_EDGE = 240

function assertPreviewSize(mode, actual, expectedWidth, expectedHeight) {
  assert.ok(
    Array.isArray(actual) && actual.length === 2 && actual.every(value => Number.isInteger(value) && value > 0),
    `${mode} layer preview must report positive integer pixel dimensions, got ${JSON.stringify(actual)}`,
  )
  if (mode === 'figma' && Math.max(expectedWidth, expectedHeight) > FIGMA_LIVE_PREVIEW_MAX_EDGE) {
    // Figma's live thumbnail is fitted to 240px while its caption carries the
    // true output size. Verify the fitted pixels keep the output aspect ratio.
    assert.ok(
      Math.max(...actual) <= FIGMA_LIVE_PREVIEW_MAX_EDGE,
      `Figma live preview exceeded its ${FIGMA_LIVE_PREVIEW_MAX_EDGE}px fit edge: ${actual.join('x')}`,
    )
    const scale = actual[0] / expectedWidth
    assert.ok(
      Math.abs(actual[1] - expectedHeight * scale) <= 1,
      `Figma live preview ${actual.join('x')} does not preserve output aspect ${expectedWidth}x${expectedHeight}`,
    )
    return
  }
  assert.deepEqual(
    actual,
    [expectedWidth, expectedHeight],
    `${mode} layer preview pixels must match the expected output dimensions ${expectedWidth}x${expectedHeight}`,
  )
}

async function readPreviewPixels(image, expect, timeout) {
  await expect(image).toBeVisible({ timeout })
  return await image.evaluate(async img => {
    if (img.complete) {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) return [img.naturalWidth, img.naturalHeight]
      throw new Error('Export preview image failed to load')
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Export preview image did not load')), 10000)
      img.addEventListener('load', () => { clearTimeout(timer); resolve() }, { once: true })
      img.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Export preview image failed to load')) }, { once: true })
    })
    if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) throw new Error('Export preview image has no intrinsic size')
    return [img.naturalWidth, img.naturalHeight]
  })
}

/**
 * Verify NodeExportPanel's layer preview for the active UI layout (#5312).
 * Figma exposes a collapsible live preview whose caption reports output pixels
 * (while the thumbnail itself may be fitted); Sketch exposes the explicit
 * "Preview and export this layer" action and a numbered layer preview result.
 * Fail closed when the layout attribute is missing/unknown or the layout-specific
 * entry never appears; callers must not fall back to a button that only exists in Sketch.
 */
export async function verifyNodeExportPreview(panel, expect, {
  click,
  expectedSize,
  entryTimeout = 15000,
  timeout = 30000,
} = {}) {
  const width = expectedSize?.width
  const height = expectedSize?.height
  assert.ok(
    Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0,
    `Expected layer preview dimensions must be positive integers, got ${JSON.stringify(expectedSize)}`,
  )
  assert.equal(typeof click, 'function', 'Layer preview verification requires the caller click helper')
  const mode = await panel.getAttribute('data-ui-mode')
  assert.ok(
    mode === 'figma' || mode === 'sketch',
    `NodeExportPanel layout must be "figma" or "sketch", got ${JSON.stringify(mode ?? null)}`,
  )
  if (mode === 'figma') {
    const details = panel.locator('details.node-export-live-preview')
    const summary = details.locator('summary')
    await summary.waitFor({ state: 'visible', timeout: entryTimeout })
    if (!(await details.evaluate(el => el.hasAttribute('open')))) {
      await click('open Figma layer live preview', summary)
    }
    const image = details.locator('[data-testid="node-export-live-preview-img"]')
    const previewSize = await readPreviewPixels(image, expect, timeout)
    const caption = details.locator('.node-export-live-preview-box > span.muted')
    await caption.waitFor({ state: 'visible', timeout })
    const captionText = (await caption.textContent() ?? '').trim()
    assert.equal(
      captionText,
      `${width} × ${height}`,
      `Figma live preview caption must report the actual output dimensions ${width} × ${height}`,
    )
    assertPreviewSize(mode, previewSize, width, height)
    return {
      layout: mode,
      previewSize,
      outputSize: [width, height],
      caption: captionText,
    }
  }
  const generate = panel.getByRole('button', { name: '预览并导出此图层', exact: true })
  await generate.waitFor({ state: 'visible', timeout: entryTimeout })
  await click('generate Sketch layer preview', generate)
  const image = panel.getByAltText('图层导出预览 1', { exact: true })
  const previewSize = await readPreviewPixels(image, expect, timeout)
  assertPreviewSize(mode, previewSize, width, height)
  return {
    layout: mode,
    previewSize,
    outputSize: [width, height],
  }
}
