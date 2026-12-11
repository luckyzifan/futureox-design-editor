// Ghent's Mac window and this runner use the same synthetic .sketch file.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'
import { ghentUIFixture, layerId } from './ghent-ui-fixture.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({timeout:10000})

export async function withGhentWindow(run, {
  fixture=ghentUIFixture, id=layerId, filename='Atelier.sketch', readyLayer=10, bounds=[645,496],
} = {}) {
  const scratch = await createTestScratch('ghent-ui-')
  const shots = process.env.SKETCH_SCREENSHOT_DIR
  let app, page
  async function shot(name) {
    if (shots && page) await page.screenshot({ path:path.join(shots, name + '.png'), scale:'css' })
  }
  try {
    const file = path.join(scratch.root, filename)
    const source = await fixture()
    await writeFile(file, source)
    const profile = path.join(scratch.root, 'profile')
    await mkdir(profile)
    app = await _electron.launch({
      executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
      chromiumSandbox:true, cwd:desktop, args:[desktop, '--desktop-acceptance-profile='+profile], env:scratch.environment(),
    })
    page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('console', msg => { if (msg.type() === 'error') { errors.push(msg.text()); console.error(msg.text()) } })
    page.on('pageerror', e => { errors.push(e.message); console.error(e) })
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(1280,660))
    await page.emulateMedia({colorScheme:'light'})
    await expect(page.getByTestId('home-new-design')).toBeEnabled({timeout:90000})
    await page.locator('.local-home').getByRole('button',{name:'Sketch',exact:true}).click()
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
    const canvas = page.getByTestId('canvas')
    const inspector = page.locator('[data-workspace-host=sketch-inspector] .properties-content')
    const tree = page.getByRole('tree')
    const row = i => tree.locator('[data-layer-id="'+id(i)+'"]')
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
      try { assertNativeZoomFrame(current) }
      catch (error) {
        console.error(JSON.stringify({status:current.status, presentation:current.presentation}))
        throw error
      }
      const visible = current.presentation.find(item => item.presentationReady === 'true')
      const rect = await canvas.boundingBox()
      return (x,y) => [rect.x+Number(visible.cameraX)+x*Number(visible.cameraZoom),
        rect.y+Number(visible.cameraY)+y*Number(visible.cameraZoom)]
    }
    await expect(row(readyLayer)).toBeVisible({timeout:90000})
    await expect(page.locator('.document-transition')).toHaveCount(0,{timeout:90000})
    await camera()
    const notice = page.locator('.import-notice button')
    if (await notice.isVisible()) await notice.click()
    await press('Meta+1')
    const viewport = await canvas.boundingBox()
    const sidebar = await page.locator('.adaptive-layers-shell').boundingBox()
    const inspectorBox = await page.locator('.properties-workspace').boundingBox()
    assert.ok(viewport && sidebar && inspectorBox)
    assert.equal(sidebar.x, 0)
    assert.equal(viewport.x, sidebar.width)
    // Only the inspector has a one-pixel divider. No spacer precedes the canvas.
    assert.equal(viewport.x + viewport.width + 1, inspectorBox.x)
    const fitZoom = viewport.width
    assert.equal(fitZoom, 1280 - 230 - 262 - 1)
    await expect.poll(async () => Number(await canvas.locator('.kernel-presentation').getAttribute('data-camera-zoom')))
      .toBeCloseTo(Math.min(fitZoom/(bounds[0]+50),(660-52)/(bounds[1]+50)),3)
    await run({client, file, scratch, expect, app, page, canvas, inspector, tree, row, sel, camera, native, press, shot})
    assert.deepEqual(await readFile(file), Buffer.from(source))
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error(error)
    await shot('error')
    throw error
  } finally {
    await closeTestElectron(scratch,app)
  }
}
