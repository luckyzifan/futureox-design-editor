import { strFromU8, strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank } from '../../model'
import {
  openPlugin, planSketchScriptCaseRepair, pluginBundleFromFiles, pluginBundleFromZip,
  SketchScriptCaseRepairRequiredError, type PluginFile,
} from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const PREFIX = 'CG.sketchplugin/Contents/Sketch/'

function folderFiles(entries: Record<string, string>): PluginFile[] {
  return Object.entries(entries).map(([name, value]) => {
    const bytes = strToU8(value)
    return {
      name: name.split('/').pop() ?? name,
      webkitRelativePath: name,
      size: bytes.byteLength,
      text: async () => strFromU8(bytes),
      arrayBuffer: async () => bytes.slice().buffer,
    }
  })
}

function entryMap(manifest: unknown, scripts: Record<string, string>, prefix = PREFIX): Record<string, string> {
  const entries: Record<string, string> = {
    [`${prefix}manifest.json`]: JSON.stringify(manifest),
  }
  for (const [path, source] of Object.entries(scripts)) entries[`${prefix}${path}`] = source
  return entries
}

function zipEntries(entries: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(entries).map(([path, source]) => [path, strToU8(source)])))
}

const contentGeneratorManifest = {
  name: 'Content Generator',
  identifier: 'com.sketchapp.tcarpeev.contentgenerator',
  version: '1.2',
  commands: [
    { identifier: 'custom-images', name: 'Apply from folder', script: 'Images/Custom.js', handler: 'onRun' },
    { identifier: 'flickr', name: 'Flickr', script: 'Images/Flickr Keywords.js', handler: 'onRun' },
    { identifier: 'insta', name: 'Instagram', script: 'Images/Ig Keywords.js', handler: 'onRun' },
    { identifier: 'numbers-numbers', name: 'Pure numbers', script: 'Numbers/Pure numbers.js', handler: 'onRun' },
    { identifier: 'geo-usa-states', name: 'States', script: 'Geo/USA/States.js', handler: 'onRun' },
  ],
}

const contentGeneratorScripts = {
  'Images/Custom.js': "function onRun() { console.log('custom-local') }",
  'Images/Flickr Keywords.js': "function onRun() { console.log('flickr-local') }",
  'Images/IG Keywords.js': "function onRun() { console.log('ig-local-stub') }",
  'Numbers/Pure numbers.js': "const ui = require('sketch/ui')\nfunction onRun() { ui.message('numbers-local') }",
  'Geo/USA/States.js': "function onRun() { console.log('geo-local') }",
}

