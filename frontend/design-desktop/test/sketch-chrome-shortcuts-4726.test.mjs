import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSketchMenus } from '../src/application-menu.mjs'

// #4726: Sketch mode must match the official Sketch 2026.4 key map. Layer >
// Convert to Outlines owns Alt+Cmd+O (Cmd/Ctrl+Alt+O elsewhere) and Close Path
// has no native chord, so the Path menu never shows the old Alt+Cmd+O chord.
for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: Sketch menu gives Convert to Outlines the official Alt+Cmd+O family and Close Path no chord`, () => {
    const sent = []
    const sketchMenus = buildSketchMenus({
      platform,
      interfaceLocale: 'en',
      sketchPrototypeMenu: {},
      sketchPathAction: 'close',
      sendCommand: command => sent.push(command),
    })
    const layer = sketchMenus.find(menu => menu.label === 'Layer').submenu
    // Linux groups the last conversion rows behind one submenu to fit (#3025).
    const outline = layer.flatMap(item => item.submenu ?? [item]).find(item => item.label === 'Convert to Outlines')
    assert.equal(outline.accelerator, platform === 'darwin' ? 'Alt+Command+O' : 'CmdOrCtrl+Alt+O')
    assert.equal(outline.registerAccelerator, false)
    outline.click()
    assert.equal(sent.at(-1), 'outline-stroke')

    const closePath = layer.find(item => item.label === 'Path').submenu.find(item => item.label === 'Close Path')
    assert.equal(closePath.accelerator, undefined)
    assert.equal(closePath.registerAccelerator, false)
    closePath.click()
    assert.equal(sent.at(-1), 'close-path')

    // The profile-side mirror lives in the client, but the host must never
    // reintroduce a Close Path accelerator that collides with Convert to
    // Outlines, in either locale.
    const localized = buildSketchMenus({
      platform,
      interfaceLocale: 'zh-CN',
      sketchPrototypeMenu: {},
      sketchPathAction: 'open',
      sendCommand: () => {},
    })
    const openPath = localized.find(menu => menu.label === 'Layer').submenu
      .find(item => item.label === 'Path').submenu.find(item => item.label === 'Open Path')
    assert.equal(openPath.accelerator, undefined)
  })
}
