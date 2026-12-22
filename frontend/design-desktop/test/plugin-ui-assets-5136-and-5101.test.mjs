import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  PLUGIN_UI_ASSET_BYTES, PLUGIN_UI_BYTES,
  createPluginDirectoryHost, scanDeclaredPlugins,
} from '../src/plugin-package.mjs'
import { wrapPluginUiDocument } from '../src/plugin-ui.mjs'

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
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
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

const figmaManifest = {
  name: 'Codegen Offline Formatter',
  id: 'local.codegen.formatter.5136',
  api: '1.0.0',
  main: 'dist/code.js',
  ui: 'dist/index.html',
  editorType: ['dev'],
  capabilities: ['codegen'],
  codegenLanguages: [{ label: 'HTML', value: 'html' }],
}

function largeInlineHtml(scriptBytes = 1_050_000) {
  return '<!doctype html><html><body><script type="module">' +
    `window.__formatter = 'offline-marker';\n${'/*pad*/'.repeat(Math.ceil(scriptBytes / 7))}` +
    '</script></body></html>'
}

test('#5136 desktop wrapper bounds local UI script assets without loosening markup cap or CSP', () => {
  const large = largeInlineHtml()
  assert.ok(Buffer.byteLength(large, 'utf8') > PLUGIN_UI_BYTES)
  const wrapped = wrapPluginUiDocument(large)
  assert.match(wrapped, /offline-marker/)
  assert.match(wrapped, /connect-src 'none'/)
  assert.match(wrapped, /Content-Security-Policy/)

  const exactMarkup = '测'.repeat(Math.floor(PLUGIN_UI_BYTES / 3)) + 'x'.repeat(PLUGIN_UI_BYTES % 3)
  assert.equal(Buffer.byteLength(exactMarkup, 'utf8'), PLUGIN_UI_BYTES)
  assert.ok(wrapPluginUiDocument(exactMarkup).includes(exactMarkup))
  assert.throws(() => wrapPluginUiDocument(exactMarkup + '!'), error => error.code === 'PLUGIN_UI_TOO_LARGE' && /UTF-8 bytes/.test(error.message))

  const oversized = `<script>${'x'.repeat(PLUGIN_UI_ASSET_BYTES + 1)}</script>`
  assert.throws(() => wrapPluginUiDocument(oversized), error => error.code === 'PLUGIN_UI_TOO_LARGE' && /local assets/.test(error.message))
})

