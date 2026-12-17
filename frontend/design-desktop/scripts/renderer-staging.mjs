import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { RENDERER_DOCUMENTS, isExcludedRendererPath } from './package-source.mjs'

export const REQUIRED_RENDERER_ASSETS = Object.freeze([
  ...RENDERER_DOCUMENTS,
  'branding/futureox-desgin.svg',
  'branding/favicon.ico',
  'branding/apple-touch-icon.png',
  'fonts/NotoSansSC.ttf',
  'kernel/design_kernel_bg.wasm',
])

async function assertRegularRendererTree(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link in built renderer output: ${relative}`)
    }
    if (isExcludedRendererPath(relative)) {
      throw new Error(`Forbidden verification or excluded file in built renderer output: ${relative}`)
    }
    if (entry.isDirectory()) {
      await assertRegularRendererTree(path.join(directory, entry.name), relative)
    } else if (!entry.isFile()) {
      throw new Error(`Unexpected non-regular built renderer entry: ${relative}`)
    }
  }
}

export async function assertCompleteRendererOutput(rendererDir) {
  const rootInfo = await lstat(rendererDir).catch(() => null)
  if (!rootInfo || !rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error(`Incomplete renderer output: expected a regular directory at ${rendererDir}`)
  }
  await assertRegularRendererTree(rendererDir)
  for (const relative of REQUIRED_RENDERER_ASSETS) {
    const parts = relative.split('/')
    let current = rendererDir
    for (const dirPart of parts.slice(0, -1)) {
      current = path.join(current, dirPart)
      const dirInfo = await lstat(current).catch(() => null)
      if (!dirInfo || !dirInfo.isDirectory() || dirInfo.isSymbolicLink()) {
        throw new Error(`Incomplete renderer output: missing or non-regular directory for ${relative}`)
      }
    }
    const target = path.join(rendererDir, ...parts)
    const info = await lstat(target).catch(() => null)
    if (!info || !info.isFile() || info.isSymbolicLink() || info.size <= 0) {
      throw new Error(`Incomplete renderer output: missing or empty regular file ${relative}`)
    }
  }
}

// Build into a sibling staging directory and atomically swap into outputDir/renderer
// only after verifying index.html, prototype.html, branding, NotoSansSC.ttf, and
// design_kernel_bg.wasm are all present as non-empty regular files. Prevents live
// or interrupted builds from exposing index.html while kernel/font assets return 404.
async function pruneDeadStagingDirs(resolvedOutput) {
  const entries = await readdir(resolvedOutput, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const match = /^\.renderer-(?:staging|previous)-(\d+)-/.exec(entry.name)
    if (!match) continue
    const ownerPid = Number(match[1])
    if (!Number.isInteger(ownerPid) || ownerPid === process.pid) continue
    let alive = false
    try { process.kill(ownerPid, 0); alive = true } catch (err) { alive = err?.code === 'EPERM' }
    if (!alive) {
      await rm(path.join(resolvedOutput, entry.name), { recursive: true, force: true }).catch(() => {})
    }
  }
}

export async function stageRendererBuild(outputDir, buildIntoStaging) {
  const resolvedOutput = path.resolve(outputDir)
  await mkdir(resolvedOutput, { recursive: true })
  await pruneDeadStagingDirs(resolvedOutput)
  const token = `${process.pid}-${randomUUID().slice(0, 8)}`
  const stagingDir = path.join(resolvedOutput, `.renderer-staging-${token}`)
  const targetDir = path.join(resolvedOutput, 'renderer')
  const backupDir = path.join(resolvedOutput, `.renderer-previous-${token}`)
  await rm(stagingDir, { recursive: true, force: true })
  try {
    await buildIntoStaging(stagingDir)
    await assertCompleteRendererOutput(stagingDir)
    const hadPrevious = Boolean(await lstat(targetDir).catch(() => null))
    if (hadPrevious) {
      await rename(targetDir, backupDir)
      try {
        await rename(stagingDir, targetDir)
      } catch (error) {
        await rename(backupDir, targetDir).catch(() => {})
        throw error
      }
      await rm(backupDir, { recursive: true, force: true })
    } else {
      await rename(stagingDir, targetDir)
    }
    return targetDir
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {})
  }
}

// A fast rejection must not tear down the staging directory while Vite
// still owns it. Join both children before publishing or cleaning up.
export function stageCheckedRenderer(outputDir, checkTypes, bundle) {
  return stageRendererBuild(outputDir, async directory => {
    const results = await Promise.allSettled([
      Promise.resolve().then(checkTypes),
      Promise.resolve().then(() => bundle(directory)),
    ])
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
  })
}
