// CPU Electron proof for prototype sticky scrolling, overlay scrim,
// device-frame presentation, and Smart Animate playback. Metal is not run.
import assert from 'node:assert/strict'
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
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const scratch = await createTestScratch('prototype-1930-')
let app
let child
let failure
try {
  app = await _electron.launch({
    executablePath,
    args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
    cwd: desktop,
    env: scratch.environment(),
    timeout: 60000,
  })
  child = app.process()
  const host = await app.evaluate(({ app: electron }) => ({
    argv: process.argv,
    cpu: electron.commandLine.hasSwitch('disable-gpu'),
  })).catch(() => null)
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
  const argv = host?.argv ?? await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--desktop-gui-test'), 'launch must pass --desktop-gui-test')
  assert.ok(argv.includes('--core-cpu-only'), 'launch must pass --core-cpu-only')
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90000 })
  const shell = page.locator('.editor-shell')
  if (await shell.getAttribute('data-ui-mode') !== 'figma') {
    await page.locator('.ui-mode-switch').getByRole('button', { name: 'Figma', exact: true }).click()
    await expect(shell).toHaveAttribute('data-ui-mode', 'figma')
  }
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })

  const seeded = await page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const id = () => crypto.randomUUID()
    const paint = color => ({
      id: id(), kind: 'solid', color, opacity: 1, visible: true, angle: 90,
      stops: [{ offset: 0, color }, { offset: 1, color }], fit: 'cover', blend: 'normal',
    })
    const box = (kind, name, x, y, width, height, color) => ({
      id: id(), kind, name, transform: [1, 0, 0, 1, x, y], width, height, children: [],
      visible: true, locked: false, opacity: 1, blend: 'normal', fills: [paint(color)],
      strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: kind === 'frame',
      mask: false, points: 3, innerRadius: 0.45, text: '', fontSize: 16,
    })
    const home = box('frame', 'Home', 0, 0, 320, 220, '#ffffff')
    home.prototypeOverflow = 'vertical'
    const header = box('rectangle', 'Sticky Header', 0, 40, 320, 36, '#112233')
    header.stickyScroll = true
    const body = box('rectangle', 'Body', 16, 120, 288, 700, '#dbe4ee')
    const open = box('rectangle', 'Open Modal', 16, 170, 120, 36, '#0d99ff')
    const go = box('rectangle', 'Go Away', 150, 170, 120, 36, '#16a34a')
    const cardA = box('rectangle', 'Card', 16, 90, 80, 48, '#e11d48')
    const cardB = box('rectangle', 'Card', 110, 90, 80, 48, '#e11d48')
    home.children = [header.id, body.id, cardA.id, cardB.id, open.id, go.id]
    const away = box('frame', 'Away', 480, 0, 320, 220, '#ffffff')
    const cardC = box('rectangle', 'Card', 16, 150, 80, 48, '#e11d48')
    const cardD = box('rectangle', 'Card', 110, 20, 80, 48, '#e11d48')
    away.children = [cardC.id, cardD.id]
    const modal = box('frame', 'Confirm', 860, 0, 180, 100, '#ffffff')
    const result = editor.change('原型演示', draft => {
      const page = draft.pages[0]
      const drop = new Set(page.children)
      const purge = nodeId => {
        drop.add(nodeId)
        for (const child of draft.nodes[nodeId]?.children || []) purge(child)
      }
      for (const child of page.children) purge(child)
      for (const nodeId of drop) delete draft.nodes[nodeId]
      for (const node of [home, header, body, open, go, cardA, cardB, away, cardC, cardD, modal]) draft.nodes[node.id] = node
      page.children = [home.id, away.id, modal.id]
      draft.prototype = {
        startNode: home.id,
        interactions: {
          [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: modal.id, overlayPosition: {
            origin: 'center', padding: 12, background: true, backgroundColor: '#112233', backgroundOpacity: 0.5, closeOnOutsideClick: true,
          } }] }],
          [go.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: away.id, durationMs: 4000, easingCurve: 'linear' }] }],
        },
      }
    })
    if (result?.status && result.status !== 'committed') throw new Error(result.status + ' ' + (result.message || ''))
    const doc = editor.state.doc
    editor.set({ selection: [header.id] })
    return {
      header: header.id,
      sticky: doc.nodes[header.id].stickyScroll === true,
      schema: doc.schemaVersion,
      fixed: doc.nodes[header.id].fixedToViewport === true,
    }
  })
  assert.equal(seeded.sticky, true)
  assert.equal(seeded.fixed, false)
  assert.equal(seeded.schema, 39)

  await page.locator('#prototype-properties-tab').click()
  const behavior = page.getByTestId('prototype-scroll-behavior')
  await expect(behavior).toHaveValue('sticky')
  await behavior.selectOption('fixed')
  await expect.poll(() => page.evaluate(header => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const node = fiber.memoizedProps.editor.state.doc.nodes[header]
    return node.fixedToViewport === true && node.stickyScroll !== true
  }, seeded.header)).toBe(true)
  await behavior.selectOption('sticky')
  await expect(behavior).toHaveValue('sticky')

  await page.getByRole('button', { name: /预览原型|Preview prototype/ }).click()
  const player = page.locator('.prototype-player')
  await expect(player).toBeVisible()
  await expect(player).toHaveAttribute('data-device-frame', 'none')
  const sticky = page.getByTestId('prototype-sticky-layer')
  await expect(sticky).toHaveAttribute('data-sticky-screen', '40')
  await page.getByTestId('prototype-scroll').evaluate(element => { element.scrollTop = 120 })
  await expect(sticky).toHaveAttribute('data-sticky-screen', '0')

  const openOptions = async () => {
    const menu = page.locator('.prototype-figma-options-menu')
    if (!await menu.isVisible()) await page.getByTestId('prototype-scale-trigger').click()
    await expect(menu).toBeVisible()
  }
  await openOptions()
  await page.getByTestId('prototype-device-select').selectOption('iphone-16-pro')
  const shellFrame = page.getByTestId('prototype-device-shell')
  await expect(shellFrame).toHaveAttribute('data-device-frame', 'iphone-16-pro')
  await expect(shellFrame.locator('.prototype-device-island')).toBeVisible()
  await page.getByTestId('prototype-toggle-present').click()
  await expect(page.locator('.feature-backdrop')).toBeVisible()
  await openOptions()
  await page.getByTestId('prototype-stage-background').selectOption('light')
  await expect(page.locator('.feature-backdrop')).toHaveCSS('background-color', 'rgb(236, 238, 242)')

  await player.getByRole('button', { name: 'Open Modal', exact: true }).click()
  const backdrop = page.locator('[data-prototype-overlay]')
  await expect(backdrop).toHaveAttribute('data-overlay-close-outside', 'true')
  await expect(backdrop).toHaveCSS('background-color', 'rgba(17, 34, 51, 0.5)')
  await backdrop.evaluate(element => element.click())
  await expect(backdrop).toHaveCount(0)

  await player.getByRole('button', { name: 'Go Away', exact: true }).click()
  await expect(player).toHaveAttribute('data-transition-kind', 'smart')
  await expect.poll(async () => Number(await player.getAttribute('data-transition-progress'))).toBeGreaterThan(0.2)
  const progress = Number(await player.getAttribute('data-transition-progress'))
  const plan = await player.getAttribute('data-animation-plan')
  assert.ok(plan === 'kernel' || plan === 'kernel-baked', plan)
  assert.ok(progress < 1, 'smart animate should still be in progress')
  const sample = await page.evaluate(progress => {
    const canvases = [...document.querySelectorAll('.prototype-player canvas')]
    const hits = []
    for (const canvas of canvases) {
      if (!(canvas instanceof HTMLCanvasElement) || !canvas.width || !canvas.height) continue
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) continue
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data
      let red = 0
      let minY = canvas.height
      let maxY = 0
      for (let y = 0; y < canvas.height; y += 2) {
        for (let x = 0; x < canvas.width; x += 2) {
          const i = (y * canvas.width + x) * 4
          if (data[i] > 180 && data[i + 1] < 80 && data[i + 2] < 120) {
            red += 1
            minY = Math.min(minY, y)
            maxY = Math.max(maxY, y)
          }
        }
      }
      hits.push({ width: canvas.width, height: canvas.height, red, minY, maxY })
    }
    const startY = 90
    const endY = 150
    return { progress, hits, expectedY: startY + (endY - startY) * progress }
  }, progress)
  const painted = sample.hits.find(hit => hit.red > 20)
  assert.ok(painted, `expected the smart-animate card in the CPU canvas, got ${JSON.stringify(sample.hits)}`)
  const scale = painted.height / 220
  const top = painted.minY / scale
  const expectedTop = 90 + (20 - 90) * progress
  assert.ok(Math.abs(top - expectedTop) < 16, `card top ${top} vs interpolated ${expectedTop} at ${progress}`)
  assert.equal(errors.filter(error => !/Electron|Autofill|devtools/i.test(error)).join('\n'), '')
  console.log(JSON.stringify({
    progress,
    plan,
    sample,
    sticky: 'pinned-at-0-after-scroll-120',
    overlay: 'rgba(17, 34, 51, 0.5) closed on outside click',
    device: 'iphone-16-pro',
    stage: 'rgb(236, 238, 242)',
    cpu: 'core-cpu-only',
  }))
  await page.keyboard.press('Escape')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
  const discard = page.locator('[data-desktop-dialog]').getByRole('button', { name: /^(不保存|Don't save)$/i })
  await expect(discard).toBeVisible()
  await Promise.all([page.waitForEvent('close'), discard.click()])
} catch (error) {
  failure = error
  throw error
} finally {
  await closeTestElectron(scratch, child?.exitCode === null ? app : undefined, child, { priorError: failure })
}
