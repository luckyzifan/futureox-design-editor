import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  allowedPatterns,
  createPluginRuntimeNetwork,
  createPluginUiNavigationPolicy,
  createPluginUiNetwork,
} from '../src/plugin-ui-network.mjs'
import {
  acceleratorSignature,
  isNativeShortcutCombo,
  nativeSettingsAccelerator,
  nativeShortcutRoute,
  sketchPixelPreviewShortcut,
} from '../src/keyboard-shortcuts.mjs'
import {
  DEFAULT_FIGMA_REVIEW,
  DEFAULT_FIGMA_VIEW,
  parseEditHistory,
  parseInterfaceModeUpdate,
  parseShortcutOverrides,
  parseSketchViewOptions,
} from '../src/interface-menu-state.mjs'

function incoming({ status = 200, headers = {}, bytes = Buffer.from('ok') } = {}) {
  return Object.assign(Readable.from([bytes]), { statusCode: status, headers })
}

test('#8112 plugin-ui-network: blocks abbreviated/octal/hex IPv4 and fails closed on invalid allowedDomains', () => {
  for (const bad of [
    'https://127.1',
    'https://0177.0.0.1',
    'https://0x7f000001',
    'https://2130706433',
  ]) {
    assert.deepEqual(allowedPatterns([bad]), [])
    const policy = createPluginUiNavigationPolicy([bad])
    assert.equal(policy.allows(bad), false)
    assert.equal(policy.allows('https://127.0.0.1'), false)
  }

  // Non-array, > 40 entries, and non-string entries fail closed by throwing instead of silently empty policy
  assert.throws(() => createPluginUiNavigationPolicy('https://example.test'))
  assert.throws(() => createPluginUiNavigationPolicy([123]))
  assert.throws(
    () => createPluginUiNavigationPolicy(Array.from({ length: 41 }, (_, i) => `https://d${i}.example.test`)),
  )
})

test('#8112 plugin-ui-network: rejects non-Latin-1 and lone-surrogate request headers before transport', async () => {
  let opened = 0
  const service = createPluginUiNetwork(['https://api.example.test'], {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: () => { opened += 1 },
  })
  await assert.rejects(() => service.fetch({
    url: 'https://api.example.test/data',
    method: 'GET',
    headers: { 'x-bad-latin1': 'ok\u0100' },
  }))
  await assert.rejects(() => service.fetch({
    url: 'https://api.example.test/data',
    method: 'GET',
    headers: { 'x-bad-surrogate': 'ok\ud800' },
  }))
  assert.equal(opened, 0)
  service.close()
})

test('#8112 plugin-ui-network: rejects multi-value/non-digit Content-Length and caps runtime maxBodyBytes', async () => {
  // Exceeding 16 MiB cap fails closed immediately at constructor validation
  assert.throws(() => createPluginRuntimeNetwork({
    allowedDomains: ['https://api.example.test'],
    maxBodyBytes: 64 * 1024 * 1024,
  }), TypeError)

  const runtime = createPluginRuntimeNetwork({
    allowedDomains: ['https://api.example.test'],
    maxBodyBytes: 16 * 1024 * 1024,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request(_address, _options, callback) {
      const outgoing = new EventEmitter()
      outgoing.end = () => {
        callback(incoming({ headers: { 'content-length': '10, 20' } }))
      }
      return outgoing
    },
  })
  await assert.rejects(() => runtime.fetch({ url: 'https://api.example.test/x', method: 'GET' }))

  const nonDigit = createPluginRuntimeNetwork({
    allowedDomains: ['https://api.example.test'],
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request(_address, _options, callback) {
      const outgoing = new EventEmitter()
      outgoing.end = () => {
        callback(incoming({ headers: { 'content-length': '12abc' } }))
      }
      return outgoing
    },
  })
  await assert.rejects(() => nonDigit.fetch({ url: 'https://api.example.test/x', method: 'GET' }))

  // At the 16 MiB cap, a 17 MiB declared Content-Length fails closed
  const capped = createPluginRuntimeNetwork({
    allowedDomains: ['https://api.example.test'],
    maxBodyBytes: 16 * 1024 * 1024,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request(_address, _options, callback) {
      const outgoing = new EventEmitter()
      outgoing.end = () => {
        callback(incoming({ headers: { 'content-length': String(17 * 1024 * 1024) } }))
      }
      return outgoing
    },
  })
  await assert.rejects(() => capped.fetch({ url: 'https://api.example.test/big', method: 'GET' }))
})

