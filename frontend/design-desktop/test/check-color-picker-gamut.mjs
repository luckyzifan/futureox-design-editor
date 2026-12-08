// Issue #1891. Electron window: wide-gamut picker, color-space names,
// bit depth, and the flat Hex / RGB / CSS / HSL / HSB model menu.
import assert from 'node:assert/strict'
import { cp, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { electronAppDirectory, electronLaunchArgs } from '../scripts/lib/electron-app-path.mjs'
import { exactFrame, reviewEnvironment } from './desktop-review/window.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 15000 })
const hardware = process.argv.includes('--hardware-gpu')
const expectedBackend = hardware ? 'gpu' : 'cpu'
const artifacts = process.env.FUTUREOX_COLOR_PICKER_ARTIFACTS

const scratch = await createTestScratch('color-picker-gamut-')
const shots = path.join(scratch.root, 'shots')
const profile = path.join(scratch.root, 'profile')
await mkdir(shots)
if (hardware) await mkdir(profile, { mode: 0o700 })
const launchFlags = hardware
  ? ['--desktop-acceptance-profile=' + profile]
  : ['--desktop-gui-test', '--core-cpu-only']
let app
const errors = []

async function editorSpace(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]')
    let fiber = canvas?.[Object.keys(canvas).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber?.memoizedProps?.editor
    const selected = editor?.state?.selection?.[0]
    const node = selected ? editor.state.doc.nodes[selected] : null
    return {
      space: editor?.state?.doc?.colorManagement?.documentSpace ?? null,
      color: node?.fills?.[0]?.color ?? null,
    }
  })
}

