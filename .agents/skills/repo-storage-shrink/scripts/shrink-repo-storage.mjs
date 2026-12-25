#!/usr/bin/env node
import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const PROTECTED_RESULT_DIRS = new Set([
  'shots',
  'runs',
  'raw',
  'results',
  'fixtures',
  'tools',
  'logs',
  'reports',
  'evidence',
  'oracles',
])

const COMPILED_DIR_EXACT = new Set([
  'app-host',
  'main-builds',
  'bundles',
  'build-default',
  'build-experimental',
  'build-baseline',
  'bench-base',
  'bench-base-digest',
  'bench-cand',
  'baseline-repo',
  'source',
  'runtime',
  'runtimes',
  'dist-deps',
  'warm-check',
  'snapshot',
  '.venv',
])

const COMPILED_DIR_PREFIXES = ['bundles-', 'bench-dist-', 'source-', 'replay.']
const COMPILED_DIR_SUFFIXES = ['-wasm']

const RESULT_FILE_EXTS = new Set([
  '.md',
  '.html',
  '.htm',
  '.json',
  '.jsonl',
  '.log',
  '.txt',
  '.csv',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.rgba',
  '.zip',
  '.exit',
  '.err',
  '.py',
  '.mjs',
  '.cjs',
  '.sh',
])

const JS_CACHE_NAMES = new Set(['.vite', '.turbo', '.parcel-cache'])

function usage() {
  console.log(`Usage:
  node shrink-repo-storage.mjs --repo <main-repo> [options]

Universal local Git repository storage shrinker (works on any Rust / Node / Bun /
Electron / Python / Go / monorepo project).

Options:
  --repo <path>                Primary Git repository root (default: cwd)
  --scope <list>               Comma-separated: all, branches, artifacts, build-cache
                               (alias: rust-target), git, scratch
                               (default: branches,artifacts,build-cache,git)
  --date <spec>                Filter isolated worktrees & branches: all | yesterday | YYYY-MM-DD
                               (default: all)
  --min-age-minutes <N>        Skip worktrees/branches touched within N minutes (default: 30)
  --protect-codex              Skip all codex-owned worktrees (~/.codex/**, codex/*, codex-*)
                               and codex/* branches (alias: --exclude-codex)
  --include-codex              Include idle codex worktrees & codex/* branches (default)
  --backup-dirty               Back up dirty worktrees (status, diffs, untracked <5 MiB) to
                               <repo>/.local/cleanup-backup-<YYYYMMDD>/ before removing them
                               (default: false -> skip dirty worktrees fail-closed)
  --archive-unmerged           Archive unmerged local-only branch/detached tips under
                               refs/archive/stale-<YYYYMMDD>/* before deleting
                               (default: false -> skip unmerged branches fail-closed)
  --artifact-dir <path>        Extra artifact directory to prune compiled outputs from
                               (repeatable; auto-detects <repo>/.local if present)
  --cache-stale-hours <N>      Prune stale Rust incremental sessions, unused examples/,
                               cross-target debug dirs, and >50 MiB JS caches older than N hours
                               (default: 6; alias: --target-stale-hours)
  --cargo-target <path>        Extra Rust target/ directory to shrink (repeatable; otherwise
                               auto-discovered next to Cargo.toml up to depth 2)
  --scratch-root <path>        Scan stale standalone cargo-target*/wt-target/rust-target* dirs
                               (repeatable; active when scope includes scratch or all)
  --scratch-stale-days <N>     Minimum age in days for scratch target pruning (default: 7)
  --gc-prune <spec>            git gc --prune=<spec> value (default: 2.days.ago; refuses "now")
  --protect <path-prefix>      Extra path prefix never to delete (repeatable)
  --dry-run                    Preview all planned actions without modifying anything
  --json                       Emit machine-readable JSON summary
  -h, --help                   Show this help

Safety invariants (always enforced):
  - Never deletes the primary repo, default branch (main/master/origin HEAD), HEAD, or any
    checked-out branch.
  - Never touches paths referenced by any running OS process or inbound worktree symlinks.
  - Dynamically discovers & unlinks symlinks inside doomed worktrees before removal so shared
    directories in the primary repo are never touched.
  - Preserves test comparison result files (*.md, *.html, *.json, *.log, *.rgba, shots/,
    runs/, raw/, results/, fixtures/, tools/, evidence zips, backup dirs).
  - Never deletes Rust deps/, build/, .fingerprint/, or recent (<cache-stale-hours) sessions.
`)
}

