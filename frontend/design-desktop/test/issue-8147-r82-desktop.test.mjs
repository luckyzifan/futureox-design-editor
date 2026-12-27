import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildSketchManifestAdmission,
  validateSketchCommandIndex,
  validateSketchManifestSubset,
} from '../src/sketch-manifest-admission.mjs'
import {
  buildApplicationMenuTemplate,
  linuxCommandMenu,
  settingsMenuItem,
} from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'
import {
  detectSystemLocale,
  localizeNativeMenu,
  resolveSystemLocale,
} from '../src/native-locale.mjs'

function collectMenuLabels(items, out = []) {
  for (const item of items ?? []) {
    if (!item || typeof item !== 'object') continue
    if (typeof item.label === 'string') out.push(item.label)
    if (Array.isArray(item.submenu)) collectMenuLabels(item.submenu, out)
  }
  return out
}

test('#8147 sketch-manifest-admission rejects prototype keys, unsafe chars, drive paths, 256KiB bypass, and contradictory zero-byte subsets', () => {
  const badManifestPayloads = [
    { name: 'Ok', identifier: '__proto__', commands: [{ name: 'Run', identifier: 'run', script: 'cmd.js' }] },
    { name: 'Bad\u007fName', identifier: 'ok.id', commands: [{ name: 'Run', identifier: 'run', script: 'cmd.js' }] },
    { name: 'Bad\u202EName', identifier: 'ok.id', commands: [{ name: 'Run', identifier: 'run', script: 'cmd.js' }] },
    { name: 'Bad\uD800Name', identifier: 'ok.id', commands: [{ name: 'Run', identifier: 'run', script: 'cmd.js' }] },
    { name: 'Drive', identifier: 'ok.id', commands: [{ name: 'Run', identifier: 'run', script: 'C:/evil.js' }] },
  ]
  for (const raw of badManifestPayloads) {
    assert.equal(buildSketchManifestAdmission(raw).ok, false)
  }

  const badIndices = [
    { total: 1, originalManifestBytes: 128, truncated: false, commands: [{ identifier: '__proto__', name: 'Run', script: 'cmd.js', handler: 'onRun' }] },
    { total: 1, originalManifestBytes: 128, truncated: false, commands: [{ identifier: 'cmd', name: 'Bad\u202E', script: 'cmd.js', handler: 'onRun' }] },
    { total: 1, originalManifestBytes: 128, truncated: false, commands: [{ identifier: 'cmd', name: 'Bad\uD800', script: 'cmd.js', handler: 'onRun' }] },
    { total: 1, originalManifestBytes: 128, truncated: false, commands: [{ identifier: 'cmd', name: 'Run', script: 'C:/evil.js', handler: 'onRun' }] },
  ]
  for (const idx of badIndices) {
    assert.equal(validateSketchCommandIndex(idx).ok, false)
  }

  // Caller-supplied originalManifestBytes: 0 must never bypass the 256 KiB scan cap.
  const oversize = {
    name: 'Huge',
    identifier: 'huge.plugin',
    description: 'x'.repeat(270 * 1024),
    commands: [{ name: 'Run', identifier: 'run', script: 'cmd.js' }],
  }
  const blocked = buildSketchManifestAdmission(oversize, { originalManifestBytes: 0 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'plugin_too_large')

  // Contradictory zero-admitted / zero-byte subset must fail closed.
  assert.equal(validateSketchManifestSubset({
    total: 10,
    admitted: 0,
    omitted: 10,
    manifestBytes: 0,
    originalManifestBytes: 0,
    page: null,
    pageCount: null,
    pageSize: 40,
  }), null)
})

test('#8147 app-menu-template respects settings shortcutOverrides/profile, guards missing sketchView, and forwards reportWindowError', () => {
  const overridden = settingsMenuItem({
    platform: 'darwin',
    interfaceMode: 'figma',
    figmaKeyboardLayout: 'us-qwerty',
    shortcutOverrides: { 'open-settings': 'Mod+Shift+,' },
    sendCommand: () => {},
  })
  assert.equal(overridden.accelerator, 'CmdOrCtrl+Shift+,')
  assert.equal(overridden.registerAccelerator, false)

  const cleared = settingsMenuItem({
    platform: 'darwin',
    interfaceMode: 'figma',
    figmaKeyboardLayout: 'us-qwerty',
    shortcutOverrides: { 'open-settings': '' },
    sendCommand: () => {},
  })
  assert.equal(cleared.accelerator, undefined)
  assert.equal(cleared.registerAccelerator, false)

  const decoupled = settingsMenuItem({
    platform: 'darwin',
    interfaceMode: 'figma',
    figmaKeyboardLayout: 'de-qwertz',
    shortcutProfile: 'sketch-like',
    sendCommand: () => {},
  })
  assert.equal(decoupled.accelerator, 'CmdOrCtrl+,')

  // Missing sketchView or non-string commandBar must not crash Sketch menu construction.
  for (const sketchView of [undefined, null, { commandBar: 123 }, { commandBar: null }]) {
    const viewMenu = buildViewMenu({
      platform: 'darwin',
      figmaMenu: false,
      sketchMenu: true,
      sketchView: sketchView ?? {},
      sendCommand: () => {},
    })
    const template = buildApplicationMenuTemplate({
      platform: 'darwin',
      interfaceMode: 'sketch',
      interfaceLocale: 'en',
      sketchMenu: true,
      figmaMenu: false,
      sketchView,
      viewMenu,
      sendCommand: () => {},
      openFromFileMenu: async () => {},
    })
    assert.ok(Array.isArray(template) && template.length > 0)
  }

  // linuxCommandMenu accepts and forwards reportWindowError safely.
  const rows = linuxCommandMenu({
    platform: 'linux',
    interfaceMode: 'sketch',
    interfaceLocale: 'zh-CN',
    sketchView: undefined,
    reportWindowError: () => {},
  })
  assert.ok(Array.isArray(rows) && rows.length > 0)
})

test('#8147 native-locale translates all 15 previously missing zh-CN menu items, skips null items, and scans full system languages', () => {
  const missingLabels = [
    'Window', 'Settings…', 'Code Connect…', 'Mask Image',
    'Animation', 'Slide', 'Easing', 'Scrolling', 'Scroll Viewport', 'Visibility',
    'Names', 'Roles', 'Cities', 'Local Avatars', 'Tile Patterns',
  ]
  const direct = localizeNativeMenu(missingLabels.map(label => ({ label })), 'zh-CN', 'sketch')
  for (let i = 0; i < missingLabels.length; i++) {
    assert.notEqual(direct[i].label, missingLabels[i], `expected zh-CN translation for ${missingLabels[i]}`)
  }

  // Also verify real Figma and Sketch menu templates have none of those 15 raw English labels in zh-CN.
  for (const mode of ['figma', 'sketch']) {
    const sketchMenu = mode === 'sketch'
    const figmaMenu = mode === 'figma'
    const viewMenu = buildViewMenu({
      platform: 'darwin',
      figmaMenu,
      sketchMenu,
      sketchView: { commandBar: 'Mod+K' },
      sendCommand: () => {},
    })
    const menu = buildApplicationMenuTemplate({
      platform: 'darwin',
      interfaceMode: mode,
      interfaceLocale: 'zh-CN',
      sketchMenu,
      figmaMenu,
      sketchView: { commandBar: 'Mod+K' },
      viewMenu,
      sendCommand: () => {},
      openFromFileMenu: async () => {},
    })
    const labels = new Set(collectMenuLabels(menu))
    for (const leaked of missingLabels) {
      assert.equal(labels.has(leaked), false, `${mode} zh-CN menu leaked untranslated English item: ${leaked}`)
    }
  }

  // Null / undefined menu entries are skipped without throwing.
  const sanitized = localizeNativeMenu([null, undefined, { label: 'File' }], 'zh-CN')
  assert.equal(sanitized.length, 1)
  assert.equal(sanitized[0].label, '文件')

  // detectSystemLocale scans beyond index 0; resolveSystemLocale validates fallback.
  assert.equal(
    detectSystemLocale({ getLocale: () => '', getPreferredSystemLanguages: () => ['fr-FR', 'zh-Hans-CN'] }),
    'zh-CN',
  )
  assert.equal(
    detectSystemLocale({ getLocale: () => 'fr-FR', getPreferredSystemLanguages: () => ['fr-FR', 'zh-Hans-CN'] }),
    'zh-CN',
  )
  assert.equal(resolveSystemLocale('', 'fr-INVALID'), 'zh-CN')
  assert.equal(resolveSystemLocale('', 'en'), 'en')
})
