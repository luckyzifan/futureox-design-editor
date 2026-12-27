import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildAsarArchive,
  generateReleaseNoticeManifest,
  sha256Buffer,
} from './generate-release-notice-manifest.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/generate-release-notice-manifest.mjs')

async function createMinimalFixture(t, { includeReleaseDir = true, omitFromNotices = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-release-manifest-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const write = async (rel, content) => {
    const full = path.join(root, rel)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content)
    return full
  }

  const reactLicense = 'MIT License\nCopyright (c) Meta Platforms, Inc.\n'
  const reactSha = sha256Buffer(Buffer.from(reactLicense))
  const fontBytes = Buffer.from('FAKE-OTF-FONT-BYTES-FOR-TEST')
  const fontSha = sha256Buffer(fontBytes)
  const oflText = 'SIL OPEN FONT LICENSE Version 1.1\n'
  const iconBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  const serdeLicense = 'Apache-2.0 OR MIT\n'

  for (const name of ['LICENSE', 'NOTICE', 'LICENSES/MIT.txt']) {
    await write(name, await readFile(path.join(REPO_ROOT, name)))
  }
  await write(
    'THIRD_PARTY_NOTICES.md',
    [
      '# Third-party notices',
      '',
      '## UI runtime',
      omitFromNotices ? '- (omitted)' : '- react 19.3.1: MIT; `licenses/react-LICENSE.txt`.',
      '- TestFont 1.0: OFL-1.1 (`fonts/testfont/OFL.txt`).',
      '',
      '## Rust crates',
      '- All third-party crates carry verified notices under `frontend/design-desktop/third-party-notices/cargo/`.',
      '- vendored-demo 0.1.0: Apache-2.0 (`vendor/vendored-demo/LICENSE`).',
    ].join('\n'),
  )

  await write(
    'frontend/design-client/package.json',
    JSON.stringify({
      name: 'design-client',
      license: 'AGPL-3.0-only',
      dependencies: { react: '19.3.1' },
      devDependencies: { vitest: '5.1.2', vite: '6.0.0' },
    }),
  )
  await write(
    'frontend/design-client/bun.lock',
    `{
      "lockfileVersion": 1,
      "packages": {
        "react": ["react@19.3.1", "https://registry.npmjs.org/react/-/react-19.3.1.tgz", {}, "sha512-react"],
        "vitest": ["vitest@5.1.2", "https://registry.npmjs.org/vitest/-/vitest-5.1.2.tgz", {}, "sha512-vitest"],
        "vite": ["vite@6.0.0", "https://registry.npmjs.org/vite/-/vite-6.0.0.tgz", {}, "sha512-vite"],
      },
    }`,
  )
  await write(
    'frontend/design-desktop/package.json',
    JSON.stringify({
      name: 'design-desktop',
      version: '0.1.0',
      license: 'AGPL-3.0-only',
      dependencies: {},
      devDependencies: { electron: '44.7.0' },
    }),
  )
  await write(
    'frontend/design-desktop/bun.lock',
    JSON.stringify({
      lockfileVersion: 1,
      packages: {
        electron: ['electron@44.7.0', 'https://registry.npmjs.org/electron/-/electron-44.7.0.tgz', {}, 'sha512-electron'],
      },
    }),
  )
  await write('frontend/design-mcp/package.json', JSON.stringify({ name: 'design-mcp', license: 'AGPL-3.0-only', dependencies: {}, devDependencies: {} }))
  await write('frontend/design-client/public/licenses/react-LICENSE.txt', reactLicense)
  const inventoryJson = JSON.stringify({
    packages: [
      { package: 'react', version: '19.3.1', license: 'MIT', file: 'react-LICENSE.txt', sha256: reactSha, source: 'npm' },
    ],
    referenceImplementations: [],
  })
  await write('frontend/design-client/public/licenses/inventory.json', inventoryJson)

  await write('frontend/design-client/public/fonts/testfont/TestFont.ttf', fontBytes)
  await write('frontend/design-client/public/fonts/testfont/OFL.txt', oflText)
  await write(
    'frontend/design-client/public/fonts/testfont/sources.json',
    JSON.stringify({
      family: 'TestFont',
      version: '1.0',
      license: 'OFL-1.1',
      source: 'https://example.test/testfont',
      files: [{ file: 'TestFont.ttf', sha256: fontSha }],
    }),
  )
  await write('frontend/design-client/public/branding/app-icon.svg', iconBytes)

  await write(
    'design-studio/Cargo.toml',
    '[workspace]\nmembers = ["crates/design-kernel"]\n',
  )
  await write(
    'design-studio/crates/design-kernel/Cargo.toml',
    '[package]\nname = "futureox-design-kernel"\nversion = "0.1.0"\n',
  )
  await write(
    'vendor/vendored-demo/Cargo.toml',
    '[package]\nname = "vendored-demo"\nversion = "0.1.0"\nlicense = "Apache-2.0"\n',
  )
  await write('vendor/vendored-demo/LICENSE', 'Apache License 2.0\n')
  await write(
    'design-studio/Cargo.lock',
    [
      'version = 4',
      '',
      '[[package]]',
      'name = "futureox-design-kernel"',
      'version = "0.1.0"',
      'dependencies = [',
      ' "serde",',
      ' "vendored-demo",',
      ']',
      '',
      '[[package]]',
      'name = "serde"',
      'version = "1.0.210"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      'checksum = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
      '',
      '[[package]]',
      'name = "vendored-demo"',
      'version = "0.1.0"',
      '',
      '[[package]]',
      'name = "criterion"',
      'version = "0.5.1"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      'checksum = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"',
    ].join('\n'),
  )
  await write('frontend/design-desktop/third-party-notices/cargo/serde/1.0.210/LICENSE-MIT', serdeLicense)

  let releaseDir = null
  if (includeReleaseDir) {
    releaseDir = path.join(root, 'release-bundle')
    const writeBundle = async (rel, content) => {
      const full = path.join(releaseDir, rel)
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, content)
      return full
    }
    await writeBundle('electron', Buffer.from('FAKE-ELECTRON-BIN'))
    await writeBundle('version', 'v44.7.0\n')
    await writeBundle('LICENSE', 'MIT Electron License\n')
    await writeBundle('LICENSES.chromium.html', '<html>Chromium Licenses</html>\n')
    await writeBundle('resources/sidecar/futureox-design-desktop-backend', Buffer.from('FAKE-SIDECAR'))
    await writeBundle('resources/third-party-notices/cargo/serde/1.0.210/LICENSE-MIT', serdeLicense)

    const asarBytes = buildAsarArchive([
      { path: 'package.json', bytes: Buffer.from('{"name":"futureox-design-desktop","main":"main.mjs"}') },
      { path: 'main.mjs', bytes: Buffer.from('console.log("host")') },
      { path: 'renderer/index.html', bytes: Buffer.from('<!doctype html><script src="./app.js"></script>') },
      { path: 'renderer/app.js', bytes: Buffer.from('console.log("renderer")') },
      { path: 'renderer/kernel/design_kernel_bg.wasm', bytes: Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) },
      { path: 'renderer/fonts/testfont/TestFont.ttf', bytes: fontBytes },
      { path: 'renderer/fonts/testfont/OFL.txt', bytes: Buffer.from(oflText) },
      { path: 'renderer/branding/app-icon.svg', bytes: iconBytes },
      { path: 'renderer/licenses/inventory.json', bytes: Buffer.from(inventoryJson) },
      { path: 'renderer/licenses/react-LICENSE.txt', bytes: Buffer.from(reactLicense) },
    ])
    await writeBundle('resources/app.asar', asarBytes)
  }

  return { root, releaseDir }
}

