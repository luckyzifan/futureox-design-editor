// Cross-language verification for the mobile FFI host bindings:
// - Kotlin `external fun native*` declarations must match the C++ JNI exports.
// - Swift wrapper API must expose the binary smart-guide entry point.
// - Host C++ compiles the JNI bridge with warnings as errors.
// - Zig cross-compiles the JNI bridge and C ABI header for Android ABIs.
// - macOS `swiftc -typecheck` checks the Swift wrapper against the C header.
// Object/typecheck success does not prove Android/iOS linking or runtime behavior.
import { isMainScript } from './lib/invoked.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRootDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const ANDROID_ZIG_TARGETS = Object.freeze([
  'aarch64-linux-android',
  'arm-linux-androideabi',
  'x86_64-linux-android',
])

export const MOBILE_RELATIVE_PATHS = Object.freeze({
  header: 'design-studio/crates/design-mobile-ffi/include/futureox_mobile_ffi.h',
  jni: 'design-studio/crates/design-mobile-ffi/bindings/android/futureox_jni_bridge.cpp',
  kotlin: 'design-studio/crates/design-mobile-ffi/bindings/android/FutureoxMobileEngine.kt',
  swift: 'design-studio/crates/design-mobile-ffi/bindings/apple/FutureoxMobileEngine.swift',
})

