import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { revealWorkspaceLibrary } from '../src/workspace-reveal.mjs'

test('reveal shows the workspace database and returns no path', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-reveal-'))
  const database = path.join(root, 'workspace-v1.sqlite3')
  await writeFile(database, 'sqlite')
  const shown = []
  const result = revealWorkspaceLibrary({ showItemInFolder: value => shown.push(value) }, database)
  assert.deepEqual(result, { status: 'ok' })
  assert.deepEqual(shown, [database])
  assert.equal(JSON.stringify(result).includes(database), false)
  assert.equal(JSON.stringify(result).includes(root), false)
  const missing = revealWorkspaceLibrary({ showItemInFolder: () => { throw new Error('should not run') } }, path.join(root, 'absent.sqlite3'))
  assert.equal(missing.status, 'error')
  assert.equal(JSON.stringify(missing).includes(root), false)
  assert.deepEqual(revealWorkspaceLibrary({ showItemInFolder() {} }, 'relative.sqlite3').status, 'error')
  await rm(root, { recursive: true, force: true })
})
