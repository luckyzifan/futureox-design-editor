#!/usr/bin/env node
// Opt-in, host-only profile-guided optimization of the desktop multi-call
// binary. Each run owns its training corpus, Cargo targets and raw profiles.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appleSiliconRowEncoder, cargoArtifactDirectory, FAST_RGBA8_FEATURE, targetDetails } from '../frontend/design-desktop/scripts/build-inputs.mjs'
import { installSidecar, installSidecarLink } from '../frontend/design-desktop/scripts/install-sidecar.mjs'
import { NativePreparationFrame } from '../frontend/design-desktop/src/preparation-frame.mjs'
import { hashFilesNode, sha256Hex } from './fastscan.mjs'
import { isMainScript } from './lib/invoked.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const binary = 'futureox-design-desktop-backend'
const feature = binary + '/multi-call'
export const PGO_BINARIES = Object.freeze([
  { package: 'futureox-design-desktop-backend', binary },
  { package: 'futureox-design-agent', binary: 'futureox-design-agent' },
  { package: 'design-display-probe', binary: 'design-display-probe' },
])
const font = 'frontend/design-client/public/fonts/NotoSansSC.ttf'
const lut = 'futureox-noise-luts.v1.bin'
const trainingLabels = ['commit', 'delta', 'open', 'prepare', 'render-0', 'render-1', 'render-2']
const uuid = i => '00000001-0000-4000-a000-' + String(i).padStart(12, '0')
const usage = 'node scripts/build-native-pgo.mjs --dry-run | --run [--bolt]'
const text = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: 'utf8', timeout: 30000 }).trim()

export function boltSupportedHost(host) {
  return /^(aarch64|x86_64)-unknown-linux-(gnu|musl)$/.test(host || '')
}

export function boltArgs(mode, input, output, fdata) {
  if (mode === 'instrument') {
    return [input, '--instrument', '--instrumentation-file=' + fdata, '-o', output]
  }
  if (mode === 'optimize') {
    return [
      input,
      '-data=' + fdata,
      '-o',
      output,
      '-reorder-blocks=ext-tsp',
      '-reorder-functions=hfsort+',
      '-split-functions',
      '-split-all-cold',
      '-icf=1',
      '-dyno-stats',
    ]
  }
  throw Error('Invalid BOLT mode: ' + mode)
}

function boltToolchain(repo, host) {
  if (!boltSupportedHost(host)) {
    throw Error('BOLT post-link optimization is supported only on Linux ELF hosts')
  }
  const tool = process.env.LLVM_BOLT ? resolve(process.env.LLVM_BOLT) : 'llvm-bolt'
  let version
  try {
    version = text(tool, ['--version'], repo)
  } catch {
    throw Error('Install llvm-bolt or set LLVM_BOLT before enabling --bolt')
  }
  return { tool, version: sha256Hex(version) }
}

export function compilerIdentity(verbose, pinned, profdataVersion) {
  const host = /^host: (\S+)$/m.exec(verbose)?.[1]
  const rust = /^release: (\S+)$/m.exec(verbose)?.[1]
  const llvm = /^LLVM version: (\S+)$/m.exec(verbose)?.[1]
  const profiler = /\bLLVM version (\d+\.\d+\.\d+)(?:-|\s|$)/.exec(profdataVersion)?.[1]
  if (!rust || rust !== pinned) throw Error('Rust toolchain differs from rust-toolchain.toml')
  if (!llvm || llvm !== profiler) throw Error('llvm-profdata must match rustc LLVM version')
  if (!host || !/^(aarch64|x86_64)-(apple-darwin|unknown-linux-(gnu|musl)|pc-windows-msvc)$/.test(host))
    throw Error('PGO requires a native desktop host')
  return { host, rust, llvm, compiler: sha256Hex(verbose) }
}

