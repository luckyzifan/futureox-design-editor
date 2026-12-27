import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import vm from 'node:vm'

import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import {
  applyFigmaMenuState,
  applySketchMenuState,
  buildSketchMenus,
  buildTrailingMenus,
  buildViewMenu,
} from '../src/application-menu.mjs'
import { copyFileAtomic } from '../src/atomic-replace.mjs'
import { displayProbeReport, probeHostDisplay } from '../src/display-probe.mjs'
import { publishSingleExportFile, validateExportContent } from '../src/export-save.mjs'
import { adaptGlyphPaletteHtml, GLYPH_PALETTE_OFFLINE_MARKER } from '../src/glyph-palette-offline.mjs'
import { createImageSegmentationHost } from '../src/image-segmentation.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { NativeRenderFrame } from '../src/native-render-frame.mjs'
import { createFrameSlot, NativeRenderShmFrame, readFrameSlot, releaseFrameSlot } from '../src/native-render-shm.mjs'
import { createPluginDirectoryHost, parseDeclaredPluginManifest } from '../src/plugin-package.mjs'
import { NATIVE_PLUGIN_SCHEMA, parseNativePluginManifestValue } from '../src/native-plugin-host.mjs'
import { createPluginRuntimeNetwork, createPluginUiNetwork } from '../src/plugin-ui-network.mjs'
import { createPluginUiHost, validDroppedSvg } from '../src/plugin-ui.mjs'
import { isSupportedLaunchFilePath, launchFilesFromArgv, resolveAcceptanceProfile } from '../src/release-launch.mjs'
import { renderCheckConfig, renderCheckHandler } from '../src/render-check.mjs'
import { createRenderDiagnostics } from '../src/render-terminal-diagnostics.mjs'
import { appendMissingExtension, hasKnownFileExtension, WINDOWS_INVALID_FILENAME_RE } from '../src/save-filename.mjs'
import { admitSketchPreview } from '../src/sketch-preview-contract.mjs'

function findById(items, id) {
  for (const item of items ?? []) {
    if (item.id === id) return item
    if (item.submenu) {
      const found = findById(item.submenu.items ?? item.submenu, id)
      if (found) return found
    }
  }
  return null
}

function incoming({ status = 200, headers = {}, bytes = Buffer.from('ok') } = {}) {
  return Object.assign(Readable.from([bytes]), { statusCode: status, headers })
}

// ============================================================================
// Issue #7864
// ============================================================================

