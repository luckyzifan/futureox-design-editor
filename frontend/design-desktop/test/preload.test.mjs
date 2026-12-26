import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { deflateSync } from 'node:zlib'

const filename = process.env.CORE_DESKTOP_TEST_SOURCE
  ? new URL('preload.cjs', process.env.CORE_DESKTOP_TEST_SOURCE)
  : new URL('../src/preload.cjs', import.meta.url)
const source = await readFile(filename, 'utf8')
function load(argv = [], reply = { status: 'ok' }, window, webUtils, platform) {
  const events = new EventEmitter()
  const calls = []
  let api
  const ipcRenderer = Object.assign(events, {
    postMessage: (...args) => calls.push(args),
    invoke: async (...args) => {
      calls.push(args)
      return reply
    },
  })
  const contextBridge = {
    exposeInMainWorld: (name, value) => {
      assert.equal(name, 'coreDesktop')
      api = value
    },
  }
  const context = vm.createContext({
    process: platform === undefined ? { argv } : { argv, platform }, window,
    require: (name) => {
      assert.equal(name, 'electron', 'Sandboxed preload must load no filesystem/process library')
      return { ipcRenderer, contextBridge, webUtils }
    },
  })
  vm.runInContext(source, context, { filename: String(filename), timeout: 1000 })
  return { api, events, calls, context }
}

test('preload exposes the native startup locale from a single supported value', () => {
  for (const locale of ['en', 'zh-CN']) {
    assert.equal(load([`--core-interface-locale=${locale}`]).api.initialInterfaceLocale, locale)
  }
  for (const args of [[], ['--core-interface-locale=de'], ['--core-interface-locale=zh-CN', '--core-interface-locale=en']]) {
    assert.equal(load(args).api.initialInterfaceLocale, undefined)
  }
})

test('preload exposes a frozen narrow API and no Node, raw IPC, filesystem, or shell handle', async () => {
  const { api, context, calls } = load()
  assert.equal(Object.isFrozen(api), true)
  assert.deepEqual(
    Object.keys(api).sort(),
    [
      'version',
      'platform',
      'plugins',
      'setAppearance',
      'getSystemAppearance',
      'onSystemAppearanceChange',
      'prototypePreview',
      'assistantWindow',
      'petConfigure',
      'petEvent',
      'onPetStatus',
      'onPowerState',
      'powerState',
      'onDisplayFrequency',
      'onGpuProcessGone',
      'diagnostics',
      'automation',
      'initialInterfaceLocale',
      'setInterfaceLocale',
      'setWindowTitle',
      'setInterfaceMode',
      'setEditorMenuState',
      'setEditHistory',
      'setSketchViewOptions',
      'setPixelPreview',
      'setSketchSmartLayoutPause',
      'setFigmaReviewVisibility',
      'setFigmaViewOptions',
      'setFigmaKeyboardLayout',
      'setFigmaPropertyLabels',
      'setShortcutOverrides',
      'setShortcutProfile',
      'setShortcutRecording',
      'setGuidesLocked',
      'setSavingPreferences',
      'setProgressBar',
      'clearRepresentedFile',
      'listPrinters',
      'printDocument',
      'cancelPrintDocument',
      'rendererReady',
      'openExternalLink',
      'revealWorkspaceLibrary',
      'workspace',
      'workspaceRoot',
      'source',
      'live',
      'clipboard',
      'pickScreenColor',
      'pickedFileExists',
      'designAi',
      'imageSegmentation',
      'designAgent',
      'designSkills',
      'designKnowledge',
      'designMemory',
      'makeKits',
      'localCodebase',
      'designAttachments',
      'codeConnect',
      'externalMcp',
      'fonts',
      'performTextCommand',
      'renderPolicy',
      'renderDiagnostics',
      'renderDiagnosticsDetail',
      'preparation',
      'documentCodec',
      'listCatalog',
      'selectCatalogDirectory',
      'scanCatalogDirectory',
      'openCatalogFile',
      'openDocument',
      'openFileDialog',
      'pickImageFiles',
      'pickFontFiles',
      'pickFiles',
      'openPickedFile',
      'onSketchDownload',
      'inspectSketch',
      'sketchSession',
      'largeDocument',
      'memory',
      'openPendingDocument',
      'openPendingImport',
      'acceptDocument',
      'reloadDocument',
      'releaseDocument',
      'onFileAccess',
      'onFileDialogState',
      'saveDocument',
      'saveDocumentDeflate',
      'exportProductFile',
      'exportPdfSet',
      'exportAssetFolder',
      'exportAssetsDirectory',
      'saveExportFile',
      'saveExportFolder',
      'startExportDrag',
      'revealExport',
      'revealPickedFile',
      'speechToText',
      'readRecovery',
      'reclaimMemory',
      'acceptRecovery',
      'writeRecovery',
      'writeRecoveryDeflate',
      'clearRecovery',
      'recentItems',
      'openRecent',
      'clearRecentDocuments',
      'requestWindowClose',
      'quitApplication',
      'setDirty',
      'acknowledgeClose',
      'respondToClose',
      'onCloseRequested',
      'onCloseCancelled',
      'onDeepLink',
      'onCommand',
      'nativeRender',
      'nativeRenderStats',
      'videoEncode',
    ].sort(),
  )
  assert.equal(Object.isFrozen(api.designAi),true)
  assert.deepEqual(Object.keys(api.designAi).sort(),['cancel','configure','run','status'])
  assert.equal(Object.isFrozen(api.imageSegmentation),true)
  assert.deepEqual(Object.keys(api.imageSegmentation).sort(),['cancel','removeBackground','status'])
  assert.equal(Object.isFrozen(api.assistantWindow), true)
  assert.deepEqual(Object.keys(api.assistantWindow).sort(), ['close', 'open', 'subscribe', 'update'])
  await api.assistantWindow.open({ locale: 'en' })
  assert.deepEqual(calls.at(-1), ['design-desktop:assistant-open', { locale: 'en' }])
  await api.assistantWindow.update({ locale: 'en' })
  assert.deepEqual(calls.at(-1), ['design-desktop:assistant-update', { locale: 'en' }])
  await api.assistantWindow.close()
  assert.deepEqual(calls.at(-1), ['design-desktop:assistant-close', undefined])
  assert.equal(Object.isFrozen(api.memory), true)
  assert.deepEqual(Object.keys(api.memory).sort(), ['onPressure'])
  assert.equal(api.version, 1)
  for (const key of [
    'require',
    'process',
    'ipcRenderer',
    'send',
    'invoke',
    'fs',
    'exec',
    'shell',
  ]) {
    assert.equal(Object.hasOwn(api, key), false)
  }
  assert.equal(api.process, undefined)
})

test('assistant window subscription forwards undo and plan-dismiss events from the detached window', () => {
  const { api, events } = load()
  const received = []
  assert.throws(() => api.assistantWindow.subscribe(null), /Expected a callback/)
  const unsubscribe = api.assistantWindow.subscribe(value => received.push(value))
  const send = value => events.emit('design-desktop:assistant-event', { sender: { secret: true } }, value)
  send({ kind: 'undo' })
  send({ kind: 'plan-dismiss' })
  send({ kind: 'prompt', text: 'hi' })
  send({ kind: 'draft', text: 'd' })
  send({ kind: 'stop' })
  send({ kind: 'permission-decision', decision: 'allow' })
  send({ kind: 'write-decision', allow: true })
  send({ kind: 'closed' })
  send({ kind: 'unknown' })
  send(null)
  assert.deepEqual(received, [
    { kind: 'undo' }, { kind: 'plan-dismiss' }, { kind: 'prompt', text: 'hi' },
    { kind: 'draft', text: 'd' }, { kind: 'stop' }, { kind: 'permission-decision', decision: 'allow' },
    { kind: 'write-decision', allow: true }, { kind: 'closed' },
  ])
  unsubscribe()
  unsubscribe()
  send({ kind: 'undo' })
  assert.equal(received.length, 8)
  assert.equal(events.listenerCount('design-desktop:assistant-event'), 0)
})

test('Code Connect host methods use fixed desktop IPC channels and stay frozen', async () => {
  const { api, calls } = load()
  assert.equal(Object.isFrozen(api.codeConnect), true)
  assert.deepEqual(Object.keys(api.codeConnect).sort(), ['list', 'remove', 'save'])
  await api.codeConnect.list({ documentId: 'doc-1' })
  await api.codeConnect.save({ documentId: 'doc-1' })
  await api.codeConnect.remove({ documentId: 'doc-1' })
  assert.deepEqual(calls, [
    ['design-desktop:code-connect-list', { documentId: 'doc-1' }],
    ['design-desktop:code-connect-save', { documentId: 'doc-1' }],
    ['design-desktop:code-connect-remove', { documentId: 'doc-1' }],
  ])
})

