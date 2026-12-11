#!/usr/bin/env bun
/**
 * Build the production kernel with standard wasm simd128 — native Bun tooling.
 *
 * Replaces design-studio/scripts/build-web.py and scripts/run-python.mjs. Uses
 * Bun.Glob (input discovery), Bun.CryptoHasher (SHA-256 fingerprints), Bun.file
 * (reads) and Bun.spawn (cargo/wasm-bindgen/wasm-opt). The on-disk stamp format,
 * fingerprint algorithm and shared cache layout are byte-compatible with the
 * former Python builder so `--if-stale` reuse and cross-worktree hydration keep
 * working.
 *
 * Relaxed SIMD stays disabled. `--no-simd` builds the portable scalar module.
 * wasm-opt stays isolated: Binaryen 108 rewrites the wasm-bindgen externref
 * table and the optimized module fails to instantiate.
 */
import { Glob } from 'bun'
import { spawn } from 'bun'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const EXE = process.platform === 'win32' ? '.exe' : ''
const GENERATED_ARTIFACTS = [
  'design_kernel.js',
  'design_kernel.d.ts',
  'design_kernel_bg.wasm.d.ts',
  'design_kernel_bg.wasm',
] as const
const STAMP_NAME = '.build-stamp.json'
const KERNEL_INPUT_FILES = [
  'design-studio/Cargo.toml',
  'design-studio/Cargo.lock',
  'design-studio/crates/design-foundation/Cargo.toml',
  'design-studio/crates/design-noise/Cargo.toml',
  'design-studio/crates/design-noise/build.rs',
  'design-studio/crates/design-geometry/Cargo.toml',
  'design-studio/crates/design-color/Cargo.toml',
  'design-studio/crates/design-raster/Cargo.toml',
  'design-studio/crates/design-native-accel/Cargo.toml',
  'design-studio/crates/design-native-accel/build.rs',
  'design-studio/crates/design-runtime/Cargo.toml',
  'design-studio/crates/design-gpu-packet/Cargo.toml',
  'design-studio/crates/design-model/Cargo.toml',
  'design-studio/crates/design-text/Cargo.toml',
  'design-studio/crates/design-interop-fig/Cargo.toml',
  'design-studio/crates/design-interop-sketch/Cargo.toml',
  'design-studio/crates/design-interop-formats/Cargo.toml',
  'design-studio/crates/design-kernel/Cargo.toml',
  'design-studio/crates/design-kernel/build.rs',
  'design-studio/scripts/build-web.ts',
  'rust-toolchain.toml',
  '.cargo/config.toml',
  'vendor/moxcms/Cargo.toml',
  'vendor/flo_curves/Cargo.toml',
  'vendor/ttf-parser/Cargo.toml',
]
const KERNEL_INPUT_DIRS = [
  'design-studio/crates/design-foundation/src',
  'design-studio/crates/design-noise/src',
  'design-studio/crates/design-geometry/src',
  'design-studio/crates/design-color/src',
  'design-studio/crates/design-raster/src',
  'design-studio/crates/design-native-accel/src',
  'design-studio/crates/design-native-accel/csrc',
  'design-studio/crates/design-runtime/src',
  'design-studio/crates/design-gpu-packet/src',
  'design-studio/crates/design-gpu-packet/shaders',
  'design-studio/crates/design-model/src',
  'design-studio/crates/design-text/src',
  'design-studio/crates/design-interop-fig/src',
  'design-studio/crates/design-interop-sketch/src',
  'design-studio/crates/design-interop-formats/src',
  'design-studio/crates/design-kernel/src',
  'design-studio/crates/design-gpu-packet/shaders',
  'vendor/moxcms/src',
  'vendor/flo_curves/src',
  'vendor/ttf-parser/src',
]

type Options = { profile: string; simd: boolean; wasmOpt: boolean; keepNames: boolean; outputDir?: string; ifStale: boolean }

