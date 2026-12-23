import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { Script } from 'node:vm'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { createPluginCatalog, parseFigmaPluginCatalog, parseSketchPluginCatalog } from '../src/plugin-catalog.mjs'
import { PLUGIN_ZIP_BYTES, createPluginDirectoryHost, scanDeclaredPlugins } from '../src/plugin-package.mjs'
import { createPluginRuntimeNetwork, isPublicHttpsUrl } from '../src/plugin-ui-network.mjs'
import { resultError } from '../src/security.mjs'

const SKETCH_URL = 'https://raw.githubusercontent.com/sketchplugins/plugin-directory/master/plugins.json'
const FIGMA_URL = 'https://raw.githubusercontent.com/figma/community-resources/main/plugins/README.md'
const PUBLIC_ADDRESS = '93.184.216.34'
const CATALOG_ERROR_CODES = [
  'PLUGIN_CATALOG_NETWORK', 'PLUGIN_CATALOG_NETWORK_DENIED', 'PLUGIN_CATALOG_INVALID', 'PLUGIN_CATALOG_UNAVAILABLE',
  'PLUGIN_CATALOG_DOWNLOAD', 'PLUGIN_CATALOG_ARCHIVE', 'PLUGIN_CATALOG_MANIFEST',
  'PLUGIN_CATALOG_UNUSABLE', 'PLUGIN_CATALOG_CONFLICT', 'PLUGIN_CATALOG_LIMIT',
]

function base64Response(bytes, status = 200) {
  return { status, headers: {}, url: '', base64: Buffer.from(bytes).toString('base64') }
}

function makeNetwork(handler) {
  const calls = []
  return {
    calls,
    async fetch(input) {
      calls.push(input)
      const result = await handler(input, calls.length)
      if (Buffer.isBuffer(result) || result instanceof Uint8Array) return base64Response(result)
      return result
    },
  }
}

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
    const checksum = crc32(data)
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(checksum >>> 0, 14)
    local.writeUInt32LE(data.length >>> 0, 18)
    local.writeUInt32LE(data.length >>> 0, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(checksum >>> 0, 16)
    central.writeUInt32LE(data.length >>> 0, 20)
    central.writeUInt32LE(data.length >>> 0, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    nameBytes.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(cd.length >>> 0, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, cd, eocd])
}

function figmaMarkdown({ title = 'Catalog Demo', repo = 'demo-owner/figma-demo', license = '[MIT](https://github.com/demo-owner/figma-demo/blob/main/LICENSE)' } = {}) {
  return [
    '# Open Source Resources',
    '',
    '## Plugins',
    '',
    '### Demo',
    '',
    `#### ${title}`,
    `[SOURCE CODE](https://github.com/${repo}) · [PLUGIN](https://www.figma.com/community/plugin/1/demo) · ${license}`,
    '',
    `${title} description paragraph.`,
    '',
    '---',
    '',
  ].join('\n')
}

function sketchManifest(identifier, name) {
  return {
    name,
    identifier,
    commands: [{ name: 'Run', identifier: 'run', script: 'script.cocoascript', handler: 'onRun' }],
  }
}

function sketchZip({ prefix, identifier, name, script = 'function onRun(context) {}' }) {
  return buildZip({
    [`${prefix}Contents/Sketch/manifest.json`]: JSON.stringify(sketchManifest(identifier, name)),
    [`${prefix}Contents/Sketch/script.cocoascript`]: script,
    [`${prefix}Resources/icon.png`]: Buffer.from([0, 1, 2]),
  })
}

function sketchReleaseZip({ prefix, identifier, name, script = 'function onRun(context) {}', resources = {}, extra = {} }) {
  const entries = {
    [`${prefix}Contents/Sketch/manifest.json`]: JSON.stringify({
      ...sketchManifest(identifier, name),
      version: '1.0.0',
      commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
    }),
    [`${prefix}Contents/Sketch/main.js`]: script,
  }
  for (const [relative, data] of Object.entries(resources)) {
    entries[`${prefix}Contents/Resources/${relative}`] = data
  }
  for (const [name, data] of Object.entries(extra)) entries[name] = data
  return buildZip(entries)
}

function validSourceMapText(file) {
  return JSON.stringify({ version: 3, file, sources: [`src/${file}`], names: [], mappings: 'AAAA' })
}

async function withTempRoot(fn) {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-catalog-'))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

async function writePluginFolder(dir, manifest, files = { 'code.js': 'figma.closePlugin()' }) {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(dir, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, body)
  }
}

function sketchEntriesForTest() {
  return [
    {
      identifier: 'com.example.json-appcast',
      appcast: 'https://updates.example.test/appcast.json',
      homepage: 'https://example.test/json',
      version: '1.2.3',
      title: 'Appcast JSON',
      name: 'json-appcast',
      description: 'Plugin with a JSON appcast',
      author: 'Alice',
      lastUpdated: '2026-01-02 03:04:05 UTC',
    },
    {
      name: 'xml-appcast',
      title: 'Appcast XML',
      appcast: 'https://updates.example.test/appcast.xml',
      homepage: 'https://example.test/xml',
      description: 'Plugin with an XML appcast',
      author: 'Bob',
      version: '2.0.0',
      lastUpdated: '2026-02-03 00:00:00 UTC',
    },
    {
      name: 'github-fallback',
      title: 'GitHub Fallback',
      description: 'No appcast, GitHub homepage',
      homepage: 'https://github.com/ExampleOrg/sketch-fallback',
      author: 'Carol',
      version: '0.1.0',
      lastUpdated: '2025-05-05 05:05:05 UTC',
    },
    {
      name: 'missing-links',
      title: 'Missing Links',
      description: 'No appcast and no GitHub homepage',
      homepage: 'https://example.test/missing',
      author: 'Dave',
    },
    {
      name: 'http-appcast',
      title: 'HTTP Appcast',
      appcast: 'http://insecure.example.test/appcast.xml',
      description: 'Insecure appcast is not downloadable',
      homepage: 'https://example.test/http',
    },
    {
      identifier: 'com.example.json-appcast',
      appcast: 'https://updates.example.test/duplicate.json',
      title: 'Duplicate Identity',
      description: 'Duplicate identifier is ignored',
    },
  ]
}

test('pure catalog parsers bound public metadata and keep download links internal', () => {
  const sketch = parseSketchPluginCatalog(JSON.stringify(sketchEntriesForTest()))
  assert.equal(sketch.truncated, false)
  assert.equal(sketch.items.length, 5)
  const [jsonItem, xmlItem, githubItem, missingItem, httpItem] = sketch.items
  for (const item of sketch.items) {
    assert.equal(item.source, 'sketch')
    assert.match(item.id, /^sketch:[0-9a-f]{16}$/)
    assert.equal(Object.hasOwn(item, 'appcast'), false)
    assert.equal(Object.hasOwn(item, 'downloadURL'), false)
  }
  assert.equal(jsonItem.title, 'Appcast JSON')
  assert.equal(jsonItem.author, 'Alice')
  assert.equal(jsonItem.version, '1.2.3')
  assert.equal(jsonItem.updated, '2026-01-02 03:04:05 UTC')
  assert.equal(jsonItem.homepage, 'https://example.test/json')
  assert.equal(jsonItem.downloadable, true)
  assert.equal(xmlItem.downloadable, true)
  assert.equal(githubItem.downloadable, true)
  assert.equal(githubItem.homepage, 'https://github.com/ExampleOrg/sketch-fallback')
  assert.equal(missingItem.downloadable, false)
  assert.equal(httpItem.downloadable, false)
  assert.equal(sketch.lookup.get(jsonItem.id).appcast, 'https://updates.example.test/appcast.json')
  assert.equal(sketch.lookup.get(githubItem.id).githubRepo.repo, 'sketch-fallback')
  assert.deepEqual(parseSketchPluginCatalog(JSON.stringify(JSON.parse(JSON.stringify(sketchEntriesForTest())))).items.map(item => item.id), sketch.items.map(item => item.id))
  assert.throws(() => parseSketchPluginCatalog('{bad'), error => error.code === 'PLUGIN_CATALOG_INVALID')
  assert.equal(parseSketchPluginCatalog('[]').items.length, 0)

  const markdown = [
    '# Open Source Resources for Figma Plugins',
    '',
    '## Plugins',
    '',
    'A collection of plugins that have been open-sourced.',
    '',
    '### Accessibility',
    '',
    '#### Include',
    '[SOURCE CODE](https://github.com/eBay/figma-include-accessibility-annotations) · [PLUGIN](https://www.figma.com/community/plugin/1208180794570801545/includeaccessibility-annotations) · [APACHE LICENSE 2.0](https://github.com/eBay/figma-include-accessibility-annotations/blob/main/LICENSE)',
    '',
    'Include is a Figma plugin that simplifies annotating for accessibility.',
    '',
    '---',
    '',
    '#### Polychrom',
    '[SOURCE CODE](https://github.com/evilmartians/figma-polychrom) • [PLUGIN](https://www.figma.com/community/plugin/1281280685402026529/polychrom) • [MIT](https://github.com/evilmartians/figma-polychrom/blob/main/LICENSE)',
    '',
    'Polychrom allows measuring contrast levels.',
    '',
    '---',
    '',
    '#### zebra',
    '[SOURCE CODE](https://github.com/danhollick/zebra) · [PLUGIN](https://www.figma.com/c/plugin/806578669827234193/zebra) · NO LICENSE',
    '',
    'Zebra is a fast colour contrast checker.',
    '',
    '---',
    '',
    '#### No Source',
    'A description with a [link](https://example.test) and no source code.',
    '',
    '---',
    '',
    '#### Explicit License',
    '[SOURCE CODE](https://github.com/example/explicit-license)',
    'License: BSD-3-Clause',
    '',
    'Explicit license paragraph.',
    '',
    '---',
  ].join('\n')
  const figma = parseFigmaPluginCatalog(markdown)
  assert.equal(figma.truncated, false)
  assert.equal(figma.items.length, 5)
  const [include, polychrom, zebra, noSource, explicit] = figma.items
  for (const item of figma.items) {
    assert.equal(item.source, 'figma')
    assert.match(item.id, /^figma:[0-9a-f]{16}$/)
  }
  assert.equal(include.title, 'Include')
  assert.equal(include.description, 'Include is a Figma plugin that simplifies annotating for accessibility.')
  assert.equal(include.license, 'APACHE LICENSE 2.0')
  assert.equal(include.author, 'eBay')
  assert.equal(include.homepage, 'https://github.com/eBay/figma-include-accessibility-annotations')
  assert.equal(include.communityUrl, 'https://www.figma.com/community/plugin/1208180794570801545/includeaccessibility-annotations')
  assert.equal(include.downloadable, true)
  assert.equal(polychrom.license, 'MIT')
  assert.equal(polychrom.communityUrl, 'https://www.figma.com/community/plugin/1281280685402026529/polychrom')
  assert.equal(polychrom.downloadable, true)
  assert.equal(Object.hasOwn(zebra, 'license'), false)
  assert.equal(zebra.communityUrl, 'https://www.figma.com/c/plugin/806578669827234193/zebra')
  assert.equal(zebra.downloadable, true)
  assert.equal(noSource.downloadable, false)
  assert.equal(noSource.description, 'A description with a link and no source code.')
  assert.equal(explicit.license, 'BSD-3-Clause')
  assert.equal(explicit.communityUrl, undefined)
  assert.equal(figma.lookup.get(include.id).githubRepo.owner, 'eBay')
  assert.throws(() => parseFigmaPluginCatalog('# Not a catalog'), error => error.code === 'PLUGIN_CATALOG_INVALID')
})

