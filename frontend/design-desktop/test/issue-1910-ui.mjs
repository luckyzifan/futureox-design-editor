// Electron window checks for issue 1910, with explicit hardware WebGPU coverage.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '../..')
const requireClient = createRequire(path.join(repoRoot, 'frontend/design-client/package.json'))
const requireDesktop = createRequire(path.join(desktopDir, 'package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const electronBinary = requireDesktop('electron')

const useWebGpu = process.argv.includes('--webgpu')
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
await assertCurrentDesktopBuild(desktopDir)

const scratch = await createTestScratch('issue-1910-')
let app
try {
  const args = [desktopDir, '--desktop-gui-test', ...(process.platform === 'linux' ? ['--force-device-scale-factor=1'] : [])]
  if (!useWebGpu) args.push('--core-cpu-only')
  app = await _electron.launch({
    executablePath: electronBinary,
    args,
    cwd: desktopDir,
    env: { ...cleanEnv, TMPDIR: scratch.root, FUTUREOX_TEST_RUN_DIR: scratch.root },
    chromiumSandbox: true,
    timeout: 60_000,
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  let pageError = false
  page.on('pageerror', () => { pageError = true })
  assert.ok(await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setContentSize(1440, 940)
    window.showInactive()
    window.webContents.setBackgroundThrottling(false)
    return window.isVisible()
  }))
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 30_000 })
  const home = page.locator('.local-home')
  if (await home.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: /继续编辑|新建设计|New/ }).first().click()
    await expect(home).toHaveCount(0, { timeout: 20_000 })
  }
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible()
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 30_000 })
  await canvas.focus()
  await page.keyboard.press('r')
  await expect(page.getByRole('button', { name: '矩形', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const box = await canvas.boundingBox()
  assert.ok(box && box.width > 80 && box.height > 80, JSON.stringify(box))
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const layer = page.locator('[data-testid^="layer-"]').first()
  await expect(layer).toBeVisible({ timeout: 15_000 })
  await layer.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: '图层列表右键菜单' })
  await expect(menu).toBeVisible()
  for (const label of ['删除', '剪切', '创建副本', '折叠图层']) {
    await expect(menu.getByRole('menuitem', { name: label })).toBeVisible()
  }
  await expect(menu.getByRole('menuitem', { name: '水平翻转' })).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: '变换' })).toBeVisible()
  const deleteBox = await menu.getByRole('menuitem', { name: '删除' }).boundingBox()
  const menuBox = await menu.boundingBox()
  assert.ok(deleteBox && menuBox)
  assert.ok(menuBox.height < 760, `layer menu still fills the window: ${menuBox.height}`)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await canvas.focus()
  await page.keyboard.press('t')
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.36)
  await page.keyboard.type('replace token')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '搜索图层', exact: true }).click()
  const find = page.locator('.layer-find input').first()
  await expect(find).toBeFocused()
  const ring = await page.evaluate(() => {
    const input = document.querySelector('.layer-find .layer-search input')
    const icon = document.querySelector('.layer-find .layer-search svg')
    if (!(input instanceof HTMLInputElement) || !(icon instanceof SVGElement)) return null
    const style = getComputedStyle(input)
    const inputBox = input.getBoundingClientRect()
    const iconBox = icon.getBoundingClientRect()
    return {
      outlineStyle: style.outlineStyle,
      inputLeft: inputBox.left,
      iconRight: iconBox.right,
    }
  })
  assert.ok(ring)
  assert.equal(ring.outlineStyle, 'none')
  assert.ok(ring.inputLeft >= ring.iconRight - 0.5, `focus box cuts the icon: ${ring.inputLeft} < ${ring.iconRight}`)
  await page.locator('.layer-find [data-find-mode="replace"]').click()
  const replacement = page.getByLabel('替换为')
  const replaceAll = page.locator('[data-find-action="replace-all"]')
  await find.fill('replace token')
  await expect(page.locator('.layer-find').getByRole('option').first()).toBeVisible()
  await replacement.fill('updated label')
  await replaceAll.click()
  await find.fill('updated label')
  await expect(page.locator('.layer-find').getByRole('option').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.layer-find')).toHaveCount(0)

  await page.getByTitle('本地设计变量').click()
  const variables = page.locator('#variables-workspace')
  await expect(variables).toHaveAttribute('data-floating', 'true')
  await expect(page.locator('.canvas-workspace')).not.toHaveAttribute('inert', '')
  const frames = await page.evaluate(() => {
    const dialog = document.querySelector('#variables-workspace')?.getBoundingClientRect()
    const surface = document.querySelector('[data-testid="canvas"]')?.getBoundingClientRect()
    return {
      dialog: dialog && { width: dialog.width, height: dialog.height, top: dialog.top },
      canvas: surface && { width: surface.width, height: surface.height },
      hidden: document.querySelector('.editor-workspace')?.hasAttribute('data-variables-active') === true,
    }
  })
  assert.equal(frames.hidden, false)
  assert.ok(frames.dialog && frames.canvas)
  assert.ok(frames.dialog.height < 700, `variables window is still a full takeover: ${frames.dialog.height}`)
  assert.ok(frames.canvas.width > 200 && frames.canvas.height > 200)
  const handle = variables.locator('[data-variables-drag] strong')
  const start = await handle.boundingBox()
  assert.ok(start)
  const before = await variables.boundingBox()
  assert.ok(before)
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(start.x + start.width / 2 + 90, start.y + start.height / 2 + 50, { steps: 8 })
  await page.mouse.up()
  const after = await variables.boundingBox()
  assert.ok(after)
  assert.ok(Math.abs(after.x - before.x) > 20 || Math.abs(after.y - before.y) > 20, 'variables window did not move')
  await page.keyboard.press('Escape')
  await expect(variables).toHaveCount(0)
  await expect(canvas).toBeVisible()
  await page.getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'sketch')
  await layer.click({ button: 'right' })
  const sketchMenu = page.getByRole('menu').first()
  const layerId = await layer.getAttribute('data-testid')
  assert.ok(layerId)
  const selectedLayer = page.getByTestId(layerId)
  await sketchMenu.getByRole('menuitem', { name: '删除' }).click()
  await expect(selectedLayer).toHaveCount(0)
  await canvas.focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await expect(selectedLayer).toBeVisible()
  assert.equal(pageError, false)
  const cpu = await page.evaluate(() => window.coreDesktop?.renderPolicy?.cpuOnly === true)
  assert.equal(cpu, !useWebGpu)
  if (useWebGpu) {
    const hardware = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter()
      return adapter && (adapter.info.isFallbackAdapter ?? adapter.isFallbackAdapter) === false
    })
    assert.equal(hardware, true)
    await expect(page.locator('.kernel-presentation[data-presentation-ready="true"][data-presentation-backend="gpu"]').first()).toBeVisible()
  }
  console.log(`issue 1910 ${useWebGpu ? 'WebGPU' : 'CPU'} Electron window: delete and undo, find and replace, floating variables`)
} finally {
  await closeTestElectron(scratch, app, app?.process(), { closeTimeoutMs: 2500 })
}