function sha256Hex(data: Uint8Array | string): string {
  const hasher = new Bun.CryptoHasher('sha256')
  hasher.update(data)
  return hasher.digest('hex')
}

async function sha256File(file: string): Promise<string> {
  return sha256Hex(new Uint8Array(await Bun.file(file).arrayBuffer()))
}

// Python json.dumps(..., sort_keys=True) uses ", " and ": " separators.
function pythonOptionsJson(o: { profile: string; simd: boolean; wasmOpt: boolean; keepNames: boolean }): string {
  const entries: Array<[string, string]> = [
    ['keepNames', String(o.keepNames)],
    ['profile', JSON.stringify(o.profile)],
    ['simd', String(o.simd)],
    ['wasmOpt', String(o.wasmOpt)],
  ]
  return '{' + entries.map(([k, v]) => `${JSON.stringify(k)}: ${v}`).join(', ') + '}'
}

async function isFile(p: string): Promise<boolean> {
  try { return (await fs.stat(p)).isFile() } catch { return false }
}
async function isDir(p: string): Promise<boolean> {
  try { return (await fs.stat(p)).isDirectory() } catch { return false }
}

async function kernelInputFingerprint(o: Options, root = ROOT): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256')
  hasher.update(pythonOptionsJson(o))
  hasher.update(new Uint8Array([0]))
  const paths: Array<[string, string]> = []
  for (const rel of KERNEL_INPUT_FILES) {
    const full = path.join(root, rel)
    if (await isFile(full)) paths.push([rel, full])
  }
  for (const relDir of KERNEL_INPUT_DIRS) {
    const base = path.join(root, relDir)
    if (!(await isDir(base))) continue
    const glob = new Glob('**/*')
    for await (const match of glob.scan({ cwd: base, onlyFiles: true, absolute: false, dot: true })) {
      const full = path.join(base, match)
      if (await isFile(full)) paths.push([path.posix.join(relDir, match.split(path.sep).join('/')), full])
    }
  }
  paths.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  for (const [rel, full] of paths) {
    hasher.update(rel)
    hasher.update(new Uint8Array([0]))
    hasher.update(await sha256File(full))
    hasher.update('\n')
  }
  return hasher.digest('hex')
}

async function atomicWrite(file: string, data: Uint8Array): Promise<void> {
  if (await isFile(file)) {
    const existing = new Uint8Array(await Bun.file(file).arrayBuffer())
    if (existing.length === data.length && existing.every((b, i) => b === data[i])) return
  }
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  await Bun.write(tmp, data)
  try { await fs.rename(tmp, file) } finally { await fs.rm(tmp, { force: true }).catch(() => {}) }
}

// --- WebAssembly name-section stripping (code/data/exports stay byte exact) ---
function uleb(data: Uint8Array, offset: number): [number, number] {
  let value = 0
  for (let shift = 0; shift < 35; shift += 7) {
    if (offset >= data.length) throw new Error('Truncated WebAssembly section length')
    const byte = data[offset]
    offset += 1
    if (shift === 28 && byte > 15) throw new Error('Invalid WebAssembly u32 length')
    value |= (byte & 127) << shift
    if (byte < 128) return [value, offset]
  }
  throw new Error('Invalid WebAssembly section length')
}

function stripNames(data: Uint8Array): Uint8Array {
  const header = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
  if (data.length < 8 || header.some((b, i) => data[i] !== b)) throw new Error('Invalid WebAssembly header')
  const out: number[] = Array.from(data.subarray(0, 8))
  let offset = 8
  while (offset < data.length) {
    const start = offset
    const kind = data[offset]
    const [length, payload] = uleb(data, offset + 1)
    const end = payload + length
    if (end > data.length) throw new Error('Truncated WebAssembly section')
    let name: Uint8Array | null = null
    if (kind === 0) {
      const [size, text] = uleb(data, payload)
      if (text + size > end) throw new Error('Invalid WebAssembly custom section')
      name = data.subarray(text, text + size)
    }
    const isName = name !== null && name.length === 4 && name[0] === 0x6e && name[1] === 0x61 && name[2] === 0x6d && name[3] === 0x65
    if (!isName) for (let i = start; i < end; i++) out.push(data[i])
    offset = end
  }
  return new Uint8Array(out)
}

