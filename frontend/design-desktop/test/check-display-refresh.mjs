// Run after a current desktop build on a real display.
// node frontend/design-desktop/test/check-display-refresh.mjs --expect-hz=120
// node frontend/design-desktop/test/check-display-refresh.mjs --expect-hz=119.88
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { selectDisplayFrequencyHz } from '../src/display-policy.mjs'
import { dismissImportNotice } from './desktop-review/gestures.mjs'
import { certifiedPixels, importLocal, openBuild, withReviewWindow } from './desktop-review/window.mjs'

const { values: { 'expect-hz': expectation } } = parseArgs({ options: { 'expect-hz': { type: 'string' } } })
const expected = expectation === undefined ? undefined : Number(expectation)
if (expectation !== undefined) {
  assert.match(expectation, /^[1-9][0-9]{0,3}(?:\.[0-9]{1,3})?$/)
  assert.ok(expected >= 1 && expected <= 1000, 'Expected a decimal number from 1 to 1000 Hz with at most 3 decimal places')
}
const root = fileURLToPath(new URL('../../../', import.meta.url))
const build = await openBuild(root)
const lifecycle = {}
const result = await withReviewWindow(build, { timeoutMs: 60_000 }, async session => {
  const { app, page, expect } = session
  const reported = await app.evaluate(({ BrowserWindow, screen }) =>
    screen.getDisplayMatching(BrowserWindow.getAllWindows()[0].getBounds()).displayFrequency)
  const admitted = selectDisplayFrequencyHz({ displayFrequency: reported })
  if (expected !== undefined) assert.equal(admitted, expected, 'Display did not report the expected refresh rate')
  const readPreload = () => page.evaluate(() => window.coreDesktop.displayFrequencyHz ?? null)
  await expect.poll(readPreload).toBe(admitted ?? null)
  const preloadHz = await readPreload()

  const fixture = path.join(build.desktop, 'test/desktop-review/sibling-scene.fd')
  const { canvas } = await importLocal(session, fixture, 'display-refresh.fd')
  await dismissImportNotice(page)
  await canvas.focus()
  await page.keyboard.press('Shift+1')
  const exact = await certifiedPixels(canvas, page)
  assert.equal(await page.locator('[data-frame-hud]').count(), 0, 'Diagnostics must be off at launch')
  return { reportedHz: reported, preloadHz, exact }
}, lifecycle)
console.log(JSON.stringify({ electron: build.electronVersion, profile: build.manifest.profile, ...result, lifecycle }, null, 2))
