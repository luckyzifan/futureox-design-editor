import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createJourneyScratch } from '../scripts/lib/journey-scratch.mjs'

async function exists(target) {
  return lstat(target).then(() => true, () => false)
}

test('a packaged GUI journey owns and removes its profile, exports, and sidecar directories', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'fx-journey-scratch-'))
  try {
    const scratch = await createJourneyScratch(parent)
    for (const directory of [scratch.profile, scratch.exports, scratch.sidecar]) {
      const info = await lstat(directory)
      assert.equal(info.isDirectory(), true)
    }
    assert.equal(await scratch.assertOwned(), true)
    assert.equal(await scratch.remove(), true)
    assert.equal(await exists(scratch.root), false)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test('retention is explicit and never deletes the owned root by default', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'fx-journey-retain-'))
  try {
    const scratch = await createJourneyScratch(parent, { retainArtifacts: true })
    assert.equal(scratch.retainArtifacts, true)
    assert.equal(await scratch.remove(), false)
    assert.equal(await scratch.assertOwned(), true)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test('a replaced journey root fails closed instead of deleting an unrelated directory', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'fx-journey-replaced-'))
  try {
    const scratch = await createJourneyScratch(parent)
    const displaced = `${scratch.root}-displaced`
    await rename(scratch.root, displaced)
    await mkdir(scratch.root)
    await assert.rejects(() => scratch.remove(), /scratch directory was replaced/)
    await rm(displaced, { recursive: true, force: true })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})