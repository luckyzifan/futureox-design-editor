// #3086: the Figma View > Interface Scale rows label the documented macOS and
// Windows/Linux chords. The renderer owns dispatch (registerAccelerator false),
// so Electron does not eat the key before the mounted App sees it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildViewMenu } from '../src/application-menu.mjs'

function view(platform, figmaMenu) {
  return buildViewMenu({
    platform, guiTest: false, figmaMenu, sketchMenu: !figmaMenu,
    sketchView: { prototyping: false, selection: true, highlight: true, guides: true, rulers: false, grid: false, layout: false, minimap: false, comments: false, resolved: false },
    figmaPropertyLabels: false, sendCommand() {},
  }).submenu
}

test('Figma Interface Scale rows carry the documented macOS chords without registering them natively', () => {
  const scale = view('darwin', true).find(item => item.label === 'Interface Scale')
  assert.deepEqual(scale.submenu.map(item => item.accelerator), [
    'Alt+Shift+Command+=', 'Alt+Shift+Command+-', 'Alt+Shift+Command+0',
  ])
  assert.ok(scale.submenu.every(item => item.registerAccelerator === false))
})

test('non-macOS Figma Interface Scale rows use Control+Shift+Alt', () => {
  for (const platform of ['win32', 'linux']) {
    const scale = view(platform, true).find(item => item.label === 'Interface Scale')
    assert.deepEqual(scale.submenu.map(item => item.accelerator), [
      'Ctrl+Shift+Alt+=', 'Ctrl+Shift+Alt+-', 'Ctrl+Shift+Alt+0',
    ], platform)
    assert.ok(scale.submenu.every(item => item.registerAccelerator === false), platform)
  }
})

test('the Sketch View menu keeps Interface Scale rows without Figma accelerators', () => {
  const scale = view('darwin', false).find(item => item.label === 'Interface Scale')
  assert.deepEqual(scale.submenu.map(item => item.accelerator), [undefined, undefined, undefined])
})
