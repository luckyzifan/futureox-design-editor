// Native C11/C++17 memory-safety smoke verifier for futureox-design-native-accel.
// Compiles the portable kernels + platform bridges with AddressSanitizer and
// UndefinedBehaviorSanitizer, links the checked-in smoke harness, and runs it.
// On Linux LeakSanitizer is enabled via ASAN_OPTIONS; Apple's clang does not
// support LSan on this platform, so Rust-heap accounting lives in the
// `tests/leak_accounting.rs` integration tests instead.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRootDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const NATIVE_SAFETY_C_UNITS = Object.freeze([
  'cpu_features.c',
  'simd_scan.c',
  'png_filter_simd.c',
  'sha1_hw.c',
  'sha256_hw.c',
  'platform_shm.c',
  'android_font_ndk.c',
  'surface_ops_simd.c',
])

export const NATIVE_SAFETY_CPP_UNITS = Object.freeze([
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

export function haveCompiler(bin) {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function runChecked(cmd, args, label, options = {}) {
  const proc = spawnSync(cmd, args, { encoding: 'utf8', ...options })
  if (proc.error) {
    throw new Error(`${label} failed to spawn ${cmd}: ${proc.error.message}`)
  }
  if (proc.status !== 0) {
    const detail = [proc.stdout, proc.stderr].filter(Boolean).join('\n').trim()
    throw new Error(`${label} exited ${proc.status}${detail ? `:\n${detail}` : ''}`)
  }
  return proc
}

export function runNativeMemorySafety({
  repoRoot = repoRootDefault,
  ccBin = process.env.CC || 'cc',
  cxxBin = process.env.CXX || 'c++',
} = {}) {
  if (!haveCompiler(ccBin) || !haveCompiler(cxxBin)) {
    throw new Error(`Host C/C++ compilers unavailable: ${ccBin}, ${cxxBin}`)
  }
  const csrcDir = path.join(repoRoot, 'design-studio/crates/design-native-accel/csrc')
  const harness = path.join(
    repoRoot,
    'design-studio/crates/design-native-accel/tests/native_memory_smoke.cpp',
  )
  for (const unit of [...NATIVE_SAFETY_C_UNITS, ...NATIVE_SAFETY_CPP_UNITS]) {
    if (!existsSync(path.join(csrcDir, unit))) {
      throw new Error(`Missing native source unit: ${unit}`)
    }
  }
  if (!existsSync(harness)) {
    throw new Error('Missing native memory smoke harness')
  }

  const scratch = mkdtempSync(path.join(tmpdir(), 'futureox-native-memory-safety-'))
  const checked = []
  try {
    const common = ['-O1', '-g', '-fno-omit-frame-pointer', '-fsanitize=address,undefined', '-Wall', '-Wextra', '-Werror', '-I', csrcDir]
    const objects = []
    const cUnits = [...NATIVE_SAFETY_C_UNITS]
    const cppUnits = [...NATIVE_SAFETY_CPP_UNITS]
    const linkFlags = []
    if (process.platform === 'darwin') {
      cUnits.push('apple_iosurface.c')
      linkFlags.push(
        '-framework', 'CoreFoundation',
        '-framework', 'IOSurface',
      )
    }
    for (const unit of cUnits) {
      const out = path.join(scratch, `${unit}.o`)
      runChecked(
        ccBin,
        [...common, '-std=c11', '-ffp-contract=off', '-c', path.join(csrcDir, unit), '-o', out],
        `sanitize cc ${unit}`,
      )
      if (!existsSync(out) || statSync(out).size <= 0) {
        throw new Error(`sanitize cc ${unit} produced no object`)
      }
      objects.push(out)
      checked.push({ unit, kind: 'c' })
    }
    for (const unit of cppUnits) {
      const out = path.join(scratch, `${unit}.o`)
      runChecked(
        cxxBin,
        [
          ...common,
          '-std=c++17',
          '-fno-exceptions',
          '-fno-rtti',
          '-ffp-contract=off',
          '-c',
          path.join(csrcDir, unit),
          '-o',
          out,
        ],
        `sanitize c++ ${unit}`,
      )
      if (!existsSync(out) || statSync(out).size <= 0) {
        throw new Error(`sanitize c++ ${unit} produced no object`)
      }
      objects.push(out)
      checked.push({ unit, kind: 'c++' })
    }
    const harnessObj = path.join(scratch, 'native_memory_smoke.o')
    runChecked(
      cxxBin,
      [
        ...common,
        '-std=c++17',
        '-ffp-contract=off',
        '-I',
        csrcDir,
        '-c',
        harness,
        '-o',
        harnessObj,
      ],
      'sanitize c++ native_memory_smoke.cpp',
    )
    objects.push(harnessObj)
    const exe = path.join(scratch, 'native_memory_smoke')
    runChecked(
      cxxBin,
      ['-fsanitize=address,undefined', ...objects, ...linkFlags, '-o', exe],
      'link native_memory_smoke',
    )
    const env = {
      ...process.env,
      UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
      ASAN_OPTIONS: process.platform === 'linux'
        ? 'detect_leaks=1:halt_on_error=1'
        : 'detect_leaks=0:halt_on_error=1',
    }
    const run = runChecked(exe, [], 'run native_memory_smoke', { env, timeout: 120000 })
    checked.push({ unit: 'native_memory_smoke.cpp', kind: 'run' })
    return {
      ok: true,
      checked,
      sanitizers: process.platform === 'linux'
        ? ['address', 'undefined', 'leak']
        : ['address', 'undefined'],
      stdout: run.stdout.trim(),
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const jsonMode = process.argv.includes('--json')
  try {
    const result = runNativeMemorySafety()
    if (jsonMode) console.log(JSON.stringify(result, null, 2))
    else console.log(`PASSED: native memory safety smoke (${result.sanitizers.join(', ')})`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
