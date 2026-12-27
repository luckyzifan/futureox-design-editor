// Regression tests for #7643 (Sketch menu gating custom IDs, dynamic submenus,
// read-only insertion gating, Windows decoupled shortcut parity, explicit empty/null
// unbinding & no-initial-accelerator custom binding) and #8068 (macOS app.asar.unpacked
// font notice & worker source-map inventory reconciliation).
import assert from 'node:assert/strict'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'
import { applyProfileMenuAccelerators } from '../src/menu-shortcut-profiles.mjs'
import { localizeNativeMenu } from '../src/native-locale.mjs'
import {
  applySketchMenuCapabilities,
  attachSketchMenuCapabilities,
  SKETCH_MENU_CAPABILITIES,
} from '../src/sketch-menu-gating.mjs'
import sketchPrototypeMenu from '../src/sketch-prototype-menu.json' with { type: 'json' }
import { rendererAsarOptions } from '../scripts/package-source.mjs'
import {
  auditReleasePackageProblems,
  buildComponentInventory,
  openAsar,
  verifyBundleComponentTraceability,
} from '../../../scripts/release-component-inventory.mjs'
import { verifyPackageByteInventory } from '../scripts/release-package-bytes.mjs'
import { STREAM_THRESHOLD_BYTES } from '../src/renderer-resources.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '../..')
const require = createRequire(import.meta.url)
const packagerRequire = createRequire(require.resolve('@electron/packager'))
const { createPackageWithOptions, statFile } = await import(pathToFileURL(packagerRequire.resolve('@electron/asar')))

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: true,
}

function buildTemplate({
  platform = 'darwin',
  interfaceMode = 'sketch',
  interfaceLocale = 'en',
  shortcutProfile,
  shortcutOverrides = {},
} = {}) {
  const sendCommand = () => {}
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu,
    sketchView, figmaPropertyLabels: false, shortcutOverrides, sendCommand,
  })
  return buildApplicationMenuTemplate({
    platform, interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile, sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'none', shortcutOverrides, viewMenu,
    localPlugins: [], launchDeclaredPlugin: () => {}, automationMenu: { label: 'Automation', submenu: [] },
    sendCommand, openFromFileMenu: async () => {}, reportWindowError: () => {},
    onCloseTab: () => {}, onCloseWindow: () => {},
  })
}

function itemAt(items, menuPath) {
  let found
  for (const label of menuPath.split(' > ')) {
    found = items?.find(item => item.label === label)
    assert.ok(found, `missing menu path ${menuPath}`)
    items = found.submenu
  }
  return found
}

function leafItems(items, prefix = '') {
  const out = []
  for (const item of items ?? []) {
    if (!item || item.type === 'separator') continue
    const full = prefix ? `${prefix} > ${item.label}` : String(item.label ?? '')
    if (Array.isArray(item.submenu)) out.push(...leafItems(item.submenu, full))
    else out.push({ path: full, item })
  }
  return out
}

function allCapabilities(overrides = {}) {
  return Object.fromEntries(SKETCH_MENU_CAPABILITIES.map(key => [key, Boolean(overrides[key])]))
}

test('#7643 read-only Sketch capabilities disable all Insert > *, Paste write items, and Text > Insert Text', () => {
  for (const platform of ['darwin', 'win32']) {
    const template = buildTemplate({ platform, interfaceMode: 'sketch', interfaceLocale: 'en' })
    const insertMenu = template.find(item => item.label === 'Insert')
    const insertLeaves = leafItems(insertMenu.submenu, 'Insert')
    assert.ok(insertLeaves.length >= 25, `expected all Insert > * leaves on ${platform}, got ${insertLeaves.length}`)

    // Read-only / protected page capabilities: canvas navigable, no insertion/mutation.
    const readOnlyCaps = {
      canvas: true,
      hasPageLayers: true,
      mutable: false,
      canEditSelection: false,
      hasSelection: true,
      canText: false,
    }
    applySketchMenuCapabilities(template, readOnlyCaps)
    for (const { path: leafPath, item } of insertLeaves) {
      assert.equal(item.enabled, false, `${platform} read-only should disable ${leafPath}`)
    }
    for (const writePath of [
      'Edit > Paste > Paste',
      'Edit > Paste > Paste as Rich Text',
      'Edit > Paste > Paste in Place',
      'Text > Insert Text',
    ]) {
      assert.equal(itemAt(template, writePath).enabled, false, `${platform} read-only should disable ${writePath}`)
    }
    // Navigation stays enabled.
    assert.equal(itemAt(template, 'Edit > Select > Select All').enabled, true)

    // Writable canvas enables insertion items even without selection.
    applySketchMenuCapabilities(template, allCapabilities({ canvas: true, canInsert: true, hasPageLayers: true }))
    for (const { path: leafPath, item } of insertLeaves) {
      assert.equal(item.enabled, true, `${platform} writable should enable ${leafPath}`)
    }
    assert.equal(itemAt(template, 'Edit > Paste > Paste').enabled, true)
    assert.equal(itemAt(template, 'Text > Insert Text').enabled, true)
  }
})