test('#7864 application-menu syncs Lock Guides, Additional labels, oldOutlinesShortcut, smart layout pause, removes duplicate Sketch shortcut, and preserves plugin submenu labels', () => {
  const sendCommand = () => {}
  const figmaViewMenu = buildViewMenu({
    platform: 'win32',
    guiTest: false,
    captureGuiScreenshot: () => {},
    figmaMenu: true,
    sketchMenu: false,
    figmaView: { outlines: false, oldOutlinesShortcut: false },
    figmaPropertyLabels: false,
    guidesLocked: false,
    sendCommand,
  })
  const figmaMenu = [figmaViewMenu]
  const lockGuides = findById(figmaMenu, 'figma-view-lock-guides')
  const propertyLabels = findById(figmaMenu, 'figma-view-property-labels')
  const outlines = findById(figmaMenu, 'figma-view-outlines')
  assert.ok(lockGuides, 'Figma Lock Guides must have a stable id')
  assert.ok(propertyLabels, 'Figma Additional labels must have a stable id')
  assert.equal(outlines.accelerator, 'CmdOrCtrl+Shift+O')

  // In-place sync updates Lock Guides, Additional labels, and win32 oldOutlinesShortcut accelerator
  assert.equal(
    applyFigmaMenuState(figmaMenu, {
      figmaView: { outlines: true, oldOutlinesShortcut: true },
      guidesLocked: true,
      figmaPropertyLabels: true,
    }),
    true,
  )
  assert.equal(lockGuides.checked, true)
  assert.equal(propertyLabels.checked, true)
  assert.equal(outlines.checked, true)
  assert.equal(outlines.accelerator, 'Control+Shift+3')

  // Toggling oldOutlinesShortcut back off restores CmdOrCtrl+Shift+O on win32
  applyFigmaMenuState(figmaMenu, {
    platform: 'win32',
    figmaView: { outlines: false, oldOutlinesShortcut: false },
    guidesLocked: false,
    figmaPropertyLabels: false,
  })
  assert.equal(lockGuides.checked, false)
  assert.equal(propertyLabels.checked, false)
  assert.equal(outlines.accelerator, 'CmdOrCtrl+Shift+O')

  // Sketch view + arrange menus: Lock Guides id, smart layout pause sync, no duplicate Replace shortcut
  const sketchView = {
    prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
    grid: false, layout: false, minimap: false, comments: false, resolved: false,
    commandBar: 'Mod+K', renameFormat: false,
  }
  const sketchViewMenu = buildViewMenu({
    platform: 'darwin',
    guiTest: false,
    captureGuiScreenshot: () => {},
    figmaMenu: false,
    sketchMenu: true,
    sketchView,
    guidesLocked: false,
    sendCommand,
  })
  const sketchMenus = buildSketchMenus({
    platform: 'darwin',
    interfaceLocale: 'en',
    sketchPrototypeMenu: {},
    sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: false,
    sketchView,
    sendCommand,
  })
  const combinedSketch = [sketchViewMenu, ...sketchMenus]
  const sketchLockGuides = findById(combinedSketch, 'sketch-view-lock-guides')
  const smartPause = findById(combinedSketch, 'sketch-toggle-smart-layout-pause')
  assert.ok(sketchLockGuides)
  assert.ok(smartPause)
  assert.equal(sketchLockGuides.checked, false)
  assert.equal(smartPause.checked, false)
  assert.equal(smartPause.enabled, true)

  assert.equal(
    applySketchMenuState(combinedSketch, { guidesLocked: true, sketchSmartLayoutPause: true }),
    true,
  )
  assert.equal(sketchLockGuides.checked, true)
  assert.equal(smartPause.checked, true)
  assert.equal(smartPause.enabled, true)

  applySketchMenuState(combinedSketch, { sketchSmartLayoutPause: null })
  assert.equal(smartPause.checked, false)
  assert.equal(smartPause.enabled, false)

  // Replace Component… and Replace Graphic Template… must not collide on the same accelerator
  for (const platform of ['darwin', 'win32', 'linux']) {
    const layer = buildSketchMenus({
      platform,
      interfaceLocale: 'en',
      sketchPrototypeMenu: {},
      sketchLibraryEdit: 'none',
      sketchFrameOrder: 'ltr',
      sketchSmartLayoutPause: null,
      sketchView,
      sendCommand,
    }).find(menu => menu.label === 'Layer')
    const replaceComponent = layer.submenu.find(item => item.label === 'Replace Component…')
    const replaceGraphic = layer.submenu.find(item => item.label === 'Replace Graphic Template…')
    assert.ok(replaceComponent?.accelerator)
    assert.notEqual(replaceGraphic.accelerator, replaceComponent.accelerator)
  }

  // Sketch plugin custom submenu titled "Edit" keeps preserveLabel: true and is never localized to "编辑"
  const pluginManifest = JSON.stringify({
    name: 'Custom Sketch Plugin',
    identifier: 'com.example.custom-submenu',
    commands: [{ identifier: 'cmd-one', name: 'Run One', script: 'main.js' }],
    menu: {
      title: 'Custom Sketch Plugin',
      items: [{ title: 'Edit', items: ['cmd-one'] }],
    },
  })
  const trailing = buildTrailingMenus({
    platform: 'darwin',
    figmaMenu: false,
    sketchMenu: true,
    viewMenu: sketchViewMenu,
    localPlugins: [{
      id: 'com.example.custom-submenu',
      name: 'Custom Sketch Plugin',
      grant: 'grant-1',
      pluginLayout: 'sketch',
      manifestText: pluginManifest,
    }],
    launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand,
  })
  const pluginsMenu = trailing.find(menu => menu.label === 'Plugins')
  const pluginEntry = pluginsMenu.submenu.find(item => item.label === 'Custom Sketch Plugin')
  const customSubmenu = pluginEntry.submenu.find(item => item.label === 'Edit')
  assert.equal(customSubmenu.preserveLabel, true)

  const localized = buildApplicationMenuTemplate({
    platform: 'darwin',
    interfaceMode: 'sketch',
    interfaceLocale: 'zh-CN',
    figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: true,
    figmaMenu: false,
    sketchView,
    pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {},
    sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null,
    sketchPathAction: 'none',
    viewMenu: sketchViewMenu,
    localPlugins: [{
      id: 'com.example.custom-submenu',
      name: 'Custom Sketch Plugin',
      grant: 'grant-1',
      pluginLayout: 'sketch',
      manifestText: pluginManifest,
    }],
    launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand,
    openFromFileMenu: async () => {},
    onCloseTab: () => {},
    onCloseWindow: () => {},
  })
  const zhPlugins = localized.find(menu => menu.label === '插件')
  const zhPluginEntry = zhPlugins.submenu.find(item => item.label === 'Custom Sketch Plugin')
  assert.ok(zhPluginEntry.submenu.some(item => item.label === 'Edit'), 'Plugin submenu "Edit" must not be translated')
})