function shellSplit(value: string): string[] {
  const words: string[] = []
  let cur = ''
  let quote: string | null = null
  let has = false
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (quote) {
      if (c === quote) quote = null
      else if (quote === '"' && c === '\\' && i + 1 < value.length) cur += value[++i]
      else cur += c
    } else if (c === '"' || c === "'") { quote = c; has = true }
    else if (/\s/.test(c)) { if (has || cur) { words.push(cur); cur = ''; has = false } }
    else if (c === '\\' && i + 1 < value.length) { cur += value[++i]; has = true }
    else { cur += c; has = true }
  }
  if (has || cur) words.push(cur)
  return words
}

function buildEnvironment(simd: boolean): Record<string, string> {
  const env: Record<string, string> = { ...process.env } as Record<string, string>
  if (simd) {
    const flags = env.CARGO_ENCODED_RUSTFLAGS
      ? env.CARGO_ENCODED_RUSTFLAGS.split('\x1f')
      : shellSplit(env.RUSTFLAGS ?? '')
    flags.push('-C', 'target-feature=+simd128')
    env.CARGO_ENCODED_RUSTFLAGS = flags.join('\x1f')
    delete env.RUSTFLAGS
  }
  return env
}

async function which(name: string): Promise<string | null> {
  const dirs = (process.env.PATH ?? '').split(path.delimiter)
  for (const dir of dirs) {
    const candidate = path.join(dir, name + EXE)
    if (await isFile(candidate)) return candidate
  }
  return null
}

async function tool(variable: string, name: string, fallback?: string): Promise<string> {
  const value = process.env[variable] || (await which(name)) || fallback
  if (!value || !(await isFile(value))) throw new Error(`${name} is required; configure ${variable} with its executable path`)
  return value
}

async function run(cmd: string[], env: Record<string, string>): Promise<void> {
  const proc = spawn(cmd, { env, stdout: 'inherit', stderr: 'inherit', stdin: 'ignore' })
  const code = await proc.exited
  if (code !== 0) throw new Error(`command failed (${code}): ${cmd.join(' ')}`)
}

type Stamp = { format: number; profile: string; simd: boolean; inputSha256: string; outputs: Record<string, string> }

async function canReuseExisting(output: string, publicDir: string | null, expected: string): Promise<Stamp | null> {
  const stampPath = path.join(output, STAMP_NAME)
  if (!(await isFile(stampPath))) return null
  let stamp: Stamp
  try { stamp = JSON.parse(await Bun.file(stampPath).text()) } catch { return null }
  if (stamp.format !== 1 || stamp.inputSha256 !== expected) return null
  if (typeof stamp.outputs !== 'object' || stamp.outputs === null) return null
  for (const name of GENERATED_ARTIFACTS) {
    const target = path.join(output, name)
    if (!(await isFile(target)) || (await sha256File(target)) !== stamp.outputs[name]) return null
  }
  if (publicDir !== null) {
    const pubWasm = path.join(publicDir, 'design_kernel_bg.wasm')
    if (!(await isFile(pubWasm)) || (await sha256File(pubWasm)) !== stamp.outputs['design_kernel_bg.wasm']) return null
  }
  return stamp
}

function sharedCacheSlot(fingerprint: string, isolated: boolean): string | null {
  const raw = process.env.FUTUREOX_BUILD_CACHE_DIR
  if (raw === '0') return null
  if (raw) return path.join(path.resolve(raw.replace(/^~(?=$|\/)/, os.homedir())), 'wasm', fingerprint)
  if (isolated) return null
  return path.join(os.homedir(), '.cache', 'futureox-build', 'wasm', fingerprint)
}