test('#7643 custom-ID Sketch menu items stay gated across localization/cloning and dynamic submenu additions bypass stale cache', () => {
  const template = [
    {
      label: 'Edit',
      submenu: [
        {
          label: 'Paste',
          submenu: [
            { id: 'custom-paste-style-id', label: 'Paste Style', enabled: true },
          ],
        },
      ],
    },
    {
      label: 'Insert',
      submenu: [
        { label: 'Rectangle', enabled: true },
      ],
    },
  ]

  attachSketchMenuCapabilities(template)
  // Custom ID must be preserved, never overwritten.
  assert.equal(template[0].submenu[0].submenu[0].id, 'custom-paste-style-id')

  // Localize to Chinese and clone items (simulating Electron Menu.buildFromTemplate).
  const localized = localizeNativeMenu(template, 'zh-CN', 'sketch')
  const clonedMenu = {
    items: localized.map(top => ({
      ...top,
      submenu: {
        items: top.submenu.map(mid => mid.submenu
          ? { ...mid, submenu: { items: mid.submenu.map(leaf => ({ ...leaf })) } }
          : { ...mid }),
      },
    })),
  }

  // Apply gating on both template and cloned Electron-like Menu.
  const disabledCaps = allCapabilities({ canvas: true, mutable: false, canInsert: false })
  applySketchMenuCapabilities(template, disabledCaps)
  applySketchMenuCapabilities(clonedMenu, disabledCaps)
  assert.equal(template[0].submenu[0].submenu[0].enabled, false)
  assert.equal(clonedMenu.items[0].submenu.items[0].submenu.items[0].enabled, false)

  // Dynamically append new items to already-gated submenus (both stamped ID and unstamped English leaf).
  const dynamicStamped = { id: 'sketch-cap:mutable:999', label: 'Dynamic Mutable', enabled: true }
  const dynamicInsert = { label: 'Dynamic Shape', enabled: true }
  template[0].submenu[0].submenu.push(dynamicStamped)
  template[1].submenu.push(dynamicInsert)

  applySketchMenuCapabilities(template, disabledCaps)
  assert.equal(dynamicStamped.enabled, false, 'dynamically added stamped item must be gated')
  assert.equal(dynamicInsert.enabled, false, 'dynamically added Insert item must be gated')

  // Re-enabling capabilities updates all static and dynamic items cleanly.
  applySketchMenuCapabilities(template, allCapabilities({ canvas: true, mutable: true, canInsert: true }))
  assert.equal(template[0].submenu[0].submenu[0].enabled, true)
  assert.equal(dynamicStamped.enabled, true)
  assert.equal(dynamicInsert.enabled, true)
})

