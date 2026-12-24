import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { createPluginCatalog, parseFigmaPluginCatalog } from '../src/plugin-catalog.mjs'
import { PLUGIN_UI_BYTES, createPluginDirectoryHost, scanDeclaredPlugins } from '../src/plugin-package.mjs'
import { validatePluginJavaScript } from '../src/plugin-source.mjs'
import { wrapPluginUiDocument } from '../src/plugin-ui.mjs'

const FIGMA_CATALOG_URL = 'https://raw.githubusercontent.com/figma/community-resources/main/plugins/README.md'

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

const CATALOG_MARKDOWN = `
## Plugins

### Accessibility

#### Include

[SOURCE CODE](https://github.com/eBay/figma-include-accessibility-annotations) · [PLUGIN](https://www.figma.com/community/plugin/1208180794570801545/include) · [APACHE LICENSE 2.0](https://github.com/eBay/figma-include-accessibility-annotations/blob/main/LICENSE)

Accessibility annotations plugin.

---

#### zebra

[SOURCE CODE](https://github.com/danhollick/zebra) · [PLUGIN](https://www.figma.com/community/plugin/806578669827234193/zebra) · MIT

APCA perceptual contrast checker.

---

#### Unbuilt External

[SOURCE CODE](https://github.com/example/unbuilt-external) · [PLUGIN](https://www.figma.com/community/plugin/999999999999999999/unbuilt-external) · MIT

Unbuilt npm plugin without release assets.
`

const ZEBRA_MANIFEST = {
  name: 'zebra',
  id: '806578669827234193',
  api: '1.0.0',
  main: 'dist/code.js',
  ui: 'dist/index.html',
  editorType: ['figma'],
}

const ZEBRA_RAW_MAIN = `import chroma from 'chroma-js'
import { getApcaContrast } from './getApcaContrast'
figma.showUI(__html__, { width: 480, height: 195 })
`

const ZEBRA_RAW_UI = `<!doctype html><html><body><div id="root"></div><script type="module" src="./main.jsx"></script></body></html>`

const INCLUDE_MANIFEST = {
  name: 'Include – Accessibility Annotations',
  id: '1208180794570801545',
  api: '1.0.0',
  main: 'dist/code.js',
  ui: 'dist/ui.html',
  editorType: ['figma', 'dev'],
  capabilities: ['inspect'],
}

function catalogFolderForTitle(title) {
  const parsed = parseFigmaPluginCatalog(CATALOG_MARKDOWN, 'figma')
  const item = parsed.items.find(entry => entry.title === title)
  assert.ok(item, `Missing catalog item ${title}`)
  return { id: item.id, folder: `catalog-figma-${item.id.slice('figma:'.length)}` }
}

async function seedFolder(rootDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(rootDir, ...rel.split('/'))
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
}

function createHostHarness(profileRoot, fetchImpl) {
  const handlers = new Map()
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: { send: () => {} },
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
    getInterfaceMode: () => 'figma',
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
    catalogNetwork: { fetch: fetchImpl },
  })
  return { host, handlers }
}