/** Extract `external fun nativeX(...)` names from the Kotlin wrapper. */
export function kotlinNativeMethods(source) {
  return [...source.matchAll(/\bexternal\s+fun\s+(native[A-Za-z0-9_]+)\s*\(/g)]
    .map(match => match[1])
    .sort()
}

/** Extract `Java_com_futureox_design_mobile_FutureoxNative_nativeX` exports. */
export function jniExportedMethods(source) {
  return [...source.matchAll(/\bJava_com_futureox_design_mobile_FutureoxNative_(native[A-Za-z0-9_]+)\s*\(/g)]
    .map(match => match[1])
    .sort()
}

/** Find the first symbol parity violation between Kotlin and JNI. */
export function mobileSymbolContractErrors(kotlinSource, jniSource, swiftSource) {
  const errors = []
  const kotlin = new Set(kotlinNativeMethods(kotlinSource))
  const jni = new Set(jniExportedMethods(jniSource))
  for (const name of jni) {
    if (!kotlin.has(name)) errors.push(`JNI export ${name} has no Kotlin external declaration`)
  }
  for (const name of kotlin) {
    if (!jni.has(name)) errors.push(`Kotlin external ${name} has no JNI export`)
  }
  if (!/\bpublic\s+func\s+snapGuides\s*\(/.test(swiftSource) ||
      !/\bfutureox_mobile_snap_guides_f64\s*\(/.test(swiftSource)) {
    errors.push('Swift wrapper must expose snapGuides through futureox_mobile_snap_guides_f64')
  }
  if (!/\bfun\s+snapGuides\s*\(/.test(kotlinSource) ||
      !/\bnativeSnapGuides\s*\(/.test(kotlinSource)) {
    errors.push('Kotlin wrapper must expose snapGuides through nativeSnapGuides')
  }
  return errors
}

function toolAvailable(bin, args) {
  try {
    execFileSync(bin, args, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function runCompile(command, args, label) {
  const proc = spawnSync(command, args, { encoding: 'utf8' })
  if (proc.error) throw new Error(`${label} failed to spawn ${command}: ${proc.error.message}`)
  if (proc.status !== 0) {
    const detail = [proc.stdout, proc.stderr].filter(Boolean).join('\n').trim()
    throw new Error(`${label} exited ${proc.status}${detail ? `:\n${detail}` : ''}`)
  }
}

export function verifyMobileBindings({
  repoRoot = repoRootDefault,
  zigBin = process.env.ZIG || 'zig',
  cxxBin = process.env.CXX || 'c++',
  swiftcBin = process.env.SWIFTC || 'swiftc',
  includeHostCxx = true,
  includeSwift = true,
  includeZig = true,
  requireZig = false,
} = {}) {
  const root = path.resolve(repoRoot)
  const files = Object.fromEntries(
    Object.entries(MOBILE_RELATIVE_PATHS).map(([key, rel]) => [key, path.join(root, rel)]),
  )
  for (const [key, file] of Object.entries(files)) {
    if (!existsSync(file)) throw new Error(`Missing mobile binding ${key}: ${path.relative(root, file)}`)
  }
  const kotlin = readFileSync(files.kotlin, 'utf8')
  const jni = readFileSync(files.jni, 'utf8')
  const swift = readFileSync(files.swift, 'utf8')
  const errors = mobileSymbolContractErrors(kotlin, jni, swift)
  if (errors.length > 0) throw new Error(errors.join('\n'))

  const scratch = mkdtempSync(path.join(tmpdir(), 'futureox-mobile-bindings-'))
  const checked = []
  const skipped = []
  try {
    if (includeHostCxx) {
      if (toolAvailable(cxxBin, ['--version'])) {
        const out = path.join(scratch, 'futureox_jni_bridge.o')
        runCompile(cxxBin, [
          '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-Wall', '-Wextra', '-Werror',
          '-c', files.jni, '-o', out,
        ], 'host c++ futureox_jni_bridge.cpp')
        if (!statSync(out).size) throw new Error('host C++ produced an empty JNI bridge object')
        checked.push({ tool: 'host c++', unit: 'futureox_jni_bridge.cpp', target: 'host' })
      } else {
        skipped.push({ tool: cxxBin, reason: 'host C++ compiler unavailable' })
      }
    }

    if (includeSwift) {
      if (process.platform === 'darwin' && toolAvailable(swiftcBin, ['--version'])) {
        runCompile(swiftcBin, [
          '-typecheck', '-warnings-as-errors', '-import-objc-header', files.header, files.swift,
        ], 'swiftc -typecheck FutureoxMobileEngine.swift')
        checked.push({ tool: 'swiftc', unit: 'FutureoxMobileEngine.swift', target: 'darwin-host' })
      } else {
        skipped.push({ tool: swiftcBin, reason: 'Swift typecheck requires macOS with swiftc' })
      }
    }

    if (includeZig) {
      if (toolAvailable(zigBin, ['version'])) {
        const abiCheck = path.join(scratch, 'mobile_abi_check.c')
        writeFileSync(abiCheck, [
          '#include "futureox_mobile_ffi.h"',
          'int futureox_mobile_abi_check(void) {',
          '    return (int)sizeof(FutureoxTouchSample) + (int)offsetof(FutureoxTouchSample, reserved);',
          '}',
          '',
        ].join('\n'))
        for (const target of ANDROID_ZIG_TARGETS) {
          const jniObj = path.join(scratch, `jni-${target}.o`)
          runCompile(zigBin, [
            'c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti',
            '-Wall', '-Wextra', '-Werror', '-c', files.jni, '-o', jniObj,
          ], `zig c++ (${target}) futureox_jni_bridge.cpp`)
          if (!statSync(jniObj).size) throw new Error(`zig c++ produced an empty JNI object for ${target}`)
          checked.push({ tool: 'zig c++', unit: 'futureox_jni_bridge.cpp', target })

          const abiObj = path.join(scratch, `abi-${target}.o`)
          runCompile(zigBin, [
            'cc', '-target', target, '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
            '-I', path.dirname(files.header), '-c', abiCheck, '-o', abiObj,
          ], `zig cc (${target}) futureox_mobile_ffi.h (C11)`)
          if (!statSync(abiObj).size) throw new Error(`zig cc produced an empty ABI object for ${target}`)
          checked.push({ tool: 'zig cc', unit: 'futureox_mobile_ffi.h', target })
        }
      } else if (requireZig) {
        throw new Error(`Zig toolchain (${zigBin}) is required by --require-zig but not installed`)
      } else {
        skipped.push({ tool: zigBin, reason: 'Zig toolchain unavailable' })
      }
    }

    return { ok: true, checked, skipped }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (isMainScript(import.meta.url)) {
  const requireZig = process.argv.includes('--require-zig')
  const jsonMode = process.argv.includes('--json')
  try {
    const result = verifyMobileBindings({ requireZig })
    console.log(jsonMode
      ? JSON.stringify(result, null, 2)
      : `PASSED: verified ${result.checked.length} mobile binding check(s) (${result.skipped.length} skipped)`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