test('#7643 Windows/macOS decoupled shortcut parity and prototype-safe PATH_COMMANDS lookups', () => {
  for (const platform of ['darwin', 'win32']) {
    const figmaSketch = buildTemplate({ platform, interfaceMode: 'figma', shortcutProfile: 'sketch-like' })
    for (const alignLabel of ['Align Left', 'Align Horizontal Centers', 'Align Right', 'Align Top', 'Align Vertical Centers', 'Align Bottom']) {
      assert.equal(itemAt(figmaSketch, `Arrange > ${alignLabel}`).accelerator, undefined, `${platform} ${alignLabel}`)
    }
    assert.equal(itemAt(figmaSketch, 'View > Outlines > Show Outlines').accelerator, 'Shift+O', `${platform} Figma Outlines`)

    const sketchFigma = buildTemplate({ platform, interfaceMode: 'sketch', shortcutProfile: 'figma-like' })
    assert.equal(itemAt(sketchFigma, 'View > Outlines').accelerator, 'CmdOrCtrl+Y', `${platform} Sketch Outlines`)
  }

  // Prototype keys like toString / constructor never crash or match PATH_COMMANDS.
  const protoTemplate = [{ label: 'toString', accelerator: 'CmdOrCtrl+K' }, { label: 'constructor', accelerator: 'CmdOrCtrl+J' }]
  applyProfileMenuAccelerators(protoTemplate, {
    interfaceMode: 'figma',
    shortcutProfile: 'sketch-like',
    platform: 'win32',
    shortcutOverrides: { 'auto-layout': 'Mod+Alt+A' },
  })
  assert.equal(protoTemplate[0].accelerator, 'CmdOrCtrl+K')
  assert.equal(protoTemplate[1].accelerator, 'CmdOrCtrl+J')
})

test('#7643 shortcutOverrides can clear existing accelerators (empty/null) and bind items without an initial accelerator', () => {
  // 1. Empty string and null clear existing native menu accelerators.
  for (const clearValue of ['', null]) {
    const figma = buildTemplate({
      platform: 'darwin',
      interfaceMode: 'figma',
      shortcutOverrides: { 'auto-layout': clearValue },
    })
    assert.equal(itemAt(figma, 'Object > Add Auto Layout').accelerator, undefined, `clear with ${JSON.stringify(clearValue)}`)

    // Also clears in decoupled profile mode instead of falling back to profile chord.
    const decoupled = buildTemplate({
      platform: 'win32',
      interfaceMode: 'figma',
      shortcutProfile: 'sketch-like',
      shortcutOverrides: { 'auto-layout': clearValue },
    })
    assert.equal(itemAt(decoupled, 'Object > Add Auto Layout').accelerator, undefined)
  }

  // 2. Explicit custom override binds a supported menu row that has NO initial accelerator.
  const noInitMenu = [
    {
      label: 'Object',
      submenu: [
        { label: 'Remove Auto Layout' },
        { label: 'Add Auto Layout', accelerator: 'Shift+A' },
      ],
    },
  ]
  applyProfileMenuAccelerators(noInitMenu, {
    interfaceMode: 'figma',
    shortcutProfile: 'figma-like',
    platform: 'darwin',
    shortcutOverrides: { 'remove-auto-layout': 'Mod+Alt+Shift+A' },
  })
  assert.equal(noInitMenu[0].submenu[0].accelerator, 'CmdOrCtrl+Alt+Shift+A')
  assert.equal(noInitMenu[0].submenu[0].registerAccelerator, false)
  // Un-overridden row keeps its existing accelerator.
  assert.equal(noInitMenu[0].submenu[1].accelerator, 'Shift+A')

  // 3. Decoupled profile binds unbound items that have an explicit DECOUPLED_COMBOS entry,
  // never invents an accelerator for unmapped items, and invalid non-empty overrides fail closed.
  const withoutOverride = [{
    label: 'Object',
    submenu: [
      { label: 'Remove Auto Layout' },
      { label: 'Unmapped Action' },
      { label: 'Add Auto Layout', accelerator: 'Shift+A' },
    ],
  }]
  applyProfileMenuAccelerators(withoutOverride, {
    interfaceMode: 'figma',
    shortcutProfile: 'sketch-like',
    platform: 'darwin',
    shortcutOverrides: { 'auto-layout': 'not a chord' },
  })
  assert.equal(withoutOverride[0].submenu[0].accelerator, 'CmdOrCtrl+Alt+L')
  assert.equal(withoutOverride[0].submenu[0].registerAccelerator, false)
  assert.equal(withoutOverride[0].submenu[1].accelerator, undefined)
  assert.equal(withoutOverride[0].submenu[2].accelerator, 'CmdOrCtrl+L')

  // Normal valid override still works.
  const normalOverride = buildTemplate({
    platform: 'darwin',
    interfaceMode: 'figma',
    shortcutOverrides: { 'auto-layout': 'Mod+Alt+Shift+L' },
  })
  assert.equal(itemAt(normalOverride, 'Object > Add Auto Layout').accelerator, 'CmdOrCtrl+Alt+Shift+L')
})