function toolchain(repo) {
  const pinned = /^channel\s*=\s*"([^"]+)"\s*$/m.exec(readFileSync(join(repo, 'rust-toolchain.toml'), 'utf8'))?.[1]
  const verbose = text('rustc', ['-vV'], repo)
  const host = text('rustc', ['--print', 'host-tuple'], repo)
  const sysroot = text('rustc', ['--print', 'sysroot'], repo)
  const profiler = process.env.LLVM_PROFDATA ? resolve(process.env.LLVM_PROFDATA)
    : join(sysroot, 'lib', 'rustlib', host, 'bin', process.platform === 'win32' ? 'llvm-profdata.exe' : 'llvm-profdata')
  if (!existsSync(profiler)) throw Error('Install llvm-tools-preview for the pinned Rust toolchain or set LLVM_PROFDATA')
  const identity = compilerIdentity(verbose, pinned, text(profiler, ['--version'], repo))
  const details = targetDetails(identity.host)
  if (identity.host !== host || details.platform !== process.platform || details.arch !== process.arch)
    throw Error('PGO cannot train a cross-target binary')
  return { ...identity, profiler, cargo: text('cargo', ['--version'], repo) }
}

export function pgoFeatures(host) {
  return [feature, ...(appleSiliconRowEncoder(host) ? [FAST_RGBA8_FEATURE] : [])]
}

export function pgoBuild(host, phase, scratch, env = process.env, { bolt = false } = {}) {
  if (phase !== 'generate' && phase !== 'use') throw Error('Invalid PGO build phase')
  if (bolt && !boltSupportedHost(host)) throw Error('BOLT post-link optimization is supported only on Linux ELF hosts')
  if (/[\x1f%]/.test(scratch)) throw Error('Invalid profile directory')
  const conflict = Object.keys(env).find(key => env[key] && /^(RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS|CARGO_BUILD_RUSTFLAGS|CARGO_BUILD_RUSTC(_WRAPPER|_WORKSPACE_WRAPPER)?|CARGO_BUILD_BUILD_DIR|CARGO_TARGET_.*_RUSTFLAGS|CARGO_PROFILE_RELEASE_.*|CARGO_BUILD_TARGET|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|LLVM_PROFILE_FILE)$/i.test(key))
  if (conflict) throw Error('Conflicting Cargo or instrumentation override: ' + conflict)
  const target = join(scratch, 'cargo-' + phase)
  const profile = phase === 'generate' ? join(scratch, 'raw') : join(scratch, 'merged.profdata')
  // Keep ELF relocations on Linux when post-link BOLT will rewrite basic blocks.
  const flags = bolt && phase === 'use'
    ? ['-Cprofile-' + phase + '=' + profile, '-Clink-arg=-Wl,--emit-relocs']
    : ['-Cstrip=symbols', '-Cprofile-' + phase + '=' + profile]
  // Encoded rustflags replace target config, including the Windows CRT pin.
  if (host.endsWith('-msvc')) flags.push('-Ctarget-feature=+crt-static')
  const features = pgoFeatures(host)
  return {
    target,
    features,
    bolt: Boolean(bolt),
    args: ['build', '--locked', '--release', '--target', host, '--target-dir', target,
      ...PGO_BINARIES.flatMap(item => ['-p', item.package, '--bin', item.binary]),
      '--features', features.join(',')],
    flags: flags.join('\x1f'),
  }
}

async function nativeInputs(repo) {
  // design-kernel/build.rs compiles this desktop protocol table into Rust.
  const files = ['design-studio/Cargo.toml', 'design-studio/Cargo.lock', '.cargo/config.toml',
    'rust-toolchain.toml', 'frontend/design-desktop/src/preparation-methods-v1.ts', font]
  function walk(base) {
    for (const entry of readdirSync(join(repo, base), { withFileTypes: true })) {
      const path = base + '/' + entry.name
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) files.push(path)
      else throw Error('Unexpected non-file native input')
    }
  }
  walk('design-studio/crates')
  walk('vendor')
  return sha256Hex(JSON.stringify(await hashFilesNode(repo, files.sort(), 4)))
}