async function hydrateFromSharedCache(slot: string | null, output: string, publicDir: string | null, expected: string): Promise<Stamp | null> {
  if (slot === null || !(await isDir(slot))) return null
  const stamp = await canReuseExisting(slot, null, expected)
  if (stamp === null) return null
  const contents: Record<string, Uint8Array> = {}
  for (const name of GENERATED_ARTIFACTS) {
    const data = new Uint8Array(await Bun.file(path.join(slot, name)).arrayBuffer())
    if (sha256Hex(data) !== stamp.outputs[name]) return null
    contents[name] = data
  }
  for (const [name, data] of Object.entries(contents)) await atomicWrite(path.join(output, name), data)
  if (publicDir !== null) {
    await atomicWrite(path.join(publicDir, 'design_kernel_bg.wasm'), contents['design_kernel_bg.wasm'])
    for (const name of ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']) {
      await fs.rm(path.join(publicDir, name), { force: true }).catch(() => {})
    }
  }
  await atomicWrite(path.join(output, STAMP_NAME), new TextEncoder().encode(JSON.stringify(stamp, null, 2) + '\n'))
  return stamp
}

async function populateSharedCache(slot: string | null, contents: Record<string, Uint8Array>, stampBytes: Uint8Array): Promise<void> {
  if (slot === null) return
  try {
    for (const [name, data] of Object.entries(contents)) await atomicWrite(path.join(slot, name), data)
    await atomicWrite(path.join(slot, STAMP_NAME), stampBytes)
  } catch { /* cache population is best-effort */ }
}

