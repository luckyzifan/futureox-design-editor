import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { PLUGIN_LIMITS } from './limits'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'

const REPO_PREFIX = 'Isometry-20dbf2fbf83f43451cf1182596bb62c0c642dbc6/'
const SOURCE_MANIFEST = JSON.stringify({
  name: 'Isometry',
  identifier: 'com.maxkonovalov.isometry',
  version: '2.0.0',
  commands: [{ name: 'Create Top', identifier: 'create-top', script: './plugin.js', handler: 'onCreateTop' }],
})
const BUILT_MANIFEST = JSON.stringify({
  name: 'Isometry',
  identifier: 'com.maxkonovalov.isometry',
  version: '2.0.0',
  commands: [{ name: 'Create Top', identifier: 'create-top', script: './__plugin.js', handler: 'onCreateTop' }],
})
const SOURCE_PLUGIN = "import { project } from './transform'\nexport function onCreateTop() { project() }\n"
const BUILT_PLUGIN = 'function onCreateTop() { figma.closePlugin() }\n'

function repoEntries(): Record<string, Uint8Array> {
  return {
    [`${REPO_PREFIX}src/manifest.json`]: strToU8(SOURCE_MANIFEST),
    [`${REPO_PREFIX}src/plugin.js`]: strToU8(SOURCE_PLUGIN),
    [`${REPO_PREFIX}src/transform.js`]: strToU8('export function project() {}\n'),
    [`${REPO_PREFIX}Isometry.sketchplugin/Contents/Sketch/manifest.json`]: strToU8(BUILT_MANIFEST),
    [`${REPO_PREFIX}Isometry.sketchplugin/Contents/Sketch/__plugin.js`]: strToU8(BUILT_PLUGIN),
    [`${REPO_PREFIX}Isometry.sketchplugin/Contents/Resources/icon.png`]: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  }
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([relative, bytes]) => ({
    name: relative.split('/').pop() ?? relative,
    webkitRelativePath: relative,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  }))
}

describe('#5608 built Sketch bundle manifest selection', () => {
  it('prefers the unique built .sketchplugin manifest over shallower src/manifest for ZIP and folder', async () => {
    const entries = repoEntries()
    const zipBundle = pluginBundleFromZip(zipSync(entries))
    const folderBundle = await pluginBundleFromFiles(folderFiles(entries))
    for (const bundle of [zipBundle, folderBundle]) {
      expect(bundle.sketchAdapter).toBe(true)
      expect(bundle.manifest.id).toBe('com.maxkonovalov.isometry')
      expect(bundle.sketchResources?.has('icon.png')).toBe(true)
      expect(bundle.sketchBundleFiles?.get('Contents/Sketch/__plugin.js')).toEqual(strToU8(BUILT_PLUGIN))
      expect(bundle.sketchBundleFiles?.has('Contents/Sketch/plugin.js')).toBe(false)
    }
  })

  it('rejects multiple built Sketch bundles and tied manifests for ZIP and folder', async () => {
    const multiple = {
      [`${REPO_PREFIX}src/manifest.json`]: strToU8(SOURCE_MANIFEST),
      [`${REPO_PREFIX}A.sketchplugin/Contents/Sketch/manifest.json`]: strToU8(BUILT_MANIFEST),
      [`${REPO_PREFIX}A.sketchplugin/Contents/Sketch/__plugin.js`]: strToU8(BUILT_PLUGIN),
      [`${REPO_PREFIX}B.sketchplugin/Contents/Sketch/manifest.json`]: strToU8(JSON.stringify({
        name: 'Other', identifier: 'com.example.other', commands: [{ name: 'Run', identifier: 'run', script: 'run.js' }],
      })),
      [`${REPO_PREFIX}B.sketchplugin/Contents/Sketch/run.js`]: strToU8('function onRun() {}'),
    }
    expect(() => pluginBundleFromZip(zipSync(multiple))).toThrow(expect.objectContaining({
      code: 'invalid_manifest', message: 'The archive must contain one manifest.json',
    }))
    await expect(pluginBundleFromFiles(folderFiles(multiple))).rejects.toMatchObject({
      code: 'invalid_manifest', message: 'The folder must contain one manifest.json',
    })

    const tied = {
      'a/manifest.json': strToU8(JSON.stringify({ name: 'A', id: 'local.a.5608', api: '1.0.0', main: 'code.js' })),
      'a/code.js': strToU8('figma.closePlugin()'),
      'b/manifest.json': strToU8(JSON.stringify({ name: 'B', id: 'local.b.5608', api: '1.0.0', main: 'code.js' })),
      'b/code.js': strToU8('figma.closePlugin()'),
    }
    expect(() => pluginBundleFromZip(zipSync(tied))).toThrow(expect.objectContaining({
      code: 'invalid_manifest', message: 'The archive must contain one manifest.json',
    }))
    await expect(pluginBundleFromFiles(folderFiles(tied))).rejects.toMatchObject({
      code: 'invalid_manifest', message: 'The folder must contain one manifest.json',
    })
  })

  it('keeps manifest-size and ZIP path boundaries when selecting the built bundle', async () => {
    const oversized = {
      [`${REPO_PREFIX}src/manifest.json`]: strToU8(SOURCE_MANIFEST),
      [`${REPO_PREFIX}Large.sketchplugin/Contents/Sketch/manifest.json`]: strToU8(JSON.stringify({
        name: 'Too Large',
        identifier: 'com.example.too-large',
        commands: [{ name: 'Run', identifier: 'run', script: 'run.js' }],
        padding: 'x'.repeat(PLUGIN_LIMITS.sketchManifestScanBytes),
      })),
      [`${REPO_PREFIX}Large.sketchplugin/Contents/Sketch/run.js`]: strToU8('function onRun() {}'),
    }
    expect(() => pluginBundleFromZip(zipSync(oversized))).toThrow(expect.objectContaining({
      code: 'plugin_too_large', message: 'manifest.json is too large',
    }))
    await expect(pluginBundleFromFiles(folderFiles(oversized))).rejects.toMatchObject({
      code: 'plugin_too_large', message: 'manifest.json is too large',
    })

    const traversal = { ...repoEntries(), '../escape.js': strToU8('bad()') }
    expect(() => pluginBundleFromZip(zipSync(traversal))).toThrow(expect.objectContaining({
      code: 'invalid_plugin', message: 'Plugin archive contains an unsafe or duplicate path',
    }))
  })
})
