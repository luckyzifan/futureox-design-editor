#!/usr/bin/env node
// Zero-copy isolated git worktree initializer for low-resource parallel development.
// Symlinks frontend/*/node_modules strictly to the primary repository (0 bun install, 0 disk),
// Copy-on-Write clones precompiled Cargo deps/build/.fingerprint via seed-cargo-target.mjs
// (0 extra physical disk blocks, 0 .cargo-lock contention), and CoW-hydrates fresh WASM bindings
// from the primary repository so isolated branches start warm in <2 seconds.

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
  let help = false
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--skip-cargo') skipCargo = true
    else if (arg.startsWith('--repo=')) repo = arg.slice('--repo='.length)
    else if (arg.startsWith('--worktree=')) worktree = arg.slice('--worktree='.length)
    else if (arg.startsWith('--profile=')) profile = arg.slice('--profile='.length)
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return { repo, worktree: path.resolve(worktree), profile, skipCargo, help }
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
  execFileSync('cp', ['-R', src, dst], { stdio: 'pipe' })
  return 'copy-fallback'
}

export function prepareIsolatedWorktree({
  worktree,
  repo,
  profile = 'desktop-dev',
  skipCargo = false,
  cloneImpl = defaultCloneTree,
  seedImpl = seedCargoTarget,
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

  const cargo = skipCargo
    ? { seeded: false, reason: 'skipped' }
    : seedImpl({
        source: discoverWarmTarget(mainRoot) ?? path.join(mainRoot, 'design-studio', 'target'),
        dest: path.join(wtRoot, 'design-studio', 'target'),
        profile,
      })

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
    },
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const opts = parsePrepareWorktreeArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('Usage: node scripts/prepare-worktree.mjs [--worktree=/abs/wt] [--repo=/abs/main-repo] [--profile=desktop-dev|debug|release|profiling] [--skip-cargo]')
    process.exit(0)
  }
  const result = prepareIsolatedWorktree({
    worktree: opts.worktree,
    repo: opts.repo ?? undefined,
    profile: opts.profile,
    skipCargo: opts.skipCargo,
  })
  console.log(JSON.stringify(result, null, 2))
}
