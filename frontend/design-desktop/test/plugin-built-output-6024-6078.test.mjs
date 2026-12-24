import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createPluginDirectoryHost, parseSketchResourceReference, scanDeclaredPlugins } from '../src/plugin-package.mjs'
import { adaptGlyphPaletteHtml, GLYPH_PALETTE_OFFLINE_MARKER } from '../src/glyph-palette-offline.mjs'

async function seed(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, ...rel.split('/'))
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content)
  }
}

function padded(prefix, size) {
  assert.ok(Buffer.byteLength(prefix, 'utf8') <= size)
  return prefix + ' '.repeat(size - Buffer.byteLength(prefix, 'utf8'))
}

test('#6024 built Include package with a large compiled dist/ui.js opens its UI instead of reporting PLUGIN_SOURCE_LIMIT', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6024-'))
  try {
    const manifest = {
      name: 'Include – Accessibility Annotations',
      id: '1208180794570801545',
      api: '1.0.0',
      main: 'dist/code.js',
      ui: 'dist/ui.html',
      editorType: ['figma', 'dev'],
      capabilities: ['inspect'],
    }
    const main = padded('/* built bundle marker */\nfigma.showUI(__html__, { width: 700, height: 518 });\n', 144052)
    const closing = '--></body></html>'
    const html = padded('<!doctype html><html><head><title>Include</title></head><body><div id="root">Include ready</div><!--', 501433 - Buffer.byteLength(closing)) + closing
    const uiJs = padded('window.__includeUiBuilt = true;', 501181)
    assert.equal(Buffer.byteLength(main, 'utf8'), 144052)
    assert.equal(Buffer.byteLength(html, 'utf8'), 501433)
    assert.equal(Buffer.byteLength(uiJs, 'utf8'), 501181)
    await seed(path.join(root, 'plugins', 'catalog-figma-include'), {
      'manifest.json': JSON.stringify(manifest),
      'dist/code.js': main,
      'dist/ui.html': html,
      'dist/ui.js': uiJs,
    })
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.equal(scanned.plugins.length, 1)
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(scanned.plugins)
    const read = await host.read(enabled.grant, ['dist/code.js', 'dist/ui.html'])
    assert.equal(read.files['dist/code.js'], main)
    assert.equal(read.files['dist/ui.html'], html)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const GLYPH_SIGNATURE_HTML = '<!doctype html><html lang="en"><head>' +
  '<link rel="preconnect" href="https://fonts.googleapis.com" />' +
  '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />' +
  '<link href="https://fonts.googleapis.com/css2?family=Montserrat:ital,wght@0,100..900&display=swap" rel="stylesheet" />' +
  '<script is:inline type="module" src="https://code.iconify.design/iconify-icon/2.1.0/iconify-icon.min.js"></script>' +
  '<script type="module">const bi="https://api.iconify.design"; window.postMessage("getCachedIconList"); const loading="Hold on..."; document.body.innerHTML=loading;</script>' +
  '</head><body><div id="app"></div></body></html>'

test('#6078 installed Glyph Palette resource serves bundled offline icons without external network requests', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6078-'))
  try {
    const manifest = {
      name: 'Glyph Palette',
      identifier: 'studio.workingon.glyph-palette',
      version: '1.5.9',
      commands: [{ name: 'Open Plugin', identifier: 'openPlugin', script: 'main.js', handler: 'onOpen' }],
    }
    await seed(path.join(root, 'plugins', 'glyph-palette.sketchplugin'), {
      'Contents/Sketch/manifest.json': JSON.stringify(manifest),
      'Contents/Sketch/main.js': 'function onOpen() {}',
      'Contents/Resources/ui/dist/index.html': GLYPH_SIGNATURE_HTML,
      'Contents/Resources/icon.png': Buffer.from([137, 80, 78, 71]),
    })
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.equal(scanned.plugins.length, 1)
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(scanned.plugins)
    const read = await host.readResources(enabled.grant, ['ui/dist/index.html', 'icon.png'])
    const html = Buffer.from(read.files['ui/dist/index.html'], 'base64').toString('utf8')
    assert.match(html, new RegExp(GLYPH_PALETTE_OFFLINE_MARKER))
    assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/)
    assert.doesNotMatch(html, /<script[^>]*src="https:\/\/code\.iconify\.design/)
    assert.deepEqual([...Buffer.from(read.files['icon.png'], 'base64')], [137, 80, 78, 71])
    assert.equal(adaptGlyphPaletteHtml(html), html)

    // The injected offline script serves the declared icon collections and SVGs
    // locally, defines iconify-icon, and fails closed for any other remote URL.
    const script = /<script data-futureox-glyph-offline="1">([\s\S]*?)<\/script>/.exec(html)
    assert.ok(script)
    const classes = new Map()
    let nativeFetchCalls = 0
    let customElementClass = null
    const context = {
      window: {
        location: { href: 'file:///Contents/Resources/ui/dist/index.html' },
        fetch: async () => { nativeFetchCalls += 1; return { ok: true } },
      },
      URL,
      customElements: { get: name => classes.get(name), define: (name, cls) => classes.set(name, cls) },
      HTMLElement: class {
        constructor() { this.attributes = Object.create(null); this.innerHTML = ''; this.style = {} }
        getAttribute(name) { return this.attributes[name] ?? null }
        setAttribute(name, value) { this.attributes[name] = String(value) }
      },
    }
    vm.runInNewContext(script[1], context)
    const fetch = context.window.fetch
    const collectionResponse = await fetch('https://api.iconify.design/collection?prefix=material-symbols')
    assert.equal(collectionResponse.ok, true)
    const collection = await collectionResponse.json()
    assert.ok(collection.uncategorized.includes('home-rounded'))
    const svgResponse = await fetch('https://api.iconify.design/material-symbols/home-rounded.svg')
    assert.equal(svgResponse.ok, true)
    assert.match(await svgResponse.text(), /^<svg\b/)
    const otherLibrary = await fetch('https://api.iconify.design/collection?prefix=lucide')
    assert.equal(otherLibrary.ok, true)
    assert.ok((await otherLibrary.json()).uncategorized.includes('house'))
    // Unknown future libraries resolve to the plugin's empty state instead of
    // failing the load and leaving "Getting icons" on screen forever.
    const unknownLibrary = await fetch('https://api.iconify.design/collection?prefix=future-library')
    assert.equal(unknownLibrary.ok, true)
    assert.equal((await unknownLibrary.json()).uncategorized.length, 0)
    assert.equal((await fetch('https://glyphpalette.com/api/stats', { method: 'POST' })).ok, false)
    assert.equal((await fetch('https://example.invalid/remote.svg')).ok, false)
    assert.equal(nativeFetchCalls, 0)
    customElementClass = classes.get('iconify-icon')
    assert.ok(customElementClass)
    const element = new customElementClass()
    element.attributes.icon = 'lucide:house'
    element.__renderOfflineIcon()
    assert.match(element.innerHTML, /^<svg\b/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('parseSketchResourceReference keeps adapted Glyph Palette resources package-scoped', () => {
  assert.equal(parseSketchResourceReference('Contents/Resources/ui/dist/index.html'), 'ui/dist/index.html')
  assert.equal(parseSketchResourceReference('../ui/dist/index.html'), null)
})
