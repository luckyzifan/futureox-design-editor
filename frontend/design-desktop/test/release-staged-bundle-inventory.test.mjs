import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  asarFromFiles,
  auditReleasePackageProblems,
  buildComponentInventory,
  buildThirdPartyNoticesTrace,
  openAsar,
  verifyBundleComponentTraceability,
} from '../../../scripts/release-component-inventory.mjs'

const execFileAsync = promisify(execFile)
const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '../..')
const topLevelCli = path.join(repoRoot, 'scripts/release-component-inventory.mjs')
const HEX64 = /^[0-9a-f]{64}$/

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function machOArm64Binary(tag) {
  const header = Buffer.alloc(32)
  header.writeUInt32LE(0xfeedfacf, 0)
  header.writeUInt32LE(0x0100000c, 4)
  return Buffer.concat([header, Buffer.from(tag, 'utf8')])
}

async function createStagedDesktopBundleFixture(tempRoot) {
  const bundleDir = path.join(tempRoot, 'staged-dist')
  const electronDist = path.join(tempRoot, 'electron-dist')
  const electronVersion = JSON.parse(await readFile(path.join(desktopDir, 'package.json'), 'utf8')).devDependencies.electron
  const uiInventory = JSON.parse(await readFile(path.join(repoRoot, 'frontend/design-client/public/licenses/inventory.json'), 'utf8'))

  // 1. Unpacked Electron/Chromium runtime
  const frameworkDir = path.join(electronDist, 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A')
  await mkdir(path.join(frameworkDir, 'Resources'), { recursive: true })
  await mkdir(path.join(electronDist, 'Electron.app/Contents/MacOS'), { recursive: true })
  await writeFile(path.join(electronDist, 'version'), `${electronVersion}\n`)
  await writeFile(path.join(electronDist, 'LICENSE'), 'Copyright (c) Electron contributors\nMIT License\n')
  await writeFile(path.join(electronDist, 'LICENSES.chromium.html'), '<!doctype html><title>Chromium Notices</title>\n')
  await writeFile(path.join(electronDist, 'Electron.app/Contents/MacOS/Electron'), machOArm64Binary('electron-launcher'))
  await writeFile(path.join(frameworkDir, 'Electron Framework'), machOArm64Binary('electron-chromium-framework'))
  await writeFile(
    path.join(frameworkDir, 'Resources/Info.plist'),
    `<plist><dict><key>CFBundleIdentifier</key><string>com.github.Electron.framework</string><key>CFBundleVersion</key><string>${electronVersion}</string></dict></plist>`,
  )
  await writeFile(path.join(frameworkDir, 'Libraries_libffmpeg.dylib').replace('Libraries_', ''), Buffer.from('chromium-ffmpeg-dylib'))

  // 2. Staged renderer chunks, source map, WASM modules, licenses, fonts, and color fixtures
  await mkdir(path.join(bundleDir, 'renderer/assets'), { recursive: true })
  await mkdir(path.join(bundleDir, 'renderer/kernel'), { recursive: true })
  await mkdir(path.join(bundleDir, 'renderer/licenses'), { recursive: true })
  await mkdir(path.join(bundleDir, 'renderer/fonts/abeezee'), { recursive: true })
  await mkdir(path.join(bundleDir, 'renderer/color-fixtures'), { recursive: true })
  await mkdir(path.join(bundleDir, 'sidecar'), { recursive: true })
  await mkdir(path.join(bundleDir, 'bin'), { recursive: true })

  await writeFile(path.join(bundleDir, 'build-manifest.json'), JSON.stringify({
    profile: 'desktop-dev',
    platform: 'darwin',
    arch: 'arm64',
  }, null, 2))
  await writeFile(path.join(bundleDir, 'main.mjs'), 'export const hostReady = true\n')
  await writeFile(path.join(bundleDir, 'preload.cjs'), '"use strict";\n')
  await writeFile(path.join(bundleDir, 'renderer/index.html'), '<!doctype html><title>Futureox Design</title>\n')
  await writeFile(path.join(bundleDir, 'renderer/prototype.html'), '<!doctype html><title>Prototype</title>\n')
  await writeFile(path.join(bundleDir, 'renderer/assets/index.css'), ':root { color-scheme: light dark; }\n')

  const clientLockText = await readFile(path.join(repoRoot, 'frontend/design-client/bun.lock'), 'utf8')
  const runtimeJsPackages = uiInventory.packages
    .map(item => item.package)
    .filter(pkg => !pkg.includes('wasmfile') && clientLockText.includes(`"${pkg}":`))
  const bundleLines = runtimeJsPackages.map((pkg, index) => `const dep_${index} = ${JSON.stringify(pkg)};`)
  const sourceMap = JSON.stringify({
    version: 3,
    file: 'index.js',
    sections: runtimeJsPackages.map((pkg, index) => ({
      offset: { line: index, column: 0 },
      map: {
        version: 3,
        sources: [`../../node_modules/${pkg}/index.js`],
        names: [],
        mappings: 'AAAA',
      },
    })),
  })
  const jsBundle = Buffer.from(`${bundleLines.join('\n')}\nexport function app() { return dep_0 }\n//# sourceMappingURL=index.js.map\n`)
  await writeFile(path.join(bundleDir, 'renderer/assets/index.js'), jsBundle)
  await writeFile(path.join(bundleDir, 'renderer/assets/index.js.map'), sourceMap)

  for (const pkg of uiInventory.packages) {
    await copyFile(
      path.join(repoRoot, 'frontend/design-client/public/licenses', pkg.file),
      path.join(bundleDir, 'renderer/licenses', pkg.file),
    )
  }
  for (const ref of uiInventory.referenceImplementations ?? []) {
    await copyFile(
      path.join(repoRoot, 'frontend/design-client/public/licenses', ref.file),
      path.join(bundleDir, 'renderer/licenses', ref.file),
    )
  }
  await copyFile(
    path.join(repoRoot, 'frontend/design-client/public/licenses/inventory.json'),
    path.join(bundleDir, 'renderer/licenses/inventory.json'),
  )

  // Kernel WASM + QuickJS WASM
  const kernelWasm = Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), Buffer.from('design-kernel-wasm')])
  await writeFile(path.join(bundleDir, 'renderer/kernel/design_kernel_bg.wasm'), kernelWasm)
  await copyFile(
    path.join(repoRoot, 'frontend/design-client/node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm'),
    path.join(bundleDir, 'renderer/assets/emscripten-module-ReleaseSync.wasm'),
  )

  // Bundled font + OFL notice + sources.json
  for (const name of ['ABeeZee-Regular.ttf', 'OFL.txt', 'sources.json']) {
    await copyFile(
      path.join(repoRoot, 'frontend/design-client/public/fonts/abeezee', name),
      path.join(bundleDir, 'renderer/fonts/abeezee', name),
    )
  }

  // Color fixtures + PROVENANCE.json + moxcms notices
  for (const name of ['hlg-highlights.png', 'pq-highlights.png', 'p3-red-icc.png', 'PROVENANCE.json']) {
    await copyFile(
      path.join(repoRoot, 'frontend/design-client/public/color-fixtures', name),
      path.join(bundleDir, 'renderer/color-fixtures', name),
    )
  }

  // Native Rust binaries + noise LUT
  await writeFile(path.join(bundleDir, 'sidecar/futureox-design-desktop-backend'), machOArm64Binary('desktop-backend'))
  for (const name of ['design-render', 'design-prepare', 'futureox-design-agent', 'design-display-probe']) {
    await writeFile(path.join(bundleDir, 'bin', name), machOArm64Binary(name))
  }
  await writeFile(path.join(bundleDir, 'futureox-noise-luts.v1.bin'), Buffer.from('noise-lut-v1'))

  return { bundleDir, electronDist, electronVersion, kernelWasm }
}

