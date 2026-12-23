import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashReadonlyFile } from '../scripts/release-package-resources.mjs'
import {
  locateStagedArtifacts,
  runStagedReleaseAcceptance,
  runStagedReleaseAcceptanceCli,
  verifySourceFixturesImmutable,
} from '../../../scripts/verify-staged-release-acceptance.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(testDir, '../../..')
const HEX64 = /^[0-9a-f]{64}$/

const artifacts = locateStagedArtifacts({ root: repoRoot })
const hasStagedRuntime = Boolean(artifacts.sidecarBinary && artifacts.kernelWasm && artifacts.kernelJs)

test('staged desktop release workflow binds artifact SHA-256 hashes, completes open -> navigate -> edit -> undo -> autosave -> close/reopen -> PNG/SVG/PDF export, keeps .sketch/.fig/.fd read-only immutable, and labels staged vs signed-installer scope honestly', { skip: !hasStagedRuntime }, async () => {
  const report = await runStagedReleaseAcceptance({ root: repoRoot, requireArtifacts: true })
  assert.equal(report.status, 'passed_staged_workflow')
  assert.deepEqual(report.issues, [84, 85])
  assert.equal(report.platform, process.platform)
  assert.equal(report.arch, process.arch)

  // Honest AGENTS.md Rule 5 boundaries: never claims signed OS installer or real-GPU GUI acceptance
  assert.equal(report.evidenceKind, 'staged_local_runtime_and_sidecar_workflow')
  assert.equal(report.formalReleaseInstaller, 'not_supplied')
  assert.equal(report.signedInstallerGuiLaunched, false)
  assert.equal(report.externalClientAcceptance, false)
  assert.equal(report.releaseAcceptance, 'not_closed')
  assert.equal(report.distinguishDevFromRelease.claimsSignedNotarizedInstaller, false)
  assert.equal(report.distinguishDevFromRelease.claimsRealGpuGuiWindow, false)

  // Exact SHA-256 bindings for every runtime artifact
  assert.match(report.artifactBindings.electronSha256, HEX64)
  assert.match(report.artifactBindings.sidecarSha256, HEX64)
  assert.match(report.artifactBindings.kernelWasmSha256, HEX64)
  assert.match(report.artifactBindings.mcpCliSha256, HEX64)
  assert.match(report.artifactBindings.mcpFigmaCliSha256, HEX64)

  // Every workflow step passed in exact sequence
  assert.deepEqual(
    report.steps.map(step => step.id),
    [
      'open',
      'navigate',
      'edit',
      'undo',
      'autosave',
      'close_reopen',
      'native_export',
      'mcp_external_client_closure',
      'original_design_sha_unchanged',
    ],
  )
  for (const step of report.steps) assert.equal(step.status, 'passed', step.id)

  const exportStep = report.steps.find(step => step.id === 'native_export')
  assert.equal(exportStep.png.width, 240)
  assert.equal(exportStep.png.height, 160)
  assert.match(exportStep.png.sha256, HEX64)
  assert.match(exportStep.svg.sha256, HEX64)
  assert.match(exportStep.pdf.sha256, HEX64)
  assert.ok(exportStep.figRoundtripBytes > 32)

  // Source .sketch, .fig, and .fd fixtures stayed 100% read-only unchanged
  assert.equal(report.originals.allImmutable, true)
  assert.equal(report.originals.directoryUnchanged, true)
  assert.deepEqual(report.originals.files.map(file => file.format), ['sketch', 'fig', 'fd'])
  for (const file of report.originals.files) {
    assert.equal(file.unchanged, true)
    assert.equal(file.sha256Before, file.sha256After)
    assert.match(file.sha256Before, HEX64)
  }
})

