// Issue #1946. Linux CPU Electron window: Figma export formats, 512w display,
// Sketch EPS, and a Home drop that reports several files instead of staying silent.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })

const scratch = await createTestScratch('export-panel-1946-')
const shots = '/tmp/export-panel-1946'
await mkdir(shots, { recursive: true })
let app
const checks = []
const checked = name => { checks.push(name); console.log(`EXPORT_PANEL_1946 ${name}`) }
try {
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
    env: scratch.environment(),
  })
  const argv = await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--desktop-gui-test'), 'desktop GUI test launch is required')
  assert.ok(argv.includes('--core-cpu-only'), 'CPU Electron launch is required')
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })

  await page.evaluate(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['a'], 'one.fd'))
    transfer.items.add(new File(['b'], 'two.sketch'))
    document.querySelector('.app-shell').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(page.getByRole('alert')).toContainText(/(?:有 2 个文件未能打开：one\.fd、two\.sketch|2 file\(s\) could not be opened: one\.fd、two\.sketch)/)
  checked('home drop of two invalid design files reports failed file names')

  await page.evaluate(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['png'], 'photo.png'))
    document.querySelector('.app-shell').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(page.getByRole('alert')).toContainText('请先打开画布，再导入图片')
  checked('home drop of an image shows an alert')
  await expect(page.getByTestId('home-new-design')).toBeEnabled()

  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-backend', 'cpu', { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ui-mode', 'figma')

  const box = await canvas.boundingBox()
  assert.ok(box)
  await canvas.focus()
  await page.keyboard.press('r')
  await page.mouse.move(box.x + 220, box.y + 180)
  await page.mouse.down()
  await page.mouse.move(box.x + 420, box.y + 320, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('v')

  const panel = page.getByRole('region', { name: '图层导出设置' })
  await panel.getByRole('button', { name: '添加图层导出设置', exact: true }).click()
  const format = panel.getByLabel('导出格式 1', { exact: true })
  await expect.poll(async () => format.locator('option').evaluateAll(options => options.map(option => option.value))).toEqual(['png', 'jpeg', 'svg', 'pdf'])
  await expect(format.locator('option', { hasText: 'JPG' })).toHaveCount(1)
  await expect(panel.getByLabel('导出预设', { exact: true })).toHaveCount(0)
  await expect(panel.getByLabel('前后缀模式 1', { exact: true })).toHaveCount(0)
  checked('Figma export row is PNG, JPG, SVG, and PDF')

  await panel.getByLabel('导出倍率预设 1', { exact: true }).selectOption('2x')
  await expect(panel.getByLabel('导出后缀 1', { exact: true })).toHaveValue('@2x')
  checked('Figma 2x preset fills @2x')

  await panel.getByLabel('导出倍率预设 1', { exact: true }).selectOption('512w')
  const scale = panel.getByLabel('导出倍率 1', { exact: true })
  await expect(scale).toHaveValue(/512w/)
  await expect(scale).not.toHaveValue('0')
  const stored = await page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const node = fiber.memoizedProps.editor.state.doc.nodes[fiber.memoizedProps.editor.state.selection[0]]
    return { scale: node.exportSettings[0].scale, suffix: node.exportSettings[0].suffix, document: JSON.stringify(fiber.memoizedProps.editor.state.doc) }
  })
  assert.equal(stored.scale, 0)
  assert.equal(stored.suffix, '')
  assert.match(stored.document, /absoluteSize\\":512/)
  checked('Figma 512w shows the width preset instead of scale 0')
  await scale.scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(shots, 'figma-512w.png') })

  // #1946: Figma per-row options popover, single Export [Layer] button, collapsible live Preview,
  // Place Image in File menu (and Sketch Data Populate hidden in Figma mode), and All Assets thumbnails + folder export
  await expect(panel.locator('details.node-export-live-preview summary')).toBeVisible()
  await expect(panel.getByRole('button', { name: '预览并导出此图层', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: '导出选项 1', exact: true }).click()
  const optionsPopover = panel.getByRole('group', { name: '导出选项面板 1' })
  await expect(optionsPopover).toContainText('忽略重叠图层')
  await expect(optionsPopover).toContainText('包含边界框')
  await panel.getByRole('button', { name: '导出选项 1', exact: true }).click()
  checked('Figma per-row options popover and collapsible preview work')

  await page.locator('button.brand').click()
  const figmaFileMenu = page.locator('.file-menu')
  await expect(figmaFileMenu).toBeVisible()
  await expect(figmaFileMenu).toContainText('置入图片')
  await expect(figmaFileMenu).not.toContainText('数据填充')
  await page.locator('.menu-scrim').click({ position: { x: 800, y: 400 } })
  await expect(figmaFileMenu).toHaveCount(0)
  checked('Figma File menu exposes Place Image and hides Sketch Data Populate')

  await canvas.focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+e' : 'Control+Shift+e')
  await expect(page.locator('.all-assets-thumb.export-checkerboard-thumb').first()).toBeVisible()
  await expect(page.getByRole('button', { name: /导出到文件夹/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.all-assets-thumb.export-checkerboard-thumb')).toHaveCount(0)
  checked('All Assets dialog displays checkerboard thumbnails and folder export')

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ui-mode', 'sketch')
  await expect.poll(async () => panel.getByLabel('导出格式 1', { exact: true }).locator('option').evaluateAll(options => options.map(option => option.value))).toEqual([
    'png', 'svg', 'jpeg', 'jpg', 'webp', 'pdf', 'pdf-vector', 'tiff', 'heic', 'eps',
  ])
  await expect(panel.getByLabel('导出预设', { exact: true })).toBeVisible()
  await expect(panel.getByLabel('前后缀模式 1', { exact: true })).toBeVisible()
  await panel.getByLabel('导出预设', { exact: true }).selectOption('android')
  await expect(panel.getByLabel('导出前缀 1', { exact: true })).toHaveValue('mdpi/')
  await panel.getByLabel('导出格式 1', { exact: true }).selectOption('jpeg')
  await expect(panel.getByLabel('JPG 质量 1', { exact: true })).toBeVisible()
  checked('Sketch export row includes EPS, Android mdpi/ presets, and JPG quality slider')
  await panel.getByLabel('导出格式 1', { exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(shots, 'sketch-eps.png') })

  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ status: 'passed', checks, shots, argv: argv.filter(arg => arg.startsWith('--')) }))
} catch (error) {
  if (app) await app.firstWindow().then(page => page.screenshot({ path: path.join(shots, 'failure.png') })).catch(() => {})
  console.error(error)
  throw error
} finally {
  await closeTestElectron(scratch, app)
}
