import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

// A packaged GUI journey owns four private directories: the Electron profile,
// exported artifacts, sidecar verification state, and their common root. The
// root is removed in the caller's `finally` unless an operator explicitly asks
// to retain the evidence. Keeping the ownership token prevents a replaced or
// repointed path from deleting an unrelated directory.
export async function createJourneyScratch(outputDir, { retainArtifacts = false } = {}) {
  const parent = path.resolve(outputDir)
  await mkdir(parent, { recursive: true })
  const root = await realpath(await mkdtemp(path.join(parent, 'full-gui-journey-')))
  const identity = await lstat(root)
  const profile = path.join(root, 'profile')
  const exports = path.join(root, 'exports')
  const sidecar = path.join(root, 'sidecar-verify')
  const assertOwned = async () => {
    const current = await lstat(root).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!current) return false
    if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino) {
      throw new Error('GUI journey scratch directory was replaced')
    }
    return true
  }
  try {
    await mkdir(profile, { recursive: true, mode: 0o700 })
    await mkdir(exports, { recursive: true, mode: 0o700 })
    await mkdir(sidecar, { recursive: true, mode: 0o700 })
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
  return {
    root,
    profile,
    exports,
    sidecar,
    retainArtifacts,
    assertOwned,
    // Returns true when the owned root was removed, false when it was retained.
    async remove() {
      if (!(await assertOwned())) return false
      if (retainArtifacts) return false
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
      return true
    },
  }
}