import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  PLUGIN_SCRIPT_BYTES,
  PLUGIN_SOURCE_BYTES,
  PLUGIN_SOURCE_CACHE_BYTES,
  PLUGIN_SOURCE_CACHE_ENTRIES,
  bundlePluginSource,
  compilePluginTypeScript,
  validatePluginJavaScript,
} from '../src/plugin-source.mjs'
import { createPluginDirectoryHost } from '../src/plugin-package.mjs'

function settle(promise) {
  return promise.then(value => ({ value }), error => ({ error }))
}

function storedZip(files) {
  const entries = Object.entries(files)
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, text] of entries) {
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.from(text, 'utf8')
    const checksum = crc32(data)
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(checksum >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(checksum >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    nameBytes.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const centralDirectory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirectory.length >>> 0, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, centralDirectory, eocd])
}

test('plugin JavaScript fallback validation keeps classic scripts and rejects modules or malformed syntax', async () => {
  const script = 'figma.closePlugin("plain source")'
  assert.equal(await validatePluginJavaScript(script), script)
  for (const invalid of [
    "import { run } from './helper.js'; run()",
    "export const value = 1",
    'function broken( {',
  ]) {
    await assert.rejects(validatePluginJavaScript(invalid), error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED')
  }
  assert.equal(await validatePluginJavaScript(' '.repeat(PLUGIN_SOURCE_BYTES + 1)), ' '.repeat(PLUGIN_SOURCE_BYTES + 1))
  await assert.rejects(validatePluginJavaScript(' '.repeat(PLUGIN_SCRIPT_BYTES + 1)), error => error.code === 'PLUGIN_SOURCE_LIMIT')
})

test('plugin source bundler resolves bounded relative modules and rejects unsafe or missing imports', async () => {
  const script = await bundlePluginSource({
    entry: 'src/plugin.ts',
    files: {
      'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
      'src/plugin.ts': "import { label } from './colors'; import { isArray } from 'util'; import { tag } from '@/tag'; figma.closePlugin(isArray([label]) ? label + tag : 'bad')",
      'src/colors.ts': "export interface Palette { name: string }\nexport const label: string = 'Dominant Color';",
      'src/tag.ts': "export const tag = '!';",
    },
    maxBytes: 1024 * 1024,
  })
  assert.match(script, /Dominant Color/)
  assert.doesNotMatch(script, /\bimport\s+.*from\s+['"]/)
  assert.doesNotThrow(() => new Script(script))
  await assert.rejects(
    () => bundlePluginSource({
      entry: 'src/plugin.ts',
      files: { 'src/plugin.ts': "import { label } from './missing'; label" },
      maxBytes: 1024 * 1024,
    }),
    error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && error.reason === 'unresolved' && /built JavaScript bundle/.test(error.message),
  )
  await assert.rejects(
    () => bundlePluginSource({
      entry: 'src/plugin.ts',
      files: { 'src/plugin.ts': "import { secret } from '../../outside'; secret" },
      maxBytes: 1024 * 1024,
    }),
    error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && error.reason === 'path',
  )
  await assert.rejects(
    () => bundlePluginSource({
      entry: 'src/plugin.ts',
      files: { 'src/plugin.ts': 'function broken( {' },
      maxBytes: 1024 * 1024,
    }),
    error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && error.reason === 'syntax',
  )
  await assert.rejects(
    () => bundlePluginSource({
      entry: 'src/plugin.ts',
      files: { 'src/plugin.ts': "import { a } from './a'; figma.closePlugin(a)", 'src/a.ts': 'export const a = 1' },
      maxBytes: 16,
    }),
    error => error.code === 'PLUGIN_SOURCE_LIMIT',
  )
})

test('plugin TypeScript compilation caches successful scripts and hits without spawning a worker', async () => {
  const source = "const cacheHitMarker: string = 'cache-hit-marker'; figma.closePlugin(cacheHitMarker)"
  const first = await compilePluginTypeScript(source)
  assert.equal(typeof first, 'string')
  assert.match(first, /cache-hit-marker/)
  assert.doesNotMatch(first, /: string/)

  const second = await compilePluginTypeScript(source)
  assert.equal(second, first)
  assert.equal(typeof second, 'string')

  // While one uncached compile owns the worker slot, a cached source still
  // resolves immediately while a different uncached source is rejected BUSY.
  const inflight = compilePluginTypeScript("const inflightMarker: number = 1; figma.closePlugin(String(inflightMarker))")
  const hitPromise = compilePluginTypeScript(source)
  const missPromise = settle(compilePluginTypeScript("const busyMarker: number = 2; figma.closePlugin(String(busyMarker))"))
  assert.equal(await hitPromise, first)
  assert.equal((await missPromise).error?.code, 'BUSY')
  assert.match(await inflight, /inflightMarker/)
})

test('plugin TypeScript compile errors are not cached and do not disturb cached successes', async () => {
  const invalidSource = "import { run } from './helper-error-cache.js'; run('error-cache-marker')"
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(compilePluginTypeScript(invalidSource), error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED')
  }

  const validSource = "const validAfterError: string = 'valid-after-error-marker'; figma.closePlugin(validAfterError)"
  const script = await compilePluginTypeScript(validSource)
  assert.match(script, /valid-after-error-marker/)

  const inflightError = settle(compilePluginTypeScript(invalidSource))
  const hitPromise = compilePluginTypeScript(validSource)
  const missPromise = settle(compilePluginTypeScript(validSource + ' '))
  assert.equal(await hitPromise, script)
  assert.equal((await missPromise).error?.code, 'BUSY')
  assert.equal((await inflightError).error?.code, 'PLUGIN_SOURCE_UNSUPPORTED')

  const next = await compilePluginTypeScript("const nextAfterError: number = 3; figma.closePlugin(String(nextAfterError))")
  assert.match(next, /nextAfterError/)
})

test('plugin TypeScript rejects oversized sources without caching them', async () => {
  const oversized = ' '.repeat(PLUGIN_SOURCE_BYTES + 1)
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(compilePluginTypeScript(oversized), error => error.code === 'PLUGIN_SOURCE_LIMIT')
  }
  const multibyte = '你'.repeat(Math.floor(PLUGIN_SOURCE_BYTES / 3) + 1)
  assert.ok(multibyte.length < PLUGIN_SOURCE_BYTES)
  assert.ok(Buffer.byteLength(multibyte, 'utf8') > PLUGIN_SOURCE_BYTES)
  await assert.rejects(compilePluginTypeScript(multibyte), error => error.code === 'PLUGIN_SOURCE_LIMIT')
})

test('plugin TypeScript cache evicts the least recently used entry at its entry bound', async () => {
  const entries = PLUGIN_SOURCE_CACHE_ENTRIES
  const sources = Array.from({ length: entries + 1 }, (_, index) =>
    `const entryBoundValue${index}: number = ${index}; figma.closePlugin('entry-bound-${index}-' + entryBoundValue${index})`)
  const scripts = []
  for (let index = 0; index < entries; index++) scripts.push(await compilePluginTypeScript(sources[index]))

  // Touch the oldest entry, then insert one more: the second entry becomes the
  // least recently used and is evicted.
  assert.equal(await compilePluginTypeScript(sources[0]), scripts[0])
  scripts.push(await compilePluginTypeScript(sources[entries]))

  const inflight = compilePluginTypeScript("const entryBoundInflight: number = 4; figma.closePlugin(String(entryBoundInflight))")
  const hitPromise = compilePluginTypeScript(sources[0])
  const missPromise = settle(compilePluginTypeScript(sources[1]))
  assert.equal(await hitPromise, scripts[0])
  assert.equal((await missPromise).error?.code, 'BUSY')
  assert.match(await inflight, /entryBoundInflight/)
})

test('plugin TypeScript cache evicts entries to stay within its byte budget', async () => {
  const payload = 'a'.repeat(90 * 1024)
  const largeSource = index =>
    `const largePayload${index}: string = "${payload}"; figma.closePlugin('large-budget-${index}-' + largePayload${index}.length)`
  const sources = [largeSource(0), largeSource(1), largeSource(2)]
  const scripts = []
  for (const source of sources) scripts.push(await compilePluginTypeScript(source))
  const entryBytes = Buffer.byteLength(sources[0], 'utf8') + Buffer.byteLength(scripts[0], 'utf8')
  assert.ok(entryBytes > PLUGIN_SOURCE_CACHE_BYTES / 3, 'fixture entry must not allow three cached entries')
  assert.ok(entryBytes * 2 <= PLUGIN_SOURCE_CACHE_BYTES, 'fixture entry must allow two cached entries')

  // The third insertion exceeds the byte budget and evicts the oldest entry,
  // while the two most recent entries remain cached.
  const inflight = compilePluginTypeScript("const byteBudgetInflight: number = 5; figma.closePlugin(String(byteBudgetInflight))")
  const newestHit = compilePluginTypeScript(sources[2])
  const middleHit = compilePluginTypeScript(sources[1])
  const oldestMiss = settle(compilePluginTypeScript(sources[0]))
  assert.equal(await newestHit, scripts[2])
  assert.equal(await middleHit, scripts[1])
  assert.equal((await oldestMiss).error?.code, 'BUSY')
  assert.match(await inflight, /byteBudgetInflight/)
})

test('plugin package repeated TypeScript reads reuse the cache and recompile changed sources', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-source-cache-'))
  const host = createPluginDirectoryHost()
  try {
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
      name: 'Cached typed plugin', id: 'cached.typed.plugin', api: '1.0.0', main: 'code.js',
    }))
    const firstSource = "const packageCacheLabel: string = 'package-cache-v1'; figma.closePlugin(packageCacheLabel)"
    const secondSource = "const packageCacheLabel: string = 'package-cache-v2'; figma.closePlugin(packageCacheLabel)"
    await writeFile(path.join(root, 'code.ts'), firstSource)
    const opened = await host.take(root)
    const readScript = async () => (await host.read(opened.grant, ['code.js'])).files['code.js']

    const first = await readScript()
    assert.match(first, /package-cache-v1/)
    assert.equal(await readScript(), first)

    await writeFile(path.join(root, 'code.ts'), secondSource)
    const changed = await readScript()
    assert.match(changed, /package-cache-v2/)
    assert.notEqual(changed, first)

    await writeFile(path.join(root, 'code.ts'), firstSource)
    assert.equal(await readScript(), first)
  } finally {
    host.clear()
    await rm(root, { recursive: true, force: true })
  }
})

test('plugin package archive reads hit the compiled-source cache without another worker', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-source-archive-cache-'))
  const host = createPluginDirectoryHost()
  try {
    const archivePath = path.join(root, 'typed.zip')
    const source = "const archiveCacheLabel: string = 'archive-cache-marker'; figma.closePlugin(archiveCacheLabel)"
    await writeFile(archivePath, storedZip({
      'manifest.json': JSON.stringify({ name: 'Archive cache', id: 'archive.cache.plugin', api: '1.0.0', main: 'code.js' }),
      'code.ts': source,
    }))
    const opened = await host.takeArchive(archivePath)
    const first = (await host.read(opened.grant, ['code.js'])).files['code.js']
    assert.match(first, /archive-cache-marker/)

    const inflight = compilePluginTypeScript("const archiveInflight: number = 6; figma.closePlugin(String(archiveInflight))")
    const hitPromise = host.read(opened.grant, ['code.js'])
    assert.equal((await hitPromise).files['code.js'], first)
    assert.match(await inflight, /archiveInflight/)
  } finally {
    host.clear()
    await rm(root, { recursive: true, force: true })
  }
})