// Fixed, synthetic documents only. No recent files, local workspace, plugins
// or user-selected training commands enter the native child processes.
// Exercises vector rasterization, wrapped text shaping, gradients, shadows,
// Gaussian blur, auto-layout frames, and component instances so PGO counters
// cover production canvas hot paths.
export function workload() {
  const nodes = {}
  const pageChildren = []
  for (let i = 0; i < 120; i++) {
    const id = uuid(10 + i)
    pageChildren.push(id)
    const isGradient = i % 7 === 0
    const isEffect = i % 11 === 0
    const node = {
      id,
      kind: i % 3 === 0 ? 'ellipse' : 'rectangle',
      width: 27,
      height: 21,
      ...(i % 3 !== 0 && i % 4 === 0 ? { radii: [5, 5, 5, 5] } : {}),
      transform: [1, 0, 0, 1, (i % 12) * 25 + 0.25, Math.floor(i / 12) * 19 + 0.125],
      opacity: i % 5 ? 1 : 0.625,
      fills: [
        isGradient
          ? {
              kind: 'linear',
              color: '#3b82f6',
              stops: [
                { offset: 0, color: '#3b82f6' },
                { offset: 1, color: '#9333ea' },
              ],
            }
          : { kind: 'solid', color: i % 2 ? '#456389' : '#ab5233' },
      ],
    }
    if (isEffect) {
      node.effects = [
        i % 22 === 0
          ? { kind: 'blur', radius: 6, color: '#000000', visible: true }
          : { kind: 'shadow', x: 0, y: 3, radius: 8, color: '#000000', opacity: 0.35, visible: true },
      ]
    }
    nodes[id] = node
  }
  // Multi-line wrapped text nodes exercising HarfRust shaping, wrapping, and cache keys.
  for (let t = 0; t < 6; t++) {
    const id = uuid(200 + t)
    pageChildren.push(id)
    nodes[id] = {
      id,
      kind: 'text',
      width: 140,
      height: 44,
      transform: [1, 0, 0, 1, 8 + (t % 2) * 150, 16 + Math.floor(t / 2) * 58],
      text: 'Futureox PGO layout shaping benchmark paragraph ' + t,
      fontSize: 12 + (t % 3) * 2,
      textStyle: { wrap: true, lineHeight: 1.3 },
      fills: [{ kind: 'solid', color: '#1e293b' }],
    }
  }
  // Auto-layout container with nested items exercising Flexbox layout solver.
  const layoutId = uuid(300)
  const layoutChildren = []
  for (let k = 0; k < 6; k++) {
    const cid = uuid(301 + k)
    layoutChildren.push(cid)
    nodes[cid] = {
      id: cid,
      kind: 'rectangle',
      width: 36,
      height: 18,
      fills: [{ kind: 'solid', color: k % 2 ? '#0ea5e9' : '#10b981' }],
    }
  }
  nodes[layoutId] = {
    id: layoutId,
    kind: 'frame',
    width: 260,
    height: 34,
    transform: [1, 0, 0, 1, 20, 195],
    layout: { mode: 'horizontal', gap: 6, padding: [4, 6, 4, 6], align: 'center', justify: 'start' },
    fills: [{ kind: 'solid', color: '#f1f5f9' }],
    children: layoutChildren,
  }
  pageChildren.push(layoutId)
  // Component master + instance exercising component propagation.
  const compChildId = uuid(401)
  nodes[compChildId] = {
    id: compChildId,
    kind: 'rectangle',
    width: 24,
    height: 16,
    fills: [{ kind: 'solid', color: '#f59e0b' }],
  }
  const compId = uuid(400)
  nodes[compId] = {
    id: compId,
    kind: 'frame',
    component: {},
    width: 32,
    height: 22,
    transform: [1, 0, 0, 1, 276, 12],
    children: [compChildId],
  }
  const instId = uuid(402)
  nodes[instId] = {
    id: instId,
    kind: 'frame',
    instance: { componentId: compId },
    width: 32,
    height: 22,
    transform: [1, 0, 0, 1, 276, 44],
  }
  pageChildren.push(compId, instId)

  const document = { schemaVersion: 20, id: uuid(1), name: 'pgo', nodes,
    pages: [{ id: uuid(2), name: 'page', background: '#ffffff', children: pageChildren }] }
  return [1, 1.25, 2].map((zoom, index) => ({ document, options: {
    pageId: uuid(2), width: 320, height: 240, rasterProfile: index === 1 ? 'figmaSubpixel' : 'analytic',
    view: { x: -13.5 * index, y: -4 * index, zoom },
  } }))
}