test('Figma keyboard layout updates use the fixed desktop IPC channel', async () => {
  const { api, calls } = load()
  for (const layout of ['de-qwertz', 'us-qwerty']) {
    assert.deepEqual(await api.setFigmaKeyboardLayout(layout), { status: 'ok' })
  }
  assert.deepEqual(calls, [
    ['design-desktop:set-figma-keyboard-layout', 'de-qwertz'],
    ['design-desktop:set-figma-keyboard-layout', 'us-qwerty'],
  ])
})

test('shortcut profile updates use the fixed desktop IPC channel', async () => {
  const { api, calls } = load()
  for (const profile of ['figma-like', 'sketch-like']) {
    assert.deepEqual(await api.setShortcutProfile(profile), { status: 'ok' })
  }
  assert.deepEqual(calls, [
    ['design-desktop:set-shortcut-profile', 'figma-like'],
    ['design-desktop:set-shortcut-profile', 'sketch-like'],
  ])
})

test('Figma property label updates use the fixed desktop IPC channel', async () => {
  const { api, calls } = load()
  for (const visible of [true, false]) {
    assert.deepEqual(await api.setFigmaPropertyLabels(visible), { status: 'ok' })
  }
  assert.deepEqual(calls, [
    ['design-desktop:set-figma-property-labels', true],
    ['design-desktop:set-figma-property-labels', false],
  ])
})

test('picked FD uses Chromium file provenance and refuses renderer-supplied paths', async () => {
  const diskFile = {}
  const fakeFile = {}
  const { api, calls } = load([], { status: 'ok' }, undefined, {
    getPathForFile(value) {
      if (value === diskFile) return '/approved/example.fd'
      if (value === fakeFile) return ''
      throw new TypeError('not a File')
    },
  })
  await assert.rejects(api.openPickedFile(fakeFile), /请选择本机/)
  assert.throws(() => api.openPickedFile('/arbitrary/path.fd'), /not a File/)
  assert.deepEqual(calls, [])
  await api.openPickedFile(diskFile)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'design-desktop:open-picked-fd')
  assert.equal(calls[0][1].path, '/approved/example.fd')
})

test('preload request methods map only to the fixed desktop IPC allowlist', async () => {
  const { api, calls } = load()
  const cases = [
    ['petConfigure', 'pet-configure', 'active'],
    ['setAppearance', 'appearance-set', 'dark'],
    ['getSystemAppearance', 'appearance-get', undefined],
    ['petEvent', 'pet-event', 'save'],
    ['rendererReady', 'renderer-ready', undefined],
    ['revealWorkspaceLibrary', 'workspace-reveal-library', { id: 'document' }],
    ['listCatalog', 'catalog-list', undefined],
    ['selectCatalogDirectory', 'catalog-select', undefined],
    ['scanCatalogDirectory', 'catalog-scan', { directoryHandle: 'opaque' }],
    ['openCatalogFile', 'catalog-open', { directoryHandle: 'opaque', fileId: 'file' }],
    ['openDocument', 'open', undefined],
    ['openFileDialog', 'open-file-dialog', undefined],
    ['pickFiles', 'pick-files', { filters: [{ name: 'Images', extensions: ['png'] }], multiple: true }],
    ['inspectSketch', 'sketch-inspect', undefined],
    ['openPendingDocument', 'open-pending', undefined],
    ['acceptDocument', 'document-accept', { handle: '10000000-0000-0000-0000-000000000001' }],
    ['saveDocument', 'save', { documentJson: '{"test":true}', saveAs: true }],
    ['exportProductFile', 'export-product-file', { kind: 'fd', filename: 'design.fd', bytes: Uint8Array.of(70, 88) }],
    ['exportPdfSet', 'export-pdf-set', { filename: 'design.pdf', files: [] }],
    ['exportAssetFolder', 'export-asset-folder', { filename: 'design-assets.zip', bytes: Uint8Array.of(80, 75) }],
    ['exportAssetsDirectory', 'export-assets-directory', { entries: [{ path: 'mdpi/icon.png', bytes: Uint8Array.of(137, 80, 78, 71) }] }],
    ['saveExportFile', 'save-export-file', { defaultName: 'card.png', bytes: Uint8Array.of(137, 80, 78, 71) }],
    ['saveExportFolder', 'save-export-folder', { files: [{ relativeName: 'card@1x.png', bytes: Uint8Array.of(137, 80) }] }],
    ['startExportDrag', 'export-drag-start', { files: [{ filename: 'card.png', bytes: Uint8Array.of(137, 80, 78, 71) }] }],
    ['revealExport', 'reveal-export', { token: '10000000-0000-0000-0000-000000000003' }],
    ['revealPickedFile', 'picked-file-reveal', { token: '10000000-0000-0000-0000-000000000004' }],
    ['readRecovery', 'recovery-read', undefined],
    [
      'acceptRecovery',
      'recovery-accept',
      { recoveryHandle: '10000000-0000-0000-0000-000000000002' },
    ],
    ['writeRecovery', 'recovery-write', { documentJson: '{}' }],
    ['writeRecoveryDeflate', 'recovery-write', { documentDeflate: new Uint8Array(deflateSync('{}')) }],
    ['clearRecovery', 'recovery-clear', { recoveryHandle: '10000000-0000-0000-0000-000000000002' }],
    ['setDirty', 'dirty', true],
    ['acknowledgeClose', 'close-acknowledge', { requestId: 'fixture', state: 'awaiting-user' }],
    ['respondToClose', 'close-response', { requestId: 'fixture', allow: false }],
  ]
  for (const [name, channel, value] of cases) {
    assert.deepEqual(await api[name](value), { status: 'ok' })
    assert.deepEqual(calls.at(-1), [`design-desktop:${channel}`, value])
  }
  assert.equal(calls.length, cases.length)
})

test('command subscription strips IPC event, rejects invalid payloads and removes its own listener', () => {
  const { api, events } = load()
  const observed = []
  const event = { sender: { dangerous: 'never expose' } }
  const unsubscribe = api.onCommand((...args) => observed.push(args))
  const commands = ['plugins', 'copy-properties','paste-properties','select-matching','select-inverse',
    'select-properties','select-fill','select-stroke','select-effect','select-text','select-font','select-instance','new', 'new-page', 'open', 'openPending', 'save', 'saveAs', 'export-all-assets', 'export-png', 'export-fig', 'export-sketch', 'place-image', 'recover', 'zoomIn', 'zoomOut', 'zoom100', 'undo', 'redo', 'cut', 'copy', 'paste', 'copy-as-png', 'copy-as-svg', 'copy-as-css', 'copy-as-html', 'paste-to-replace', 'paste-over-selection', 'paste-in-place', 'select-all', 'duplicate', 'group', 'ungroup', 'delete', 'zoom-fit', 'zoom-selection', 'center-selection',
    'align-left', 'align-horizontal-center', 'align-right', 'align-top', 'align-vertical-center', 'align-bottom', 'distribute-horizontal', 'distribute-vertical']
  for (const command of commands) {
    events.emit('design-desktop:command', event, command)
  }
  assert.deepEqual(observed, commands.map((command) => [command]))
  for (const value of ['quit', 'exec', 'new-page ', 'New-page', { command: 'new-page' }, '', 'paste-over-selection ', 'Paste-over-selection', 'design-desktop:paste-over-selection', null, undefined, {}, { command: 'paste-over-selection' }, { toString: () => 'paste-over-selection' }, ['paste-over-selection'], ['open'], 1]) {
    events.emit('design-desktop:command', event, value)
  }
  assert.equal(observed.length, commands.length)
  unsubscribe()
  unsubscribe()
  assert.equal(events.listenerCount('design-desktop:command'), 0)
  events.emit('design-desktop:command', event, 'open')
  assert.equal(observed.length, commands.length)
})

test('Sketch native menu commands reach the renderer as admitted IDs only', () => {
  const { api, events } = load()
  const observed = []
  const unsubscribe = api.onCommand(value => observed.push(value))
  const commands = [
    'set-tool-frame', 'set-tool-rectangle', 'set-tool-ellipse', 'set-tool-line',
    'set-tool-pen', 'set-tool-text', 'set-tool-hotspot', 'set-tool-slice',
    'flip-horizontal', 'flip-vertical', 'create-component', 'detach-instance', 'sketch-detach-all-contents',
    'mask-selection', 'flatten', 'select-containing-symbol', 'edit-selection', 'rename',
    'bring-to-front', 'bring-forward', 'send-backward', 'send-to-back',
    'close-path', 'join-paths', 'reverse-order', 'rotate-copies', 'outline-stroke', 'convert-vector', 'boolean-add',
    'boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude', 'next-page', 'previous-page', 'command-search',
    'duplicate-behind', 'zoom-next-frame', 'zoom-previous-frame',
    'set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links', 'preview-prototype',
  ]
  for (const command of [...commands, 'set-tool-unregistered', ['close-path'], { command: 'edit-selection' }]) {
    events.emit('design-desktop:command', {}, command)
  }
  assert.deepEqual(observed, commands)
  unsubscribe()
})

