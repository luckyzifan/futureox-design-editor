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
