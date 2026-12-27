#!/usr/bin/env node
// Zero-copy isolated git worktree initializer for low-resource parallel development.
// Symlinks frontend/*/node_modules strictly to the primary repository (0 bun install, 0 disk),
// Copy-on-Write clones precompiled Cargo deps/build/.fingerprint via seed-cargo-target.mjs
// (0 extra physical disk blocks, 0 .cargo-lock contention), and CoW-hydrates fresh WASM bindings
// from the primary repository so isolated branches start warm in <2 seconds.

import { isMainScript } from './lib/invoked.mjs'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { discoverWarmTarget, seedCargoTarget } from './seed-cargo-target.mjs'

const FRONTEND_PACKAGES = Object.freeze(['design-client', 'design-desktop', 'design-mcp'])
const WASM_ARTIFACTS = Object.freeze([
  'frontend/design-client/src/generated/design-kernel',
  'frontend/design-client/public/kernel',
])

export function parsePrepareWorktreeArgs(argv) {
  let repo = null
  let worktree = process.cwd()
  let profile = 'desktop-dev'
  let skipCargo = false
  let macRendererFrom
  let help = false
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') help = true
    else if (arg.startsWith('--mac-renderer-from=')) {
      const value = arg.slice('--mac-renderer-from='.length)
      if (macRendererFrom || !value) throw new Error('Choose one nonempty --mac-renderer-from=PATH')
      macRendererFrom = path.resolve(value)
      skipCargo = true
    }
    else if (arg === '--skip-cargo') skipCargo = true
    else if (arg.startsWith('--repo=')) repo = arg.slice('--repo='.length)
    else if (arg.startsWith('--worktree=')) worktree = arg.slice('--worktree='.length)
    else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length)
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (macRendererFrom && profile !== 'desktop-dev') throw new Error('Mac renderer reuse requires desktop-dev')
  return { repo, worktree: path.resolve(worktree), profile, skipCargo, help, ...(macRendererFrom ? {macRendererFrom} : {}) }
}