test('close subscription strips event, validates requests, and independently cleans up callbacks', () => {
  const { api, events } = load()
  const observed = []
  const second = []
  const one = api.onCloseRequested((...args) => observed.push(args))
  const two = api.onCloseRequested((value) => second.push(value))
  const request = { requestId: 'test-request' }
  events.emit('design-desktop:close-request', { sender: 'private' }, request)
  assert.deepEqual(observed, [[request]])
  for (const value of [undefined, null, {}, 42, { requestId: 7 }]) {
    events.emit('design-desktop:close-request', {}, value)
  }
  assert.equal(observed.length, 1)
  one()
  assert.equal(events.listenerCount('design-desktop:close-request'), 1)
  events.emit('design-desktop:close-request', {}, request)
  assert.equal(observed.length, 1)
  assert.equal(second.length, 2)
  two()
  assert.equal(events.listenerCount('design-desktop:close-request'), 0)
})

test('close-cancelled subscription strips event, validates request ids and unsubscribes', () => {
  const { api, events } = load()
  const observed = []
  const stop = api.onCloseCancelled((...args) => observed.push(args))
  events.emit('design-desktop:close-cancelled', { sender: 'private' }, { requestId: 'req-1' })
  for (const value of [undefined, null, {}, { requestId: 7 }, { requestId: 'req-2', extra: true }]) {
    events.emit('design-desktop:close-cancelled', {}, value)
  }
  assert.deepEqual(observed, [[{ requestId: 'req-1' }]])
  stop()
  events.emit('design-desktop:close-cancelled', {}, { requestId: 'req-1' })
  assert.equal(observed.length, 1)
  assert.equal(events.listenerCount('design-desktop:close-cancelled'), 0)
})

test('subscriptions reject non-functions before registering any IPC listener', () => {
  const { api, events } = load()
  for (const method of ['onCommand', 'onCloseRequested', 'onCloseCancelled']) {
    for (const invalid of [undefined, null, 'callback', 1, {}]) {
      assert.throws(() => api[method](invalid), /Expected a callback/)
    }
  }
  assert.deepEqual(events.eventNames(), [])
})

test('render policy is captured from trusted preload argv and deeply frozen', () => {
  const argv = ['--core-cpu-only']
  const { api } = load(argv)
  assert.equal(api.renderPolicy.cpuOnly, true)
  assert.equal(Object.isFrozen(api.renderPolicy), true)
  argv.length = 0
  assert.equal(api.renderPolicy.cpuOnly, true)
  assert.throws(() => { api.renderPolicy.cpuOnly = false }, TypeError)
  assert.equal(load(['?cpuOnly=true']).api.renderPolicy.cpuOnly, false)
})

test('HDR display is an off-by-default host launch bit pinned into the render policy', () => {
  assert.equal(load().api.renderPolicy.hdrDisplay, false)
  assert.equal(load(['?hdrDisplay=true']).api.renderPolicy.hdrDisplay, false)
  const argv = ['--desktop-hdr-display']
  const { api } = load(argv)
  assert.equal(api.renderPolicy.hdrDisplay, true)
  assert.equal(Object.isFrozen(api.renderPolicy), true)
  argv.length = 0
  assert.equal(api.renderPolicy.hdrDisplay, true)
  assert.throws(() => { api.renderPolicy.hdrDisplay = false }, TypeError)
  // Value forms and duplicates fail closed before a bridge exists.
  for (const invalid of [['--desktop-hdr-display=1'], ['--desktop-hdr-display=false'],
    ['--desktop-hdr-display', '--desktop-hdr-display']])
    assert.throws(() => load(invalid), /--desktop-hdr-display/, invalid.join(' '))
})

test('image mips and atlas are off-by-default immutable host launch bits', () => {
  for (const [name, flag] of [['imageMips', '--desktop-image-mips'], ['imageAtlas', '--desktop-image-atlas']]) {
    assert.equal(load().api.renderPolicy[name], false)
    assert.equal(load([`?${name}=true`]).api.renderPolicy[name], false)
    const argv = [flag]
    const { api } = load(argv)
    assert.equal(api.renderPolicy[name], true)
    assert.equal(Object.isFrozen(api.renderPolicy), true)
    argv.length = 0
    assert.equal(api.renderPolicy[name], true)
    assert.throws(() => { api.renderPolicy[name] = false }, TypeError)
    for (const invalid of [[`${flag}=1`], [`${flag}=false`], [flag, flag]])
      assert.throws(() => load(invalid), new RegExp(flag), invalid.join(' '))
  }
})

test('display dither is an off-by-default host launch bit absent from a default policy', () => {
  assert.equal(Object.hasOwn(load().api.renderPolicy, 'displayDither'), false)
  assert.equal(Object.hasOwn(load(['?displayDither=true']).api.renderPolicy, 'displayDither'), false)
  const argv = ['--desktop-display-dither']
  const { api } = load(argv)
  assert.equal(api.renderPolicy.displayDither, true)
  assert.equal(Object.isFrozen(api.renderPolicy), true)
  argv.length = 0
  assert.equal(api.renderPolicy.displayDither, true)
  assert.throws(() => { api.renderPolicy.displayDither = false }, TypeError)
  // Value forms and duplicates fail closed before a bridge exists.
  for (const invalid of [['--desktop-display-dither=1'], ['--desktop-display-dither=false'],
    ['--desktop-display-dither', '--desktop-display-dither']])
    assert.throws(() => load(invalid), /--desktop-display-dither/, invalid.join(' '))
})

test('host display capability is forwarded as an advisory immutable snapshot', () => {
  const { api } = load([
    '--desktop-display-color-space=display-p3',
    '--desktop-display-depth-per-component=10',
    '--desktop-display-color-depth=30',
  ])
  assert.deepEqual({ ...api.renderPolicy.display }, { colorSpace: 'display-p3', depthPerComponent: 10, colorDepth: 30 })
  assert.equal(Object.isFrozen(api.renderPolicy.display), true)
  assert.throws(() => { api.renderPolicy.display.colorSpace = 'srgb' }, TypeError)
  // Unknown or malformed entries are dropped so the renderer keeps CSS behavior.
  assert.equal(Object.hasOwn(load().api.renderPolicy, 'display'), false)
  assert.equal(Object.hasOwn(load(['--desktop-display-color-space=rec2020']).api.renderPolicy, 'display'), false)
  assert.deepEqual(
    load(['--desktop-display-color-space=srgb', '--desktop-display-color-space=display-p3']).api.renderPolicy.display,
    undefined,
  )
  assert.equal(Object.hasOwn(load(['--desktop-display-depth-per-component=0']).api.renderPolicy, 'display'), false)
  assert.equal(Object.hasOwn(load(['--desktop-display-depth-per-component=10.5']).api.renderPolicy, 'display'), false)
  assert.equal(Object.hasOwn(load(['--desktop-display-color-depth=65']).api.renderPolicy, 'display'), false)
})

test('trusted display probe capability is forwarded only in its canonical form', () => {
  const digest = '0123456789abcdef'.repeat(4)
  const { api } = load([
    '--desktop-display-hdr-supported=1',
    '--desktop-display-hdr-enabled=0',
    '--desktop-display-bits-per-channel=10',
    '--desktop-display-sdr-white-nits=203',
    `--desktop-display-icc-sha256=${digest}`,
  ])
  assert.deepEqual({ ...api.renderPolicy.display }, {
    hdrSupported: true,
    hdrEnabled: false,
    bitsPerChannel: 10,
    sdrWhiteNits: 203,
    iccSha256: digest,
  })
  assert.equal(Object.isFrozen(api.renderPolicy.display), true)
  assert.throws(() => { api.renderPolicy.display.hdrEnabled = true }, TypeError)
  // Every non-canonical spelling is dropped, never coerced.
  for (const argv of [
    ['--desktop-display-hdr-supported=2'],
    ['--desktop-display-hdr-supported'],
    ['--desktop-display-hdr-enabled=true'],
    ['--desktop-display-bits-per-channel=0'],
    ['--desktop-display-bits-per-channel=65'],
    ['--desktop-display-sdr-white-nits=0'],
    ['--desktop-display-sdr-white-nits=100001'],
    ['--desktop-display-icc-sha256=' + 'A'.repeat(64)],
    ['--desktop-display-icc-sha256=' + 'a'.repeat(63)],
    ['--desktop-display-icc-sha256=' + 'a'.repeat(64), '--desktop-display-icc-sha256=' + 'b'.repeat(64)],
  ])
    assert.equal(Object.hasOwn(load(argv).api.renderPolicy, 'display'), false, argv.join(' '))
})

