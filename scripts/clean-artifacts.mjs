import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_ARTIFACT_PATHS = [
  'test-results',
  'playwright-report',
  'frontend/design-client/test-results',
  'frontend/design-client/playwright-report',
  'frontend/design-client/dist',
  'frontend/design-desktop/dist',
  'frontend/design-desktop/release',
  'frontend/design-desktop/test-results',
]

export const GENERATED_KERNEL_PATHS = [
  'frontend/design-client/public/kernel',
  'frontend/design-client/src/generated',
]

export async function cleanRepositoryArtifacts(
  repoRoot,
  { kernel = false, cargo = false, dryRun = false } = {},
) {
  const root = path.resolve(repoRoot)
  const targets = [
    ...DEFAULT_ARTIFACT_PATHS,
    ...(kernel ? GENERATED_KERNEL_PATHS : []),
  ]
  const removed = []
  for (const relative of targets) {
    const full = path.join(root, relative)
    const entry = await lstat(full).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!entry) continue
    removed.push(relative)
    if (!dryRun) {
      await rm(full, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  let cargoCleaned = false
  const cargoManifest = path.join(root, 'design-studio/Cargo.toml')
  if (cargo && existsSync(cargoManifest)) {
    cargoCleaned = true
    if (!dryRun) {
      const result = spawnSync(
        'cargo',
        ['clean', '--manifest-path', cargoManifest],
        { cwd: root, stdio: 'inherit', shell: false },
      )
      if (result.error) throw result.error
      if (result.status !== 0) {
        throw new Error(`cargo clean failed (${result.status ?? result.signal})`)
      }
    }
  }
  return { root, dryRun, removed, cargoCleaned }
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  const args = process.argv.slice(2)
  for (const arg of args) {
    if (!['--all', '--kernel', '--cargo', '--dry-run', '--help'].includes(arg)) {
      throw new Error(`Unknown clean-artifacts option: ${arg}`)
    }
  }
  if (args.includes('--help')) {
    console.log(
      'Usage: node scripts/clean-artifacts.mjs [--kernel] [--cargo] [--all] [--dry-run]',
    )
    process.exit(0)
  }
  const all = args.includes('--all')
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const summary = await cleanRepositoryArtifacts(repoRoot, {
    kernel: all || args.includes('--kernel'),
    cargo: all || args.includes('--cargo'),
    dryRun: args.includes('--dry-run'),
  })
  console.log(JSON.stringify(summary))
}
