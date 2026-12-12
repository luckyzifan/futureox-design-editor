// CPU Electron window measurement for continuous-zoom schedule holds.
// node test/measure-navigation-schedule.mjs
// Requires frontend/design-desktop/dist from scripts/build.mjs and DISPLAY.
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
await assertCurrentDesktopBuild(desktop)
const require = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron } = require('@playwright/test')
const electron = createRequire(path.join(desktop, 'package.json'))('electron')
const fixture = path.join(desktop, 'test/desktop-review/sibling-scene.fd')
const profile = await mkdtemp(path.join(tmpdir(), 'zoom-schedule-'))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
const app = await _electron.launch({
  executablePath: electron,
  args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
  cwd: desktop,
  env: { ...env, TMPDIR: profile, TEMP: profile, TMP: profile },
  chromiumSandbox: true,
  timeout: 60000,
})
const page = await app.firstWindow({ timeout: 45000 })
const errors = []
const logs = []
page.on('pageerror', error => { if (errors.length < 8) errors.push(String(error).slice(0, 240)) })
try {
  await page.waitForURL(/^design-app:/, { timeout: 30000 })
  await page.locator('.app-shell').waitFor({ state: 'attached', timeout: 45000 })
  await page.waitForFunction(() => document.querySelector('.app-shell')?.getAttribute('data-desktop-ready') === 'true', null, { timeout: 45000 })
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(fixture)
  page.on('console', message => {
    if (message.type() === 'error' && logs.length < 8) logs.push(message.text().slice(0, 180))
  })
  const surface = page.locator('.kernel-reference, .kernel-tiles')
  await surface.first().waitFor({ state: 'attached', timeout: 20000 })
  await page.waitForFunction(() => {
    const node = document.querySelector('.kernel-reference, .kernel-tiles')
    return node?.getAttribute('data-detail-ready') === 'true'
  }, null, { timeout: 60000 })
  const read = () => page.evaluate(() => {
    const node = document.querySelector('.kernel-reference') || document.querySelector('.kernel-tiles')
    return {
      runs: Number(node?.getAttribute('data-navigation-schedule-runs') || 0),
      holds: Number(node?.getAttribute('data-navigation-schedule-holds') || 0),
      zoom: Number(node?.getAttribute('data-camera-zoom') || node?.getAttribute('data-requested-camera-zoom') || 0),
      active: node?.getAttribute('data-navigation-zoom-active') || '',
      detailReady: node?.getAttribute('data-detail-ready') || '',
      renderer: document.querySelector('.kernel-surface[data-frame-visible="true"]')?.getAttribute('data-renderer') || '',
      surface: node?.className || '',
    }
  })
  const before = await read()
  const canvas = page.locator('[data-testid="canvas"]')
  const box = await canvas.boundingBox()
  if (!box) throw Error('canvas bounds missing')
  await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } })
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.down('Control')
  const started = Date.now()
  for (let step = 0; step < 24; step++) await page.mouse.wheel(0, -80)
  await page.keyboard.up('Control')
  const burstMs = Date.now() - started
  const during = await read()
  const settleStarted = Date.now()
  await page.waitForFunction(() => {
    const node = document.querySelector('.kernel-reference, .kernel-tiles')
    return node?.getAttribute('data-navigation-zoom-active') === 'false'
  }, null, { timeout: 10000 }).catch(() => {})
  await page.waitForFunction(() => {
    const node = document.querySelector('.kernel-reference, .kernel-tiles')
    return node?.getAttribute('data-detail-ready') === 'true'
  }, null, { timeout: 20000 }).catch(() => {})
  const after = await read()
  const result = {
    argv: ['--desktop-gui-test', '--core-cpu-only'],
    fixture: 'sibling-scene.fd',
    burstMs,
    settleMs: Date.now() - settleStarted,
    before, during, after,
    deltaRuns: during.runs - before.runs,
    deltaHolds: during.holds - before.holds,
    errors,
    logs,
  }
  console.log(JSON.stringify(result, null, 2))
  if (errors.length) process.exitCode = 1
  if (!(result.deltaHolds > 0) || !(result.deltaRuns < result.deltaHolds)) process.exitCode = 1
} finally {
  await app.close().catch(() => {})
  await rm(profile, { recursive: true, force: true }).catch(() => {})
}
