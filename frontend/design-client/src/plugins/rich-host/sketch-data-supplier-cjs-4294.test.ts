import { strToU8, zipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { openPlugin } from './index'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const manifest = {
  name: 'DataSupplier',
  identifier: 'com.bohemiancoding.datasupplier.example',
  bundleVersion: 1,
  suppliesData: true,
  commands: [{
    script: 'DataSupplier.js',
    handlers: {
      actions: {
        Startup: 'onStartup',
        Shutdown: 'onShutdown',
        SupplyNames: 'onSupplyNames',
        SupplyUKRegions: 'onSupplyUKRegions',
      },
    },
  }],
}

// Official DataSupplier module shape after esbuild --format=cjs: named exports
// are enumerable live getters defined on exports instead of data properties.
const esbuildCommonJs = `"use strict";
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var startupGets = 0;
var supplyGets = 0;
var shutdownGets = 0;
__export(exports, {
  onShutdown: () => {
    shutdownGets += 1;
    return onShutdown;
  },
  onStartup: () => {
    startupGets += 1;
    return onStartup;
  },
  onSupplyNames: () => {
    supplyGets += 1;
    return onSupplyNames;
  },
  onSupplyUKRegions: () => {
    supplyGets += 1;
    return onSupplyUKRegions;
  }
});
const sketch = require("sketch");
const { DataSupplier } = sketch;
function onStartup() {
  figma.notify("startup:" + startupGets + ":" + supplyGets + ":" + shutdownGets);
  DataSupplier.registerDataSupplier("public.text", "First Names", "SupplyNames");
  DataSupplier.registerDataSupplier("public.text", "UK Regions", "SupplyUKRegions");
}
function onSupplyNames(context) {
  figma.notify("supply:" + startupGets + ":" + supplyGets + ":" + shutdownGets);
  DataSupplier.supplyData(context.data.key, ["Lucy", "Johnnie"]);
}
function onSupplyUKRegions(context) {
  DataSupplier.supplyData(context.data.key, ["London", "Wales"]);
}
function onShutdown() {
  figma.notify("shutdown:" + startupGets + ":" + supplyGets + ":" + shutdownGets);
  DataSupplier.deregisterDataSuppliers();
}
`

function textEditor() {
  const doc = blank('Official DataSupplier CJS')
  const first = node('text', 0, 0, 160, 24)
  const second = node('text', 0, 40, 160, 24)
  first.text = 'Old one'
  second.text = 'Old two'
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children.push(first.id, second.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([first.id, second.id])
  return { editor, firstId: first.id, secondId: second.id }
}

async function load(packaging: 'zip' | 'directory', source: string) {
  const entries = {
    'DataSupplier.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(manifest),
    'DataSupplier.sketchplugin/Contents/Sketch/DataSupplier.js': source,
  }
  if (packaging === 'zip') {
    return pluginBundleFromZip(zipSync(Object.fromEntries(
      Object.entries(entries).map(([path, text]) => [path, strToU8(text)]),
    )))
  }
  const files: PluginFile[] = Object.entries(entries).map(([path, text]) => ({
    name: path.slice(path.lastIndexOf('/') + 1),
    webkitRelativePath: path,
    size: text.length,
    text: async () => text,
  }))
  return pluginBundleFromFiles(files)
}

it.each(['zip', 'directory'] as const)('runs the official DataSupplier-like esbuild CommonJS supplier from %s', async packaging => {
  const bundle = await load(packaging, esbuildCommonJs)
  expect(bundle.manifest.name).toBe('DataSupplier')
  const { editor, firstId, secondId } = textEditor()
  const before = encodeDocumentBinary(editor.authoredDocument)
  const run = await openPlugin(editor, bundle, { command: 'SupplyNames' })
  try {
    expect(run.notifications).toEqual([
      'startup:1:0:0',
      'supply:1:1:0',
      'shutdown:1:1:1',
    ])
    expect(editor.state.doc.nodes[firstId].text).toBe('Lucy')
    expect(editor.state.doc.nodes[secondId].text).toBe('Johnnie')
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  } finally { run.close() }
})

it('reports a throwing enumerable supplier getter as plugin_error without side effects', async () => {
  const bundle = await load('zip', `"use strict";
    Object.defineProperty(exports, 'onStartup', {
      enumerable: true,
      get() {
        figma.createRectangle();
        throw Error('broken esbuild export');
      }
    });
  `)
  const { editor } = textEditor()
  const before = encodeDocumentBinary(editor.authoredDocument)
  await expect(openPlugin(editor, bundle, { command: 'SupplyNames' })).rejects.toMatchObject({
    code: 'plugin_error',
    message: 'Sketch data supplier Startup export getter failed: broken esbuild export',
  })
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  expect(editor.canUndo).toBe(false)
})
