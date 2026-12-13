import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CROSS_ZIG_TARGETS,
  DWRITE_ZIG_TARGETS,
  PORTABLE_C11_UNITS,
  PORTABLE_CPP17_UNITS,
  haveHostCc,
  haveZig,
  verifyNativeAccelCross,
} from './verify-native-accel-cross.mjs'

test('host C/C++ compilers build native-accel C11 and C++17 units cleanly with -Werror', { skip: !haveHostCc() }, () => {
  const result = verifyNativeAccelCross({ includeHostCc: true, includeZig: false })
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
})

test('Zig cross-compiles all C11 SIMD/Crypto/SHM and C++17 Pixel/DirectWrite units across 6 OS/CPU targets with -Werror', { skip: !haveZig() }, () => {
  const result = verifyNativeAccelCross({ includeHostCc: false, includeZig: true, requireZig: true })
  assert.equal(result.ok, true)
  for (const unit of [...PORTABLE_C11_UNITS, ...PORTABLE_CPP17_UNITS]) {
    assert.equal(
      result.checked.filter(entry => entry.unit === unit).length,
      CROSS_ZIG_TARGETS.length,
      `expected 6 cross targets for ${unit}`,
    )
  }
  assert.equal(
    result.checked.filter(entry => entry.unit === 'dwrite_outline.cpp').length,
    DWRITE_ZIG_TARGETS.length,
  )
})
