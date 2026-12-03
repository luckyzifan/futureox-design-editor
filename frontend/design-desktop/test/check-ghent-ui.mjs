// Ghent's Mac window and this runner use the same synthetic .sketch file.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { buildInputs } from '../scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'
import { ghentUIFixture, layerId } from './ghent-ui-fixture.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(await readFile(path.join(desktop, 'dist/build-manifest.json'), 'utf8'))
assert.deepEqual(manifest.sources, await buildInputs(path.resolve(desktop, '../..')), 'Rebuild Electron')
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({timeout:10000})
const scratch = await createTestScratch('ghent-ui-')
const shots = process.env.SKETCH_SCREENSHOT_DIR
let app, page
async function shot(name) {
  if (shots && page) await page.screenshot({ path:path.join(shots, name + '.png'), scale:'css' })
}
try {
  const file = path.join(scratch.root, 'Atelier.sketch')
  const source = await ghentUIFixture()
  await writeFile(file, source)
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile)
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    cwd:desktop, args:[desktop, '--desktop-acceptance-profile='+profile], env:scratch.environment(),
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(1280,660))
  await page.emulateMedia({colorScheme:'light'})
  await expect(page.getByTestId('home-new-design')).toBeEnabled({timeout:90000})
  await page.locator('.local-home').getByRole('button',{name:'Sketch',exact:true}).click()
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
  const canvas = page.getByTestId('canvas')
  const inspector = page.locator('[data-workspace-host=sketch-inspector] .properties-content')
  const tree = page.getByRole('tree')
  const row = i => tree.locator('[data-layer-id="'+layerId(i)+'"]')
  const sel = i => expect(row(i)).toHaveAttribute('aria-selected','true')
  const press = async key => { await canvas.focus(); await page.keyboard.press(key) }
  async function native(label) {
    await canvas.focus()
    await app.evaluate(({Menu,BrowserWindow}, label) => {
      const visit = menu => {
        for (const child of menu.items) {
          if (child.label === label) return child
          const nested = child.submenu && visit(child.submenu)
          if (nested) return nested
        }
      }
      const item = visit(Menu.getApplicationMenu())
      if (!item || !item.enabled) throw Error('Missing enabled native command '+label)
      item.click(item, BrowserWindow.getAllWindows()[0])
    },label)
  }
  const camera = async () => {
    const { current } = await waitForNativeZoomFrame(page)
    assertNativeZoomFrame(current)
    const visible = current.presentation.find(item => item.presentationReady === 'true')
    const rect = await canvas.boundingBox()
    return (x,y) => [rect.x+Number(visible.cameraX)+x*Number(visible.cameraZoom),
      rect.y+Number(visible.cameraY)+y*Number(visible.cameraZoom)]
  }
  await expect(row(10)).toBeVisible({timeout:90000})
  await expect(page.locator('.document-transition')).toHaveCount(0,{timeout:90000})
  await camera()
  const notice = page.locator('.import-notice button')
  if (await notice.isVisible()) await notice.click()
  await press('Meta+1')
  const fitZoom = (await canvas.boundingBox()).width
  await expect.poll(async () => Number(await canvas.locator('.kernel-presentation').getAttribute('data-camera-zoom')))
    .toBeCloseTo(Math.min((fitZoom-80)/645,(660-52-80)/496),3)
  let at = await camera()
  await page.mouse.click(...at(70,80))
  await sel(4)
  await shot('light')
  await page.keyboard.down('Shift')
  await page.mouse.click(...at(70,80),{button:'right'})
  await page.keyboard.up('Shift')
  const candidates = page.locator('[data-layer-candidate]')
  await expect(candidates).toHaveText(['Art','Chip','Panel'])
  await candidates.nth(2).hover()
  await expect(page.getByTestId('canvas-hover-outline')).toHaveAttribute('data-node-id',layerId(3))
  await sel(4)
  await candidates.nth(2).click()
  await sel(3)
  await page.mouse.click(...at(70,80),{button:'right'})
  const branch = page.locator('[data-layer-picker]')
  await branch.focus()
  await page.keyboard.press('ArrowRight')
  await expect(candidates).toHaveText(['Art','Chip','Panel'])
  await expect(candidates.first()).toBeFocused()
  const menu = page.locator('.canvas-context-menu').first()
  await expect(menu).toHaveCSS('color','rgb(37, 37, 38)')
  await shot('select-menu')
  await page.keyboard.press('Escape')
  await expect(branch).toBeFocused()
  await page.keyboard.press('Escape')
  await sel(4)
  console.log('PASS layered hits, menu focus, hover preview, cancellation')
  await native('显示图层选框')
  await expect(canvas.getByTestId('canvas-selection-outline')).toHaveCount(0)
  await sel(4)
  await native('显示图层选框')
  await expect(canvas.getByTestId('canvas-selection-outline')).toBeVisible()
  await native('显示图层高亮')
  await row(3).hover()
  await expect(canvas.getByTestId('canvas-hover-outline')).toHaveCount(0)
  await native('显示图层高亮')
  await native('选择父级')
  await sel(2)
  await native('选择子级')
  await expect(tree.locator('[aria-selected=true]')).toHaveCount(2)
  await native('取消选择')
  await expect(tree.locator('[aria-selected=true]')).toHaveCount(0)
  await row(4).click()
  await inspector.evaluate(el => { el.scrollTop=205 })
  await row(3).click()
  assert.equal(await inspector.evaluate(el=>el.scrollTop),205)
  await press('Control+Escape')
  await row(4).click()
  assert.equal(await inspector.evaluate(el=>el.scrollTop),0)
  console.log('PASS native selection and display commands, inspector scroll')
  await press('Meta+1')
  at = await camera()
  await page.keyboard.down('Meta')
  await page.mouse.click(...at(377,58))
  await page.keyboard.up('Meta')
  await sel(7)
  await expect(row(7)).toHaveAttribute('aria-level','3')
  await row(7).click({button:'right'})
  await page.locator('[data-menu-group=move]').hover()
  const move = page.locator('[data-menu-command=sketch-move-to-frame]')
  await expect(move).toBeEnabled()
  await move.click()
  await expect(row(7)).toHaveAttribute('aria-level','2')
  const x = inspector.locator('input[aria-label=X]')
  for (const [id,value] of [[7,10],[6,73],[9,216]]) {
    await row(id).click()
    await expect.poll(async () => Number(await x.inputValue())).toBe(value)
  }
  await press('Meta+z')
  await expect(row(7)).toHaveAttribute('aria-level','3')
  await press('Meta+Shift+z')
  await expect(row(7)).toHaveAttribute('aria-level','2')
  await press('Meta+z')
  console.log('PASS native stack flow and one-step undo/redo')
  await row(10).click()
  await page.mouse.move(25,325)
  await page.emulateMedia({colorScheme:'dark'})
  await expect(page.locator('html')).toHaveAttribute('data-sketch-appearance','dark')
  await expect(inspector).toHaveCSS('background-color','rgb(25, 25, 25)')
  const sample = async (point) => {
    const png = await page.screenshot({scale:'css'})
    return page.evaluate(async ({png,point}) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png),c=>c.charCodeAt(0))], {type:'image/png'}))
      const ctx = new OffscreenCanvas(image.width,image.height).getContext('2d')
      ctx.drawImage(image,0,0)
      image.close()
      return Array.from(ctx.getImageData(...point,1,1).data).slice(0,3)
    }, {png:png.toString('base64'),point})
  }
  await expect.poll(async () => sample(at(430,335))).toEqual([18,18,18])
  await expect.poll(async () => sample(at(244,97))).toEqual([255,255,255])
  await shot('dark')
  await press('Meta+Alt+Shift+f')
  await expect(page.locator('html')).not.toHaveAttribute('data-sketch-appearance','dark')
  await press('Meta+Alt+s')
  await expect(page.locator('html')).toHaveAttribute('data-sketch-appearance','dark')
  await page.emulateMedia({colorScheme:'light'})
  await expect(page.locator('html')).not.toHaveAttribute('data-sketch-appearance','dark')
  await sel(10)
  await camera()
  await page.locator('button.app-settings-button').click()
  await page.locator('[id$="-tab-canvas"]').click()
  await page.getByTestId('sketchAppearance').selectOption('dark')
  await page.getByTestId('sketchCanvas').selectOption('light')
  await shot('preferences')
  await page.keyboard.press('Escape')
  await expect(page.locator('html')).toHaveAttribute('data-sketch-appearance','dark')
  await expect.poll(async () => sample(at(430,335))).toEqual([245,245,245])
  await page.locator('button.app-settings-button').click()
  await page.locator('[id$="-tab-canvas"]').click()
  await page.getByTestId('sketchAppearance').selectOption('system')
  await page.getByTestId('sketchCanvas').selectOption('system')
  await page.keyboard.press('Escape')
  await expect(page.locator('html')).not.toHaveAttribute('data-sketch-appearance','dark')
  await sel(10)
  console.log('PASS dark display, authored white, layout restoration and independent paper')

  await inspector.getByRole('button',{name:'编辑淡化'}).click()
  const popup = page.locator('.sketch-fade-popup')
  const knobs = popup.locator('.sketch-fade-track button')
  await expect(popup).toBeVisible()
  assert.equal((await popup.boundingBox()).width, 247)
  const center = async target => {
    const box = await target.boundingBox()
    assert.ok(box)
    return [box.x+box.width/2, box.y+box.height/2]
  }
  async function drag(target, dx, dy, cancel=false) {
    const point = await center(target)
    await page.mouse.move(...point)
    await page.mouse.down()
    await page.mouse.move(point[0]+dx,point[1]+dy,{steps:6})
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await camera()
  }
  const start = canvas.getByTestId('fade-from'), end = canvas.getByTestId('fade-to')
  const stop = canvas.getByTestId('fade-stop-1')
  const point = await center(end)
  await drag(end,-40,15,true)
  await expect.poll(async () => Math.abs((await center(end))[0]-point[0])).toBeLessThan(1)
  await drag(end,-40,15)
  await expect.poll(async () => Math.abs((await center(end))[0]-(point[0]-40))).toBeLessThan(1)
  await press('Meta+z')
  await expect.poll(async () => Math.abs((await center(end))[0]-point[0])).toBeLessThan(1)
  const origin = await center(start)
  await page.mouse.click((origin[0]+point[0])/2,(origin[1]+point[1])/2)
  await expect(knobs).toHaveCount(3)
  const opacity = popup.getByLabel('色标不透明度', {exact:true})
  await expect.poll(async () => Number(await opacity.inputValue())).toBeCloseTo(50,0)
  await opacity.fill('75')
  await opacity.press('Enter')
  await drag(stop,20,0)
  await expect(knobs.nth(1)).toHaveAttribute('aria-pressed','true')
  await expect.poll(async () => parseFloat(await knobs.nth(1).evaluate(el=>el.style.left))).toBeGreaterThan(53)
  await shot('fade')
  await popup.getByRole('button',{name:'径向',exact:true}).click()
  await expect(canvas.getByTestId('fade-aspect')).toBeVisible()
  const outer = await center(end)
  await drag(start,-25,-10)
  await expect.poll(async () => Math.abs((await center(end))[0] - (outer[0]-25))).toBeLessThan(1)
  await press('Escape')
  await expect(popup).toHaveCount(0)
  await expect(end).toHaveCount(0)
  await sel(10)
  console.log('PASS Fade endpoint, cancel and undo, stop insertion, selection, alpha, radial translation')

  assert.deepEqual(await readFile(file), Buffer.from(source))
  assert.deepEqual(errors, [])
} catch (error) {
  await shot('error')
  throw error
} finally {
  await closeTestElectron(scratch,app)
}
