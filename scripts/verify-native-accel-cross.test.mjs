import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  AARCH64_ASM_ZIG_TARGETS,
  CHECKED_UNITS,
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
  assert.deepEqual(buildRsUnits(buildRs), [...CHECKED_UNITS].sort())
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
  assert.ok(result.checked.some(entry => entry.unit === 'abi_layout.h' && entry.target === 'host'))
})

test('Zig cross-compiles all C11 SIMD/Crypto/SHM and C++17 Pixel/DirectWrite units across 6 OS/CPU targets with -Werror', { skip: !haveZig() }, async () => {
  const result = await verifyNativeAccelCrossParallel({ includeHostCc: false, includeZig: true, requireZig: true })
  assert.equal(result.ok, true)
  assert.deepEqual(result.skipped, [])
  for (const unit of [...PORTABLE_C11_UNITS, ...PORTABLE_CPP17_UNITS]) {
    assert.equal(
      result.checked.filter(entry => entry.unit === unit).length,
      CROSS_ZIG_TARGETS.length,
      `expected 6 cross targets for ${unit}`,
    )
  }
  assert.equal(
    result.checked.filter(entry => entry.unit === 'abi_layout.h').length,
    CROSS_ZIG_TARGETS.length * 2,
    'expected C11 and C++17 header checks for every cross target',
  )
  // Platform units are compiled by build.rs for one OS only.
  for (const [unit, targets] of [
    ['dwrite_outline.cpp', DWRITE_ZIG_TARGETS],
    ['linux_dmabuf.c', LINUX_DMABUF_ZIG_TARGETS],
    ['win_dxgi_shared.cpp', WIN_DXGI_ZIG_TARGETS],
    ['aarch64_kernels.S', AARCH64_ASM_ZIG_TARGETS],
  ]) {
    assert.deepEqual(
      result.checked.filter(entry => entry.unit === unit).map(entry => entry.target),
      [...targets],
      `unexpected cross targets for ${unit}`,
    )
  }
})