test('#5136 desktop folder and archive admit bounded inline UI and inline safe local script assets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-ui-assets-5136-desktop-'))
  try {
    const pluginDir = path.join(root, 'plugins', 'formatter')
    await mkdir(path.join(pluginDir, 'dist'), { recursive: true })
    await writeFile(path.join(pluginDir, 'manifest.json'), JSON.stringify(figmaManifest))
    await writeFile(path.join(pluginDir, 'dist', 'code.js'), 'figma.showUI(__html__, { width: 300, height: 200 })')
    const large = largeInlineHtml()
    await writeFile(path.join(pluginDir, 'dist', 'index.html'), large)
    const scanned = await scanDeclaredPlugins(path.join(root, 'plugins'))
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), [figmaManifest.id])
    const host = createPluginDirectoryHost()
    const opened = await host.take(pluginDir)
    const read = await host.read(opened.grant, ['dist/code.js', 'dist/index.html'])
    assert.equal(read.files['dist/index.html'], large)

    const externalDir = path.join(root, 'external')
    await mkdir(path.join(externalDir, 'dist'), { recursive: true })
    await writeFile(path.join(externalDir, 'manifest.json'), JSON.stringify({ ...figmaManifest, id: 'local.codegen.external.5136' }))
    await writeFile(path.join(externalDir, 'dist', 'code.js'), 'figma.showUI(__html__)')
    await writeFile(path.join(externalDir, 'dist', 'index.html'), '<!doctype html><script type="module" src="./app.js"></script>')
    const app = `window.__localAsset = 'asset-marker';\n${'/*asset*/'.repeat(120_000)}`
    await writeFile(path.join(externalDir, 'dist', 'app.js'), app)
    const externalOpen = await host.take(externalDir)
    const inlined = await host.read(externalOpen.grant, ['dist/index.html'])
    assert.match(inlined.files['dist/index.html'], /asset-marker/)
    assert.doesNotMatch(inlined.files['dist/index.html'], /src="\.\/app\.js"/)

    const traversalDir = path.join(root, 'traversal')
    await mkdir(path.join(traversalDir, 'dist'), { recursive: true })
    await writeFile(path.join(traversalDir, 'manifest.json'), JSON.stringify({ ...figmaManifest, id: 'local.codegen.traversal.5136' }))
    await writeFile(path.join(traversalDir, 'dist', 'code.js'), 'figma.showUI(__html__)')
    await writeFile(path.join(traversalDir, 'dist', 'index.html'), '<!doctype html><script src="../outside.js"></script>')
    await writeFile(path.join(traversalDir, 'outside.js'), 'globalThis.__escape = true')
    const traversalOpen = await host.take(traversalDir)
    await assert.rejects(() => host.read(traversalOpen.grant, ['dist/index.html']), /climb out of the plugin package/)

    const oversizedDir = path.join(root, 'oversized')
    await mkdir(path.join(oversizedDir, 'dist'), { recursive: true })
    await writeFile(path.join(oversizedDir, 'manifest.json'), JSON.stringify({ ...figmaManifest, id: 'local.codegen.oversized.5136' }))
    await writeFile(path.join(oversizedDir, 'dist', 'code.js'), 'figma.showUI(__html__)')
    await writeFile(path.join(oversizedDir, 'dist', 'index.html'), `<script>${'x'.repeat(PLUGIN_UI_ASSET_BYTES + 1)}</script>`)
    const oversizedScanned = await scanDeclaredPlugins(root)
    assert.equal(oversizedScanned.plugins.some(plugin => plugin.id === 'local.codegen.oversized.5136'), false)
    const oversizedOpen = await host.take(oversizedDir)
    await assert.rejects(() => host.read(oversizedOpen.grant, ['dist/index.html']), error => error.code === 'PLUGIN_UI_TOO_LARGE')

    const archive = path.join(root, 'formatter.zip')
    await writeFile(archive, buildZip([
      { name: 'manifest.json', data: JSON.stringify(figmaManifest) },
      { name: 'dist/code.js', data: 'figma.showUI(__html__)' },
      { name: 'dist/index.html', data: large },
    ]))
    const archiveOpen = await host.takeArchive(archive)
    const archiveRead = await host.read(archiveOpen.grant, ['dist/index.html'])
    assert.equal(archiveRead.files['dist/index.html'], large)

    const badArchive = path.join(root, 'bad.zip')
    await writeFile(badArchive, buildZip([
      { name: 'manifest.json', data: JSON.stringify({ ...figmaManifest, id: 'local.codegen.badzip.5136' }) },
      { name: 'dist/code.js', data: 'figma.showUI(__html__)' },
      { name: 'dist/index.html', data: '<!doctype html><script src="../outside.js"></script>' },
      { name: 'outside.js', data: 'globalThis.__escape = true' },
    ]))
    const badOpen = await host.takeArchive(badArchive)
    await assert.rejects(() => host.read(badOpen.grant, ['dist/index.html']), /climb out of the plugin package/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const sketchManifest = JSON.stringify({
  name: 'Rename It Like',
  identifier: 'qa.sketch.rename-it.5101',
  version: '4.5.4',
  commands: [{ name: 'Rename Layers', identifier: 'rename', script: 'command.js', handler: 'onRun' }],
})

function sourceMapBytes(minBytes) {
  const envelope = { version: 3, sources: ['webpack:///src/index.js'], names: [], mappings: '' }
  const base = JSON.stringify(envelope)
  const padding = Math.max(1, minBytes - Buffer.byteLength(base, 'utf8'))
  return JSON.stringify({ ...envelope, mappings: 'A'.repeat(padding) })
}

function sketchEntries(extraResources) {
  const entries = [
    { name: 'Rename-It.sketchplugin/Contents/Sketch/manifest.json', data: sketchManifest },
    { name: 'Rename-It.sketchplugin/Contents/Sketch/command.js', data: 'function onRun() {}' },
    { name: 'Rename-It.sketchplugin/Contents/Resources/webview.js', data: 'console.log("ok")' },
    { name: 'Rename-It.sketchplugin/Contents/Resources/config.json', data: '{"ok":true}' },
  ]
  for (const [name, data] of Object.entries(extraResources)) {
    entries.push({ name: `Rename-It.sketchplugin/Contents/Resources/${name}`, data })
  }
  return entries
}

async function writeSketchFolder(directory, extraResources) {
  const sketch = path.join(directory, 'Contents', 'Sketch')
  const resources = path.join(directory, 'Contents', 'Resources')
  await mkdir(sketch, { recursive: true })
  await mkdir(resources, { recursive: true })
  await writeFile(path.join(sketch, 'manifest.json'), sketchManifest)
  await writeFile(path.join(sketch, 'command.js'), 'function onRun() {}')
  await writeFile(path.join(resources, 'webview.js'), 'console.log("ok")')
  await writeFile(path.join(resources, 'config.json'), '{"ok":true}')
  for (const [name, data] of Object.entries(extraResources)) {
    await writeFile(path.join(resources, name), data)
  }
}

test('#5101 desktop folder and archive classify bounded debug source maps separately from runtime resources', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-maps-5101-desktop-'))
  try {
    const maps = Object.fromEntries(
      ['a', 'b', 'c', 'd', 'e', 'f'].map(name => [`${name}.js.map`, sourceMapBytes(450_000)]),
    )
    const pluginsRoot = path.join(root, 'plugins')
    await writeSketchFolder(path.join(pluginsRoot, 'Rename-It.sketchplugin'), maps)
    await writeSketchFolder(path.join(pluginsRoot, 'OverLimit.sketchplugin'), Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`map-${index}.js.map`, sourceMapBytes(500_000)]),
    ))
    // OverLimit needs its own identifier so the scan reaches both folders.
    const overManifest = JSON.stringify({
      name: 'Over Limit',
      identifier: 'qa.sketch.over-limit.5101',
      commands: [{ name: 'Run', identifier: 'run', script: 'command.js', handler: 'onRun' }],
    })
    await writeFile(path.join(pluginsRoot, 'OverLimit.sketchplugin', 'Contents', 'Sketch', 'manifest.json'), overManifest)
    const scanned = await scanDeclaredPlugins(pluginsRoot)
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), ['qa.sketch.rename-it.5101'])
    assert.equal(scanned.skipped, 1)
    assert.deepEqual(scanned.plugins[0].sketchResources, ['config.json', 'webview.js'])
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(scanned.plugins)
    const read = await host.readResources(enabled.grant, ['config.json', 'webview.js'])
    assert.equal(Buffer.from(read.files['config.json'], 'base64').toString('utf8'), '{"ok":true}')
    await assert.rejects(() => host.readResources(enabled.grant, ['a.js.map']), /not part of this package/)

    const folderPicked = await host.take(path.join(pluginsRoot, 'Rename-It.sketchplugin'))
    assert.deepEqual(folderPicked.sketchResources, ['config.json', 'webview.js'])

    const archive = path.join(root, 'rename.zip')
    await writeFile(archive, buildZip(sketchEntries(maps)))
    const opened = await host.takeArchive(archive)
    assert.deepEqual(opened.sketchResources, ['config.json', 'webview.js'])
    const archiveRead = await host.readResources(opened.grant, ['config.json'])
    assert.equal(Buffer.from(archiveRead.files['config.json'], 'base64').toString('utf8'), '{"ok":true}')
    await assert.rejects(() => host.readResources(opened.grant, ['a.js.map']), /not part of this package/)

    const overArchive = path.join(root, 'over.zip')
    await writeFile(overArchive, buildZip(sketchEntries(Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`map-${index}.js.map`, sourceMapBytes(500_000)]),
    ))))
    await assert.rejects(() => host.takeArchive(overArchive), /debug source maps are limited/)

    const fakeLargeArchive = path.join(root, 'fake-large.zip')
    await writeFile(fakeLargeArchive, buildZip(sketchEntries({ 'fake.js.map': Buffer.alloc(2_200_000, 65) })))
    await assert.rejects(() => host.takeArchive(fakeLargeArchive), error =>
      /debug source maps are limited/.test(error.message) && /limited to 32 images and 2 MiB total/.test(error.message))

    const fakeSmallArchive = path.join(root, 'fake-small.zip')
    await writeFile(fakeSmallArchive, buildZip(sketchEntries({ 'notes.js.map': 'not a source map' })))
    const fakeSmall = await host.takeArchive(fakeSmallArchive)
    assert.ok(fakeSmall.sketchResources.includes('notes.js.map'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
