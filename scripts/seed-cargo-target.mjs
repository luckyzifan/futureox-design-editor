#!/usr/bin/env node
// Zero-disk-overhead Copy-on-Write Cargo target seeder for isolated multi-agent worktrees.
// Clones only <profile>/{deps,build,.fingerprint} (host + wasm32) via APFS `cp -cR` (macOS)
// or `cp --reflink=always -R` (Linux Btrfs/XFS), avoiding `.cargo-lock` contention across
// 10+ concurrent agents without duplicating multi-GB target directories on disk.
import { isMainScript } from './lib/invoked.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VALID_PROFILES = new Set(['desktop-dev', 'debug', 'release', 'profiling'])
const SEED_SUBDIRS = ['deps', 'build', '.fingerprint']

export function parseSeedArgs(argv) {
  let source = null
  let dest = null
  let profile = 'desktop-dev'
  let help = false
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') help = true
    else if (arg.startsWith('--source=')) source = arg.slice('--source='.length)
    else if (arg.startsWith('--dest=')) dest = arg.slice('--dest='.length)
    else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length)
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (!VALID_PROFILES.has(profile)) {
    throw new Error(`Invalid --profile=${profile} (expected desktop-dev, debug, release, or profiling)`)
  }
  return { source, dest, profile, help }
}

export function discoverWarmTarget(cwd = repoRoot) {
  if (process.env.FUTUREOX_SEED_TARGET_DIR && existsSync(process.env.FUTUREOX_SEED_TARGET_DIR)) {
    return path.resolve(process.env.FUTUREOX_SEED_TARGET_DIR)
  }
  try {
    const commonGit = execFileSync('git', ['-C', cwd, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const mainRoot = path.resolve(cwd, commonGit, '..')
    const candidate = path.join(mainRoot, 'design-studio', 'target')
    if (existsSync(candidate)) return candidate
  } catch {
    // ignore
  }
  return null
}

/** Cargo compares source mtimes against seeded outputs. Copy-on-write clones
 * preserve the source checkout's older timestamps, which would rebuild every
 * first-party crate in a fresh worktree. Advance only clone-side metadata. */
export function syncSeededMtimes(root, mtime = Date.now(), touch = utimesSync) {
  const stamp = new Date(mtime)
  let touched = 0
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) { visit(target); continue }
      if (!entry.isFile() && !lstatSync(target).isFile()) continue
      touch(target, stamp, stamp)
      touched++
    }
  }
  visit(root)
  return touched
}

function cloneTreeCoW(src, dst, platform = process.platform) {
  if (platform === 'darwin') {
    execFileSync('cp', ['-cR', src, dst], { stdio: 'pipe' })
    return 'apfs-clonefile'
  }
  if (platform === 'linux') {
    execFileSync('cp', ['--reflink=always', '-R', src, dst], { stdio: 'pipe' })
    return 'linux-reflink'
  }
  throw new Error(`Copy-on-write directory clone is not supported on ${platform}`)
}

export function seedCargoTarget({
  source,
  dest = path.join(repoRoot, 'design-studio', 'target'),
  profile = 'desktop-dev',
  platform = process.platform,
  cloneImpl = cloneTreeCoW,
  mtimeNow = Date.now(),
  touchImpl = utimesSync,
} = {}) {
  const resolvedDest = path.resolve(dest)
  const resolvedSource = source ? path.resolve(source) : discoverWarmTarget(repoRoot)
  if (!resolvedSource || !existsSync(resolvedSource)) {
    return { seeded: false, reason: 'no_warm_source_found', dest: resolvedDest }
  }
  if (realpathSync(resolvedSource) === (existsSync(resolvedDest) ? realpathSync(resolvedDest) : resolvedDest)) {
    return { seeded: false, reason: 'source_equals_dest', dest: resolvedDest }
  }
  const pairs = []
  for (const prefix of ['', 'wasm32-unknown-unknown']) {
    const srcBase = prefix ? path.join(resolvedSource, prefix, profile) : path.join(resolvedSource, profile)
    const dstBase = prefix ? path.join(resolvedDest, prefix, profile) : path.join(resolvedDest, profile)
    for (const sub of SEED_SUBDIRS) {
      const srcDir = path.join(srcBase, sub)
      const dstDir = path.join(dstBase, sub)
      if (existsSync(srcDir) && !existsSync(dstDir)) {
        pairs.push({ srcDir, dstDir, dstBase })
      }
    }
  }
  if (pairs.length === 0) {
    return { seeded: false, reason: 'already_seeded_or_empty_source', source: resolvedSource, dest: resolvedDest }
  }
  let strategy = null
  const cloned = []
  let syncedMtimes = 0
  for (const { srcDir, dstDir, dstBase } of pairs) {
    mkdirSync(dstBase, { recursive: true })
    strategy = cloneImpl(srcDir, dstDir, platform)
    syncedMtimes += syncSeededMtimes(dstDir, mtimeNow, touchImpl)
    cloned.push(path.relative(resolvedDest, dstDir))
  }
  const tagPath = path.join(resolvedDest, 'CACHEDIR.TAG')
  if (!existsSync(tagPath)) {
    writeFileSync(
      tagPath,
      'Signature: 8a477f597d28d172789f06886806bc55\n# Created by Futureox seed-cargo-target.mjs\n',
    )
  }
  return { seeded: true, strategy, profile, source: resolvedSource, dest: resolvedDest, cloned, syncedMtimes }
}

const isMain = isMainScript(import.meta.url)
if (isMain) {
  const opts = parseSeedArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('Usage: node scripts/seed-cargo-target.mjs [--source=/abs/target] [--dest=/abs/target] [--profile=desktop-dev|debug|release|profiling]')
    process.exit(0)
  }
  const result = seedCargoTarget({
    source: opts.source ?? undefined,
    dest: opts.dest ?? undefined,
    profile: opts.profile,
  })
  console.log(JSON.stringify(result))
}
