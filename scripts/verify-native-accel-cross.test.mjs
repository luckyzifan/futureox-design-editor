import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DWRITE_ZIG_TARGETS,
  SIMD_SCAN_ZIG_TARGETS,
  haveHostCc,
  haveZig,
  verifyNativeAccelCross,
} from './verify-native-accel-cross.mjs'

test('host C compiler builds native-accel C11 units cleanly with -Werror', { skip: !haveHostCc() }, () => {
  const result = verifyNativeAccelCross({ includeHostCc: true, includeZig: false })
  assert.equal(result.ok, true)
  assert.ok(result.checked.some(entry => entry.unit === 'simd_scan.c' && entry.target === 'host'))
  if (process.platform === 'darwin') {
    assert.ok(result.checked.some(entry => entry.unit === 'coretext_outline.c' && entry.target === 'darwin-host'))
  }
})

test('Zig cross-compiles C11 SIMD and C++17 DirectWrite units across all 6 OS/CPU targets with -Werror', { skip: !haveZig() }, () => {
  const result = verifyNativeAccelCross({ includeHostCc: false, includeZig: true, requireZig: true })
  assert.equal(result.ok, true)
  assert.equal(
    result.checked.filter(entry => entry.unit === 'simd_scan.c').length,
    SIMD_SCAN_ZIG_TARGETS.length,
  )
  assert.equal(
    result.checked.filter(entry => entry.unit === 'dwrite_outline.cpp').length,
    DWRITE_ZIG_TARGETS.length,
  )
})
