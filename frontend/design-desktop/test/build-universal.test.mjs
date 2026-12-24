import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {
  mergeUniversalManifest,
  parseUniversalBuildArgs,
  UNIVERSAL_NATIVE_BINARIES,
} from '../scripts/build-universal.mjs'

function slice(arch, overrides = {}) {
  const target = arch === 'x64' ? 'x86_64-apple-darwin' : 'aarch64-apple-darwin'
  return {
    format: 1,
    builtAt: '2026-12-24T00:00:00.000Z',
    platform: 'darwin',
    arch,
    target,
    rustTarget: target,
    crt: 'system',
    profile: 'release',
    nativeFeatures: [
      'futureox-design-desktop-backend/multi-call',
      ...(arch === 'arm64' ? ['futureox-design-kernel/fast-rgba8'] : []),
    ],
    renderExperiments: [],
    rendererSourceMaps: true,
    sources: { 'design-studio/Cargo.toml': 'a'.repeat(64) },
    hostBundles: { 'main.mjs': 'b'.repeat(64), 'preload.cjs': 'c'.repeat(64) },
    ...overrides,
  }
}

test('universal manifest merges both macOS slices and keeps the union of native features', () => {
  const merged = mergeUniversalManifest({
    x64: slice('x64'),
    arm64: slice('arm64'),
    hostBundles: slice('arm64').hostBundles,
    builtAt: '2026-12-24T01:00:00.000Z',
  })
  assert.equal(merged.platform, 'darwin')
  assert.equal(merged.arch, 'universal')
  assert.equal(merged.target, 'universal-apple-darwin')
  assert.equal(merged.rustTarget, 'universal-apple-darwin')
  assert.equal(merged.crt, 'system')
  assert.deepEqual(merged.nativeFeatures, [
    'futureox-design-desktop-backend/multi-call',
    'futureox-design-kernel/fast-rgba8',
  ])
  assert.deepEqual(merged.slices.x64.nativeFeatures, ['futureox-design-desktop-backend/multi-call'])
  assert.deepEqual(merged.slices.arm64.nativeFeatures, [
    'futureox-design-desktop-backend/multi-call',
    'futureox-design-kernel/fast-rgba8',
  ])
  assert.equal(merged.hostBundles['main.mjs'], 'b'.repeat(64))
})

test('universal manifest fails closed on mismatched slices or non-macOS targets', () => {
  assert.throws(
    () => mergeUniversalManifest({ x64: slice('x64', { sources: { changed: 'd' } }), arm64: slice('arm64'), hostBundles: slice('arm64').hostBundles }),
    /different source inputs|sources/,
  )
  assert.throws(
    () => mergeUniversalManifest({ x64: slice('x64', { profile: 'debug' }), arm64: slice('arm64'), hostBundles: slice('arm64').hostBundles }),
    /profile differs/,
  )
  assert.throws(
    () => mergeUniversalManifest({ x64: slice('x64', { hostBundles: { 'main.mjs': 'd' } }), arm64: slice('arm64'), hostBundles: slice('arm64').hostBundles }),
    /hostBundles differs/,
  )
  assert.throws(
    () => mergeUniversalManifest({ x64: slice('x64', { platform: 'linux' }), arm64: slice('arm64'), hostBundles: slice('arm64').hostBundles }),
    /platform mismatch|Unsupported/,
  )
  assert.throws(
    () => mergeUniversalManifest({ x64: slice('x64', { target: 'aarch64-apple-darwin' }), arm64: slice('arm64'), hostBundles: slice('arm64').hostBundles }),
    /x86_64-apple-darwin|mismatch/,
  )
})

test('universal build arguments allow one output directory and reject per-slice target or stale flags', () => {
  assert.deepEqual(parseUniversalBuildArgs(['--release', '--mapped-source-snapshot']), {
    output: null,
    forwarded: ['--release', '--mapped-source-snapshot'],
  })
  const parsed = parseUniversalBuildArgs(['--release', '--out-dir=dist-universal'])
  assert.equal(parsed.output, path.resolve('dist-universal'))
  assert.deepEqual(parsed.forwarded, ['--release'])
  for (const args of [
    ['--out-dir'],
    ['--out-dir='],
    ['--out-dir=a', '--out-dir=b'],
    ['--target=aarch64-apple-darwin'],
    ['--target', 'aarch64-apple-darwin'],
    ['--if-stale'],
  ]) assert.throws(() => parseUniversalBuildArgs(args), /out-dir|Universal builds/, JSON.stringify(args))
  assert.equal(UNIVERSAL_NATIVE_BINARIES.length, 5)
  for (const relative of [
    'sidecar/futureox-design-desktop-backend',
    'bin/design-render',
    'bin/design-prepare',
    'bin/futureox-design-agent',
    'bin/design-display-probe',
  ]) assert.ok(UNIVERSAL_NATIVE_BINARIES.includes(relative), relative)
})