function machOArm64Binary(tag) {
  const header = Buffer.alloc(32)
  header.writeUInt32LE(0xfeedfacf, 0)
  header.writeUInt32LE(0x0100000c, 4)
  return Buffer.concat([header, Buffer.from(tag, 'utf8')])
}

async function buildMacAppFixtureWithUnpackedAsar(tempRoot, { includeFontNotice = true, includeWorkerMap = true } = {}) {
  const bundleDir = path.join(tempRoot, 'Futureox Design-darwin-arm64')
  const appDir = path.join(bundleDir, 'Futureox Design.app')
  const resourcesDir = path.join(appDir, 'Contents/Resources')
  const frameworkDir = path.join(appDir, 'Contents/Frameworks/Electron Framework.framework/Versions/A')
  const stagingDir = path.join(tempRoot, 'staging')
  const electronVersion = JSON.parse(await readFile(path.join(desktopDir, 'package.json'), 'utf8')).devDependencies.electron
  const uiInventory = JSON.parse(await readFile(path.join(repoRoot, 'frontend/design-client/public/licenses/inventory.json'), 'utf8'))

  await mkdir(path.join(appDir, 'Contents/MacOS'), { recursive: true })
  await mkdir(path.join(frameworkDir, 'Resources'), { recursive: true })
  await mkdir(path.join(resourcesDir, 'electron-runtime-notices'), { recursive: true })
  await mkdir(path.join(resourcesDir, 'project-license'), { recursive: true })
  await mkdir(path.join(resourcesDir, 'sidecar'), { recursive: true })
  await mkdir(path.join(resourcesDir, 'bin'), { recursive: true })
  await mkdir(path.join(resourcesDir, 'design-mcp/src'), { recursive: true })

  // Electron runtime & macOS notices
  await writeFile(path.join(appDir, 'Contents/Info.plist'), '<plist><dict><key>CFBundleIdentifier</key><string>com.futureox.desgin</string></dict></plist>\n')
  await writeFile(path.join(appDir, 'Contents/MacOS/futureox-desgin'), machOArm64Binary('electron-launcher'))
  await writeFile(path.join(frameworkDir, 'Electron Framework'), machOArm64Binary('electron-framework'))
  await writeFile(
    path.join(frameworkDir, 'Resources/Info.plist'),
    `<plist><dict><key>CFBundleIdentifier</key><string>com.github.Electron.framework</string><key>CFBundleVersion</key><string>${electronVersion}</string></dict></plist>\n`,
  )
  await writeFile(path.join(resourcesDir, 'electron-runtime-notices/version'), `${electronVersion}\n`)
  await writeFile(path.join(resourcesDir, 'electron-runtime-notices/LICENSE'), 'Copyright (c) Electron contributors\nMIT License\n')
  await writeFile(path.join(resourcesDir, 'electron-runtime-notices/LICENSES.chromium.html'), '<!doctype html><title>Chromium Notices</title>\n')
  await mkdir(path.join(resourcesDir, 'project-license/LICENSES'), { recursive: true })
  for (const name of ['LICENSE', 'NOTICE', 'LICENSES/MIT.txt'])
    await copyFile(path.join(repoRoot, name), path.join(resourcesDir, 'project-license', name))

  // Native Rust binaries + noise LUT + MCP entry
  await writeFile(path.join(resourcesDir, 'sidecar/futureox-design-desktop-backend'), machOArm64Binary('desktop-backend'))
  for (const name of ['design-render', 'design-prepare', 'futureox-design-agent', 'design-display-probe']) {
    await writeFile(path.join(resourcesDir, 'bin', name), machOArm64Binary(name))
  }
  await writeFile(path.join(resourcesDir, 'futureox-noise-luts.v1.bin'), Buffer.from('FNL1noise-lut'))
  await writeFile(path.join(resourcesDir, 'design-mcp/src/server.mjs'), 'export const mcp = true\n')

  // Staging tree packed into app.asar using the real rendererAsarOptions(staging)
  await mkdir(path.join(stagingDir, 'src'), { recursive: true })
  await mkdir(path.join(stagingDir, 'assets/branding'), { recursive: true })
  await mkdir(path.join(stagingDir, 'renderer/assets'), { recursive: true })
  await mkdir(path.join(stagingDir, 'renderer/kernel'), { recursive: true })
  await mkdir(path.join(stagingDir, 'renderer/licenses'), { recursive: true })
  await mkdir(path.join(stagingDir, 'renderer/fonts/notosans'), { recursive: true })
  await mkdir(path.join(stagingDir, 'renderer/fonts/notoserif'), { recursive: true })
  await mkdir(path.join(stagingDir, 'renderer/color-fixtures'), { recursive: true })

  await writeFile(path.join(stagingDir, 'package.json'), JSON.stringify({ name: 'futureox-desgin', main: 'src/bootstrap.mjs' }))
  await writeFile(path.join(stagingDir, 'src/bootstrap.mjs'), 'export const ready = true\n')
  await copyFile(path.join(desktopDir, 'assets/branding/futureox-desgin.png'), path.join(stagingDir, 'assets/branding/futureox-desgin.png'))
  await writeFile(path.join(stagingDir, 'renderer/index.html'), '<!doctype html><title>Futureox Design</title>\n')

  // Large (>= 1 MiB) renderer worker & factory scripts that #7886 unpacks into app.asar.unpacked,
  // while their .js.map source maps stay packed inside app.asar.
  const clientLockText = await readFile(path.join(repoRoot, 'frontend/design-client/bun.lock'), 'utf8')
  const runtimeJsPackages = uiInventory.packages
    .map(item => item.package)
    .filter(pkg => !pkg.includes('wasmfile') && clientLockText.includes(`"${pkg}":`))
  const padComment = `// ${'x'.repeat(STREAM_THRESHOLD_BYTES)}\n`
  const scriptNames = ['factory-test.js', 'import-worker-test.js', 'memory-reclaim-bus-test.js', 'render-worker-test.js']
  for (const scriptName of scriptNames) {
    const depLines = scriptName === 'render-worker-test.js'
      ? runtimeJsPackages.map((pkg, idx) => `const dep_${idx} = ${JSON.stringify(pkg)};`)
      : ['const workerReady = true;']
    const mapPayload = JSON.stringify({
      version: 3,
      file: scriptName,
      sections: scriptName === 'render-worker-test.js'
        ? runtimeJsPackages.map((pkg, idx) => ({
            offset: { line: idx, column: 0 },
            map: { version: 3, sources: [`../../node_modules/${pkg}/index.js`], names: [], mappings: 'AAAA' },
          }))
        : [{ offset: { line: 0, column: 0 }, map: { version: 3, sources: ['../../src/worker.ts'], names: [], mappings: 'AAAA' } }],
    })
    await writeFile(
      path.join(stagingDir, 'renderer/assets', scriptName),
      `${depLines.join('\n')}\n${padComment}export const tag = ${JSON.stringify(scriptName)};\n//# sourceMappingURL=${scriptName}.map\n`,
    )
    if (includeWorkerMap || scriptName !== 'factory-test.js') {
      await writeFile(path.join(stagingDir, 'renderer/assets', `${scriptName}.map`), mapPayload)
    }
  }

  for (const pkg of uiInventory.packages) {
    await copyFile(path.join(repoRoot, 'frontend/design-client/public/licenses', pkg.file), path.join(stagingDir, 'renderer/licenses', pkg.file))
  }
  for (const ref of uiInventory.referenceImplementations ?? []) {
    await copyFile(path.join(repoRoot, 'frontend/design-client/public/licenses', ref.file), path.join(stagingDir, 'renderer/licenses', ref.file))
  }
  await copyFile(path.join(repoRoot, 'frontend/design-client/public/licenses/inventory.json'), path.join(stagingDir, 'renderer/licenses/inventory.json'))

  // Large (>= 1 MiB) kernel WASM (unpacked) + QuickJS WASM
  const kernelWasm = Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), Buffer.alloc(STREAM_THRESHOLD_BYTES, 7)])
  await writeFile(path.join(stagingDir, 'renderer/kernel/design_kernel_bg.wasm'), kernelWasm)
  await copyFile(
    path.join(repoRoot, 'frontend/design-client/node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm'),
    path.join(stagingDir, 'renderer/assets/emscripten-module-ReleaseSync.wasm'),
  )

  // Real >= 1 MiB Noto fonts (unpacked) alongside small OFL.txt & sources.json (packed inside app.asar)
  for (const [dir, fontFile] of [['notosans', 'NotoSans-Variable.ttf'], ['notoserif', 'NotoSerif-Variable.ttf']]) {
    await copyFile(path.join(repoRoot, 'frontend/design-client/public/fonts', dir, fontFile), path.join(stagingDir, 'renderer/fonts', dir, fontFile))
    await copyFile(path.join(repoRoot, 'frontend/design-client/public/fonts', dir, 'sources.json'), path.join(stagingDir, 'renderer/fonts', dir, 'sources.json'))
    if (includeFontNotice || dir !== 'notosans') {
      await copyFile(path.join(repoRoot, 'frontend/design-client/public/fonts', dir, 'OFL.txt'), path.join(stagingDir, 'renderer/fonts', dir, 'OFL.txt'))
    }
  }

  for (const name of ['hlg-highlights.png', 'pq-highlights.png', 'p3-red-icc.png', 'PROVENANCE.json']) {
    await copyFile(path.join(repoRoot, 'frontend/design-client/public/color-fixtures', name), path.join(stagingDir, 'renderer/color-fixtures', name))
  }
  await cp(path.join(desktopDir, 'third-party-notices'), path.join(resourcesDir, 'third-party-notices'), { recursive: true })

  const asarOptions = rendererAsarOptions(stagingDir)
  assert.ok(asarOptions.unpack, 'expected streamed renderer assets to produce an ASAR unpack rule')
  const appAsar = path.join(resourcesDir, 'app.asar')
  await createPackageWithOptions(stagingDir, appAsar, asarOptions)

  return { bundleDir, resourcesDir, appAsar, scriptNames }
}