async function build(o: Options): Promise<Record<string, unknown>> {
  if (o.wasmOpt && !o.outputDir) throw new Error('wasm-opt experiments require --output-dir; they do not replace the production kernel')
  const isolated = !!o.outputDir
  const output = o.outputDir ?? path.join(ROOT, 'frontend/design-client/src/generated/design-kernel')
  const publicDir = isolated ? null : path.join(ROOT, 'frontend/design-client/public/kernel')
  const fingerprint = o.ifStale || !isolated ? await kernelInputFingerprint(o) : null
  const cacheSlot = fingerprint ? sharedCacheSlot(fingerprint, isolated) : null
  if (o.ifStale && fingerprint) {
    const reused = await canReuseExisting(output, publicDir, fingerprint)
    if (reused) return { profile: o.profile, simd: o.simd, wasmOpt: o.wasmOpt, reused: true, bytes: (await fs.stat(path.join(output, 'design_kernel_bg.wasm'))).size, output }
    const hydrated = await hydrateFromSharedCache(cacheSlot, output, publicDir, fingerprint)
    if (hydrated) return { profile: o.profile, simd: o.simd, wasmOpt: o.wasmOpt, reused: true, cacheHit: true, bytes: (await fs.stat(path.join(output, 'design_kernel_bg.wasm'))).size, output }
  }
  const toolsBin = path.join(ROOT, '.local/design-tools/bin')
  const binder = await tool('WASM_BINDGEN', 'wasm-bindgen', path.join(toolsBin, `wasm-bindgen${EXE}`))
  const optimizerFallback = process.platform === 'win32' ? path.join(toolsBin, 'wasm-opt.exe') : undefined
  const optimizer = o.wasmOpt ? await tool('WASM_OPT', 'wasm-opt', optimizerFallback) : null
  const env = buildEnvironment(o.simd)
  const target = env.CARGO_TARGET_DIR ? path.resolve(env.CARGO_TARGET_DIR) : path.join(ROOT, 'design-studio/target')
  const profileDir = o.profile === 'dev' ? 'debug' : o.profile
  await run(['cargo', 'rustc', '--locked', '--profile', o.profile,
    '--config', `profile.${o.profile}.strip="none"`,
    '--crate-type=cdylib',
    '--manifest-path', path.join(ROOT, 'design-studio/Cargo.toml'),
    '-p', 'futureox-design-kernel', '--lib', '--target', 'wasm32-unknown-unknown'], env)
  const staged = await fs.mkdtemp(path.join(os.tmpdir(), 'design-kernel-bindings-'))
  try {
    await run([binder, path.join(target, 'wasm32-unknown-unknown', profileDir, 'futureox_design_kernel.wasm'),
      '--target', 'web', '--out-dir', staged, '--out-name', 'design_kernel'], env)
    let wasmPath = path.join(staged, 'design_kernel_bg.wasm')
    if (optimizer) {
      const optimized = path.join(staged, 'optimized.wasm')
      const command = [optimizer, wasmPath, '-O2', '-o', optimized]
      if (o.simd) command.push('--enable-simd')
      await run(command, env)
      await atomicWrite(wasmPath, new Uint8Array(await Bun.file(optimized).arrayBuffer()))
    }
    const originalBytes = (await fs.stat(wasmPath)).size
    let wasmBytes = new Uint8Array(await Bun.file(wasmPath).arrayBuffer())
    if (!o.keepNames) wasmBytes = stripNames(wasmBytes)
    await atomicWrite(wasmPath, wasmBytes)
    const contents: Record<string, Uint8Array> = {}
    for (const name of GENERATED_ARTIFACTS) contents[name] = new Uint8Array(await Bun.file(path.join(staged, name)).arrayBuffer())
    for (const [name, data] of Object.entries(contents)) await atomicWrite(path.join(output, name), data)
    if (publicDir !== null) {
      await atomicWrite(path.join(publicDir, 'design_kernel_bg.wasm'), contents['design_kernel_bg.wasm'])
      for (const name of ['design_kernel.js', 'design_kernel.d.ts', 'design_kernel_bg.wasm.d.ts']) {
        await fs.rm(path.join(publicDir, name), { force: true }).catch(() => {})
      }
    }
    const finalFingerprint = fingerprint ?? await kernelInputFingerprint(o)
    const stamp: Stamp = {
      format: 1, profile: o.profile, simd: o.simd, inputSha256: finalFingerprint,
      outputs: Object.fromEntries(Object.entries(contents).map(([name, data]) => [name, sha256Hex(data)])),
    }
    const stampBytes = new TextEncoder().encode(JSON.stringify(stamp, null, 2) + '\n')
    await atomicWrite(path.join(output, STAMP_NAME), stampBytes)
    await populateSharedCache(sharedCacheSlot(finalFingerprint, isolated), contents, stampBytes)
    return { profile: o.profile, simd: o.simd, wasmOpt: !!optimizer, reused: false, originalBytes, bytes: wasmBytes.length, output }
  } finally {
    await fs.rm(staged, { recursive: true, force: true }).catch(() => {})
  }
}

function parseArgs(argv: string[]): Options {
  const o: Options = { profile: 'release', simd: true, wasmOpt: false, keepNames: false, ifStale: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--profile') o.profile = argv[++i]
    else if (arg.startsWith('--profile=')) o.profile = arg.slice('--profile='.length)
    else if (arg === '--output-dir') o.outputDir = path.resolve(argv[++i])
    else if (arg.startsWith('--output-dir=')) o.outputDir = path.resolve(arg.slice('--output-dir='.length))
    else if (arg === '--simd') o.simd = true
    else if (arg === '--no-simd') o.simd = false
    else if (arg === '--wasm-opt') o.wasmOpt = true
    else if (arg === '--keep-names') o.keepNames = true
    else if (arg === '--if-stale') o.ifStale = true
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: bun design-studio/scripts/build-web.ts [--profile P] [--output-dir D] [--no-simd] [--wasm-opt] [--keep-names] [--if-stale]')
      process.exit(0)
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return o
}

const result = await build(parseArgs(process.argv.slice(2)))
console.log(`Kernel built: ${JSON.stringify(result)}`)