test('staged desktop bundle (--bundle-dir) maps every shipped component 1:1 to inventory, license notice, SHA-256, and THIRD_PARTY_NOTICES.md', async t => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'fx-staged-inventory-'))
  t.after(() => rm(tempRoot, { recursive: true, force: true }))

  const { bundleDir, electronDist, electronVersion, kernelWasm } = await createStagedDesktopBundleFixture(tempRoot)
  const noticesTrace = buildThirdPartyNoticesTrace(repoRoot)
  assert.equal(noticesTrace.present, true)
  assert.match(noticesTrace.sha256, HEX64)

  const report = buildComponentInventory({
    root: repoRoot,
    bundleDir,
    electronDist,
  })

  assert.equal(report.producedFrom, 'staged_bundle_bytes')
  assert.equal(report.scope, 'staged_desktop_bundle_bytes_not_a_signed_installer')
  assert.equal(report.releaseAcceptance, 'not_closed')
  assert.equal(report.formalSignedPackage, 'not_supplied')
  assert.equal(report.thirdPartyNoticesDocument.sha256, noticesTrace.sha256)

  const pkg = report.fromPackage
  assert.ok(pkg)
  assert.equal(pkg.triple, 'darwin-arm64')
  assert.equal(pkg.target, 'aarch64-apple-darwin')
  assert.equal(pkg.electron.version, electronVersion)
  assert.equal(pkg.electron.traceable, true)

  const problems = auditReleasePackageProblems(report, { allowStagedBundle: true, root: repoRoot })
  assert.deepEqual(problems, [])

  const traceability = verifyBundleComponentTraceability(pkg, openAsar, { root: repoRoot })
  assert.equal(traceability.ok, true, JSON.stringify(traceability.problems))
  assert.ok(traceability.checkedComponents > 250)

  // Every required shipped component class is present and 100% traceable
  for (const kind of ['electron', 'javascript', 'wasm', 'native', 'rust', 'font', 'icon', 'color-fixture']) {
    const items = pkg.components.filter(item => item.kind === kind)
    assert.ok(items.length > 0, `expected shipped components for kind=${kind}`)
    for (const item of items) {
      assert.equal(item.traceable, true, `${kind}:${item.id} gap=${item.gap}`)
      assert.ok(typeof item.version === 'string' && item.version.length > 0, `${kind}:${item.id} version`)
      assert.ok(typeof item.source === 'string' && item.source.length > 0, `${kind}:${item.id} source`)
      assert.ok(typeof item.license === 'string' && item.license.length > 0, `${kind}:${item.id} license`)
      assert.match(item.sha256, HEX64, `${kind}:${item.id} sha256`)
      assert.ok(item.notices.length > 0, `${kind}:${item.id} notices`)
      assert.equal(item.thirdPartyNotices.path, 'THIRD_PARTY_NOTICES.md')
      assert.equal(item.thirdPartyNotices.sha256, noticesTrace.sha256)
      assert.equal(item.thirdPartyNotices.traceable, true)
      assert.ok(noticesTrace.sections.includes(item.thirdPartyNotices.section), `${kind}:${item.id} section`)
    }
  }

  // Verify kernel WASM & all 5 native binaries match exact disk hashes
  const kernelComponent = pkg.components.find(item => item.kind === 'wasm' && item.name === 'futureox-design-kernel')
  assert.equal(kernelComponent.sha256, sha256(kernelWasm))
  assert.equal(pkg.native.length, 5)

  // Strictly separates shipped runtime deps from dev/test/build-only npm & Cargo packages
  for (const devPkg of ['vite', 'vitest', 'typescript', 'rolldown', 'jsdom', '@playwright/test', '@electron/packager', 'amaro']) {
    assert.equal(pkg.javascript.developmentOnly.includes(devPkg), true, `dev package ${devPkg} classified`)
    assert.equal(pkg.components.some(item => item.name === devPkg), false, `dev package ${devPkg} must not be in shipped components`)
  }
  assert.equal(pkg.javascript.developmentOnly.includes('esbuild'), false, 'removed bundler must not remain a dev dependency')
  assert.equal(pkg.summary.javascriptDevelopmentLeaked, 0)
  assert.ok(pkg.rust.buildOnly.length > 0, 'proc-macro build-only crates separated from runtime')
  assert.equal(pkg.components.some(item => item.kind === 'rust' && pkg.rust.buildOnly.some(macroCrate => macroCrate.id === item.id)), false)
  assert.ok(pkg.notDistribution.notInThisPackage.includes('utoipa@6.0.0') || pkg.summary.lockPackagesNotInPackage > 50)

  // Top-level CLI entrypoint (`scripts/release-component-inventory.mjs --bundle-dir=... --require-bundle`)
  const { stdout } = await execFileAsync(process.execPath, [
    topLevelCli,
    `--bundle-dir=${bundleDir}`,
    `--electron-dist=${electronDist}`,
    '--require-bundle',
  ], { cwd: repoRoot, timeout: 60_000 })
  const cliSummary = JSON.parse(stdout)
  assert.equal(cliSummary.producedFrom, 'staged_bundle_bytes')
  assert.equal(cliSummary.releaseAcceptance, 'not_closed')
  assert.deepEqual(cliSummary.packageProblems, [])

  // Negative control 1: tampering with a shipped binary invalidates SHA-256 verification
  await writeFile(path.join(bundleDir, 'renderer/kernel/design_kernel_bg.wasm'), Buffer.concat([kernelWasm, Buffer.from([0xff])]))
  const tamperedTrace = verifyBundleComponentTraceability(pkg, openAsar, { root: repoRoot })
  assert.equal(tamperedTrace.ok, false)
  await writeFile(path.join(bundleDir, 'renderer/kernel/design_kernel_bg.wasm'), kernelWasm)

  // Negative control 2: leaking a dev dependency into the bundle source map fails closed
  const leakedMap = JSON.stringify({
    version: 3,
    file: 'index.js',
    sections: [
      { offset: { line: 0, column: 0 }, map: { version: 3, sources: ['../../node_modules/react/index.js'], names: [], mappings: 'AAAA' } },
      { offset: { line: 1, column: 0 }, map: { version: 3, sources: ['../../node_modules/vitest/index.js'], names: [], mappings: 'AAAA' } },
    ],
  })
  await writeFile(path.join(bundleDir, 'renderer/assets/index.js.map'), leakedMap)
  const leakedReport = buildComponentInventory({ root: repoRoot, bundleDir, electronDist, skipCargo: true })
  assert.equal(leakedReport.fromPackage.summary.javascriptDevelopmentLeaked, 1)
  const leakedProblems = auditReleasePackageProblems(leakedReport, { allowStagedBundle: true, root: repoRoot })
  assert.ok(leakedProblems.includes('development dependency leaked into the package'))

  // Negative control 3: packaged .app layout passed via --bundle-dir also verifies 1:1 with THIRD_PARTY_NOTICES.md
  const appDir = path.join(tempRoot, 'futureox-desgin.app')
  await mkdir(path.join(appDir, 'Contents/Resources/project-license'), { recursive: true })
  await writeFile(path.join(appDir, 'Contents/Info.plist'), '<plist/>')
  await mkdir(path.join(appDir, 'Contents/Resources/project-license/LICENSES'), { recursive: true })
  for (const name of ['LICENSE', 'NOTICE', 'LICENSES/MIT.txt'])
    await copyFile(path.join(repoRoot, name), path.join(appDir, 'Contents/Resources/project-license', name))
  await writeFile(path.join(appDir, 'Contents/Resources/app.asar'), asarFromFiles([
    { path: 'renderer/index.html', bytes: Buffer.from('<!doctype html>\n') },
  ]))
  const packagedViaBundleFlag = buildComponentInventory({ root: repoRoot, bundleDir: appDir, skipCargo: true })
  assert.equal(packagedViaBundleFlag.producedFrom, 'release_package_bytes')
  assert.equal(packagedViaBundleFlag.fromPackage.thirdPartyNoticesDocument.sha256, noticesTrace.sha256)
})

