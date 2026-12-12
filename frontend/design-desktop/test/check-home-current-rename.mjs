import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 30000 })
const fixture = JSON.parse(await readFile(new URL('./desktop-review/native-assets.fd', import.meta.url), 'utf8'))

async function verify(layout) {
  const scratch = await createTestScratch(`home-rename-${layout}-`)
  const errors = []
  let app, failure
  try {
    app = await _electron.launch({
      executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
      cwd: desktop, args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
      env: scratch.environment(), chromiumSandbox: true, timeout: 60000,
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(30000)
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1440, 900)
      win.webContents.setBackgroundThrottling(false)
      win.showInactive()
    })
    await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
    if (layout === 'sketch') await page.locator('.local-home').getByRole('button', { name: 'Sketch', exact: true }).click()
    const original = 'Home current'
    await page.evaluate(async ({ fixture, original }) => {
      const saved = await window.coreDesktop.workspace.commit({
        documentJson: JSON.stringify({ ...fixture, id: crypto.randomUUID(), name: original }),
        expectedRevision: null, mutationId: crypto.randomUUID(),
      })
      if (saved.status !== 'ok') throw Error('HOME_FIXTURE_COMMIT_FAILED')
    }, { fixture, original })
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(page.locator('.local-home-file').filter({ hasText: original })).toBeVisible()
    await page.locator('.local-home-file').filter({ hasText: original }).click()
    await expect(page.getByTestId('canvas')).toBeVisible({ timeout: 90000 })
    if (layout === 'sketch') await page.locator('details.workspace-actions > summary').click()
    const title = page.getByRole('textbox', { name: '文档名称' })
    await expect(title).toHaveValue(original)
    await title.fill('Home current dirty')
    await title.press('Enter')
    await expect(title).toHaveValue('Home current dirty')
    const enterHome = async () => {
      await page.getByRole('button', { name: '文件菜单', exact: true }).click()
      await page.getByRole('button', { name: '本机首页', exact: true }).click()
      await expect(page.locator('.local-home')).toBeVisible()
    }
    const entry = name => page.locator('.local-home-entry').filter({ hasText: name })
    const rename = page.getByRole('menuitem', { name: '重命名', exact: true })
    await enterHome()
    const current = page.locator('.local-home-entry').filter({ has: page.locator('strong').filter({ hasText: /^Home current(?: dirty)?$/ }) })
    await expect(current).toBeVisible()
    const trigger = current.locator('.local-home-entry-menu')
    await trigger.click()
    await expect(rename).toBeDisabled()
    await expect(rename).toHaveAttribute('title', '当前打开的设计请用编辑器标题重命名')
    await expect(page.locator('.local-home-rename')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await current.locator('.local-home-file').click({ button: 'right' })
    await expect(rename).toBeDisabled()
    await expect(page.locator('.local-home-rename')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await trigger.click()
    await page.getByRole('menuitem', { name: '创建副本', exact: true }).click()
    const copyName = 'Home current dirty 副本'
    const copy = entry(copyName)
    await expect(copy).toBeVisible()
    await copy.locator('.local-home-entry-menu').click()
    await expect(rename).toBeEnabled()
    await rename.click()
    const input = page.locator('.local-home-rename')
    await expect(input).toBeFocused()
    const renamed = 'Renamed independent copy'
    await input.fill(renamed)
    await input.press('Enter')
    const renamedEntry = entry(renamed)
    await expect(renamedEntry).toBeVisible()
    await page.getByRole('button', { name: '名称', exact: true }).click()
    await page.getByRole('textbox', { name: '搜索最近设计' }).fill(renamed)
    await expect(page.locator('.local-home-file')).toHaveCount(1)
    await renamedEntry.locator('.local-home-file').click()
    await expect(page.getByTestId('canvas')).toBeVisible({ timeout: 90000 })
    await expect(page.getByRole('tab', { name: renamed, exact: true })).toHaveAttribute('aria-selected', 'true')
    await enterHome()
    const nowCurrent = entry(renamed)
    const nowCurrentTrigger = nowCurrent.locator('.local-home-entry-menu')
    await nowCurrentTrigger.click()
    await expect(rename).toBeDisabled()
    await expect(page.locator('.local-home-rename')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(nowCurrentTrigger).toBeFocused()
    await page.getByRole('textbox', { name: '搜索最近设计' }).fill('')
    const former = current
    await former.locator('.local-home-entry-menu').click()
    await expect(rename).toBeEnabled()
    await page.keyboard.press('Escape')
    assert.deepEqual(errors, [])
    console.log(`PASS ${layout} current rename disabled, non-current rename/open, current switch, right-click, corner and focus return`)
  } catch (error) {
    failure = error
    throw error
  } finally {
    await closeTestElectron(scratch, app, undefined, { priorError: failure })
  }
}

for (const layout of ['figma', 'sketch']) await verify(layout)