test('GPU cold-start budget is an optional immutable launch argument, outside the execution policy', () => {
  assert.equal(Object.hasOwn(load().api, 'gpuColdStartFallbackMs'), false)
  assert.equal(Object.hasOwn(load(['--core-cpu-only']).api, 'gpuColdStartFallbackMs'), false)
  for (const value of [1000, 8000, 29000]) {
    const argv = [`--core-gpu-cold-start-fallback-ms=${value}`]
    const { api } = load(argv)
    assert.equal(api.gpuColdStartFallbackMs, value)
    argv.length = 0
    assert.equal(api.gpuColdStartFallbackMs, value)
    assert.deepEqual(Object.keys(api).filter(key => key === 'gpuColdStartFallbackMs'), ['gpuColdStartFallbackMs'])
    assert.equal(Object.hasOwn(api.renderPolicy, 'gpuColdStartFallbackMs'), false)
  }
})

test('malformed or duplicate GPU cold-start arguments reject before exposing a bridge', () => {
  for (const argv of [
    ['--core-gpu-cold-start-fallback-ms='], ['--core-gpu-cold-start-fallback-ms=999'], ['--core-gpu-cold-start-fallback-ms=0'],
    ['--core-gpu-cold-start-fallback-ms=29001'], ['--core-gpu-cold-start-fallback-ms=08000'], ['--core-gpu-cold-start-fallback-ms=+8000'],
    ['--core-gpu-cold-start-fallback-ms=8000.0'], ['--core-gpu-cold-start-fallback-ms=8000 '],
    ['--core-gpu-cold-start-fallback-ms=8000', '--core-gpu-cold-start-fallback-ms=9000'],
  ]) assert.throws(() => load(argv), /--core-gpu-cold-start-fallback-ms/, argv.join(' '))
})

test('the CPU-picture-first flag is a bare launch argument, outside the execution policy', () => {
  assert.equal(Object.hasOwn(load().api, 'gpuColdStartReference'), false)
  assert.equal(Object.hasOwn(load(['--core-cpu-only']).api, 'gpuColdStartReference'), false)
  const argv = ['--core-gpu-cold-start-reference']
  const { api } = load(argv)
  assert.equal(api.gpuColdStartReference, true)
  argv.length = 0
  assert.equal(api.gpuColdStartReference, true)
  assert.deepEqual(Object.keys(api).filter(key => key === 'gpuColdStartReference'), ['gpuColdStartReference'])
  assert.equal(Object.hasOwn(api.renderPolicy, 'gpuColdStartReference'), false)
})

test('a valued or duplicate CPU-picture-first argument rejects before exposing a bridge', () => {
  for (const argv of [
    ['--core-gpu-cold-start-reference='], ['--core-gpu-cold-start-reference=on'], ['--core-gpu-cold-start-reference=off'],
    ['--core-gpu-cold-start-reference=1'], ['--core-gpu-cold-start-reference', '--core-gpu-cold-start-reference'],
  ]) assert.throws(() => load(argv), /--core-gpu-cold-start-reference/, argv.join(' '))
})

test('the Windows cold-start program flag is a bare launch argument outside renderPolicy', () => {
  assert.equal(Object.hasOwn(load().api, 'gpuColdStartPrograms'), false)
  assert.equal(Object.hasOwn(load(['--core-cpu-only']).api, 'gpuColdStartPrograms'), false)
  const argv = ['--core-gpu-cold-start-programs']
  const { api } = load(argv)
  assert.equal(api.gpuColdStartPrograms, true)
  argv.length = 0
  assert.equal(api.gpuColdStartPrograms, true)
  assert.equal(Object.hasOwn(api.renderPolicy, 'gpuColdStartPrograms'), false)
  for (const bad of [
    ['--core-gpu-cold-start-programs='], ['--core-gpu-cold-start-programs=on'], ['--core-gpu-cold-start-programs=1'],
    ['--core-gpu-cold-start-programs', '--core-gpu-cold-start-programs'],
  ]) assert.throws(() => load(bad), /--core-gpu-cold-start-programs/, bad.join(' '))
})

test('Windows preload rejects a widened native GPU ceiling', () => {
  const args = ['--core-gpu-budget-max-mib=8192', '--core-gpu-working-budget-mib=8192']
  const on = platform => load(args, undefined, undefined, undefined, platform).api.renderPolicy
  assert.throws(() => on('win32'), /Invalid trusted GPU budget ceiling/)
  assert.equal(on('linux').gpuWorkingBudgetMiB, 8192)
})

test('GPU working budget is an optional immutable launch argument, separate from CPU policy', () => {
  assert.deepEqual(Object.keys(load().api.renderPolicy), ['cpuOnly', 'hdrDisplay', 'imageMips', 'imageAtlas'])
  assert.equal(Object.hasOwn(load().api.renderPolicy, 'gpuWorkingBudgetMiB'), false)
  for (const value of [256, 1024, 4096]) {
    const argv = [`--core-gpu-working-budget-mib=${value}`]
    const { api } = load(argv)
    assert.equal(api.renderPolicy.gpuWorkingBudgetMiB, value)
    assert.equal(api.renderPolicy.cpuOnly, false)
    assert.equal(Object.isFrozen(api.renderPolicy), true)
    argv[0] = '--core-gpu-working-budget-mib=512'
    assert.equal(api.renderPolicy.gpuWorkingBudgetMiB, value)
    assert.throws(() => { api.renderPolicy.gpuWorkingBudgetMiB = 512 }, TypeError)
  }
  assert.equal(load(['--core-cpu-only', '--core-gpu-working-budget-mib=4096']).api.renderPolicy.cpuOnly, true)
  assert.equal(Object.hasOwn(load(['?gpuWorkingBudgetMiB=4096']).api.renderPolicy, 'gpuWorkingBudgetMiB'), false)
})

test('malformed or duplicate host GPU budget arguments reject before exposing a bridge', () => {
  for (const value of ['', 'auto', '256 ', '256\n', '4096\r\n', '0256', '+256', '-256', '256.0', '1e3', '0x100', '255', '4097', 'Infinity'])
    assert.throws(() => load([`--core-gpu-working-budget-mib=${value}`]), /core-gpu-working-budget-mib.*256.*4096/)
  assert.throws(() => load(['--core-gpu-working-budget-mib']), /core-gpu-working-budget-mib.*256.*4096/)
  assert.throws(() => load(['--core-gpu-working-budget-mib=256', '--core-gpu-working-budget-mib=4096']), /must occur once/)
})

test('host GPU adapter preference is immutable and rejects malformed launch values', () => {
  for (const argv of [[], ['--core-gpu-adapter-preference=auto'], ['?gpuAdapterPreference=discrete']]) {
    assert.equal(Object.hasOwn(load(argv).api.renderPolicy, 'gpuAdapterPreference'), false)
  }
  for (const preference of ['integrated', 'discrete']) {
    const { api } = load([`--core-gpu-adapter-preference=${preference}`])
    assert.equal(api.renderPolicy.gpuAdapterPreference, preference)
    assert.equal(Object.isFrozen(api.renderPolicy), true)
    assert.throws(() => { api.renderPolicy.gpuAdapterPreference = 'auto' }, TypeError)
  }
  for (const argv of [
    ['--core-gpu-adapter-preference'],
    ['--core-gpu-adapter-preference=high-performance'],
    ['--core-gpu-adapter-preference= integrated'],
    ['--core-gpu-adapter-preference=auto', '--core-gpu-adapter-preference=discrete'],
  ]) assert.throws(() => load(argv), /core-gpu-adapter-preference must occur once/)
})

test('tile frame budget and display frequency stay outside the frozen render policy', () => {
  assert.equal(Object.hasOwn(load().api.renderPolicy, 'tileFrameBudgetMs'), false)
  assert.equal(Object.hasOwn(load().api.renderPolicy, 'displayFrequencyHz'), false)
  // Present only when the host forwarded the launch argument.
  assert.equal(Object.hasOwn(load().api, 'tileFrameBudgetMs'), false)
  assert.equal(Object.hasOwn(load().api, 'displayFrequencyHz'), false)
  assert.equal(typeof load().api.onDisplayFrequency, 'function')
  for (const value of [1, 34]) {
    const argv = [`--core-tile-frame-budget-ms=${value}`]
    const { api } = load(argv)
    assert.equal(api.tileFrameBudgetMs, value)
    argv[0] = '--core-tile-frame-budget-ms=16'
    assert.equal(api.tileFrameBudgetMs, value)
    assert.throws(() => { api.tileFrameBudgetMs = 16 }, TypeError)
  }
  for (const value of [60, 120, 59.94, 119.88, 23.976, 60.5, 1000]) {
    const argv = [`--desktop-display-frequency=${value}`]
    const { api } = load(argv)
    assert.equal(api.displayFrequencyHz, value)
    assert.equal(Object.isFrozen(api), true)
    argv[0] = '--desktop-display-frequency=144'
    assert.equal(api.displayFrequencyHz, value)
    assert.throws(() => { api.displayFrequencyHz = 144 }, TypeError)
  }
})

