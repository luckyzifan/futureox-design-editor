import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  AARCH64_ASM_UNITS,
  AARCH64_ASM_ZIG_TARGETS,
  AARCH64_ASM_UNITS,
  AARCH64_ASM_CONSUMERS,
  CHECKED_UNITS,
  CUDA_UNITS,
  CROSS_ZIG_TARGETS,
  DWRITE_ZIG_TARGETS,
  LINUX_DMABUF_ZIG_TARGETS,
  PORTABLE_C11_UNITS,
  PORTABLE_CPP17_UNITS,
  WIN_DXGI_ZIG_TARGETS,
  buildRsUnits,
  haveHostCc,
  haveZig,
  verifyNativeAccelCross,
  verifyNativeAccelCrossParallel,
} from './verify-native-accel-cross.mjs'

test('the checker covers every translation unit the native-accel build script compiles', () => {
  const buildRs = readFileSync(new URL('../design-studio/crates/design-native-accel/build.rs', import.meta.url), 'utf8')
  assert.deepEqual(buildRsUnits(buildRs), [...CHECKED_UNITS, ...CUDA_UNITS].sort())
  assert.ok(CUDA_UNITS.every(unit => unit.endsWith('.cu') && !CHECKED_UNITS.includes(unit)))
  const consumers = [...PORTABLE_C11_UNITS, ...PORTABLE_CPP17_UNITS].filter(unit =>
    readFileSync(new URL(`../design-studio/crates/design-native-accel/csrc/${unit}`, import.meta.url), 'utf8')
      .includes('FUTUREOX_HAVE_AARCH64_ASM'))
  assert.deepEqual(consumers, AARCH64_ASM_CONSUMERS)
  // Only `.file("csrc/...")` names a unit; the include directory does not.
  assert.deepEqual(buildRsUnits('b.include("csrc").file("csrc/a.c").file("csrc/b.cpp")'), ['a.c', 'b.cpp'])
})

test('host C/C++ compilers build native-accel C11 and C++17 units cleanly with -Werror', { skip: !haveHostCc() }, async () => {
  const result = verifyNativeAccelCross({ includeHostCc: true, includeZig: false })
  const parallel = await verifyNativeAccelCrossParallel({ includeHostCc: true, includeZig: false, concurrency: 4 })
  assert.deepEqual(parallel, result)
  assert.equal(result.ok, true)
  for (const unit of PORTABLE_C11_UNITS) {
    assert.ok(result.checked.some(entry => entry.unit === unit && entry.target === 'host'), `missing host build for ${unit}`)
  }
  for (const unit of PORTABLE_CPP17_UNITS) {
    assert.ok(result.checked.some(entry => entry.unit === unit && entry.target === 'host'), `missing host build for ${unit}`)
  }
  if (process.platform === 'darwin') {
    assert.ok(result.checked.some(entry => entry.unit === 'coretext_outline.c' && entry.target === 'darwin-host'))
  }
  if (process.arch === 'arm64' && ['darwin', 'linux'].includes(process.platform)) {
    for (const unit of AARCH64_ASM_UNITS) {
      assert.ok(result.checked.some(entry => entry.unit === unit && entry.target === 'host'), `missing host asm ${unit}`)
    }
  }
  assert.ok(result.checked.some(entry => entry.unit === 'abi_layout.h' && entry.target === 'host'))
})

test('Zig cross-compiles all C11 SIMD/Crypto/SHM and C++17 Pixel/DirectWrite units across 6 OS/CPU targets with -Werror', { skip: !haveZig() }, async () => {
  const result = await verifyNativeAccelCrossParallel({ includeHostCc: false, includeZig: true, requireZig: true })
  assert.equal(result.ok, true)
  assert.deepEqual(result.skipped, [])
  for (const unit of [...PORTABLE_C11_UNITS, ...PORTABLE_CPP17_UNITS]) {
    assert.equal(
      result.checked.filter(entry => entry.unit === unit && !entry.variant).length,
      CROSS_ZIG_TARGETS.length,
      `expected 6 cross targets for ${unit}`,
    )
  }
  assert.equal(
    result.checked.filter(entry => entry.unit === 'abi_layout.h').length,
    CROSS_ZIG_TARGETS.length * 2,
    'expected C11 and C++17 header checks for every cross target',
  )
  for (const unit of AARCH64_ASM_CONSUMERS) {
    assert.deepEqual(result.checked.filter(entry => entry.unit === unit && entry.variant === 'asm-dispatch')
      .map(entry => entry.target), [...AARCH64_ASM_ZIG_TARGETS])
  }
  // Platform units are compiled by build.rs for one OS only.
  for (const [unit, targets] of [
    ['dwrite_outline.cpp', DWRITE_ZIG_TARGETS],
    ['linux_dmabuf.c', LINUX_DMABUF_ZIG_TARGETS],
    ['win_dxgi_shared.cpp', WIN_DXGI_ZIG_TARGETS],
    ...AARCH64_ASM_UNITS.map(unit => [unit, AARCH64_ASM_ZIG_TARGETS]),
  ]) {
    assert.deepEqual(
      result.checked.filter(entry => entry.unit === unit).map(entry => entry.target),
      [...targets],
      `unexpected cross targets for ${unit}`,
    )
  }
})

test('CUDA requires its own host and compiler even when the Zig checks are disabled', () => {
  const supported = process.arch === 'x64' && ['linux', 'win32'].includes(process.platform)
  assert.throws(() => verifyNativeAccelCross({
    includeHostCc: false, includeZig: false, requireCuda: true, nvccBin: 'futureox-intentionally-missing-nvcc',
  }), supported ? /failed to spawn/ : /requires a Linux or Windows x64 host/)
})

test('parallel compilation rejects invalid worker counts and preserves the CUDA host gate', async () => {
  const empty = { includeHostCc: false, includeZig: false }
  for (const concurrency of [0, -1, 1.5, NaN, Infinity]) {
    await assert.rejects(verifyNativeAccelCrossParallel({ ...empty, concurrency }), /Invalid compile concurrency/)
  }
  if (process.arch !== 'x64' || !['linux', 'win32'].includes(process.platform)) {
    await assert.rejects(verifyNativeAccelCrossParallel({ ...empty, requireCuda: true }), /CUDA verification requires/)
  }
})
