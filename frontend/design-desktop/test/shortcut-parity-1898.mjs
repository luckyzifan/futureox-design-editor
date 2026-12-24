// Linux Electron window for issue 1898. CPU renderer only.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const execFileAsync = promisify(execFile)

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
await assertCurrentDesktopBuild(desktop)
const client = path.resolve(desktop, '../design-client')
const requireClient = createRequire(path.join(client, 'package.json'))
const requireDesktop = createRequire(path.join(desktop, 'package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const electron = requireDesktop('electron')
const profile = await realpath(await mkdtemp(path.join(tmpdir(), 'shortcut-1898-')))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))

const app = await _electron.launch({
  executablePath: electron,
  args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
  cwd: desktop,
  env: { ...env, TMPDIR: profile },
  chromiumSandbox: true,
  timeout: 60_000,
})
const page = await app.firstWindow({ timeout: 30_000 })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(String(error)))
page.on('console', message => { if (message.type() === 'error') console.log('PAGE', message.text()) })
const step = message => console.log(`STEP ${message}`)
try {
  step('window')
  await page.waitForURL(/^design-app:/, { timeout: 30_000 })
  step('url')
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 90_000 })
  step('ready')
  const cpuOnly = await page.evaluate(() => globalThis.coreDesktop?.renderPolicy?.cpuOnly === true)
  assert.equal(cpuOnly, true)
  const hostArgv = await app.evaluate(() => process.argv)
  assert.ok(hostArgv.includes('--desktop-gui-test'))
  assert.ok(hostArgv.includes('--core-cpu-only'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 940))

  const accelerators = await app.evaluate(({ Menu }) => {
    const found = []
    const visit = items => {
      for (const item of items || []) {
        if (item.label) found.push({ label: item.label, accelerator: item.accelerator || '' })
        if (item.submenu) visit(item.submenu.items)
      }
    }
    visit(Menu.getApplicationMenu().items)
    return found
  })
  const accel = (...labels) => accelerators.find(item => labels.includes(item.label))?.accelerator
  assert.equal(accel('布局网格', 'Layout Grids'), 'Shift+G')
  assert.equal(accel('显示/隐藏界面', 'Show/Hide UI'), 'CmdOrCtrl+\\')
  assert.equal(accel('粘贴并替换', 'Paste to Replace'), 'CmdOrCtrl+Shift+R')
  assert.equal(accel('轮廓化描边', 'Outline Stroke'), process.platform === 'darwin' ? 'Shift+Command+O' : 'CmdOrCtrl+Shift+O')
  assert.ok(accelerators.some(item => item.accelerator === 'CmdOrCtrl+E' && (item.label === '合并' || item.label === 'Flatten')))
  step('menu')
  const home = page.getByTestId('home-new-design')
  if (await home.isVisible().catch(() => false)) {
    await expect(home).toBeEnabled({ timeout: 30_000 })
    await home.click()
    await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30_000 })
  }
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  await canvas.focus()

  const collapse = page.getByRole('button', { name: '收起界面', exact: true })
  await expect(collapse).toHaveAttribute('title', /Ctrl\+\\/)
  await expect(collapse).not.toHaveAttribute('title', /Shift/)
  await collapse.click()
  await expect(page.locator('.editor-shell')).toHaveClass(/chrome-hidden/)
  await canvas.focus()
  await page.keyboard.press('Control+Backslash')
  await expect(page.locator('.editor-shell')).not.toHaveClass(/chrome-hidden/)

  const fixture = path.resolve(desktop, 'test/desktop-review/sibling-scene.fd')
  await page.getByRole('button', { name: '文件菜单', exact: true }).click()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 10_000 }),
    page.getByRole('button', { name: '导入 Sketch / FIG / SVG / PDF' }).click(),
  ])
  await chooser.setFiles(fixture)
  const group = page.locator('[role="treeitem"][aria-expanded]')
  await expect(group).toHaveCount(1, { timeout: 15_000 })
  const disclosure = group.locator('button.disclosure')
  if ((await group.getAttribute('aria-expanded')) !== 'true') await disclosure.click()
  await expect(group).toHaveAttribute('aria-expanded', 'true')
  await canvas.focus()
  await page.keyboard.press('Alt+l')
  await expect(group).toHaveAttribute('aria-expanded', 'false')

  await page.keyboard.press('Control+Alt+Shift+s')
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'sketch', { timeout: 10_000 })
  await canvas.focus()
  const preview = page.getByLabel('像素预览')
  await expect(preview).toHaveCount(1)
  // Chromium marks Ctrl+P defaultPrevented before page listeners (Print).
  // A real X key goes through the host before-input route instead.
  const title = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.show()
    win.focus()
    return win.getTitle()
  })
  const pressHost = async chord => {
    await execFileAsync('xdotool', ['search', '--name', title, 'windowactivate', '--sync', 'key', '--clearmodifiers', chord])
  }
  await pressHost('ctrl+p')
  await expect.poll(async () => preview.inputValue(), { timeout: 10_000 }).toBe('1')
  await expect(page.locator('.pixel-preview-badge')).toBeVisible()
  await pressHost('ctrl+p')
  await expect.poll(async () => preview.inputValue()).toBe('0')
  assert.deepEqual(pageErrors, [])
  console.log('PASS shortcut parity 1898 electron cpu window')
} finally {
  await app.close().catch(() => {})
}
