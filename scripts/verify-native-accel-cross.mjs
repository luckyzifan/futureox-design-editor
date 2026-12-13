// Cross-platform C11 / C++17 compile verifier for futureox-design-native-accel.
// Uses `zig cc` and `zig c++` (when installed) to prove zero-warning `-Werror`
// portability across macOS, Linux, and Windows on both x86_64 and ARM64, plus
// host `cc` verification for platform-native translation units (e.g. CoreText).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRootDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const SIMD_SCAN_ZIG_TARGETS = Object.freeze([
  'aarch64-macos',
  'x86_64-macos',
  'x86_64-linux-gnu',
  'aarch64-linux-gnu',
  'x86_64-windows-gnu',
  'aarch64-windows-gnu',
])

export const DWRITE_ZIG_TARGETS = Object.freeze([
  'x86_64-windows-gnu',
  'aarch64-windows-gnu',
])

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
  requireZig = false,
  includeHostCc = true,
  includeZig = true,
} = {}) {
  const csrcDir = path.join(repoRoot, 'design-studio/crates/design-native-accel/csrc')
  const simdScan = path.join(csrcDir, 'simd_scan.c')
  const coretextOutline = path.join(csrcDir, 'coretext_outline.c')
  const dwriteOutline = path.join(csrcDir, 'dwrite_outline.cpp')

  for (const unit of [simdScan, coretextOutline, dwriteOutline]) {
    if (!existsSync(unit)) {
      throw new Error(`Missing native-accel source file: ${path.relative(repoRoot, unit)}`)
    }
  }

  const scratch = mkdtempSync(path.join(tmpdir(), 'futureox-native-accel-cross-'))
  const checked = []
  const skipped = []

  try {
    if (includeHostCc) {
      if (haveHostCc(ccBin)) {
        const hostSimdObj = path.join(scratch, 'host-simd_scan.o')
        runCompile(
          ccBin,
          ['-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-c', simdScan, '-o', hostSimdObj],
          'host cc simd_scan.c',
        )
        if (!existsSync(hostSimdObj) || statSync(hostSimdObj).size <= 0) {
          throw new Error('host cc simd_scan.c produced no object output')
        }
        checked.push({ tool: ccBin, unit: 'simd_scan.c', target: 'host' })

        if (process.platform === 'darwin') {
          const hostCoretextObj = path.join(scratch, 'host-coretext_outline.o')
          runCompile(
            ccBin,
            ['-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-c', coretextOutline, '-o', hostCoretextObj],
            'host cc coretext_outline.c',
          )
          if (!existsSync(hostCoretextObj) || statSync(hostCoretextObj).size <= 0) {
            throw new Error('host cc coretext_outline.c produced no object output')
          }
          checked.push({ tool: ccBin, unit: 'coretext_outline.c', target: 'darwin-host' })
        }
      } else {
        skipped.push({ tool: ccBin, reason: 'host C compiler unavailable' })
      }
    }

    if (includeZig) {
      if (haveZig(zigBin)) {
        for (const target of SIMD_SCAN_ZIG_TARGETS) {
          const outObj = path.join(scratch, `simd_scan-${target}.o`)
          runCompile(
            zigBin,
            ['cc', '-target', target, '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror', '-c', simdScan, '-o', outObj],
            `zig cc (${target}) simd_scan.c`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig cc (${target}) simd_scan.c produced no object output`)
          }
          checked.push({ tool: `${zigBin} cc`, unit: 'simd_scan.c', target })
        }

        for (const target of DWRITE_ZIG_TARGETS) {
          const outObj = path.join(scratch, `dwrite_outline-${target}.o`)
          runCompile(
            zigBin,
            ['c++', '-target', target, '-std=c++17', '-O3', '-Wall', '-Wextra', '-Werror', '-c', dwriteOutline, '-o', outObj],
            `zig c++ (${target}) dwrite_outline.cpp`,
          )
          if (!existsSync(outObj) || statSync(outObj).size <= 0) {
            throw new Error(`zig c++ (${target}) dwrite_outline.cpp produced no object output`)
          }
          checked.push({ tool: `${zigBin} c++`, unit: 'dwrite_outline.cpp', target })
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requireZig = process.argv.includes('--require-zig')
  const jsonMode = process.argv.includes('--json')
  try {
    const result = verifyNativeAccelCross({ requireZig })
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
