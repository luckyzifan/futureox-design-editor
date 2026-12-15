import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { nativeShortcutRoute, forwardNativeEditorShortcut } from '../src/keyboard-shortcuts.mjs'
import { settingsMenuItem } from '../src/app-menu-template.mjs'
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const app = read('../../design-client/src/App.tsx'), css = read('../../design-client/src/styles.css')
for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: Settings shortcut is forwarded once and respects IME/repeat/modifiers`, () => {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    const input = { type:'keyDown', key:',', ...mod }
    assert.equal(nativeShortcutRoute(input,platform).command,'settings')
    for (const extra of [{isComposing:true},{keyCode:229},{isAutoRepeat:true},{shift:true},{alt:true},{meta:true,control:true},{type:'keyUp'}]) assert.equal(nativeShortcutRoute({...input,...extra},platform).command,undefined)
    let count=0, prevented=0
    forwardNativeEditorShortcut({preventDefault(){prevented++}},input,{platform,sendCommand(cmd){assert.equal(cmd,'settings');count++},setIgnoreMenuShortcuts(){}})
    assert.equal(count,1); assert.equal(prevented,1)
  })
  test(`${platform}: German Figma comma reaches the renderer with native menu handling suppressed`, () => {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    const input = { type: 'keyDown', key: ',', code: 'Comma', ...mod }
    const ignored = []
    const context = {
      platform, interfaceMode: 'figma', figmaKeyboardLayout: 'de-qwertz',
      sendCommand: command => assert.fail(`Unexpected native command ${command}`),
      setIgnoreMenuShortcuts: value => ignored.push(value),
    }
    for (const extra of [{}, { isAutoRepeat: true }, { isComposing: true }, { type: 'keyUp' }])
      assert.equal(forwardNativeEditorShortcut({ preventDefault: () => assert.fail('Electron consumed renderer input') }, { ...input, ...extra }, context), false)
    assert.deepEqual(ignored, [true, true, true, true])
    assert.equal(nativeShortcutRoute(input, platform, 'sketch', 'de-qwertz').command, 'settings')
  })
}
test('preload passes only supported commands, including Settings, and unsubscribes', () => {
  let bridge;const listeners=new Map()
  vm.runInNewContext(read('../src/preload.cjs'),{process:{argv:[]},require(name){assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld(_name,value){bridge=value}},ipcRenderer:{on(k,f){listeners.set(k,f)},removeListener(k){listeners.delete(k)},invoke(){return Promise.resolve({})}}}}})
  const seen=[],stop=bridge.onCommand(c=>seen.push(c)),listener=listeners.get('design-desktop:command')
  listener({},'settings');listener({},'arbitrary-shell');assert.deepEqual(seen,['settings']);stop();assert.equal(listeners.size,0)
})
test('native menu Settings remains clickable and leaves German Figma comma available', () => {
  const source=read('../src/app-menu-template.mjs')
  assert.equal([...source.matchAll(/^\s{8}settingsMenuItem\(\{ platform, interfaceMode, interfaceLocale, figmaKeyboardLayout, sendCommand \}\),$/gm)].length, 2,
    'both macOS and Win/Linux Settings menu items must use the shared builder')
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const [interfaceMode, figmaKeyboardLayout, accelerator] of [
      ['figma', 'us-qwerty', 'CmdOrCtrl+,'], ['figma', 'de-qwertz', undefined], ['sketch', 'de-qwertz', 'CmdOrCtrl+,'],
    ]) {
      for (const interfaceLocale of ['zh-CN', 'en']) {
        let sent
        const menu = settingsMenuItem({ platform, interfaceMode, interfaceLocale, figmaKeyboardLayout, sendCommand(c) { sent = c } })
        menu.click()
        assert.equal(sent, 'settings')
        if (platform === 'linux' && interfaceLocale === 'zh-CN' && accelerator) {
          // Chromium would paint the accelerator as the English key name "Comma";
          // the literal comma stays with the label and the renderer still routes Ctrl+,.
          assert.equal(menu.label, '设置…  Ctrl+,')
          assert.equal(menu.accelerator, undefined)
          assert.equal(menu.preserveLabel, true)
        } else {
          assert.equal(menu.label, 'Settings… / 设置')
          assert.equal(menu.accelerator, accelerator)
          assert.equal(menu.registerAccelerator, false)
        }
      }
    }
  }
})
test('Settings retains text despite shared icon-only header styling and uses distinct gear', () => {
  const rule=css.match(/\.editor-shell \.header-right > \.app-settings-button \{([^}]+)\}/)?.[1]
  assert.ok(rule);assert.match(rule,/font-size:\s*12px/);assert.match(rule,/flex-shrink:\s*0/)
  assert.ok(css.indexOf('.editor-shell .header-right > .app-settings-button')>css.indexOf('.editor-shell .header-right > button'))
  assert.match(app,/<SettingsIcon size=\{16\} \/><span>\{panelText\.settingsTitle\}<\/span>/)
  assert.match(app,/正在处理设计文件，完成后可打开设置/)
})
test('all Settings routes share the guarded callback with current Home dependencies', () => {
  // Do not couple callback extraction to dependency order or an exact dependency list.
  const { dependencies } = settingsCallback()
  for (const dependency of ['ready', 'switching', 'desktopStatus.transitioning', 'editor', 'showHome']) {
    assert.ok(dependencies.includes(dependency), `missing Settings dependency: ${dependency}`)
  }
  assert.match(app,/if \(name === 'settings'\) \{ openSettings\(\); return \}/)
  assert.match(app,/e.key === ','[\s\S]*?e.preventDefault\(\); openSettings\(\); return/)
  assert.match(app,/onClick=\{openSettings\}/)
})

function settingsCallback() {
  const match = app.match(/^  const openSettings = useCallback\(\(\) => \{([\s\S]*?)^  \}, \[([^\]]*)\]\)/m)
  assert.ok(match, 'production openSettings callback must be present')
  return { body: match[1], dependencies: match[2].split(',').map(value => value.trim()) }
}

// Execute the production shortcut/open callbacks without mounting a renderer.
// These are behavior/source contracts, not a browser visibility or Electron GUI test.
function settingsHarness({ platform = 'mac', target = { tagName: 'INPUT' }, ready = true,
  showHome = false, switching = false, transitioning = false, interactionActive = false, modal = false,
  commit = true, largeDocument = false, source = false, germanFigmaKeyboard = false } = {}) {
  const calls = []
  const { body } = settingsCallback()
  // Execute only the Settings prefix, not later save/open/editor shortcut branches.
  const shortcutBody = app.match(/^    const shortcut = \(e: KeyboardEvent\) => \{([\s\S]*?^      \})/m)?.[1]
  assert.ok(shortcutBody, 'production Settings shortcut prefix must be present')
  const open = Function('ready', 'showHome', 'switching', 'desktopStatus', 'editor', 'modalOwnsKeyboard', 'document', 'commitPendingEdits', 'setMenu', 'setShowSettings', body)
  const openSettings = () => open(ready, showHome, switching, { transitioning }, { interactionActive }, focused => {
    assert.equal(focused, target); calls.push('modal-check'); return modal
  }, { activeElement: target }, () => { calls.push('commit'); return commit }, value => { assert.equal(value, false); calls.push('close-menu') }, value => { assert.equal(value, true); calls.push('open-settings') })
  const shortcut = Function('e', 'shortcutPlatform', 'openSettings', 'largeDocument', 'source', 'germanFigmaKeyboard', shortcutBody)
  return { calls, openSettings, dispatch(extra = {}) {
    shortcut({ key: ',', metaKey: platform === 'mac', ctrlKey: platform !== 'mac', target,
      preventDefault() { calls.push('prevent'); }, ...extra }, () => platform, openSettings, largeDocument, source, germanFigmaKeyboard)
  } }
}
for (const platform of ['mac', 'windows', 'linux']) {
  test(`${platform}: focused text control commits before opening Settings via renderer fallback`, () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'contenteditable']) {
      const harness = settingsHarness({ platform, target: { tagName } })
      harness.dispatch()
      assert.deepEqual(harness.calls, ['prevent', 'modal-check', 'commit', 'close-menu', 'open-settings'])
    }
  })
  test(`${platform}: renderer Settings shortcut ignores IME, held keys, modifiers and consumed events`, () => {
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { shiftKey: true },
      { altKey: true }, { metaKey: true, ctrlKey: true }, { defaultPrevented: true }, { key: '<' },
      { metaKey: false, ctrlKey: false }]) {
      const harness = settingsHarness({ platform }); harness.dispatch(extra)
      assert.deepEqual(harness.calls, [], JSON.stringify(extra))
    }
  })
}
test('focused modal and uncommittable edits never open Settings or close the current menu', () => {
  const modal = settingsHarness({ modal: true }); modal.dispatch()
  assert.deepEqual(modal.calls, ['prevent', 'modal-check'])
  const pending = settingsHarness({ commit: false }); pending.dispatch()
  assert.deepEqual(pending.calls, ['prevent', 'modal-check', 'commit'])
  // The native-menu command uses the same guarded callback without a DOM key event.
  const nativeModal = settingsHarness({ modal: true }); nativeModal.openSettings()
  assert.deepEqual(nativeModal.calls, ['modal-check'])
})
test('renderer Settings fallback never steals German Figma comma from its current owner', () => {
  const harness = settingsHarness({ germanFigmaKeyboard: true })
  harness.dispatch()
  assert.deepEqual(harness.calls, [])
})
test('Home and editor Settings explicitly obey ready and transition branches', () => {
  for (const showHome of [false, true]) for (const ready of [false, true]) for (const transitioning of [false, true]) {
    const state = { showHome, ready, transitioning }
    // Home may open Settings before editor readiness, even during initial transition.
    // Once the editor is ready, transitions block Settings on either surface.
    const allowed = ready ? !transitioning : showHome
    for (const route of ['dispatch', 'openSettings']) {
      const harness = settingsHarness(state); harness[route]()
      const expected = route === 'dispatch' ? ['prevent'] : []
      if (allowed) expected.push('modal-check', 'commit', 'close-menu', 'open-settings')
      assert.deepEqual(harness.calls, expected, JSON.stringify({ ...state, route }))
    }
  }
})
test('Home and editor preserve switching, interaction, modal and pending-edit guards', () => {
  const contexts = [{ showHome: false, ready: true }, { showHome: true, ready: true },
    { showHome: true, ready: false }, { showHome: true, ready: false, transitioning: true }]
  for (const context of contexts) for (const [guard, expected] of [
    [{ switching: true }, []], [{ interactionActive: true }, []],
    [{ modal: true }, ['modal-check']], [{ commit: false }, ['modal-check', 'commit']],
  ]) for (const route of ['dispatch', 'openSettings']) {
    const harness = settingsHarness({ ...context, ...guard }); harness[route]()
    assert.deepEqual(harness.calls, [...(route === 'dispatch' ? ['prevent'] : []), ...expected],
      JSON.stringify({ ...context, ...guard, route }))
  }
})
test('loading, switching and active interaction block shortcut opens before any commit or modal mutation', () => {
  for (const state of [{ ready: false }, { switching: true }, { transitioning: true }, { interactionActive: true }]) {
    const harness = settingsHarness(state); harness.dispatch()
    assert.deepEqual(harness.calls, ['prevent'])
    const native = settingsHarness(state); native.openSettings(); assert.deepEqual(native.calls, [])
  }
  const button = app.match(/<button type="button" className="app-settings-button"[\s\S]*?<\/button>/)?.[0]
  assert.ok(button); assert.match(button, /disabled=\{!ready \|\| switching \|\| desktopStatus.transitioning\}/)
  assert.match(button, /正在处理设计文件，完成后可打开设置/)
})
test('collapsed Inspector CSS leaves Settings in the full-width window header', () => {
  const hide = css.match(/\.editor-shell\.chrome-hide-inspector \.header-right \{([^}]+)\}/)?.[1]
  assert.ok(hide)
  assert.match(css, /\.editor-shell > \.editor-header \{[^}]*display:\s*flex[^}]*grid-column:\s*1 \/ -1/)
  assert.match(css, /\.editor-shell \.editor-header \.header-right \{[^}]*justify-content:\s*flex-end/)
  const minimized = css.match(/\.editor-shell\.chrome-minimized\.chrome-hide-inspector \{([^}]+)\}/)?.[1]
  assert.ok(minimized); assert.match(minimized, /grid-template-columns:\s*0 0 minmax\(0, 1fr\) 0/)
  const settingsRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].includes('.app-settings-button'))
  assert.ok(settingsRules.length >= 2)
  for (const [, selector, declarations] of settingsRules.filter(([, selector]) => !selector.trim().endsWith('span'))) assert.doesNotMatch(declarations, /display:\s*none|visibility:\s*hidden|font-size:\s*0(?:px)?\b/)
  assert.match(css, /\.editor-shell \.header-right > \.app-settings-button \{[^}]*font-size:\s*12px[^}]*flex-shrink:\s*0[^}]*white-space:\s*nowrap/)
})
test('Electron minimum-width and compact-header contracts preserve Settings label exception', async () => {
  const { fitWindowState } = await import('../src/window-state.mjs')
  const display = { workArea: { x: 0, y: 0, width: 1440, height: 900 } }
  const fitted = fitWindowState({ version: 1, bounds: { x: 0, y: 0, width: 700, height: 700 } }, [display], display)
  assert.equal(fitted.minWidth, 1000); assert.equal(fitted.bounds.width, 1000)
  // The desktop minimum keeps the save status readable and lets its label shrink.
  const saveStatus = css.match(/\.editor-shell \.header-right \.save-status \{([^}]+)\}/)?.[1]
  assert.match(saveStatus, /font-size:\s*10px/)
  assert.match(saveStatus, /flex:\s*0 1 auto/)
  assert.match(css, /\.editor-shell \.header-right \.save-status \.save-status-label \{[^}]*text-overflow:\s*ellipsis/)
  assert.match(css, /\.editor-shell \.header-right > button \{[^}]*font-size:\s*0/)
  assert.match(css, /\.editor-shell \.header-right > \.app-settings-button \{[^}]*font-size:\s*12px/)
  // Small physical displays may be narrower than desktop minimum; mobile header remains right-aligned.
  const small = { workArea: { x: 0, y: 0, width: 800, height: 700 } }
  assert.equal(fitWindowState(undefined, [small], small).minWidth, 800)
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.editor-shell(?::where\(:not\(\[data-docked-sketch-compact\]\)\))? \.editor-header \.header-right \{[^}]*width:\s*auto/)
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.editor-shell(?::where\(:not\(\[data-docked-sketch-compact\]\)\))? \.header-right \.save-status \{[^}]*display:\s*none/)
})
