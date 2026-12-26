// Windows Electron Motion interactions on a disposable local document.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeScratchDesign } from './close-scratch-design.mjs'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { electronAppDirectory, electronLaunchArgs } from '../scripts/lib/electron-app-path.mjs'

const desktop = electronAppDirectory(import.meta.url)
const electron = createRequire(path.resolve(desktop, 'package.json'))('electron')
const { _electron, expect } = createRequire(path.resolve(desktop, '../design-client/package.json'))('@playwright/test')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(CORE_|VITE_DESIGN_|FUTUREOX_ACCEPTANCE_PROFILE|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/i.test(key)))

await assertCurrentDesktopBuild(desktop)
const scratch = await createTestScratch('desktop-motion-')
let app, priorError
try {
  app = await _electron.launch({
    executablePath: electron, cwd: desktop, chromiumSandbox: true,
    args: electronLaunchArgs(desktop, ['--desktop-isolated-profile', '--core-cpu-only']),
    env: scratch.environment(env), timeout: 45000,
  })
  const page = await app.firstWindow({ timeout: 45000 })
  let errors = 0
  page.on('pageerror', () => { errors++ })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    if (win.isMaximized()) win.unmaximize()
    win.setContentSize(1440, 880)
    win.webContents.setBackgroundThrottling(false)
  })
  page.setDefaultTimeout(6500)
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 60000 })
  await page.locator('.local-home .ui-mode-switch').getByText('Figma', { exact: true }).click()
  await page.getByTestId('home-new-design').click()
  await page.locator('.kernel-presentation[data-presentation-ready="true"]').first().waitFor({ timeout: 60000 })

  const canvas = page.getByTestId('canvas')
  const key = async combo => {
    await page.keyboard.press(combo)
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  }
  await canvas.focus()
  // Observe the live editor. All mutations go through keyboard, mouse or menu controls.
  const state = () => canvas.evaluate(element => {
    let owner = element[Object.keys(element).find(k => k.startsWith('__reactFiber$'))]
    while (owner && !owner.memoizedProps?.editor) owner = owner.return
    const editor = owner.memoizedProps.editor
    const { doc, selection } = editor.state
    return {
      active: editor.interactionActive, selected: selection.length, zoom: editor.effectiveView().zoom,
      count: Object.keys(doc.nodes).length, clip: editor.authoredDocument.animations?.[0],
    }
  })
  const verify = (message, predicate) => expect.poll(async () => Boolean(await predicate(await state())),
    { message, timeout: 6000 }).toBe(true)
  const { mouse, keyboard } = page
  const box = await canvas.boundingBox()
  async function withModifier(modifier, perform) {
    if (modifier) await keyboard.down(modifier)
    try { await perform() }
    finally { if (modifier) await keyboard.up(modifier) }
  }
  async function drag(tool, x, y, dx, dy, modifier) {
    if (tool) await key(tool)
    await mouse.move(box.x + x, box.y + y)
    await withModifier(modifier, async () => {
      await mouse.down()
      await mouse.move(box.x + x + dx, box.y + y + dy, { steps: 9 })
      await mouse.up()
    })
    await verify('drag committed', s => !s.active)
    // Let pointer capture and Chromium's post-drag click suppression settle.
    await page.waitForTimeout(200)
  }

  await drag('r', 135, 130, 120, 100)
  await drag('o', 435, 180, 126, 86)
  await key('Control+a')
  await verify('two selected layers', s => s.selected === 2)
  await page.getByRole('radio', { name: /^(Motion|动效)$/ }).click()
  const dock = page.getByTestId('animation-dock')
  await dock.getByRole('button', { name: /从选区创建动画|Create animation from selection/i }).click()
  const rows = dock.locator('.animation-track:not(.animation-ruler):not(.animation-subtrack)')
  const lanes = rows.locator('.animation-track-lane')
  const keys = rows.locator('.animation-keyframe')
  const lane = lanes.first()
  await lanes.nth(1).waitFor()
  const clipState = async () => (await state()).clip
  const times = async () => (await clipState())?.tracks.map(t => (t.authoredKeyframes || t.keyframes).map(k => k.timeMs))
  const add = async (index, ratio) => {
    const line = lanes.nth(index)
    await line.scrollIntoViewIfNeeded()
    const r = await line.boundingBox()
    await mouse.dblclick(r.x + r.width * ratio, r.y + r.height / 2)
    await page.waitForTimeout(140)
  }
  const press = async (where, options = {}) => { await where.click(options); await page.waitForTimeout(100) }
  const shiftClick = where => press(where, { modifiers: ['Shift'] })
  const pressed = dock.locator('.animation-keyframe[aria-pressed=true]')
  const sweep = async (x, y, toX, toY, cancel = false) => {
    await mouse.move(x, y)
    await mouse.down()
    try {
      await mouse.move(toX, toY, { steps: 8 })
      if (cancel) await key('Escape')
    } finally { await mouse.up() }
  }
  const moveKey = async (marker, ratio, cancel) => {
    const b = await marker.boundingBox()
    const l = await lane.boundingBox()
    await sweep(b.x + b.width / 2, b.y + b.height / 2, l.x + l.width * ratio, b.y + b.height / 2, cancel)
  }

  // Two separately authored poses on independent layers.
  const base = [[0, 250, 1000], [0, 450, 1000]]
  const moved = [[0, 350, 1000], [0, 550, 1000]]
  const selectPair = async () => {
    await press(keys.nth(1))
    await shiftClick(keys.nth(4))
    await expect(pressed).toHaveCount(2)
  }
  const choose = async (testId, value) => {
    await page.getByTestId(testId).click()
    await page.locator(`[role="option"][data-value="${value}"]`).click()
  }

  // Confirm time display and snap settings leave authored times untouched.
  const ruler = page.getByTestId('timeline-ruler-lane')
  const seek = async ratio => {
    const r = await ruler.boundingBox()
    await mouse.click(r.x + ratio * r.width, r.y + r.height / 2)
  }
  const stop = page.getByTestId('timeline-inline-stop')
  const counter = page.getByTestId('motion-current-time')
  await choose('motion-time-grid', '100')
  await seek(0.228)
  await expect(counter).toHaveText('200ms')
  await stop.click()
  await choose('motion-time-units', 'frames')
  await choose('motion-time-grid', '2')
  await seek(0.262)
  const fps = Number((await page.getByTestId('motion-time-units').innerText()).match(/(\d+) fps/)[1])
  await expect(counter).toHaveText(Math.round(0.262 * fps / 2) * 2 + 'f')
  await stop.click()
  await choose('motion-time-units', 'ms')
  await choose('motion-time-grid', '10')
  await expect.poll(times).toEqual([[0, 1000], [0, 1000]])
  await add(0, 0.25)
  await add(1, 0.45)
  await expect.poll(times).toEqual(base)
  await withModifier('Shift', () => moveKey(keys.nth(1), 0.444))
  await expect.poll(times).toEqual([[0, 450, 1000], [0, 450, 1000]])
  await key('Control+z')
  await expect.poll(times).toEqual(base)
  await selectPair()
  await moveKey(keys.nth(1), 0.35, true)
  await expect.poll(times).toEqual(base)
  await expect(pressed).toHaveCount(2)
  await moveKey(keys.nth(1), 0.35)
  await expect.poll(times).toEqual(moved)
  await expect(pressed).toHaveCount(2)
  await key('Control+z')
  await expect.poll(times).toEqual(base)
  await key('Control+Shift+z')
  await expect.poll(times).toEqual(moved)

  // Marquee, context actions and history operate on the entire selection.
  const a = await lane.boundingBox(), b = await lanes.nth(1).boundingBox()
  await sweep(a.x + a.width * 0.18, a.y + 3, b.x + b.width * 0.6, b.y + b.height - 2)
  await expect(pressed).toHaveCount(2)
  await press(keys.nth(4), { button: 'right' })
  await page.getByTestId('kf-menu-easing-hold').click()
  await expect.poll(async () => (await clipState()).tracks.map(t => t.keyframes[1].easing.kind)).toEqual(['hold', 'hold'])
  await key('Control+z')
  await expect.poll(async () => (await clipState()).tracks.every(t => t.keyframes[1].easing.kind !== 'hold')).toBe(true)
  await selectPair()
  await press(keys.nth(4), { button: 'right' })
  await page.getByTestId('kf-menu-duplicate').click()
  await expect.poll(times).toEqual([[0, 350, 450, 1000], [0, 550, 650, 1000]])
  await expect(pressed).toHaveCount(2)
  await key('Control+z')
  await expect.poll(times).toEqual(moved)
  await selectPair()
  await key('Delete')
  await expect.poll(times).toEqual([[0, 1000], [0, 1000]])
  await verify('deleting keys keeps both layers', s => s.count === 2)
  await key('Control+z')
  await expect.poll(times).toEqual(moved)
  await press(rows.first().locator('.animation-track-name'))
  await expect(pressed).toHaveCount(3)
  await press(keys.nth(1))
  await expect(pressed).toHaveCount(1)
  await keys.nth(1).dblclick()
  await expect(dock.locator('input[aria-label="关键帧时间"], input[aria-label="Keyframe time"]')).toHaveValue('350')
  await stop.click()
  await press(keys.nth(1))
  await key('Space')
  const play = page.getByTestId('timeline-inline-play')
  await expect(play).toHaveText(/暂停|Pause/)
  await key('Space')
  await expect(play).toHaveText(/播放|Play/)
  await stop.click()

  // Timeline navigation must never zoom the canvas or play while panning.
  const zoom = (await state()).zoom
  await mouse.move(a.x + 130, a.y + 3)
  await withModifier('Control', () => mouse.wheel(0, -120))
  await expect.poll(async () => (await lane.boundingBox()).width).toBeGreaterThan(a.width)
  assert.equal((await state()).zoom, zoom)
  const scroll = page.getByTestId('timeline-scroll')
  await scroll.focus()
  const position = () => scroll.evaluate(el => el.scrollLeft)
  const left = await position()
  await key('ArrowRight')
  await expect.poll(position).toBeGreaterThan(left)
  await withModifier('Space', () => sweep(a.x + 400, a.y + 8, a.x + 275, a.y + 8))
  await expect.poll(position).toBeGreaterThan(left + 130)
  await expect(stop).toHaveCount(0)
  await expect.poll(times).toEqual(moved)
  await page.getByTestId('timeline-zoom-reset').click()
  const separator = await dock.locator('.motion-dock-resize').boundingBox()
  const initialHeight = (await dock.boundingBox()).height
  await sweep(separator.x + 230, separator.y + 3, separator.x + 230, separator.y - 95)
  await expect.poll(async () => (await dock.boundingBox()).height).toBeGreaterThan(initialHeight + 85)
  const fold = page.getByTestId('motion-collapse')
  await fold.click()
  await expect(page.getByTestId('animation-dock-body')).toBeHidden()
  await fold.click()
  await expect(page.getByTestId('animation-dock-body')).toBeVisible()
  await expect.poll(times).toEqual(moved)
  await page.getByTestId('timeline-tab-value-graph').click()
  await expect(page.getByTestId('animation-graph-svg')).toBeVisible()
  await page.getByTestId('timeline-tab-speed-graph').click()
  await expect(page.getByTestId('animation-graph-svg')).toBeVisible()
  await page.getByTestId('timeline-tab-dopesheet').click()

  // Drag a whole pose and an opacity key together, excluding baked samples.
  const all = page.getByTestId('motion-toggle-tracks')
  await all.click()
  await expect(dock.locator('.animation-subtrack').first()).toBeVisible()
  await all.click()
  await expect(dock.locator('.animation-subtrack')).toHaveCount(0)
  const id = (await clipState()).tracks[0].nodeId
  await page.getByTestId('expand-track-' + id).click()
  await dock.locator('.animation-record input[type=number]').fill('450')
  await page.getByTestId('add-prop-key-' + id + '-opacity').click()
  const opacity = () => clipState().then(c => c.tracks[0].properties?.opacity?.map(k => k.timeMs) ?? [])
  await expect.poll(opacity).toContain(450)
  const opacityLane = page.getByTestId('lane-' + id + '-opacity')
  await press(keys.nth(1))
  await shiftClick(opacityLane.locator('.animation-keyframe').last())
  await expect(pressed).toHaveCount(2)
  await moveKey(keys.nth(1), 0.40)
  await expect.poll(opacity).toContain(500)
  await expect.poll(times).toEqual([[0, 400, 1000], [0, 550, 1000]])
  await key('Backspace')
  await expect.poll(times).toEqual([[0, 1000], [0, 550, 1000]])
  await expect.poll(opacity).not.toContain(500)
  await verify('delete preserves geometry', s => s.count === 2)
  await key('Control+z')
  await expect.poll(opacity).toContain(500)
  await key('Control+z')
  await expect.poll(opacity).toContain(450)
  await expect.poll(times).toEqual(moved)
  // A real canvas nudge and its recorded channels must undo together.
  const autoKey = page.getByTestId('motion-auto-key')
  await expect(autoKey).toHaveAttribute('aria-pressed', 'false')
  await dock.locator('.animation-record input[type=number]').fill('600')
  await autoKey.click()
  await expect(autoKey).toHaveAttribute('aria-pressed', 'true')
  const positions = async () => (await clipState()).tracks.map(t => t.properties?.position?.map(k => k.timeMs) ?? [])
  await canvas.focus()
  await key('ArrowRight')
  await expect.poll(positions).toEqual([[0, 350, 600, 1000], [0, 550, 600, 1000]])
  await key('Control+z')
  await expect.poll(positions).toEqual([[], []])
  await key('Control+Shift+z')
  await expect.poll(positions).toEqual([[0, 350, 600, 1000], [0, 550, 600, 1000]])
  await key('Control+z')
  await autoKey.click()
  await canvas.focus()
  await key('ArrowRight')
  await key('ArrowUp')
  await expect.poll(positions).toEqual([[], []])
  await page.getByTestId('motion-export-options').click()
  await page.getByTestId('export-animation-css').click()
  await expect(page.getByTestId('animation-export-output')).toBeVisible()

  assert.equal(errors, 0)
  console.log('Windows Electron Motion interactions passed')
} catch (error) {
  priorError = error
  throw error
} finally {
  await closeScratchDesign(scratch, app, priorError)
}