test('#8068 macOS app.asar.unpacked fonts and render scripts verify cleanly against sibling ASAR notices and source maps while failing closed on gaps/tampering', async t => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'fx-issue-8068-'))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  const { bundleDir, resourcesDir, appAsar, scriptNames } = await buildMacAppFixtureWithUnpackedAsar(tempRoot)

  // Confirm @electron/asar actually unpacked the >= 1 MiB fonts, worker scripts, and WASM while keeping OFL.txt and .js.map packed.
  for (const rel of [
    'renderer/fonts/notosans/NotoSans-Variable.ttf',
    'renderer/fonts/notoserif/NotoSerif-Variable.ttf',
    'renderer/kernel/design_kernel_bg.wasm',
    ...scriptNames.map(name => `renderer/assets/${name}`),
  ]) {
    assert.equal(statFile(appAsar, path.normalize(rel)).unpacked, true, `${rel} must be unpacked`)
  }
  for (const packedRel of [
    'renderer/fonts/notosans/OFL.txt',
    'renderer/fonts/notosans/sources.json',
    'renderer/assets/render-worker-test.js.map',
  ]) {
    assert.notEqual(statFile(appAsar, path.normalize(packedRel)).unpacked, true, `${packedRel} stays packed in app.asar`)
  }

  // Run the full inventory + auditReleasePackageProblems gate (exact verify-package.mjs:316 check).
  const report = buildComponentInventory({ root: repoRoot, releaseDir: bundleDir })
  assert.equal(report.producedFrom, 'release_package_bytes')
  const pkg = report.fromPackage
  assert.ok(pkg)

  assert.deepEqual(auditReleasePackageProblems(report, { root: repoRoot }), [])
  assert.equal(pkg.fonts.length, 2, 'unpacked Noto fonts must be inventoried once each, not double-counted')
  assert.ok(pkg.fonts.every(font => font.traceable && font.notices.length > 0))
  assert.equal(pkg.wasm.filter(w => w.packagePath.endsWith('design_kernel_bg.wasm')).length, 1, 'unpacked WASM must not be double-counted')
  assert.equal(pkg.census.files.some(file => file.path.includes('app.asar.unpacked/')), false)

  // Byte re-verification and component traceability both verify the real on-disk unpacked files.
  const byteCheck = verifyPackageByteInventory(pkg, openAsar)
  assert.equal(byteCheck.ok, true, JSON.stringify(byteCheck.mismatches))
  const trace = verifyBundleComponentTraceability(pkg, openAsar, { root: repoRoot, bytesVerified: byteCheck })
  assert.equal(trace.ok, true, JSON.stringify(trace.problems))

  // Negative control 1: tampering with an unpacked render script on disk fails verifyPackageByteInventory.
  const unpackedWorker = path.join(resourcesDir, 'app.asar.unpacked/renderer/assets/render-worker-test.js')
  const originalWorker = await readFile(unpackedWorker)
  await writeFile(unpackedWorker, Buffer.concat([originalWorker, Buffer.from('\n// tampered\n')]))
  const tamperedCheck = verifyPackageByteInventory(pkg, openAsar)
  assert.equal(tamperedCheck.ok, false)
  assert.ok(tamperedCheck.mismatches.some(m => m.path.endsWith('app.asar/renderer/assets/render-worker-test.js')))
  await writeFile(unpackedWorker, originalWorker)

  // Negative control 2: dropping an undeclared rogue file inside app.asar.unpacked fails closed.
  const roguePath = path.join(resourcesDir, 'app.asar.unpacked/renderer/assets/rogue-extra.js')
  await writeFile(roguePath, 'export const rogue = true\n')
  const rogueReport = buildComponentInventory({ root: repoRoot, releaseDir: bundleDir, skipCargo: true })
  assert.ok(rogueReport.fromPackage.gaps.some(gap => gap.gap === 'undeclared_unpacked_asar_file' && gap.id.endsWith('rogue-extra.js')))
  await unlink(roguePath)

  // Negative control 3: deleting a required unpacked member fails closed.
  const unpackedFont = path.join(resourcesDir, 'app.asar.unpacked/renderer/fonts/notosans/NotoSans-Variable.ttf')
  const originalFont = await readFile(unpackedFont)
  await unlink(unpackedFont)
  const missingReport = buildComponentInventory({ root: repoRoot, releaseDir: bundleDir, skipCargo: true })
  assert.ok(missingReport.fromPackage.gaps.some(gap => gap.gap === 'missing_unpacked_asar_member'))
  await writeFile(unpackedFont, originalFont)

  // Negative control 4: missing OFL.txt or missing .js.map STILL fails closed (checks are never weakened).
  const badRoot = await mkdtemp(path.join(tmpdir(), 'fx-issue-8068-bad-'))
  t.after(() => rm(badRoot, { recursive: true, force: true }))
  const badFixture = await buildMacAppFixtureWithUnpackedAsar(badRoot, { includeFontNotice: false, includeWorkerMap: false })
  const badReport = buildComponentInventory({ root: repoRoot, releaseDir: badFixture.bundleDir })
  assert.ok(badReport.fromPackage.gaps.some(gap => gap.gap === 'font_notice_not_in_package' && gap.id.endsWith('NotoSans-Variable.ttf')))
  assert.ok(badReport.fromPackage.gaps.some(gap => gap.gap === 'bundle_source_map_unavailable' && gap.id.endsWith('factory-test.js')))
  const badProblems = auditReleasePackageProblems(badReport, { root: repoRoot })
  assert.ok(badProblems.some(msg => msg.includes('font_notice_not_in_package')), JSON.stringify(badProblems))
  assert.ok(badProblems.some(msg => msg.includes('bundle_source_map_unavailable')), JSON.stringify(badProblems))
})