export function discoverMainRepoRoot(worktreeDir) {
  const commonDir = execFileSync('git', ['-C', worktreeDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  return path.resolve(commonDir, '..')
}

function defaultCloneTree(src, dst, platform = process.platform) {
  mkdirSync(path.dirname(dst), { recursive: true })
  if (platform === 'darwin') {
    execFileSync('cp', ['-cR', src, dst], { stdio: 'pipe' })
    return 'apfs-clonefile'
  }
  if (platform === 'linux') {
    try {
      execFileSync('cp', ['--reflink=always', '-R', src, dst], { stdio: 'pipe' })
      return 'linux-reflink'
    } catch {
      execFileSync('cp', ['-R', src, dst], { stdio: 'pipe' })
      return 'copy-fallback'
    }
  }
  // Windows shells do not expose PowerShell aliases to child_process.
  cpSync(src, dst, { recursive: true, preserveTimestamps: true })
  return 'copy-fallback'
}

// Cargo merges every `.cargo/config.toml` from the working directory up to
// `/`. A worktree nested inside the primary checkout therefore reads the same
// file twice, which appends each `[target.<triple>] rustflags` entry to
// itself and changes every native fingerprint: none of the seeded host
// artifacts is reused.
export function stacksPrimaryCargoConfig(worktree, mainRepo) {
  const root = path.resolve(mainRepo)
  const nested = path.resolve(worktree)
  return nested.startsWith(root + path.sep) && existsSync(path.join(root, '.cargo', 'config.toml'))
}

// The rustflags one target receives from this file alone: `{ supported: true,
// flags }`, where `flags` is `null` for a target without a table. Only literal
// `[target.<triple>] rustflags = [".."]` tables are understood: rustflags in
// any other table, a cfg table, a multi-line array or another quoting style
// returns `{ supported: false }`, and the caller must not override them.
export function targetRustflags(configText, targetTriple) {
  const unsupported = () => ({ supported: false })
  let table = null
  let flags = null
  for (const raw of configText.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header) {
      table = header[1].replace(/^(['"])(.*)\1$/, '$2')
      continue
    }
    if (!/^rustflags\s*=/.test(line)) continue
    const triple = table?.startsWith('target.') ? table.slice('target.'.length) : null
    if (triple === null || !/^[A-Za-z0-9_-]+$/.test(triple)) return unsupported()
    if (triple !== targetTriple) continue
    const open = line.indexOf('[')
    const close = line.lastIndexOf(']')
    if (open < 0 || close < open) return unsupported()
    try {
      flags = JSON.parse(line.slice(open, close + 1))
    } catch {
      return unsupported()
    }
    if (!Array.isArray(flags) || !flags.every(flag => typeof flag === 'string')) return unsupported()
  }
  return { supported: true, flags }
}

function detectHostTriple() {
  try {
    const version = execFileSync('rustc', ['-vV'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return /^host:\s*(\S+)/m.exec(version)?.[1] ?? null
  } catch {
    return null
  }
}

// Whether the seeded native artifacts stay reusable, and the environment that
// keeps them so.
export function nativeSeedReuse({ worktree, mainRepo, hostTriple }) {
  if (!stacksPrimaryCargoConfig(worktree, mainRepo)) return { reusable: true }
  if (!hostTriple) {
    return { reusable: false, reason: 'rustc did not report a host target' }
  }
  const config = path.join(path.resolve(worktree), '.cargo', 'config.toml')
  if (!existsSync(config)) return { reusable: true }
  let text
  try {
    text = readFileSync(config, 'utf8')
  } catch {
    return { reusable: false, reason: `${path.relative(path.resolve(worktree), config)} is not readable` }
  }
  const { supported, flags } = targetRustflags(text, hostTriple)
  if (!supported) {
    return { reusable: false, reason: `unsupported rustflags for ${hostTriple} in .cargo/config.toml` }
  }
  // A target without a table gets no flags from either copy: nothing doubles.
  return { reusable: true, rustflags: flags }
}

export function prepareIsolatedWorktree({
  worktree,
  repo,
  profile = 'desktop-dev',
  skipCargo = false,
  cloneImpl = defaultCloneTree,
  seedImpl = seedCargoTarget,
  hostTriple = detectHostTriple(),
} = {}) {
  const wtRoot = path.resolve(worktree)
  const mainRoot = repo ? path.resolve(repo) : discoverMainRepoRoot(wtRoot)
  if (!existsSync(wtRoot)) throw new Error(`Worktree directory does not exist: ${wtRoot}`)
  if (!existsSync(mainRoot)) throw new Error(`Primary repository directory does not exist: ${mainRoot}`)
  if (realpathSync(wtRoot) === realpathSync(mainRoot)) {
    throw new Error(`Refusing to prepare primary repository root as an isolated worktree: ${mainRoot}`)
  }

  const linkedNodeModules = []
  for (const pkg of FRONTEND_PACKAGES) {
    const srcNm = path.join(mainRoot, 'frontend', pkg, 'node_modules')
    const dstNm = path.join(wtRoot, 'frontend', pkg, 'node_modules')
    if (!existsSync(srcNm)) continue
    let exists = false
    try {
      lstatSync(dstNm)
      exists = true
    } catch {}
    if (!exists) {
      mkdirSync(path.dirname(dstNm), { recursive: true })
      symlinkSync(srcNm, dstNm, process.platform === 'win32' ? 'junction' : 'dir')
      linkedNodeModules.push(`frontend/${pkg}/node_modules`)
    }
  }

  const hydratedWasm = []
  for (const rel of WASM_ARTIFACTS) {
    const srcDir = path.join(mainRoot, rel)
    const dstDir = path.join(wtRoot, rel)
    if (existsSync(srcDir) && !existsSync(dstDir)) {
      cloneImpl(srcDir, dstDir)
      hydratedWasm.push(rel)
    }
  }

  const reuse = skipCargo ? null : nativeSeedReuse({ worktree: wtRoot, mainRepo: mainRoot, hostTriple })
  const cargo = skipCargo
    ? { seeded: false, reason: 'skipped' }
    : {
        ...seedImpl({
          source: discoverWarmTarget(mainRoot) ?? path.join(mainRoot, 'design-studio', 'target'),
          dest: path.join(wtRoot, 'design-studio', 'target'),
          profile,
        }),
        stackedConfig: stacksPrimaryCargoConfig(wtRoot, mainRoot),
        nativeReusable: reuse.reusable,
        ...(reuse.rustflags ? { rustflags: reuse.rustflags } : {}),
        ...(reuse.reason ? { note: reuse.reason } : {}),
      }

  return {
    mainRepo: mainRoot,
    worktree: wtRoot,
    linkedNodeModules,
    hydratedWasm,
    cargo,
    recommendedEnv: {
      CARGO_BUILD_JOBS: '2',
      RUST_TEST_THREADS: '2',
      VITEST_MAX_WORKERS: '2',
      // A nested worktree stacks two identical config files. Pinning the host
      // target's flags restores the primary checkout's single-copy fingerprints.
      ...(reuse?.rustflags ? { CARGO_ENCODED_RUSTFLAGS: reuse.rustflags.join('\x1f') } : {}),
    },
  }
}

const isMain = isMainScript(import.meta.url)
if (isMain) {
  const opts = parsePrepareWorktreeArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('Usage: node scripts/prepare-worktree.mjs [--worktree=/abs/wt] [--repo=/abs/main-repo] [--profile=desktop-dev|debug|release|profiling] [--skip-cargo] [--mac-renderer-from=/abs/built-worktree]')
    process.exit(0)
  }
  if (opts.macRendererFrom && process.platform !== 'darwin') throw new Error('Mac renderer reuse requires macOS')
  const result = prepareIsolatedWorktree({
    worktree: opts.worktree,
    repo: opts.repo ?? undefined,
    profile: opts.profile,
    skipCargo: opts.skipCargo,
  })
  if (opts.macRendererFrom) {
    const { seedMacRenderer } = await import('./lib/mac-renderer-seed.mjs')
    result.desktop = await seedMacRenderer({source:opts.macRendererFrom,worktree:opts.worktree})
  }
  console.log(JSON.stringify(result, null, 2))
}