export function checkPackets(bytes, expected) {
  let cursor = 0
  for (let id = 1; id <= expected; id++) {
    if (cursor + 12 > bytes.length) throw Error('Missing preparation response')
    const size = 12 + bytes.readUInt32LE(cursor + 4) + bytes.readUInt32LE(cursor + 8)
    const frame = new NativePreparationFrame()
    if (!frame.append(bytes.subarray(cursor, cursor + size))) throw Error('Truncated preparation response')
    const { reply } = frame.decode(id)
    if (reply.error || (id > 1 && (!(reply.value instanceof Uint8Array) || !reply.value.length)))
      throw Error('Native training request rejected')
    cursor += size
  }
  if (cursor !== bytes.length) throw Error('Trailing preparation response')
}

export function exerciseNative(executable, repo, scratch, phase) {
  const cases = workload()
  const run = (label, args, input) => {
    const env = { ...process.env }
    if (phase === 'generate') env.LLVM_PROFILE_FILE = join(scratch, 'raw', label + '-%m-%p.profraw')
    return execFileSync(executable, args, { cwd: scratch, env, input, timeout: 120000, maxBuffer: 64 * 1024 * 1024 })
  }
  // Reopen in a fresh process for each transition, with every database
  // and recovery side effect confined to this phase's private scratch.
  const workspace = join(scratch, phase + '-workspace')
  mkdirSync(workspace)
  const save = (label, method, params, revision) => {
    const result = run(label, ['--role=backend', '--recovery-dir', join(workspace, 'recovery'),
      '--catalog-db', join(workspace, 'catalog.sqlite3'), '--workspace-db', join(workspace, 'workspace.sqlite3')],
      JSON.stringify({ id: 1, method, params }) + '\n')
    const reply = JSON.parse(result)
    if (reply.id !== 1 || reply.error || reply.result?.revision !== revision || reply.result.id !== uuid(1))
      throw Error('Unexpected workspace training receipt')
    return reply.result
  }
  save('commit', 'workspace.commit', { document: cases[0].document, expectedRevision: null, mutationId: 'm-1' }, 1)
  const update = save('delta', 'workspace.commitDelta', { id: uuid(1), expectedRevision: 1, mutationId: 'm-2',
    delta: { nodes: { [uuid(10)]: { opacity: 0.5 } } } }, 2)
  const reopened = save('open', 'workspace.open', { id: uuid(1) }, 2)
  if (!update.hash || update.hash !== reopened.hash || reopened.document?.nodes?.[uuid(10)]?.opacity !== 0.5)
    throw Error('Inconsistent workspace readback')
  const receipt = join(scratch, 'workspace-hash')
  if (phase === 'generate') writeFileSync(receipt, update.hash)
  else if (readFileSync(receipt, 'utf8') !== update.hash) throw Error('PGO changed persisted document')

  const requests = [JSON.stringify(cases[0].document), ...cases.map(c => JSON.stringify(c.options))]
    .map((payload, i) => JSON.stringify({ id: i + 1, lane: 'canvas',
      method: i ? 'compile_gpu_packet' : 'load_document', args: [payload] }))
  checkPackets(run('prepare', ['--role=prepare', '--font', join(repo, font)], requests.join('\n') + '\n'), requests.length)
  for (const [i, { document, options }] of cases.entries()) {
    const input = join(scratch, 'input.json')
    writeFileSync(input, JSON.stringify({ document, options }))
    const prefix = join(scratch, phase + '-' + i)
    const output = run('render-' + i, ['--role=render', '--backend', 'cpu', '--repeat', '2',
      '--font', join(repo, font), '--input', input, '--output', prefix + '.png', '--rgba', prefix + '.rgba'])
    if (JSON.parse(output).cpu !== true) throw Error('Unexpected training backend')
    for (const ext of ['.png', '.rgba']) {
      const bytes = readFileSync(prefix + ext)
      if (!bytes.length || (ext === '.rgba' && bytes.length !== options.width * options.height * 4))
        throw Error('Invalid training readback')
      if (phase === 'use' && !bytes.equals(readFileSync(join(scratch, 'generate-' + i + ext))))
        throw Error('PGO changed exact render output')
    }
  }
}