function parseArgs(argv) {
  const opts = {
    repo: process.cwd(),
    scopes: null,
    date: 'all',
    minAgeMinutes: 30,
    protectCodex: false,
    backupDirty: false,
    archiveUnmerged: false,
    artifactDirs: [],
    cacheStaleHours: 6,
    cargoTargets: [],
    scratchRoots: [],
    scratchStaleDays: 7,
    gcPrune: '2.days.ago',
    protect: [],
    dryRun: false,
    json: false,
  }
  const scopeSet = new Set()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') {
      usage()
      process.exit(0)
    } else if (a === '--repo') {
      opts.repo = argv[++i]
    } else if (a === '--scope') {
      for (const part of String(argv[++i] || '').split(',')) {
        const s = part.trim()
        if (s) scopeSet.add(s === 'rust-target' ? 'build-cache' : s)
      }
    } else if (a === '--date') {
      opts.date = argv[++i]
    } else if (a === '--min-age-minutes') {
      opts.minAgeMinutes = Number(argv[++i])
    } else if (a === '--protect-codex' || a === '--exclude-codex') {
      opts.protectCodex = true
    } else if (a === '--include-codex') {
      opts.protectCodex = false
    } else if (a === '--backup-dirty') {
      opts.backupDirty = true
    } else if (a === '--archive-unmerged') {
      opts.archiveUnmerged = true
    } else if (a === '--artifact-dir') {
      opts.artifactDirs.push(argv[++i])
    } else if (a === '--cache-stale-hours' || a === '--target-stale-hours') {
      opts.cacheStaleHours = Number(argv[++i])
    } else if (a === '--cargo-target') {
      opts.cargoTargets.push(path.resolve(argv[++i]))
    } else if (a === '--scratch-root') {
      opts.scratchRoots.push(path.resolve(argv[++i]))
    } else if (a === '--scratch-stale-days') {
      opts.scratchStaleDays = Number(argv[++i])
    } else if (a === '--gc-prune') {
      opts.gcPrune = argv[++i]
    } else if (a === '--protect') {
      opts.protect.push(path.resolve(argv[++i]))
    } else if (a === '--dry-run') {
      opts.dryRun = true
    } else if (a === '--json') {
      opts.json = true
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }

  opts.repo = path.resolve(opts.repo)
  opts.artifactDirs = opts.artifactDirs.map((d) => (path.isAbsolute(d) ? path.resolve(d) : path.resolve(opts.repo, d)))

  if (!Number.isFinite(opts.minAgeMinutes) || opts.minAgeMinutes < 0) {
    throw new Error('Invalid --min-age-minutes')
  }
  if (!Number.isFinite(opts.cacheStaleHours) || opts.cacheStaleHours < 1) {
    throw new Error('Invalid --cache-stale-hours (must be >= 1)')
  }
  if (!Number.isFinite(opts.scratchStaleDays) || opts.scratchStaleDays < 1) {
    throw new Error('Invalid --scratch-stale-days (must be >= 1)')
  }
  if (opts.gcPrune === 'now') {
    throw new Error('Refusing --gc-prune now (unsafe with concurrent worktrees); use e.g. 2.days.ago')
  }

  if (scopeSet.size === 0) {
    opts.scopes = new Set(['branches', 'artifacts', 'build-cache', 'git'])
    if (opts.scratchRoots.length > 0) opts.scopes.add('scratch')
  } else if (scopeSet.has('all')) {
    opts.scopes = new Set(['branches', 'artifacts', 'build-cache', 'git', 'scratch'])
  } else {
    const valid = new Set(['branches', 'artifacts', 'build-cache', 'git', 'scratch'])
    for (const s of scopeSet) {
      if (!valid.has(s)) throw new Error(`Unknown --scope value: ${s}`)
    }
    opts.scopes = scopeSet
  }
  return opts
}

function localDateYmd(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function resolveDateFilter(spec) {
  if (!spec || spec === 'all') return null
  if (spec === 'yesterday') return localDateYmd(Date.now() - 86400 * 1000)
  if (/^\d{4}-\d{2}-\d{2}$/.test(spec)) return spec
  throw new Error(`Invalid --date "${spec}" (expected all, yesterday, or YYYY-MM-DD)`)
}

function git(repo, args, { allowFail = false, timeout = 30000 } = {}) {
  try {
    return execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
    }).trim()
  } catch (err) {
    if (allowFail) return null
    throw err
  }
}