test('all shipped Rust targets (Linux, macOS, Windows x64/arm64, WASM) have complete third-party notice texts (#88)', () => {
  const report = buildComponentInventory({
    root: repoRoot,
    releaseDir: path.join(repoRoot, 'frontend/design-desktop/release-missing'),
    electronDist: null,
  })
  assert.deepEqual(report.rust.errors, [], `cargo tree failed for a target: ${JSON.stringify(report.rust.errors)}`)
  const rustGaps = report.rust.crates.filter(crate => crate.thirdParty && !crate.traceable)
  assert.deepEqual(
    rustGaps.map(crate => `${crate.id} (${crate.platforms.join(',')}): ${crate.gap}`),
    [],
    'Every third-party crate shipped on Linux, macOS, Windows, or WASM must have materialized notice texts under third-party-notices/cargo/',
  )
  assert.equal(
    report.measurement.distributedRustCratesWithNoticeText,
    report.measurement.distributedRustCrates,
  )
  for (const version of ['1.1.0', '2.1.3']) {
    const crate = report.rust.crates.find(item => item.id === `rustc-hash@${version}`)
    assert.ok(crate, `rustc-hash@${version} must be in the shipped Rust graph`)
    assert.equal(crate.traceable, true, `rustc-hash@${version}: ${crate.gap}`)
    assert.equal(crate.notices.length, 2)
    assert.ok(crate.notices.every(notice => notice.path.includes(`/cargo/rustc-hash/${version}/`)))
  }
  const brokenNotices = [...report.notices, ...(report.referenceNotices ?? [])].filter(item => !item.matchesInventory)
  assert.deepEqual(brokenNotices, [])
  assert.deepEqual(report.fonts.filter(font => !font.traceable), [])
  assert.deepEqual(report.unresolvedPackageInputs, [])
})
