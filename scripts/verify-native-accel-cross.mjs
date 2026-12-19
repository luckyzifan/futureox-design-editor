// Cross-platform C11 / C++17 compile verifier for futureox-design-native-accel.
// Uses `zig cc` and `zig c++` (when installed) to prove zero-warning `-Werror`
// portability across macOS, Linux, and Windows on both x86_64 and ARM64, plus
// host `cc` / `c++` verification for platform-native translation units.
import { isMainScript } from './lib/invoked.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRootDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const CROSS_ZIG_TARGETS = Object.freeze([
  'aarch64-macos',
  'x86_64-macos',
  'x86_64-linux-gnu',
  'aarch64-linux-gnu',
  'x86_64-windows-gnu',
  'aarch64-windows-gnu',
])

// Backwards-compatible alias for callers importing SIMD_SCAN_ZIG_TARGETS.
export const SIMD_SCAN_ZIG_TARGETS = CROSS_ZIG_TARGETS

export const PORTABLE_C11_UNITS = Object.freeze([
  'cpu_features.c',
  'simd_scan.c',
  'sha256_hw.c',
  'platform_shm.c',
  'android_font_ndk.c',
])

export const PORTABLE_CPP17_UNITS = Object.freeze([
  'pixel_simd.cpp',
  'gpu_buffer_simd.cpp',
  'spatial_simd.cpp',
])

export const DWRITE_ZIG_TARGETS = Object.freeze([
  'x86_64-windows-gnu',
  'aarch64-windows-gnu',
])

export const LINUX_DMABUF_ZIG_TARGETS = Object.freeze([
  'x86_64-linux-gnu',
  'aarch64-linux-gnu',
])

export const WIN_DXGI_ZIG_TARGETS = Object.freeze([
  'x86_64-windows-gnu',
  'aarch64-windows-gnu',
])

export const AARCH64_ASM_ZIG_TARGETS = Object.freeze([
  'aarch64-macos',
  'aarch64-linux-gnu',
])

// build.rs defines this macro for the C and C++ dispatchers together with
// aarch64_kernels.S. Keep the existing portable builds as negative controls.
export const AARCH64_ASM_CONSUMERS = Object.freeze(['simd_scan.c', 'gpu_buffer_simd.cpp'])