test('#7864 save-filename recognizes .fdlib, normalizes trailing dots and dotfiles, and flags Windows trailing dot/space', () => {
  assert.equal(hasKnownFileExtension('/tmp/brand.fdlib'), true)
  assert.deepEqual(appendMissingExtension('/tmp/brand.fdlib', 'fd'), { path: '/tmp/brand.fdlib', appended: false })
  assert.deepEqual(appendMissingExtension('/tmp/design.', 'fd'), { path: '/tmp/design.fd', appended: true })
  assert.deepEqual(appendMissingExtension('/tmp/design...', 'fd'), { path: '/tmp/design.fd', appended: true })
  assert.deepEqual(appendMissingExtension('/tmp/.fd', 'fd'), { path: '/tmp/.fd.fd', appended: true })
  assert.deepEqual(appendMissingExtension('/tmp/.hidden', 'fd'), { path: '/tmp/.hidden.fd', appended: true })
  assert.deepEqual(appendMissingExtension('/tmp/notes.txt.', 'fd'), { path: '/tmp/notes.txt.', appended: false })
  assert.equal(WINDOWS_INVALID_FILENAME_RE.test('design '), true)
  assert.equal(WINDOWS_INVALID_FILENAME_RE.test('design.'), true)
  assert.equal(WINDOWS_INVALID_FILENAME_RE.test('design.fd'), false)
})