test('Figma catalog keeps distinct community plugins in a shared repository and scopes archives by source path (#4919)', async () => {
  const markdown = [
    '# Open Source Resources for Figma Plugins',
    '',
    '## Plugins',
    '',
    '### Misc',
    '',
    '#### GridGen',
    '[SOURCE CODE](https://github.com/shared-owner/figma-plugins/tree/master/packages/figma-gridgen) · [PLUGIN](https://www.figma.com/c/plugin/796759972238579874/GridGen) · [MIT](https://github.com/shared-owner/figma-plugins/blob/master/LICENSE)',
    '',
    'Generates tables.',
    '',
    '---',
    '',
    '#### Retro Snake',
    '[SOURCE CODE](https://github.com/shared-owner/figma-plugins/tree/master/packages/figma-retro-snake) · [PLUGIN](https://www.figma.com/community/plugin/812994090875519300/Retro-Snake) · [MIT](https://github.com/shared-owner/figma-plugins/blob/master/LICENSE)',
    '',
    'Plays Snake.',
    '',
    '---',
    '',
    '#### Retro Snake duplicate link',
    '[SOURCE CODE](https://github.com/shared-owner/figma-plugins/tree/master/packages/figma-retro-snake) · [PLUGIN](https://www.figma.com/community/plugin/812994090875519300/another-slug) · [MIT](https://github.com/shared-owner/figma-plugins/blob/master/LICENSE)',
    '',
    'Duplicate community plugin link.',
    '',
    '---',
  ].join('\n')
  const parsed = parseFigmaPluginCatalog(markdown)
  assert.equal(parsed.items.length, 2)
  const [gridgen, retro] = parsed.items
  assert.equal(gridgen.title, 'GridGen')
  assert.equal(retro.title, 'Retro Snake')
  assert.notEqual(gridgen.id, retro.id)
  assert.equal(gridgen.homepage, 'https://github.com/shared-owner/figma-plugins')
  assert.equal(gridgen.communityUrl, 'https://www.figma.com/c/plugin/796759972238579874/GridGen')
  assert.equal(parsed.lookup.get(gridgen.id).githubRepo.path, 'packages/figma-gridgen')
  assert.equal(parsed.lookup.get(retro.id).githubRepo.path, 'packages/figma-retro-snake')

  await withTempRoot(async (root) => {
    const archiveUrl = 'https://github.com/shared-owner/figma-plugins/archive/HEAD.zip'
    const archive = buildZip({
      'figma-plugins-master/README.md': 'monorepo',
      'figma-plugins-master/packages/figma-gridgen/manifest.json': JSON.stringify({
        name: 'GridGen', id: 'catalog.gridgen.demo', api: '1.0.0', main: 'code.js',
      }),
      'figma-plugins-master/packages/figma-gridgen/code.js': "figma.closePlugin('gridgen')",
      'figma-plugins-master/packages/figma-retro-snake/manifest.json': JSON.stringify({
        name: 'Retro Snake', id: 'catalog.retro.snake', api: '1.0.0', main: 'code.js',
      }),
      'figma-plugins-master/packages/figma-retro-snake/code.js': "figma.closePlugin('snake')",
      'figma-plugins-master/packages/other-plugin/manifest.json': JSON.stringify({
        name: 'Other', id: 'catalog.other.plugin', api: '1.0.0', main: 'code.js',
      }),
    })
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(markdown)
      if (input.url === archiveUrl) return archive
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'figma' })
    const grid = listed.items.find(item => item.title === 'GridGen')
    const snake = listed.items.find(item => item.title === 'Retro Snake')
    assert.ok(grid && snake)
    const gridResult = await catalog.install({ source: 'figma', id: grid.id })
    const snakeResult = await catalog.install({ source: 'figma', id: snake.id })
    assert.equal(gridResult.pluginId, 'catalog.gridgen.demo')
    assert.equal(snakeResult.pluginId, 'catalog.retro.snake')
    const gridDir = path.join(root, 'plugins', `catalog-figma-${grid.id.slice('figma:'.length)}`)
    const snakeDir = path.join(root, 'plugins', `catalog-figma-${snake.id.slice('figma:'.length)}`)
    assert.notEqual(gridDir, snakeDir)
    assert.equal(await readFile(path.join(gridDir, 'code.js'), 'utf8'), "figma.closePlugin('gridgen')")
    assert.equal(await readFile(path.join(snakeDir, 'code.js'), 'utf8'), "figma.closePlugin('snake')")
    await assert.rejects(() => lstat(path.join(gridDir, 'README.md')))
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id).sort(), ['catalog.gridgen.demo', 'catalog.retro.snake'])
  })
})

test('catalog list uses fixed sources, caches for five minutes, dedupes concurrent loads and truncates', async () => {
  await withTempRoot(async (root) => {
    let clock = 1_700_000_000_000
    const sketchEntries = Array.from({ length: 605 }, (_, index) => ({
      identifier: `com.example.plugin-${index}`,
      title: `Plugin ${index}`,
      description: `Description ${index}`,
      appcast: `https://updates.example.test/plugin-${index}.xml`,
    }))
    const network = makeNetwork(input => {
      if (input.url === SKETCH_URL) return Buffer.from(JSON.stringify(sketchEntries))
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown())
      throw new Error('Unexpected URL')
    })
    const catalog = createPluginCatalog({ profileRoot: root, network, now: () => clock })
    const [first, second] = await Promise.all([catalog.list({ source: 'sketch' }), catalog.list({ source: 'sketch' })])
    assert.equal(network.calls.length, 1)
    assert.equal(network.calls[0].url, SKETCH_URL)
    assert.equal(first.source, 'sketch')
    assert.equal(first.items.length, 600)
    assert.equal(first.truncated, true)
    assert.equal(first.fetchedAt, new Date(clock).toISOString())
    assert.deepEqual(first.items[0], second.items[0])
    assert.notEqual(first.items[0], second.items[0])
    assert.match(first.items[0].id, /^sketch:[0-9a-f]{16}$/)
    assert.equal(Object.hasOwn(first.items[0], 'appcast'), false)

    const figma = await catalog.list({ source: 'figma' })
    assert.equal(network.calls.length, 2)
    assert.equal(figma.source, 'figma')
    assert.equal(figma.truncated, false)
    assert.equal(figma.items[0].source, 'figma')
    await catalog.list({ source: 'figma' })
    assert.equal(network.calls.length, 2)

    clock += 5 * 60 * 1000 - 1
    await catalog.list({ source: 'sketch' })
    await catalog.list({ source: 'figma' })
    assert.equal(network.calls.length, 2)
    clock += 1
    await catalog.list({ source: 'figma' })
    assert.equal(network.calls.length, 3)
    await catalog.list({ source: 'sketch' })
    assert.equal(network.calls.length, 4)

    await assert.rejects(() => catalog.list({ source: 'https://evil.test/catalog.json' }), error => error.code === 'PLUGIN_CATALOG_INVALID')
    const badNetwork = makeNetwork(() => Buffer.from('{invalid'))
    const badCatalog = createPluginCatalog({ profileRoot: root, network: badNetwork })
    await assert.rejects(() => badCatalog.list({ source: 'sketch' }), error => error.code === 'PLUGIN_CATALOG_INVALID')
    const failingNetwork = makeNetwork(() => { throw new Error('offline') })
    const failingCatalog = createPluginCatalog({ profileRoot: root, network: failingNetwork })
    await assert.rejects(() => failingCatalog.list({ source: 'sketch' }), error => error.code === 'PLUGIN_CATALOG_NETWORK')
  })
})

test('catalog installs a Figma archive flattened from its GitHub prefix folder', async () => {
  await withTempRoot(async (root) => {
    const manifest = { name: 'Catalog Figma Demo', id: 'catalog.figma.demo', api: '1.0.0', main: 'code.js', ui: 'ui.html' }
    const archiveUrl = 'https://github.com/demo-owner/figma-demo/archive/HEAD.zip'
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown())
      if (input.url === archiveUrl) {
        return buildZip({
          'figma-demo-HEAD/README.md': 'ignored readme',
          'figma-demo-HEAD/plugin/manifest.json': JSON.stringify(manifest),
          'figma-demo-HEAD/plugin/code.js': "figma.closePlugin('catalog figma')",
          'figma-demo-HEAD/plugin/ui.html': '<p>Catalog UI</p>',
        })
      }
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'figma' })
    const item = listed.items[0]
    assert.equal(item.downloadable, true)
    const result = await catalog.install({ source: 'figma', id: item.id })
    assert.deepEqual(result, { source: 'figma', id: item.id, pluginId: 'catalog.figma.demo', name: 'Catalog Figma Demo' })
    const hash16 = item.id.slice('figma:'.length)
    const target = path.join(root, 'plugins', `catalog-figma-${hash16}`)
    assert.deepEqual(await readdir(path.join(root, 'plugins')), [`catalog-figma-${hash16}`])
    assert.equal(JSON.parse(await readFile(path.join(target, 'manifest.json'), 'utf8')).id, 'catalog.figma.demo')
    assert.equal(await readFile(path.join(target, 'code.js'), 'utf8'), "figma.closePlugin('catalog figma')")
    assert.equal(await readFile(path.join(target, 'ui.html'), 'utf8'), '<p>Catalog UI</p>')
    await assert.rejects(() => lstat(path.join(target, 'README.md')))
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), ['catalog.figma.demo'])
    assert.equal(network.calls.filter(call => call.url === archiveUrl).length, 1)
  })
})

test('#5289 catalog installs a Polychrom-like Figma archive from nested source entries', async () => {
  await withTempRoot(async (root) => {
    const manifest = {
      name: 'Polychrom', id: '1281280685402026529', api: '1.0.0',
      main: 'dist/api.js', ui: 'dist/index.html', editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }
    const archiveUrl = 'https://github.com/evilmartians/figma-polychrom/archive/HEAD.zip'
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) {
        return Buffer.from(figmaMarkdown({
          title: 'Polychrom', repo: 'evilmartians/figma-polychrom',
          license: '[MIT](https://github.com/evilmartians/figma-polychrom/blob/main/LICENSE)',
        }))
      }
      if (input.url === archiveUrl) {
        return buildZip({
          'figma-polychrom-ec69d27/manifest.json': JSON.stringify(manifest),
          'figma-polychrom-ec69d27/package.json': '{"name":"polychrom-apca-contrast-checker-figma-plugin","private":false}',
          'figma-polychrom-ec69d27/README.md': 'ignored readme',
          'figma-polychrom-ec69d27/src/api/index.ts': "import { render } from './services/render.ts'\nfigma.showUI(__html__)\nrender()",
          'figma-polychrom-ec69d27/src/api/services/render.ts': 'export function render() {}',
          'figma-polychrom-ec69d27/src/ui/index.html': '<div id="root"></div><script type="module" src="./index.tsx"></script>',
          'figma-polychrom-ec69d27/src/ui/index.tsx': 'export function App() { return null }',
          'figma-polychrom-ec69d27/src/ui/assets/font.woff2': Buffer.from([0, 1, 2, 3]),
        })
      }
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    const result = await catalog.install({ source: 'figma', id: item.id })
    assert.deepEqual(result, { source: 'figma', id: item.id, pluginId: manifest.id, name: 'Polychrom' })
    const target = path.join(root, 'plugins', `catalog-figma-${item.id.slice('figma:'.length)}`)
    assert.equal(JSON.parse(await readFile(path.join(target, 'manifest.json'), 'utf8')).main, 'dist/api.js')
    assert.match(await readFile(path.join(target, 'src', 'api', 'index.ts'), 'utf8'), /figma\.showUI/)
    assert.match(await readFile(path.join(target, 'src', 'ui', 'index.html'), 'utf8'), /id="root"/)
    await assert.rejects(() => lstat(path.join(target, 'README.md')))
    await assert.rejects(() => lstat(path.join(target, 'src', 'ui', 'assets', 'font.woff2')))
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), [manifest.id])
  })
})