function requireRegular(path) {
  const info = lstatSync(path)
  if (!info.isFile() || !info.size) throw Error('Expected non-empty regular file')
  return path
}

export function mergeProfiles(profiler, scratch) {
  const raw = join(scratch, 'raw')
  const inputs = readdirSync(raw).sort()
  if (!inputs.length || inputs.length > 64 || inputs.some(name => !name.endsWith('.profraw') ||
    !trainingLabels.some(label => name.startsWith(label + '-')))) throw Error('Unexpected raw profiles')
  for (const label of trainingLabels) {
    if (!inputs.some(name => name.startsWith(label + '-'))) throw Error('Missing training profile: ' + label)
  }
  const profile = join(scratch, 'merged.profdata')
  execFileSync(profiler, ['merge', '--failure-mode=any', '-o', profile, ...inputs.map(name => requireRegular(join(raw, name)))])
  const summary = text(profiler, ['show', requireRegular(profile)], scratch)
  if (!/Total functions:\s*[1-9]\d*/.test(summary)) throw Error('Empty instrumentation profile')
  return sha256Hex(readFileSync(profile))
}

async function buildPgoBinaries(repo, scratch, tool, phase, options = {}) {
  const plan = pgoBuild(tool.host, phase, scratch, process.env, options)
  execFileSync('cargo', plan.args, {
    cwd: join(repo, 'design-studio'), stdio: 'inherit',
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: plan.flags, CARGO_INCREMENTAL: '0', CARGO_TARGET_DIR: plan.target },
  })
  const native = cargoArtifactDirectory(plan.target, tool.host, 'release')
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const executables = Object.fromEntries(PGO_BINARIES.map(item => [
    item.binary,
    requireRegular(join(native, item.binary + suffix)),
  ]))
  return { executable: executables[binary], executables, native }
}

function optimizeWithBolt(boltTool, executable, repo, scratch) {
  const fdata = join(scratch, 'bolt.fdata')
  const instrumented = join(scratch, binary + '.bolt-inst')
  const optimized = join(scratch, binary + '.bolt-opt')
  execFileSync(boltTool.tool, boltArgs('instrument', executable, instrumented, fdata), { cwd: scratch, stdio: 'inherit' })
  exerciseNative(requireRegular(instrumented), repo, scratch, 'bolt')
  const fdataSha256 = sha256Hex(readFileSync(requireRegular(fdata)))
  execFileSync(boltTool.tool, boltArgs('optimize', executable, optimized, fdata), { cwd: scratch, stdio: 'inherit' })
  return { executable: requireRegular(optimized), profileSha256: fdataSha256 }
}

