import { spawnSync } from 'node:child_process'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainScript } from './lib/invoked.mjs'

export const DEFAULT_ARTIFACT_PATHS = Object.freeze([
  'test-results',
  'playwright-report',
  'frontend/design-client/test-results',
  'frontend/design-client/playwright-report',
  'frontend/design-client/dist',
  'frontend/design-desktop/dist',
  'frontend/design-desktop/release',
  'frontend/design-desktop/test-results',
])

export const GENERATED_KERNEL_PATHS = Object.freeze([
  'frontend/design-client/public/kernel',
  'frontend/design-client/src/generated',
])

const ALLOWED_CLI_FLAGS = new Set(['--all', '--kernel', '--cargo', '--incremental', '--dry-run', '--help'])

function isStrictSubpath(base, target) {
  const rel = path.relative(base, target)
  return Boolean(rel) && rel !== '.' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

/**
 * Resolve `relativeTarget` strictly inside `repoRoot`, rejecting absolute paths,
 * parent traversal, null bytes, and symbolic links anywhere along the path so
 * cleanup can never touch files outside the repository root.
 */
export async function resolveContainedArtifactPath(repoRoot, relativeTarget) {
  if (typeof relativeTarget !== 'string' || !relativeTarget.trim() || relativeTarget.includes('\0')) {
    throw new Error(`Invalid artifact path: ${String(relativeTarget)}`)
  }
  const normalized = relativeTarget.replaceAll('\\', '/')
  if (path.isAbsolute(relativeTarget) || path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Artifact path must stay relative to repo root: ${relativeTarget}`)
  }
  const segments = normalized.split('/').filter(Boolean)
  if (!segments.length || segments.some(segment => segment === '.' || segment === '..')) {
    throw new Error(`Artifact path must not traverse directories: ${relativeTarget}`)
  }
  const root = path.resolve(repoRoot)
  const realRoot = await realpath(root)
  const full = path.resolve(root, ...segments)
  if (!isStrictSubpath(root, full)) {
    throw new Error(`Artifact path escapes repository root: ${relativeTarget}`)
  }

  let current = root
  for (const segment of segments) {
    current = path.join(current, segment)
    const entry = await lstat(current).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!entry) return { full, exists: false }
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to follow or remove symbolic link inside artifact path: ${relativeTarget}`)
    }
    const realCurrent = await realpath(current)
    if (!isStrictSubpath(realRoot, realCurrent)) {
      throw new Error(`Resolved artifact path escapes repository root: ${relativeTarget}`)
    }
  }
  return { full, exists: true }
}

export async function discoverCargoIncrementalTargets(repoRoot) {
  const root = await resolveContainedArtifactPath(repoRoot, 'design-studio/target')
  if (!root.exists) return []
  const found = new Set()
  const addIfPresent = async relative => {
    const resolved = await resolveContainedArtifactPath(repoRoot, relative)
    if (!resolved.exists) return false
    found.add(relative)
    return true
  }
  for (const child of await readdir(root.full, { withFileTypes: true })) {
    if (!child.isDirectory()) continue
    const base = `design-studio/target/${child.name}`
    if (await addIfPresent(`${base}/incremental`)) continue
    const nested = await readdir(path.join(root.full, child.name), { withFileTypes: true }).catch(() => [])
    for (const profile of nested) {
      if (!profile.isDirectory()) continue
      await addIfPresent(`${base}/${profile.name}/incremental`)
    }
  }
  return [...found].sort()
}

export async function cleanRepositoryArtifacts(
  repoRoot,
  { kernel = false, cargo = false, incremental = false, dryRun = false } = {},
) {
  const root = path.resolve(repoRoot)
  const rootInfo = await lstat(root).catch((error) => {
    if (error.code === 'ENOENT') throw new Error(`Repository root does not exist: ${root}`)
    throw error
  })
  if (!rootInfo.isDirectory()) {
    throw new Error(`Repository root must be a directory: ${root}`)
  }

  const targets = [
    ...DEFAULT_ARTIFACT_PATHS,
    ...(kernel ? GENERATED_KERNEL_PATHS : []),
    ...(incremental ? await discoverCargoIncrementalTargets(root) : []),
  ]
  const removed = []
  for (const relative of targets) {
    const resolved = await resolveContainedArtifactPath(root, relative)
    if (!resolved.exists) continue
    removed.push(relative)
    if (!dryRun) {
      await rm(resolved.full, { recursive: true, force: true, maxRetries: 3 })
    }
  }

  let cargoCleaned = false
  if (cargo) {
    const manifest = await resolveContainedArtifactPath(root, 'design-studio/Cargo.toml')
    if (manifest.exists) {
      cargoCleaned = true
      if (!dryRun) {
        const result = spawnSync(
          'cargo',
          ['clean', '--manifest-path', manifest.full],
          { cwd: root, stdio: 'inherit', shell: false },
        )
        if (result.error) throw result.error
        if (result.status !== 0) {
          throw new Error(`cargo clean failed (${result.status ?? result.signal})`)
        }
      }
    }
  }
  return { root, dryRun, removed, cargoCleaned }
}

if (isMainScript(import.meta.url)) {
  const args = process.argv.slice(2)
  for (const arg of args) {
    if (!ALLOWED_CLI_FLAGS.has(arg)) {
      throw new Error(`Unknown clean-artifacts option: ${arg}`)
    }
  }
  if (args.includes('--help')) {
    console.log(
      'Usage: node scripts/clean-artifacts.mjs [--kernel] [--cargo] [--incremental] [--all] [--dry-run]',
    )
    process.exit(0)
  }
  const all = args.includes('--all')
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const summary = await cleanRepositoryArtifacts(repoRoot, {
    kernel: all || args.includes('--kernel'),
    cargo: all || args.includes('--cargo'),
    incremental: all || args.includes('--incremental'),
    dryRun: args.includes('--dry-run'),
  })
  console.log(JSON.stringify(summary))
}