test('#7864 copyFileAtomic succeeds on read-only (0o444) sources and creates missing parent directories', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-7864-atomic-copy-')))
  try {
    const src = path.join(root, 'readonly.fd')
    await writeFile(src, 'READONLY_PAYLOAD')
    await chmod(src, 0o444)

    const nestedTarget = path.join(root, 'nested', 'sub', 'copied.fd')
    await copyFileAtomic(src, nestedTarget)
    assert.equal(await readFile(nestedTarget, 'utf8'), 'READONLY_PAYLOAD')
  } finally {
    await chmod(path.join(root, 'readonly.fd'), 0o644).catch(() => {})
    await chmod(path.join(root, 'nested', 'sub', 'copied.fd'), 0o644).catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

test('#7864 release-launch enforces Windows case-insensitive profile isolation, rejects roots, and rejects UNC paths', () => {
  assert.equal(isSupportedLaunchFilePath('\\\\attacker\\share\\evil.fd', 'win32'), false)
  assert.equal(isSupportedLaunchFilePath('//attacker/share/evil.fd', 'win32'), false)
  assert.deepEqual(launchFilesFromArgv(['\\\\attacker\\share\\evil.fd', '//attacker/share/evil.fig', 'C:\\local\\ok.fd'], 'win32'), [
    'C:\\local\\ok.fd',
  ])

  const dirStat = () => ({ isDirectory: () => true, isSymbolicLink: () => false, mode: 0o40755 })

  // Windows case-insensitive defaultUserData containment check
  assert.throws(
    () => resolveAcceptanceProfile(
      ['--desktop-acceptance-profile=c:\\users\\alice\\appdata\\roaming\\futureox\\sub'],
      {
        platform: 'win32',
        defaultUserData: 'C:\\Users\\Alice\\AppData\\Roaming\\Futureox',
        home: 'C:\\Users\\Alice',
        lstat: dirStat,
        realpath: value => value,
      },
    ),
    /default user data/,
  )
  // Windows case-insensitive home check
  assert.throws(
    () => resolveAcceptanceProfile(
      ['--desktop-acceptance-profile=c:\\users\\alice'],
      {
        platform: 'win32',
        defaultUserData: 'C:\\Users\\Alice\\AppData\\Roaming\\Futureox',
        home: 'C:\\Users\\Alice',
        lstat: dirStat,
        realpath: value => value,
      },
    ),
    /home directory/,
  )
  // Windows UNC acceptance profile rejected
  assert.throws(
    () => resolveAcceptanceProfile(
      ['--desktop-acceptance-profile=\\\\attacker\\share\\profile'],
      {
        platform: 'win32',
        defaultUserData: 'C:\\Users\\Alice\\AppData\\Roaming\\Futureox',
        home: 'C:\\Users\\Alice',
        lstat: dirStat,
        realpath: value => value,
      },
    ),
    /UNC/,
  )
  // POSIX root `/` and Windows drive root `C:\` rejected
  assert.throws(
    () => resolveAcceptanceProfile(
      ['--desktop-acceptance-profile=/'],
      {
        platform: 'darwin',
        defaultUserData: '/Users/alice/Library/Application Support/Futureox',
        home: '/Users/alice',
        lstat: dirStat,
        realpath: () => '/',
      },
    ),
    /filesystem root/,
  )
  assert.throws(
    () => resolveAcceptanceProfile(
      ['--desktop-acceptance-profile=C:\\'],
      {
        platform: 'win32',
        defaultUserData: 'C:\\Users\\Alice\\AppData\\Roaming\\Futureox',
        home: 'C:\\Users\\Alice',
        lstat: dirStat,
        realpath: () => 'C:\\',
      },
    ),
    /filesystem root/,
  )
})

test('#7864 display-probe fails closed on contradictory/invalid/unknown fields and keys cache per executable path', () => {
  assert.equal(
    displayProbeReport({ schema: 1, supported: true, hdrSupported: false, hdrEnabled: true }),
    undefined,
  )
  assert.equal(
    displayProbeReport({
      schema: 1,
      supported: true,
      hdrEnabled: true,
      bitsPerChannel: 999999,
      sdrWhiteNits: -5,
      iccSha256: 'C:\\Users\\Alice\\secret.icc',
    }),
    undefined,
  )
  assert.equal(
    displayProbeReport({ schema: 1, supported: true, hdrEnabled: true, unexpectedPath: '/etc/passwd' }),
    undefined,
  )

  let calls = 0
  const validStdout = JSON.stringify({
    schema: 1,
    platform: 'windows',
    supported: true,
    hdrSupported: true,
    hdrEnabled: true,
    bitsPerChannel: 10,
    sdrWhiteNits: 203,
  })
  const spawn = executable => {
    calls += 1
    if (executable.includes('bad-7864')) return { status: 1, stdout: '' }
    return { status: 0, stdout: validStdout }
  }
  const badBin = 'C:\\test-7864\\bad-7864-probe.exe'
  const goodBin = 'C:\\test-7864\\good-7864-probe.exe'

  assert.equal(probeHostDisplay({ platform: 'win32', binary: badBin, spawn, cache: true }), undefined)
  assert.equal(calls, 1)
  // Different binary must not be poisoned by the earlier failed binary cache entry
  const result = probeHostDisplay({ platform: 'win32', binary: goodBin, spawn, cache: true })
  assert.deepEqual(result, { hdrSupported: true, hdrEnabled: true, bitsPerChannel: 10, sdrWhiteNits: 203 })
  assert.equal(calls, 2)
  // Second call to same good binary hits its own cache entry
  assert.deepEqual(probeHostDisplay({ platform: 'win32', binary: goodBin, spawn, cache: true }), result)
  assert.equal(calls, 2)
})

// ============================================================================
// Issue #7865
// ============================================================================

test('#7865 NativeRenderFrame and NativeRenderShmFrame accept pure Uint8Array chunks >= 12 bytes and readFrameSlot handles 0 bytes', async () => {
  const makeWire = (magic, metaObj, payload = new Uint8Array(0)) => {
    const meta = new TextEncoder().encode(JSON.stringify(metaObj))
    const out = new Uint8Array(12 + meta.length + payload.length)
    out.set(new TextEncoder().encode(magic), 0)
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
    dv.setUint32(4, meta.length, true)
    dv.setUint32(8, payload.length, true)
    out.set(meta, 12)
    out.set(payload, 12 + meta.length)
    return out
  }

  const pixels = Uint8Array.from([1, 2, 3, 4])
  const frbMeta = { session: 's1', id: 1, type: 'frame', width: 1, height: 1, encoding: 'rgba8', stats: { frames: 1 } }
  const frbPure = makeWire('FRB1', frbMeta, pixels)
  assert.equal(Buffer.isBuffer(frbPure), false)
  const frbFrame = new NativeRenderFrame()
  assert.equal(frbFrame.append(frbPure), true)
  const decodedFrb = frbFrame.decode({ session: 's1', id: 1, kind: 'frame' })
  assert.deepEqual(decodedFrb.rgba, pixels)

  // Non-zero byteOffset subarray pure Uint8Array
  const padded = new Uint8Array(frbPure.length + 5)
  padded.set(frbPure, 5)
  const offsetSlice = padded.subarray(5)
  const frbFrame2 = new NativeRenderFrame()
  assert.equal(frbFrame2.append(offsetSlice), true)
  assert.deepEqual(frbFrame2.decode({ session: 's1', id: 1, kind: 'frame' }).rgba, pixels)

  // NativeRenderShmFrame with pure Uint8Array >= 12 bytes
  const frsMeta = { session: 's1', id: 2, type: 'frame', width: 1, height: 1, encoding: 'rgba8', stats: { frames: 2 } }
  const frsMetaBytes = new TextEncoder().encode(JSON.stringify(frsMeta))
  const frsPure = new Uint8Array(12 + frsMetaBytes.length)
  frsPure.set(new TextEncoder().encode('FRS1'), 0)
  new DataView(frsPure.buffer).setUint32(4, frsMetaBytes.length, true)
  new DataView(frsPure.buffer).setUint32(8, 4, true)
  frsPure.set(frsMetaBytes, 12)
  const shmFrame = new NativeRenderShmFrame()
  assert.equal(shmFrame.append(frsPure), true)
  assert.equal(shmFrame.decode({ session: 's1', id: 2, kind: 'frame' }).pixels, 4)

  // readFrameSlot with bytes === 0 resolves empty Uint8Array(0)
  const slot = createFrameSlot()
  try {
    const empty = await readFrameSlot(slot, 0, () => true)
    assert.ok(empty instanceof Uint8Array)
    assert.equal(empty.byteLength, 0)
    await assert.rejects(() => readFrameSlot(slot, 0, () => false), /Bridge stopped/)
  } finally {
    await releaseFrameSlot(slot)
  }
})

test('#7865 render-terminal-diagnostics close() prevents ghost summaries/timers and detail mode never emits null', () => {
  // 1. close() resets dropped and blocks future record()/flush()
  const batches = []
  let scheduled = 0
  const diag = createRenderDiagnostics({
    enabled: true,
    detail: true,
    session: 1,
    source: 'worker',
    now: () => 100,
    batchSink: b => batches.push(b),
    schedule: () => { scheduled += 1; return scheduled },
    cancel: () => {},
  })
  for (let i = 0; i < 515; i += 1) diag.record('camera-input', { inputSequence: i })
  assert.equal(scheduled, 1)
  diag.close()
  diag.flush()
  assert.equal(batches.length, 0, 'close() + flush() must not emit a ghost dropped summary')
  diag.record('camera-input', { inputSequence: 999 })
  assert.equal(scheduled, 1, 'record() after close() must not schedule a new timer')

  // 2. Invalid now() (NaN) never corrupts ring/dropped or emits null summary rows
  const emitted = []
  let clock = 10
  const diagNan = createRenderDiagnostics({
    enabled: true,
    detail: true,
    session: 2,
    source: 'worker',
    now: () => clock,
    batchSink: b => emitted.push(...b),
    schedule: () => 1,
    cancel: () => {},
  })
  for (let i = 0; i < 515; i += 1) diagNan.record('camera-input', { inputSequence: i })
  // Now make clock return NaN: new record must be dropped cleanly without evicting or pushing null; flush summaryRow becomes null and must not be pushed
  clock = Number.NaN
  diagNan.record('camera-input', { inputSequence: 1000 })
  diagNan.flush()
  assert.equal(emitted.length, 512)
  assert.equal(emitted.includes(null), false, 'batchSink must never receive null rows')
  assert.equal(emitted[0].inputSequence, 3, 'failed localRecord must not have evicted an extra ring item')
  diagNan.close()
})

test('#7865 sketch-preview-contract wraps malformed JSON, rejects DEL/prototype color keys, and bounds scaled gradient coefficients to safe integers', async () => {
  const source = await readFile(new URL('./fixtures/sketch-preview-frame.json', import.meta.url), 'utf8')
  const original = JSON.parse(source)

  // Malformed JSON throws unified contract error, not raw SyntaxError
  assert.throws(
    () => admitSketchPreview('{not json', original.owner),
    error => !(error instanceof SyntaxError) && /Unsupported or malformed Sketch preview scene/.test(error.message),
  )

  // DEL (\x7f) rejected in name() (document_id / page_id / node id)
  const withDel = structuredClone(original)
  withDel.owner.document_id = 'doc\x7fid'
  assert.throws(
    () => admitSketchPreview(JSON.stringify(withDel), withDel.owner),
    /Unsupported or malformed Sketch preview scene/,
  )

  // Prototype keys rejected in scene.colors
  for (const protoKey of ['constructor', '__proto__', 'prototype']) {
    const raw = source.replace('"colors":{', `"colors":{"${protoKey}":[1,0,0,1],`)
    assert.throws(
      () => admitSketchPreview(raw, original.owner),
      /Unsupported or malformed Sketch preview scene/,
      `colors key ${protoKey} must be rejected`,
    )
  }

  // Non-safe-integer scaled gradient coefficient (>= 2**53) rejected
  const gradFrames = JSON.parse(
    await readFile(new URL('./fixtures/sketch-alpha-gradient-frames.json', import.meta.url), 'utf8'),
  )
  const unsafeGrad = structuredClone(gradFrames[0])
  const paint = unsafeGrad.scene.nodes.R.fills[0]
  // Make dx tiny (1e-4) and bits = 52 so scaled = (1 / (size * 1e-4)) * 2**52 exceeds 2**53
  paint.transform = [1e-4, 0, 0, 1e-4, 0, 0]
  paint.fixedGradient.bits = 52
  const scale = 2 ** 52
  const m = unsafeGrad.scene.nodes.R.inverse
  const size = unsafeGrad.scene.nodes.R.size
  const a = 1e-4 / (1e-8)
  const vals = [m[0] / size[0] * a, m[2] / size[0] * a, m[4] / size[0] * a]
  const pack64 = n => {
    const u = BigInt.asUintN(64, n)
    return [Number(u & 0xffffn), Number((u >> 16n) & 0xffffn), Number((u >> 32n) & 0xffffn), Number((u >> 48n) & 0xffffn)]
  }
  paint.fixedGradient.words = vals.map(v => pack64(BigInt(Math.round(v * scale))))
  assert.ok(Math.abs(vals[0] * scale) > Number.MAX_SAFE_INTEGER)
  assert.throws(
    () => admitSketchPreview(JSON.stringify(unsafeGrad), unsafeGrad.owner),
    /Unsupported or malformed Sketch preview scene/,
  )
})

test('#7865 glyph-palette-offline skips HTML comments for <head>, serves application/json for /collection, handles malformed URI encoding, and enforces UTF-8 byte budget', async () => {
  const htmlWithCommentHead =
    '<!doctype html><!-- <head><title>commented</title></head> --><html><head><title>Real</title></head>' +
    '<body><script>const x="https://api.iconify.design";getCachedIconList();</script><iconify-icon></iconify-icon></body></html>'
  const adapted = adaptGlyphPaletteHtml(htmlWithCommentHead)
  assert.ok(adapted.includes(GLYPH_PALETTE_OFFLINE_MARKER))
  const commentEnd = adapted.indexOf('-->')
  const markerPos = adapted.indexOf(GLYPH_PALETTE_OFFLINE_MARKER)
  assert.ok(markerPos > commentEnd, 'Offline script must be injected into real <head>, not inside an HTML comment')

  // Execute injected script in VM to verify Content-Type and malformed percent-encoding handling
  const scriptMatch = /<script data-futureox-glyph-offline="1">([\s\S]*?)<\/script>/.exec(adapted)
  assert.ok(scriptMatch)
  const context = {
    window: { location: { href: 'https://plugin.local/' } },
    URL,
  }
  vm.runInNewContext(scriptMatch[1], context)
  const collectionRes = await context.window.fetch('https://api.iconify.design/collection?prefix=lucide')
  assert.equal(collectionRes.status, 200)
  assert.equal(collectionRes.headers.get('content-type'), 'application/json')

  const svgRes = await context.window.fetch('https://api.iconify.design/lucide/house.svg')
  assert.equal(svgRes.status, 200)
  assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml')

  const badUriRes = await context.window.fetch('https://api.iconify.design/lucide/%E0%A4%A.svg')
  assert.equal(badUriRes.ok, false)
  assert.equal(badUriRes.status, 404)

  // UTF-8 byte budget: multi-byte CJK string whose UTF-16 length is < 2 MiB but UTF-8 byte length > 2 MiB
  const cjkPad = '汉'.repeat(700_000) // 700k chars (~2.1 MB UTF-8)
  const oversizeUtf8Html = `<!doctype html><html><head></head><body>${cjkPad}<script>const u="https://api.iconify.design";getCachedIconList();</script><iconify-icon></iconify-icon></body></html>`
  assert.ok(oversizeUtf8Html.length < 2 * 1024 * 1024)
  assert.ok(Buffer.byteLength(oversizeUtf8Html, 'utf8') > 2 * 1024 * 1024)
  assert.equal(adaptGlyphPaletteHtml(oversizeUtf8Html), oversizeUtf8Html)
})

test('#7865 image-segmentation rejects SVG data URLs, bounds output size, and refuses new tasks after dispose()', async () => {
  let calls = 0
  let outputUri = 'data:image/png;base64,iVBORw0KGgo='
  const host = createImageSegmentationHost({
    probe: () => ({ available: true, engine: 'macos-vision' }),
    removeBackground: async () => {
      calls += 1
      return { width: 1, height: 1, uri: outputUri }
    },
  })

  // SVG data URLs (raw and base64) rejected before calling removeBackground
  for (const svgUrl of ['data:image/svg+xml,<svg/>', 'data:image/svg+xml;base64,PHN2Zy8+']) {
    const res = await host.removeBackground({ requestId: 'svg-1', mode: 'object', image: svgUrl })
    assert.equal(res.status, 'error')
    assert.equal(res.code, 'DESIGN_AI_INVALID')
  }
  assert.equal(calls, 0)

  // Oversize output rejected
  outputUri = `data:image/png;base64,${'A'.repeat(32 * 1024 * 1024 + 4)}`
  const oversizeOut = await host.removeBackground({
    requestId: 'out-big',
    mode: 'object',
    image: 'data:image/png;base64,iVBORw0KGgo=',
  })
  assert.equal(oversizeOut.status, 'error')
  assert.equal(oversizeOut.code, 'LOCAL_VISION_FAILED')
  assert.equal(calls, 1)

  // dispose() permanently refuses new requests
  outputUri = 'data:image/png;base64,iVBORw0KGgo='
  host.dispose()
  assert.equal(host.status().available, false)
  const afterDispose = await host.removeBackground({
    requestId: 'after-dispose',
    mode: 'people',
    image: 'data:image/png;base64,iVBORw0KGgo=',
  })
  assert.equal(afterDispose.status, 'error')
  assert.equal(afterDispose.code, 'LOCAL_VISION_UNAVAILABLE')
  assert.equal(calls, 1)
})

test('#7865 render-check rejects control chars in query, handles JSON "null" cleanly, and leaves no stale .tmp files', async () => {
  const baseArgs = [
    '--desktop-isolated-profile',
    '--desktop-render-check=interaction',
    '--desktop-render-check-root=/tmp/bundle',
    '--desktop-render-check-fixture=/tmp/input.fd',
  ]
  for (const badQuery of ['a=1\x00b=2', 'a=1\tb=2', 'a=1\x7fb=2', 'a=1\rb=2', 'a=1\nb=2']) {
    assert.throws(
      () => renderCheckConfig([...baseArgs, `--desktop-render-check-query=${badQuery}`]),
      /Invalid render check query/,
    )
  }

  const root = await mkdtemp(path.join(os.tmpdir(), 'fx-7865-render-check-'))
  try {
    const fixture = path.join(root, 'input.fd')
    const output = path.join(root, 'out')
    await writeFile(fixture, '{}')
    const handler = renderCheckHandler({ fixture }, output, () => ({ host: 'electron' }))
    for (const badBody of ['null', '[]', '123', '{broken']) {
      await assert.rejects(
        () => handler(new Request('design-app://app/__render_report', { method: 'POST', body: badBody })),
        error => !(error instanceof TypeError) && !(error instanceof SyntaxError) && /Invalid render check report/.test(error.message),
      )
    }
    const okRes = await handler(new Request('design-app://app/__render_report', { method: 'POST', body: '{"status":"passed"}' }))
    assert.equal(okRes.status, 200)
    const entries = await readdir(output)
    assert.equal(entries.some(name => name.endsWith('.tmp')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ============================================================================
// Issue #7883
// ============================================================================

test('#7883 export-save rejects basename/ext mismatch (e.g. evil.exe with ext png) and rejects 16-byte header-only MP4', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-7883-export-')))
  try {
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    await assert.rejects(
      () => publishSingleExportFile({ directory: dir, basename: 'evil.exe', ext: 'png' }, pngBytes),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'extension',
    )
    await assert.rejects(() => lstat(path.join(dir, 'evil.exe')), { code: 'ENOENT' })

    // 16-byte ftyp-only shell MP4 must fail closed
    const ftypOnly16 = Buffer.from([
      0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70,
      0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    ])
    assert.throws(
      () => validateExportContent('mp4', ftypOnly16),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
    )

    // 24-byte ftyp + free padding only (no moov/mdat/moof) also fails closed
    const ftypFreeOnly = Buffer.concat([ftypOnly16, Buffer.from([0x00, 0x00, 0x00, 0x08, 0x66, 0x72, 0x65, 0x65])])
    assert.throws(
      () => validateExportContent('mp4', ftypFreeOnly),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
    )

    // Valid ftyp + free + mdat passes
    const validMp4 = Buffer.concat([
      ftypOnly16,
      Buffer.from([0x00, 0x00, 0x00, 0x08, 0x66, 0x72, 0x65, 0x65]),
      Buffer.from([0x00, 0x00, 0x00, 0x0c, 0x6d, 0x64, 0x61, 0x74, 1, 2, 3, 4]),
    ])
    assert.deepEqual(validateExportContent('mp4', validMp4), validMp4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#7883 plugin-ui-network permits 19 user headers and enforces Location length/control-char checks on follow redirects', async () => {
  const publicIp = '93.184.216.34'
  const headers19 = Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`x-custom-${i}`, `v${i}`]))

  // 19 user headers succeed on GET in UI network despite host-added accept/accept-encoding/origin
  let seenHeaders = null
  const uiNet = createPluginUiNetwork(['https://api.example.test'], {
    lookup: async () => [{ address: publicIp, family: 4 }],
    request(_url, options, callback) {
      seenHeaders = options.headers
      return Object.assign(new EventEmitter(), {
        end: () => callback(incoming({ headers: { 'access-control-allow-origin': '*' } })),
      })
    },
  })
  const ok19 = await uiNet.fetch({ url: 'https://api.example.test/items', method: 'GET', headers: headers19 })
  assert.equal(ok19.status, 200)
  assert.equal(Object.keys(seenHeaders).length, 22)
  uiNet.close()

  // Oversize (> 2000 chars) and control-character Location headers are rejected in follow mode for both UI and Runtime networks
  for (const badLocation of [
    `https://api.example.test/${'a'.repeat(2500)}`,
    'https://api.example.test/next\tvalue',
    'https://api.example.test/next\r\nX-Injected: 1',
  ]) {
    let calls = 0
    const transport = {
      lookup: async () => [{ address: publicIp, family: 4 }],
      request(_url, _options, callback) {
        calls += 1
        return Object.assign(new EventEmitter(), {
          end: () => callback(incoming({
            status: 302,
            headers: { 'access-control-allow-origin': '*', location: badLocation },
          })),
        })
      },
    }
    const uiFollow = createPluginUiNetwork(['https://api.example.test'], transport)
    await assert.rejects(
      () => uiFollow.fetch({ url: 'https://api.example.test/start', method: 'GET', redirect: 'follow' }),
      { code: 'PLUGIN_NETWORK_DENIED' },
    )
    assert.equal(calls, 1, 'UI follow must not follow disallowed Location')
    uiFollow.close()

    calls = 0
    const runtimeFollow = createPluginRuntimeNetwork(transport)
    await assert.rejects(
      () => runtimeFollow.fetch({ url: 'https://api.example.test/start', method: 'GET' }, ['https://api.example.test']),
      { code: 'PLUGIN_NETWORK_DENIED' },
    )
    assert.equal(calls, 1, 'Runtime follow must not follow disallowed Location')
  }
})

test('#7883 plugin-ui avoids cross-window network-blocked attribution and validDroppedSvg allows leading XML comments while blocking CSS escapes', async () => {
  // 1. Unknown webContentsId must not attribute network-blocked to an unrelated sibling plugin window
  const sentToMain = []
  const sentToWindow = []
  let requestPolicy
  let nextWcId = 100
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          id: ++nextWcId,
          mainFrame: {},
          setWindowOpenHandler() {},
          send: (channel, payload) => sentToWindow.push([this.webContents.id, channel, payload]),
        })
      }
      isDestroyed() { return this.destroyed }
      loadURL() { return Promise.resolve() }
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: { onBeforeRequest: fn => { requestPolicy = fn } },
        }
      },
    },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/preload.cjs',
    send: (channel, payload) => sentToMain.push([channel, payload]),
  })
  await host.open({ html: '<p>Sibling</p>', pluginId: 'sibling-plugin' })
  let decision
  requestPolicy({ url: 'https://evil.test/ping', resourceType: 'xhr', webContentsId: 999999 }, res => { decision = res })
  assert.deepEqual(decision, { cancel: true })
  assert.equal(sentToMain.some(([ch]) => ch === 'design-desktop:plugin-ui-notice'), false)
  assert.equal(sentToWindow.length, 0)
  host.close()

  // 2. validDroppedSvg accepts Sketch/Illustrator leading XML comments and blocks CSS hex/entity escapes
  assert.equal(
    validDroppedSvg('<!-- Generator: Sketch 101 -->\n<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>'),
    true,
  )
  assert.equal(
    validDroppedSvg('<?xml version="1.0" encoding="UTF-8"?>\n<!-- Generator: Adobe Illustrator --><svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/></svg>'),
    true,
  )
  for (const evilSvg of [
    '<svg><style>@\\69mport u\\72l(https://evil.test)</style></svg>',
    '<svg><style>@\\000069 mport "https://evil.test";</style></svg>',
    '<svg><rect style="fill: u\\72l(https://evil.test/a.svg)"/></svg>',
    '<svg><style>&#x40;&#x69;mport &#x75;rl(https://evil.test);</style></svg>',
    '<svg><style>@\\import url(https://evil.test)</style></svg>',
  ]) {
    assert.equal(validDroppedSvg(evilSvg), false, `Must reject escaped SVG: ${evilSvg}`)
  }
})