test('#5341 zebra fresh catalog install materializes offline APCA main/UI and already-installed unbuilt catalog-figma zebra reads offline while non-catalog stays fail-closed', async () => {
  const profileRoot = await mkdtemp(path.join(tmpdir(), 'futureox-5341-zebra-'))
  try {
    const zebraZip = buildZip({
      'zebra-main/manifest.json': JSON.stringify(ZEBRA_MANIFEST),
      'zebra-main/plugin-src/code.js': ZEBRA_RAW_MAIN,
      'zebra-main/ui-src/index.html': ZEBRA_RAW_UI,
    })
    const zebraCatalog = catalogFolderForTitle('zebra')
    const catalog = createPluginCatalog({
      profileRoot,
      network: {
        async fetch({ url }) {
          if (url === FIGMA_CATALOG_URL) return { status: 200, headers: {}, url, base64: Buffer.from(CATALOG_MARKDOWN).toString('base64') }
          if (url === 'https://github.com/danhollick/zebra/archive/HEAD.zip') return { status: 200, headers: {}, url, base64: zebraZip.toString('base64') }
          return { status: 404, headers: {}, url, base64: '' }
        },
      },
    })
    const installed = await catalog.install({ source: 'figma', id: zebraCatalog.id })
    assert.equal(installed.pluginId, '806578669827234193')
    assert.equal(installed.name, 'zebra')

    const installedDir = path.join(profileRoot, 'plugins', zebraCatalog.folder)
    const builtMain = await readFile(path.join(installedDir, 'dist', 'code.js'), 'utf8')
    const builtUi = await readFile(path.join(installedDir, 'dist', 'index.html'), 'utf8')
    await validatePluginJavaScript(builtMain)
    assert.doesNotThrow(() => wrapPluginUiDocument(builtUi, { maxUiBytes: PLUGIN_UI_BYTES }))
    assert.match(builtMain, /getApcaContrast/)
    assert.match(builtUi, /APCA/)
    // Issue #6133: the built-in contrast plugin uses an app-drawn palette
    // popover instead of exposing the OS-native input type=color chooser.
    assert.doesNotMatch(builtUi, /<input[^>]*type\s*=\s*["']color["']/i)
    assert.match(builtUi, /id="fg-picker"[^>]*class="swatch-btn"/)
    assert.match(builtUi, /id="fg-popover"[^>]*role="dialog"/)
    assert.match(builtUi, /class="palette-grid"/)

    // Already-installed legacy unbuilt catalog-figma zebra folder (no dist/) reads 100% offline.
    const legacyProfile = await mkdtemp(path.join(tmpdir(), 'futureox-5341-legacy-'))
    try {
      const pluginsDir = path.join(legacyProfile, 'plugins')
      await seedFolder(path.join(pluginsDir, zebraCatalog.folder), {
        'manifest.json': JSON.stringify(ZEBRA_MANIFEST),
        'plugin-src/code.js': ZEBRA_RAW_MAIN,
        'ui-src/index.html': ZEBRA_RAW_UI,
      })
      // Non-catalog folder copying zebra's id must stay strictly fail-closed.
      await seedFolder(path.join(pluginsDir, 'local-unbuilt-zebra'), {
        'manifest.json': JSON.stringify({ ...ZEBRA_MANIFEST, id: '806578669827234193' }),
        'plugin-src/code.js': ZEBRA_RAW_MAIN,
        'ui-src/index.html': ZEBRA_RAW_UI,
      })
      let networkCalls = 0
      const { host, handlers } = createHostHarness(legacyProfile, async () => {
        networkCalls += 1
        throw new Error('network should not be called for offline zebra adaptation')
      })
      try {
        const listed = await handlers.get('plugins-list')(undefined)
        const zebraEntry = listed.plugins.find(plugin => plugin.id === '806578669827234193')
        assert.ok(zebraEntry)
        const read = await handlers.get('plugins-read')({ grant: zebraEntry.grant, paths: ['dist/code.js', 'dist/index.html'] })
        assert.equal(read.status, 'ok')
        await validatePluginJavaScript(read.files['dist/code.js'])
        assert.match(read.files['dist/index.html'], /zebra/)
        assert.equal(networkCalls, 0)
      } finally {
        host.closeWatcher()
        host.onWindowClosed()
      }

      // Verify non-catalog folder fails closed with PLUGIN_SOURCE_UNSUPPORTED.
      const dirHost = createPluginDirectoryHost()
      const taken = await dirHost.take(path.join(pluginsDir, 'local-unbuilt-zebra'))
      await assert.rejects(
        () => dirHost.read(taken.grant, ['dist/code.js']),
        error => error?.code === 'PLUGIN_SOURCE_UNSUPPORTED',
      )
    } finally {
      await rm(legacyProfile, { recursive: true, force: true })
    }
  } finally {
    await rm(profileRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#5343 legacy unbuilt catalog-figma Include hydrates published GitHub release on first Run while keeping startup offline and unrelated unbuilt packages fail-closed', async () => {
  const profileRoot = await mkdtemp(path.join(tmpdir(), 'futureox-5343-include-'))
  const pluginsDir = path.join(profileRoot, 'plugins')
  const requestedUrls = []
  try {
    const includeCatalog = catalogFolderForTitle('Include')
    const externalCatalog = catalogFolderForTitle('Unbuilt External')

    await seedFolder(path.join(pluginsDir, includeCatalog.folder), {
      'manifest.json': JSON.stringify(INCLUDE_MANIFEST),
      'src/code.ts': `import React from 'react'; figma.showUI(__html__);`,
      'src/ui.html': '<!doctype html><html><body><script type="module" src="./ui.tsx"></script></body></html>',
    })
    await seedFolder(path.join(pluginsDir, externalCatalog.folder), {
      'manifest.json': JSON.stringify({
        name: 'Unbuilt External',
        id: '999999999999999999',
        api: '1.0.0',
        main: 'dist/code.js',
        editorType: ['figma'],
      }),
      'src/code.ts': `import externalPkg from 'nonexistent-npm-pkg'; figma.notify(String(externalPkg));`,
    })
    await seedFolder(path.join(pluginsDir, 'custom-unbuilt-local'), {
      'manifest.json': JSON.stringify({
        name: 'Custom Unbuilt Local',
        id: 'local.custom.unbuilt',
        api: '1.0.0',
        main: 'dist/code.js',
        editorType: ['figma'],
      }),
      'src/code.ts': `import externalPkg from 'nonexistent-npm-pkg'; figma.notify(String(externalPkg));`,
    })

    const includeReleaseZip = buildZip({
      'manifest.json': JSON.stringify(INCLUDE_MANIFEST),
      'dist/code.js': `figma.showUI(__html__, { width: 700, height: 518 });`,
      'dist/ui.html': '<!doctype html><html><body><div>Include v17 Ready</div></body></html>',
    })
    const atomXml = `<?xml version="1.0"?><feed><entry><link href="https://github.com/eBay/figma-include-accessibility-annotations/releases/tag/v17"/></entry></feed>`
    const expandedHtml = `<a href="/eBay/figma-include-accessibility-annotations/releases/download/v17/figma-include-accessibility-annotations_v17.zip">zip</a>`

    const responses = new Map([
      [FIGMA_CATALOG_URL, Buffer.from(CATALOG_MARKDOWN, 'utf8')],
      ['https://github.com/eBay/figma-include-accessibility-annotations/releases.atom', Buffer.from(atomXml, 'utf8')],
      ['https://github.com/eBay/figma-include-accessibility-annotations/releases/expanded_assets/v17', Buffer.from(expandedHtml, 'utf8')],
      ['https://github.com/eBay/figma-include-accessibility-annotations/releases/download/v17/figma-include-accessibility-annotations_v17.zip', includeReleaseZip],
    ])

    const { host, handlers } = createHostHarness(profileRoot, async ({ url }) => {
      requestedUrls.push(url)
      const data = responses.get(url)
      if (!data) return { status: 404, headers: {}, url, base64: '' }
      return { status: 200, headers: {}, url, base64: data.toString('base64') }
    })

    try {
      // 1. Startup / plugins-list makes zero network calls.
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(requestedUrls.length, 0)
      const byId = new Map(listed.plugins.map(plugin => [plugin.id, plugin]))

      // 2. Non-catalog unbuilt folder fails closed without touching the network.
      await assert.rejects(
        () => handlers.get('plugins-read')({ grant: byId.get('local.custom.unbuilt').grant, paths: ['dist/code.js'] }),
        error => error?.code === 'PLUGIN_SOURCE_UNSUPPORTED',
      )
      assert.equal(requestedUrls.length, 0)

      // 3. First read of legacy unbuilt Include hydrates built v17 release on the same grant.
      const includeGrant = byId.get('1208180794570801545').grant
      const includeRead = await handlers.get('plugins-read')({ grant: includeGrant, paths: ['dist/code.js', 'dist/ui.html'] })
      assert.equal(includeRead.status, 'ok')
      assert.match(includeRead.files['dist/code.js'], /figma\.showUI/)
      assert.match(includeRead.files['dist/ui.html'], /Include v17 Ready/)

      // 4. Subsequent reads of Include are strictly local (0 extra network calls).
      const countAfterHydrate = requestedUrls.length
      const secondRead = await handlers.get('plugins-read')({ grant: includeGrant, paths: ['dist/code.js', 'dist/ui.html'] })
      assert.equal(secondRead.status, 'ok')
      assert.equal(requestedUrls.length, countAfterHydrate)

      // 5. Catalog plugin with no published release still fails closed with PLUGIN_SOURCE_UNSUPPORTED and does not retry infinitely.
      const extGrant = byId.get('999999999999999999').grant
      await assert.rejects(
        () => handlers.get('plugins-read')({ grant: extGrant, paths: ['dist/code.js'] }),
        error => error?.code === 'PLUGIN_SOURCE_UNSUPPORTED',
      )
      const callsAfterFirstFail = requestedUrls.length
      await assert.rejects(
        () => handlers.get('plugins-read')({ grant: extGrant, paths: ['dist/code.js'] }),
        error => error?.code === 'PLUGIN_SOURCE_UNSUPPORTED',
      )
      assert.equal(requestedUrls.length, callsAfterFirstFail)

      // Confirm Include built files are persisted cleanly on disk.
      const scanned = await scanDeclaredPlugins(pluginsDir)
      assert.ok(scanned.plugins.some(plugin => plugin.id === '1208180794570801545'))
      assert.match(await readFile(path.join(pluginsDir, includeCatalog.folder, 'dist', 'code.js'), 'utf8'), /figma\.showUI/)
    } finally {
      host.closeWatcher()
      host.onWindowClosed()
    }
  } finally {
    await rm(profileRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