test('#5307 catalog installs a Dominant Color-like Figma archive with build output manifest paths', async () => {
  await withTempRoot(async (root) => {
    const manifest = {
      api: '1.0.0', name: 'Dominant Color Toolkit 🎨', main: 'build/code.js', ui: 'build/ui.html',
      id: '744725347356614754', editorType: ['figma'],
    }
    const archiveUrl = 'https://github.com/brianlovin/figma-dominant-color-toolkit/archive/HEAD.zip'
    const prefix = 'figma-dominant-color-toolkit-e00073c/'
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) {
        return Buffer.from(figmaMarkdown({
          title: 'Dominant Color',
          repo: 'brianlovin/figma-dominant-color-toolkit',
          license: '[MIT](https://github.com/brianlovin/figma-dominant-color-toolkit/blob/main/LICENSE)',
        }))
      }
      if (input.url === archiveUrl) {
        return buildZip({
          [`${prefix}manifest.json`]: JSON.stringify(manifest),
          [`${prefix}package.json`]: '{"name":"figma-dominant-color-toolkit"}',
          [`${prefix}README.md`]: 'ignored readme',
          [`${prefix}webpack.config.js`]: 'module.exports = {}',
          [`${prefix}assets/cover.png`]: Buffer.from([0, 1, 2, 3]),
          [`${prefix}src/plugin.ts`]: "const label: string = 'Dominant Color'; figma.closePlugin(label)",
          [`${prefix}src/ui.html`]: '<div id="root"></div>',
          [`${prefix}src/ui.ts`]: 'export function render() {}',
          [`${prefix}src/colors.ts`]: 'export const colors = []',
          [`${prefix}src/canvas.ts`]: 'export const canvas = null',
          [`${prefix}src/utils.ts`]: 'export const utils = null',
        })
      }
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    assert.equal(item.title, 'Dominant Color')
    const result = await catalog.install({ source: 'figma', id: item.id })
    assert.deepEqual(result, { source: 'figma', id: item.id, pluginId: manifest.id, name: manifest.name })
    const target = path.join(root, 'plugins', `catalog-figma-${item.id.slice('figma:'.length)}`)
    assert.equal(JSON.parse(await readFile(path.join(target, 'manifest.json'), 'utf8')).main, 'build/code.js')
    assert.match(await readFile(path.join(target, 'src', 'plugin.ts'), 'utf8'), /Dominant Color/)
    assert.equal(await readFile(path.join(target, 'src', 'ui.html'), 'utf8'), '<div id="root"></div>')
    assert.match(await readFile(path.join(target, 'src', 'colors.ts'), 'utf8'), /colors/)
    await assert.rejects(() => lstat(path.join(target, 'README.md')))
    await assert.rejects(() => lstat(path.join(target, 'assets', 'cover.png')))
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), [manifest.id])
    assert.equal(scanned.plugins[0].name, manifest.name)
  })
})

test('#5307 catalog rejects Dominant Color-like archives with genuinely missing or unsafe entries without writing files', async () => {
  await withTempRoot(async (root) => {
    const archiveUrl = 'https://github.com/brianlovin/figma-dominant-color-toolkit/archive/HEAD.zip'
    let entries = {}
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) {
        return Buffer.from(figmaMarkdown({ title: 'Dominant Color', repo: 'brianlovin/figma-dominant-color-toolkit' }))
      }
      if (input.url === archiveUrl) return buildZip(entries)
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    const prefix = 'figma-dominant-color-toolkit-HEAD/'
    const manifest = {
      name: 'Dominant Color Toolkit 🎨', id: '744725347356614754', api: '1.0.0',
      main: 'build/code.js', ui: 'build/ui.html', editorType: ['figma'],
    }
    const expectUnusable = async () => {
      await assert.rejects(() => catalog.install({ source: 'figma', id: item.id }), error => error.code === 'PLUGIN_CATALOG_UNUSABLE')
      await assert.rejects(() => lstat(path.join(root, 'plugins')))
      assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
    }

    entries = {
      [`${prefix}manifest.json`]: JSON.stringify(manifest),
      [`${prefix}src/ui.html`]: '<div id="root"></div>',
      [`${prefix}src/unrelated.ts`]: 'figma.closePlugin()',
      [`${prefix}lib/plugin.ts`]: 'figma.closePlugin()',
      [`${prefix}other/code.ts`]: 'figma.closePlugin()',
    }
    await expectUnusable()

    entries = {
      [`${prefix}manifest.json`]: JSON.stringify(manifest),
      [`${prefix}src/plugin.ts`]: 'figma.closePlugin()',
      [`${prefix}src/ui.ts`]: 'export function render() {}',
      [`${prefix}src/index.html`]: '<div id="unrelated"></div>',
    }
    await expectUnusable()

    entries = {
      [`${prefix}manifest.json`]: JSON.stringify({ ...manifest, main: '../outside.js' }),
      [`${prefix}src/plugin.ts`]: 'figma.closePlugin()',
      [`${prefix}src/ui.html`]: '<div id="root"></div>',
    }
    await assert.rejects(() => catalog.install({ source: 'figma', id: item.id }), error => error.code === 'PLUGIN_CATALOG_MANIFEST')
    await assert.rejects(() => lstat(path.join(root, 'plugins')))
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
  })
})