test('#7883 ipc-plugin-handlers closes un-granted inline plugin UI by pluginId and plugin-package rejects uppercase reserved local prefixes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fx-7883-plugin-'))
  try {
    const handlers = new Map()
    const windows = []
    class FakeWindow extends EventEmitter {
      constructor() {
        super()
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          id: windows.length + 1,
          mainFrame: {},
          setWindowOpenHandler() {},
          send() {},
        })
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      loadURL() { return Promise.resolve() }
      destroy() { this.destroyed = true; this.emit('closed') }
    }
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => root },
      BrowserWindow: FakeWindow,
      dialog: {},
      ipcMain: { on() {}, handle() {} },
      session: { fromPartition: () => ({ setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} } }) },
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: {},
      getBackend: () => ({ request: async () => ({}) }),
      getWindow: () => ({ isDestroyed: () => false, webContents: { send() {} } }),
      getInterfaceLocale: () => 'en',
      getInterfaceMode: () => 'figma',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
    })

    // Un-granted inline plugin UI with explicit pluginId must close when plugins-ui-close({ pluginId }) is called
    const opened = await handlers.get('plugins-ui-open')({
      html: '<p>Inline UI</p>',
      width: 300,
      height: 200,
      title: 'Inline',
      pluginId: 'inline-plugin-7883',
    })
    assert.equal(opened.status, 'ok')
    assert.equal(windows.length, 1)
    assert.equal(windows[0].isDestroyed(), false)

    const closed = await handlers.get('plugins-ui-close')({ pluginId: 'inline-plugin-7883' })
    assert.equal(closed.status, 'ok')
    assert.equal(windows[0].isDestroyed(), true)

    desktopHost.onWindowClosed()
    await desktopHost.closeWatcher()

    // Uppercase reserved local folder prefix in plugin-package must be rejected case-insensitively
    for (const spoofedId of [
      'FUTUREOX.LOCAL.FOLDER:spoofed',
      'Futureox.Local.Folder:spoofed',
      'LOCAL-FOLDER:spoofed',
    ]) {
      const folder = path.join(root, `spoof-${spoofedId.replace(/[^a-z0-9]/gi, '_')}`)
      await mkdir(folder, { recursive: true })
      await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({
        name: 'Spoof',
        id: spoofedId,
        api: '1.0.0',
        main: 'code.js',
      }))
      await writeFile(path.join(folder, 'code.js'), 'figma.closePlugin()')
      const dirHost = createPluginDirectoryHost()
      await assert.rejects(() => dirHost.take(folder), /Reserved local plugin id/)
      assert.throws(
        () => parseDeclaredPluginManifest(JSON.stringify({ name: 'Spoof', id: spoofedId, api: '1.0.0', main: 'code.js' }), { archive: true }),
        /Reserved local plugin id/,
      )
      assert.throws(
        () => parseNativePluginManifestValue({
          schema: NATIVE_PLUGIN_SCHEMA,
          id: spoofedId,
          name: 'Spoof',
          executables: { 'darwin-arm64': 'bin/run' },
        }),
        /Invalid native plugin id/,
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