test('manifest generator is deterministic, separates distribution vs dev deps, and traces release bundle + ASAR entries', async t => {
  const { root, releaseDir } = await createMinimalFixture(t)
  const first = generateReleaseNoticeManifest({ repoRoot: root, releaseDir, useCargoTree: false })
  const second = generateReleaseNoticeManifest({ repoRoot: root, releaseDir, useCargoTree: false })

  assert.equal(first.ok, true, JSON.stringify(first.failures))
  assert.deepEqual(first.failures, [])
  assert.equal(JSON.stringify(first), JSON.stringify(second), 'repeated runs must produce byte-identical JSON')

  assert.equal(first.evidenceScope.mode, 'release_bundle_and_inputs')
  assert.equal(first.evidenceScope.historicalCountsSubstituted, false)
  assert.equal(first.evidenceScope.formalSignedReleaseVerified, false)

  // Distribution vs Dev separation (JS & Rust).
  assert.deepEqual(first.distribution.javascriptRuntime.map(p => p.name), ['react'])
  assert.deepEqual(first.developmentOnly.javascript.map(p => p.name), ['electron', 'vite', 'vitest'])
  assert.equal(first.notDistribution.cargoLockTotalPackages, 4)
  assert.deepEqual(first.distribution.rustCrates.map(c => c.name), ['futureox-design-kernel', 'serde', 'vendored-demo'])
  const kernel = first.distribution.rustCrates.find(c => c.name === 'futureox-design-kernel')
  assert.equal(kernel.license, 'AGPL-3.0-only')
  assert.deepEqual(kernel.noticeFiles.map(n=>n.path), ['LICENSE', 'NOTICE', 'LICENSES/MIT.txt'])
  assert.deepEqual(first.developmentOnly.rust.map(c => c.name), ['criterion'])

  // Release bundle + ASAR trace checks.
  assert.equal(first.distribution.releaseBundle.present, true)
  assert.equal(first.distribution.releaseBundle.fileCount, 7)
  assert.equal(first.distribution.releaseBundle.asarEntryCount, 10)
  assert.deepEqual(first.noticeCoverage.unclassifiedReleaseFiles, [])
  assert.deepEqual(first.noticeCoverage.leakedDevDependencies, [])
  const fontEntry = first.distribution.releaseBundle.asarEntries.find(e => e.path === 'renderer/fonts/testfont/TestFont.ttf')
  assert.equal(fontEntry.matchedRepoComponent, 'frontend/design-client/public/fonts/testfont/TestFont.ttf')
})

