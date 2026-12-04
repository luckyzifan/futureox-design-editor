import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { withGhentWindow } from './ghent-window.mjs'
import { ghentUIFixture, layerId as id } from './ghent-ui-fixture.mjs'

assert.equal(process.platform, 'darwin', 'The two A chords conflict in the macOS presets')
const require = createRequire(new URL('../../design-client/package.json', import.meta.url))
const { unzipSync, zipSync } = require('fflate')

async function fixture() {
  const archive = unzipSync(await ghentUIFixture())
  const name = 'pages/' + id(1) + '.json'
  const page = JSON.parse(Buffer.from(archive[name]))
  for (const [container, layer] of [[2, 4], [5, 9]]) {
    page.layers.find(frame => frame.do_objectID === id(container))
      .layers.find(child => child.do_objectID === id(layer)).name = 'Badge'
  }
  archive[name] = Buffer.from(JSON.stringify(page))
  return zipSync(archive)
}

await withGhentWindow(async ({ page, app, expect, row, tree, press }) => {
  const shell = page.locator('.editor-shell')
  const selected = () => tree.locator('[aria-selected=true][data-layer-id]')
    .evaluateAll(elements => elements.map(element => element.getAttribute('data-layer-id')).sort())
  const expectSelection = (...indices) => expect.poll(selected).toEqual(indices.map(id).sort())
  const sketchMenu = () => app.evaluate(({ Menu }) => !!Menu.getApplicationMenu()?.getMenuItemById('sketch-find-color'))

  async function waitForMode(mode) {
    await expect(shell).toHaveAttribute('data-ui-mode', mode)
    await expect.poll(sketchMenu).toBe(mode === 'sketch')
  }

  async function setHostMode(mode) {
    // A valid request through the real preload can reproduce the old menu
    // during the layout IPC handoff, without depending on a race in the test.
    const result = await page.evaluate(mode => window.coreDesktop.setInterfaceMode(mode), mode)
    assert.equal(result.status, 'ok')
    await expect.poll(sketchMenu).toBe(mode === 'sketch')
  }

  async function input(key, modifiers, chord) {
    const result = await app.evaluate(({ BrowserWindow }, { key, modifiers }) => {
      const { webContents } = BrowserWindow.getAllWindows()[0]
      const setIgnore = webContents.setIgnoreMenuShortcuts
      let consumed = false, suppressed = false
      webContents.setIgnoreMenuShortcuts = value => {
        suppressed = value
        setIgnore.call(webContents, value)
      }
      try {
        webContents.emit('before-input-event', { preventDefault() { consumed = true } },
          { type: 'keyDown', key, code: key === 'M' ? 'KeyM' : 'KeyA', meta: true, ...modifiers })
        return { consumed, suppressed }
      } finally { webContents.setIgnoreMenuShortcuts = setIgnore }
    }, { key, modifiers })
    if (!result.consumed) await press(chord)
    assert.deepEqual(result, { consumed: false, suppressed: true })
  }

  async function openFrames() {
    for (const i of [2, 5])
      if (await row(i).getAttribute('aria-expanded') === 'false') await row(i).press('ArrowRight')
  }

  await waitForMode('sketch')
  await openFrames()
  await row(2).click()
  await setHostMode('figma')
  await expect(shell).toHaveAttribute('data-ui-mode', 'sketch')
  await input('A', { shift: true }, 'Meta+Shift+a')
  await expectSelection(2, 5)

  await row(4).click()
  await input('å', { alt: true }, 'Meta+Alt+a')
  await expectSelection(4)
  await press('Meta+Shift+m')
  await expectSelection(4, 9)

  await row(3).click()
  await row(4).click({ modifiers: ['Meta'] })
  await expectSelection(3, 4)
  await input('å', { alt: true }, 'Meta+Alt+a')
  await expect.poll(async () => (await selected()).length).toBe(1)
  await press('Meta+z')
  await expectSelection(3, 4)
  await setHostMode('sketch')

  await press('Meta+Alt+Shift+f')
  await waitForMode('figma')
  await openFrames()
  await row(2).click()
  await setHostMode('sketch')
  await expect(shell).toHaveAttribute('data-ui-mode', 'figma')
  await input('A', { shift: true }, 'Meta+Shift+a')
  await expectSelection(5, 10)

  await row(4).click()
  await input('M', { shift: true }, 'Meta+Shift+m')
  await expectSelection(4)
  await input('å', { alt: true }, 'Meta+Alt+a')
  await expectSelection(4, 9)
  await setHostMode('figma')
  console.log('PASS native mode handoff, Sketch frame selection and matching, Figma inverse and matching selection')
}, { fixture, filename: 'SelectionRouting.sketch' })