export async function buildNativePgo(repo = root, dryRun = true, { bolt = process.env.FUTUREOX_PGO_BOLT === '1' } = {}) {
  if (typeof dryRun !== 'boolean') throw Error('Expected explicit build mode')
  const tool = toolchain(repo)
  const boltTool = bolt ? boltToolchain(repo, tool.host) : null
  const inputs = await nativeInputs(repo)
  const plan = { binary, feature, features: pgoFeatures(tool.host), binaries: PGO_BINARIES.map(item => item.binary),
    profile: 'release', host: tool.host, rust: tool.rust, llvm: tool.llvm,
    bolt: boltTool ? { enabled: true, tool: boltTool.version } : { enabled: false },
    compiler: tool.compiler, cargo: tool.cargo, inputs, workload: sha256Hex(JSON.stringify(workload())) }
  const base = join(repo, '.local')
  pgoBuild(tool.host, 'generate', base, process.env, { bolt: false })
  pgoBuild(tool.host, 'use', base, process.env, { bolt: Boolean(bolt) })
  if (dryRun) {
    return {
      ...plan,
      phases: bolt ? ['generate', 'train', 'merge', 'use', 'bolt-instrument', 'bolt-train', 'bolt-optimize', 'compare']
        : ['generate', 'train', 'merge', 'use', 'compare'],
    }
  }
  mkdirSync(base, { recursive: true })
  const run = mkdtempSync(join(base, 'native-pgo-'))
  const scratch = join(run, 'work')
  const output = join(scratch, 'output')
  const unchanged = async () => {
    if (JSON.stringify(toolchain(repo)) !== JSON.stringify(tool) || await nativeInputs(repo) !== inputs)
      throw Error('Compiler or native inputs changed during PGO build')
  }
  try {
    mkdirSync(join(scratch, 'raw'), { recursive: true })
    const training = await buildPgoBinaries(repo, scratch, tool, 'generate')
    exerciseNative(training.executable, repo, scratch, 'generate')
    const profile = mergeProfiles(tool.profiler, scratch)
    await unchanged()
    const result = await buildPgoBinaries(repo, scratch, tool, 'use', { bolt: Boolean(bolt) })
    await unchanged()
    if (sha256Hex(readFileSync(join(scratch, 'merged.profdata'))) !== profile) throw Error('Profile changed during PGO build')
    let finalExecutable = result.executable
    let boltManifest = { enabled: false }
    if (boltTool) {
      const boltResult = optimizeWithBolt(boltTool, result.executable, repo, scratch)
      finalExecutable = boltResult.executable
      boltManifest = { enabled: true, tool: boltTool.version, profileSha256: boltResult.profileSha256 }
    }
    mkdirSync(join(output, 'sidecar'), { recursive: true })
    mkdirSync(join(output, 'bin'))
    const suffix = process.platform === 'win32' ? '.exe' : ''
    const sidecar = join(output, 'sidecar', binary + suffix)
    await installSidecar(finalExecutable, sidecar)
    for (const role of ['render', 'prepare']) await installSidecarLink(sidecar, join(output, 'bin', 'design-' + role + suffix))
    for (const item of PGO_BINARIES.filter(item => item.binary !== binary)) {
      await installSidecar(result.executables[item.binary], join(output, 'bin', item.binary + suffix))
    }
    const buildDir = join(result.native, 'build')
    const tables = readdirSync(buildDir).filter(name => name.startsWith('futureox-design-noise-'))
      .map(name => join(buildDir, name, 'out', 'texture_noise', lut)).filter(existsSync)
    if (tables.length !== 1) throw Error('Expected a unique release noise resource')
    copyFileSync(requireRegular(tables[0]), join(output, lut))
    exerciseNative(sidecar, repo, scratch, 'use')
    await unchanged()
    const binaryHashes = Object.fromEntries(PGO_BINARIES.map(item => [
      item.binary,
      sha256Hex(readFileSync(join(output, item.binary === binary ? `sidecar/${item.binary}${suffix}` : `bin/${item.binary}${suffix}`))),
    ]))
    const manifest = { ...plan, bolt: boltManifest, profileSha256: profile, binarySha256: binaryHashes[binary],
      binaries: binaryHashes, resourceSha256: sha256Hex(readFileSync(join(output, lut))), exactCases: workload().length }
    writeFileSync(join(output, 'pgo.json'), JSON.stringify(manifest, null, 2) + '\n')
    renameSync(output, join(run, 'release'))
    return { ...manifest, output: join(run, 'release') }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export function parsePgoCliArgs(argv) {
  let mode = null
  let bolt = false
  for (const arg of argv) {
    if (arg === '--help') {
      if (argv.length !== 1) return null
      return { help: true, mode: null, bolt: false }
    }
    if (arg === '--dry-run' || arg === '--run') {
      if (mode) return null
      mode = arg
    } else if (arg === '--bolt') {
      if (bolt) return null
      bolt = true
    } else {
      return null
    }
  }
  if (!mode) return null
  return { help: false, mode, bolt }
}

if (isMainScript(import.meta.url)) {
  const parsed = parsePgoCliArgs(process.argv.slice(2))
  if (!parsed) {
    console.error(usage)
    process.exitCode = 2
  } else if (parsed.help) {
    console.log(usage)
  } else {
    try {
      const bolt = parsed.bolt || process.env.FUTUREOX_PGO_BOLT === '1'
      console.log(JSON.stringify(await buildNativePgo(root, parsed.mode === '--dry-run', { bolt }), null, 2))
    } catch (error) { console.error(error.message); process.exitCode = 1 }
  }
}