function checkAssemblyDispatch({ csrcDir, scratch, checked, target, cc, cxx, cross }) {
  for (const unit of AARCH64_ASM_CONSUMERS) {
    const cpp = unit.endsWith('.cpp')
    const command = cpp ? cxx : cc
    const driver = cpp ? 'c++' : 'cc'
    const out = path.join(scratch, `asm-${unit}-${target}.o`)
    const flags = cpp ? ['-std=c++17', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off'] : ['-std=c11']
    runCompile(command, [
      ...(cross ? [driver, '-target', target] : []),
      ...flags, '-DFUTUREOX_HAVE_AARCH64_ASM', '-O3', '-Wall', '-Wextra', '-Werror',
      '-I', csrcDir, '-c', path.join(csrcDir, unit), '-o', out,
    ], `${target} ${unit} assembly dispatch`)
    if (!statSync(out).size) throw Error(`Missing assembly dispatch object for ${unit}`)
    checked.push({ tool: cross ? `${command} ${driver}` : command, unit, target, variant: 'asm-dispatch' })
  }
}

// CUDA is a separate, opt-in NVCC lane. Zig cannot check CUDA kernels.
export const CUDA_UNITS = Object.freeze(['preview_q12.cu'])

// Every default translation unit `design-native-accel/build.rs` compiles. Portable
// units build on each non-wasm target; the rest belong to one OS and are
// cross-checked for that OS only.
export const CHECKED_UNITS = Object.freeze([
  ...PORTABLE_C11_UNITS,
  ...PORTABLE_CPP17_UNITS,
  'coretext_outline.c',
  'apple_iosurface.c',
  'linux_dmabuf.c',
  'dwrite_outline.cpp',
  'win_dxgi_shared.cpp',
  'aarch64_kernels.S',
])

// Units named by `.file("csrc/...")` in the build script source.
export function buildRsUnits(source) {
  const units = new Set()
  for (const match of source.matchAll(/\.file\("csrc\/([^"]+)"\)/g)) {
    units.add(match[1])
  }
  return [...units].sort()
}

export function haveZig(zigBin = process.env.ZIG || 'zig') {
  try {
    execFileSync(zigBin, ['version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function haveHostCc(ccBin = process.env.CC || 'cc') {
  try {
    execFileSync(ccBin, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function haveHostCxx(cxxBin = process.env.CXX || 'c++') {
  try {
    execFileSync(cxxBin, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function haveSwiftc(swiftcBin = process.env.SWIFTC || 'swiftc') {
  try {
    execFileSync(swiftcBin, ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function runCompile(cmd, args, label) {
  const proc = spawnSync(cmd, args, { encoding: 'utf8' })
  if (proc.error) {
    throw new Error(`${label} failed to spawn ${cmd}: ${proc.error.message}`)
  }
  if (proc.status !== 0) {
    const detail = [proc.stdout, proc.stderr].filter(Boolean).join('\n').trim()
    throw new Error(`${label} exited ${proc.status}${detail ? `:\n${detail}` : ''}`)
  }
}

export function verifyNativeAccelCross({
  repoRoot = repoRootDefault,
  zigBin = process.env.ZIG || 'zig',
  ccBin = process.env.CC || 'cc',
  cxxBin = process.env.CXX || 'c++',
  requireZig = false,
  requireCuda = false,
  nvccBin = process.env.NVCC || 'nvcc',
  includeHostCc = true,
  includeZig = true,
} = {}) {
  const csrcDir = path.join(repoRoot, 'design-studio/crates/design-native-accel/csrc')
  const mobileFfiDir = path.join(repoRoot, 'design-studio/crates/design-mobile-ffi')
  const mobileHeader = path.join(mobileFfiDir, 'include/futureox_mobile_ffi.h')
  const mobileJniCpp = path.join(mobileFfiDir, 'bindings/android/futureox_jni_bridge.cpp')
  const mobileSwift = path.join(mobileFfiDir, 'bindings/apple/FutureoxMobileEngine.swift')
  const mobileKotlin = path.join(mobileFfiDir, 'bindings/android/FutureoxMobileEngine.kt')
  const coretextOutline = path.join(csrcDir, 'coretext_outline.c')
  const appleIoSurface = path.join(csrcDir, 'apple_iosurface.c')
  const dwriteOutline = path.join(csrcDir, 'dwrite_outline.cpp')
  const linuxDmabuf = path.join(csrcDir, 'linux_dmabuf.c')
  const winDxgiShared = path.join(csrcDir, 'win_dxgi_shared.cpp')
  const aarch64Asm = path.join(csrcDir, 'aarch64_kernels.S')

  const requiredFiles = [
    ...CUDA_UNITS.map(u => path.join(csrcDir, u)),
    ...PORTABLE_C11_UNITS.map(u => path.join(csrcDir, u)),
    ...PORTABLE_CPP17_UNITS.map(u => path.join(csrcDir, u)),
    path.join(csrcDir, 'cpu_features.h'),
    path.join(csrcDir, 'pixel_simd.hpp'),
    path.join(csrcDir, 'gpu_buffer_simd.hpp'),
    path.join(csrcDir, 'spatial_simd.hpp'),
    path.join(csrcDir, 'sha256_hw.h'),
    path.join(csrcDir, 'platform_shm.h'),
    path.join(csrcDir, 'android_font_ndk.h'),
    path.join(csrcDir, 'apple_iosurface.h'),
    path.join(csrcDir, 'linux_dmabuf.h'),
    path.join(csrcDir, 'win_dxgi_shared.hpp'),
    path.join(csrcDir, 'abi_layout.h'),
    mobileHeader,
    mobileJniCpp,
    mobileSwift,
    mobileKotlin,
    coretextOutline,
    appleIoSurface,
    dwriteOutline,
    linuxDmabuf,
    winDxgiShared,
    aarch64Asm,
  ]
  for (const unit of requiredFiles) {
    if (!existsSync(unit)) {
      throw new Error(`Missing native-accel source file: ${path.relative(repoRoot, unit)}`)
    }
  }

  if (requireCuda && (process.arch !== 'x64' || !['linux', 'win32'].includes(process.platform))) {
    throw Error('CUDA verification requires a Linux or Windows x64 host')
  }
  const scratch = mkdtempSync(path.join(tmpdir(), 'futureox-native-accel-cross-'))
  const checked = []
  const skipped = []

  try {
    if (requireCuda) {
      for (const unit of CUDA_UNITS) {
        const out = path.join(scratch, unit + (process.platform === 'win32' ? '.obj' : '.o'))
        runCompile(nvccBin, ['-std=c++17', '-O3', '-c', path.join(csrcDir, unit), '-o', out], `nvcc ${unit}`)
        if (!statSync(out).size) throw Error(`Missing CUDA object for ${unit}`)
        checked.push({ tool: nvccBin, unit, target: 'host', variant: 'cuda-preview' })
      }
    }
    // Compile the shared ABI header standalone as C11 and C++17 so its
    // `_Static_assert`/`static_assert` layout checks are exercised on every
    // host and cross target, not only on platform translation units.
    const abiCheckSource = [
      '#include "abi_layout.h"',
      'int futureox_abi_layout_check(void) {',
      '    return (int)sizeof(FutureoxOutlineCmd) + (int)FUTUREOX_NATIVE_ABI_ALIGNOF(FutureoxOutlineCmd);',
      '}',
      '',
    ].join('\n')
    const abiCheckC = path.join(scratch, 'abi_layout_check.c')
    const abiCheckCpp = path.join(scratch, 'abi_layout_check.cpp')
    writeFileSync(abiCheckC, abiCheckSource)
    writeFileSync(abiCheckCpp, abiCheckSource)

    if (includeHostCc) {
      if (haveHostCc(ccBin)) {
        for (const unit of PORTABLE_C11_UNITS) {
          const src = path.join(csrcDir, unit)
          const outObj = path.join(scratch, `host-${unit}.o`)
          runCompile(
            ccBin,
            ['-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
            `host cc ${unit}`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`host cc ${unit} produced no object output`)
          }
          checked.push({ tool: ccBin, unit, target: 'host' })
        }

        const abiHostObj = path.join(scratch, 'host-abi_layout.h.o')
        runCompile(
          ccBin,
          ['-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckC, '-o', abiHostObj],
          'host cc abi_layout.h (C11)',
        )
        if (!existsSync(abiHostObj) || statSync(abiHostObj).size <= 0) {
          throw new Error('host cc abi_layout.h (C11) produced no object output')
        }
        checked.push({ tool: ccBin, unit: 'abi_layout.h', target: 'host' })

        if (process.arch === 'arm64' && ['darwin', 'linux'].includes(process.platform)) {
          const hostObj = path.join(scratch, 'host-aarch64_kernels.o')
          runCompile(
            ccBin,
            ['-c', aarch64Asm, '-o', hostObj],
            'host cc aarch64_kernels.S',
          )
          if (!existsSync(hostObj) || statSync(hostObj).size <= 0) {
            throw new Error('host cc aarch64_kernels.S produced no object output')
          }
          checked.push({ tool: ccBin, unit: 'aarch64_kernels.S', target: 'host' })
          if (haveHostCxx(cxxBin)) {
            checkAssemblyDispatch({ csrcDir, scratch, checked, target: 'host', cc: ccBin, cxx: cxxBin })
          }
        }

        if (process.platform === 'darwin') {
          for (const [label, srcPath] of [
            ['coretext_outline.c', coretextOutline],
            ['apple_iosurface.c', appleIoSurface],
          ]) {
            const hostObj = path.join(scratch, `host-${label}.o`)
            runCompile(
              ccBin,
              ['-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', srcPath, '-o', hostObj],
              `host cc ${label}`,
            )
            if (!existsSync(hostObj) || statSync(hostObj).size <= 0) {
              throw new Error(`host cc ${label} produced no object output`)
            }
            checked.push({ tool: ccBin, unit: label, target: 'darwin-host' })
          }
        }
      } else {
        skipped.push({ tool: ccBin, reason: 'host C compiler unavailable' })
      }

      if (haveHostCxx(cxxBin)) {
        for (const unit of PORTABLE_CPP17_UNITS) {
          const src = path.join(csrcDir, unit)
          const outObj = path.join(scratch, `host-${unit}.o`)
          runCompile(
            cxxBin,
            ['-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
            `host c++ ${unit}`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`host c++ ${unit} produced no object output`)
          }
          checked.push({ tool: cxxBin, unit, target: 'host' })
        }

        const abiHostCppObj = path.join(scratch, 'host-abi_layout-cpp.h.o')
        runCompile(
          cxxBin,
          ['-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckCpp, '-o', abiHostCppObj],
          'host c++ abi_layout.h (C++17)',
        )
        if (!existsSync(abiHostCppObj) || statSync(abiHostCppObj).size <= 0) {
          throw new Error('host c++ abi_layout.h (C++17) produced no object output')
        }
        checked.push({ tool: cxxBin, unit: 'abi_layout.h', target: 'host' })

        const jniHostObj = path.join(scratch, 'host-futureox_jni_bridge.o')
        runCompile(
          cxxBin,
          ['-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-Wall', '-Wextra', '-Werror', '-c', mobileJniCpp, '-o', jniHostObj],
          'host c++ futureox_jni_bridge.cpp',
        )
        if (!existsSync(jniHostObj) || statSync(jniHostObj).size <= 0) {
          throw new Error('host c++ futureox_jni_bridge.cpp produced no object output')
        }
        checked.push({ tool: cxxBin, unit: 'futureox_jni_bridge.cpp', target: 'host' })
      } else {
        skipped.push({ tool: cxxBin, reason: 'host C++ compiler unavailable' })
      }

      if (process.platform === 'darwin' && haveSwiftc()) {
        runCompile(
          'swiftc',
          ['-typecheck', '-warnings-as-errors', '-import-objc-header', mobileHeader, mobileSwift],
          'swiftc -typecheck FutureoxMobileEngine.swift',
        )
        checked.push({ tool: 'swiftc', unit: 'FutureoxMobileEngine.swift', target: 'darwin-host' })
      }
    }

    if (includeZig) {
      if (haveZig(zigBin)) {
        for (const unit of PORTABLE_C11_UNITS) {
          const src = path.join(csrcDir, unit)
          for (const target of CROSS_ZIG_TARGETS) {
            const outObj = path.join(scratch, `${unit}-${target}.o`)
            runCompile(
              zigBin,
              ['cc', '-target', target, '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
              `zig cc (${target}) ${unit}`,
            )
            if (!existsSync(outObj) || statSync(outObj).size <= 0) {
              throw new Error(`zig cc (${target}) ${unit} produced no object output`)
            }
            checked.push({ tool: `${zigBin} cc`, unit, target })
          }
        }

        for (const target of CROSS_ZIG_TARGETS) {
          const outObj = path.join(scratch, `abi_layout-c11-${target}.o`)
          runCompile(
            zigBin,
            ['cc', '-target', target, '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckC, '-o', outObj],
            `zig cc (${target}) abi_layout.h (C11)`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig cc (${target}) abi_layout.h (C11) produced no object output`)
          }
          checked.push({ tool: `${zigBin} cc`, unit: 'abi_layout.h', target })
        }

        for (const unit of PORTABLE_CPP17_UNITS) {
          const src = path.join(csrcDir, unit)
          for (const target of CROSS_ZIG_TARGETS) {
            const outObj = path.join(scratch, `${unit}-${target}.o`)
            runCompile(
              zigBin,
              ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
              `zig c++ (${target}) ${unit}`,
            )
            if (!existsSync(outObj) || statSync(outObj).size <= 0) {
              throw new Error(`zig c++ (${target}) ${unit} produced no object output`)
            }
            checked.push({ tool: `${zigBin} c++`, unit, target })
          }
        }

        for (const target of CROSS_ZIG_TARGETS) {
          const outObj = path.join(scratch, `abi_layout-cpp17-${target}.o`)
          runCompile(
            zigBin,
            ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckCpp, '-o', outObj],
            `zig c++ (${target}) abi_layout.h (C++17)`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig c++ (${target}) abi_layout.h (C++17) produced no object output`)
          }
          checked.push({ tool: `${zigBin} c++`, unit: 'abi_layout.h', target })
        }

        for (const target of CROSS_ZIG_TARGETS) {
          const outObj = path.join(scratch, `futureox_jni_bridge-${target}.o`)
          runCompile(
            zigBin,
            ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-Wall', '-Wextra', '-Werror', '-c', mobileJniCpp, '-o', outObj],
            `zig c++ (${target}) futureox_jni_bridge.cpp`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig c++ (${target}) futureox_jni_bridge.cpp produced no object output`)
          }
          checked.push({ tool: `${zigBin} c++`, unit: 'futureox_jni_bridge.cpp', target })
        }

        for (const target of AARCH64_ASM_ZIG_TARGETS) {
          const outObj = path.join(scratch, `aarch64_kernels-${target}.o`)
          runCompile(
            zigBin,
            ['cc', '-target', target, '-c', aarch64Asm, '-o', outObj],
            `zig cc (${target}) aarch64_kernels.S`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig cc (${target}) aarch64_kernels.S produced no object output`)
          }
          checked.push({ tool: `${zigBin} cc`, unit: 'aarch64_kernels.S', target })
          checkAssemblyDispatch({ csrcDir, scratch, checked, target, cc: zigBin, cxx: zigBin, cross: true })
        }

        for (const target of DWRITE_ZIG_TARGETS) {
          const outObj = path.join(scratch, `dwrite_outline-${target}.o`)
          runCompile(
            zigBin,
            ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-c', dwriteOutline, '-o', outObj],
            `zig c++ (${target}) dwrite_outline.cpp`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig c++ (${target}) dwrite_outline.cpp produced no object output`)
          }
          checked.push({ tool: `${zigBin} c++`, unit: 'dwrite_outline.cpp', target })
        }

        for (const target of LINUX_DMABUF_ZIG_TARGETS) {
          const outObj = path.join(scratch, `linux_dmabuf-${target}.o`)
          runCompile(
            zigBin,
            ['cc', '-target', target, '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', linuxDmabuf, '-o', outObj],
            `zig cc (${target}) linux_dmabuf.c`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig cc (${target}) linux_dmabuf.c produced no object output`)
          }
          checked.push({ tool: `${zigBin} cc`, unit: 'linux_dmabuf.c', target })
        }

        for (const target of WIN_DXGI_ZIG_TARGETS) {
          const outObj = path.join(scratch, `win_dxgi_shared-${target}.o`)
          runCompile(
            zigBin,
            ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', winDxgiShared, '-o', outObj],
            `zig c++ (${target}) win_dxgi_shared.cpp`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig c++ (${target}) win_dxgi_shared.cpp produced no object output`)
          }
          checked.push({ tool: `${zigBin} c++`, unit: 'win_dxgi_shared.cpp', target })
        }
      } else if (requireZig) {
        throw new Error(`Zig toolchain (${zigBin}) is required by --require-zig but not installed`)
      } else {
        skipped.push({ tool: zigBin, reason: 'zig toolchain unavailable' })
      }
    }

    return { ok: true, checked, skipped }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (isMainScript(import.meta.url)) {
  const requireZig = process.argv.includes('--require-zig')
  const requireCuda = process.argv.includes('--require-cuda')
  const jsonMode = process.argv.includes('--json')
  try {
    const result = verifyNativeAccelCross({ requireZig, requireCuda })
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(`PASSED: verified ${result.checked.length} native-accel C/C++ target build(s) (${result.skipped.length} skipped)`)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