test('malformed or duplicate tile frame budget and display frequency arguments reject before exposing a bridge', () => {
  for (const value of ['', 'auto', '0', '35', '08', '+8', '8.0', '8 ', 'abc', 'Infinity'])
    assert.throws(() => load([`--core-tile-frame-budget-ms=${value}`]), /core-tile-frame-budget-ms.*1.*34/, String(value))
  assert.throws(() => load(['--core-tile-frame-budget-ms=8', '--core-tile-frame-budget-ms=16']), /must occur once/)
  for (const value of [
    '', '0', '0.5', '1001', '1000.001', '060', '060.5', '+60', '-60', '+59.94', '-59.94',
    '60.0', '59.940', '59.9400', '23.9765', '60 ', ' 59.94', '59.94\n', '59.94e0', '1e2',
    '59.', '.94', 'abc', 'NaN', 'Infinity', '-Infinity', '060.0',
  ])
    assert.throws(() => load([`--desktop-display-frequency=${value}`]), /desktop-display-frequency.*1.*1000/, String(value))
  assert.throws(() => load(['--desktop-display-frequency']), /desktop-display-frequency.*1.*1000/)
  assert.throws(() => load(['--desktop-display-frequency=60', '--desktop-display-frequency=120']), /must occur once/)
  assert.throws(() => load(['--desktop-display-frequency=59.94', '--desktop-display-frequency=119.88']), /must occur once/)
})

test('display frequency pushes forward only validated decimals or undefined', () => {
  const { api, events } = load(['--desktop-display-frequency=59.94'])
  assert.equal(api.displayFrequencyHz, 59.94)
  const received = []
  const unsubscribe = api.onDisplayFrequency(value => received.push(value))
  const push = value => events.emit('design-desktop:display-frequency', {}, value)
  push(120)
  push(59.94)
  push(119.88)
  push(23.976)
  push(undefined)
  // Unknown refresh rate, out of range, too many decimals, wrong types:
  // dropped by the preload instead of reaching the renderer scheduler.
  push(0)
  push(1001)
  push(119.8801)
  push(120.00000762939453)
  push(Number.NaN)
  push(Number.POSITIVE_INFINITY)
  push(-60)
  push('120')
  push(null)
  push({})
  assert.deepEqual(received, [120, 59.94, 119.88, 23.976, undefined])
  unsubscribe()
  push(144)
  assert.equal(received.length, 5)
})


test('workspace, font and clipboard APIs are frozen fixed-method bridges', async () => {
  const { api, calls } = load()
  for (const key of ['workspace', 'fonts', 'clipboard']) assert.equal(Object.isFrozen(api[key]), true)
  for (const [name, channel] of [['list','workspace-list'],['open','workspace-open'],['nodes','workspace-nodes'],['commit','workspace-commit'],['trash','workspace-trash'],['revisions','workspace-revisions'],['restore','workspace-restore']]) {
    const value = { id: 'document' }
    await api.workspace[name](value)
    assert.deepEqual(calls.at(-1), [`design-desktop:${channel}`, value])
  }
  await api.clipboard.read(); assert.deepEqual(calls.at(-1), ['design-desktop:clipboard-read', undefined])
  await api.clipboard.write({ text: 'hello' }); assert.deepEqual(calls.at(-1), ['design-desktop:clipboard-write', {text:'hello'}])
  await api.fonts.list(); assert.deepEqual(calls.at(-1), ['design-desktop:fonts-list', undefined])
  await api.fonts.refresh(); assert.deepEqual(calls.at(-1), ['design-desktop:fonts-refresh', undefined])
  await api.openExternalLink({ url: 'https://example.com' }); assert.deepEqual(calls.at(-1), ['design-desktop:open-external-link', { url: 'https://example.com' }])
  await api.fonts.read({id:'font'}); assert.deepEqual(calls.at(-1), ['design-desktop:fonts-read', {id:'font'}])
  await api.workspace.reveal('/tmp/secret')
  assert.deepEqual(calls.at(-1), ['design-desktop:workspace-reveal', undefined])
  assert.equal(Object.isFrozen(api.source), true)
  assert.deepEqual(Object.keys(api.source).sort(), ['open', 'reveal', 'save'])
  const sourceSave = { id: 'document', documentJson: '{"name":"draft"}' }
  await api.source.save(sourceSave)
  assert.deepEqual(calls.at(-1), ['design-desktop:source-save', sourceSave])
  await api.source.open({ id: 'document' })
  assert.deepEqual(calls.at(-1), ['design-desktop:source-open', { id: 'document' }])
  await api.source.reveal({ id: 'document' })
  assert.deepEqual(calls.at(-1), ['design-desktop:source-reveal', { id: 'document' }])
  await api.performTextCommand('copy'); assert.deepEqual(calls.at(-1), ['design-desktop:text-command', 'copy'])
})

test('Sketch session preload is frozen and maps named methods without accepting open paths', async () => {
  const { api, calls } = load()
  assert.equal(Object.isFrozen(api.sketchSession), true)
  assert.deepEqual(Object.keys(api.sketchSession).sort(), ['close', 'leafFrame', 'open', 'preview', 'redo', 'rename', 'resizeLegacyContainer', 'saveAs', 'setLeafFrame', 'setTextOverride', 'status', 'textTargets', 'textValue', 'undo'])
  await api.sketchSession.open({ path: '/renderer/supplied.sketch' })
  const rename = { owner: { kernel_id: 'sketch' }, expectedRevision: 0, layerId: 'P', name: 'Name' }
  await api.sketchSession.rename(rename)
  const close = { owner: rename.owner, expectedRevision: 1, discard: false }
  await api.sketchSession.close(close)
  assert.deepEqual(calls, [ ['design-desktop:sketch-session-open', undefined], ['design-desktop:sketch-session-rename', rename], ['design-desktop:sketch-session-close', close] ])
  const query = { owner: rename.owner, expectedRevision: 1, layerId: 'R' }
  await api.sketchSession.leafFrame(query)
  const frame = { ...query, x: -1, y: 2, width: 10, height: 12 }
  await api.sketchSession.setLeafFrame(frame)
  assert.deepEqual(calls.slice(3), [['design-desktop:sketch-session-leaf-frame', query], ['design-desktop:sketch-session-set-leaf-frame', frame]])
  const text = { owner: rename.owner, expectedRevision: 1, instanceId: 'I', targetPath: 'G/T', text: 'New text' }
  await api.sketchSession.setTextOverride(text)
  assert.deepEqual(calls.at(-1), ['design-desktop:sketch-session-set-text-override', text])

})

test('local window API stays frozen and uses only fixed IPC methods',async()=>{
 const {api,calls,events}=load();assert.equal(Object.isFrozen(api.live),true);assert.deepEqual(Object.keys(api.live).sort(),['claimWrite','initial','mergeAllWindows','observe','onMergeAbort','onMergeCommit','onMergeRequest','openWindow','respondMerge'].sort());
 await api.live.initial();await api.live.observe({documentId:'d',viewHash:''});await api.live.openWindow({id:'d'});await api.live.claimWrite({id:'d'});
 await api.live.mergeAllWindows();await api.live.respondMerge({requestId:'req-1',ok:true,documents:[]});
 assert.deepEqual(calls.map(c=>c[0]),['design-desktop:live-initial','design-desktop:live-observe','design-desktop:live-new-window','design-desktop:live-claim-write','design-desktop:merge-all-windows','design-desktop:merge-response']);
 const requests=[];const stop=api.live.onMergeRequest(value=>requests.push(value));
 events.emit('design-desktop:merge-request',{}, {requestId:'req-1',extra:true});
 events.emit('design-desktop:merge-request',{}, {requestId:'../bad'});
 events.emit('design-desktop:merge-request',{}, {requestId:'req-1'});
 assert.deepEqual(requests,[{requestId:'req-1'}]);
 stop();
 events.emit('design-desktop:merge-request',{}, {requestId:'req-2'});
 assert.equal(requests.length,1);
})

test('memory pressure listener only forwards validated bounded host payloads and unsubscribes cleanly', () => {
  const { api, events } = load()
  const received = []
  const dispose = api.memory.onPressure(payload => received.push(payload))
  events.emit('design-desktop:memory-pressure', {}, { level: 'elevated', workingSetKiB: 900_000, documentId: 'secret' })
  events.emit('design-desktop:memory-pressure', {}, { level: 'unknown' })
  events.emit('design-desktop:memory-pressure', {}, null)
  assert.equal(received.length, 1)
  assert.deepEqual(Object.keys(received[0]), ['level'])
  assert.equal(received[0].level, 'elevated')
  assert.equal(Object.isFrozen(received[0]), true)
  dispose()
  events.emit('design-desktop:memory-pressure', {}, { level: 'over' })
  assert.equal(received.length, 1)
})