function detectBaseBranch(repo) {
  const sym = git(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], { allowFail: true })
  if (sym && sym.startsWith('refs/remotes/origin/')) {
    const name = sym.slice('refs/remotes/origin/'.length)
    if (git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { allowFail: true }) !== null) {
      return name
    }
    return `origin/${name}`
  }
  for (const cand of ['main', 'master']) {
    if (git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${cand}`], { allowFail: true }) !== null) {
      return cand
    }
  }
  for (const cand of ['origin/main', 'origin/master']) {
    if (git(repo, ['rev-parse', '--verify', '--quiet', cand], { allowFail: true }) !== null) {
      return cand
    }
  }
  return 'HEAD'
}

function getDiskAvailKb(targetPath) {
  try {
    const out = execFileSync('df', ['-k', targetPath], { encoding: 'utf8', timeout: 5000 })
    const lines = out.trim().split('\n')
    if (lines.length < 2) return null
    const cols = lines[lines.length - 1].trim().split(/\s+/)
    const availKb = Number(cols[3])
    return Number.isFinite(availKb) ? availKb : null
  } catch {
    return null
  }
}

function activeProcessList() {
  try {
    const raw = execSync('ps -eo pid=,args=', { encoding: 'utf8', timeout: 5000 })
    const selfPids = new Set([process.pid, process.ppid])
    return raw
      .split('\n')
      .filter((line) => {
        const m = line.trim().match(/^(\d+)\s+/)
        return !m || !selfPids.has(Number(m[1]))
      })
      .join('\n')
  } catch {
    return ''
  }
}

function isProcessUsingPath(psOut, targetPath) {
  if (!psOut || !targetPath) return false
  if (psOut.includes(targetPath)) return true
  try {
    const real = fs.realpathSync(targetPath)
    if (real !== targetPath && psOut.includes(real)) return true
  } catch {}
  return false
}

function isProtectedByPrefix(targetPath, prefixes) {
  const norm = path.resolve(targetPath)
  for (const p of prefixes) {
    if (norm === p || norm.startsWith(p + path.sep)) return true
  }
  return false
}

function loadManifestProtectedPaths(repo) {
  const out = new Set()
  const localDir = path.join(repo, '.local')
  if (!fs.existsSync(localDir)) return out
  let entries = []
  try {
    entries = fs.readdirSync(localDir)
  } catch {
    return out
  }
  for (const name of entries) {
    if (!name.startsWith('branch-cleanup-')) continue
    const manifest = path.join(localDir, name, 'MANIFEST.txt')
    if (!fs.existsSync(manifest)) continue
    try {
      const text = fs.readFileSync(manifest, 'utf8')
      for (const line of text.split('\n')) {
        if (!/codex/i.test(line)) continue
        const matches = line.match(/\/[^\s|]+/g)
        if (!matches) continue
        for (const m of matches) {
          out.add(path.resolve(m))
          try {
            out.add(fs.realpathSync(m))
          } catch {}
        }
      }
    } catch {}
  }
  return out
}

function listWorktrees(repo) {
  const raw = git(repo, ['worktree', 'list', '--porcelain'])
  if (!raw) return []
  return raw
    .split(/\n\n+/)
    .map((block) => {
      const lines = block.split('\n')
      const wt = (lines.find((l) => l.startsWith('worktree ')) || '').slice(9)
      const head = (lines.find((l) => l.startsWith('HEAD ')) || '').slice(5)
      const branchLine = lines.find((l) => l.startsWith('branch '))
      const branch = branchLine ? branchLine.slice(7).replace(/^refs\/heads\//, '') : null
      const locked = lines.some((l) => l.startsWith('locked'))
      const prunable = lines.some((l) => l.startsWith('prunable'))
      return {
        path: path.resolve(wt),
        head,
        branch,
        locked,
        prunable,
        exists: fs.existsSync(wt),
      }
    })
    .filter((w) => w.path)
}

function isCodexOwnedWorktree(wt, manifestProtected) {
  if (!wt) return false
  if (wt.branch && wt.branch.startsWith('codex/')) return true
  if (wt.path.split(path.sep).includes('.codex')) return true
  if (path.basename(wt.path).toLowerCase().startsWith('codex-')) return true
  if (manifestProtected.has(wt.path)) return true
  try {
    if (manifestProtected.has(fs.realpathSync(wt.path))) return true
  } catch {}
  return false
}

function isCodexOwnedBranch(branchName) {
  return Boolean(branchName && branchName.startsWith('codex/'))
}

/**
 * Dynamically finds symlinks inside a worktree up to maxDepth (project-agnostic).
 * Skips descending into .git, node_modules, target, .venv when they are real directories.
 */
function collectWorktreeSymlinks(wtPath, maxDepth = 4, nestedWorktreeRoots = null) {
  const found = []
  if (!fs.existsSync(wtPath)) return found
  const skipDescend = new Set(['.git', 'node_modules', 'target', '.venv', 'dist', 'build'])
  const walk = (dir, depth) => {
    if (depth > maxDepth) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (ent.name === '.git') continue
      const full = path.join(dir, ent.name)
      if (nestedWorktreeRoots && nestedWorktreeRoots.has(full)) continue
      if (ent.isSymbolicLink()) {
        let target = null
        try {
          target = fs.realpathSync(full)
        } catch {}
        found.push({ link: full, target })
      } else if (ent.isDirectory() && !skipDescend.has(ent.name)) {
        walk(full, depth + 1)
      }
    }
  }
  walk(wtPath, 1)
  return found
}

function findReferencingWorktree(candidatePath, survivingWorktrees, symlinkCache) {
  let realCandidate = candidatePath
  try {
    realCandidate = fs.realpathSync(candidatePath)
  } catch {}
  const allWtRoots = new Set(survivingWorktrees.map((w) => w.path))
  allWtRoots.add(candidatePath)
  for (const other of survivingWorktrees) {
    if (other.path === candidatePath || !other.exists) continue
    let links = symlinkCache.get(other.path)
    if (!links) {
      const nested = new Set([...allWtRoots].filter((p) => p !== other.path))
      links = collectWorktreeSymlinks(other.path, 4, nested)
      symlinkCache.set(other.path, links)
    }
    for (const { target } of links) {
      if (!target) continue
      if (
        target === candidatePath ||
        target.startsWith(candidatePath + path.sep) ||
        target === realCandidate ||
        target.startsWith(realCandidate + path.sep)
      ) {
        return other.path
      }
    }
  }
  return null
}

function unlinkWorktreeSymlinks(wtPath) {
  for (const { link } of collectWorktreeSymlinks(wtPath, 4)) {
    try {
      if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link)
    } catch {}
  }
}

function getWorktreeMtimeMs(wtPath) {
  if (!fs.existsSync(wtPath)) return 0
  try {
    const st = fs.statSync(wtPath)
    const gitMarker = path.join(wtPath, '.git')
    const gm = fs.existsSync(gitMarker) ? fs.statSync(gitMarker).mtimeMs : st.mtimeMs
    return Math.max(st.mtimeMs, gm)
  } catch {
    return Date.now()
  }
}

function getDirtyCount(wtPath) {
  if (!fs.existsSync(wtPath)) return 0
  const out = git(wtPath, ['status', '--porcelain'], { allowFail: true, timeout: 10000 })
  if (out === null) return -1
  return out === '' ? 0 : out.split('\n').length
}

function getUnmergedCount(repo, baseBranch, ref) {
  if (!ref) return 0
  const out = git(repo, ['rev-list', '--count', ref, '--not', baseBranch, '--remotes=origin'], {
    allowFail: true,
    timeout: 10000,
  })
  if (out === null) return -1
  const count = Number(out)
  if (count === 0) return 0
  if (count <= 40) {
    const cherry = git(repo, ['cherry', baseBranch, ref], { allowFail: true, timeout: 10000 })
    if (cherry !== null) {
      const unapplied = cherry
        .split('\n')
        .filter(Boolean)
        .filter((l) => l.startsWith('+')).length
      if (unapplied === 0) return 0
    }
  }
  return count
}

function backupDirtyWorktree(repo, wtPath, wtBranch, stamp) {
  const backupRoot = path.join(repo, '.local', `cleanup-backup-${stamp}`)
  let tag = path.basename(wtPath)
  if (tag === path.basename(repo)) tag = path.basename(path.dirname(wtPath))
  const dest = path.join(backupRoot, tag)
  fs.mkdirSync(dest, { recursive: true })

  const st = git(wtPath, ['status', '--porcelain'], { allowFail: true }) || ''
  fs.writeFileSync(
    path.join(dest, 'status.txt'),
    `path: ${wtPath}\nbranch: ${wtBranch || '(detached)'}\n\n${st}\n`,
    'utf8'
  )
  const diff = git(wtPath, ['diff'], { allowFail: true }) || ''
  if (diff) fs.writeFileSync(path.join(dest, 'unstaged.patch'), `${diff}\n`, 'utf8')
  const cached = git(wtPath, ['diff', '--cached'], { allowFail: true }) || ''
  if (cached) fs.writeFileSync(path.join(dest, 'staged.patch'), `${cached}\n`, 'utf8')

  const untracked = git(wtPath, ['ls-files', '--others', '--exclude-standard'], { allowFail: true }) || ''
  for (const rel of untracked.split('\n').filter(Boolean)) {
    const src = path.join(wtPath, rel)
    try {
      const s = fs.lstatSync(src)
      if (s.isFile() && !s.isSymbolicLink() && s.size < 5 * 1024 * 1024) {
        const outFile = path.join(dest, 'untracked', rel)
        fs.mkdirSync(path.dirname(outFile), { recursive: true })
        fs.copyFileSync(src, outFile)
      }
    } catch {}
  }
  return dest
}

/**
 * Single-pass subtree inspection: computes { bytes, newestMtimeMs } in one walk.
 */
function inspectSubtree(targetPath) {
  let st
  try {
    st = fs.lstatSync(targetPath)
  } catch {
    return { bytes: 0, newestMtimeMs: 0 }
  }
  if (st.isSymbolicLink() || st.isFile()) {
    return { bytes: st.size, newestMtimeMs: st.mtimeMs }
  }
  if (!st.isDirectory()) return { bytes: 0, newestMtimeMs: st.mtimeMs }

  let bytes = 0
  let newest = st.mtimeMs
  const stack = [targetPath]
  while (stack.length > 0) {
    const cur = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name)
      try {
        const s = fs.lstatSync(full)
        if (s.mtimeMs > newest) newest = s.mtimeMs
        if (s.isSymbolicLink() || s.isFile()) bytes += s.size
        else if (s.isDirectory()) stack.push(full)
      } catch {}
    }
  }
  return { bytes, newestMtimeMs: newest }
}

function formatGiB(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
}

function formatMiB(bytes) {
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

function isDetachedCleanableName(wtPath, includeCodex) {
  const base = path.basename(wtPath)
  if (includeCodex && (wtPath.split(path.sep).includes('.codex') || base.toLowerCase().startsWith('codex-'))) {
    return true
  }
  return /^(baseline|base\d*|verify|retest|review|validate|recheck|current|resolve|slot-[a-z0-9]+|pr-\d+(-[a-z0-9]+)?|w-nm|reference|targeted|subject|tree|tmp)(-.*)?$/i.test(
    base
  )
}

function looksLikeCompiledAppBundleDir(dirPath) {
  let entries = []
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return false
  }
  const names = new Set(entries.map((e) => e.name))
  // Refuse if pixel dumps or reports live here directly
  for (const e of entries) {
    if (!e.isFile()) continue
    const ext = path.extname(e.name).toLowerCase()
    if (ext === '.rgba' || ext === '.md' || ext === '.html') return false
  }
  if (names.has('sidecar') || names.has('Contents')) return true
  if (names.has('main.mjs') && names.has('renderer')) return true
  for (const e of entries) {
    if (!e.isFile()) continue
    const ext = path.extname(e.name).toLowerCase()
    if (ext === '.dll' || ext === '.dylib' || ext === '.so' || ext === '.exe') return true
    if (ext === '.bin') {
      try {
        if (fs.lstatSync(path.join(dirPath, e.name)).size >= 5 * 1024 * 1024) return true
      } catch {}
    }
  }
  return false
}

function pruneBranchesAndWorktrees(opts, psOut, manifestProtected) {
  const dateFilter = resolveDateFilter(opts.date)
  const baseBranch = detectBaseBranch(opts.repo)
  const protectedBaseNames = new Set(['main', 'master', baseBranch.replace(/^origin\//, '')])
  const todayStamp = localDateYmd(Date.now()).replace(/-/g, '')

  const worktrees = listWorktrees(opts.repo)
  const primaryReal = fs.realpathSync(opts.repo)
  const surviving = [...worktrees]
  const symlinkCache = new Map()

  const removedWorktrees = []
  const skippedWorktrees = []
  const deletedBranches = []
  const skippedBranches = []

  const isPrimary = (wt) => {
    try {
      return fs.realpathSync(wt.path) === primaryReal
    } catch {
      return wt.path === opts.repo
    }
  }

  for (const wt of worktrees) {
    if (isPrimary(wt)) continue
    const codexOwned = isCodexOwnedWorktree(wt, manifestProtected)
    if (opts.protectCodex && codexOwned) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: 'codex-owned' })
      continue
    }
    if (isProtectedByPrefix(wt.path, opts.protect)) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: 'protected-prefix' })
      continue
    }
    if (wt.locked) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: 'locked' })
      continue
    }
    if (isProcessUsingPath(psOut, wt.path)) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: 'active-process' })
      continue
    }
    const mtimeMs = getWorktreeMtimeMs(wt.path)
    const ageMin = Math.max(0, Math.round((Date.now() - mtimeMs) / 60000))
    if (ageMin < opts.minAgeMinutes) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: `recent(${ageMin}m)` })
      continue
    }
    if (dateFilter && localDateYmd(mtimeMs) !== dateFilter) {
      skippedWorktrees.push({
        path: wt.path,
        branch: wt.branch,
        reason: `date(${localDateYmd(mtimeMs)}!=${dateFilter})`,
      })
      continue
    }
    const refBy = findReferencingWorktree(
      wt.path,
      surviving.filter((w) => w.path !== wt.path),
      symlinkCache
    )
    if (refBy) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: `referenced-by(${refBy})` })
      continue
    }
    if (!wt.branch && !isDetachedCleanableName(wt.path, !opts.protectCodex)) {
      skippedWorktrees.push({ path: wt.path, branch: null, reason: 'detached-unrecognized-name' })
      continue
    }
    const dirty = getDirtyCount(wt.path)
    if (dirty !== 0 && !opts.backupDirty) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: `dirty(${dirty})` })
      continue
    }
    const ref = wt.branch || wt.head
    const unmerged = getUnmergedCount(opts.repo, baseBranch, ref)
    if (unmerged !== 0 && !opts.archiveUnmerged) {
      skippedWorktrees.push({ path: wt.path, branch: wt.branch, reason: `unmerged(${unmerged})` })
      continue
    }

    const { bytes } = inspectSubtree(wt.path)
    let backupDir = null
    let archivedTo = null

    if (!opts.dryRun) {
      if (dirty > 0 && opts.backupDirty && wt.exists) {
        backupDir = backupDirtyWorktree(opts.repo, wt.path, wt.branch, todayStamp)
      }
      if (!wt.branch && unmerged > 0 && opts.archiveUnmerged && wt.head) {
        let tag = path.basename(wt.path)
        if (tag === path.basename(opts.repo)) tag = path.basename(path.dirname(wt.path))
        archivedTo = `refs/archive/stale-${todayStamp}/detached-${tag}`
        git(opts.repo, ['update-ref', archivedTo, wt.head], { allowFail: true })
      }
      if (wt.exists) {
        unlinkWorktreeSymlinks(wt.path)
        const res = git(opts.repo, ['worktree', 'remove', '--force', wt.path], {
          allowFail: true,
          timeout: 60000,
        })
        if (res === null && fs.existsSync(wt.path)) {
          fs.rmSync(wt.path, { recursive: true, force: true })
        }
      }
      // Clean up empty wrapper parent under .codex/worktrees or .local/worktrees
      const parent = path.dirname(wt.path)
      if (
        (parent.includes(`${path.sep}.codex${path.sep}worktrees${path.sep}`) ||
          parent === path.join(opts.repo, '.local', 'worktrees')) &&
        fs.existsSync(parent)
      ) {
        try {
          if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent)
        } catch {}
      }
    }

    const idx = surviving.findIndex((w) => w.path === wt.path)
    if (idx !== -1) surviving.splice(idx, 1)
    removedWorktrees.push({ path: wt.path, branch: wt.branch, bytes, dirty, unmerged, backupDir, archivedTo })
  }

  if (!opts.dryRun) {
    git(opts.repo, ['worktree', 'prune'], { allowFail: true })
  }

  const checkedOutBranches = new Set(surviving.map((w) => w.branch).filter(Boolean))
  const rawBranches = git(opts.repo, [
    'for-each-ref',
    '--format=%(refname:short)\t%(committerdate:iso8601)\t%(objectname)',
    'refs/heads/',
  ])

  for (const line of rawBranches.split('\n').filter(Boolean)) {
    const [branch, isoDate, sha] = line.split('\t')
    if (protectedBaseNames.has(branch)) {
      skippedBranches.push({ branch, reason: 'default-branch' })
      continue
    }
    if (opts.protectCodex && isCodexOwnedBranch(branch)) {
      skippedBranches.push({ branch, reason: 'codex-owned' })
      continue
    }
    if (checkedOutBranches.has(branch)) {
      skippedBranches.push({ branch, reason: 'checked-out' })
      continue
    }
    const branchDate = (isoDate || '').slice(0, 10)
    if (dateFilter && branchDate !== dateFilter) {
      skippedBranches.push({ branch, reason: `date(${branchDate}!=${dateFilter})` })
      continue
    }
    const commitMs = Date.parse(isoDate || '')
    if (!dateFilter && Number.isFinite(commitMs)) {
      const branchAgeMin = Math.max(0, Math.round((Date.now() - commitMs) / 60000))
      if (branchAgeMin < opts.minAgeMinutes) {
        skippedBranches.push({ branch, reason: `recent(${branchAgeMin}m)` })
        continue
      }
    }
    const unmerged = getUnmergedCount(opts.repo, baseBranch, branch)
    if (unmerged !== 0) {
      if (opts.archiveUnmerged && unmerged > 0) {
        const archiveRef = `refs/archive/stale-${todayStamp}/${branch}`
        if (!opts.dryRun) {
          git(opts.repo, ['update-ref', archiveRef, sha])
          git(opts.repo, ['branch', '-D', branch])
        }
        deletedBranches.push({ branch, unmerged, archivedTo: archiveRef })
      } else {
        skippedBranches.push({ branch, reason: `unmerged(${unmerged})` })
      }
      continue
    }
    if (!opts.dryRun) {
      git(opts.repo, ['branch', '-D', branch])
    }
    deletedBranches.push({ branch, unmerged: 0 })
  }

  return { baseBranch, removedWorktrees, skippedWorktrees, deletedBranches, skippedBranches }
}

function pruneLocalArtifacts(opts, psOut) {
  const roots = new Set(opts.artifactDirs)
  const defaultLocal = path.join(opts.repo, '.local')
  if (fs.existsSync(defaultLocal)) roots.add(defaultLocal)

  const removed = []
  const skipped = []
  if (roots.size === 0) return { removed, skipped }

  const wtPaths = new Set()
  for (const wt of listWorktrees(opts.repo)) {
    wtPaths.add(wt.path)
    try {
      wtPaths.add(fs.realpathSync(wt.path))
    } catch {}
  }

  const isInsideWorktree = (p, rootDir) => {
    const norm = path.resolve(p)
    const wtRoot = path.join(rootDir, 'worktrees')
    if (norm === wtRoot || norm.startsWith(wtRoot + path.sep)) return true
    for (const wt of wtPaths) {
      if (wt === opts.repo) continue
      if (norm === wt || norm.startsWith(wt + path.sep)) return true
    }
    return false
  }

  const removeCandidate = (targetPath, rootDir, reason) => {
    if (isInsideWorktree(targetPath, rootDir)) return
    if (isProtectedByPrefix(targetPath, opts.protect)) {
      skipped.push({ path: targetPath, reason: 'protected-prefix' })
      return
    }
    if (isProcessUsingPath(psOut, targetPath)) {
      skipped.push({ path: targetPath, reason: 'active-process' })
      return
    }
    const { bytes } = inspectSubtree(targetPath)
    if (bytes === 0 && !fs.existsSync(targetPath)) return
    if (!opts.dryRun) {
      fs.rmSync(targetPath, { recursive: true, force: true })
    }
    removed.push({ path: targetPath, bytes, reason })
  }

  for (const rootDir of roots) {
    if (!fs.existsSync(rootDir)) continue
    const walk = (dir, depth) => {
      if (depth > 4) return
      if (isInsideWorktree(dir, rootDir)) return
      let entries
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name)
        if (ent.isSymbolicLink()) continue
        if (isInsideWorktree(full, rootDir)) continue

        if (ent.isFile()) {
          if (ent.name.endsWith('.wasm') && depth >= 2) {
            try {
              if (fs.lstatSync(full).size >= 1024 * 1024) {
                removeCandidate(full, rootDir, 'compiled-wasm')
              }
            } catch {}
          }
          continue
        }
        if (!ent.isDirectory()) continue

        const name = ent.name
        if (depth === 1 && (name === 'worktrees' || name.includes('cleanup-backup-'))) continue
        if (PROTECTED_RESULT_DIRS.has(name)) continue

        if (name.endsWith('.app')) {
          if (path.basename(dir) === 'tools') {
            skipped.push({ path: full, reason: 'test-tool-app' })
            continue
          }
          removeCandidate(full, rootDir, 'packaged-app')
          continue
        }

        if (depth === 1) {
          walk(full, depth + 1)
          continue
        }

        if (name === 'builds') {
          let children = []
          try {
            children = fs.readdirSync(full, { withFileTypes: true })
          } catch {}
          const hasResultFiles = children.some(
            (c) => c.isFile() && RESULT_FILE_EXTS.has(path.extname(c.name).toLowerCase())
          )
          if (!hasResultFiles) {
            removeCandidate(full, rootDir, 'compiled-builds-dir')
          } else {
            for (const c of children) {
              if (c.isDirectory() && !c.isSymbolicLink() && !PROTECTED_RESULT_DIRS.has(c.name)) {
                removeCandidate(path.join(full, c.name), rootDir, 'compiled-builds-subdir')
              }
            }
          }
          continue
        }

        if (name === 'native-base' || name === 'native-cand') {
          if (looksLikeCompiledAppBundleDir(full)) {
            removeCandidate(full, rootDir, 'compiled-app-bundle')
          }
          continue
        }

        if (/^latest-[0-9a-f]{7,40}$/i.test(name)) {
          removeCandidate(full, rootDir, 'checkout-copy')
          continue
        }

        if (name === 'target' || name === 'node_modules') {
          removeCandidate(full, rootDir, name === 'target' ? 'local-rust-target' : 'local-node-modules')
          continue
        }

        if (
          COMPILED_DIR_EXACT.has(name) ||
          COMPILED_DIR_PREFIXES.some((p) => name.startsWith(p)) ||
          COMPILED_DIR_SUFFIXES.some((s) => name.endsWith(s))
        ) {
          removeCandidate(full, rootDir, 'compiled-artifact-dir')
          continue
        }

        walk(full, depth + 1)
      }
    }
    walk(rootDir, 1)
  }

  return { removed, skipped }
}

/**
 * Auto-discovers Rust target/ directories sitting next to Cargo.toml up to depth 2,
 * plus any user-supplied --cargo-target paths.
 */
function discoverCargoTargets(repo, explicitTargets) {
  const found = new Set(explicitTargets)
  const skip = new Set(['.git', '.local', 'node_modules', 'target', 'dist', '.venv'])
  const scan = (dir, depth) => {
    if (depth > 2) return
    const cargoToml = path.join(dir, 'Cargo.toml')
    const targetDir = path.join(dir, 'target')
    if (fs.existsSync(cargoToml) && fs.existsSync(targetDir)) {
      try {
        if (!fs.lstatSync(targetDir).isSymbolicLink() && fs.statSync(targetDir).isDirectory()) {
          found.add(targetDir)
        }
      } catch {}
    }
    if (depth === 2) return
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink() || skip.has(ent.name)) continue
      scan(path.join(dir, ent.name), depth + 1)
    }
  }
  scan(repo, 0)
  return [...found]
}

/**
 * Auto-discovers stale frontend/bundler caches (.vite, .turbo, .parcel-cache, .next/cache,
 * node_modules/.cache) up to depth 3 when larger than 50 MiB and older than cutoff.
 */
function discoverLargeJsCaches(repo) {
  const found = []
  const skip = new Set(['.git', '.local', 'target', '.venv'])
  const scan = (dir, depth) => {
    if (depth > 3) return
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink() || skip.has(ent.name)) continue
      const full = path.join(dir, ent.name)
      if (JS_CACHE_NAMES.has(ent.name)) {
        found.push(full)
        continue
      }
      if (ent.name === '.next') {
        const nc = path.join(full, 'cache')
        if (fs.existsSync(nc)) found.push(nc)
        continue
      }
      if (ent.name === 'node_modules') {
        const mc = path.join(full, '.cache')
        if (fs.existsSync(mc)) found.push(mc)
        continue
      }
      scan(full, depth + 1)
    }
  }
  scan(repo, 0)
  return found
}

function pruneBuildCaches(opts, psOut) {
  const cargoTargets = discoverCargoTargets(opts.repo, opts.cargoTargets)
  const cutoffMs = opts.cacheStaleHours * 3600 * 1000
  const now = Date.now()
  const removed = []
  const skipped = []

  for (const targetDir of cargoTargets) {
    if (isProtectedByPrefix(targetDir, opts.protect)) {
      skipped.push({ path: targetDir, reason: 'protected-prefix' })
      continue
    }
    let entries = []
    try {
      entries = fs.readdirSync(targetDir, { withFileTypes: true }).filter((d) => d.isDirectory())
    } catch {
      continue
    }
    for (const entry of entries) {
      const entryPath = path.join(targetDir, entry.name)
      // Cross-compilation target triple (e.g. wasm32-unknown-unknown, aarch64-unknown-linux-gnu)
      if (/^[a-z0-9_]+-[a-z0-9_]+-[a-z0-9_-]+$/i.test(entry.name)) {
        const crossDebug = path.join(entryPath, 'debug')
        if (fs.existsSync(crossDebug)) {
          if (isProcessUsingPath(psOut, crossDebug)) {
            skipped.push({ path: crossDebug, reason: 'active-process' })
          } else {
            const { bytes, newestMtimeMs } = inspectSubtree(crossDebug)
            if (bytes > 0 && now - newestMtimeMs > cutoffMs) {
              if (!opts.dryRun) fs.rmSync(crossDebug, { recursive: true, force: true })
              removed.push({ path: crossDebug, bytes, reason: 'stale-cross-debug' })
            }
          }
        }
        continue
      }

      // 1. Stale incremental session dirs only (never touch deps, build, .fingerprint, or recent sessions)
      const incDir = path.join(entryPath, 'incremental')
      if (fs.existsSync(incDir) && fs.statSync(incDir).isDirectory()) {
        let removedSessions = 0
        let keptSessions = 0
        let bytes = 0
        let crateDirs = []
        try {
          crateDirs = fs.readdirSync(incDir, { withFileTypes: true }).filter((d) => d.isDirectory())
        } catch {}
        for (const crate of crateDirs) {
          const cp = path.join(incDir, crate.name)
          let sessions = []
          try {
            sessions = fs.readdirSync(cp, { withFileTypes: true }).filter((d) => d.isDirectory())
          } catch {
            continue
          }
          let remaining = 0
          for (const sess of sessions) {
            const sp = path.join(cp, sess.name)
            if (isProcessUsingPath(psOut, sp)) {
              keptSessions++
              remaining++
              continue
            }
            const info = inspectSubtree(sp)
            if (now - info.newestMtimeMs > cutoffMs) {
              bytes += info.bytes
              if (!opts.dryRun) fs.rmSync(sp, { recursive: true, force: true })
              removedSessions++
            } else {
              keptSessions++
              remaining++
            }
          }
          if (remaining === 0 && !opts.dryRun) {
            try {
              fs.rmSync(cp, { recursive: true, force: true })
            } catch {}
          }
        }
        if (removedSessions > 0 && bytes > 0) {
          removed.push({
            path: incDir,
            bytes,
            reason: `stale-incremental(${removedSessions} removed, ${keptSessions} kept)`,
          })
        }
      }

      // 2. Unused examples/ directory older than cutoff
      const exDir = path.join(entryPath, 'examples')
      if (fs.existsSync(exDir) && fs.statSync(exDir).isDirectory()) {
        if (isProcessUsingPath(psOut, exDir)) {
          skipped.push({ path: exDir, reason: 'active-process' })
        } else {
          const info = inspectSubtree(exDir)
          if (info.bytes > 0 && now - info.newestMtimeMs > cutoffMs) {
            if (!opts.dryRun) fs.rmSync(exDir, { recursive: true, force: true })
            removed.push({ path: exDir, bytes: info.bytes, reason: 'stale-examples' })
          }
        }
      }
    }
  }

  // 3. Large stale JS/bundler caches (>= 50 MiB, older than cutoff, no live process)
  for (const cacheDir of discoverLargeJsCaches(opts.repo)) {
    if (isProtectedByPrefix(cacheDir, opts.protect)) continue
    if (isProcessUsingPath(psOut, cacheDir)) {
      skipped.push({ path: cacheDir, reason: 'active-process' })
      continue
    }
    const info = inspectSubtree(cacheDir)
    if (info.bytes >= 50 * 1024 * 1024 && now - info.newestMtimeMs > cutoffMs) {
      if (!opts.dryRun) fs.rmSync(cacheDir, { recursive: true, force: true })
      removed.push({ path: cacheDir, bytes: info.bytes, reason: 'stale-js-cache' })
    }
  }

  return { cargoTargets, removed, skipped }
}

function pruneScratchTargets(opts, psOut) {
  const removed = []
  const skipped = []
  const cutoffMs = opts.scratchStaleDays * 86400 * 1000
  const now = Date.now()
  const namePattern = /^(cargo-target(-.*)?|rust-target(-.*)?|wt-target)$/

  const scan = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue
      const full = path.join(dir, ent.name)
      if (namePattern.test(ent.name)) {
        if (isProtectedByPrefix(full, opts.protect)) {
          skipped.push({ path: full, reason: 'protected-prefix' })
          continue
        }
        if (isProcessUsingPath(psOut, full)) {
          skipped.push({ path: full, reason: 'active-process' })
          continue
        }
        const info = inspectSubtree(full)
        if (now - info.newestMtimeMs <= cutoffMs) {
          skipped.push({ path: full, reason: 'recent-scratch-target' })
          continue
        }
        if (!opts.dryRun) fs.rmSync(full, { recursive: true, force: true })
        removed.push({ path: full, bytes: info.bytes, reason: `stale-scratch-target(>${opts.scratchStaleDays}d)` })
      } else {
        scan(full, depth + 1)
      }
    }
  }

  for (const root of opts.scratchRoots) scan(root, 1)
  return { removed, skipped }
}

function compactGitStorage(opts) {
  const result = {
    worktreePrune: false,
    lfsPruneOutput: null,
    gcPrune: opts.gcPrune,
    gcRan: false,
    objectsSummary: null,
  }

  const commonDir = git(opts.repo, ['rev-parse', '--git-common-dir'], { allowFail: true })
  const absCommon = commonDir ? path.resolve(opts.repo, commonDir) : path.join(opts.repo, '.git')
  const lfsDir = path.join(absCommon, 'lfs', 'objects')

  if (!opts.dryRun) {
    git(opts.repo, ['worktree', 'prune'], { allowFail: true })
    result.worktreePrune = true
  }

  if (fs.existsSync(lfsDir)) {
    const lfsArgs = opts.dryRun ? ['lfs', 'prune', '--dry-run'] : ['lfs', 'prune']
    result.lfsPruneOutput = git(opts.repo, lfsArgs, { allowFail: true, timeout: 120000 })
  }

  if (opts.dryRun) {
    result.objectsSummary = git(opts.repo, ['count-objects', '-vH'], { allowFail: true })
  } else {
    git(opts.repo, ['gc', `--prune=${opts.gcPrune}`], { allowFail: true, timeout: 300000 })
    result.gcRan = true
    result.objectsSummary = git(opts.repo, ['count-objects', '-vH'], { allowFail: true })
  }

  return result
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const availBeforeKb = getDiskAvailKb(opts.repo)
  const psOut = activeProcessList()
  const manifestProtected = loadManifestProtectedPaths(opts.repo)

  const report = {
    repo: opts.repo,
    dryRun: opts.dryRun,
    dateFilter: resolveDateFilter(opts.date),
    protectCodex: opts.protectCodex,
    backupDirty: opts.backupDirty,
    archiveUnmerged: opts.archiveUnmerged,
    scopes: [...opts.scopes],
    diskAvailBeforeKb: availBeforeKb,
    branches: null,
    artifacts: null,
    buildCache: null,
    scratch: null,
    git: null,
    diskAvailAfterKb: null,
  }

  if (opts.scopes.has('branches')) {
    report.branches = pruneBranchesAndWorktrees(opts, psOut, manifestProtected)
  }
  if (opts.scopes.has('artifacts')) {
    report.artifacts = pruneLocalArtifacts(opts, psOut)
  }
  if (opts.scopes.has('build-cache')) {
    report.buildCache = pruneBuildCaches(opts, psOut)
  }
  if (opts.scopes.has('scratch') && opts.scratchRoots.length > 0) {
    report.scratch = pruneScratchTargets(opts, psOut)
  }
  if (opts.scopes.has('git')) {
    report.git = compactGitStorage(opts)
  }

  report.diskAvailAfterKb = getDiskAvailKb(opts.repo)

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  const tag = opts.dryRun ? '[DRY-RUN] ' : ''
  console.log(`${tag}Repo Storage Shrink Summary (${opts.repo})`)
  if (report.dateFilter) console.log(`  Date filter: ${report.dateFilter}`)
  console.log(`  Codex worktrees/branches: ${opts.protectCodex ? 'protected' : 'included (safe fail-closed)'}`)

  if (report.branches) {
    const wtBytes = report.branches.removedWorktrees.reduce((a, b) => a + b.bytes, 0)
    console.log(
      `  Worktrees (base=${report.branches.baseBranch}): ${report.branches.removedWorktrees.length} removed (${formatGiB(wtBytes)}), ${report.branches.skippedWorktrees.length} skipped`
    )
    for (const w of report.branches.removedWorktrees) {
      const notes = [
        w.backupDir ? `backup=${w.backupDir}` : null,
        w.archivedTo ? `archived=${w.archivedTo}` : null,
      ]
        .filter(Boolean)
        .join(', ')
      console.log(`    - WT ${w.branch || '(detached)'} -> ${w.path} (${formatMiB(w.bytes)})${notes ? ` [${notes}]` : ''}`)
    }
    console.log(
      `  Local branches: ${report.branches.deletedBranches.length} deleted, ${report.branches.skippedBranches.length} kept`
    )
    for (const b of report.branches.deletedBranches) {
      console.log(`    - BR ${b.branch}${b.archivedTo ? ` (archived -> ${b.archivedTo})` : ''}`)
    }
  }

  if (report.artifacts) {
    const bytes = report.artifacts.removed.reduce((a, b) => a + b.bytes, 0)
    console.log(
      `  Compiled artifacts: ${report.artifacts.removed.length} items (${formatGiB(bytes)}), ${report.artifacts.skipped.length} skipped`
    )
    for (const item of report.artifacts.removed) {
      console.log(`    - [${item.reason}] ${item.path} (${formatMiB(item.bytes)})`)
    }
  }

  if (report.buildCache) {
    const bytes = report.buildCache.removed.reduce((a, b) => a + b.bytes, 0)
    console.log(`  Build caches: ${report.buildCache.removed.length} entries (${formatGiB(bytes)})`)
    for (const item of report.buildCache.removed) {
      console.log(`    - [${item.reason}] ${item.path} (${formatGiB(item.bytes)})`)
    }
  }

  if (report.scratch) {
    const bytes = report.scratch.removed.reduce((a, b) => a + b.bytes, 0)
    console.log(`  Scratch targets: ${report.scratch.removed.length} dirs (${formatGiB(bytes)})`)
    for (const item of report.scratch.removed) {
      console.log(`    - [${item.reason}] ${item.path} (${formatGiB(item.bytes)})`)
    }
  }

  if (report.git) {
    console.log(`  Git compaction:`)
    if (report.git.lfsPruneOutput) {
      const lastLine = report.git.lfsPruneOutput.split('\n').filter(Boolean).pop()
      console.log(`    - LFS prune: ${lastLine}`)
    }
    console.log(`    - git gc --prune=${report.git.gcPrune}: ${report.git.gcRan ? 'completed' : 'preview only'}`)
  }

  if (report.diskAvailBeforeKb !== null && report.diskAvailAfterKb !== null) {
    const deltaKb = report.diskAvailAfterKb - report.diskAvailBeforeKb
    console.log(
      `  Physical disk avail: ${(report.diskAvailBeforeKb / 1048576).toFixed(2)} GiB -> ${(report.diskAvailAfterKb / 1048576).toFixed(2)} GiB (delta: ${deltaKb >= 0 ? '+' : ''}${(deltaKb / 1048576).toFixed(2)} GiB)`
    )
  }
}

try {
  main()
} catch (err) {
  console.error(`ERROR: ${err.message}`)
  process.exit(1)
}
