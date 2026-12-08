// Issue #1894. Real CPU Electron window: corner counts, ellipse arc handles,
// Sketch edge handles, and live captions. Official Figma/Sketch apps are not launched.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })

const scratch = await createTestScratch('shape-controls-')
const shots = path.join(scratch.root, 'shots')
await mkdir(shots)
let app
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile)
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, `--desktop-acceptance-profile=${profile}`, '--core-cpu-only'],
    env: scratch.environment(),
  })
  const argv = await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--core-cpu-only'), 'CPU Electron launch is required')
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 940))
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-backend', 'cpu', { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })

  const state = () => page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    return {
      tool: editor.state.tool,
      selection: editor.state.selection.slice(),
      nodes: Object.values(editor.state.doc.nodes).map(node => ({
        id: node.id,
        kind: node.kind,
        width: node.width,
        height: node.height,
        radii: node.radii?.slice(),
        points: node.points,
        arc: node.arc ? { ...node.arc } : null,
      })),
    }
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
  const move = async (point) => {
    const bounds = await box()
    await page.mouse.move(bounds.x + point[0], bounds.y + point[1])
  }
  const handles = (prefix) => page.locator(`[data-testid^="${prefix}"]`)
  const selected = async (kind) => {
    const current = await state()
    const id = current.selection[0]
    return current.nodes.find(node => node.id === id && node.kind === kind)
  }

  await canvas.focus()
  await page.keyboard.press('r')
  await expect.poll(async () => (await state()).tool).toBe('rectangle')
  await drag([220, 180], [420, 300])
  await page.keyboard.press('v')
  await expect.poll(async () => (await state()).tool).toBe('select')
  const rectangle = await selected('rectangle')
  assert.ok(rectangle, 'rectangle was not created')
  assert.ok(rectangle.radii.every(radius => radius === rectangle.radii[0]), 'new rectangle corners start equal')
  await move([40, 40])
  await expect(handles('corner-radius-')).toHaveCount(0)
  await move([320, 240])
  await expect(handles('corner-radius-')).toHaveCount(4)
  const cornerStroke = await handles('corner-radius-').first().getAttribute('stroke')
  assert.equal(cornerStroke, '#4597f7')
  await page.screenshot({ path: path.join(shots, 'figma-four-corners.png') })
  const corner = await page.getByTestId('corner-radius-0').boundingBox()
  assert.ok(corner)
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x + corner.width / 2 + 36, corner.y + corner.height / 2, { steps: 6 })
  await expect(page.getByTestId('shape-parameter-readout')).toContainText(/圆角|Radius/)
  await page.mouse.up()
  await move([320, 240])
  await expect(handles('corner-radius-')).toHaveCount(4)
  const rounded = await selected('rectangle')
  assert.ok(rounded.radii.every(radius => radius === rounded.radii[0] && radius > 0), 'dragging one corner updates every equal radius')
  const independent = await page.getByTestId('corner-radius-2').boundingBox()
  assert.ok(independent)
  await page.keyboard.down('Alt')
  await page.mouse.move(independent.x + independent.width / 2, independent.y + independent.height / 2)
  await page.mouse.down()
  await page.mouse.move(independent.x + independent.width / 2 + 28, independent.y + independent.height / 2, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  const mixed = await selected('rectangle')
  assert.notEqual(mixed.radii[2], mixed.radii[0], 'Option drag changes only the grabbed corner')

  await page.keyboard.press('o')
  await expect.poll(async () => (await state()).tool).toBe('ellipse')
  await drag([480, 180], [640, 320])
  await page.keyboard.press('v')
  await expect.poll(async () => (await selected('ellipse'))?.kind).toBe('ellipse')
  await move([40, 40])
  await expect(handles('shape-arc')).toHaveCount(0)
  await move([560, 250])
  await expect(handles('shape-arc')).toHaveCount(1)
  await expect(page.getByTestId('shape-arcSweep-handle')).toHaveAttribute('stroke', '#4597f7')
  const arc = await page.getByTestId('shape-arcSweep-handle').boundingBox()
  assert.ok(arc)
  const arcPoint = { x: arc.x + arc.width / 2, y: arc.y + arc.height / 2 }
  // The arc handle sits on the edge-resize line. Dispatch the pointer on the
  // handle itself so the sweep gesture is the one that starts.
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    if (el?.getAttribute('data-testid') !== 'shape-arcSweep-handle') throw new Error('arc handle is not the hit target')
    el.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, buttons: 1, isPrimary: true, view: window,
    }))
  }, arcPoint)
  await page.mouse.move(arcPoint.x - 70, arcPoint.y - 80, { steps: 12 })
  await expect(page.getByTestId('shape-parameter-readout')).toContainText(/扫过|Sweep/)
  await expect(handles('shape-arc')).toHaveCount(3)
  const centers = []
  for (const name of ['shape-arcStart-handle', 'shape-arcSweep-handle', 'shape-arcInner-handle']) {
    const handle = await page.getByTestId(name).boundingBox()
    assert.ok(handle, name)
    centers.push({ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 })
  }
  for (let i = 0; i < centers.length; i++) for (let j = i + 1; j < centers.length; j++) {
    const gap = Math.hypot(centers[i].x - centers[j].x, centers[i].y - centers[j].y)
    assert.ok(gap >= 10, `arc handles overlap (${gap.toFixed(1)}px)`)
  }
  await page.mouse.up()
  await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerup', {
    bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 0, isPrimary: true, view: window,
  })))
  await page.screenshot({ path: path.join(shots, 'figma-open-arc.png') })

  await page.getByRole('button', { name: '形状工具', exact: true }).click()
  await page.getByRole('menuitemradio', { name: '多边形', exact: true }).click()
  await expect.poll(async () => (await state()).tool).toBe('polygon')
  await drag([220, 360], [360, 500])
  await page.keyboard.press('v')
  await move([290, 430])
  await expect(page.getByTestId('shape-points-handle')).toBeVisible()
  const count = await page.getByTestId('shape-points-handle').boundingBox()
  assert.ok(count)
  const countPoint = { x: count.x + count.width / 2, y: count.y + count.height / 2 }
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    if (el?.getAttribute('data-testid') !== 'shape-points-handle') throw new Error('point-count handle is not the hit target')
    el.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, buttons: 1, isPrimary: true, view: window,
    }))
  }, countPoint)
  await page.mouse.move(countPoint.x, countPoint.y - 36, { steps: 8 })
  await expect(page.getByTestId('shape-parameter-readout')).toContainText(/数量|Count/)
  await page.mouse.up()
  await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerup', {
    bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 0, isPrimary: true, view: window,
  })))

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect.poll(async () => page.locator('.editor-shell').getAttribute('data-ui-mode')).toBe('sketch')
  const bounds = await box()
  await page.mouse.click(bounds.x + 560, bounds.y + 250)
  await expect.poll(async () => (await selected('ellipse'))?.kind).toBe('ellipse')
  await move([560, 250])
  const sketchResize = page.locator('[data-testid^="resize-"]')
  await expect.poll(async () => sketchResize.evaluateAll(nodes => nodes.filter(node => /^resize-\d+$/.test(node.getAttribute('data-testid') || '')).length)).toBe(8)
  const sketchShape = await sketchResize.evaluateAll(nodes => nodes.filter(node => /^resize-\d+$/.test(node.getAttribute('data-testid') || '')).map(node => node.tagName))
  assert.ok(sketchShape.every(tag => tag === 'circle'))
  await expect(page.locator('[data-selection-resize-inset="4"]')).toHaveAttribute('fill', '#595bff')
  await expect(page.getByTestId('shape-arcSweep-handle')).toHaveAttribute('stroke', '#595bff')
  const pillFill = await page.getByTestId('canvas-selection-size').locator('rect').evaluate(node => getComputedStyle(node).fill).catch(() => '')
  assert.match(pillFill, /89,\s*91,\s*255|#595bff/i, `sketch size chip fill was ${pillFill}`)
  await page.screenshot({ path: path.join(shots, 'sketch-eight-handles.png') })

  assert.deepEqual(errors, [])
  const artifacts = '/opt/cursor/artifacts'
  await mkdir(artifacts, { recursive: true })
  await copyFile(path.join(shots, 'figma-four-corners.png'), path.join(artifacts, 'shape-controls-figma-corners.png'))
  await copyFile(path.join(shots, 'figma-open-arc.png'), path.join(artifacts, 'shape-controls-figma-arc.png'))
  await copyFile(path.join(shots, 'sketch-eight-handles.png'), path.join(artifacts, 'shape-controls-sketch-handles.png'))
  console.log('PASS CPU Electron shape control points')
} catch (error) {
  writeFileSync('/tmp/shape-failure.txt', error instanceof Error ? error.stack || error.message : String(error))
  throw error
} finally {
  await closeTestElectron(scratch, app)
  if (process.env.KEEP_SHAPE_CONTROLS_SCRATCH !== '1') await scratch.remove()
}