test('native render API is frozen, maps the fixed native-render channels, and stats fail safe to null', async () => {
  const { api, calls } = load()
  assert.equal(Object.isFrozen(api.nativeRender), true)
  assert.deepEqual(Object.keys(api.nativeRender).sort(), [
    'applyInteractionTransforms',
    'frame',
    'load',
    'motionAvailable',
    'onSharedTextureFrame',
    'patch',
    'stats',
    'stop',
  ])
  await api.nativeRender.load('{"schemaVersion":1}')
  await api.nativeRender.patch('{"nodes":{}}')
  await api.nativeRender.applyInteractionTransforms({ a: [1, 0, 0, 1, 4, 2] })
  await api.nativeRender.frame({ pageId: 'p', width: 8, height: 8, view: { x: 0, y: 0, zoom: 1 } }, 2)
  await api.nativeRender.stats()
  await api.nativeRender.stop()
  assert.deepEqual(calls.map((c) => c[0]), [
    'native-render:load',
    'native-render:patch',
    'native-render:interaction-transforms',
    'native-render:frame',
    'native-render:stats',
    'native-render:stop',
  ])
  // Absent electron.sharedTexture gracefully returns a no-op unsubscribe.
  assert.throws(() => api.nativeRender.onSharedTextureFrame(null), /Expected a callback/)
  const unsub = api.nativeRender.onSharedTextureFrame(() => {})
  assert.equal(typeof unsub, 'function')
  unsub()
  // The stub invoke answers { status: 'ok' } (no ok/gpu_memory): the stats
  // convenience must report absence rather than fabricate a breakdown.
  assert.equal(await api.nativeRenderStats(), null)
})

test('video encode preload is frozen and does not accept a filesystem path', async () => {
  const { api, calls } = load()
  assert.equal(Object.isFrozen(api.videoEncode), true)
  assert.deepEqual(Object.keys(api.videoEncode).sort(), ['decodeAudio', 'encode', 'status'])
  await api.videoEncode.status()
  await api.videoEncode.encode({ format: 'mp4', fps: 12, frames: [] })
  await api.videoEncode.decodeAudio({ format: 'mpa', bytes: new Uint8Array(12) })
  assert.deepEqual(calls.map(call => call[0]), [
    'design-desktop:video-encode-status', 'design-desktop:video-encode', 'design-desktop:video-decode-audio',
  ])
  assert.equal(calls[1][1].format, 'mp4')
  assert.equal(Object.hasOwn(calls[1][1], 'ffmpegPath'), false)
  assert.deepEqual(Object.keys(calls[2][1]).sort(), ['bytes', 'format'])
})


test('automation preload is frozen and routes only named IPC methods', async () => {
  const { api, calls } = load()
  const requests = {
    status: ['automation-status', false], config: ['automation-config', false],
    configure: ['automation-configure', true], auditHistory: ['automation-audit-history', true],
    storageStatus: ['automation-storage-status', false], enable: ['automation-enable', true],
    disable: ['automation-disable', false], copyConnection: ['automation-copy-connection', false],
    register: ['automation-register', true], recordEdit: ['automation-record-edit', true],
    respond: ['automation-response', true],
  }
  assert.equal(Object.isFrozen(api.automation), true)
  assert.deepEqual(Object.keys(api.automation).sort(), [...Object.keys(requests), 'onStatus', 'onRequest', 'onCancel'].sort())
  for (const key of ['require', 'process', 'ipcRenderer', 'send', 'invoke', 'fs', 'exec', 'shell']) {
    assert.equal(Object.hasOwn(api.automation, key), false)
  }
  const value = { requestId: 'test', channel: 'arbitrary-channel-must-not-be-used' }
  for (const [method, [channel, forwards]] of Object.entries(requests)) {
    assert.deepEqual(await api.automation[method](value), { status: 'ok' })
    assert.deepEqual(calls.at(-1), [`design-desktop:${channel}`, forwards ? value : undefined])
  }
  assert.equal(calls.length, Object.keys(requests).length)
  await api.automation.copyConnection('figma-stdio')
  assert.deepEqual(calls.at(-1), ['design-desktop:automation-copy-connection', 'figma-stdio'])
  await api.automation.copyConnection('figma-http')
  assert.deepEqual(calls.at(-1), ['design-desktop:automation-copy-connection', 'figma-http'])
  await api.automation.copyConnection('https://invalid.example')
  assert.deepEqual(calls.at(-1), ['design-desktop:automation-copy-connection', undefined])
  await api.automation.copyConnection('not-a-format')
  assert.deepEqual(calls.at(-1), ['design-desktop:automation-copy-connection', undefined])
})

test('automation subscriptions filter payloads, strip IPC events and independently unsubscribe', () => {
  const { api, events } = load()
  const cases = [
    ['onStatus', 'automation-status', [{ enabled: true }, { enabled: false }], [{}, { enabled: 1 }]],
    ['onRequest', 'automation-request', [{ requestId: 'a', kind: 'capabilities' }, { requestId: 'b', kind: 'execute' }], [{ requestId: 1, kind: 'execute' }, { requestId: 'x', kind: 'shell' }, {}]],
    ['onCancel', 'automation-cancel', [{ requestId: 'a' }], [{ requestId: 1 }, {}]],
  ]
  for (const [method, suffix, valid, invalid] of cases) {
    const channel = `design-desktop:${suffix}`
    assert.throws(() => api.automation[method](null), /Expected a callback/)
    assert.equal(events.listenerCount(channel), 0)
    const first = [], second = []
    const removeFirst = api.automation[method]((...args) => first.push(args))
    const removeSecond = api.automation[method]((...args) => second.push(args))
    const privateEvent = { sender: { secret: true } }
    for (const payload of [...invalid, null, undefined, 42]) events.emit(channel, privateEvent, payload)
    assert.deepEqual(first, [])
    for (const payload of valid) events.emit(channel, privateEvent, payload)
    assert.deepEqual(first, valid.map(value => [value]))
    assert.deepEqual(second, first)
    removeFirst(); removeFirst()
    assert.equal(events.listenerCount(channel), 1)
    events.emit(channel, privateEvent, valid[0])
    assert.equal(first.length, valid.length)
    assert.equal(second.length, valid.length + 1)
    removeSecond()
    assert.equal(events.listenerCount(channel), 0)
  }
})


test('workspace root selection is a frozen capability and never forwards renderer paths', async () => {
  const { api, calls } = load()
  assert.equal(Object.isFrozen(api.workspaceRoot), true)
  assert.deepEqual(Object.keys(api.workspaceRoot).sort(), ['activate', 'select', 'status', 'useDefault'])
  await api.workspaceRoot.status('/renderer/path')
  await api.workspaceRoot.select({ path: '/renderer/path' })
  await api.workspaceRoot.useDefault({ path: '/renderer/path' })
  await api.workspaceRoot.activate({ selectionId: 'opaque' })
  assert.deepEqual(calls, [
    ['design-desktop:workspace-root-status', undefined],
    ['design-desktop:workspace-root-select', undefined],
    ['design-desktop:workspace-root-default', undefined],
    ['design-desktop:workspace-root-activate', { selectionId: 'opaque' }],
  ])
})

 test('diagnostics API has only fixed read/write channels', async () => {
  const {api, calls} = load()
  assert.equal(Object.isFrozen(api.diagnostics), true)
  await api.diagnostics.read(); await api.diagnostics.write('safe-json')
  assert.deepEqual(calls, [['design-desktop:diagnostics-read', undefined], ['design-desktop:diagnostics-write', 'safe-json']])
 })

test('handled desktop failures notify diagnostics while storage failures do not recurse', async () => {
  const {api} = load([], {status:'error',code:'BACKEND_TIMEOUT',message:'private file path'})
  const records=[];const stop=api.diagnostics.onError(value=>records.push(value))
  await api.openDocument();await api.diagnostics.read();await api.diagnostics.write('{}')
  assert.equal(records.length,1);assert.equal(records[0].code,'BACKEND_TIMEOUT');assert.equal(records[0].message,undefined)
  stop();await api.openDocument();assert.equal(records.length,1)
})

test('pet health subscription validates payload, strips IPC event and unsubscribes', () => {
  const {api, events}=load(), received=[]
  const unsubscribe=api.onPetStatus(value=>received.push(value))
  events.emit('design-desktop:pet-status',{}, {mode:'active',phase:'starting',revision:1})
  events.emit('design-desktop:pet-status',{}, {mode:'active',phase:'ready',revision:2})
  events.emit('design-desktop:pet-status',{}, {mode:'off',phase:'unavailable',revision:3})
  events.emit('design-desktop:pet-status',{}, {mode:'active',phase:'unknown',revision:4})
  assert.equal(received.length,3)
  unsubscribe(); assert.equal(events.listenerCount('design-desktop:pet-status'),0)
})

