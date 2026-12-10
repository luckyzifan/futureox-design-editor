// Issue #1949. Linux CPU Electron only: Sketch Control+2 keeps the canvas
// mounted, mode switches do not stick on the components view, and duplicating
// the open dirty document from Home keeps the unsaved name.
// WebGPU / Metal acceptance is not run here.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 15000 })

const scratch = await createTestScratch('switch-retention-')
const shots = path.join(scratch.root, 'shots')
await mkdir(shots)
let app
let failure
const errors = []
try {
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
    env: scratch.environment(),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
  const argv = await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--desktop-gui-test'), 'GUI test launch flag')
  assert.ok(argv.includes('--core-cpu-only'), 'CPU-only launch flag')
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'sketch')
  const mark = async () => page.evaluate(() => {
    const node = document.querySelector('[data-testid="canvas"]')
    if (!node) return null
    if (!node.dataset.retentionMark) node.dataset.retentionMark = 'canvas-retained'
    const box = node.getBoundingClientRect()
    return {
      mark: node.dataset.retentionMark,
      connected: node.isConnected,
      hidden: box.width === 0 && box.height === 0,
      assets: document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets') === true,
    }
  })
  const before = await mark()
  assert.equal(before?.connected, true)
  assert.equal(before?.assets, false)
  assert.equal(before?.hidden, false)
  await canvas.focus()
  await page.keyboard.press('Control+2')
  await expect(page.locator('.sketch-components-view')).toBeVisible()
  const during = await mark()
  assert.equal(during?.mark, before.mark, 'canvas element survives Components view')
  assert.equal(during?.connected, true)
  assert.equal(during?.assets, true)
  assert.equal(during?.hidden, true, 'components view hides the mounted canvas')
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Figma', exact: true }).click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma')
  await expect(canvas).toBeVisible()
  const figma = await mark()
  assert.equal(figma?.mark, before.mark)
  assert.equal(figma?.assets, false)
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'sketch')
  await expect(page.locator('.sketch-components-view')).toHaveCount(0)
  await expect(canvas).toBeVisible()
  const returned = await mark()
  assert.equal(returned?.mark, before.mark, 'returning to Sketch does not dump back into Components')
  assert.equal(returned?.assets, false)

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Figma', exact: true }).click()
  const name = page.getByRole('textbox', { name: '文档名称' })
  await expect(name).toBeVisible()
  await name.fill('Retention base')
  await page.keyboard.press('Control+s')
  await page.getByRole('button', { name: '文件菜单' }).click()
  await page.getByRole('button', { name: '本机首页' }).click()
  const entries = page.locator('.local-home-entry')
  await expect.poll(async () => {
    await page.getByRole('button', { name: '刷新' }).click()
    return entries.count()
  }, { timeout: 20000 }).toBeGreaterThan(0)
  await page.getByRole('button', { name: /继续编辑/ }).click()
  await expect(canvas).toBeVisible({ timeout: 90000 })
  const edited = 'Retention edit'
  await page.getByRole('textbox', { name: '文档名称' }).fill(edited)
  await page.getByRole('button', { name: '文件菜单' }).click()
  await page.getByRole('button', { name: '本机首页' }).click()
  await expect(entries.first()).toBeVisible()
  await entries.first().getByRole('button', { name: /文档操作/ }).click()
  await page.getByRole('menuitem', { name: '创建副本' }).click()
  const copy = page.locator('.local-home-entry').filter({ hasText: `${edited} 副本` })
  await expect(copy).toBeVisible({ timeout: 20000 })
  await copy.locator('.local-home-file').click()
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.getByRole('textbox', { name: '文档名称' })).toHaveValue(`${edited} 副本`)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    canvasSurvivedComponents: during.mark === before.mark && during.connected && during.hidden,
    stickyReset: returned.assets === false && returned.mark === before.mark,
    duplicateKeptEdit: true,
    cpuOnly: true,
    webgpuAcceptance: 'NOT_RUN',
  }))
} catch (error) {
  failure = error
  console.error(error)
} finally {
  try { app?.process()?.kill('SIGKILL') } catch { /* already closed */ }
  await closeTestElectron(scratch, app, undefined, { closeTimeoutMs: 3000, priorError: failure }).catch(() => {})
}
if (failure) throw failure
