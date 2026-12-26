import { readFile } from 'node:fs/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { crossPlatformAccelerator, forwardNativeEditorShortcut, isMappedFigmaKeyboardLayout, nativeSettingsAccelerator, nativeShortcutRoute, sketchPixelPreviewShortcut } from '../src/keyboard-shortcuts.mjs'
const input = (key, extra = {}) => ({ type: 'keyDown', key, code: `Key${key.toUpperCase()}`, control: false, meta: false, alt: false, shift: false, isAutoRepeat: false, isComposing: false, ...extra })
test('Windows non-Latin editing chords stay with the focused renderer', () => {
  const chord = input('с', { code: 'KeyC', control: true })
  assert.deepEqual(nativeShortcutRoute(chord, 'win32'), { suppressMenu: true, consume: false })
  assert.equal(nativeShortcutRoute({ ...chord, type: 'keyUp' }, 'win32').suppressMenu, false)
  assert.equal(nativeShortcutRoute({ ...chord, key: 'v' }, 'win32').command, 'paste')
})

test('Windows Insert clipboard aliases reach the focused renderer once', () => {
  for (const chord of [{ control: true }, { shift: true }]) {
    const event = input('Insert', { code: 'Insert', ...chord })
    assert.deepEqual(nativeShortcutRoute(event, 'win32'), { suppressMenu: true, consume: false })
    assert.deepEqual(nativeShortcutRoute({ ...event, type: 'keyUp' }, 'win32'), { suppressMenu: false, consume: false })
    assert.equal(nativeShortcutRoute(event, 'linux').suppressMenu, false)
  }
})

