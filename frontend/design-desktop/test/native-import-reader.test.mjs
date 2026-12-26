import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createNativeImportReader } from '../src/native-import-reader.mjs'
import { createSketchDebugSourceMapBudget } from '../src/sketch-debug-sourcemap.mjs'

test('native imports reject ancestry beyond the inspection limit', async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fx-import-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const nested = path.join(root, 'a/'.repeat(129))
  await mkdir(nested, { recursive: true })
  const reader = createNativeImportReader({
    app: { getPath: () => undefined }, workspaceRoots: {}, profileRoots: () => [],
  })
  const extensions = new Set(['.fig'])
  const file = path.join(nested, 'test.fig')
  const short = path.join(root, 'test.fig')
  await writeFile(file, 'fixture')
  await writeFile(short, 'fixture')
  await assert.rejects(reader.admitPickedFilePath(file, extensions), { code: 'INVALID_PATH' })
  assert.equal(await reader.admitPickedFilePath(short, extensions), short)
})

test('invalid Sketch debug map inputs never consume the valid resource budget', () => {
  const budget = createSketchDebugSourceMapBudget()
  const bytes = mappings => Buffer.from(JSON.stringify({ version: 3, sources: ['main.js'], mappings }))
  for (const invalid of [null, undefined, {}, bytes('AAAA=')]) {
    assert.equal(budget.tryExclude('main.js.map', invalid), false)
  }
  assert.equal(budget.tryExclude('main.js.map', bytes('AAAA')), true)
})
