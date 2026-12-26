import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { parseSketchPluginCatalog } from '../src/plugin-catalog.mjs'
import { PLUGIN_SKETCH_DEBUG_SOURCEMAP_FILE_BYTES, isVerifiedSketchDebugSourceMapBytes } from '../src/sketch-debug-sourcemap.mjs'

const SKETCH_CATALOG_URL = 'https://raw.githubusercontent.com/sketchplugins/plugin-directory/master/plugins.json'

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [nameText, raw] of Object.entries(entries)) {
    const name = Buffer.from(nameText, 'utf8')
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30 + name.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    name.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + name.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    name.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

function catalogFolderForTitle(entries, title) {
  const parsed = parseSketchPluginCatalog(entries, 'sketch')
  const item = parsed.items.find(entry => entry.title === title)
  assert.ok(item, `Missing catalog item ${title}`)
  return `catalog-sketch-${item.id.slice('sketch:'.length)}`
}

function validSourceMapBytes(file, minBytes) {
  const base = { version: 3, file, sources: [`src/${file}`], names: ['a'], mappings: '' }
  const pad = Math.max(8, minBytes - Buffer.byteLength(JSON.stringify(base), 'utf8'))
  const mappings = 'AAAA;'.repeat(Math.ceil(pad / 5)).slice(0, pad)
  return Buffer.from(JSON.stringify({ ...base, mappings }), 'utf8')
}

async function seedLegacySketchFolder(pluginsDir, folderName, manifest, scripts) {
  const sketchDir = path.join(pluginsDir, folderName, 'Contents', 'Sketch')
  await mkdir(sketchDir, { recursive: true })
  await writeFile(path.join(sketchDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  for (const [name, content] of Object.entries(scripts)) {
    await writeFile(path.join(sketchDir, name), content, 'utf8')
  }
}

function createHostHarness(profileRoot, fetchImpl) {
  const handlers = new Map()
  const sent = []
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
  }
  const host = createDesktopPluginHost({
    app: { getPath: () => profileRoot },
    BrowserWindow: class {},
    dialog: {},
    ipcMain: { on: () => {} },
    session: {},
    here: profileRoot,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: {},
    getBackend: () => ({ request: async () => null }),
    getWindow: () => fakeWindow,
    getProfileRoot: () => profileRoot,
    getInterfaceLocale: () => 'zh-CN',
    getInterfaceMode: () => 'sketch',
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
    catalogNetwork: { fetch: fetchImpl },
  })
  return { host, handlers, sent }
}

test('#5344/#5345/#5346 hydrates missing Contents/Resources for legacy catalog-sketch installs on first read while keeping startup offline and excluding 6 MiB debug source maps', async () => {
  assert.equal(PLUGIN_SKETCH_DEBUG_SOURCEMAP_FILE_BYTES, 8 * 1024 * 1024)
  const bigMap = validSourceMapBytes('resources_index.js', 5_500_000)
  assert.equal(isVerifiedSketchDebugSourceMapBytes('resources_index.js.map', bigMap), true)

  const profileRoot = await mkdtemp(path.join(tmpdir(), 'futureox-5344-5346-'))
  const pluginsDir = path.join(profileRoot, 'plugins')
  const requestedUrls = []
  try {
    const catalogEntries = [
      {
        title: 'Glyph Palette',
        name: 'glyph-palette',
        appcast: 'https://updates.example.test/glyph.json',
        homepage: 'https://updates.example.test/glyph',
        version: '1.5.9',
        description: 'Icons',
      },
      {
        title: 'Color Blindless',
        name: 'color-blindless',
        appcast: 'https://updates.example.test/color.xml',
        homepage: 'https://github.com/example/color-blindless',
        version: '1.0.1',
        description: 'Simulator',
      },
      {
        title: 'IMVIA Creative Bridge',
        name: 'imvia-downloads',
        identifier: 'com.imvia.creative-bridge.sketch',
        appcast: 'https://updates.example.test/imvia.json',
        homepage: 'https://github.com/example/imvia-downloads',
        version: '0.4.2',
        description: 'Bridge',
      },
      {
        title: 'Script Only Utility',
        name: 'script-only-util',
        appcast: 'https://updates.example.test/script-only.json',
        homepage: 'https://updates.example.test/script-only',
        version: '1.0.0',
        description: 'No panel',
      },
    ]

    const glyphFolder = catalogFolderForTitle(catalogEntries, 'Glyph Palette')
    const colorFolder = catalogFolderForTitle(catalogEntries, 'Color Blindless')
    const imviaFolder = catalogFolderForTitle(catalogEntries, 'IMVIA Creative Bridge')
    const scriptOnlyFolder = catalogFolderForTitle(catalogEntries, 'Script Only Utility')

    const glyphManifestV1 = {
      name: 'Glyph Palette',
      identifier: 'studio.workingon.glyph-palette',
      version: '1.5.4',
      icon: 'icon.png',
      // Untrusted manifest appcast must never be fetched directly.
      appcast: 'https://evil.example.test/hijack.json',
      commands: [
        { name: 'Open Plugin', identifier: 'openPlugin', script: 'main.js', handler: 'onOpen' },
        { name: 'About', identifier: 'about', script: 'main.js', handler: 'onAbout' },
      ],
    }
    const glyphManifestV2 = { ...glyphManifestV1, version: '1.5.9' }
    const colorManifest = {
      name: 'color-blindless',
      identifier: 'color-blindless',
      version: '1.0.1',
      commands: [{ name: 'Preview', identifier: 'preview', script: '__my-command.js', handlers: { run: 'onRun' } }],
    }
    const imviaManifest = {
      name: 'IMVIA Creative Bridge',
      identifier: 'com.imvia.creative-bridge.sketch',
      version: '0.4.2',
      commands: [{ name: 'Open IMVIA Creative Bridge', identifier: 'open', script: 'main.js', handlers: { run: 'onRun' } }],
    }
    const scriptOnlyManifest = {
      name: 'Script Only Utility',
      identifier: 'com.example.script-only',
      version: '1.0.0',
      commands: [{ name: 'Run', identifier: 'run', script: 'script.js', handler: 'onRun' }],
    }
    const customManifest = {
      name: 'Custom Local Sketch',
      identifier: 'com.example.custom-local',
      version: '1.0.0',
      icon: 'icon.png',
      commands: [{ name: 'Open', identifier: 'open', script: 'main.js', handler: 'onRun' }],
    }

    await seedLegacySketchFolder(pluginsDir, glyphFolder, glyphManifestV1, {
      'main.js': 'function onOpen(c){ return c.scriptPath + "/Contents/Resources/ui/dist/index.html" }',
    })
    await seedLegacySketchFolder(pluginsDir, colorFolder, colorManifest, {
      '__my-command.js': 'function onRun(){ return "Contents/Resources/_webpack_resources/panel.html" }',
    })
    await seedLegacySketchFolder(pluginsDir, imviaFolder, imviaManifest, {
      'main.js': 'function onRun(){ return __command.pluginBundle().urlForResourceNamed("ui.html") }',
    })
    await seedLegacySketchFolder(pluginsDir, scriptOnlyFolder, scriptOnlyManifest, {
      'script.js': 'function onRun(){ return "pure-script" }',
    })
    await seedLegacySketchFolder(pluginsDir, 'custom-local-sketch', customManifest, {
      'main.js': 'function onRun(){ return __command.pluginBundle().urlForResourceNamed("panel.html") }',
    })

    const responses = new Map([
      [SKETCH_CATALOG_URL, Buffer.from(JSON.stringify(catalogEntries), 'utf8')],
      ['https://updates.example.test/glyph.json', Buffer.from(JSON.stringify({ downloadURL: 'https://downloads.example.test/glyph.zip' }))],
      ['https://downloads.example.test/glyph.zip', buildZip({
        'glyph-palette.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(glyphManifestV2),
        'glyph-palette.sketchplugin/Contents/Sketch/main.js': 'function onOpen(c){ return "v1.5.9:" + c.scriptPath }',
        'glyph-palette.sketchplugin/Contents/Resources/icon.png': Buffer.from([137, 80, 78, 71]),
        'glyph-palette.sketchplugin/Contents/Resources/ui/dist/index.html': '<!doctype html><html><body>Glyph Palette 1.5.9</body></html>',
      })],
      ['https://updates.example.test/color.xml', Buffer.from('<rss><channel><item><enclosure url="https://downloads.example.test/color.zip"/></item></channel></rss>')],
      ['https://downloads.example.test/color.zip', buildZip({
        'color-blindless.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(colorManifest),
        'color-blindless.sketchplugin/Contents/Sketch/__my-command.js': 'function onRun(){ return "color-ready" }',
        'color-blindless.sketchplugin/Contents/Resources/_webpack_resources/panel.html': '<!doctype html><html><body><script src="../resources_index.js"></script></body></html>',
        'color-blindless.sketchplugin/Contents/Resources/resources_index.js': 'window.__colorReady = true;',
        'color-blindless.sketchplugin/Contents/Resources/resources_index.js.map': bigMap,
      })],
      ['https://updates.example.test/imvia.json', Buffer.from(JSON.stringify({ downloadURL: 'https://downloads.example.test/imvia.zip' }))],
      ['https://downloads.example.test/imvia.zip', buildZip({
        'IMVIA.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(imviaManifest),
        'IMVIA.sketchplugin/Contents/Sketch/main.js': 'function onRun(){ return "imvia-ready" }',
        'IMVIA.sketchplugin/Contents/Resources/ui.html': '<!doctype html><html><body>IMVIA UI</body></html>',
      })],
    ])

    const { host, handlers } = createHostHarness(profileRoot, async ({ url }) => {
      requestedUrls.push(url)
      const data = responses.get(url)
      if (!data) throw new Error(`Unexpected URL ${url}`)
      return { status: 200, headers: {}, url, base64: data.toString('base64') }
    })

    try {
      // 1. Startup / plugins-list must remain strictly offline (0 network requests).
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(listed.status, 'ok')
      assert.equal(requestedUrls.length, 0)
      const byId = new Map(listed.plugins.map(plugin => [plugin.id, plugin]))
      assert.deepEqual(byId.get('studio.workingon.glyph-palette').sketchResources, [])
      assert.deepEqual(byId.get('color-blindless').sketchResources, [])
      assert.deepEqual(byId.get('com.imvia.creative-bridge.sketch').sketchResources, [])

      // 2. Non-catalog local Sketch folder and pure script-only catalog plugin never hit the network.
      const customRead = await handlers.get('plugins-read')({ grant: byId.get('com.example.custom-local').grant, paths: ['main.js'] })
      assert.equal(customRead.status, 'ok')
      assert.equal(customRead.sketchResources, undefined)
      const scriptOnlyRead = await handlers.get('plugins-read')({ grant: byId.get('com.example.script-only').grant, paths: ['script.js'] })
      assert.equal(scriptOnlyRead.status, 'ok')
      assert.equal(scriptOnlyRead.sketchResources, undefined)
      assert.equal(requestedUrls.length, 0)

      // 3. First read of legacy Glyph Palette hydrates Contents/Resources atomically, keeps the same grant, and never touches manifest.appcast.
      const glyphGrant = byId.get('studio.workingon.glyph-palette').grant
      // Exercise catalog rescans across the folder swap without relying on
      // the platform watcher's debounce interval to hit the race.
      const [glyphRead] = await Promise.all([
        handlers.get('plugins-read')({ grant: glyphGrant, paths: ['main.js'] }),
        (async () => {
          for (let i = 0; i < 8; i++) {
            const snapshot = await handlers.get('plugins-list')(undefined)
            assert.equal(snapshot.plugins.find(plugin => plugin.id === 'studio.workingon.glyph-palette')?.grant, glyphGrant)
          }
        })(),
      ])
      assert.equal(glyphRead.status, 'ok')
      assert.match(glyphRead.files['main.js'], /v1\.5\.9/)
      assert.deepEqual(glyphRead.sketchResources, ['icon.png', 'ui/dist/index.html'])
      assert.equal(JSON.parse(glyphRead.manifestText).version, '1.5.9')
      assert.equal(requestedUrls.some(url => url.includes('evil.example.test')), false)
      const glyphRes = await handlers.get('plugins-read-resources')({ grant: glyphGrant, paths: ['ui/dist/index.html'] })
      assert.equal(Buffer.from(glyphRes.files['ui/dist/index.html'], 'base64').toString('utf8'), '<!doctype html><html><body>Glyph Palette 1.5.9</body></html>')

      // 4. First read of legacy color-blindless hydrates panel + script while excluding the 5.5 MiB verified debug source map from disk and runtime resources.
      const colorGrant = byId.get('color-blindless').grant
      const colorRead = await handlers.get('plugins-read')({ grant: colorGrant, paths: ['__my-command.js'] })
      assert.equal(colorRead.status, 'ok')
      assert.deepEqual(colorRead.sketchResources, ['_webpack_resources/panel.html', 'resources_index.js'])
      await assert.rejects(() => lstat(path.join(pluginsDir, colorFolder, 'Contents', 'Resources', 'resources_index.js.map')))
      const colorRes = await handlers.get('plugins-read-resources')({ grant: colorGrant, paths: ['_webpack_resources/panel.html', 'resources_index.js'] })
      assert.match(Buffer.from(colorRes.files['resources_index.js'], 'base64').toString('utf8'), /__colorReady/)

      // 5. First read of legacy IMVIA Creative Bridge hydrates ui.html on the same grant.
      const imviaGrant = byId.get('com.imvia.creative-bridge.sketch').grant
      const imviaRead = await handlers.get('plugins-read')({ grant: imviaGrant, paths: ['main.js'] })
      assert.equal(imviaRead.status, 'ok')
      assert.deepEqual(imviaRead.sketchResources, ['ui.html'])
      const imviaRes = await handlers.get('plugins-read-resources')({ grant: imviaGrant, paths: ['ui.html'] })
      assert.equal(Buffer.from(imviaRes.files['ui.html'], 'base64').toString('utf8'), '<!doctype html><html><body>IMVIA UI</body></html>')

      // 6. Subsequent reads are 100% local with zero network requests.
      const networkCountAfterHydration = requestedUrls.length
      const glyphSecondRead = await handlers.get('plugins-read')({ grant: glyphGrant, paths: ['main.js'] })
      assert.equal(glyphSecondRead.status, 'ok')
      assert.equal(glyphSecondRead.sketchResources, undefined)
      assert.equal(requestedUrls.length, networkCountAfterHydration)
    } finally {
      await host.closeWatcher()
      host.onWindowClosed()
    }
  } finally {
    await rm(profileRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#5344/#5345/#5346 legacy repair fails closed on manifest id mismatch or offline network without touching installed files', async () => {
  const profileRoot = await mkdtemp(path.join(tmpdir(), 'futureox-5344-failclosed-'))
  const pluginsDir = path.join(profileRoot, 'plugins')
  let fetchCalls = 0
  try {
    const mismatchEntries = [
      {
        title: 'Mismatch Plugin',
        name: 'mismatch-plugin',
        appcast: 'https://updates.example.test/mismatch.json',
        homepage: 'https://updates.example.test/mismatch',
      },
      {
        title: 'Offline Plugin',
        name: 'offline-plugin',
        appcast: 'https://updates.example.test/offline.json',
        homepage: 'https://updates.example.test/offline',
      },
    ]
    const mismatchFolder = catalogFolderForTitle(mismatchEntries, 'Mismatch Plugin')
    const offlineFolder = catalogFolderForTitle(mismatchEntries, 'Offline Plugin')

    await seedLegacySketchFolder(pluginsDir, mismatchFolder, {
      name: 'Mismatch Plugin',
      identifier: 'com.example.expected-id',
      icon: 'icon.png',
      commands: [{ name: 'Open', identifier: 'open', script: 'main.js', handler: 'onRun' }],
    }, { 'main.js': 'function onRun(){ return "original-mismatch-script" }' })
    await seedLegacySketchFolder(pluginsDir, offlineFolder, {
      name: 'Offline Plugin',
      identifier: 'com.example.offline-id',
      icon: 'icon.png',
      commands: [{ name: 'Open', identifier: 'open', script: 'main.js', handler: 'onRun' }],
    }, { 'main.js': 'function onRun(){ return "original-offline-script" }' })

    const { host, handlers } = createHostHarness(profileRoot, async ({ url }) => {
      fetchCalls += 1
      if (url === SKETCH_CATALOG_URL) {
        return { status: 200, headers: {}, url, base64: Buffer.from(JSON.stringify(mismatchEntries)).toString('base64') }
      }
      if (url === 'https://updates.example.test/mismatch.json') {
        return { status: 200, headers: {}, url, base64: Buffer.from(JSON.stringify({ downloadURL: 'https://downloads.example.test/mismatch.zip' })).toString('base64') }
      }
      if (url === 'https://downloads.example.test/mismatch.zip') {
        const wrongZip = buildZip({
          'Wrong.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify({
            name: 'Spoofed',
            identifier: 'com.example.DIFFERENT-id',
            commands: [{ name: 'Open', identifier: 'open', script: 'main.js', handler: 'onRun' }],
          }),
          'Wrong.sketchplugin/Contents/Sketch/main.js': 'function onRun(){ return "spoofed" }',
          'Wrong.sketchplugin/Contents/Resources/ui.html': '<html>spoofed</html>',
        })
        return { status: 200, headers: {}, url, base64: wrongZip.toString('base64') }
      }
      throw new Error('offline')
    })

    try {
      const listed = await handlers.get('plugins-list')(undefined)
      const byId = new Map(listed.plugins.map(plugin => [plugin.id, plugin]))

      const mismatchRead = await handlers.get('plugins-read')({ grant: byId.get('com.example.expected-id').grant, paths: ['main.js'] })
      assert.equal(mismatchRead.status, 'ok')
      assert.equal(mismatchRead.sketchResources, undefined)
      assert.equal(mismatchRead.files['main.js'], 'function onRun(){ return "original-mismatch-script" }')
      await assert.rejects(() => lstat(path.join(pluginsDir, mismatchFolder, 'Contents', 'Resources')))

      const offlineGrant = byId.get('com.example.offline-id').grant
      const offlineRead1 = await handlers.get('plugins-read')({ grant: offlineGrant, paths: ['main.js'] })
      assert.equal(offlineRead1.status, 'ok')
      assert.equal(offlineRead1.files['main.js'], 'function onRun(){ return "original-offline-script" }')
      assert.equal(await readFile(path.join(pluginsDir, offlineFolder, 'Contents', 'Sketch', 'main.js'), 'utf8'), 'function onRun(){ return "original-offline-script" }')
      const callsAfterFirstOffline = fetchCalls
      // Repeated offline clicks in the same session do not hammer the network again.
      const offlineRead2 = await handlers.get('plugins-read')({ grant: offlineGrant, paths: ['main.js'] })
      assert.equal(offlineRead2.status, 'ok')
      assert.equal(fetchCalls, callsAfterFirstOffline)
    } finally {
      await host.closeWatcher()
      host.onWindowClosed()
    }
  } finally {
    await rm(profileRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
