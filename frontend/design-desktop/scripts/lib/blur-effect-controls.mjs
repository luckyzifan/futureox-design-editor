// Current Figma blur panel workflow for packaged Electron checks (#5330).
// Native blur effects are edited in the BlurEffectPanel settings dialog; the
// older inline checkbox path in Inspector.tsx is only for non-native effects.
import assert from 'node:assert/strict'

/**
 * Add a Figma layer blur through the real effects menu, switch the settings
 * dialog to progressive blur and set its end strength. Fails closed if the
 * current panel entry points or states do not appear.
 */
export async function configureProgressiveLayerBlur(page, expect, click, key, {
  endCount,
  type,
  addLabel = '添加效果',
  effectLabel = '图层模糊',
  settingsLabel = '图层模糊 · 设置',
  progressiveLabel = '渐进',
  endStrengthLabel = '终点强度',
} = {}) {
  assert.ok(typeof endCount === 'number' && Number.isFinite(endCount) && endCount >= 0,
    `Progressive blur end strength must be a non-negative number, got ${JSON.stringify(endCount)}`)
  assert.equal(typeof click, 'function', 'Progressive blur setup requires the real click helper')
  assert.equal(typeof key, 'function', 'Progressive blur setup requires the key helper')
  assert.equal(typeof type, 'function', 'Progressive blur setup requires the text-input helper')

  await click(addLabel, page.getByRole('button', { name: addLabel, exact: true }))
  await click('add layer blur effect', page.getByRole('menuitem', { name: effectLabel, exact: true }))
  const trigger = page.getByRole('button', { name: settingsLabel, exact: true })
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const panel = page.getByRole('dialog', { name: settingsLabel, exact: true })
  await expect(panel).toBeVisible()
  const progressive = panel.getByRole('button', { name: progressiveLabel, exact: true })
  await expect(progressive).toBeVisible()
  await click('enable progressive blur', progressive)
  await expect(progressive).toHaveAttribute('aria-pressed', 'true')
  const endStrength = panel.getByLabel(endStrengthLabel, { exact: true })
  await expect(endStrength).toBeVisible()
  await click('gradient end strength', endStrength)
  await key('Meta+A')
  await type(String(endCount))
  await key('Enter')
  return { trigger, panel, progressive, endStrength }
}