test('only the mapped Figma keyboard layouts cross the desktop IPC boundary', () => {
  for (const id of ['zh-pinyin', 'da-danish', 'fi-finnish', 'fr-azerty', 'de-qwertz', 'it-italian', 'ja-kana', 'ko-korean', 'nb-norwegian', 'pt-portuguese', 'es-spanish', 'es-latam', 'sv-swedish', 'uk-qwerty', 'us-qwerty']) assert.equal(isMappedFigmaKeyboardLayout(id), true)
  for (const id of ['uk', '', undefined, null]) assert.equal(isMappedFigmaKeyboardLayout(id), false)
  assert.equal(nativeSettingsAccelerator('figma', 'uk-qwerty'), 'CmdOrCtrl+,')
  assert.equal(nativeSettingsAccelerator('figma', 'de-qwertz'), undefined)
})
test('macOS selection chords stay with the current renderer even when the native menu is stale', () => {
  const chords = [
    input('A', { code: 'KeyA', shift: true, meta: true }),
    input('å', { code: 'KeyA', alt: true, meta: true }),
    input('M', { code: 'KeyM', shift: true, meta: true }),
  ]
  for (const mode of ['sketch', 'figma'])
    for (const chord of chords)
      assert.deepEqual(nativeShortcutRoute(chord, 'darwin', mode), { suppressMenu: true, consume: false })
  for (const platform of ['win32', 'linux'])
    assert.equal(nativeShortcutRoute(input('A', { code: 'KeyA', control: true, shift: true }), platform).command, 'select-inverse')
})
for (const platform of ['darwin', 'win32', 'linux']) {
  const mod = platform === 'darwin' ? { meta: true } : { control: true }
  test(`${platform}: native boundary forwards exactly once, suppresses held destructive chords and resets suppression`, () => {
    const commands = [], menus = []; let prevented = 0
    const forward = event => forwardNativeEditorShortcut({ preventDefault() { prevented++ } }, event, { platform, sendCommand: command => commands.push(command), setIgnoreMenuShortcuts: value => menus.push(value) })
    forward(input('d', mod)); forward(input('d', { ...mod, isAutoRepeat: true })); forward(input('z', mod))
    assert.deepEqual(commands, ['duplicate', 'undo']); assert.equal(prevented, 3); assert.deepEqual(menus, [false, true, false])
    forward(input('+', { ...mod, shift: true, isAutoRepeat: true })); assert.equal(commands.at(-1), 'zoomIn')
    forward(input('n', { ...mod, isAutoRepeat: true })); assert.equal(menus.at(-1), true)
  })
  test(`${platform}: composing, extra modifiers and keyup never forward`, () => {
    for (const event of [input('d', { ...mod, isComposing: true }), input('d', { ...mod, keyCode: 229 }), input('Process', mod), input('d', { ...mod, shift: true }), input('d', { control: true, meta: true }), input('d', { ...mod, type: 'keyUp' })]) assert.equal(nativeShortcutRoute(event, platform).command, undefined)
    assert.equal(nativeShortcutRoute(input('d', { ...mod, isComposing: true }), platform).suppressMenu, true)
  })
  test(`${platform}: native aliases and renderer profile commands remain distinct`, () => {
    const png = nativeShortcutRoute(input('c', { ...mod, shift: true }), platform)
    assert.deepEqual(png, { suppressMenu: true, consume: false })

    for (const [key, extra, expected] of [['z', { shift: true }, 'redo'], ['v', { shift: true }, 'paste-over-selection'], ['g', { shift: true }, 'ungroup'], ['c', {}, 'copy']]) assert.equal(nativeShortcutRoute(input(key, { ...mod, ...extra }), platform).command, expected)
    assert.equal(nativeShortcutRoute(input('r', { ...mod, shift: true }), platform, 'figma').command, 'paste-to-replace')
    assert.equal(nativeShortcutRoute(input('r', { ...mod, shift: true }), platform, 'sketch').command, 'paste-to-replace')
    const figmaReplace = nativeShortcutRoute(input('v', { ...mod, shift: true, alt: true, code: 'KeyV' }), platform, 'figma')
    const sketchReplace = nativeShortcutRoute(input('v', { ...mod, shift: true, alt: true, code: 'KeyV' }), platform, 'sketch')
    assert.equal(figmaReplace.command, undefined)
    assert.equal(sketchReplace.command, undefined)
    if (platform !== 'darwin') {
      assert.equal(figmaReplace.suppressMenu, true)
      assert.equal(figmaReplace.consume, false)
    }
    for (const key of ['1', '2', 'f', 'p', 'e']) {
      const route = nativeShortcutRoute(input(key, mod), platform)
      assert.equal(route.command, undefined)
      assert.equal(route.consume, false, 'Mod+F stays with the renderer so Find can honor text editing and the active profile')
    }
    if (platform === 'darwin') {
      assert.equal(nativeShortcutRoute(input('ç', { ...mod, alt: true, code: 'KeyC' }), platform).command, 'copy-properties')
      assert.equal(nativeShortcutRoute(input('ç', { ...mod, alt: true, shift: true, code: 'KeyC' }), platform).command, undefined)
    } else {
      const altGr = nativeShortcutRoute(input('c', { ...mod, alt: true }), platform)
      assert.equal(altGr.command, undefined); assert.equal(altGr.consume, false); assert.equal(altGr.suppressMenu, true)
    }
  })
}

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: paste-over-selection preserves native repeat, IME, modifier and keyup policy`, () => {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    const commands = [], menus = []; let prevented = 0
    const forward = extra => forwardNativeEditorShortcut({ preventDefault() { prevented++ } }, input('v', { ...mod, shift: true, ...extra }), {
      platform, sendCommand: command => commands.push(command), setIgnoreMenuShortcuts: value => menus.push(value),
    })
    forward({})
    assert.deepEqual(commands, ['paste-over-selection'])
    assert.equal(prevented, 1)
    assert.equal(menus.at(-1), false)
    forward({ isAutoRepeat: true })
    assert.equal(prevented, 2, 'Consume held chord without repeating the edit')
    assert.equal(menus.at(-1), true)
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { key: 'Dead' }, { key: 'Process' }]) {
      forward(extra)
      assert.equal(menus.at(-1), true, 'IME must suppress competing menu shortcuts')
      assert.equal(prevented, 2, 'IME events remain available to the renderer')
    }
    for (const extra of [{ type: 'keyUp' }, { meta: true, control: true }]) forward(extra)
    assert.equal(prevented, 2)
    assert.deepEqual(commands, ['paste-over-selection'])
    forward({ alt: true })
    assert.deepEqual(commands, ['paste-over-selection'])
    assert.equal(prevented, 2)
    forward({ key: 'V' })
    assert.equal(commands.at(-1), 'paste-over-selection')
    assert.equal(prevented, 3)
    assert.equal(menus.at(-1), false, 'A fresh valid chord resets menu suppression')
    forward({ shift: false })
    assert.equal(commands.at(-1), 'paste', 'Ordinary paste retains its own route')
  })
}

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: Shift+Mod+N remains renderer-owned, never a native new-document alias`, () => {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    const route = nativeShortcutRoute(input('N', { ...mod, shift: true }), platform)
    assert.equal(route.command, undefined)
    assert.equal(route.consume, false)
  })
}

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: plain Backspace and Delete suppress native menu shortcuts so Sketch deletes once`, () => {
    for (const key of ['Backspace', 'Delete']) {
      const down = input(key, { code: key })
      assert.deepEqual(nativeShortcutRoute(down, platform, 'sketch'), { suppressMenu: true, consume: false })
      assert.equal(nativeShortcutRoute({ ...down, isAutoRepeat: true }, platform, 'sketch').suppressMenu, true)
      assert.deepEqual(nativeShortcutRoute({ ...down, type: 'keyUp' }, platform, 'sketch'), { suppressMenu: false, consume: false })
      // Shift+Delete/Backspace is still a renderer-owned variant (Delete and Heal).
      assert.equal(nativeShortcutRoute({ ...down, shift: true }, platform, 'figma').suppressMenu, true)

      const commands = [], menus = []
      let prevented = 0
      const consumed = forwardNativeEditorShortcut({ preventDefault() { prevented++ } }, down, {
        platform, interfaceMode: 'sketch', sendCommand: command => commands.push(command),
        setIgnoreMenuShortcuts: value => menus.push(value),
      })
      assert.equal(consumed, false)
      assert.equal(prevented, 0)
      assert.deepEqual(commands, [])
      assert.deepEqual(menus, [true])
    }
  })
}

test('Sketch Control+P is host-owned on macOS only so Win/Linux keep Ctrl+P for Preview Prototype', () => {
  const control = { control: true, meta: false }
  assert.equal(sketchPixelPreviewShortcut(input('p', control), 'sketch', 'darwin'), true)
  assert.equal(sketchPixelPreviewShortcut(input('p', { ...control, meta: true }), 'sketch', 'darwin'), false)
  assert.equal(sketchPixelPreviewShortcut(input('p', control), 'figma', 'darwin'), false)
  const commands = []
  let prevented = 0
  forwardNativeEditorShortcut({ preventDefault() { prevented++ } }, input('p', control), {
    platform: 'darwin', interfaceMode: 'sketch', sendCommand: command => commands.push(command), setIgnoreMenuShortcuts() {},
  })
  assert.deepEqual(commands, ['toggle-pixel-preview'])
  assert.equal(prevented, 1)

  for (const platform of ['linux', 'win32']) {
    assert.equal(sketchPixelPreviewShortcut(input('p', control), 'sketch', platform), false)
    assert.equal(sketchPixelPreviewShortcut(input('p', control), 'figma', platform), false)
    const route = nativeShortcutRoute(input('p', control), platform, 'sketch')
    assert.equal(route.suppressMenu, false)
    assert.equal(route.consume, false)
    assert.equal(route.command, undefined)
    const nativeCommands = []
    let nativePrevented = 0
    forwardNativeEditorShortcut({ preventDefault() { nativePrevented++ } }, input('p', control), {
      platform, interfaceMode: 'sketch', sendCommand: command => nativeCommands.push(command), setIgnoreMenuShortcuts() {},
    })
    assert.deepEqual(nativeCommands, [])
    assert.equal(nativePrevented, 0)
  }
})

test('#5438 shortcut overrides defer the macOS Control+P host route and stale chords', () => {
  const controlP = input('p', { control: true })
  const overrides = { 'toggle-pixel-preview': 'Mod+Shift+J' }
  assert.equal(sketchPixelPreviewShortcut(controlP, 'sketch', 'darwin', overrides), false)
  const commands = []
  let prevented = 0
  forwardNativeEditorShortcut({ preventDefault() { prevented++ } }, controlP, {
    platform: 'darwin', interfaceMode: 'sketch', shortcutOverrides: overrides,
    sendCommand: command => commands.push(command), setIgnoreMenuShortcuts() {},
  })
  assert.deepEqual(commands, [])
  assert.equal(prevented, 0)
  const replacement = input('J', { meta: true, shift: true })
  assert.deepEqual(nativeShortcutRoute(replacement, 'darwin', 'sketch', 'us-qwerty', false, overrides), { suppressMenu: true, consume: false })
  const renameOverrides = { rename: 'Mod+Alt+R' }
  assert.deepEqual(nativeShortcutRoute(input('r', { meta: true }), 'darwin', 'sketch', 'us-qwerty', false, renameOverrides), { suppressMenu: true, consume: false })
})

test('a macOS-only menu chord carries its non-macOS form instead of dying on Windows', async () => {
  assert.equal(crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', 'darwin'), 'Control+Command+M')
  assert.equal(crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', 'win32'), 'CmdOrCtrl+Alt+M')
  assert.equal(crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', 'linux'), 'CmdOrCtrl+Alt+M')
  assert.throws(() => crossPlatformAccelerator(undefined, 'CmdOrCtrl+Alt+M'), TypeError)
  assert.throws(() => crossPlatformAccelerator('Control+Command+M', undefined), TypeError)
  // The Figma-mode mask item is the only Command chord reachable off macOS, and
  // it must name a modifier Windows understands. The remaining Command chords
  // live in sketchMenu branches that only exist on macOS.
  const menuTemplate = await readFile(new URL('../src/app-menu-template.mjs', import.meta.url), 'utf8')
  assert.match(menuTemplate, /label: 'Use as Mask', accelerator: crossPlatformAccelerator\('Control\+Command\+M', 'CmdOrCtrl\+Alt\+M', platform\)/)
})

test('#2688: Win/Linux Sketch Ctrl+Shift+A is not hijacked as select-inverse and shortcut recording suppresses all native interception', () => {
  for (const platform of ['win32', 'linux']) {
    const sketchShiftA = nativeShortcutRoute(input('A', { code: 'KeyA', control: true, shift: true }), platform, 'sketch')
    assert.deepEqual(sketchShiftA, { suppressMenu: true, consume: false })
  }
  for (const platform of ['darwin', 'win32', 'linux']) {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    for (const ev of [
      input('d', mod),
      input('g', mod),
      input('z', mod),
      input('c', mod),
      input('v', mod),
      input('a', mod),
      input(',', { ...mod, code: 'Comma' }),
      input('c', { ...mod, alt: true, code: 'KeyC' }),
      input('r', { ...mod, shift: true, code: 'KeyR' }),
    ]) {
      const commands = []
      let prevented = 0
      const consumed = forwardNativeEditorShortcut({ preventDefault() { prevented++ } }, ev, {
        platform,
        interfaceMode: 'sketch',
        recordingShortcut: true,
        sendCommand: c => commands.push(c),
        setIgnoreMenuShortcuts() {},
      })
      assert.equal(consumed, false)
      assert.equal(prevented, 0)
      assert.deepEqual(commands, [])
    }
  }
})

test('#4983: custom shortcut overrides defer native interception for both rebound sources and target chords', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    const overrides = { duplicate: 'Mod+Shift+D', 'toggle-lock': 'Mod+G' }
    // Default duplicate chord (Mod+D) is overridden -> defer to renderer.
    const dupRoute = nativeShortcutRoute(input('d', mod), platform, 'figma', 'us-qwerty', false, overrides)
    assert.deepEqual(dupRoute, { suppressMenu: true, consume: false })
    // Mod+G is claimed by toggle-lock override -> do not fire native group.
    const groupRoute = nativeShortcutRoute(input('g', mod), platform, 'figma', 'us-qwerty', false, overrides)
    assert.deepEqual(groupRoute, { suppressMenu: true, consume: false })
    // Unrelated Mod+C still routes natively.
    const copyRoute = nativeShortcutRoute(input('c', mod), platform, 'figma', 'us-qwerty', false, overrides)
    assert.equal(copyRoute.command, 'copy')
    assert.equal(copyRoute.consume, true)
  }
})

test('#7677 inherited input keys never act as commands and explicit unbinding removes accelerators', async()=>{
  const { nativeAcceleratorFromShortcut, resolveNativeAccelerator, shortcutComboSignature }=await import('../src/keyboard-shortcuts.mjs')
  for (const key of ['constructor','__proto__']) for(const extra of [{},{shift:true},{alt:true}]) {
    const route=nativeShortcutRoute({type:'keyDown',key,code:key,meta:true,...extra},'darwin')
    assert.equal(route.consume,false)
    assert.equal(route.command,undefined)
  }
  for (const value of ['',null]) assert.equal(resolveNativeAccelerator('undo','CmdOrCtrl+Z',{shortcutOverrides:{undo:value}}),undefined)
  assert.equal(nativeAcceleratorFromShortcut('Mod+Meta+Z','darwin'),undefined)
  assert.equal(shortcutComboSignature('Mod+Meta+Z','darwin'),undefined)
  const backquote=nativeShortcutRoute({type:'keyDown',key:'~',code:'Backquote',meta:true},'darwin','figma','us-qwerty',false,{undo:'Mod+`'})
  assert.equal(backquote.suppressMenu,true)
})