test('fails closed on unclassified release files, leaked dev deps, withheld files, symlinks, and missing notices', async t => {
  // 1. Unclassified file + leaked dev dependency inside app.asar + withheld file.
  const { root, releaseDir } = await createMinimalFixture(t)
  await writeFile(path.join(releaseDir, 'mystery-payload.xyz'), 'unexpected')
  await writeFile(path.join(releaseDir, 'resources/canvas-chrome-verify.html'), 'withheld')
  await symlink(path.join(releaseDir, 'LICENSE'), path.join(releaseDir, 'sneaky-link'))
  const leakyAsar = buildAsarArchive([
    { path: 'node_modules/vitest/index.js', bytes: Buffer.from('dev leak') },
    { path: 'renderer/index.html', bytes: Buffer.from('<!doctype html>') },
    { path: 'renderer/licenses/inventory.json', bytes: Buffer.from('{}') },
  ])
  await writeFile(path.join(releaseDir, 'resources/app.asar'), leakyAsar)

  const report = generateReleaseNoticeManifest({ repoRoot: root, releaseDir, useCargoTree: false })
  assert.equal(report.ok, false)
  const reasons = new Set(report.failures.map(f => f.reason))
  assert.equal(reasons.has('unclassified_release_file'), true)
  assert.equal(reasons.has('dev_dependency_leaked'), true)
  assert.equal(reasons.has('withheld_file_in_release'), true)
  assert.equal(reasons.has('symlink_in_release_bundle'), true)
  assert.deepEqual(report.noticeCoverage.unclassifiedReleaseFiles, ['mystery-payload.xyz'])
  assert.deepEqual(report.noticeCoverage.leakedDevDependencies, [{ path: 'node_modules/vitest/index.js', package: 'vitest' }])

  // 2. Missing Chromium notice in Electron bundle.
  const missingNotice = await createMinimalFixture(t)
  await rm(path.join(missingNotice.releaseDir, 'LICENSES.chromium.html'))
  const missingReport = generateReleaseNoticeManifest({ repoRoot: missingNotice.root, releaseDir: missingNotice.releaseDir, useCargoTree: false })
  assert.equal(missingReport.ok, false)
  assert.equal(missingReport.failures.some(f => f.reason === 'missing_chromium_notice'), true)

  // 3. Component omitted from THIRD_PARTY_NOTICES.md fails closed.
  const omitted = await createMinimalFixture(t, { includeReleaseDir: false, omitFromNotices: true })
  const omittedReport = generateReleaseNoticeManifest({ repoRoot: omitted.root, useCargoTree: false })
  assert.equal(omittedReport.ok, false)
  assert.equal(omittedReport.failures.some(f => f.id === 'react' && f.reason === 'missing_from_third_party_notices'), true)

  // 4. --require-release-dir fails closed when no release directory is provided.
  const reqReport = generateReleaseNoticeManifest({ repoRoot: omitted.root, requireReleaseDir: true, useCargoTree: false })
  assert.equal(reqReport.ok, false)
  assert.equal(reqReport.failures.some(f => f.reason === 'release_dir_required_but_not_supplied'), true)
})

