// Issue #1909. CPU Electron window: component chrome, asset thumbnails, Dev Mode code.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })
const scratch = await createTestScratch('component-dev-mode-1909-')
let app
const evidence = []
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile)
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, `--desktop-acceptance-profile=${profile}`, '--core-cpu-only'],
    env: scratch.environment(),
    timeout: 60000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const host = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(value => value.webContents.getURL().startsWith('design-app:'))
      ?? BrowserWindow.getAllWindows()[0]
    window.setContentSize(1440, 940)
    window.showInactive()
    return { argv: process.argv, size: window.getContentSize(), url: window.webContents.getURL() }
  })
  assert.ok(host.argv.includes('--core-cpu-only'), 'Electron was not launched with --core-cpu-only')
  assert.ok(host.size[0] >= 1400 && host.size[0] <= 1480, `content width ${host.size[0]}`)
  assert.ok(host.size[1] >= 900 && host.size[1] <= 980, `content height ${host.size[1]}`)
  evidence.push({ cpuArgv: true, size: host.size, url: host.url })

  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90000 })
  await expect.poll(async () => page.locator('.kernel-presentation').getAttribute('data-presentation-backend'), { timeout: 60000 }).toBe('cpu')
  evidence.push({ presentationBackend: 'cpu' })

  const box = await canvas.boundingBox()
  await canvas.click()
  await page.keyboard.press('r')
  const startX = Math.round(box.x + 280)
  const startY = Math.round(box.y + 220)
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 160, startY + 80, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('v')
  await page.keyboard.press('Control+Alt+KeyK')
  const outline = page.locator('[data-testid="canvas-selection-outline"]')
  await expect.poll(async () => outline.getAttribute('stroke'), { timeout: 20000 }).toBe('#9747ff')
  await expect.poll(async () => page.locator('[data-selection-accent="component"]').count()).toBeGreaterThan(0)
  const title = page.locator('[data-frame-title]')
  await expect.poll(async () => title.first().getAttribute('fill')).toBe('#9747ff')
  await expect(page.locator('[data-testid="canvas-selection-size"]')).toHaveAttribute('data-pill', 'component')
  await expect(page.locator('[data-testid="resize-0"]')).toHaveAttribute('fill', '#9747ff')
  await mkdir('/opt/cursor/artifacts', { recursive: true }).then(() => page.screenshot({ path: '/opt/cursor/artifacts/component-purple-chrome.png' })).catch(() => {})
  evidence.push({ componentChrome: '#9747ff' })

  await page.locator('nav.workspace-rail').getByRole('button', { name: '资源', exact: true }).click()
  const card = page.locator('.component-asset').first()
  await expect(card).toBeVisible()
  await expect(card.locator('[data-component-icon="main"]')).toHaveText(/❖/)
  const fills = await card.locator('[data-testid="component-asset-preview"]').getAttribute('data-preview-fills')
  const authoredFills = await page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    let fiber = surface[Object.keys(surface).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const doc = fiber.memoizedProps.editor.state.doc
    const main = Object.values(doc.nodes).find(node => node.component)
    const colors = []
    const walk = id => {
      const node = doc.nodes[id]
      if (!node?.visible) return
      for (const fill of node.fills || []) if (fill.visible && fill.kind === 'solid' && fill.color) colors.push(fill.color)
      if (!node.instance) for (const child of node.children || []) walk(child)
    }
    walk(main.id)
    return colors
  })
  assert.ok(authoredFills.length > 0, 'component has no solid fill to preview')
  assert.ok(authoredFills.some(color => (fills ?? '').toLowerCase().includes(color.toLowerCase())),
    `preview ${fills} does not include authored fills ${authoredFills.join(',')}`)
  assert.doesNotMatch(fills ?? '', /#9747ff/i)
  evidence.push({ assetIcon: '❖', previewFills: fills, authoredFills })

  await card.hover()
  await page.mouse.down()
  await page.mouse.move(box.x + 640, box.y + 360, { steps: 10 })
  const preview = page.getByTestId('component-drop-preview')
  await expect(preview).toBeVisible({ timeout: 10000 })
  const previewStroke = await preview.locator('rect').last().getAttribute('stroke')
  assert.equal(previewStroke, '#9747ff')
  await page.mouse.up()
  evidence.push({ dropPreview: true })

  await page.getByTestId('dev-mode-toggle').click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-dev-mode', 'on')
  await expect(page.getByTestId('dev-mode-tools')).toBeVisible()
  for (const id of ['select', 'measure', 'annotate', 'comments']) {
    await expect(page.getByTestId(`dev-tool-${id}`)).toBeVisible()
  }
  await expect(page.getByTestId('dev-box-model')).toBeVisible()
  await expect.poll(async () => page.getByTestId('dev-code').textContent()).toContain('px')
  await page.getByTestId('dev-syntax-swiftui').click()
  await expect.poll(async () => page.getByTestId('dev-code').textContent()).toContain('.frame(')
  await page.getByTestId('dev-syntax-compose').click()
  await expect.poll(async () => page.getByTestId('dev-code').textContent()).toContain('.size(')
  await page.screenshot({ path: '/opt/cursor/artifacts/dev-mode-handoff.png' }).catch(() => {})
  evidence.push({ devMode: true })

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect.poll(async () => page.locator('.editor-shell').getAttribute('data-ui-mode')).toBe('sketch')
  const sketchTitle = await page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    let fiber = surface[Object.keys(surface).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const main = Object.values(editor.state.doc.nodes).find(node => node.component)
    editor.select([main.id])
    return main.id
  })
  await expect.poll(async () => page.locator(`[data-frame-title="${sketchTitle}"]`).getAttribute('fill')).toBe('#595bff')
  evidence.push({ sketchTitle: '#595bff' })

  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ status: 'passed', evidence }, null, 2))
} catch (error) {
  console.error('TEST_FAILED', error)
  throw error
} finally {
  await closeTestElectron(scratch, app, undefined, { closeTimeoutMs: 8000 }).catch(error => console.error('CLOSE_FAILED', error))
}
