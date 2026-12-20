import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  ANDROID_ZIG_TARGETS,
  MOBILE_RELATIVE_PATHS,
  jniExportedMethods,
  kotlinNativeMethods,
  mobileSymbolContractErrors,
  verifyMobileBindings,
} from './verify-mobile-bindings.mjs'

const kotlin = readFileSync(new URL(`../${MOBILE_RELATIVE_PATHS.kotlin}`, import.meta.url), 'utf8')
const jni = readFileSync(new URL(`../${MOBILE_RELATIVE_PATHS.jni}`, import.meta.url), 'utf8')
const swift = readFileSync(new URL(`../${MOBILE_RELATIVE_PATHS.swift}`, import.meta.url), 'utf8')

const toolAvailable = (bin, args) => spawnSync(bin, args, { stdio: 'ignore' }).status === 0
const haveCxx = toolAvailable(process.env.CXX || 'c++', ['--version'])
const haveSwift = process.platform === 'darwin' && toolAvailable(process.env.SWIFTC || 'swiftc', ['--version'])
const haveZig = toolAvailable(process.env.ZIG || 'zig', ['version'])

test('Kotlin native declarations and JNI exports stay one-to-one', () => {
  const methods = kotlinNativeMethods(kotlin)
  assert.ok(methods.includes('nativeSnapGuides'))
  assert.deepEqual(jniExportedMethods(jni), methods)
  assert.deepEqual(mobileSymbolContractErrors(kotlin, jni, swift), [])
})

test('mobile symbol contract catches drift and missing snap-guide entry points', () => {
  const errors = mobileSymbolContractErrors(
    'external fun nativeExtra(): Int',
    'JNIEXPORT void Java_com_futureox_design_mobile_FutureoxNative_nativeOld(JNIEnv*, jclass) {}',
    'public final class Wrapper {}',
  )
  assert.ok(errors.some(error => error.includes('nativeOld')))
  assert.ok(errors.some(error => error.includes('nativeExtra')))
  assert.ok(errors.some(error => error.includes('snapGuides')))
})

test('host C++ compiles the JNI bridge with warnings as errors', { skip: !haveCxx }, () => {
  const result = verifyMobileBindings({ includeHostCxx: true, includeSwift: false, includeZig: false })
  assert.equal(result.ok, true)
  assert.ok(result.checked.some(entry => entry.unit === 'futureox_jni_bridge.cpp' && entry.target === 'host'))
})

test('Swift wrapper typechecks against the C header on macOS', { skip: !haveSwift }, () => {
  const result = verifyMobileBindings({ includeHostCxx: false, includeSwift: true, includeZig: false })
  assert.equal(result.ok, true)
  assert.ok(result.checked.some(entry => entry.unit === 'FutureoxMobileEngine.swift'))
})

test('Zig cross-compiles JNI bridge and C ABI header for Android ABIs', { skip: !haveZig }, () => {
  const result = verifyMobileBindings({ includeHostCxx: false, includeSwift: false, includeZig: true })
  assert.equal(result.ok, true)
  for (const target of ANDROID_ZIG_TARGETS) {
    assert.ok(result.checked.some(entry => entry.unit === 'futureox_jni_bridge.cpp' && entry.target === target))
    assert.ok(result.checked.some(entry => entry.unit === 'futureox_mobile_ffi.h' && entry.target === target))
  }
})