test('power state subscription accepts only fixed host snapshots and unsubscribes', async () => {
  const { api, events, calls } = load(), received = []
  const unsubscribe = api.onPowerState(value => received.push(value))
  events.emit('design-desktop:power-state', {}, { version: 1, state: 'battery', adaptive: true })
  events.emit('design-desktop:power-state', {}, { version: 1, state: 'ac', adaptive: false })
  events.emit('design-desktop:power-state', {}, { version: 1, state: 'unknown', adaptive: true })
  events.emit('design-desktop:power-state', {}, { version: 2, state: 'battery', adaptive: true })
  events.emit('design-desktop:power-state', {}, { version: 1, state: 'charging', adaptive: true })
  events.emit('design-desktop:power-state', {}, { version: 1, state: 'battery', adaptive: 'yes' })
  events.emit('design-desktop:power-state', {}, { state: 'battery' })
  assert.deepEqual(received, [
    { version: 1, state: 'battery', adaptive: true },
    { version: 1, state: 'ac', adaptive: false },
    { version: 1, state: 'unknown', adaptive: true },
  ])
  unsubscribe(); assert.equal(events.listenerCount('design-desktop:power-state'), 0)
  assert.deepEqual(await api.powerState(), { status: 'ok' })
  assert.deepEqual(calls.at(-1), ['design-desktop:power-state', undefined])
})

test('plugin UI drop subscription forwards items and official files while rejecting malformed payloads', () => {
  const { api, events } = load()
  const received = []
  const unsubscribe = api.plugins.onUiDrop(value => received.push(value))
  const event = { sender: { secret: 'never exposed' } }
  const items = { clientX: 1, clientY: 2, items: [{ type: 'text/plain', data: 'a' }] }
  const files = { clientX: 3, clientY: 4, files: [{ name: 'content.svg', type: 'image/svg+xml', base64: 'PHN2Zz4=' }] }
  events.emit('design-desktop:plugin-ui-drop', event, { pluginDrop: items })
  events.emit('design-desktop:plugin-ui-drop', event, { pluginDrop: files })
  for (const value of [null, {}, { pluginDrop: {} }, { pluginDrop: { files: 'not-an-array' } }]) {
    events.emit('design-desktop:plugin-ui-drop', event, value)
  }
  assert.deepEqual(received, [{ pluginDrop: items }, { pluginDrop: files }])
  unsubscribe()
  events.emit('design-desktop:plugin-ui-drop', event, { pluginDrop: files })
  assert.equal(received.length, 2)
  assert.equal(events.listenerCount('design-desktop:plugin-ui-drop'), 0)
})

test('local plugin preload lists startup plugins and accepts only a grant launch', async () => {
  const { api, calls, events } = load()
  assert.equal(Object.isFrozen(api.plugins), true)
  assert.deepEqual(await api.plugins.list({ path: '/tmp/plugins' }), { status: 'ok' })
  assert.deepEqual(calls.at(-1), ['design-desktop:plugins-list', undefined])
  const seen = []
  const stop = api.plugins.onLaunch(value => seen.push(value))
  const grant = '00000000-0000-4000-8000-000000000001'
  assert.deepEqual(await api.plugins.reveal({ grant }), { status: 'ok' })
  assert.deepEqual(calls.at(-1), ['design-desktop:plugins-reveal', { grant }])
  events.emit('design-desktop:plugin-launch', { sender: { secret: true } }, { grant })
  events.emit('design-desktop:plugin-launch', {}, { grant, root: '/tmp/plugins' })
  events.emit('design-desktop:plugin-launch', {}, { grant: '../plugins' })
  events.emit('design-desktop:plugin-launch', {}, null)
  assert.deepEqual(seen, [{ grant }])
  stop()
  events.emit('design-desktop:plugin-launch', {}, { grant })
  assert.equal(seen.length, 1)
  assert.equal(events.listenerCount('design-desktop:plugin-launch'), 0)
})

test('terminal diagnostics is disabled unless explicit native launch flag is present',()=>{assert.equal(load().api.renderDiagnostics,false);assert.equal(load(['--core-render-diagnostics']).api.renderDiagnostics,true)})

test('detail mode is separately explicit',()=>{assert.equal(load().api.renderDiagnosticsDetail,false);assert.equal(load(['--core-render-diagnostics','--core-render-diagnostics-detail']).api.renderDiagnosticsDetail,true)})

test('document capacity is frozen trusted launch policy and cannot be supplied by a document request',()=>{
 const {api}=load(['--core-document-memory-bytes=1073741824'])
 assert.equal(api.documentCapacity.memoryBytes,1073741824)
 assert.equal(Object.isFrozen(api.documentCapacity),true)
 for(const value of ['0','Infinity','1073741824.5','-1','9007199254740992']) assert.throws(()=>load([`--core-document-memory-bytes=${value}`]))
 assert.throws(()=>load(['--core-document-memory-bytes=1073741824','--core-document-memory-bytes=1073741824']))
})

test('preload transfers one pose port only from its own window and issued session',async()=>{
 let handle
 const window={addEventListener(name,listener){if(name==='message')handle=listener}}
 const {api,calls}=load([],'session',window)
 const port={},send=(source,session)=>handle({source,data:{type:'futureox-terminal-port-v1',session},ports:[port]})
 assert.equal(api.preparation.terminalPortV1,true)
 send(window,'session');await api.preparation.open();send({},'session');send(window,'other')
 assert.equal(calls.length,1);send(window,'session');send(window,'session')
 assert.equal(calls.length,2);assert.equal(calls[1][0],'native-preparation:terminal-port');assert.equal(calls[1][2][0],port)
 await api.preparation.open();await api.preparation.close('session');send(window,'session');assert.equal(calls.length,4)
})

test('preload transfers one canvas patch port only from its own window and issued session',async()=>{
 let handle
 const window={addEventListener(name,listener){if(name==='message')handle=listener}}
 const {api,calls}=load([],'session',window)
 const port={},send=(source,session)=>handle({source,data:{type:'futureox-canvas-patch-port-v1',session},ports:[port]})
 assert.equal(api.preparation.canvasPatchPortV1,true)
 send(window,'session');await api.preparation.open();send({},'session');send(window,'other')
 assert.equal(calls.length,1);send(window,'session');send(window,'session')
 assert.equal(calls.length,2);assert.equal(calls[1][0],'native-preparation:canvas-patch-port');assert.equal(calls[1][2][0],port)
 await api.preparation.open();await api.preparation.close('session');send(window,'session');assert.equal(calls.length,4)
})

test('preload transfers one canvas compile port only from its own window and issued session',async()=>{
 let handle
 const window={addEventListener(name,listener){if(name==='message')handle=listener}}
 const {api,calls}=load([],'session',window)
 const port={},send=(source,session)=>handle({source,data:{type:'futureox-canvas-compile-port-v1',session},ports:[port]})
 assert.equal(api.preparation.canvasCompilePortV1,true)
 send(window,'session');await api.preparation.open();send({},'session');send(window,'other')
 assert.equal(calls.length,1);send(window,'session');send(window,'session')
 assert.equal(calls.length,2);assert.equal(calls[1][0],'native-preparation:canvas-compile-port');assert.equal(calls[1][2][0],port)
 await api.preparation.open();await api.preparation.close('session');send(window,'session');assert.equal(calls.length,4)
})

test('local design settings expose fixed method lists and dispatch through their named IPC channels', async () => {
  const { api, calls } = load()
  const services = [
    ['designSkills', 'design-skills', ['list', 'load', 'save', 'remove', 'toggle']],
    ['designKnowledge', 'design-knowledge', ['list', 'add', 'update', 'remove', 'search']],
    ['designMemory', 'design-memory', ['list', 'setEnabled', 'add', 'update', 'remove', 'clear', 'search']],
    ['externalMcp', 'external-mcp', ['list', 'upsert', 'importJson', 'remove', 'setTrust', 'connect', 'disconnect', 'call', 'cancel']],
  ]
  for (const [name, route, methods] of services) {
    assert.equal(Object.isFrozen(api[name]), true)
    assert.deepEqual(Object.keys(api[name]).sort(), methods.sort())
    await api[name].list()
    assert.deepEqual(calls.at(-1), ['design-desktop:' + route + '-list', undefined])
  }
})

