// Cross-platform C11 / C++17 compile verifier for futureox-design-native-accel.
// Uses `zig cc` and `zig c++` (when installed) to prove zero-warning `-Werror`
// portability across macOS, Linux, and Windows on both x86_64 and ARM64, plus
// host `cc` / `c++` verification for platform-native translation units.
import { isMainScript } from './lib/invoked.mjs'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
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

export const PORTABLE_C11_UNITS = Object.freeze([
  'cpu_features.c',
  'simd_scan.c',
  'png_filter_simd.c',
  'sha1_hw.c',
  'sha256_hw.c',
  'platform_shm.c',
  'android_font_ndk.c',
  'surface_ops_simd.c',
])

export const PORTABLE_CPP17_UNITS = Object.freeze([
  'pixel_simd.cpp',
  'gpu_buffer_simd.cpp',
  'spatial_simd.cpp',
  'image_mipmap_simd.cpp',
  'scanline_simd.cpp',
  'box_blur_simd.cpp',
  'vector_color_simd.cpp',
  'blur_transpose_simd.cpp',
  'bilinear_tint_simd.cpp',
  'image_row_simd.cpp',
  'figma_gradient_simd.cpp',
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

export const AARCH64_ASM_UNITS = Object.freeze([
  'aarch64_kernels.S',
  'aarch64_diff_kernels.S',
  'aarch64_scanline_kernels.S',
  'aarch64_blur_pixel_kernels.S',
  'aarch64_vector_color_kernels.S',
  'aarch64_resample_tint_kernels.S',
  'aarch64_dct_kernels.S',
  'aarch64_image_row_kernels.S',
])

export const AARCH64_ASM_CONSUMERS = Object.freeze([
  'simd_scan.c',
  'surface_ops_simd.c',
  'gpu_buffer_simd.cpp',
  'image_mipmap_simd.cpp',
  'scanline_simd.cpp',
  'box_blur_simd.cpp',
  'vector_color_simd.cpp',
  'blur_transpose_simd.cpp',
  'bilinear_tint_simd.cpp',
  'image_row_simd.cpp',
])

function planAssemblyDispatch({ csrcDir, scratch, add, target, cc, cxx, cross }) {
  for (const unit of AARCH64_ASM_CONSUMERS) {
    const cpp = unit.endsWith('.cpp')
    const command = cpp ? cxx : cc
    const driver = cpp ? 'c++' : 'cc'
    const out = path.join(scratch, `asm-${unit}-${target}.o`)
    const flags = cpp
      ? ['-std=c++17', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off']
      : ['-std=c11', '-ffp-contract=off']
    add(command, [
      ...(cross ? [driver, '-target', target] : []),
      ...flags, '-DFUTUREOX_HAVE_AARCH64_ASM', '-O3', '-Wall', '-Wextra', '-Werror',
      '-I', csrcDir, '-c', path.join(csrcDir, unit), '-o', out,
    ], `${target} ${unit} assembly dispatch`, out,
      { tool: cross ? `${command} ${driver}` : command, unit, target, variant: 'asm-dispatch' })
  }
}

export const CUDA_UNITS = Object.freeze(['preview_q12.cu'])

// Every default translation unit `design-native-accel/build.rs` can compile. Portable
// units build on each non-wasm target; the rest belong to one OS and are
// cross-checked for that OS only.
export const CHECKED_UNITS = Object.freeze([
  ...PORTABLE_C11_UNITS,
  ...PORTABLE_CPP17_UNITS,
  'coretext_outline.c',
  'apple_iosurface.c',
  'apple_metal_surface.m',
  'linux_dmabuf.c',
  'dwrite_outline.cpp',
  'win_dxgi_shared.cpp',
  ...AARCH64_ASM_UNITS,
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

function runCompileAsync(cmd, args, label) {
  return new Promise((resolve, reject) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const fail = error => {
      if (settled) return
      settled = true
      reject(error)
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      fail(new Error(`${label} failed to spawn ${cmd}: ${error.message}`))
    })
    child.on('close', code => {
      if (settled) return
      if (code === 0) {
        settled = true
        resolve()
        return
      }
      const detail = [stdout, stderr].filter(Boolean).join('\n').trim()
      fail(new Error(`${label} exited ${code}${detail ? `:\n${detail}` : ''}`))
    })
  })
}

export const DEFAULT_VERIFY_CONCURRENCY = Math.max(1, Math.min(8, availableParallelism()))

function checkJobOutput(job) {
  if (job.outObj !== null && (!existsSync(job.outObj) || statSync(job.outObj).size <= 0)) {
    throw new Error(`${job.label} produced no object output`)
  }
}

function buildCheckPlan({
  repoRoot,
  zigBin,
  ccBin,
  cxxBin,
  requireZig,
  requireCuda,
  nvccBin,
  includeHostCc,
  includeZig,
  scratch,
}) {
  const csrcDir = path.join(repoRoot, 'design-studio/crates/design-native-accel/csrc')
  const mobileFfiDir = path.join(repoRoot, 'design-studio/crates/design-mobile-ffi')
  const mobileHeader = path.join(mobileFfiDir, 'include/futureox_mobile_ffi.h')
  const mobileJniCpp = path.join(mobileFfiDir, 'bindings/android/futureox_jni_bridge.cpp')
  const mobileSwift = path.join(mobileFfiDir, 'bindings/apple/FutureoxMobileEngine.swift')
  const mobileKotlin = path.join(mobileFfiDir, 'bindings/android/FutureoxMobileEngine.kt')
  const coretextOutline = path.join(csrcDir, 'coretext_outline.c')
  const appleIoSurface = path.join(csrcDir, 'apple_iosurface.c')
  const appleMetalSurface = path.join(csrcDir, 'apple_metal_surface.m')
  const dwriteOutline = path.join(csrcDir, 'dwrite_outline.cpp')
  const linuxDmabuf = path.join(csrcDir, 'linux_dmabuf.c')
  const winDxgiShared = path.join(csrcDir, 'win_dxgi_shared.cpp')
  const aarch64Asm = AARCH64_ASM_UNITS.map(unit => path.join(csrcDir, unit))

  const requiredFiles = [
    ...CUDA_UNITS.map(unit => path.join(csrcDir, unit)),
    ...PORTABLE_C11_UNITS.map(u => path.join(csrcDir, u)),
    ...PORTABLE_CPP17_UNITS.map(u => path.join(csrcDir, u)),
    path.join(csrcDir, 'cpu_features.h'),
    path.join(csrcDir, 'png_filter_simd.h'),
    path.join(csrcDir, 'pixel_simd.hpp'),
    path.join(csrcDir, 'gpu_buffer_simd.hpp'),
    path.join(csrcDir, 'spatial_simd.hpp'),
    path.join(csrcDir, 'image_mipmap_simd.hpp'),
    path.join(csrcDir, 'scanline_simd.hpp'),
    path.join(csrcDir, 'box_blur_simd.hpp'),
    path.join(csrcDir, 'vector_color_simd.hpp'),
    path.join(csrcDir, 'surface_ops_simd.h'),
    path.join(csrcDir, 'bilinear_tint_simd.hpp'),
    path.join(csrcDir, 'image_row_simd.hpp'),
    path.join(csrcDir, 'figma_gradient_simd.hpp'),
    path.join(csrcDir, 'sha1_hw.h'),
    path.join(csrcDir, 'sha256_hw.h'),
    path.join(csrcDir, 'platform_shm.h'),
    path.join(csrcDir, 'android_font_ndk.h'),
    path.join(csrcDir, 'apple_iosurface.h'),
    path.join(csrcDir, 'apple_metal_surface.h'),
    path.join(csrcDir, 'linux_dmabuf.h'),
    path.join(csrcDir, 'win_dxgi_shared.hpp'),
    path.join(csrcDir, 'abi_layout.h'),
    mobileHeader,
    mobileJniCpp,
    mobileSwift,
    mobileKotlin,
    coretextOutline,
    appleIoSurface,
    appleMetalSurface,
    dwriteOutline,
    linuxDmabuf,
    winDxgiShared,
    ...aarch64Asm,
  ]
  for (const unit of requiredFiles) {
    if (!existsSync(unit)) {
      throw new Error(`Missing native-accel source file: ${path.relative(repoRoot, unit)}`)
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

  const jobs = []
  const skipped = []
  const add = (cmd, args, label, outObj, entry) => {
    jobs.push({ cmd, args, label, outObj, entry })
  }

  if (requireCuda) {
    if (process.arch !== 'x64' || !['linux', 'win32'].includes(process.platform))
      throw Error('CUDA verification requires a Linux or Windows x64 host')
    for (const unit of CUDA_UNITS) {
      const out = path.join(scratch, unit + (process.platform === 'win32' ? '.obj' : '.o'))
      add(nvccBin, ['-std=c++17', '-O3', '-c', path.join(csrcDir, unit), '-o', out],
        `nvcc ${unit}`, out, { tool: nvccBin, unit, target: 'host', variant: 'cuda-preview' })
    }
  }

  if (includeHostCc) {
    if (haveHostCc(ccBin)) {
      for (const unit of PORTABLE_C11_UNITS) {
        const src = path.join(csrcDir, unit)
        const outObj = path.join(scratch, `host-${unit}.o`)
        add(
          ccBin,
          ['-std=c11', '-O3', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
          `host cc ${unit}`,
          outObj,
          { tool: ccBin, unit, target: 'host' },
        )
      }

      const abiHostObj = path.join(scratch, 'host-abi_layout.h.o')
      add(
        ccBin,
        ['-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckC, '-o', abiHostObj],
        'host cc abi_layout.h (C11)',
        abiHostObj,
        { tool: ccBin, unit: 'abi_layout.h', target: 'host' },
      )

      if (process.arch === 'arm64' && ['darwin', 'linux'].includes(process.platform)) {
        for (const [index, unit] of AARCH64_ASM_UNITS.entries()) {
          const hostObj = path.join(scratch, `host-${unit}.o`)
          add(
            ccBin,
            ['-c', aarch64Asm[index], '-o', hostObj],
            `host cc ${unit}`,
            hostObj,
            { tool: ccBin, unit, target: 'host' },
          )
        }
        if (haveHostCxx(cxxBin)) planAssemblyDispatch({ csrcDir, scratch, add, target: 'host', cc: ccBin, cxx: cxxBin })
      }

      if (process.platform === 'darwin') {
        for (const [label, srcPath] of [
          ['coretext_outline.c', coretextOutline],
          ['apple_iosurface.c', appleIoSurface],
        ]) {
          const hostObj = path.join(scratch, `host-${label}.o`)
          add(
            ccBin,
            ['-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', srcPath, '-o', hostObj],
            `host cc ${label}`,
            hostObj,
            { tool: ccBin, unit: label, target: 'darwin-host' },
          )
        }
        const metalObj = path.join(scratch, 'host-apple_metal_surface.m.o')
        add(
          ccBin,
          ['-x', 'objective-c', '-O3', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', appleMetalSurface, '-o', metalObj],
          'host cc apple_metal_surface.m',
          metalObj,
          { tool: ccBin, unit: 'apple_metal_surface.m', target: 'darwin-host' },
        )
      }
    } else {
      skipped.push({ tool: ccBin, reason: 'host C compiler unavailable' })
    }

    if (haveHostCxx(cxxBin)) {
      for (const unit of PORTABLE_CPP17_UNITS) {
        const src = path.join(csrcDir, unit)
        const outObj = path.join(scratch, `host-${unit}.o`)
        add(
          cxxBin,
          ['-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
          `host c++ ${unit}`,
          outObj,
          { tool: cxxBin, unit, target: 'host' },
        )
      }

      const abiHostCppObj = path.join(scratch, 'host-abi_layout-cpp.h.o')
      add(
        cxxBin,
        ['-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckCpp, '-o', abiHostCppObj],
        'host c++ abi_layout.h (C++17)',
        abiHostCppObj,
        { tool: cxxBin, unit: 'abi_layout.h', target: 'host' },
      )

      const jniHostObj = path.join(scratch, 'host-futureox_jni_bridge.o')
      add(
        cxxBin,
        ['-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-Wall', '-Wextra', '-Werror', '-c', mobileJniCpp, '-o', jniHostObj],
        'host c++ futureox_jni_bridge.cpp',
        jniHostObj,
        { tool: cxxBin, unit: 'futureox_jni_bridge.cpp', target: 'host' },
      )
    } else {
      skipped.push({ tool: cxxBin, reason: 'host C++ compiler unavailable' })
    }

    if (process.platform === 'darwin' && haveSwiftc()) {
      add(
        'swiftc',
        ['-typecheck', '-warnings-as-errors', '-import-objc-header', mobileHeader, mobileSwift],
        'swiftc -typecheck FutureoxMobileEngine.swift',
        null,
        { tool: 'swiftc', unit: 'FutureoxMobileEngine.swift', target: 'darwin-host' },
      )
    }
  }

  if (includeZig) {
    if (haveZig(zigBin)) {
      for (const unit of PORTABLE_C11_UNITS) {
        const src = path.join(csrcDir, unit)
        for (const target of CROSS_ZIG_TARGETS) {
          const outObj = path.join(scratch, `${unit}-${target}.o`)
          add(
            zigBin,
            ['cc', '-target', target, '-std=c11', '-O3', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
            `zig cc (${target}) ${unit}`,
            outObj,
            { tool: `${zigBin} cc`, unit, target },
          )
        }
      }

      for (const target of CROSS_ZIG_TARGETS) {
        const outObj = path.join(scratch, `abi_layout-c11-${target}.o`)
        add(
          zigBin,
          ['cc', '-target', target, '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckC, '-o', outObj],
          `zig cc (${target}) abi_layout.h (C11)`,
          outObj,
          { tool: `${zigBin} cc`, unit: 'abi_layout.h', target },
        )
      }

      for (const unit of PORTABLE_CPP17_UNITS) {
        const src = path.join(csrcDir, unit)
        for (const target of CROSS_ZIG_TARGETS) {
          const outObj = path.join(scratch, `${unit}-${target}.o`)
          add(
            zigBin,
            ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', src, '-o', outObj],
            `zig c++ (${target}) ${unit}`,
            outObj,
            { tool: `${zigBin} c++`, unit, target },
          )
        }
      }

      for (const target of CROSS_ZIG_TARGETS) {
        const outObj = path.join(scratch, `abi_layout-cpp17-${target}.o`)
        add(
          zigBin,
          ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', abiCheckCpp, '-o', outObj],
          `zig c++ (${target}) abi_layout.h (C++17)`,
          outObj,
          { tool: `${zigBin} c++`, unit: 'abi_layout.h', target },
        )
      }

      for (const target of CROSS_ZIG_TARGETS) {
        const outObj = path.join(scratch, `futureox_jni_bridge-${target}.o`)
        add(
          zigBin,
          ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-Wall', '-Wextra', '-Werror', '-c', mobileJniCpp, '-o', outObj],
          `zig c++ (${target}) futureox_jni_bridge.cpp`,
          outObj,
          { tool: `${zigBin} c++`, unit: 'futureox_jni_bridge.cpp', target },
        )
      }

      for (const target of AARCH64_ASM_ZIG_TARGETS) {
        for (const [index, unit] of AARCH64_ASM_UNITS.entries()) {
          const outObj = path.join(scratch, `${unit}-${target}.o`)
          add(
            zigBin,
            ['cc', '-target', target, '-c', aarch64Asm[index], '-o', outObj],
            `zig cc (${target}) ${unit}`,
            outObj,
            { tool: `${zigBin} cc`, unit, target },
          )
        }
        planAssemblyDispatch({ csrcDir, scratch, add, target, cc: zigBin, cxx: zigBin, cross: true })
      }

      for (const target of DWRITE_ZIG_TARGETS) {
        const outObj = path.join(scratch, `dwrite_outline-${target}.o`)
        add(
          zigBin,
          ['c++', '-target', target, '-std=c++17', '-O3', '-Wall', '-Wextra', '-Werror', '-c', dwriteOutline, '-o', outObj],
          `zig c++ (${target}) dwrite_outline.cpp`,
          outObj,
          { tool: `${zigBin} c++`, unit: 'dwrite_outline.cpp', target },
        )
      }

      for (const target of LINUX_DMABUF_ZIG_TARGETS) {
        const outObj = path.join(scratch, `linux_dmabuf-${target}.o`)
        add(
          zigBin,
          ['cc', '-target', target, '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', linuxDmabuf, '-o', outObj],
          `zig cc (${target}) linux_dmabuf.c`,
          outObj,
          { tool: `${zigBin} cc`, unit: 'linux_dmabuf.c', target },
        )
      }

      for (const target of WIN_DXGI_ZIG_TARGETS) {
        const outObj = path.join(scratch, `win_dxgi_shared-${target}.o`)
        add(
          zigBin,
          ['c++', '-target', target, '-std=c++17', '-O3', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', '-I', csrcDir, '-c', winDxgiShared, '-o', outObj],
          `zig c++ (${target}) win_dxgi_shared.cpp`,
          outObj,
          { tool: `${zigBin} c++`, unit: 'win_dxgi_shared.cpp', target },
        )
      }
    } else if (requireZig) {
      throw new Error(`Zig toolchain (${zigBin}) is required by --require-zig but not installed`)
    } else {
      skipped.push({ tool: zigBin, reason: 'zig toolchain unavailable' })
    }
  }

  return { jobs, skipped }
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
  const scratch = mkdtempSync(path.join(tmpdir(), 'futureox-native-accel-cross-'))
  try {
    const plan = buildCheckPlan({
      repoRoot, zigBin, ccBin, cxxBin, requireZig, requireCuda, nvccBin, includeHostCc, includeZig, scratch,
    })
    const checked = []
    for (const job of plan.jobs) {
      runCompile(job.cmd, job.args, job.label)
      checkJobOutput(job)
      checked.push(job.entry)
    }
    return { ok: true, checked, skipped: plan.skipped }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function verifyNativeAccelCrossParallel({
  repoRoot = repoRootDefault,
  zigBin = process.env.ZIG || 'zig',
  ccBin = process.env.CC || 'cc',
  cxxBin = process.env.CXX || 'c++',
  requireZig = false,
  requireCuda = false,
  nvccBin = process.env.NVCC || 'nvcc',
  includeHostCc = true,
  includeZig = true,
  concurrency = DEFAULT_VERIFY_CONCURRENCY,
} = {}) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'futureox-native-accel-cross-'))
  try {
    const plan = buildCheckPlan({
      repoRoot, zigBin, ccBin, cxxBin, requireZig, requireCuda, nvccBin, includeHostCc, includeZig, scratch,
    })
    const results = new Array(plan.jobs.length)
    let next = 0
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid compile concurrency')
    const workers = Math.min(concurrency, plan.jobs.length)
    await Promise.all(Array.from({ length: workers }, async () => {
      for (;;) {
        const index = next++
        if (index >= plan.jobs.length) return
        const job = plan.jobs[index]
        try {
          await runCompileAsync(job.cmd, job.args, job.label)
          checkJobOutput(job)
          results[index] = { ok: true }
        } catch (error) {
          results[index] = { ok: false, error }
        }
      }
    }))
    const checked = []
    for (let index = 0; index < plan.jobs.length; index++) {
      const result = results[index]
      if (!result.ok) throw result.error
      checked.push(plan.jobs[index].entry)
    }
    return { ok: true, checked, skipped: plan.skipped }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (isMainScript(import.meta.url)) {
  const requireZig = process.argv.includes('--require-zig')
  const requireCuda = process.argv.includes('--require-cuda')
  const jsonMode = process.argv.includes('--json')
  try {
    const result = await verifyNativeAccelCrossParallel({ requireZig, requireCuda })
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
