import { rmSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export async function ownedMkdtemp(prefixPath) {
  const owned = await mkdtemp(prefixPath)
  let cleaned = false
  const removeSync = () => {
    if (cleaned) return
    cleaned = true
    try {
      rmSync(owned, { recursive: true, force: true })
    } catch {}
  }
  process.once('exit', removeSync)
  return owned
}

export async function createDisposableOutput(
  prefix,
  explicitOutput = process.env.DESIGN_TEST_OUTPUT,
) {
  if (explicitOutput) {
    const retained = resolve(explicitOutput)
    await mkdir(retained, { recursive: true })
    return { path: retained, retained: true, remove: async () => {} }
  }
  const owned = await mkdtemp(join(tmpdir(), prefix))
  let cleaned = false
  const removeSync = () => {
    if (cleaned) return
    cleaned = true
    try {
      rmSync(owned, { recursive: true, force: true })
    } catch {}
  }
  process.once('exit', removeSync)
  return {
    path: owned,
    retained: false,
    remove: async () => {
      if (cleaned) return
      cleaned = true
      process.off('exit', removeSync)
      await rm(owned, { recursive: true, force: true })
    },
  }
}

export async function disposableOutputPath(
  prefix,
  explicitOutput = process.env.DESIGN_TEST_OUTPUT,
) {
  const handle = await createDisposableOutput(prefix, explicitOutput)
  return handle.path
}
