import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { crc32 } from 'node:zlib'
import { createPluginCatalog } from '../src/plugin-catalog.mjs'
import { createPluginDirectoryHost, scanDeclaredPlugins } from '../src/plugin-package.mjs'
import {
  ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT,
  SKETCH_RECURSIVE_EXPORT_MANIFEST_ID,
  isOriginalRecursiveExportScript,
} from '../src/sketch-catalog-adaptations.mjs'

const RECURSIVE_EXPORT_MANIFEST = JSON.stringify({
  author: '',
  commands: [
    {
      script: 'script.js',
      name: 'RecursiveExport',
      handlers: { run: 'onRun' },
      identifier: 'com.bohemiancoding.sketch.runscriptidentifier',
    },
  ],
  menu: {
    title: 'RecursiveExport',
    items: ['com.bohemiancoding.sketch.runscriptidentifier'],
  },
  identifier: SKETCH_RECURSIVE_EXPORT_MANIFEST_ID,
  version: '1.0',
  description: '',
  authorEmail: '',
  name: 'RecursiveExport',
}, null, 2)

const UPSTREAM_RECURSIVE_EXPORT_SCRIPT = `var onRun = function(context) {
  var sketch = require('sketch')
  const UI = require("sketch/ui");
  var exportDir = "";
  var exportStruct = "";
  var errorMessage = "";
  function browseForDirectory() {
    var title = 'Select a directory for export');
    var openDialog = [NSOpenPanel openPanel];
    [openDialog setCanChooseFiles:false];
    [openDialog setCanChooseDirectories:true];
    [openDialog setAllowsMultipleSelection:false];
    [openDialog setCanCreateDirectories:true];
    [openDialog setTitle:title];
    if( [openDialog runModal] == NSOKButton ) {
      var url = [[openDialog URLs] firstObject];
      exportDir = url.absoluteString();
    } else {
      errorMessage = 'cancelled on directory';
    }
  }
  function promptForExportStruct() {
    UI.getInputFromUser("Select export structure", { type: UI.INPUT_TYPE.selection, possibleValues: ['layer.xxx'] }, () => {})
  }
  function recurseAndExport(layer) { return 0; }
};`

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const sum = crc32(data) >>> 0
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(sum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)

    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(sum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBytes.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

test('#5214 Sketch catalog install adapts commonpike/sketch-recursive-export into restricted JS without Objective-C syntax', async () => {
  const profileRoot = await mkdtemp(path.join(os.tmpdir(), 'fx-recursive-export-5214-'))
  try {
    assert.equal(isOriginalRecursiveExportScript(UPSTREAM_RECURSIVE_EXPORT_SCRIPT), true)
    assert.equal(isOriginalRecursiveExportScript(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT), false)
    // Verify adapted script syntax is valid JS.
    new vm.Script(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT)
    // Issue #6133: the built-in RecursiveExport plugin UI renders app-owned
    // combobox listboxes, never OS-native selects/datalists.
    assert.doesNotMatch(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT, /<select\b/i)
    assert.doesNotMatch(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT, /<datalist\b/i)
    assert.match(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT, /role="combobox"/)
    assert.match(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT, /app-select-menu/)

    const catalogJson = JSON.stringify([
      {
        name: 'sketch-recursive-export',
        title: 'Sketch Recursive Export',
        description: 'Simple plugin to recursively export exportable layers in a selected naming scheme',
        author: 'commonpike',
        homepage: 'https://github.com/commonpike/sketch-recursive-export',
      },
    ])
    const archive = buildZip([
      ['sketch-recursive-export-master/RecursiveExport.sketchplugin/Contents/Sketch/manifest.json', RECURSIVE_EXPORT_MANIFEST],
      ['sketch-recursive-export-master/RecursiveExport.sketchplugin/Contents/Sketch/script.js', UPSTREAM_RECURSIVE_EXPORT_SCRIPT],
    ])
    const catalog = createPluginCatalog({
      profileRoot,
      network: {
        async fetch({ url }) {
          if (url.includes('plugins.json')) {
            return { status: 200, base64: Buffer.from(catalogJson, 'utf8').toString('base64') }
          }
          if (url === 'https://github.com/commonpike/sketch-recursive-export/archive/HEAD.zip') {
            return { status: 200, base64: archive.toString('base64') }
          }
          return { status: 404, base64: '' }
        },
      },
    })

    const listed = await catalog.list({ source: 'sketch' })
    assert.equal(listed.items.length, 1)
    assert.equal(listed.items[0].title, 'Sketch Recursive Export')

    const installed = await catalog.install({ source: 'sketch', id: listed.items[0].id })
    assert.equal(installed.pluginId, SKETCH_RECURSIVE_EXPORT_MANIFEST_ID)
    assert.equal(installed.name, 'RecursiveExport')

    const scanned = await scanDeclaredPlugins(path.join(profileRoot, 'plugins'))
    assert.equal(scanned.plugins.length, 1)
    const onDisk = await readFile(path.join(scanned.plugins[0].root, 'Contents', 'Sketch', 'script.js'), 'utf8')
    assert.equal(onDisk, ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT)
    assert.equal(onDisk.includes('[NSOpenPanel openPanel]'), false)
  } finally {
    await rm(profileRoot, { recursive: true, force: true })
  }
})

test('#5214 already-installed catalog RecursiveExport is adapted on read while non-catalog or other plugins stay fail-closed', async () => {
  const profileRoot = await mkdtemp(path.join(os.tmpdir(), 'fx-recursive-export-legacy-5214-'))
  try {
    const pluginsDir = path.join(profileRoot, 'plugins')
    const legacyCatalogDir = path.join(pluginsDir, 'catalog-sketch-0123456789abcdef', 'Contents', 'Sketch')
    await mkdir(legacyCatalogDir, { recursive: true })
    await writeFile(path.join(legacyCatalogDir, 'manifest.json'), RECURSIVE_EXPORT_MANIFEST)
    await writeFile(path.join(legacyCatalogDir, 'script.js'), UPSTREAM_RECURSIVE_EXPORT_SCRIPT)

    // Negative control 1: non-catalog user folder with identical manifest & script must NOT be adapted.
    const manualFolder = path.join(profileRoot, 'manual-recursive-export', 'Contents', 'Sketch')
    await mkdir(manualFolder, { recursive: true })
    await writeFile(path.join(manualFolder, 'manifest.json'), RECURSIVE_EXPORT_MANIFEST)
    await writeFile(path.join(manualFolder, 'script.js'), UPSTREAM_RECURSIVE_EXPORT_SCRIPT)

    // Negative control 2: different catalog plugin using [NSOpenPanel openPanel] must NOT be adapted.
    const otherCatalogDir = path.join(pluginsDir, 'catalog-sketch-fedcba9876543210', 'Contents', 'Sketch')
    await mkdir(otherCatalogDir, { recursive: true })
    await writeFile(path.join(otherCatalogDir, 'manifest.json'), JSON.stringify({
      name: 'OtherPlugin',
      identifier: 'com.example.other-nsopenpanel',
      version: '1.0',
      commands: [{ script: 'script.js', name: 'Other', handlers: { run: 'onRun' }, identifier: 'run' }],
    }))
    await writeFile(path.join(otherCatalogDir, 'script.js'), UPSTREAM_RECURSIVE_EXPORT_SCRIPT)

    const store = createPluginDirectoryHost()
    const scanned = await scanDeclaredPlugins(pluginsDir)
    const enabled = store.enableDeclared(scanned.plugins)

    const legacyPlugin = enabled.find(item => item.id === SKETCH_RECURSIVE_EXPORT_MANIFEST_ID)
    assert.ok(legacyPlugin)
    const legacyRead = await store.read(legacyPlugin.grant, ['script.js'])
    assert.equal(legacyRead.files['script.js'], ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT)
    assert.equal(legacyRead.files['script.js'].includes('[NSOpenPanel openPanel]'), false)

    const otherPlugin = enabled.find(item => item.id === 'com.example.other-nsopenpanel')
    assert.ok(otherPlugin)
    const otherRead = await store.read(otherPlugin.grant, ['script.js'])
    assert.equal(otherRead.files['script.js'], UPSTREAM_RECURSIVE_EXPORT_SCRIPT)

    const picked = await store.take(path.join(profileRoot, 'manual-recursive-export'))
    const manualRead = await store.read(picked.grant, ['script.js'])
    assert.equal(manualRead.files['script.js'], UPSTREAM_RECURSIVE_EXPORT_SCRIPT)
  } finally {
    await rm(profileRoot, { recursive: true, force: true })
  }
})
