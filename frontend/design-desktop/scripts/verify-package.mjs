import { desktopProductName } from '../src/app-identity.mjs'
import { assertPackagedFfmpeg } from './ffmpeg-bundle.mjs'
import { verifyMcp } from './mcp-bundle.mjs'
import { verifyPackagedMcpTransport } from '../test/runtime/packaged-mcp-transport.mjs'
import { verifyWasmIdentity } from './wasm-identity.mjs'
import { BUNDLED_HOST_ENTRIES, buildInputs, hostBundleHashes, targetCrtContract, validateDesktopTarget } from './build-inputs.mjs'
import { hashFilesNode } from '../../../scripts/fastscan.mjs'
import { documentChildEnvironment } from '../src/document-capacity.mjs'
import { assertCleanRendererStaging, packageRendererFilter, packageSourceFilter } from './package-source.mjs'
import { auditReleasePackageProblems, buildComponentInventory } from './release-component-inventory.mjs'
import { verifyDeclaredResourceList, verifyPackagedAttribution } from './release-package-resources.mjs'
import { assertStaticMsvcCrtBuffer, WINDOWS_NATIVE_PACKAGE_BINARIES } from './pe-imports.mjs'
import { assertBinaryTargetBuffer } from './install-sidecar.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, readdir, mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const core = path.resolve(desktop, '../..')
const require = createRequire(import.meta.url)
const asar = require(
  require.resolve('@electron/asar', {
    paths: [path.dirname(require.resolve('@electron/packager'))],
  }),
)
const exact = process.argv.includes('--exact')
const preview = process.argv.includes('--preview')
const buildTag = process.argv.find(value => value.startsWith('--build-tag='))?.slice('--build-tag='.length)
if (buildTag !== undefined && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(buildTag)) throw new Error('Invalid build tag')
const local = process.argv.includes('--local')
const peImportsOnly = process.argv.includes('--pe-imports-only')
if ([exact, preview, local].filter(Boolean).length > 1) throw new Error('Select only one package variant')
const product = desktopProductName()
const packageName = exact ? `${product} Exact` : preview ? `${product} Preview` : product
const outputRoot = path.join(desktop, 'release', ...(local ? ['local'] : exact ? ['exact'] : preview ? ['preview'] : []), ...(buildTag ? [buildTag] : []))
const explicitBundle = process.argv.slice(2).find(value => !value.startsWith('--'))
const temporary = await mkdtemp(path.join(os.tmpdir(), 'forma-package-verify-'))
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function files(directory, prefix = '', filter = null) {
  const result = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    if (filter && !filter(full)) continue
    const relative = path.join(prefix, entry.name)
    if (entry.isDirectory())
      result.push(...(await files(full, relative, filter)))
    else if (entry.isFile()) result.push(relative)
    else throw new Error(`Unexpected non-regular package input: ${relative}`)
  }
  return result.sort()
}
function version(command, args) {
  const child = spawnSync(command, args, { encoding: 'utf8', cwd: core })
  return child.status === 0 ? child.stdout.trim() : 'unavailable'
}
const manifest = {
  format: 1,
  createdAt: new Date().toISOString(),
  platform: null,
  arch: null,
  claims:
    'Source/artifact identity, unsigned resource-list bytes, and real subprocess contracts; not GUI, signing, notarization, installer launch, or formal release acceptance.',
  toolchain: {
    electron: require('electron/package.json').version,
    packager: JSON.parse(await readFile(path.join(desktop, 'package.json'), 'utf8'))
      .devDependencies['@electron/packager'],
    node: process.version,
    bun: version('bun', ['--version']),
    rustc: version('rustc', ['--version']),
  },
  sources: {},
  artifacts: {},
  checks: [],
  status: 'running',
}
const report = path.join(outputRoot, 'package-verification.json')
try {
  const build = JSON.parse(await readFile(path.join(desktop, 'dist/build-manifest.json'), 'utf8'))
  const target = validateDesktopTarget(build)
  const targetPlatform = target.platform
  const targetArch = target.arch
  manifest.platform = targetPlatform
  manifest.arch = targetArch
  const bundle = path.resolve(
    explicitBundle || path.join(outputRoot, `${packageName}-${targetPlatform}-${targetArch}`),
  )
  const resources =
    targetPlatform === 'darwin'
      ? path.join(bundle, `${packageName}.app/Contents/Resources`)
      : path.join(bundle, 'resources')
  const archive = path.join(resources, 'app.asar')
  const binaryName = `futureox-design-desktop-backend${targetPlatform === 'win32' ? '.exe' : ''}`
  const binary = path.join(resources, 'sidecar', binaryName)
  const crossTarget = targetPlatform !== process.platform ||
    (targetArch !== 'universal' && targetArch !== process.arch)
  const windows = targetPlatform === 'win32'
  if (windows) {
    const contract = targetCrtContract(build.rustTarget)
    assert.equal(contract.rustTarget, build.rustTarget, 'Windows build must declare its Rust target')
    assert.equal(contract.crt, build.crt, 'Windows executable CRT contract must match its Rust target')
    assert.ok(['static-msvc', 'gnullvm', 'gnu'].includes(build.crt), 'Unsupported Windows CRT contract')
  }
  const staticMsvc = windows && build.crt === 'static-msvc'
  assert.deepEqual(
    await buildInputs(core),
    build.sources,
    'Build inputs changed; rebuild before packaging',
  )
  manifest.build = build
  assert.deepEqual(await hostBundleHashes(path.join(desktop, 'dist')), build.hostBundles, 'Desktop host bundle hash mismatch')
  if (local) assert.equal(build.profile, 'release', 'The desktop package must use a release Rust sidecar')
  if (peImportsOnly) {
    assert.ok(staticMsvc, '--pe-imports-only requires a Windows build with the static MSVC CRT contract')
    manifest.peImports = {}
    for (const relative of WINDOWS_NATIVE_PACKAGE_BINARIES) {
      const packaged = await readFile(path.join(resources, ...relative.split('/')))
      const built = await readFile(path.join(desktop, 'dist', ...relative.split('/')))
      assert.equal(sha(packaged), sha(built), `${relative} must match the current build`)
      const checked = assertStaticMsvcCrtBuffer(packaged, { label: relative, expectedArch: targetArch })
      manifest.artifacts[relative] = sha(packaged)
      manifest.peImports[relative] = { arch: checked.arch, importCount: checked.importCount, crt: 'static-msvc' }
    }
    manifest.checks.push('Windows PE static MSVC CRT import table check (0 dynamic vcruntime140/msvcp140 imports)')
    manifest.status = 'passed'
  } else {
  if (targetPlatform === 'darwin') {
    if (process.platform === 'darwin') {
      const plist = path.join(bundle, `${packageName}.app/Contents/Info.plist`)
      const result = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8', shell: false })
      assert.equal(result.status, 0, 'Packaged Info.plist must be readable')
      const info = JSON.parse(result.stdout)
      const expectedId = local ? 'com.futureox.desgin.local' : exact ? 'com.futureox.desgin.exact' : preview ? 'com.futureox.desgin.preview' : 'com.futureox.desgin'
      assert.equal(info.CFBundleIdentifier, expectedId)
      assert.ok(info.CFBundleDocumentTypes?.some(type => type.CFBundleTypeRole === 'Editor' && type.LSItemContentTypes?.includes('com.futureox.desgin.document')))
      assert.ok(info.UTExportedTypeDeclarations?.some(type => type.UTTypeIdentifier === 'com.futureox.desgin.document' && type.UTTypeTagSpecification?.['public.filename-extension']?.includes('fd')))
      manifest.checks.push('macOS bundle identity and .fd UTI document registration')
    } else {
      manifest.checks.push('macOS Info.plist verification not run: host is not macOS')
    }
  }
  asar.extractAll(archive, temporary)
  assertCleanRendererStaging(temporary)
  // The packaged entry/preload are the bundled build artifacts, not the raw
  // source copies; their provenance is the source-hashed build manifest.
  for (const [source, packaged, filter] of [
    [path.join(desktop, 'assets'), path.join(temporary, 'assets')],
    [path.join(desktop, 'src'), path.join(temporary, 'src'), packageSourceFilter(path.join(desktop, 'src'))],
    [path.join(desktop, 'dist/renderer'), path.join(temporary, 'renderer'), packageRendererFilter(path.join(desktop, 'dist/renderer'), { externalizeNotoSansSc: true, externalizeExtensionFonts: process.env.FUTUREOX_SLIM_FONT_PACK === '1' })],
  ]) {
    const names = await files(source, '', filter)
    assert.deepEqual(
      await files(packaged),
      names,
      'Packaged file inventory must match build inputs',
    )
    const bundledSource = source === path.join(desktop, 'src')
    const sourceFiles = bundledSource
      ? names.filter(name => !BUNDLED_HOST_ENTRIES.includes(name))
      : names
    const [sourceHashes, packagedHashes] = await Promise.all([
      hashFilesNode(source, sourceFiles),
      hashFilesNode(packaged, names),
    ])
    for (const name of names) {
      const expected = bundledSource && BUNDLED_HOST_ENTRIES.includes(name)
        ? build.hostBundles[name] : sourceHashes[name]
      assert.equal(
        packagedHashes[name],
        expected,
        `Stale packaged file: ${name}`,
      )
      manifest.artifacts[path.relative(temporary, path.join(packaged, name))] = expected
    }
  }
  const native = await readFile(binary)
  assert.equal(
    sha(native),
    sha(await readFile(path.join(desktop, 'dist/sidecar', binaryName))),
    'Sidecar must match build output',
  )
  assertBinaryTargetBuffer(native, {
    platform: targetPlatform,
    arch: targetArch,
    label: `sidecar/${binaryName}`,
  })
  if (staticMsvc) {
    manifest.peImports = {}
    const checked = assertStaticMsvcCrtBuffer(native, {
      label: `sidecar/${binaryName}`,
      expectedArch: targetArch,
    })
    manifest.peImports[`sidecar/${binaryName}`] = {
      arch: checked.arch,
      importCount: checked.importCount,
      crt: 'static-msvc',
    }
  }
  await verifyMcp(core, path.join(resources, 'design-mcp'))
  const executable = targetPlatform === 'darwin' ? path.join(resources, '../MacOS/futureox-desgin')
    : path.join(bundle, targetPlatform === 'win32' ? 'futureox-design.exe' : 'futureox-desgin')
  if (!crossTarget) {
    await verifyPackagedMcpTransport({ resources, executable, hostSource: temporary })
    manifest.checks.push('packaged Electron stdio + loopback HTTP discovery, reads and resource revocation')
  } else {
    manifest.checks.push(`packaged Electron transport not run: ${targetPlatform}/${targetArch} package is cross-target on ${process.platform}/${process.arch}`)
  }
  manifest.artifacts['app.asar'] = sha(await readFile(archive))
  manifest.artifacts[`sidecar/${binaryName}`] = sha(native)
  for (const name of ['design-render', 'design-prepare', 'futureox-design-agent', 'design-display-probe']) {
    const filename = `${name}${targetPlatform === 'win32' ? '.exe' : ''}`
    const packaged = await readFile(path.join(resources, 'bin', filename))
    assert.equal(sha(packaged), sha(await readFile(path.join(desktop, 'dist/bin', filename))), `${name} must match the current build`)
    assertBinaryTargetBuffer(packaged, {
      platform: targetPlatform,
      arch: targetArch,
      label: `bin/${filename}`,
    })
    if (staticMsvc) {
      const checked = assertStaticMsvcCrtBuffer(packaged, {
        label: `bin/${filename}`,
        expectedArch: targetArch,
      })
      manifest.peImports[`bin/${filename}`] = {
        arch: checked.arch,
        importCount: checked.importCount,
        crt: 'static-msvc',
      }
    }
    manifest.artifacts[`bin/${filename}`] = sha(packaged)
  }
  // The shared read-only LUT resource lives at the runtime root; every native
  // role maps this one file, so its bytes must match the build output exactly.
  const lutName = 'futureox-noise-luts.v1.bin'
  const packagedLuts = await readFile(path.join(resources, lutName))
  assert.equal(sha(packagedLuts), sha(await readFile(path.join(desktop, 'dist', lutName))), 'LUT resource must match the current build')
  assert.equal(packagedLuts.subarray(0, 4).toString('ascii'), 'FNL1', 'LUT resource magic must be FNL1')
  manifest.artifacts[lutName] = sha(packagedLuts)
  if (staticMsvc) {
    manifest.checks.push('Windows PE static MSVC CRT import table check (0 dynamic vcruntime140/msvcp140 imports)')
  }
  const ffmpegBytes = await assertPackagedFfmpeg({
    platform: targetPlatform,
    arch: targetArch,
    resourcesBin: path.join(resources, 'bin'),
    distBin: path.join(desktop, 'dist/bin'),
  })
  if (ffmpegBytes.present) {
    const ffmpegName = targetPlatform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    manifest.artifacts[`bin/${ffmpegName}`] = sha(ffmpegBytes.bytes)
    manifest.checks.push('bundled ffmpeg identity')
  } else {
    manifest.checks.push('ffmpeg not vendored for this platform')
  }
  // The generated WASM may be nested under assets or wasm; verify every packaged WASM
  // against its canonical public input, including Vite content-hashed filenames.
  // Filename mapping never substitutes for exact byte identity.
  const rendererFiles = await files(path.join(temporary, 'renderer'))
  const wasmFiles = rendererFiles.filter((name) => name.endsWith('.wasm'))
  assert.ok(wasmFiles.length, 'The package must contain the real WASM kernel')
  const publicFiles = await files(path.join(core, 'frontend/design-client/public'))
  const wasmSources = await Promise.all(
    publicFiles
      .filter((name) => name.endsWith('.wasm'))
      .map(async (name) => ({
        name,
        sha256: sha(await readFile(path.join(core, 'frontend/design-client/public', name))),
      })),
  )
  const requireClient = createRequire(path.join(core, 'frontend/design-client/package.json'))
  // Only the release-sync QuickJS variant is a runtime dependency; the debug and
  // asyncify variants are deduped out of the dependency graph and must never ship.
  for (const variant of [
    '@jitl/quickjs-wasmfile-release-sync',
  ]) {
    const wasm = path.join(path.dirname(requireClient.resolve(`${variant}/package.json`)), 'dist/emscripten-module.wasm')
    wasmSources.push({ name: path.relative(core, wasm), sha256: sha(await readFile(wasm)) })
  }
  for (const name of wasmFiles) {
    verifyWasmIdentity(
      name,
      sha(await readFile(path.join(temporary, 'renderer', name))),
      wasmSources,
    )
  }
  let resourceList
  try {
    resourceList = JSON.parse(await readFile(path.join(temporary, 'resource-list.json'), 'utf8'))
  } catch (error) {
    throw new Error(`Unsigned resource list is missing from the package (${error.message})`)
  }
  verifyDeclaredResourceList(resourceList, {
    appRoot: temporary,
    resourcesRoot: resources,
    profile: build.profile,
    platform: targetPlatform,
    arch: targetArch,
    ...(build.crt !== undefined ? { crt: build.crt } : {}),
  })
  manifest.checks.push('unsigned resource list matches packaged JS, WASM and native bytes')
  verifyPackagedAttribution({
    bundle,
    resources,
    core,
    desktop,
    expectedElectronVersion: manifest.toolchain.electron,
    platform: targetPlatform,
  })
  manifest.checks.push('Electron, Chromium, project MIT, font, and Cargo notices are present in the package')
  const inventory = buildComponentInventory({ root: core, releaseDir: bundle })
  const packageProblems = auditReleasePackageProblems(inventory)
  assert.deepEqual(
    packageProblems,
    [],
    `Packaged component/notice inventory failed: ${packageProblems.join('; ')}`,
  )
  manifest.checks.push('package byte component and notice inventory has zero blocking gaps or unclassified files')
  const sourceDirectories = [
    'frontend/design-desktop/src',
    'frontend/design-desktop/scripts',
    'frontend/design-desktop/test',
    'frontend/design-client/src',
    'design-studio/crates/design-foundation/src',
    'design-studio/crates/design-noise/src',
    'design-studio/crates/design-geometry/src',
    'design-studio/crates/design-color/src',
    'design-studio/crates/design-raster/src',
    'design-studio/crates/design-native-accel/src',
    'design-studio/crates/design-native-accel/csrc',
    'design-studio/crates/design-runtime/src',
    'design-studio/crates/design-formats/src',
    'design-studio/crates/design-kernel/src',
    'design-studio/crates/design-desktop-backend/src',
  ]
  const sourceEntries = (
    await Promise.all(sourceDirectories.map(async directory =>
      (await files(path.join(core, directory))).map(name => path.posix.join(directory, name.split(path.sep).join('/'))),
    ))
  ).flat()
  sourceEntries.push(
    'frontend/design-client/bun.lock',
    'frontend/design-desktop/bun.lock',
    'frontend/design-desktop/package.json',
    'design-studio/Cargo.lock',
    'rust-toolchain.toml',
  )
  const sourceHashes = await hashFilesNode(core, sourceEntries)
  for (const relative of sourceEntries) manifest.sources[relative] = sourceHashes[relative]
  manifest.checks.push(
    'ASAR host/renderer identity',
    'native sidecar build identity and format',
    'public/packaged WASM identity',
  )
  if (!crossTarget) {
    const tests = [
      'test/preload.test.mjs',
      'test/sidecar-lifecycle.test.mjs',
      'test/runtime/sidecar-runtime.test.mjs',
      'test/runtime/workspace-runtime.test.mjs',
    ]
    const result = spawnSync(process.execPath, ['--test', ...tests], {
      cwd: desktop,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 60_000,
      shell: false,
      env: documentChildEnvironment({
        ...process.env,
        CORE_DESKTOP_SIDECAR: binary,
        CORE_DESKTOP_TEST_SOURCE: pathToFileURL(path.join(temporary, 'src') + path.sep).href,
      }),
    })
    const log = `${result.stdout || ''}${result.stderr || ''}`
    process.stdout.write(log)
    await mkdir(path.dirname(report), { recursive: true })
    await writeFile(path.join(outputRoot, 'package-verification.log'), log)
    manifest.artifacts['package-verification.log'] = sha(Buffer.from(log))
    assert.equal(
      result.status,
      0,
      'Packaged preload and real-child persistence/lifecycle tests must pass',
    )
    manifest.checks.push(
      'packaged preload contract',
      'real child timeout/termination',
      'packaged Rust save/conflict/recovery/restart',
    )
  } else {
    manifest.runtimeVerification = 'not_run_cross_target'
    manifest.claims = `${manifest.claims} Cross-target packages (${targetPlatform}/${targetArch} on ${process.platform}/${process.arch}) pass static byte and target checks only; runtime subprocesses were not executed.`
    manifest.checks.push('cross-target package: runtime subprocess checks not run on this host')
  }
  manifest.status = 'passed'
  }
} catch (error) {
  manifest.status = 'failed'
  manifest.error = error.message
  throw error
} finally {
  await mkdir(path.dirname(report), { recursive: true })
  await writeFile(report, `${JSON.stringify(manifest, null, 2)}\n`)
  await rm(temporary, { recursive: true, force: true })
  console.log(`Package verification report: ${report}`)
}
