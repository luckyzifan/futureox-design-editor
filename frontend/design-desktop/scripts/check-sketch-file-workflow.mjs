import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { electronAppDirectory } from './lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import {
  acceptanceChord, commandModifier, invokeNativeSketchTool, nativeSketchToolInvocation, nativeSketchToolReport,
} from './lib/acceptance-host.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const requireClient = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const { unzipSync, strFromU8 } = requireClient('fflate')
const fixture = process.argv[2] || fileURLToPath(new URL('../../../testing/fixtures/regression/sketch-text-layout-flow/library-v1.sketch', import.meta.url))
const sketchtool = nativeSketchToolInvocation()
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function pagesOf(archive) {
  const entries = unzipSync(archive)
  const doc = JSON.parse(strFromU8(entries['document.json']))
  return doc.pages.map(page => JSON.parse(strFromU8(entries[page._ref + '.json'])))
}
// Old fixture class tags can differ from those written by the current Mac
// app. Compare the executable links by the stable layer ID across both.
function hotspotLinks(pages) {
  const links = []
  const visit = layer => {
    if (['hotspot', 'MSImmutableHotspotLayer'].includes(layer._class)) {
      const flow = layer.flow
      links.push({ id: layer.do_objectID, target: flow.destinationArtboardID,
        animation: flow.animationType, seconds: flow.duration ?? flow.transition?.duration })
    }
    layer.layers?.forEach(visit)
  }
  pages.forEach(visit)
  return links.sort((a, b) => a.id.localeCompare(b.id))
}
const original = await readFile(fixture)
const originalPages = pagesOf(original)
const legacyFlows = process.argv.includes('--legacy-flows')
const target = legacyFlows
  ? originalPages[0].layers.find(layer => layer.name === 'destination')
  : originalPages[0].layers.at(-1)
assert.ok(target?.name, 'The test requires a named root layer on the first page')
const renamed = 'Sketch round-trip ' + target.name
const scratch = await createTestScratch('sketch-file-workflow-')
let app
let failure
try {
  const profile = path.join(scratch.root, 'profile'), output = path.join(scratch.root, 'edited.sketch')
  await mkdir(profile, { mode: 0o700 })
  app = await _electron.launch({ executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    args: ['--force-device-scale-factor=1', desktop, '--desktop-acceptance-profile=' + profile, '--core-cpu-only'], cwd: desktop, env: scratch.environment(), timeout: 60000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.locator('.local-home .ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 120000 })
  const notice = page.locator('.import-notice button')
  if (await notice.count()) await notice.first().click()
  const tree = page.locator('[data-workspace-host="sketch-layers"]').getByRole('tree')
  const row = tree.getByRole('treeitem', { name: target.name, exact: true }).first()
  if (legacyFlows) await row.click()
  await row.press('F2')
  const field = tree.locator('.layer-rename input')
  await field.fill(renamed)
  await field.press('Enter')
  await expect(tree.getByRole('treeitem', { name: renamed, exact: true })).toBeVisible()
  // The test supplies only the save destination. The production file menu,
  // export worker, Electron download and native Sketch reader handle the data.
  await app.evaluate(({ BrowserWindow }, filePath) => {
    const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('design-app://app/'))
    win.webContents.session.once('will-download', (event, item, contents) => {
      if (!event.defaultPrevented && contents === win.webContents && item.getFilename().endsWith('.sketch') &&
          item.getURL().startsWith('blob:design-app://app/')) item.setSavePath(filePath)
    })
  }, output)
  await page.locator('.editor-header button.brand').click()
  await page.getByRole('button', { name: '导出 Sketch（兼容格式）', exact: true }).click()
  await expect.poll(async () => {
    try { return pagesOf(await readFile(output))[0].layers.some(layer => layer.name === renamed) }
    catch { return false }
  }, { timeout: 90000 }).toBe(true)
  const written = await readFile(output), savedPages = pagesOf(written)
  assert.equal(savedPages.length, originalPages.length)
  // macOS sketchtool diff exits nonzero for an invalid archive. The unused
  // patch can include the document's embedded font data. Other hosts skip the
  // call and record nativeSketchTool as not-run after the Electron checks.
  await invokeNativeSketchTool(sketchtool, executable => {
    execFileSync(executable, ['diff', output, output], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 })
  })
  if (legacyFlows) {
    const links = hotspotLinks(originalPages)
    assert.equal(links.length, 2)
    assert.ok(links.some(link => link.target === 'back' && link.animation === 0 && link.seconds === 0.3))
    assert.deepEqual(hotspotLinks(savedPages), links, 'Electron download')
    await invokeNativeSketchTool(sketchtool, async executable => {
      const reopened = path.join(scratch.root, 'reopened.sketch')
      execFileSync(executable, ['migrate', output, '--output=' + reopened], { timeout: 60000 })
      assert.deepEqual(hotspotLinks(pagesOf(await readFile(reopened))), links, 'Native Mac reopen')
    })
    const home = originalPages[0].layers.find(l => l.name === 'home').do_objectID
    await tree.getByRole('treeitem', { name: 'home', exact: true }).click()
    const [preview] = await Promise.all([app.waitForEvent('window'), page.getByTestId('canvas').press(acceptanceChord('p'))])
    const frame = preview.getByRole('combobox', { name: /预览画框|Preview frame/ })
    await expect(frame).toHaveValue(home, { timeout: 60000 })
    const player = preview.locator('.prototype-player')
    const back = preview.getByRole('button', { name: 'Go back', exact: true })
    // An instant incoming link cannot supply the reverse slide. The authored
    // back link must still enter from positive X over 300 ms.
    await frame.selectOption(target.do_objectID)
    await expect(back).toBeVisible()
    const sample = await preview.evaluateHandle(() => {
      const scroller = document.querySelector('[data-testid=prototype-scroll]')
      const offsets = []
      const watch = new MutationObserver(() => {
        const current = [...scroller.children].find(el => el.style.transform.startsWith('translate('))
        if (current) offsets.push(new DOMMatrix(getComputedStyle(current).transform).e)
      })
      watch.observe(scroller, { childList: true, attributes: true, subtree: true, attributeFilter: ['style'] })
      return { watch, offsets }
    })
    await back.click()
    await expect(frame).toHaveValue(home)
    await expect(player).toHaveAttribute('data-transition-ms', '300')
    await expect(player).toHaveAttribute('data-transition-kind', 'slide')
    await expect(player).toHaveAttribute('data-transition-progress', '1')
    const offsets = await sample.evaluate(({ watch, offsets }) => { watch.disconnect(); return offsets })
    await sample.dispose()
    assert.ok(offsets.some(x => x > 0), 'Return must enter from the right')
    assert.equal(offsets.at(-1), 0)
    console.log(JSON.stringify({ links, fromRight: Math.max(...offsets), settled: offsets.at(-1) }))
  }
  assert.equal(hash(await readFile(fixture)), hash(original))
  console.log(JSON.stringify({ status: 'passed', fixture: path.basename(fixture), inputSha256: hash(original),
    outputSha256: hash(written), pages: savedPages.length, editedLayer: target.name,
    shortcutModifier: commandModifier(), ...nativeSketchToolReport(sketchtool) }))
} catch (error) {
  failure = error
} finally {
  await closeTestElectron(scratch, app, undefined, { priorError: failure })
}
