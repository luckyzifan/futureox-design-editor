// Linux CPU Electron check for issue #1916: Sketch components view, search focus,
// export thumbnail, and 8/16-bit depth. Mac/Metal is not required.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const { _electron, expect: assertions } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const scratch = await createTestScratch('issue-1916-')
let app
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile, { mode: 0o700 })
  app = await _electron.launch({
    executablePath,
    args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
    cwd: desktop,
    env: { ...scratch.environment(), TMPDIR: profile },
    timeout: 60000,
  })
  const host = await app.evaluate(({ app: electronApp }) => ({
    argv: process.argv,
    cpu: electronApp.commandLine.hasSwitch('disable-gpu'),
  }))
  assert.ok(host.argv.includes('--desktop-gui-test'))
  assert.ok(host.argv.includes('--core-cpu-only'))
  assert.equal(host.cpu, true)
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 940))
  await page.getByTestId('home-new-design').click({ timeout: 90000 })
  const shell = page.locator('.editor-shell')
  await expect(shell).toBeVisible({ timeout: 90000 })
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(shell).toHaveAttribute('data-ui-mode', 'sketch')
  const canvas = shell.getByTestId('canvas')
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 60000 })
  const box = await canvas.boundingBox()
  await canvas.focus()
  await page.keyboard.press('r')
  await page.mouse.move(box.x + 180, box.y + 160)
  await page.mouse.down()
  await page.mouse.move(box.x + 280, box.y + 230, { steps: 6 })
  await page.mouse.up()
  const tree = shell.getByRole('tree')
  const selected = tree.locator('[data-layer-id][aria-selected=true]')
  await expect(selected).toHaveCount(1)
  const componentName = (await selected.locator('.layer-name').innerText()).trim()
  await canvas.focus()
  await page.keyboard.press('Control+Alt+K')
  const create = page.getByRole('dialog', { name: '创建组件' })
  await expect(create).toBeVisible()
  await create.getByRole('button', { name: '创建', exact: true }).click()
  await expect(create).toHaveCount(0)
  await canvas.focus()
  await page.keyboard.press('Control+2')
  const assets = shell.locator('.sketch-components-view')
  await expect(assets).toBeVisible()
  await expect(assets.locator('.asset-select', { hasText: componentName }).first()).toBeVisible()
  await expect(assets.getByText('此类别暂无本地资源')).toHaveCount(0)
  const search = assets.getByLabel('搜索组件')
  await search.focus()
  const rings = await search.evaluate(input => {
    const field = input.parentElement
    const inputStyle = getComputedStyle(input)
    const fieldStyle = getComputedStyle(field)
    return {
      inputOutline: inputStyle.outlineStyle,
      inputBorder: inputStyle.borderTopWidth,
      fieldBorder: fieldStyle.borderTopColor,
    }
  })
  assert.equal(rings.inputOutline, 'none')
  assert.equal(rings.inputBorder, '0px')
  assert.notEqual(rings.fieldBorder, 'rgba(0, 0, 0, 0)')
  await page.keyboard.press('Control+1')
  await expect(canvas).toBeVisible()
  await shell.locator('.workspace-export').click()
  const dialog = page.getByRole('dialog', { name: '导出图像' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('导出色深')).toHaveValue('8')
  await expect(dialog.locator('[data-export-pixel-size]')).toHaveText(/\d+ × \d+ px/, { timeout: 30000 })
  const preview = dialog.getByRole('img', { name: '导出目标预览' })
  await expect(preview).toBeVisible({ timeout: 30000 })
  const src = await preview.getAttribute('src')
  assert.ok(src?.startsWith('data:image/png'))
  await dialog.getByLabel('导出色深').selectOption('16')
  await expect(dialog.getByLabel('导出色深')).toHaveValue('16')
  assert.deepEqual(errors, [])
  console.log('PASS issue 1916 Linux CPU Electron components view, search ring, export preview and color depth')
} finally {
  await closeTestElectron(scratch, app)
}