test('documented --bundle-dir and --electron-dist paths are resolved without falling back to checkout defaults', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-staged-explicit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const sourceRoot = path.join(root, 'source')
  const bundleDir = path.join(root, 'bundle')
  const electronDist = path.join(root, 'electron-dist')
  const exe = process.platform === 'win32' ? '.exe' : ''
  const sidecar = path.join(bundleDir, `sidecar/futureox-design-desktop-backend${exe}`)
  const wasm = path.join(bundleDir, 'renderer/kernel/design_kernel_bg.wasm')
  const kernelJs = path.join(sourceRoot, 'frontend/design-client/src/generated/design-kernel/design_kernel.js')
  const decoySidecar = path.join(sourceRoot, `frontend/design-desktop/dist/sidecar/futureox-design-desktop-backend${exe}`)
  const electronBinary = process.platform === 'darwin'
    ? path.join(electronDist, 'Electron.app/Contents/MacOS/Electron')
    : process.platform === 'win32'
      ? path.join(electronDist, 'electron.exe')
      : path.join(electronDist, 'electron')
  for (const directory of [
    path.dirname(sidecar),
    path.dirname(wasm),
    path.dirname(kernelJs),
    path.dirname(decoySidecar),
    path.dirname(electronBinary),
  ]) await mkdir(directory, { recursive: true })
  await writeFile(sidecar, 'explicit-bundle-sidecar')
  await writeFile(wasm, 'explicit-bundle-wasm')
  await writeFile(kernelJs, 'export const kernel = true\n')
  await writeFile(decoySidecar, 'checkout-default-decoy')
  await writeFile(electronBinary, 'explicit-electron-binary')

  const located = locateStagedArtifacts({
    root: sourceRoot,
    bundleDir,
    electronDist,
    sidecarPath: '',
    platform: process.platform,
  })
  assert.equal(located.sidecarBinary, sidecar)
  assert.equal(located.kernelWasm, wasm)
  assert.equal(located.kernelJs, kernelJs)
  assert.equal(located.electronExecutable, electronBinary)
  assert.equal(located.electronKind, 'unpacked_electron_runtime')

  const missingBundle = await runStagedReleaseAcceptance({
    root: sourceRoot,
    bundleDir: path.join(root, 'missing-bundle'),
    electronDist,
    sidecarPath: '',
    requireArtifacts: false,
  })
  assert.equal(missingBundle.status, 'skipped_missing_artifacts')
  assert.ok(missingBundle.missing.some(item => item.startsWith('sidecarBinary ')))
  assert.ok(missingBundle.missing.some(item => item.startsWith('kernelWasm ')))
  assert.equal(missingBundle.releaseAcceptance, 'not_closed')

  const missingElectronDist = path.join(root, 'missing-electron-dist')
  assert.throws(
    () => locateStagedArtifacts({ root: sourceRoot, bundleDir, electronDist: missingElectronDist, sidecarPath: '' }),
    /Explicit Electron distribution directory does not exist/,
  )
  await assert.rejects(
    runStagedReleaseAcceptanceCli([`--bundle-dir=${bundleDir}`, `--electron-dist=${missingElectronDist}`]),
    /Explicit Electron distribution directory does not exist/,
  )
  await assert.rejects(
    runStagedReleaseAcceptanceCli(['--bundle-dir=']),
    /Missing path for --bundle-dir/,
  )
  await assert.rejects(
    runStagedReleaseAcceptanceCli(['--electron-dist=']),
    /Missing path for --electron-dist/,
  )
})

test('staged release acceptance fails closed on missing required artifacts and detects any source fixture or directory mutation', async t => {
  const emptyRoot = await mkdtemp(path.join(tmpdir(), 'fx-staged-missing-'))
  t.after(() => rm(emptyRoot, { recursive: true, force: true }))

  await assert.rejects(
    runStagedReleaseAcceptance({ root: emptyRoot, sidecarPath: '', requireArtifacts: true }),
    error => error?.code === 'MISSING_STAGED_ARTIFACTS',
  )

  const honestSkip = await runStagedReleaseAcceptance({ root: emptyRoot, sidecarPath: '', requireArtifacts: false })
  assert.equal(honestSkip.status, 'skipped_missing_artifacts')
  assert.equal(honestSkip.releaseAcceptance, 'not_closed')
  assert.equal(honestSkip.signedInstallerGuiLaunched, false)

  const repoFile = path.join(emptyRoot, 'repo.sketch')
  const stagedFile = path.join(emptyRoot, 'staged.sketch')
  await writeFile(repoFile, 'PK\x03\x04sketch-original')
  await writeFile(stagedFile, 'PK\x03\x04sketch-original')
  const before = hashReadonlyFile(stagedFile)
  const record = {
    directory: emptyRoot,
    namesBefore: ['repo.sketch', 'staged.sketch'],
    files: [{ format: 'sketch', repoPath: repoFile, stagedPath: stagedFile, sha256Before: before.sha256, bytes: before.size }],
  }
  const clean = await verifySourceFixturesImmutable(record)
  assert.equal(clean.allImmutable, true)

  // Stray sibling temp file fails closed
  await writeFile(path.join(emptyRoot, 'autosave-leak.tmp'), 'leaked')
  await assert.rejects(verifySourceFixturesImmutable(record), /directory listing mutated/)
  await rm(path.join(emptyRoot, 'autosave-leak.tmp'))

  // 1-byte source file mutation fails closed
  await writeFile(stagedFile, 'PK\x03\x04sketch-mutated!')
  await assert.rejects(verifySourceFixturesImmutable(record), /Source fixture SHA-256 changed/)
})