test('layout and Figma view IPC channels stay narrow and forward complete state', async () => {
  const { api, calls } = load()
  assert.deepEqual(await api.setInterfaceMode('figma'), { status: 'ok' })
  assert.deepEqual(calls.at(-1), ['design-desktop:set-interface-mode', 'figma'])
  const state = {
    sketchView: { commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false },
    sketchPause: null,
    figmaView: { pixelGrid: true, layoutGrids: false, rulers: true, outlines: false, pixelPreview: false },
    figmaReview: { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true },
  }
  await api.setInterfaceMode('sketch', state)
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ['design-desktop:set-interface-mode', { mode: 'sketch', ...state }])
  await api.setFigmaViewOptions(state.figmaView)
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ['design-desktop:set-figma-view-options', state.figmaView])
})

test('Figma review visibility has an isolated IPC channel and independent native checkboxes', async () => {  const { api, calls } = load()
  const visibility = { comments: false, annotations: true }
  await api.setFigmaReviewVisibility(visibility)
  assert.deepEqual(calls, [['design-desktop:set-figma-review-visibility', visibility]])
  const { buildViewMenu } = await import('../src/application-menu.mjs')
  const commands = []
  const menu = buildViewMenu({ figmaMenu: true, figmaReview: visibility, sendCommand: command => commands.push(command) })
  const items = menu.submenu.filter(item => ['Show Comments', 'Show Annotations'].includes(item.label))
  assert.deepEqual(items.map(item => item.checked), [false, true])
  for (const item of items) item.click(item)
  assert.deepEqual(commands, ['figma-show-comments', 'figma-show-annotations'])
})

test('preload exposes only a known host platform for the Linux in-app top menu bar (#3399)', async () => {
  const linux = load([], undefined, undefined, undefined, 'linux')
  assert.equal(linux.api.platform, 'linux')
  await linux.api.linuxMenuModel()
  assert.deepEqual(linux.calls.at(-1), ['design-desktop:linux-menu-model', undefined])
  assert.equal('linuxMenuPopup' in linux.api, false, 'the Linux menu is renderer-owned; no native GTK popup bridge')
  assert.equal(load([], undefined, undefined, undefined, 'darwin').api.platform, 'darwin')
  assert.equal(load([], undefined, undefined, undefined, 'win32').api.platform, 'win32')
  assert.equal(load().api.platform, undefined)
  assert.equal(load([], undefined, undefined, undefined, 'freebsd').api.platform, undefined)
})

test('preload host import pickers use fixed kind markers on the import picker channel (#3412 #3430)', async () => {
  const { api, calls } = load()
  await api.pickImageFiles()
  assert.equal(calls.at(-1)[0], 'design-desktop:pick-import-files')
  assert.equal(calls.at(-1)[1].kind, 'images')
  await api.pickFontFiles()
  assert.equal(calls.at(-1)[0], 'design-desktop:pick-import-files')
  assert.equal(calls.at(-1)[1].kind, 'fonts')
})

test('trusted CPU tile cap is immutable, bounded by the original default and absent on older hosts', () => {
  assert.equal(load().api.renderPolicy.cpuTileWorkers, undefined)
  assert.equal(load(['?cpuTileWorkers=8']).api.renderPolicy.cpuTileWorkers, undefined)
  for (const cap of [1, 4, 8]) {
    const policy = load([`--core-cpu-tile-workers=${cap}`]).api.renderPolicy
    assert.equal(policy.cpuTileWorkers, cap)
    assert.throws(() => { policy.cpuTileWorkers = 16 }, TypeError)
  }
  for (const bad of ['', '0', '9', '-1', '01', '8 ', '1e0', '2.0', '2\n'])
    assert.throws(() => load([`--core-cpu-tile-workers=${bad}`]), /core-cpu-tile-workers/)
  assert.throws(() => load(['--core-cpu-tile-workers']), /core-cpu-tile-workers/)
  assert.throws(() => load(['--core-cpu-tile-workers=1', '--core-cpu-tile-workers=8']), /occur once/)
})

test('GPU child loss only exposes the bounded host summary, and detaches cleanly', () => {
  const { api, events } = load()
  const seen = []
  const off = api.onGpuProcessGone(event => seen.push(event))
  const send = data => events.emit('design-desktop:gpu-process-gone', {}, data)
  const status = { reasonCode: 4, crashCount: 3, gpuDisabled: true }
  for (const invalid of [undefined, {}, { ...status, crashCount: -1 }, { ...status, crashCount: Infinity },
    { ...status, reasonCode: -1 }, { ...status, reasonCode: 9 }, { ...status, gpuDisabled: 'yes' },
    { ...status, reason: 'private' }]) send(invalid)
  assert.deepEqual(seen, [])
  send(status)
  off()
  send({ reasonCode: 0, crashCount: 4, gpuDisabled: true })
  assert.deepEqual(seen, [status])
})

test('#5359 Linux preload exposes narrow onMenuUpdated subscription with validated payload and cleanup', () => {
  const nonLinux = load([], { status: 'ok' }, undefined, undefined, 'darwin').api
  assert.equal(nonLinux.onMenuUpdated, undefined)
  assert.equal(nonLinux.linuxMenuModel, undefined)

  const { api, events, calls } = load([], { status: 'ok' }, undefined, undefined, 'linux')
  assert.equal(typeof api.linuxMenuModel, 'function')
  assert.equal(typeof api.onMenuUpdated, 'function')
  const seen = []
  const off = api.onMenuUpdated(value => seen.push(value))
  const send = data => events.emit('design-desktop:menu-updated', { sender: { secret: true } }, data)
  send({ mode: 'sketch', locale: 'zh-CN' })
  for (const invalid of [undefined, null, {}, { mode: 'other', locale: 'zh-CN' }, { mode: 'sketch', locale: 'fr' }]) send(invalid)
  assert.deepEqual(seen, [{ mode: 'sketch', locale: 'zh-CN' }])
  off()
  send({ mode: 'figma', locale: 'en' })
  assert.deepEqual(seen, [{ mode: 'sketch', locale: 'zh-CN' }])
  assert.equal(events.listenerCount('design-desktop:menu-updated'), 0)
  return api.linuxMenuModel().then(() => {
    assert.deepEqual(calls.at(-1), ['design-desktop:linux-menu-model', undefined])
  })
})

test('GPU cold-start build hold is an optional immutable launch argument, outside the execution policy', () => {
  assert.equal(Object.hasOwn(load().api, 'gpuColdStartHoldMs'), false)
  assert.equal(Object.hasOwn(load(['--core-cpu-only']).api, 'gpuColdStartHoldMs'), false)
  for (const value of [1000, 120000, 180000]) {
    const argv = [`--core-gpu-cold-start-hold-ms=${value}`]
    const { api } = load(argv)
    assert.equal(api.gpuColdStartHoldMs, value)
    argv.length = 0
    assert.equal(api.gpuColdStartHoldMs, value)
    assert.deepEqual(Object.keys(api).filter(key => key === 'gpuColdStartHoldMs'), ['gpuColdStartHoldMs'])
    assert.equal(Object.hasOwn(api.renderPolicy, 'gpuColdStartHoldMs'), false)
  }
})

test('malformed or duplicate GPU cold-start build hold arguments reject before exposing a bridge', () => {
  for (const argv of [
    ['--core-gpu-cold-start-hold-ms'], ['--core-gpu-cold-start-hold-ms='], ['--core-gpu-cold-start-hold-ms=999'], ['--core-gpu-cold-start-hold-ms=0'],
    ['--core-gpu-cold-start-hold-ms=180001'], ['--core-gpu-cold-start-hold-ms=0120000'], ['--core-gpu-cold-start-hold-ms=+120000'],
    ['--core-gpu-cold-start-hold-ms=120000.0'], ['--core-gpu-cold-start-hold-ms=120000 '],
    ['--core-gpu-cold-start-hold-ms=120000', '--core-gpu-cold-start-hold-ms=9000'],
  ]) assert.throws(() => load(argv), /--core-gpu-cold-start-hold-ms/, argv.join(' '))
})

test('preload preserves a full volume as zero bytes without accepting malformed disk samples', () => {
  const args = available => ['--core-host-disk-available-bytes=' + available, '--core-host-disk-total-bytes=4096']
  const budget = load(args('0')).api.resourceBudget
  assert.equal(budget.diskAvailableBytes, 0)
  assert.equal(Object.isFrozen(budget), true)
  for (const invalid of ['00', '-1', '', '4097']) assert.throws(() => load(args(invalid)), /disk budget/)
})

test('#7932 host policy rejects assigned or repeated CPU flags and bare numeric switches', () => {
  for (const argv of [
    ['--core-cpu-only=0'], ['--core-cpu-only', '--core-cpu-only'],
    ...['gpu-budget-max-mib', 'gpu-cold-start-fallback-ms', 'tile-frame-budget-ms',
        'document-memory-bytes', 'host-disk-available-bytes', 'host-disk-total-bytes'].map(name => ['--core-' + name]),
    ['--core-gpu-budget-max-mib=4096', '--core-gpu-budget-max-mib'],
  ]) assert.throws(() => load(argv), { name: 'TypeError' })
})
