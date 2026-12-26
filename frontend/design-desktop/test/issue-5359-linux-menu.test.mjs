// Pure Linux menu model contracts for #5359 (no Electron GUI claim).
import test from 'node:test'
import assert from 'node:assert/strict'
import { linuxCommandMenu } from '../src/app-menu-template.mjs'

function appearanceRows(appearance) {
  const groups = linuxCommandMenu({
    interfaceMode: 'figma', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty', shortcutProfile: 'figma-like',
    sketchView: { prototyping: false }, figmaView: {}, figmaPropertyLabels: false,
    editHistory: { canUndo: false, canRedo: false },
    appearance,
  })
  return groups.flat().filter(row => row.command.startsWith('appearance-'))
}

test('#5359 linuxCommandMenu includes Appearance radio rows with validated checked state', () => {
  for (const [input, expected] of [
    [undefined, 'appearance-system'],
    ['system', 'appearance-system'],
    ['light', 'appearance-light'],
    ['dark', 'appearance-dark'],
    ['neon', 'appearance-system'],
    ['', 'appearance-system'],
  ]) {
    const rows = appearanceRows(input)
    assert.deepEqual(rows.map(row => row.command), ['appearance-system', 'appearance-light', 'appearance-dark'])
    for (const row of rows) assert.equal(row.checked, row.command === expected, `${input} -> ${row.command}`)
  }
})

test('renderer enablement cannot override disabled undo or submit malformed plugin handles', () => {
  for (const platform of ['win32', 'linux']) {
    const rows = linuxCommandMenu({
      platform, interfaceMode: 'figma', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
      shortcutProfile: 'figma-like', sketchView: {}, figmaView: {},
      editHistory: { canUndo: false, canRedo: true }, enabled: { undo: true, redo: true },
      localPlugins: ['-'.repeat(36), '00000000-0000-4000-8000-000000000001'].map(grant =>
        ({ grant, name: 'Plugin', pluginLayout: 'figma' })),
    }).flat()
    assert.equal(rows.find(row => row.command === 'undo').disabled, true)
    assert.equal(rows.find(row => row.command === 'redo').disabled, false)
    assert.deepEqual(rows.filter(row => row.command.startsWith('plugin-launch:')).map(row => row.command),
      ['plugin-launch:00000000-0000-4000-8000-000000000001'])
  }
})