try {
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: electronLaunchArgs(desktop, launchFlags),
    env: scratch.environment(reviewEnvironment()),
    timeout: 20000,
  })
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  const host = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1440, 940)
    const [width, height] = win.getContentSize()
    return { width, height, argv: process.argv.filter(arg => arg.startsWith('--')) }
  })
  for (const flag of launchFlags) assert.ok(host.argv.includes(flag))
  assert.equal(host.argv.includes('--core-cpu-only'), !hardware)
  assert.ok(host.width >= 1400 && host.width <= 1480, `content width ${host.width}`)
  assert.ok(host.height >= 900 && host.height <= 980, `content height ${host.height}`)
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-backend', expectedBackend, { timeout: 90000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90000 })

  const box = await canvas.boundingBox()
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5)
  await page.keyboard.press('r')
  const startX = Math.round(box.x + box.width * 0.35)
  const startY = Math.round(box.y + box.height * 0.35)
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 180, startY + 120, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await editorSpace(page)).color).not.toBeNull()

  await page.locator('details.workspace-actions > summary').click()
  await page.getByRole('button', { name: '色彩与 HDR', exact: true }).click()
  const panel = page.locator('.color-modal')
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: '启用广色域 / HDR' }).click()
  const space = panel.getByRole('combobox', { name: '默认颜色空间' })
  await expect(space.locator('option[value="srgb"]')).toHaveText('sRGB IEC61966-2.1')
  await expect(space.locator('option[value="display-p3"]')).toHaveText('Display P3')
  await space.selectOption('display-p3')
  await expect.poll(async () => (await editorSpace(page)).space).toBe('srgb')
  await expect(panel.getByRole('group', { name: '更改文档色彩空间' })).toBeVisible()
  await panel.getByRole('button', { name: '指定', exact: true }).click()
  await expect.poll(async () => (await editorSpace(page)).space).toBe('display-p3')

  const depth = panel.getByRole('combobox', { name: '导出色深' })
  await depth.selectOption('8')
  await expect(panel.getByRole('button', { name: '导出 8 位 PNG', exact: true })).toBeVisible()
  await depth.selectOption('16')
  await expect(panel.getByRole('button', { name: 'Display P3', exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'srgb', exact: true })).toHaveCount(0)

  const extended = panel.getByRole('textbox', { name: '扩展颜色' })
  await extended.fill('color(display-p3 1 0.15 0.1)')
  await extended.press('Enter')
  await expect.poll(async () => (await editorSpace(page)).color).toBe('color(display-p3 1 0.15 0.1)')
  await page.screenshot({ path: path.join(shots, 'color-panel.png') })
  await panel.getByRole('button', { name: '关闭色彩面板' }).click()
  await expect(panel).toHaveCount(0)

  const fill = page.locator('input.paint-inline-color').first()
  await expect(fill).toHaveValue('1 0.15 0.1')
  await expect(page.locator('.paint-color-row [data-gamut="display-p3"]').first()).toHaveText('P3')
  await page.locator('.paint-color-row button[aria-label="颜色"]').first().click()
  const picker = page.locator('.property-color-popover')
  await expect(picker).toBeVisible()
  const area = picker.locator('[data-color-area]')
  await expect(area).toBeVisible()
  assert.ok((await area.boundingBox()).height > 100, 'wide-gamut saturation square collapsed')
  await expect(picker.locator('input.property-color-hue')).toBeVisible()
  await expect(picker.getByText('P3', { exact: true })).toBeVisible()
  await expect(picker.locator('[data-out-of-srgb]')).toBeVisible()
  await expect(picker.getByRole('combobox', { name: '色域' })).toHaveValue('display-p3')
  await expect(picker.getByRole('combobox', { name: '色深' })).toBeVisible()
  await picker.getByRole('button', { name: '颜色模型' }).click()
  const models = picker.getByRole('listbox')
  await expect(models.getByRole('option')).toHaveText(['Hex', 'RGB', 'CSS', 'HSL', 'HSB'])
  await models.getByRole('option', { name: 'CSS', exact: true }).click()
  await expect(picker.getByRole('textbox', { name: 'CSS 颜色' })).toHaveValue(/^color\(display-p3 /)
  await page.screenshot({ path: path.join(shots, 'p3-picker.png') })
  await picker.getByRole('combobox', { name: '色深' }).selectOption('8')
  const css = picker.getByRole('textbox', { name: 'CSS 颜色' })
  await css.fill('color(srgb 1 0 0)')
  await expect(picker.getByRole('combobox', { name: '色域' })).toHaveValue('srgb')
  await picker.getByRole('button', { name: '关闭颜色编辑' }).click()
  await expect(picker).toHaveCount(0)
  await expect.poll(async () => (await editorSpace(page)).color).toBe('color(srgb 1 0 0)')

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect.poll(async () => page.locator('.editor-shell').getAttribute('data-ui-mode')).toBe('sketch')
  await page.locator('[data-workspace-host="sketch-inspector"] button[aria-label="颜色"]').first().click()
  const sketchPicker = page.locator('.property-color-popover')
  await expect(sketchPicker.locator('[data-color-area]')).toBeVisible()
  await expect(sketchPicker.locator('.property-color-actions')).toHaveCount(0)
  await expect(sketchPicker.getByRole('combobox', { name: '色域' })).toHaveValue('srgb')
  await sketchPicker.getByRole('combobox', { name: '色域' }).selectOption('display-p3')
  await page.screenshot({ path: path.join(shots, 'sketch-picker.png') })
  await sketchPicker.getByRole('button', { name: '关闭颜色编辑' }).click()
  await expect.poll(async () => (await editorSpace(page)).color).toMatch(/^color\(display-p3 /)
  const presentation = await page.locator('.kernel-presentation').getAttribute('data-presentation-backend')
  const renderer = hardware
    ? (await exactFrame(page)).current.tiles.find(tile => tile.renderer === 'webgpu')?.renderer
    : await page.locator('canvas.kernel-surface').first().getAttribute('data-renderer')
  assert.equal(presentation, expectedBackend)
  assert.equal(renderer, hardware ? 'webgpu' : 'cpu')
  const adapter = hardware ? await page.evaluate(async () => {
    const gpu = await navigator.gpu?.requestAdapter()
    return gpu && { fallback: gpu.info.isFallbackAdapter ?? gpu.isFallbackAdapter, vendor: gpu.info.vendor }
  }) : null
  if (hardware) assert.ok(adapter && adapter.fallback === false && !/swiftshader|software/i.test(adapter.vendor))
  assert.deepEqual(errors, [])
  if (artifacts) await cp(shots, artifacts, { recursive: true })
  console.log(JSON.stringify({
    status: 'passed',
    shots: artifacts ?? null,
    contentSize: { width: host.width, height: host.height },
    presentationBackend: presentation,
    renderer,
    argv: host.argv,
    hardwareGpu: adapter?.vendor ?? null,
    errors,
  }))
} catch (error) {
  console.error(error)
  if (app) {
    const page = await app.firstWindow().catch(() => null)
    if (page) await page.screenshot({ path: path.join(shots, 'error.png') }).catch(() => {})
  }
  if (artifacts) await cp(shots, artifacts, { recursive: true }).catch(() => {})
  throw error
} finally {
  await closeTestElectron(scratch, app)
}
