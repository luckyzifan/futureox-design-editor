// Focused #4778/#4779 native menu template contracts: Sketch keeps the outline
// view and advertises the renderer-owned Shift+O chord; Show Pixels on Zoom is
// a checkbox whose checked state follows the renderer's pixel preview state in
// both layouts. Pure menu-template checks only; no Electron window is opened.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  commandBar: 'Mod+K', selection: true, highlight: true, guides: true,
  comments: true, resolved: false, prototyping: false, renameFormat: false,
  grid: false, rulers: false, layout: false, minimap: false,
}

function viewItem(menu, label) {
  const found = menu.submenu.filter(item => item.label === label)
  assert.equal(found.length, 1, `one ${label} menu item`)
  return found[0]
}

test('#4778 Sketch View > Outlines is available and carries the Shift+O chord', () => {
  const sent = []
  const menu = buildViewMenu({ platform: 'darwin', figmaMenu: false, sketchMenu: true, sketchView, figmaPropertyLabels: false, sendCommand: command => sent.push(command) })
  const outlines = viewItem(menu, 'Outlines')
  assert.equal(outlines.enabled, undefined)
  assert.equal(outlines.accelerator, 'Shift+O')
  assert.equal(outlines.registerAccelerator, false)
  outlines.click()
  assert.deepEqual(sent, ['toggle-outlines'])
})

for (const mode of ['figma', 'sketch']) {
  test(`#4779 ${mode} Show Pixels on Zoom is a checked checkbox synced from view state`, () => {
    const sent = []
    const menu = buildViewMenu({
      platform: 'darwin',
      figmaMenu: mode === 'figma',
      sketchMenu: mode === 'sketch',
      sketchView: { ...sketchView, pixelPreview: true },
      figmaPropertyLabels: false,
      sendCommand: command => sent.push(command),
    })
    const pixels = viewItem(menu, 'Show Pixels on Zoom')
    assert.equal(pixels.type, 'checkbox')
    assert.equal(pixels.checked, true)
    const clickTarget = { checked: false }
    pixels.click(clickTarget)
    assert.equal(clickTarget.checked, true)
    assert.deepEqual(sent, ['toggle-pixel-preview'])
  })
}

test('#4779 explicit pixelPreview state overrides the legacy sketchView fallback', () => {
  const figmaMenu = buildViewMenu({
    platform: 'darwin', figmaMenu: true, sketchMenu: false, sketchView: { ...sketchView, pixelPreview: true },
    pixelPreview: false, figmaPropertyLabels: false, sendCommand: () => {},
  })
  assert.equal(viewItem(figmaMenu, 'Show Pixels on Zoom').checked, false)
  const sketchMenu = buildViewMenu({
    platform: 'darwin', figmaMenu: false, sketchMenu: true, sketchView,
    pixelPreview: true, figmaPropertyLabels: false, sendCommand: () => {},
  })
  assert.equal(viewItem(sketchMenu, 'Show Pixels on Zoom').checked, true)
})
