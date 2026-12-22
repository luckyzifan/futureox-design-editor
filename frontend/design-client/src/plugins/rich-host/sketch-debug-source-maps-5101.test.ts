import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'

function makeFolderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name: name.split('/').at(-1) || name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

function load(mode: 'zip' | 'folder', entries: Record<string, Uint8Array>) {
  return mode === 'zip' ? pluginBundleFromZip(zipSync(entries)) : pluginBundleFromFiles(makeFolderFiles(entries))
}

const sketchManifest = JSON.stringify({
  name: 'Rename It Like',
  identifier: 'qa.sketch.rename-it.5101',
  version: '4.5.4',
  commands: [{ name: 'Rename Layers', identifier: 'rename', script: 'command.js', handler: 'onRun' }],
})

function sourceMapBytes(minBytes: number): Uint8Array {
  const envelope = { version: 3, sources: ['webpack:///src/index.js'], names: [], mappings: '' }
  const base = JSON.stringify(envelope)
  const padding = Math.max(1, minBytes - Buffer.byteLength(base, 'utf8'))
  return strToU8(JSON.stringify({ ...envelope, mappings: 'A'.repeat(padding) }))
}

function entriesWith(extra: Record<string, Uint8Array>) {
  return {
    'Rename-It.sketchplugin/Contents/Sketch/manifest.json': strToU8(sketchManifest),
    'Rename-It.sketchplugin/Contents/Sketch/command.js': strToU8('function onRun() {}'),
    'Rename-It.sketchplugin/Contents/Resources/webview.js': strToU8('console.log("ok")'),
    'Rename-It.sketchplugin/Contents/Resources/config.json': strToU8('{"ok":true}'),
    ...extra,
  }
}

describe('#5101 bounded Sketch debug source-map classification', () => {
  it.each(['zip', 'folder'] as const)('excludes verified JS v3 source maps from the 2 MiB runtime resource budget while keeping normal resources accessible (%s)', async mode => {
    const map = sourceMapBytes(450_000)
    const entries = entriesWith({
      'Rename-It.sketchplugin/Contents/Resources/a.js.map': map,
      'Rename-It.sketchplugin/Contents/Resources/b.js.map': map,
      'Rename-It.sketchplugin/Contents/Resources/c.js.map': map,
      'Rename-It.sketchplugin/Contents/Resources/d.js.map': map,
      'Rename-It.sketchplugin/Contents/Resources/e.js.map': map,
      'Rename-It.sketchplugin/Contents/Resources/f.js.map': map,
    })
    const bundle = await load(mode, entries)
    expect(bundle.sketchResources?.has('webview.js')).toBe(true)
    expect(bundle.sketchResources?.has('config.json')).toBe(true)
    expect(bundle.sketchResources?.has('a.js.map')).toBe(false)
  })

  it.each(['zip', 'folder'] as const)('admits valid maps up to the explicit debug budget and rejects beyond it or non-v3 disguised maps (%s)', async mode => {
    const halfMeg = sourceMapBytes(500_000)
    const within = entriesWith(Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`Rename-It.sketchplugin/Contents/Resources/map-${index}.js.map`, halfMeg]),
    ))
    const admitted = await load(mode, within)
    expect(admitted.sketchResources?.has('webview.js')).toBe(true)
    expect(admitted.sketchResources?.has('map-0.js.map')).toBe(false)

    const overTotal = entriesWith(Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`Rename-It.sketchplugin/Contents/Resources/map-${index}.js.map`, halfMeg]),
    ))
    await expect(async () => load(mode, overTotal)).rejects.toMatchObject({
      code: 'plugin_limit',
      message: expect.stringContaining('debug source maps are limited'),
    })

    const tooMany = entriesWith(Object.fromEntries(
      Array.from({ length: 33 }, (_, index) => [`Rename-It.sketchplugin/Contents/Resources/small-${index}.js.map`, sourceMapBytes(120)]),
    ))
    await expect(async () => load(mode, tooMany)).rejects.toMatchObject({
      code: 'plugin_limit',
      message: expect.stringContaining('debug source maps are limited'),
    })

    const fakeLarge = entriesWith({
      'Rename-It.sketchplugin/Contents/Resources/fake.js.map': new Uint8Array(2_200_000).fill(65),
    })
    await expect(async () => load(mode, fakeLarge)).rejects.toMatchObject({
      code: 'plugin_limit',
      message: expect.stringMatching(/debug source maps are limited.*limited to 32 images and 2 MiB total/),
    })

    const fakeSmall = entriesWith({
      'Rename-It.sketchplugin/Contents/Resources/notes.js.map': strToU8('not a source map'),
    })
    const fallback = await load(mode, fakeSmall)
    expect(fallback.sketchResources?.has('notes.js.map')).toBe(true)

    const oversizedRuntime = entriesWith({
      'Rename-It.sketchplugin/Contents/Resources/runtime.bin': new Uint8Array(2_100_000).fill(66),
    })
    await expect(async () => load(mode, oversizedRuntime)).rejects.toMatchObject({
      code: 'plugin_limit',
      message: expect.stringContaining('limited to 32 images and 2 MiB total'),
    })
  })
})
