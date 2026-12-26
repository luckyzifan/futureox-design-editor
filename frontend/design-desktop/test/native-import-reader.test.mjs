import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { registerHostFilePicker } from '../src/host-file-picker.mjs'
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

test('directory picks admit extensionless files only when allowed and still omit hidden files', async t => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'fx-directory-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const name of ['LICENSE', 'Makefile', 'index.ts', '.private']) await writeFile(path.join(dir, name), name)
  const reader = createNativeImportReader({ app: { getPath: () => undefined }, workspaceRoots: {}, profileRoots: () => [] })
  const handlers = new Map()
  registerHostFilePicker({
    register: (name, handler) => handlers.set(name, handler),
    fileDialog: { showOpenDialog: async () => ({ filePaths: [dir] }) },
    getWindow: () => ({}), getLocale: () => 'en', getText: () => ({}), record: value => value,
    admitPickedFilePath: reader.admitPickedFilePath,
  })
  const pick = async filters => (await handlers.get('pick-files')({ directory: true, filters })).files.map(file => file.relativePath).sort()
  assert.deepEqual(await pick(), ['LICENSE', 'Makefile', 'index.ts'])
  assert.deepEqual(await pick([{ name: 'TypeScript', extensions: ['ts'] }]), ['index.ts'])
  await assert.rejects(reader.admitPickedFilePath(path.join(dir, 'LICENSE'), new Set(['.fig'])), { code: 'UNSUPPORTED_FORMAT' })
})

test('oversize raster messages reflect the configured import limit', async t => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'fx-size-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const limit = 2 * 1024 * 1024
  const reader = createNativeImportReader({ app: { getPath: () => undefined }, workspaceRoots: {}, profileRoots: () => [],
    IMPORT_IMAGE_EXTENSIONS: new Set(['.png']), RASTER_IMPORT_BYTE_LIMIT: limit })
  const file = path.join(dir, 'large.png')
  await writeFile(file, Buffer.alloc(limit + 1))
  await assert.rejects(reader.readNativeImport(file), { code: 'IMAGE_TOO_LARGE', message: /2 MB/ })
})