test('#8112 keyboard-shortcuts: enforces modifier order, primary modifier, CmdOrCtrl++, open-settings override, Dead/Process, and shortcutProfile', () => {
  assert.equal(isNativeShortcutCombo('Shift+A', 'darwin'), false)
  assert.equal(isNativeShortcutCombo('Shift+Mod+K', 'darwin'), false)
  assert.equal(isNativeShortcutCombo('Mod+Shift+K', 'darwin'), true)

  assert.equal(acceleratorSignature('CmdOrCtrl++', 'darwin'), 'Meta|+')
  assert.equal(acceleratorSignature('CmdOrCtrl++', 'win32'), 'Ctrl|+')
  assert.equal(acceleratorSignature('CmdOrCtrl+Shift++', 'darwin'), 'Meta+Shift|+')

  // Rebinding open-settings away from Mod+, must stop default Mod+, from routing to settings
  const defaultRoute = nativeShortcutRoute(
    { type: 'keyDown', key: ',', code: 'Comma', meta: true, control: false, alt: false, shift: false, isAutoRepeat: false, isComposing: false },
    'darwin',
    'figma',
    'us-qwerty',
    false,
    { 'open-settings': 'Mod+Alt+,' },
  )
  assert.notEqual(defaultRoute.command, 'settings')

  // Dead and Process IME keys never trigger Sketch pixel preview shortcut
  assert.equal(sketchPixelPreviewShortcut({ type: 'keyDown', key: 'Dead', code: 'KeyP', control: true, meta: false, alt: false, shift: false, isAutoRepeat: false, isComposing: false }, 'sketch', 'darwin'), false)
  assert.equal(sketchPixelPreviewShortcut({ type: 'keyDown', key: 'Process', code: 'KeyP', control: true, meta: false, alt: false, shift: false, isAutoRepeat: false, isComposing: false }, 'sketch', 'darwin'), false)

  // Sketch UI + figma-like shortcutProfile + de-qwertz must drop native settings accelerator
  assert.equal(nativeSettingsAccelerator('sketch', 'de-qwertz', 'figma-like'), undefined)
  assert.equal(nativeSettingsAccelerator('sketch', 'de-qwertz', 'sketch-like'), 'CmdOrCtrl+,')
})

test('#8112 interface-menu-state: isolates mode payloads, validates shortcutOverrides/stack enums, and cleans Bidi/C1/surrogates', () => {
  const baseSketch = {
    sketchView: { selection: true },
    sketchThumbnailChecked: null,
    sketchStackState: null,
    sketchSharedStyleState: null,
    sketchFrameOrder: null,
    sketchLibrarySwap: null,
    sketchLibraryEdit: null,
  }
  const current = {
    interfaceMode: 'figma',
    shortcutProfile: 'figma-like',
    shortcutOverrides: {},
    figmaView: DEFAULT_FIGMA_VIEW,
    figmaReview: DEFAULT_FIGMA_REVIEW,
    ...baseSketch,
    sketchPause: null,
    editHistory: { canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' },
  }

  // Cross-mode fields must fail closed with TypeError
  assert.throws(() => parseInterfaceModeUpdate({ mode: 'figma', sketchView: { selection: true } }, current), TypeError)
  assert.throws(() => parseInterfaceModeUpdate({ mode: 'figma', sketchPause: null }, current), TypeError)
  assert.throws(() => parseInterfaceModeUpdate({ mode: 'sketch', figmaView: { pixelGrid: true } }, current), TypeError)
  assert.throws(() => parseInterfaceModeUpdate({ mode: 'sketch', figmaReview: { comments: true } }, current), TypeError)

  const validSketchView = {
    commandBar: 'Mod+K',
    selection: false,
    highlight: false,
    guides: false,
    comments: false,
    resolved: false,
  }
  // Valid mode-isolated update succeeds
  const validSketch = parseInterfaceModeUpdate({ mode: 'sketch', sketchView: validSketchView }, current)
  assert.equal(validSketch.mode, 'sketch')
  assert.equal(validSketch.sketch.sketchView.selection, false)

  // shortcutOverrides rejects opacity-digit, bare Shift, out-of-order modifiers, and duplicate signatures
  assert.throws(() => parseShortcutOverrides({ 'opacity-digit': 'Mod+1' }, 'darwin'), TypeError)
  assert.throws(() => parseShortcutOverrides({ duplicate: 'Shift+D' }, 'darwin'), TypeError)
  assert.throws(() => parseShortcutOverrides({ duplicate: 'Shift+Mod+D' }, 'darwin'), TypeError)
  assert.throws(() => parseShortcutOverrides({ duplicate: 'Mod+K', copy: 'Meta+K' }, 'darwin'), TypeError)
  assert.deepEqual(parseShortcutOverrides({ duplicate: 'Mod+Shift+D' }, 'darwin'), { duplicate: 'Mod+Shift+D' })

  // parseStack rejects invalid enum values
  assert.throws(() => parseSketchViewOptions({ ...validSketchView, stack: { align: 'not-valid' } }, baseSketch, 'darwin'), TypeError)
  assert.throws(() => parseSketchViewOptions({ ...validSketchView, stack: { justify: 'invalid-justify' } }, baseSketch, 'darwin'), TypeError)
  assert.throws(() => parseSketchViewOptions({ ...validSketchView, stack: { wrapAlignment: 'bad-wrap' } }, baseSketch, 'darwin'), TypeError)

  // Bidi, C1, line separator, and lone surrogates are stripped in edit history
  const history = parseEditHistory({
    canUndo: true,
    canRedo: false,
    undoLabel: 'Move \u202e\u0085\u2028\ud800box',
  })
  assert.equal(history.undoLabel.includes('\u202e'), false)
  assert.equal(history.undoLabel.includes('\u0085'), false)
  assert.equal(history.undoLabel.includes('\u2028'), false)
  assert.equal(history.undoLabel.includes('\ud800'), false)
})