describe('#5535 Sketch manifest script case repair', () => {
  it.each(['zip', 'folder'] as const)('rejects Content Generator-like case mismatch by default and repairs only with explicit opt-in (%s)', async mode => {
    const entries = entryMap(contentGeneratorManifest, contentGeneratorScripts)
    const expectedMessage = 'Sketch plugin "Content Generator" is missing command script "Images/Ig Keywords.js"'
    if (mode === 'zip') {
      expect(() => pluginBundleFromZip(zipEntries(entries))).toThrow(expect.objectContaining({
        code: 'missing_source', message: expectedMessage,
      }))
      try {
        pluginBundleFromZip(zipEntries(entries))
      } catch (error) {
        expect(error).toBeInstanceOf(SketchScriptCaseRepairRequiredError)
        expect(error).toMatchObject({
          repairs: [{ declared: 'Images/Ig Keywords.js', resolved: 'Images/IG Keywords.js' }],
        })
      }
    } else {
      await expect(pluginBundleFromFiles(folderFiles(entries))).rejects.toMatchObject({
        code: 'missing_source', message: expectedMessage,
      })
      try {
        await pluginBundleFromFiles(folderFiles(entries))
        expect.unreachable('folder admission should require explicit repair')
      } catch (error) {
        expect(error).toBeInstanceOf(SketchScriptCaseRepairRequiredError)
        expect(error).toMatchObject({
          repairs: [{ declared: 'Images/Ig Keywords.js', resolved: 'Images/IG Keywords.js' }],
        })
      }
    }

    const bundle = mode === 'zip'
      ? pluginBundleFromZip(zipEntries(entries), { repairSketchCase: true })
      : await pluginBundleFromFiles(folderFiles(entries), { repairSketchCase: true })
    expect(bundle.manifest.name).toBe('Content Generator')
    expect(bundle.manifest.id).toBe(contentGeneratorManifest.identifier)
    expect(bundle.manifest.commands.map(command => command.command)).toEqual([
      'custom-images', 'flickr', 'insta', 'numbers-numbers', 'geo-usa-states',
    ])
    expect(bundle.sketchScriptCaseRepairs).toEqual([
      { declared: 'Images/Ig Keywords.js', resolved: 'Images/IG Keywords.js' },
    ])

    const originalManifestFile = bundle.sketchBundleFiles?.get('Contents/Sketch/manifest.json')
    expect(originalManifestFile).toBeDefined()
    expect(JSON.parse(strFromU8(originalManifestFile ?? new Uint8Array()))).toEqual(contentGeneratorManifest)
    expect([...(bundle.sketchBundleFiles?.keys() ?? [])]).toContain('Contents/Sketch/Images/IG Keywords.js')

    const editor = new Editor(blank('Sketch script case repair #5535'))
    editors.push(editor)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []
    const localRun = await openPlugin(editor, bundle, {
      command: 'numbers-numbers',
      onNotify: message => notices.push(message),
    })
    localRun.close()
    expect(notices).toContain('numbers-local')

    const stubRun = await openPlugin(editor, bundle, { command: 'insta' })
    expect(stubRun.logs).toContain('ig-local-stub')
    stubRun.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it.each(['zip', 'folder'] as const)('repairs all eight Style Inventory selection paths only when confirmed (%s)', async mode => {
    const selectionCommands = [
      ['selection/by Color/Select Layers by Color on Artboard.js', 'Select Layers by Color on Artboard'],
      ['selection/by Color/Select Layers by Color on Page.js', 'Select Layers by Color on Page'],
      ['selection/by Name/Select Layers by Name on Artboard.js', 'Select Layers by Name on Artboard'],
      ['selection/by Name/Select Layers by Name on Page.js', 'Select Layers by Name on Page'],
      ['selection/by Text Style/Select Layers by Text Style on Artboard.js', 'Select Layers by Text Style on Artboard'],
      ['selection/by Text Style/Select Layers by Text Style on Page.js', 'Select Layers by Text Style on Page'],
      ['selection/by String/Replace Strings on Artboard.js', 'Replace Strings on Artboard'],
      ['selection/by String/Replace Strings on Page.js', 'Replace Strings on Page'],
    ] as const
    const exactCommands = [
      ['Inventory/Generate.js', 'Generate'],
      ['Inventory/Import.js', 'Import Colors'],
      ['Inventory/Name Color Swatch.js', 'Name Color Swatch'],
    ] as const
    const manifest = {
      name: 'Style Inventory',
      identifier: 'com.getflourish.sketch.styleinventory',
      version: '1.5.1',
      commands: [
        ...exactCommands.map(([script, name], index) => ({
          identifier: `exact-${index}`, name, script, handler: 'onRun',
        })),
        ...selectionCommands.map(([script, name], index) => ({
          identifier: `selection-${index}`, name, script, handler: 'onRun',
        })),
      ],
    }
    const scripts: Record<string, string> = {}
    for (const [script] of exactCommands) scripts[script] = 'function onRun() {}'
    for (const [script] of selectionCommands) {
      scripts[script.replace(/^selection\//, 'Selection/')] = "function onRun() { console.log('style-local') }"
    }
    const entries = entryMap(manifest, scripts, 'Style Inventory.sketchplugin/Contents/Sketch/')
    const expectedMessage = 'Sketch plugin "Style Inventory" is missing command script "selection/by Color/Select Layers by Color on Artboard.js"'

    if (mode === 'zip') {
      expect(() => pluginBundleFromZip(zipEntries(entries))).toThrow(expect.objectContaining({
        code: 'missing_source', message: expectedMessage,
      }))
    } else {
      await expect(pluginBundleFromFiles(folderFiles(entries))).rejects.toMatchObject({
        code: 'missing_source', message: expectedMessage,
      })
    }

    const bundle = mode === 'zip'
      ? pluginBundleFromZip(zipEntries(entries), { repairSketchCase: true })
      : await pluginBundleFromFiles(folderFiles(entries), { repairSketchCase: true })
    expect(bundle.manifest.commands.map(command => command.command)).toEqual(manifest.commands.map(command => command.identifier))
    expect(bundle.sketchScriptCaseRepairs).toHaveLength(8)
    expect(bundle.sketchScriptCaseRepairs?.every(item => item.declared.startsWith('selection/') && item.resolved.startsWith('Selection/'))).toBe(true)
    expect(JSON.parse(strFromU8(bundle.sketchBundleFiles?.get('Contents/Sketch/manifest.json') ?? new Uint8Array()))).toEqual(manifest)

    const editor = new Editor(blank('Style Inventory case repair #5535'))
    editors.push(editor)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, bundle, { command: 'selection-0' })
    expect(run.logs).toContain('style-local')
    run.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('rejects ambiguous case collisions, traversal, unsafe source keys, and missing files atomically', async () => {
    const ambiguousManifest = {
      name: 'Ambiguous Case', identifier: 'local.sketch.ambiguous',
      commands: [{ identifier: 'run', name: 'Run', script: 'Images/Foo.js', handler: 'onRun' }],
    }
    const ambiguousEntries = entryMap(ambiguousManifest, {
      'Images/foo.js': 'function onRun() {}',
      'Images/FOO.js': 'function onRun() {}',
    })
    expect(() => pluginBundleFromZip(zipEntries(ambiguousEntries))).toThrow(expect.objectContaining({
      code: 'missing_source',
    }))
    expect(() => pluginBundleFromZip(zipEntries(ambiguousEntries), { repairSketchCase: true })).toThrow(expect.objectContaining({
      code: 'invalid_plugin',
      message: expect.stringMatching(/ambiguous case-insensitive script path "Images\/Foo\.js"/),
    }))
    await expect(pluginBundleFromFiles(folderFiles(ambiguousEntries), { repairSketchCase: true })).rejects.toMatchObject({
      code: 'invalid_plugin',
      message: expect.stringMatching(/ambiguous case-insensitive script path/),
    })

    const traversalManifest = {
      name: 'Traversal Probe', identifier: 'local.sketch.traversal',
      commands: [{ identifier: 'run', name: 'Run', script: '../escape.js', handler: 'onRun' }],
    }
    const traversalEntries = entryMap(traversalManifest, { 'escape.js': 'function onRun() {}' })
    expect(() => pluginBundleFromZip(zipEntries(traversalEntries), { repairSketchCase: true })).toThrow(expect.objectContaining({
      code: 'invalid_manifest',
      message: expect.stringMatching(/cannot leave Contents\/Sketch/),
    }))
    await expect(pluginBundleFromFiles(folderFiles(traversalEntries), { repairSketchCase: true })).rejects.toMatchObject({
      code: 'invalid_manifest',
      message: expect.stringMatching(/cannot leave Contents\/Sketch/),
    })

    const directManifest = {
      name: 'Unsafe Source Key', identifier: 'local.sketch.unsafe',
      commands: [{ identifier: 'run', name: 'Run', script: 'Images/Foo.js', handler: 'onRun' }],
    }
    expect(() => buildSketchPluginBundle(
      directManifest,
      new Map([['Images/../Images/foo.js', 'function onRun() {}']]),
      new Map(),
      { repairSketchCase: true },
    )).toThrow(expect.objectContaining({
      code: 'missing_source',
      message: 'Sketch plugin "Unsafe Source Key" is missing command script "Images/Foo.js"',
    }))

    const missingEntries = entryMap({
      name: 'Missing Script', identifier: 'local.sketch.missing',
      commands: [{ identifier: 'run', name: 'Run', script: 'Images/Foo.js', handler: 'onRun' }],
    }, { 'Images/Bar.js': 'function onRun() {}' })
    expect(() => pluginBundleFromZip(zipEntries(missingEntries), { repairSketchCase: true })).toThrow(expect.objectContaining({
      code: 'missing_source',
      message: 'Sketch plugin "Missing Script" is missing command script "Images/Foo.js"',
    }))
    await expect(pluginBundleFromFiles(folderFiles(missingEntries), { repairSketchCase: true })).rejects.toMatchObject({
      code: 'missing_source',
      message: 'Sketch plugin "Missing Script" is missing command script "Images/Foo.js"',
    })

    const rawManifest = {
      name: 'No Mutation', identifier: 'local.sketch.nomutation',
      commands: [{ identifier: 'run', name: 'Run', script: 'Images/Ig.js', handler: 'onRun' }],
    }
    const rawSnapshot = JSON.stringify(rawManifest)
    const scriptFiles = new Map([['Images/IG.js', 'function onRun() {}']])
    const bundle = buildSketchPluginBundle(rawManifest, scriptFiles, new Map(), { repairSketchCase: true })
    expect(JSON.stringify(rawManifest)).toBe(rawSnapshot)
    expect([...scriptFiles.keys()]).toEqual(['Images/IG.js'])
    expect(bundle.sketchScriptCaseRepairs).toEqual([{ declared: 'Images/Ig.js', resolved: 'Images/IG.js' }])
    expect(planSketchScriptCaseRepair(['Images/Ig.js'], scriptFiles)).toEqual({
      repairs: [{ declared: 'Images/Ig.js', resolved: 'Images/IG.js' }], missing: [], ambiguous: [],
    })
  })

  it('repairs a uniquely case-mismatched selection action script', () => {
    const manifest = {
      name: 'Selection Case', identifier: 'local.sketch.selection-case',
      commands: [{
        script: 'selection/changed.js',
        handlers: { actions: { 'SelectionChanged.finish': 'selectionChanged' } },
      }],
    }
    const entries = entryMap(manifest, {
      'Selection/Changed.js': 'function selectionChanged() {}',
    })
    expect(() => pluginBundleFromZip(zipEntries(entries))).toThrow(expect.objectContaining({
      code: 'missing_source',
      message: 'Sketch plugin "Selection Case" is missing selection action script "selection/changed.js"',
    }))
    const bundle = pluginBundleFromZip(zipEntries(entries), { repairSketchCase: true })
    expect(bundle.sketchSelectionActionOnly).toBe(true)
    expect(bundle.sketchScriptCaseRepairs).toEqual([{
      declared: 'selection/changed.js', resolved: 'Selection/Changed.js',
    }])
  })
})
