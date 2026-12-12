// Issue #1948. Linux CPU Electron window: English mode must show Figma stroke
// terms and must not leak the corner-radius label or fullwidth Chinese punctuation.
// macOS / Metal is not run here.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })

const scratch = await createTestScratch('english-locale-')
const shots = path.join(scratch.root, 'shots')
await mkdir(shots)
let app
let failure
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile)
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
    env: scratch.environment(),
  })
  const argv = await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--desktop-gui-test'), 'GUI test launch is required')
  assert.ok(argv.includes('--core-cpu-only'), 'CPU Electron launch is required')
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-backend', 'cpu', { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })

  const language = page.getByLabel('界面语言')
  await expect(language).toBeVisible()
  await language.selectOption('en')
  await expect(page.getByLabel('Interface language')).toHaveValue('en')

  const state = () => page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    return { tool: editor.state.tool, selection: editor.state.selection.slice() }
  })
  const box = async () => {
    const bounds = await canvas.boundingBox()
    assert.ok(bounds, 'canvas has no box')
    return bounds
  }
  const drag = async (from, to) => {
    const bounds = await box()
    await page.mouse.move(bounds.x + from[0], bounds.y + from[1])
    await page.mouse.down()
    await page.mouse.move(bounds.x + to[0], bounds.y + to[1], { steps: 8 })
    await page.mouse.up()
  }

  await canvas.focus()
  await page.keyboard.press('r')
  await expect.poll(async () => (await state()).tool).toBe('rectangle')
  await drag([180, 160], [420, 320])
  await page.keyboard.press('v')
  await expect.poll(async () => (await state()).tool).toBe('select')
  await expect.poll(async () => (await state()).selection.length).toBe(1)

  const stroke = page.locator('[data-property-section="stroke"]')
  await expect(stroke.getByRole('heading', { name: 'Stroke' })).toBeVisible()
  await stroke.getByRole('button', { name: 'Add stroke' }).click()
  const advanced = stroke.getByText('Advanced stroke', { exact: true })
  if (await advanced.count()) await advanced.click()
  const join = stroke.getByRole('combobox', { name: 'Join' })
  await expect(join).toBeVisible()
  const joinOptions = await join.locator('option').allTextContents()
  assert.deepEqual(joinOptions, ['Round', 'Miter', 'Bevel'], `join options were ${JSON.stringify(joinOptions)}`)
  await expect(stroke.getByRole('combobox', { name: 'Cap' })).toBeVisible()
  const capOptions = await stroke.getByRole('combobox', { name: 'Cap' }).locator('option').allTextContents()
  assert.deepEqual(capOptions, ['None', 'Round', 'Square'])
  await expect(stroke.getByRole('spinbutton', { name: 'Stroke weight' })).toBeVisible()

  const fillOptionsGroup = page.getByText('Fill options', { exact: true })
  if (await fillOptionsGroup.count()) await fillOptionsGroup.click()
  const fillType = page.getByRole('combobox', { name: 'Fill type' })
  await expect(fillType).toBeVisible()
  const fillOptions = await fillType.locator('option').allTextContents()
  assert.ok(fillOptions.includes('Mesh gradient'), `fill types were ${JSON.stringify(fillOptions)}`)
  assert.ok(!fillOptions.some(option => /[\u4e00-\u9fff]/.test(option)), `fill types leaked Chinese: ${JSON.stringify(fillOptions)}`)

  const pageActions = page.getByRole('button', { name: /^Page actions: / })
  await expect(pageActions.first()).toBeVisible()
  const pageLabel = await pageActions.first().getAttribute('aria-label')
  assert.ok(pageLabel && !pageLabel.includes('：') && !pageLabel.includes('（'), `page actions label was ${pageLabel}`)

  await expect(page.getByRole('spinbutton', { name: 'Corner radius' }).first()).toBeVisible()
  assert.equal(joinOptions.includes('Corner radius'), false)

  const shot = path.join(shots, 'english-stroke-join.png')
  await page.screenshot({ path: shot })
  const artifactDir = '/opt/cursor/artifacts'
  await mkdir(artifactDir, { recursive: true })
  await copyFile(shot, path.join(artifactDir, 'english-stroke-join.png'))
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    cpu: true,
    locale: 'en',
    joinOptions,
    capOptions,
    fillOptions,
    pageLabel,
    screenshot: path.join(artifactDir, 'english-stroke-join.png'),
  }))
} catch (error) {
  failure = error
  throw error
} finally {
  await closeTestElectron(scratch, app, undefined, { priorError: failure })
}