test('#5322 #5326 #5289 catalog materializes bounded built JS and UI for unbuilt Figma source archives', async () => {
  await withTempRoot(async (root) => {
    const markdown = [
      '# Open Source Resources for Figma Plugins',
      '',
      '## Plugins',
      '',
      '### Demo',
      '',
      '#### Dominant Color',
      '[SOURCE CODE](https://github.com/brianlovin/figma-dominant-color-toolkit) · [PLUGIN](https://www.figma.com/community/plugin/744725347356614754/demo) · [MIT](https://github.com/brianlovin/figma-dominant-color-toolkit/blob/main/LICENSE)',
      '',
      'Generate a palette.',
      '',
      '---',
      '',
      '#### Polychrom',
      '[SOURCE CODE](https://github.com/evilmartians/figma-polychrom) · [PLUGIN](https://www.figma.com/community/plugin/1281280685402026529/polychrom) · [MIT](https://github.com/evilmartians/figma-polychrom/blob/main/LICENSE)',
      '',
      'Contrast tools.',
      '',
      '---',
      '',
    ].join('\n')
    const dominantManifest = {
      api: '1.0.0', name: 'Dominant Color Toolkit 🎨', main: 'build/code.js', ui: 'build/ui.html',
      id: '744725347356614754', editorType: ['figma'],
    }
    const polychromManifest = {
      name: 'Polychrom', id: '1281280685402026529', api: '1.0.0',
      main: 'dist/api.js', ui: 'dist/index.html', editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(markdown)
      if (input.url === 'https://github.com/brianlovin/figma-dominant-color-toolkit/archive/HEAD.zip') {
        return buildZip({
          'dominant-main/manifest.json': JSON.stringify(dominantManifest),
          'dominant-main/src/plugin.ts': "import { label } from './colors';\nimport { isArray } from 'util';\nfigma.showUI(__html__, { visible: false });\nfigma.closePlugin(isArray([label]) ? label : 'bad');",
          'dominant-main/src/colors.ts': "export interface RGB { r: number; g: number; b: number }\nexport const label: string = 'Dominant Color';",
          'dominant-main/src/ui.html': '',
          'dominant-main/src/ui.ts': "import { label } from './colors';\ndocument.body.setAttribute('data-plugin', label);",
        })
      }
      if (input.url === 'https://github.com/evilmartians/figma-polychrom/archive/HEAD.zip') {
        return buildZip({
          'polychrom-main/manifest.json': JSON.stringify(polychromManifest),
          'polychrom-main/tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '~utils/*': ['src/utils/*'] } } }),
          'polychrom-main/src/api/index.ts': "import { render } from './services/render.ts';\nimport { format } from '~utils/format.ts';\nfigma.showUI(__html__, { width: 328 });\nfigma.closePlugin(format(render()));",
          'polychrom-main/src/api/services/render.ts': "export function render(): string { return 'polychrom'; }",
          'polychrom-main/src/utils/format.ts': "export function format(value: string): string { return value.toUpperCase(); }",
          'polychrom-main/src/ui/index.html': '<!doctype html><html><body><div id="root"></div><script type="module" src="./index.tsx"></script></body></html>',
          'polychrom-main/src/ui/index.tsx': 'export function App() { return null }',
        })
      }
      if (input.url.endsWith('/releases.atom') || input.url.includes('api.github.com')) return base64Response(Buffer.alloc(0), 404)
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'figma' })
    const dominant = listed.items.find(item => item.title === 'Dominant Color')
    const polychrom = listed.items.find(item => item.title === 'Polychrom')
    assert.ok(dominant && polychrom)
    const dominantResult = await catalog.install({ source: 'figma', id: dominant.id })
    assert.equal(dominantResult.pluginId, dominantManifest.id)
    const dominantTarget = path.join(root, 'plugins', `catalog-figma-${dominant.id.slice('figma:'.length)}`)
    const builtDominantMain = await readFile(path.join(dominantTarget, 'build', 'code.js'), 'utf8')
    assert.match(builtDominantMain, /Dominant Color/)
    assert.doesNotMatch(builtDominantMain, /\bimport\s+.*from\s+['"]/)
    assert.doesNotThrow(() => new Script(builtDominantMain))
    const builtDominantUi = await readFile(path.join(dominantTarget, 'build', 'ui.html'), 'utf8')
    assert.match(builtDominantUi, /<script>[\s\S]*Dominant Color[\s\S]*<\/script>/)
    assert.match(await readFile(path.join(dominantTarget, 'src', 'plugin.ts'), 'utf8'), /figma\.showUI/)

    const polychromResult = await catalog.install({ source: 'figma', id: polychrom.id })
    assert.equal(polychromResult.pluginId, polychromManifest.id)
    const polychromTarget = path.join(root, 'plugins', `catalog-figma-${polychrom.id.slice('figma:'.length)}`)
    const builtPolychromMain = await readFile(path.join(polychromTarget, 'dist', 'api.js'), 'utf8')
    assert.match(builtPolychromMain, /polychrom/)
    assert.doesNotMatch(builtPolychromMain, /\bimport\s+.*from\s+['"]/)
    assert.doesNotThrow(() => new Script(builtPolychromMain))
    const builtPolychromUi = await readFile(path.join(polychromTarget, 'dist', 'index.html'), 'utf8')
    assert.match(builtPolychromUi, /<script>[\s\S]*App[\s\S]*<\/script>/)
    assert.doesNotMatch(builtPolychromUi, /src="\.\/index\.tsx"/)

    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id).sort(), [dominantManifest.id, polychromManifest.id].sort())
    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(scanned.plugins)
    const dominantRead = await host.read(enabled.find(plugin => plugin.id === dominantManifest.id).grant, ['build/code.js', 'build/ui.html'])
    assert.equal(dominantRead.files['build/code.js'], builtDominantMain)
    assert.equal(dominantRead.files['build/ui.html'], builtDominantUi)
    const polychromRead = await host.read(enabled.find(plugin => plugin.id === polychromManifest.id).grant, ['dist/api.js', 'dist/index.html'])
    assert.equal(polychromRead.files['dist/api.js'], builtPolychromMain)
    assert.equal(polychromRead.files['dist/index.html'], builtPolychromUi)
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
  })
})

test('#5322 #5326 catalog rejects malformed or path-escaping source bundles without writing files', async () => {
  await withTempRoot(async (root) => {
    const manifest = {
      name: 'Dominant Color Toolkit 🎨', id: '744725347356614754', api: '1.0.0',
      main: 'build/code.js', ui: 'build/ui.html', editorType: ['figma'],
    }
    const archiveUrl = 'https://github.com/brianlovin/figma-dominant-color-toolkit/archive/HEAD.zip'
    let files = {}
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown({ title: 'Dominant Color', repo: 'brianlovin/figma-dominant-color-toolkit' }))
      if (input.url === archiveUrl) return buildZip(files)
      if (input.url.endsWith('/releases.atom') || input.url.includes('api.github.com')) return base64Response(Buffer.alloc(0), 404)
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    const expectUnusable = async () => {
      await assert.rejects(() => catalog.install({ source: 'figma', id: item.id }), error => error.code === 'PLUGIN_CATALOG_UNUSABLE')
      await assert.rejects(() => lstat(path.join(root, 'plugins')))
      assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
    }
    files = {
      'dominant/main/manifest.json': JSON.stringify(manifest),
      'dominant/main/src/plugin.ts': 'function broken( {',
      'dominant/main/src/ui.html': '<div id="root"></div>',
    }
    await expectUnusable()
    files = {
      'dominant/main/manifest.json': JSON.stringify(manifest),
      'dominant/main/src/plugin.ts': "import { secret } from '../../outside';\nfigma.closePlugin(secret);",
      'dominant/main/src/ui.html': '<div id="root"></div>',
    }
    await expectUnusable()
    files = {
      'dominant/main/manifest.json': JSON.stringify(manifest),
      'dominant/main/src/plugin.ts': 'figma.showUI(__html__);',
      'dominant/main/src/ui.html': '<script src="../../outside.ts"></script><div id="root"></div>',
    }
    await expectUnusable()
  })
})

test('catalog installs Sketch archives from JSON/XML appcasts and GitHub fallbacks', async () => {
  await withTempRoot(async (root) => {
    const entries = [
      {
        identifier: 'com.example.sketch-json',
        appcast: 'https://updates.example.test/json-appcast.json',
        homepage: 'https://example.test/json',
        version: '1.0.0',
        title: 'Sketch JSON Appcast',
        description: 'JSON appcast plugin',
        author: 'Alice',
        lastUpdated: '2026-01-01 00:00:00 UTC',
      },
      {
        identifier: 'com.example.sketch-xml',
        appcast: 'https://updates.example.test/xml-appcast.xml',
        homepage: 'https://example.test/xml',
        version: '2.0.0',
        title: 'Sketch XML Appcast',
        description: 'XML appcast plugin',
        author: 'Bob',
        lastUpdated: '2026-01-02 00:00:00 UTC',
      },
      {
        identifier: 'com.example.sketch-broken',
        appcast: 'https://updates.example.test/broken.json',
        homepage: 'https://github.com/FallbackOrg/sketch-fallback',
        version: '3.0.0',
        title: 'Sketch Broken Appcast',
        description: 'Broken appcast falls back to GitHub',
        author: 'Carol',
        lastUpdated: '2026-01-03 00:00:00 UTC',
      },
      {
        identifier: 'com.example.sketch-absent',
        homepage: 'https://github.com/FallbackOrg/sketch-absent',
        version: '4.0.0',
        title: 'Sketch Absent Appcast',
        description: 'Missing appcast falls back to GitHub',
        author: 'Dave',
        lastUpdated: '2026-01-04 00:00:00 UTC',
      },
    ]
    const zips = {
      'https://downloads.example.test/sketch-json.zip': sketchZip({ prefix: 'sketch-json-HEAD/', identifier: 'com.example.sketch-json', name: 'Sketch JSON Appcast' }),
      'https://downloads.example.test/sketch-xml.zip': sketchZip({ prefix: 'sketch-xml-HEAD/', identifier: 'com.example.sketch-xml', name: 'Sketch XML Appcast' }),
      'https://github.com/FallbackOrg/sketch-fallback/archive/HEAD.zip': sketchZip({ prefix: 'sketch-fallback-HEAD/', identifier: 'com.example.sketch-broken', name: 'Sketch Broken Appcast' }),
      'https://github.com/FallbackOrg/sketch-absent/archive/HEAD.zip': sketchZip({ prefix: 'sketch-absent-HEAD/', identifier: 'com.example.sketch-absent', name: 'Sketch Absent Appcast' }),
    }
    const network = makeNetwork(input => {
      if (input.url === SKETCH_URL) return Buffer.from(JSON.stringify(entries))
      if (input.url === 'https://updates.example.test/json-appcast.json') {
        return Buffer.from(JSON.stringify({ downloadURL: 'https://downloads.example.test/sketch-json.zip' }))
      }
      if (input.url === 'https://updates.example.test/xml-appcast.xml') {
        return Buffer.from('<?xml version="1.0"?><rss><channel><item><enclosure url="https://downloads.example.test/sketch-xml.zip" length="10" type="application/zip"/></item></channel></rss>')
      }
      if (input.url === 'https://updates.example.test/broken.json') throw new Error('appcast offline')
      if (Object.hasOwn(zips, input.url)) return zips[input.url]
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'sketch' })
    assert.equal(listed.items.length, 4)
    assert.ok(listed.items.every(item => item.downloadable === true))
    const byTitle = title => listed.items.find(item => item.title === title)
    for (const [title, expectedId, expectedName] of [
      ['Sketch JSON Appcast', 'com.example.sketch-json', 'Sketch JSON Appcast'],
      ['Sketch XML Appcast', 'com.example.sketch-xml', 'Sketch XML Appcast'],
      ['Sketch Broken Appcast', 'com.example.sketch-broken', 'Sketch Broken Appcast'],
      ['Sketch Absent Appcast', 'com.example.sketch-absent', 'Sketch Absent Appcast'],
    ]) {
      const item = byTitle(title)
      const result = await catalog.install({ source: 'sketch', id: item.id })
      assert.deepEqual(result, { source: 'sketch', id: item.id, pluginId: expectedId, name: expectedName })
      const hash16 = item.id.slice('sketch:'.length)
      const target = path.join(root, 'plugins', `catalog-sketch-${hash16}`)
      assert.equal(JSON.parse(await readFile(path.join(target, 'Contents', 'Sketch', 'manifest.json'), 'utf8')).identifier, expectedId)
      assert.match(await readFile(path.join(target, 'Contents', 'Sketch', 'script.cocoascript'), 'utf8'), /onRun/)
      await assert.rejects(() => lstat(path.join(target, 'manifest.json')))
    }
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id).sort(), [
      'com.example.sketch-absent', 'com.example.sketch-broken', 'com.example.sketch-json', 'com.example.sketch-xml',
    ])
    assert.ok(network.calls.some(call => call.url === 'https://downloads.example.test/sketch-json.zip'))
    assert.ok(network.calls.some(call => call.url === 'https://downloads.example.test/sketch-xml.zip'))
    assert.ok(network.calls.some(call => call.url === 'https://updates.example.test/broken.json'))
  })
})

test('#5323/#5324/#5325 catalog install preserves Sketch Contents/Resources across IMVIA/Glyph Palette/color-blindless release layouts', async () => {
  await withTempRoot(async (root) => {
    const entries = [
      {
        identifier: 'com.imvia.creative-bridge.sketch',
        appcast: 'https://updates.example.test/imvia-sketch.json',
        homepage: 'https://example.test/imvia',
        version: '0.4.2',
        title: 'IMVIA Creative Bridge',
        description: 'IMVIA release layout',
        author: 'RuBing Xiong',
      },
      {
        identifier: 'studio.workingon.glyph-palette',
        appcast: 'https://updates.example.test/glyph-palette.json',
        homepage: 'https://example.test/glyph-palette',
        version: '1.5.9',
        title: 'Glyph Palette',
        description: 'Glyph Palette release layout',
        author: 'workingon.studio',
      },
      {
        identifier: 'color-blindless',
        appcast: 'https://updates.example.test/color-blindless.xml',
        homepage: 'https://github.com/doreenyou/color-blindless',
        version: '1.0.2',
        title: 'Color Blindless',
        description: 'Color Blindless release layout',
        author: 'Youran You',
      },
    ]
    const imviaHtml = '<!doctype html><html><body><div>IMVIA Creative Bridge</div><script src="ui/panel.js"></script></body></html>'
    const glyphHtml = '<!doctype html><html><body><div>Glyph Palette</div></body></html>'
    const colorHtml = '<!doctype html><html><body><div id="root"></div><script src="../resources_index.js"></script></body></html>'
    const colorIndex = 'window.__colorBundleLoaded = true'
    const glyphIcon = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff])
    const imviaZip = sketchReleaseZip({
      prefix: 'IMVIA Creative Bridge.sketchplugin/',
      identifier: 'com.imvia.creative-bridge.sketch',
      name: 'IMVIA Creative Bridge',
      resources: { 'ui.html': imviaHtml, 'ui/panel.js': 'window.__imviaPanelLoaded = true', 'icon.png': glyphIcon },
    })
    const glyphZip = sketchReleaseZip({
      prefix: 'glyph-palette.sketchplugin/',
      identifier: 'studio.workingon.glyph-palette',
      name: 'Glyph Palette',
      resources: { 'icon.png': glyphIcon, 'ui/dist/index.html': glyphHtml },
    })
    const colorZip = sketchReleaseZip({
      prefix: 'color-blindless.sketchplugin/',
      identifier: 'color-blindless',
      name: 'color-blindless',
      resources: {
        '_webpack_resources/d61bf5fd90bff2b5823a452c005015db.html': colorHtml,
        'resources_index.js': colorIndex,
        'resources_index.js.map': validSourceMapText('resources_index.js'),
        'icon.png': glyphIcon,
      },
      extra: {
        'color-blindless.sketchplugin/Contents/Resources/__MACOSX/._panel.html': 'ignored',
        'color-blindless.sketchplugin/Contents/Resources/._panel.html': 'ignored',
      },
    })
    const appcasts = {
      'https://updates.example.test/imvia-sketch.json': JSON.stringify({ downloadURL: 'https://downloads.example.test/imvia.zip' }),
      'https://updates.example.test/glyph-palette.json': JSON.stringify({ downloadURL: 'https://downloads.example.test/glyph.zip' }),
      'https://updates.example.test/color-blindless.xml': '<?xml version="1.0"?><rss><channel><item><enclosure url="https://downloads.example.test/color.zip" type="application/zip"/></item></channel></rss>',
    }
    const downloads = {
      'https://downloads.example.test/imvia.zip': imviaZip,
      'https://downloads.example.test/glyph.zip': glyphZip,
      'https://downloads.example.test/color.zip': colorZip,
    }
    const network = makeNetwork(input => {
      if (input.url === SKETCH_URL) return Buffer.from(JSON.stringify(entries))
      if (Object.hasOwn(appcasts, input.url)) return Buffer.from(appcasts[input.url])
      if (Object.hasOwn(downloads, input.url)) return downloads[input.url]
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'sketch' })
    assert.equal(listed.items.length, 3)
    for (const [title, pluginId, installedName] of [
      ['IMVIA Creative Bridge', 'com.imvia.creative-bridge.sketch', 'IMVIA Creative Bridge'],
      ['Glyph Palette', 'studio.workingon.glyph-palette', 'Glyph Palette'],
      ['Color Blindless', 'color-blindless', 'color-blindless'],
    ]) {
      const item = listed.items.find(entry => entry.title === title)
      assert.ok(item)
      const result = await catalog.install({ source: 'sketch', id: item.id })
      assert.deepEqual(result, { source: 'sketch', id: item.id, pluginId, name: installedName })
      const target = path.join(root, 'plugins', `catalog-sketch-${item.id.slice('sketch:'.length)}`)
      await assert.rejects(() => lstat(path.join(target, 'manifest.json')))
    }
    const imviaDir = path.join(root, 'plugins', `catalog-sketch-${listed.items.find(item => item.title === 'IMVIA Creative Bridge').id.slice('sketch:'.length)}`)
    const glyphDir = path.join(root, 'plugins', `catalog-sketch-${listed.items.find(item => item.title === 'Glyph Palette').id.slice('sketch:'.length)}`)
    const colorDir = path.join(root, 'plugins', `catalog-sketch-${listed.items.find(item => item.title === 'Color Blindless').id.slice('sketch:'.length)}`)
    assert.equal(await readFile(path.join(imviaDir, 'Contents', 'Resources', 'ui.html'), 'utf8'), imviaHtml)
    assert.equal(await readFile(path.join(imviaDir, 'Contents', 'Resources', 'ui', 'panel.js'), 'utf8'), 'window.__imviaPanelLoaded = true')
    assert.equal(await readFile(path.join(glyphDir, 'Contents', 'Resources', 'ui', 'dist', 'index.html'), 'utf8'), glyphHtml)
    assert.deepEqual(await readFile(path.join(glyphDir, 'Contents', 'Resources', 'icon.png')), glyphIcon)
    assert.equal(await readFile(path.join(colorDir, 'Contents', 'Resources', 'resources_index.js'), 'utf8'), colorIndex)
    assert.equal(await readFile(path.join(colorDir, 'Contents', 'Resources', '_webpack_resources', 'd61bf5fd90bff2b5823a452c005015db.html'), 'utf8'), colorHtml)
    await assert.rejects(() => lstat(path.join(colorDir, 'Contents', 'Resources', '__MACOSX', '._panel.html')))
    await assert.rejects(() => lstat(path.join(colorDir, 'Contents', 'Resources', '._panel.html')))
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])

    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id).sort(), [
      'color-blindless', 'com.imvia.creative-bridge.sketch', 'studio.workingon.glyph-palette',
    ])
    const byId = new Map(scanned.plugins.map(plugin => [plugin.id, plugin]))
    const localeSort = list => list.slice().sort((a, b) => a.localeCompare(b, 'en'))
    assert.deepEqual(byId.get('com.imvia.creative-bridge.sketch').sketchResources, localeSort(['ui.html', 'ui/panel.js', 'icon.png']))
    assert.deepEqual(byId.get('studio.workingon.glyph-palette').sketchResources, localeSort(['icon.png', 'ui/dist/index.html']))
    assert.deepEqual(byId.get('color-blindless').sketchResources, localeSort([
      '_webpack_resources/d61bf5fd90bff2b5823a452c005015db.html', 'icon.png', 'resources_index.js',
    ]))

    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(scanned.plugins)
    const grantOf = id => enabled.find(plugin => plugin.id === id).grant
    const imviaRead = await host.readResources(grantOf('com.imvia.creative-bridge.sketch'), ['ui.html', 'ui/panel.js'])
    assert.equal(Buffer.from(imviaRead.files['ui.html'], 'base64').toString('utf8'), imviaHtml)
    const glyphRead = await host.readResources(grantOf('studio.workingon.glyph-palette'), ['ui/dist/index.html', 'icon.png'])
    assert.equal(Buffer.from(glyphRead.files['ui/dist/index.html'], 'base64').toString('utf8'), glyphHtml)
    assert.deepEqual(Buffer.from(glyphRead.files['icon.png'], 'base64'), glyphIcon)
    const colorRead = await host.readResources(grantOf('color-blindless'), ['_webpack_resources/d61bf5fd90bff2b5823a452c005015db.html', 'resources_index.js'])
    assert.equal(Buffer.from(colorRead.files['resources_index.js'], 'base64').toString('utf8'), colorIndex)
    await assert.rejects(
      () => host.readResources(grantOf('color-blindless'), ['resources_index.js.map']),
      /not part of this package/,
    )
  })
})

test('#5323/#5324/#5325 catalog rejects escaping, missing, and oversized Sketch resources without leaving staging files', async () => {
  await withTempRoot(async (root) => {
    const entry = {
      identifier: 'com.example.sketch-resource-failure',
      appcast: 'https://updates.example.test/failure.json',
      title: 'Sketch Resource Failure',
      name: 'sketch-resource-failure',
      description: 'Sketch bad resource archive',
      author: 'Test',
    }
    let archive = Buffer.alloc(0)
    const network = makeNetwork(input => {
      if (input.url === SKETCH_URL) return Buffer.from(JSON.stringify([entry]))
      if (input.url === 'https://updates.example.test/failure.json') {
        return Buffer.from(JSON.stringify({ downloadURL: 'https://downloads.example.test/failure.zip' }))
      }
      if (input.url === 'https://downloads.example.test/failure.zip') return archive
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'sketch' })).items[0]
    const expectRejected = async (code) => {
      await assert.rejects(() => catalog.install({ source: 'sketch', id: item.id }), error => {
        assert.equal(error.code, code)
        assert.equal(error.message.includes(root), false)
        return true
      })
      assert.deepEqual(await readdir(root), [])
    }
    const manifestPath = 'Failure.sketchplugin/Contents/Sketch/manifest.json'
    const baseEntries = {
      [manifestPath]: JSON.stringify({
        name: 'Sketch Resource Failure',
        identifier: entry.identifier,
        commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
      }),
      'Failure.sketchplugin/Contents/Sketch/main.js': 'function onRun(context) {}',
    }
    archive = buildZip({ ...baseEntries, 'Failure.sketchplugin/Contents/Resources/../escaped.txt': 'escape' })
    await expectRejected('PLUGIN_CATALOG_ARCHIVE')
    archive = buildZip({ ...baseEntries, 'Failure.sketchplugin/Contents/Resources/./panel.html': '<p>dot segment</p>' })
    await expectRejected('PLUGIN_CATALOG_ARCHIVE')
    archive = buildZip({ ...baseEntries, 'Failure.sketchplugin/Contents/Resources/../../outside.html': '<p>escape</p>' })
    await expectRejected('PLUGIN_CATALOG_ARCHIVE')
    archive = buildZip({
      'Failure.sketchplugin/Contents/Sketch/manifest.json': baseEntries[manifestPath],
      'Failure.sketchplugin/Contents/Resources/panel.html': '<p>resource without declared script</p>',
    })
    await expectRejected('PLUGIN_CATALOG_UNUSABLE')
    archive = sketchReleaseZip({
      prefix: 'Failure.sketchplugin/',
      identifier: entry.identifier,
      name: 'Sketch Resource Failure',
      resources: { 'panel.html': '<p>panel</p>', 'oversized.bin': Buffer.alloc(8 * 1024 * 1024 + 1) },
    })
    await expectRejected('PLUGIN_CATALOG_UNUSABLE')
  })
})

test('catalog install rejects invalid archives, oversize downloads and missing entries without writing files', async () => {
  await withTempRoot(async (root) => {
    const manifest = { name: 'Catalog Bad', id: 'catalog.figma.bad', api: '1.0.0', main: 'code.js' }
    const archiveUrl = 'https://github.com/demo-owner/figma-demo/archive/HEAD.zip'
    let archive = Buffer.alloc(0)
    let oversizedBase64 = null
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown())
      if (input.url === archiveUrl) {
        if (oversizedBase64 !== null) return { status: 200, headers: {}, url: input.url, base64: oversizedBase64 }
        return archive
      }
      throw new Error('Unexpected URL')
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'figma' })
    const id = listed.items[0].id
    const hash16 = id.slice('figma:'.length)
    const target = path.join(root, 'plugins', `catalog-figma-${hash16}`)
    const expectRejected = async (expectedCode) => {
      await assert.rejects(() => catalog.install({ source: 'figma', id }), error => {
        assert.equal(error.code, expectedCode)
        assert.equal(error.message.includes(root), false)
        return true
      })
      await assert.rejects(() => lstat(target))
      assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
      assert.deepEqual(await readdir(root), [])
    }

    archive = buildZip({ 'a/manifest.json': JSON.stringify(manifest), 'b/manifest.json': JSON.stringify(manifest) })
    await expectRejected('PLUGIN_CATALOG_MANIFEST')
    archive = buildZip({ 'repo/code.js': 'figma.closePlugin()' })
    await expectRejected('PLUGIN_CATALOG_MANIFEST')
    archive = buildZip({ 'repo/manifest.json': JSON.stringify(manifest) })
    await expectRejected('PLUGIN_CATALOG_UNUSABLE')
    archive = buildZip({ 'manifest.json': JSON.stringify(manifest), 'code.js': 'figma.closePlugin()', '../evil.js': 'bad' })
    await expectRejected('PLUGIN_CATALOG_ARCHIVE')
    archive = Buffer.from('not a zip archive')
    await expectRejected('PLUGIN_CATALOG_ARCHIVE')
    oversizedBase64 = 'A'.repeat(Math.ceil((PLUGIN_ZIP_BYTES * 4) / 3) + 16)
    await expectRejected('PLUGIN_CATALOG_DOWNLOAD')
    oversizedBase64 = null
    await assert.rejects(() => catalog.install({ source: 'figma', id: 'figma:0000000000000000' }), error => error.code === 'PLUGIN_CATALOG_UNAVAILABLE')
    await assert.rejects(() => catalog.install({ source: 'figma', id: 42 }), error => error.code === 'PLUGIN_CATALOG_INVALID')
  })
})

test('#5294 catalog installs an Include-like built GitHub release when the source archive is unbuilt', async () => {
  await withTempRoot(async (root) => {
    const manifest = {
      name: 'Include – Accessibility Annotations', id: '1208180794570801545', api: '1.0.0',
      main: 'dist/code.js', ui: 'dist/ui.html', editorType: ['figma', 'dev'], capabilities: ['inspect'],
      permissions: ['currentuser'], documentAccess: 'dynamic-page',
      networkAccess: { allowedDomains: ['https://include-analytics.ebaydesign.tech'] },
    }
    const builtCode = [
      'class IncludeSteps { #steps = []; static { this.version = 17; } add(step) { this.#steps.push(step); return this.#steps.length; } }',
      'const steps = new IncludeSteps();',
      'figma.showUI(__html__, { width: 700, height: 518, themeColors: true });',
      "figma.once('run', () => figma.ui.postMessage({ type: 'ready', count: steps.add('landmarks'), version: IncludeSteps.version }));",
    ].join('\n')
    const builtUi = '<!doctype html><html><body><div id="root">Include accessibility annotations</div><script>document.getElementById("root").dataset.ready="true";</script></body></html>'
    const prefix = 'figma-include-accessibility-annotations-78a2d31/'
    const archiveUrl = 'https://github.com/eBay/figma-include-accessibility-annotations/archive/HEAD.zip'
    const atomUrl = 'https://github.com/eBay/figma-include-accessibility-annotations/releases.atom'
    const assetsUrl = 'https://github.com/eBay/figma-include-accessibility-annotations/releases/expanded_assets/v17'
    const assetUrl = 'https://github.com/eBay/figma-include-accessibility-annotations/releases/download/v17/figma-include-accessibility-annotations_v17.zip'
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) {
        return Buffer.from(figmaMarkdown({
          title: 'Include', repo: 'eBay/figma-include-accessibility-annotations',
          license: '[APACHE LICENSE 2.0](https://github.com/eBay/figma-include-accessibility-annotations/blob/main/LICENSE)',
        }))
      }
      if (input.url === archiveUrl) {
        return buildZip({
          [`${prefix}manifest.json`]: JSON.stringify(manifest),
          [`${prefix}package.json`]: '{"version":"18"}',
          [`${prefix}src/code.js`]: "import { PLUGIN_HEIGHT } from '@/constants';\nfigma.showUI(__html__, { height: PLUGIN_HEIGHT });\n",
          [`${prefix}src/ui.js`]: "import * as React from 'react';\nexport function App() { return <div id=\"root\" />; }\n",
          [`${prefix}src/ui.html`]: '<!doctype html><html><body><div id="root"></div></body></html>',
        })
      }
      if (input.url === atomUrl) {
        return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><link rel="alternate" type="text/html" href="https://github.com/eBay/figma-include-accessibility-annotations/releases/tag/v17"/></entry></feed>`)
      }
      if (input.url === assetsUrl) {
        return Buffer.from([
          '<ul>',
          '<li><a href="/eBay/figma-include-accessibility-annotations/archive/refs/tags/v17.zip">Source code (zip)</a></li>',
          '<li><a href="/eBay/figma-include-accessibility-annotations/releases/download/v17/figma-include-accessibility-annotations_v17.zip">figma-include-accessibility-annotations_v17.zip</a></li>',
          '</ul>',
        ].join(''))
      }
      if (input.url === assetUrl) {
        return buildZip({
          'manifest.json': JSON.stringify(manifest),
          'dist/code.js': builtCode,
          'dist/ui.html': builtUi,
        })
      }
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'figma' })
    const item = listed.items[0]
    const result = await catalog.install({ source: 'figma', id: item.id })
    assert.deepEqual(result, {
      source: 'figma', id: item.id, pluginId: manifest.id, name: manifest.name,
    })
    const target = path.join(root, 'plugins', `catalog-figma-${item.id.slice('figma:'.length)}`)
    assert.equal(await readFile(path.join(target, 'dist', 'code.js'), 'utf8'), builtCode)
    assert.equal(await readFile(path.join(target, 'dist', 'ui.html'), 'utf8'), builtUi)
    await assert.rejects(() => lstat(path.join(target, 'src', 'code.js')))
    assert.ok(network.calls.some(call => call.url === assetUrl))
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), [manifest.id])
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(scanned.plugins)
    const files = (await host.read(enabled.grant, [manifest.main, manifest.ui])).files
    assert.equal(files[manifest.main], builtCode)
    assert.equal(files[manifest.ui], builtUi)
  })
})

test('#5294 catalog ignores a release asset for another manifest id and falls back to the source archive', async () => {
  await withTempRoot(async (root) => {
    const manifest = {
      name: 'Include-like source plugin', id: '5294.source.plugin', api: '1.0.0',
      main: 'dist/code.js', ui: 'dist/ui.html',
    }
    const prefix = 'include-like-main/'
    const archiveUrl = 'https://github.com/demo-owner/include-like/archive/HEAD.zip'
    const atomUrl = 'https://github.com/demo-owner/include-like/releases.atom'
    const assetsUrl = 'https://github.com/demo-owner/include-like/releases/expanded_assets/v1'
    const assetUrl = 'https://github.com/demo-owner/include-like/releases/download/v1/include-like.zip'
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown({ title: 'Include-like', repo: 'demo-owner/include-like' }))
      if (input.url === archiveUrl) {
        return buildZip({
          [`${prefix}manifest.json`]: JSON.stringify(manifest),
          [`${prefix}src/code.js`]: "figma.showUI(__html__);\n",
          [`${prefix}src/ui.html`]: '<p>Source UI</p>',
        })
      }
      if (input.url === atomUrl) {
        return Buffer.from(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><link rel="alternate" href="https://github.com/demo-owner/include-like/releases/tag/v1"/></entry></feed>`)
      }
      if (input.url === assetsUrl) {
        return Buffer.from('<a href="/demo-owner/include-like/releases/download/v1/include-like.zip">include-like.zip</a>')
      }
      if (input.url === assetUrl) {
        return buildZip({
          'manifest.json': JSON.stringify({ ...manifest, id: 'other.plugin' }),
          'dist/code.js': 'figma.closePlugin("wrong plugin")',
          'dist/ui.html': '<p>Wrong UI</p>',
        })
      }
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    await catalog.install({ source: 'figma', id: item.id })
    const target = path.join(root, 'plugins', `catalog-figma-${item.id.slice('figma:'.length)}`)
    assert.equal(await readFile(path.join(target, 'src', 'code.js'), 'utf8'), 'figma.showUI(__html__);\n')
    await assert.rejects(() => lstat(path.join(target, 'dist', 'code.js')))
  })
})

test('#5294 catalog uses bounded GitHub API release metadata when release pages are unavailable', async () => {
  await withTempRoot(async (root) => {
    const manifest = { name: 'Include-like API plugin', id: '5294.api.plugin', api: '1.0.0', main: 'dist/code.js', ui: 'dist/ui.html' }
    const prefix = 'include-like-main/'
    const archiveUrl = 'https://github.com/demo-owner/include-like/archive/HEAD.zip'
    const apiUrl = 'https://api.github.com/repos/demo-owner/include-like/releases/latest'
    const assetUrl = 'https://github.com/demo-owner/include-like/releases/download/v2/include-like.zip'
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown({ title: 'Include-like API', repo: 'demo-owner/include-like' }))
      if (input.url === archiveUrl) {
        return buildZip({
          [`${prefix}manifest.json`]: JSON.stringify(manifest),
          [`${prefix}src/code.js`]: 'figma.showUI(__html__);',
          [`${prefix}src/ui.html`]: '<p>Source UI</p>',
        })
      }
      if (input.url === apiUrl) {
        return Buffer.from(JSON.stringify({ assets: [{ browser_download_url: assetUrl }] }))
      }
      if (input.url === assetUrl) {
        return buildZip({
          'manifest.json': JSON.stringify(manifest),
          'dist/code.js': 'figma.showUI(__html__);',
          'dist/ui.html': '<p>Built UI</p>',
        })
      }
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    await catalog.install({ source: 'figma', id: item.id })
    const target = path.join(root, 'plugins', `catalog-figma-${item.id.slice('figma:'.length)}`)
    assert.equal(await readFile(path.join(target, 'dist', 'ui.html'), 'utf8'), '<p>Built UI</p>')
  })
})

test('#4926 catalog install rejects tar archives and conflicts and allows more than 32 local plugins', async () => {
  const tarEntries = [
    { identifier: 'com.example.tar', appcast: 'https://updates.example.test/tar.json', version: '1.0.0', title: 'Tar Plugin', description: 'Tar download', author: 'A' },
  ]
  await withTempRoot(async (root) => {
    const manifest = { name: 'Catalog Conflict', id: 'catalog.figma.conflict', api: '1.0.0', main: 'code.js' }
    const conflictNetwork = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown({ repo: 'conflict-owner/figma-conflict', title: 'Conflict Plugin' }))
      if (input.url === 'https://github.com/conflict-owner/figma-conflict/archive/HEAD.zip') {
        return buildZip({ 'conflict-HEAD/manifest.json': JSON.stringify(manifest), 'conflict-HEAD/code.js': 'figma.closePlugin()' })
      }
      throw new Error('Unexpected URL')
    })
    await writePluginFolder(path.join(root, 'plugins', 'manual-plugin'), {
      name: 'Manual Conflict', id: 'catalog.figma.conflict', api: '1.0.0', main: 'code.js',
    })
    const conflictCatalog = createPluginCatalog({ profileRoot: root, network: conflictNetwork })
    const conflictList = await conflictCatalog.list({ source: 'figma' })
    const conflictItem = conflictList.items.find(item => item.title === 'Conflict Plugin')
    await assert.rejects(() => conflictCatalog.install({ source: 'figma', id: conflictItem.id }), error => error.code === 'PLUGIN_CATALOG_CONFLICT')
    assert.ok((await readdir(path.join(root, 'plugins'))).includes('manual-plugin'))
    assert.equal((await readdir(root)).some(name => name.startsWith('.plugin-catalog-')), false)
  })

  await withTempRoot(async (root) => {
    for (let index = 0; index < 32; index++) {
      await writePluginFolder(path.join(root, 'plugins', `existing-${String(index).padStart(2, '0')}`), {
        name: `Existing ${index}`, id: `existing.plugin.${index}`, api: '1.0.0', main: 'code.js',
      })
    }
    const manifest = { name: 'Catalog Limit', id: 'catalog.figma.limit', api: '1.0.0', main: 'code.js' }
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown({ repo: 'limit-owner/figma-limit', title: 'Limit Plugin' }))
      if (input.url === 'https://github.com/limit-owner/figma-limit/archive/HEAD.zip') {
        return buildZip({ 'limit-HEAD/manifest.json': JSON.stringify(manifest), 'limit-HEAD/code.js': 'figma.closePlugin()' })
      }
      throw new Error('Unexpected URL')
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'figma' })
    const item = listed.items.find(entry => entry.title === 'Limit Plugin')
    const installed = await catalog.install({ source: 'figma', id: item.id })
    assert.equal(installed.pluginId, 'catalog.figma.limit')
    const hash16 = item.id.slice('figma:'.length)
    const target = path.join(root, 'plugins', `catalog-figma-${hash16}`)
    assert.equal(await readFile(path.join(target, 'code.js'), 'utf8'), 'figma.closePlugin()')
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.equal(scanned.plugins.length, 33)
    assert.ok(scanned.plugins.some(plugin => plugin.id === installed.pluginId))
    assert.equal((await readdir(root)).some(name => name.startsWith('.plugin-catalog-')), false)
    assert.equal((await readdir(path.join(root, 'plugins'))).length, 33)

    const tarRoot = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-tar-'))
    try {
      const tarCatalog = createPluginCatalog({
        profileRoot: tarRoot,
        network: makeNetwork(input => {
          if (input.url === SKETCH_URL) return Buffer.from(JSON.stringify(tarEntries))
          if (input.url === 'https://updates.example.test/tar.json') return Buffer.from(JSON.stringify({ downloadURL: 'https://downloads.example.test/plugin.tar.gz' }))
          throw new Error('Unexpected URL')
        }),
      })
      const tarList = await tarCatalog.list({ source: 'sketch' })
      await assert.rejects(() => tarCatalog.install({ source: 'sketch', id: tarList.items[0].id }), error => error.code === 'PLUGIN_CATALOG_ARCHIVE')
    } finally {
      await rm(tarRoot, { recursive: true, force: true })
    }
  })
})

test('catalog install replaces the same catalog folder and cleans staging on failure', async () => {
  await withTempRoot(async (root) => {
    const archiveUrl = 'https://github.com/replace-owner/figma-replace/archive/HEAD.zip'
    let manifest = { name: 'Replace Plugin', id: 'catalog.figma.replace', api: '1.0.0', main: 'code.js' }
    let code = "figma.closePlugin('version 1')"
    let extra = { 'repo-HEAD/old.js': 'old()' }
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown({ repo: 'replace-owner/figma-replace', title: 'Replace Plugin' }))
      if (input.url === archiveUrl) {
        return buildZip({
          'repo-HEAD/manifest.json': JSON.stringify(manifest),
          'repo-HEAD/code.js': code,
          ...extra,
        })
      }
      throw new Error('Unexpected URL')
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const listed = await catalog.list({ source: 'figma' })
    const item = listed.items[0]
    const hash16 = item.id.slice('figma:'.length)
    const folderName = `catalog-figma-${hash16}`
    const target = path.join(root, 'plugins', folderName)
    const first = await catalog.install({ source: 'figma', id: item.id })
    assert.equal(first.pluginId, 'catalog.figma.replace')
    assert.equal(await readFile(path.join(target, 'code.js'), 'utf8'), "figma.closePlugin('version 1')")
    assert.equal(await readFile(path.join(target, 'old.js'), 'utf8'), 'old()')

    code = "figma.closePlugin('version 2')"
    extra = {}
    const second = await catalog.install({ source: 'figma', id: item.id })
    assert.deepEqual(second, first)
    assert.deepEqual(await readdir(path.join(root, 'plugins')), [folderName])
    assert.equal(await readFile(path.join(target, 'code.js'), 'utf8'), "figma.closePlugin('version 2')")
    await assert.rejects(() => lstat(path.join(target, 'old.js')))
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
    assert.equal((await readdir(root)).some(name => name.startsWith('.catalog-backup-')), false)

    manifest = { name: 'Missing Entry', id: 'catalog.figma.replace', api: '1.0.0', main: 'missing.js' }
    await assert.rejects(() => catalog.install({ source: 'figma', id: item.id }), error => error.code === 'PLUGIN_CATALOG_UNUSABLE')
    assert.equal(await readFile(path.join(target, 'code.js'), 'utf8'), "figma.closePlugin('version 2')")
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
  })
})

function incoming({ status = 200, headers = {}, bytes = Buffer.from('ok') } = {}) {
  return Object.assign(Readable.from([bytes]), { statusCode: status, headers })
}

function fakeTransport(address, options, callback, handler) {
  const outgoing = new EventEmitter()
  outgoing.write = () => true
  outgoing.end = () => {
    const response = handler(address, options)
    if (response === undefined || response === null) return
    callback(incoming(response))
  }
  return outgoing
}

test('runtime network keeps its default domain policy and default limits', async () => {
  let requests = 0
  const network = createPluginRuntimeNetwork({
    lookup: async () => [{ address: PUBLIC_ADDRESS, family: 4 }],
    request: (address, options, callback) => {
      requests += 1
      return fakeTransport(address, options, callback, () => ({ bytes: Buffer.from('allowed') }))
    },
  })
  const response = await network.fetch({ url: 'https://cdn.example.test/x', method: 'GET' }, ['https://cdn.example.test'])
  assert.equal(response.status, 200)
  assert.equal(Buffer.from(response.base64, 'base64').toString('utf8'), 'allowed')
  await assert.rejects(
    () => network.fetch({ url: 'https://other.example.test/x', method: 'GET' }, ['https://cdn.example.test']),
    error => error.code === 'PLUGIN_NETWORK_DENIED' && /outside its network permissions/.test(error.message),
  )
  assert.equal(requests, 1)
  const oversized = createPluginRuntimeNetwork({
    lookup: async () => [{ address: PUBLIC_ADDRESS, family: 4 }],
    request: (address, options, callback) => fakeTransport(address, options, callback, () => ({
      headers: {}, bytes: Buffer.alloc(1024 * 1024 + 1),
    })),
  })
  await assert.rejects(
    () => oversized.fetch({ url: 'https://cdn.example.test/big', method: 'GET' }, ['https://cdn.example.test']),
    /exceeded 1 MiB/,
  )
})

test('explicit catalog origins enforce strict public HTTPS, pinned DNS, redirects, size and timeout', async () => {
  const calls = []
  const lookup = async host => {
    if (host === 'private.example.test') return [{ address: '10.0.0.5', family: 4 }]
    if (host === 'mixed.example.test') return [{ address: PUBLIC_ADDRESS, family: 4 }, { address: '127.0.0.1', family: 4 }]
    if (host === 'v6.example.test') return [{ address: '::1', family: 6 }]
    return [{ address: PUBLIC_ADDRESS, family: 4 }]
  }
  const transport = createPluginRuntimeNetwork({
    lookup,
    maxBodyBytes: 16,
    timeoutMs: 120,
    request: (address, options, callback) => {
      calls.push({ href: address.href, options })
      return fakeTransport(address, options, callback, () => {
        if (address.href === 'https://public.example.test/redirect') {
          return { status: 302, headers: { location: 'https://private.example.test/next' } }
        }
        if (address.href === 'https://public.example.test/redirect-ip') {
          return { status: 302, headers: { location: 'https://127.0.0.1/secret' } }
        }
        if (address.href === 'https://public.example.test/redirect-public') {
          return { status: 302, headers: { location: 'https://other.example.test/final' } }
        }
        if (address.href.startsWith('https://public.example.test/chain/')) {
          const step = Number(address.href.split('/').pop())
          return { status: 302, headers: { location: `https://public.example.test/chain/${step + 1}` } }
        }
        if (address.href === 'https://public.example.test/too-big-header') {
          return { status: 200, headers: { 'content-length': '17' }, bytes: Buffer.alloc(0) }
        }
        if (address.href === 'https://public.example.test/too-big-stream') {
          return { status: 200, headers: {}, bytes: Buffer.alloc(17) }
        }
        if (address.href === 'https://public.example.test/hang') return null
        return { status: 200, headers: {}, bytes: Buffer.from('ok') }
      })
    },
  })
  const origins = ['any', 'public', 'other', 'private', 'mixed', 'v6']
    .map(host => `https://${host}.example.test`)
  const network = { fetch: input => transport.fetch(input, origins) }
  await assert.rejects(() => network.fetch({ url: 'https://unlisted.example.test/file', method: 'GET' }))
  await assert.rejects(() => transport.fetch({ url: 'https://any.example.test/file', method: 'GET' }))
  assert.equal(calls.length, 0)
  assert.equal(isPublicHttpsUrl('https://public.example.test/path'), true)
  assert.equal(isPublicHttpsUrl('http://public.example.test/path'), false)
  assert.equal(isPublicHttpsUrl('https://127.0.0.1/path'), false)

  const allowed = await network.fetch({ url: 'https://any.example.test/file', method: 'GET' })
  assert.equal(Buffer.from(allowed.base64, 'base64').toString('utf8'), 'ok')
  assert.equal(allowed.url, 'https://any.example.test/file')
  const firstCall = calls.at(-1)
  assert.equal(firstCall.options.servername, 'any.example.test')
  assert.equal(firstCall.options.agent, false)
  assert.equal(firstCall.options.rejectUnauthorized, true)
  firstCall.options.lookup('any.example.test', {}, (error, address, family) => {
    assert.equal(error, null)
    assert.equal(address, PUBLIC_ADDRESS)
    assert.equal(family, 4)
  })

  for (const badUrl of [
    'http://any.example.test/file',
    'https://93.184.216.34/file',
    'https://[2606:2800:220:1:248:1893:25c8:1946]/file',
    'https://localhost/file',
    'https://printer.localhost/file',
    'https://metadata.google.internal/file',
    'https://user:pass@any.example.test/file',
    'https://any.example.test:8443/file',
  ]) {
    const before = calls.length
    await assert.rejects(() => network.fetch({ url: badUrl, method: 'GET' }), error => error.code === 'PLUGIN_NETWORK_DENIED')
    assert.equal(calls.length, before)
  }
  for (const host of ['private.example.test', 'mixed.example.test', 'v6.example.test']) {
    const before = calls.length
    await assert.rejects(() => network.fetch({ url: `https://${host}/file`, method: 'GET' }), error => error.code === 'PLUGIN_NETWORK_DENIED')
    assert.equal(calls.length, before)
  }

  const redirected = await network.fetch({ url: 'https://public.example.test/redirect-public', method: 'GET' })
  assert.equal(redirected.url, 'https://other.example.test/final')
  calls.length = 0
  await assert.rejects(() => network.fetch({ url: 'https://public.example.test/redirect', method: 'GET' }), error => error.code === 'PLUGIN_NETWORK_DENIED')
  assert.equal(calls.length, 1)
  calls.length = 0
  await assert.rejects(() => network.fetch({ url: 'https://public.example.test/redirect-ip', method: 'GET' }), error => error.code === 'PLUGIN_NETWORK_DENIED')
  assert.equal(calls.length, 1)

  await assert.rejects(
    () => network.fetch({ url: 'https://public.example.test/too-big-header', method: 'GET' }),
    /unavailable under its network policy/,
  )
  await assert.rejects(
    () => network.fetch({ url: 'https://public.example.test/too-big-stream', method: 'GET' }),
    /exceeded 16 bytes/,
  )

  const started = Date.now()
  await assert.rejects(() => network.fetch({ url: 'https://public.example.test/hang', method: 'GET' }))
  assert.ok(Date.now() - started < 2000)

  calls.length = 0
  await assert.rejects(() => network.fetch({ url: 'https://public.example.test/chain/0', method: 'GET' }), error => error.code === 'PLUGIN_NETWORK_DENIED')
  assert.equal(calls.length, 6)
})

test('plugin catalog IPC handlers validate strict payloads and rescan after install', async () => {
  await withTempRoot(async (root) => {
    const manifest = { name: 'Catalog Figma IPC', id: 'catalog.figma.ipc', api: '1.0.0', main: 'code.js' }
    const archiveUrl = 'https://github.com/ipc-owner/figma-ipc/archive/HEAD.zip'
    const network = makeNetwork(input => {
      if (input.url === FIGMA_URL) return Buffer.from(figmaMarkdown({ repo: 'ipc-owner/figma-ipc', title: 'Catalog Figma IPC' }))
      if (input.url === archiveUrl) {
        return buildZip({ 'ipc-HEAD/manifest.json': JSON.stringify(manifest), 'ipc-HEAD/code.js': 'figma.closePlugin()' })
      }
      throw new Error('Unexpected URL')
    })
    const handlers = new Map()
    const win = { isDestroyed: () => false, webContents: { send() {} } }
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => root },
      BrowserWindow: class extends EventEmitter {
        constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {}, send() {} }) }
        isDestroyed() { return false }
        loadURL() { return Promise.resolve() }
        close() { this.emit('closed') }
      },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } } } },
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => win,
      getProfileRoot: () => root,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
      catalogNetwork: network,
    })
    try {
      await assert.rejects(() => handlers.get('plugins-catalog')({ source: 'figma', url: 'https://evil.test/catalog.json' }), /Invalid desktop request/)
      await assert.rejects(() => handlers.get('plugins-catalog')({ source: 'evil' }), error => error.code === 'PLUGIN_CATALOG_INVALID')
      const listed = await handlers.get('plugins-catalog')({ source: 'figma' })
      assert.equal(listed.status, 'ok')
      assert.equal(listed.source, 'figma')
      assert.equal(listed.items.length, 1)
      const item = listed.items[0]
      await assert.rejects(() => handlers.get('plugins-install-catalog')({ source: 'figma', id: item.id, url: 'https://evil.test' }), /Invalid desktop request/)
      await assert.rejects(() => handlers.get('plugins-install-catalog')({ source: 'figma', id: 42 }), error => error.code === 'PLUGIN_CATALOG_INVALID')
      const installed = await handlers.get('plugins-install-catalog')({ source: 'figma', id: item.id })
      assert.deepEqual(installed, { status: 'ok', source: 'figma', id: item.id, pluginId: 'catalog.figma.ipc', name: 'Catalog Figma IPC' })
      assert.ok(desktopHost.getLocalPlugins().some(plugin => plugin.id === 'catalog.figma.ipc'))
    } finally {
      desktopHost.onWindowClosed()
      const closing = desktopHost.closeWatcher()
      assert.equal(desktopHost.closeWatcher(), closing)
      await closing
      const registry = JSON.parse(await readFile(path.join(root, 'plugin-storage-scopes.json'), 'utf8'))
      assert.equal(registry.declared.length, 1)
    }
    const preload = await readFile(new URL('../src/preload.cjs', import.meta.url), 'utf8')
    assert.ok(preload.includes("catalog: value => invoke('plugins-catalog', value)"))
    assert.ok(preload.includes("installCatalog: value => invoke('plugins-install-catalog', value)"))
  })
})

test('catalog error codes are localized in both interface languages without changing existing codes', () => {
  for (const code of CATALOG_ERROR_CODES) {
    const english = resultError({ code }, 'en')
    const chinese = resultError({ code }, 'zh-CN')
    assert.equal(english.code, code)
    assert.equal(chinese.code, code)
    assert.equal(english.status, 'error')
    assert.equal(chinese.status, 'error')
    assert.ok(english.message.length > 0 && english.message.length < 300)
    assert.ok(chinese.message.length > 0 && chinese.message.length < 300)
    assert.notEqual(english.message, chinese.message)
  }
  assert.equal(resultError({ code: 'PLUGIN_NETWORK_DENIED' }, 'en').message, 'The plugin request is outside its network permissions.')
})

test('#4938 catalog loads under transparent-proxy 198.18.0.0/15 DNS and surfaces PLUGIN_CATALOG_NETWORK_DENIED distinctly when blocked by policy', async () => {
  await withTempRoot(async root => {
    const proxyCatalog = createPluginCatalog({
      profileRoot: root,
      lookup: async () => [{ address: '198.18.128.5', family: 4 }],
      request(_address, _options, callback) {
        return Object.assign(new EventEmitter(), {
          end: () => callback(Object.assign(Readable.from([Buffer.from(figmaMarkdown({ title: 'Proxy Catalog' }), 'utf8')]), {
            statusCode: 200,
            headers: { 'content-type': 'text/markdown' },
          })),
        })
      },
    })
    const listed = await proxyCatalog.list({ source: 'figma' })
    assert.equal(listed.items.length, 1)
    assert.equal(listed.items[0].title, 'Proxy Catalog')

    const deniedCatalog = createPluginCatalog({
      profileRoot: root,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      request() { throw new Error('must not connect to loopback') },
    })
    await assert.rejects(
      () => deniedCatalog.list({ source: 'figma' }),
      error => error.code === 'PLUGIN_CATALOG_NETWORK_DENIED',
    )
    const zhDenied = resultError({ code: 'PLUGIN_CATALOG_NETWORK_DENIED' }, 'zh-CN')
    const zhNet = resultError({ code: 'PLUGIN_CATALOG_NETWORK' }, 'zh-CN')
    assert.notEqual(zhDenied.message, zhNet.message)
    assert.match(zhDenied.message, /安全策略|受限网段/)
  })
})

test('#5216 listed Sketch catalog installs from vendor appcast and download asset hosts with pinned public DNS', async () => {
  await withTempRoot(async (root) => {
    const entries = [{
      identifier: 'com.example.vendor-layers',
      appcast: 'https://updates.example.test/sketch/appcast.json',
      homepage: 'https://updates.example.test/sketch',
      version: '1.0.0',
      title: 'Vendor Layers',
      description: 'Listed Sketch plugin hosted by its vendor',
      author: 'Vendor',
    }]
    const appcastUrl = entries[0].appcast
    const downloadUrl = 'https://downloads.example.test/sketch/vendor-layers.zip'
    const archive = sketchZip({ prefix: 'VendorLayers.sketchplugin/', identifier: 'com.example.vendor-layers', name: 'Vendor Layers' })
    const lookups = []
    const requests = []
    const catalog = createPluginCatalog({
      profileRoot: root,
      lookup: async host => {
        lookups.push(host)
        return [{ address: PUBLIC_ADDRESS, family: 4 }]
      },
      request: (address, options, callback) => {
        requests.push({ href: address.href, servername: options.servername, rejectUnauthorized: options.rejectUnauthorized, lookup: options.lookup })
        return fakeTransport(address, options, callback, () => {
          if (address.href === SKETCH_URL) return { bytes: Buffer.from(JSON.stringify(entries)) }
          if (address.href === appcastUrl) return { bytes: Buffer.from(JSON.stringify({ downloadURL: downloadUrl })) }
          if (address.href === downloadUrl) return { bytes: archive }
          throw new Error(`Unexpected URL ${address.href}`)
        })
      },
    })
    const listed = await catalog.list({ source: 'sketch' })
    assert.equal(listed.items.length, 1)
    const item = listed.items[0]
    assert.equal(item.title, 'Vendor Layers')
    assert.equal(item.downloadable, true)
    const result = await catalog.install({ source: 'sketch', id: item.id })
    assert.deepEqual(result, { source: 'sketch', id: item.id, pluginId: 'com.example.vendor-layers', name: 'Vendor Layers' })
    const target = path.join(root, 'plugins', `catalog-sketch-${item.id.slice('sketch:'.length)}`)
    assert.match(await readFile(path.join(target, 'Contents', 'Sketch', 'script.cocoascript'), 'utf8'), /onRun/)
    assert.deepEqual(lookups.slice(0, 3), ['raw.githubusercontent.com', 'updates.example.test', 'downloads.example.test'])
    assert.deepEqual(requests.map(request => request.href), [SKETCH_URL, appcastUrl, downloadUrl])
    for (const request of requests) {
      const host = new URL(request.href).hostname
      assert.equal(request.servername, host)
      assert.equal(request.rejectUnauthorized, true)
      request.lookup(host, {}, (error, address, family) => {
        assert.equal(error, null)
        assert.equal(address, PUBLIC_ADDRESS)
        assert.equal(family, 4)
      })
    }
  })
})

test('#5216 catalog asset hosts fail closed on restricted DNS, unlisted redirects and blocked IP redirects', async () => {
  await withTempRoot(async (root) => {
    const entries = [{
      identifier: 'com.example.vendor-denied',
      appcast: 'https://updates.example.test/sketch/appcast.json',
      homepage: 'https://updates.example.test/denied',
      title: 'Vendor Denied',
      description: 'Vendor plugin used for policy denials',
    }]
    const appcastUrl = entries[0].appcast
    const downloadUrl = 'https://downloads.example.test/vendor.zip'
    const archive = sketchZip({ prefix: 'VendorDenied.sketchplugin/', identifier: 'com.example.vendor-denied', name: 'Vendor Denied' })
    async function attempt({ lookupFor = () => [{ address: PUBLIC_ADDRESS, family: 4 }], redirectFor = () => null } = {}) {
      const calls = []
      const catalog = createPluginCatalog({
        profileRoot: root,
        lookup: async host => lookupFor(host),
        request: (address, options, callback) => {
          calls.push(address.href)
          return fakeTransport(address, options, callback, () => {
            const location = redirectFor(address.href)
            if (location) return { status: 302, headers: { location }, bytes: Buffer.alloc(0) }
            if (address.href === SKETCH_URL) return { bytes: Buffer.from(JSON.stringify(entries)) }
            if (address.href.startsWith('https://updates.example.test/') && address.href.endsWith('/appcast.json')) {
              return { bytes: Buffer.from(JSON.stringify({ downloadURL: downloadUrl })) }
            }
            if (address.href === downloadUrl) return { bytes: archive }
            throw new Error(`Unexpected URL ${address.href}`)
          })
        },
      })
      const listed = await catalog.list({ source: 'sketch' })
      return { calls, install: () => catalog.install({ source: 'sketch', id: listed.items[0].id }) }
    }

    const restrictedAppcastDns = await attempt({
      lookupFor: host => host === 'updates.example.test'
        ? [{ address: '10.0.0.5', family: 4 }]
        : [{ address: PUBLIC_ADDRESS, family: 4 }],
    })
    await assert.rejects(restrictedAppcastDns.install, error => error.code === 'PLUGIN_CATALOG_NETWORK_DENIED')
    assert.deepEqual(restrictedAppcastDns.calls, [SKETCH_URL])

    const mixedDownloadDns = await attempt({
      lookupFor: host => host === 'downloads.example.test'
        ? [{ address: PUBLIC_ADDRESS, family: 4 }, { address: '127.0.0.1', family: 4 }]
        : [{ address: PUBLIC_ADDRESS, family: 4 }],
    })
    await assert.rejects(mixedDownloadDns.install, error => error.code === 'PLUGIN_CATALOG_NETWORK_DENIED')
    assert.deepEqual(mixedDownloadDns.calls, [SKETCH_URL, appcastUrl])

    const unlistedAppcastRedirect = await attempt({
      redirectFor: href => href === appcastUrl ? 'https://other.example.test/appcast.json' : null,
    })
    await assert.rejects(unlistedAppcastRedirect.install, error => error.code === 'PLUGIN_CATALOG_NETWORK_DENIED')
    assert.deepEqual(unlistedAppcastRedirect.calls, [SKETCH_URL, appcastUrl])

    const blockedDownloadRedirect = await attempt({
      redirectFor: href => href === downloadUrl ? 'https://127.0.0.1/secret.zip' : null,
    })
    await assert.rejects(blockedDownloadRedirect.install, error => error.code === 'PLUGIN_CATALOG_NETWORK_DENIED')
    assert.deepEqual(blockedDownloadRedirect.calls, [SKETCH_URL, appcastUrl, downloadUrl])

    const unlistedDownloadRedirect = await attempt({
      redirectFor: href => href === downloadUrl ? 'https://cdn.example.test/final.zip' : null,
    })
    await assert.rejects(unlistedDownloadRedirect.install, error => error.code === 'PLUGIN_CATALOG_NETWORK_DENIED')
    assert.deepEqual(unlistedDownloadRedirect.calls, [SKETCH_URL, appcastUrl, downloadUrl])

    const sameOriginAppcastRedirect = await attempt({
      redirectFor: href => href === appcastUrl ? 'https://updates.example.test/sketch/latest/appcast.json' : null,
    })
    const installed = await sameOriginAppcastRedirect.install()
    assert.equal(installed.pluginId, 'com.example.vendor-denied')
    assert.deepEqual(sameOriginAppcastRedirect.calls, [
      SKETCH_URL, appcastUrl, 'https://updates.example.test/sketch/latest/appcast.json', downloadUrl,
    ])
  })
})

test('#5216 catalog keeps GitHub archive redirects on host-owned origins', async () => {
  await withTempRoot(async (root) => {
    const entries = [{
      identifier: 'com.example.github-redirect',
      homepage: 'https://github.com/RedirectOrg/sketch-redirect',
      title: 'GitHub Redirect',
      description: 'Sketch plugin with GitHub archive fallback',
    }]
    const archiveUrl = 'https://github.com/RedirectOrg/sketch-redirect/archive/HEAD.zip'
    const codeloadUrl = 'https://codeload.github.com/RedirectOrg/sketch-redirect/zip/0123456789abcdef'
    const archive = sketchZip({ prefix: 'sketch-redirect-HEAD/', identifier: 'com.example.github-redirect', name: 'GitHub Redirect' })
    const calls = []
    const catalog = createPluginCatalog({
      profileRoot: root,
      lookup: async () => [{ address: PUBLIC_ADDRESS, family: 4 }],
      request: (address, options, callback) => {
        calls.push(address.href)
        return fakeTransport(address, options, callback, () => {
          if (address.href === SKETCH_URL) return { bytes: Buffer.from(JSON.stringify(entries)) }
          if (address.href === archiveUrl) return { status: 302, headers: { location: codeloadUrl }, bytes: Buffer.alloc(0) }
          if (address.href === codeloadUrl) return { bytes: archive }
          throw new Error(`Unexpected URL ${address.href}`)
        })
      },
    })
    const listed = await catalog.list({ source: 'sketch' })
    const installed = await catalog.install({ source: 'sketch', id: listed.items[0].id })
    assert.equal(installed.pluginId, 'com.example.github-redirect')
    assert.deepEqual(calls, [SKETCH_URL, archiveUrl, codeloadUrl])
  })
})

test('#5608 catalog GitHub repo archive selects unique built Sketch bundle over shallower src/manifest', async () => {
  await withTempRoot(async (root) => {
    const entries = [{
      identifier: 'com.maxkonovalov.isometry',
      homepage: 'https://github.com/maxkonovalov/Isometry',
      version: '2.0.0',
      title: 'Isometry',
      description: 'Create isometric projections from layers',
      author: 'Max Konovalov',
    }]
    const prefix = 'Isometry-20dbf2fbf83f43451cf1182596bb62c0c642dbc6/'
    const sourceManifest = JSON.stringify({
      ...sketchManifest('com.maxkonovalov.isometry', 'Isometry'),
      commands: [{ name: 'Create Top', identifier: 'create-top', script: './plugin.js', handler: 'onCreateTop' }],
    })
    const builtScript = 'function onCreateTop() { figma.closePlugin() }\n'
    const builtManifest = JSON.stringify({
      name: 'Isometry',
      identifier: 'com.maxkonovalov.isometry',
      version: '2.0.0',
      commands: [{ name: 'Create Top', identifier: 'create-top', script: './__plugin.js', handler: 'onCreateTop' }],
    })
    const icon = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const archive = buildZip({
      [`${prefix}src/manifest.json`]: sourceManifest,
      [`${prefix}src/plugin.js`]: "import { project } from './transform'\nexport function onCreateTop() { project() }\n",
      [`${prefix}src/transform.js`]: 'export function project() {}\n',
      [`${prefix}Isometry.sketchplugin/Contents/Sketch/manifest.json`]: builtManifest,
      [`${prefix}Isometry.sketchplugin/Contents/Sketch/__plugin.js`]: builtScript,
      [`${prefix}Isometry.sketchplugin/Contents/Resources/icon.png`]: icon,
    })
    const archiveUrl = 'https://github.com/maxkonovalov/Isometry/archive/HEAD.zip'
    const network = makeNetwork(input => {
      if (input.url === SKETCH_URL) return Buffer.from(JSON.stringify(entries))
      if (input.url === archiveUrl) return archive
      throw new Error(`Unexpected URL ${input.url}`)
    })
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'sketch' })).items[0]
    const result = await catalog.install({ source: 'sketch', id: item.id })
    assert.deepEqual(result, { source: 'sketch', id: item.id, pluginId: 'com.maxkonovalov.isometry', name: 'Isometry' })
    const target = path.join(root, 'plugins', `catalog-sketch-${item.id.slice('sketch:'.length)}`)
    assert.equal(await readFile(path.join(target, 'Contents', 'Sketch', '__plugin.js'), 'utf8'), builtScript)
    assert.deepEqual(await readFile(path.join(target, 'Contents', 'Resources', 'icon.png')), icon)
    await assert.rejects(() => lstat(path.join(target, 'manifest.json')))
    await assert.rejects(() => lstat(path.join(target, 'plugin.js')))
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), ['com.maxkonovalov.isometry'])
    assert.deepEqual(scanned.plugins[0].sketchFiles, ['__plugin.js'])
    assert.deepEqual(scanned.plugins[0].sketchResources, ['icon.png'])
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-catalog-')), [])
  })
})

test('#5343 unresolved source fallback fails installation before replacing a working release', async () => {
  const manifest = { name: 'Unbuilt Source Controller', id: '5343.source-readiness', api: '1.0.0',
    main: 'dist/code.js', ui: 'dist/ui.html' }
  const repo = 'https://github.com/demo-owner/unbuilt-source'
  const assetUrl = repo + '/releases/download/v1/built.zip'
  const main = 'figma.showUI(__html__);'
  const ui = '<p>Working installed panel</p>'
  let releaseAvailable = true
  const network = makeNetwork(input => {
    if (input.url === FIGMA_URL)
      return Buffer.from(figmaMarkdown({ repo: 'demo-owner/unbuilt-source' }))
    if (input.url === repo + '/archive/HEAD.zip') {
      return buildZip({
        'source-main/manifest.json': JSON.stringify(manifest),
        'source-main/src/code.js': "import { required } from 'unavailable-runtime-module';\nfigma.showUI(__html__, { width: required });",
        'source-main/src/ui.html': '<p>Unbuilt source panel</p>',
      })
    }
    if (releaseAvailable && input.url === 'https://api.github.com/repos/demo-owner/unbuilt-source/releases/latest')
      return Buffer.from(JSON.stringify({ assets: [{ browser_download_url: assetUrl }] }))
    if (releaseAvailable && input.url === assetUrl)
      return buildZip({ 'manifest.json': JSON.stringify(manifest), 'dist/code.js': main, 'dist/ui.html': ui })
    throw new Error('Release unavailable')
  })
  await withTempRoot(async (root) => {
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    const install = () => catalog.install({ source: 'figma', id: item.id })
    const target = path.join(root, 'plugins', `catalog-figma-${item.id.slice('figma:'.length)}`)
    assert.equal((await install()).pluginId, manifest.id)
    releaseAvailable = false
    await assert.rejects(install, error => error.code === 'PLUGIN_CATALOG_UNUSABLE')
    assert.equal(await readFile(path.join(target, 'dist/code.js'), 'utf8'), main)
    assert.equal(await readFile(path.join(target, 'dist/ui.html'), 'utf8'), ui)
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), [manifest.id])
    assert.ok((await readdir(root)).every(name => !name.startsWith('.plugin-catalog-')))
  })
  await withTempRoot(async root => {
    const catalog = createPluginCatalog({ profileRoot: root, network })
    const item = (await catalog.list({ source: 'figma' })).items[0]
    await assert.rejects(catalog.install({ source: 'figma', id: item.id }),
      error => error.code === 'PLUGIN_CATALOG_UNUSABLE')
    assert.deepEqual((await scanDeclaredPlugins(path.join(root, 'plugins'))).plugins, [])
    assert.ok((await readdir(root)).every(name => !name.startsWith('.plugin-catalog-')))
  })
})
