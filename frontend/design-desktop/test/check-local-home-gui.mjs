// Issue #1897. Real Electron window, CPU renderer, isolated profile.
// Proves LocalHome sections, a blank public starter template, a first-artboard
// thumbnail, cursor-positioned actions, starring, folders, and file-manager reveal.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const requireClient = createRequire(path.join(desktopDir, '../design-client/package.json'))
const requireDesktop = createRequire(path.join(desktopDir, 'package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const electronBinary = requireDesktop('electron')
await assertCurrentDesktopBuild(desktopDir, { expectedProfile: 'debug' })
const profile = await realpath(await mkdtemp(path.join(tmpdir(), 'futureox-local-home-')))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
const errors = []
const logs = []
let app
let code = 0
try {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [desktopDir, '--desktop-gui-test', '--core-cpu-only', ...(process.platform === 'linux' ? ['--force-device-scale-factor=1'] : [])],
    cwd: desktopDir,
    env: { ...env, TMPDIR: profile, TEMP: profile, TMP: profile },
    chromiumSandbox: true,
    timeout: 60_000,
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', message => { if (message.type() === 'warning' || message.type() === 'error') logs.push(`${message.type()}: ${message.text()}`) })
  await page.setViewportSize({ width: 1440, height: 940 })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 45_000 })
  const home = page.locator('.local-home')
  await expect(home).toBeVisible({ timeout: 20_000 })
  for (const section of ['recent', 'drafts', 'starred', 'projects', 'templates', 'libraries', 'trash'])
    await expect(page.locator(`[data-home-section="${section}"]`)).toBeVisible()
  await page.locator('[data-home-section="templates"]').click()
  await page.locator('[data-home-template="ios"]').click()
  await expect(home).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByTestId('canvas')).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => page.evaluate(async () => {
    const list = await window.coreDesktop.workspace.list()
    return list.status === 'ok' && list.documents.some(document => document.name === 'iOS' && !document.deleted)
  }), { timeout: 30_000 }).toBe(true)
  await page.getByRole('button', { name: '文件菜单' }).click()
  await page.getByRole('button', { name: '本机首页' }).click()
  await expect(home).toBeVisible({ timeout: 20_000 })
  const card = page.locator('.local-home-entry', { hasText: 'iOS' })
  await expect(card).toBeVisible()
  const thumb = card.locator('.local-home-thumb')
  await expect(thumb).toBeVisible({ timeout: 60_000 })
  const pixels = await thumb.evaluate(image => {
    const node = /** @type {HTMLImageElement} */ (image)
    const canvas = document.createElement('canvas')
    canvas.width = node.naturalWidth
    canvas.height = node.naturalHeight
    const context = canvas.getContext('2d')
    context.drawImage(node, 0, 0)
    const center = context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
    return { width: canvas.width, height: canvas.height, center: [...center] }
  })
  assert.ok(pixels.height > pixels.width, `iOS artboard preview should be portrait, got ${pixels.width}x${pixels.height}`)
  assert.ok(pixels.center[3] > 0, 'artboard preview should have visible pixels')
  const box = await card.boundingBox()
  await card.click({ button: 'right', position: { x: 40, y: 80 } })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const menuBox = await menu.boundingBox()
  assert.ok(Math.abs(menuBox.x - (box.x + 40)) < 80 && Math.abs(menuBox.y - (box.y + 80)) < 80, 'context menu should open at the pointer')
  await menu.getByRole('menuitem', { name: '在文件管理器中显示' }).click()
  await expect(page.getByRole('status')).toContainText('文件管理器', { timeout: 10_000 })
  const status = await page.getByRole('status').innerText()
  assert.equal(status.includes('/'), false)
  await page.locator('[data-home-section="projects"]').click()
  await page.getByRole('button', { name: '新建文件夹' }).click()
  await page.getByLabel('文件夹名称').fill('Client')
  await page.getByLabel('文件夹名称').press('Enter')
  await page.locator('[data-home-section="recent"]').click()
  await card.locator('.local-home-entry-menu').click()
  await page.getByRole('menuitem', { name: '添加星标' }).click()
  await page.locator('[data-home-section="starred"]').click()
  await expect(page.locator('.local-home-entry', { hasText: 'iOS' })).toBeVisible()
  await page.locator('[aria-label="文件格式"]').selectOption('sketch')
  await expect(page.locator('.local-home-entry')).toHaveCount(0)
  await page.locator('[aria-label="文件格式"]').selectOption('fd')
  await expect(page.locator('.local-home-entry', { hasText: 'iOS' })).toBeVisible()
  assert.deepEqual(errors, [])
  console.log('PASS local home CPU electron window')
} catch (error) {
  code = 1
  console.log('PAGE_ERRORS', errors)
  console.log('CONSOLE', logs.slice(-30))
  console.error(error)
} finally {
  const closing = app?.close()
  try { app?.process()?.kill('SIGKILL') } catch { /* already gone */ }
  await Promise.race([closing ?? Promise.resolve(), new Promise(resolve => setTimeout(resolve, 1000))]).catch(() => {})
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