test('fails closed on notice SHA-256 mismatch and missing Rust crate notice text', async t => {
  const { root } = await createMinimalFixture(t, { includeReleaseDir: false })
  await writeFile(path.join(root, 'frontend/design-client/public/licenses/react-LICENSE.txt'), 'TAMPERED LICENSE')
  await rm(path.join(root, 'frontend/design-desktop/third-party-notices/cargo/serde/1.0.210/LICENSE-MIT'))

  const report = generateReleaseNoticeManifest({ repoRoot: root, useCargoTree: false })
  assert.equal(report.ok, false)
  assert.equal(report.failures.some(f => f.id === 'react' && f.reason === 'notice_hash_mismatch'), true)
  assert.equal(report.failures.some(f => f.id === 'serde@1.0.210' && f.reason === 'missing_notice_file'), true)
})

test('CLI writes deterministic JSON manifest and returns exit code 0 on clean fixture, 1 on failure', async t => {
  const { root, releaseDir } = await createMinimalFixture(t)
  const outPath = path.join(root, 'out/manifest.json')
  const okRun = spawnSync(process.execPath, [
    SCRIPT_PATH,
    `--repo-root=${root}`,
    `--release-dir=${releaseDir}`,
    `--out=${outPath}`,
    '--no-cargo-tree',
    '--quiet',
  ], { encoding: 'utf8' })
  assert.equal(okRun.status, 0, okRun.stderr)
  const written = JSON.parse(await readFile(outPath, 'utf8'))
  assert.equal(written.ok, true)
  assert.equal(written.summary.javascriptRuntimeCount, 1)

  const failRun = spawnSync(process.execPath, [
    SCRIPT_PATH,
    `--repo-root=${root}`,
    '--require-release-dir',
    '--no-cargo-tree',
    '--quiet',
  ], { encoding: 'utf8' })
  assert.equal(failRun.status, 1)
})

test('runs cleanly against the real repository checkout without substituting historical counts', () => {
  const report = generateReleaseNoticeManifest({ repoRoot: REPO_ROOT, useCargoTree: false })
  assert.equal(report.noticesDocument.present, true)
  assert.equal(report.evidenceScope.mode, 'repository_inputs_only')
  assert.equal(report.evidenceScope.historicalCountsSubstituted, false)
  assert.equal(report.evidenceScope.formalSignedReleaseVerified, false)
  assert.ok(report.evidenceScope.notExecuted.includes('release_bundle_byte_scan'))
  assert.ok(report.summary.javascriptRuntimeCount >= 10, 'expected real runtime JS packages')
  assert.ok(report.summary.javascriptDevOnlyCount > 0, 'expected separated dev-only JS packages')
  assert.ok(report.notDistribution.cargoLockTotalPackages > report.summary.rustShippedCrateCount, 'lockfile total must exceed shipped crates')
  assert.ok(report.summary.fontFileCount > 0)
  assert.ok(report.summary.iconFileCount > 0)
  // Every runtime JS package, reference implementation, vendored crate, and bundled font on disk must pass notice integrity.
  const criticalFailures = report.failures.filter(f =>
    f.kind === 'javascript_runtime' ||
    f.kind === 'reference_implementation' ||
    f.kind === 'vendor' ||
    f.kind === 'font' ||
    f.kind === 'embedded_font',
  )
  assert.deepEqual(criticalFailures, [], JSON.stringify(criticalFailures))

  // When cargo tree is available, normal shipped dependency resolution verifies every linked third-party crate cleanly.
  const withCargo = generateReleaseNoticeManifest({ repoRoot: REPO_ROOT, useCargoTree: true })
  if (withCargo.evidenceScope.rustDependencyResolution === 'cargo_tree_normal') {
    assert.equal(withCargo.ok, true, JSON.stringify(withCargo.failures))
    assert.deepEqual(withCargo.failures, [])
    assert.ok(withCargo.summary.rustDevOrUnusedLockCount > 0, 'cargo tree must separate dev/unused lockfile crates from shipped crates')
  }
})
