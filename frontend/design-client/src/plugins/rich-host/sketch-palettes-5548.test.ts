import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { createSketchSwatch } from '../../sketch-swatch'
import {
  ADAPTED_SKETCH_PALETTES_MANIFEST,
  PluginApiError,
  createAdaptedSketchPalettesBundle,
  openPlugin,
  pluginBundleFromFiles,
  pluginBundleFromZip,
  type PluginFile,
  type PluginHooks,
} from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/sketch-palettes/Sketch Palettes.sketchplugin', import.meta.url))
const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

const PALETTE_FILE = JSON.stringify({
  compatibleVersion: '1.4',
  pluginVersion: '1.4',
  colors: [
    { name: 'Brand Red', red: 1, green: 0, blue: 0, alpha: 1 },
    { red: 0, green: 0.5, blue: 1, alpha: 0.5 },
  ],
  gradients: [],
  images: [],
})

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const full = join(directory, name)
    if (statSync(full).isDirectory()) walk(full, base, out)
    else if (statSync(full).isFile()) out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

function fixtureFolder(): PluginFile[] {
  return walk(fixtureRoot, fixtureRoot).map(name => {
    const full = join(fixtureRoot, name)
    const bytes = readFileSync(full)
    return {
      name,
      webkitRelativePath: name,
      size: bytes.byteLength,
      text: async () => readFileSync(full, 'utf8'),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    }
  })
}

function fixtureZip(): Uint8Array {
  return zipSync(Object.fromEntries(walk(fixtureRoot, fixtureRoot).map(name =>
    [name, new Uint8Array(readFileSync(join(fixtureRoot, name)))])))
}

function makeEditor(doc: DesignDocument = blank('Sketch Palettes #5548')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function paletteDoc(withSelection: boolean): { editor: Editor; rectId?: string; beforeFd: Uint8Array } {
  const doc = blank('Sketch Palettes #5548')
  const rect = node('rectangle', 10, 20, 80, 40)
  rect.name = 'Palette Swatch'
  rect.fills = [paint('#123456')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = makeEditor(doc)
  if (withSelection) editor.select([rect.id])
  return { editor, ...(withSelection ? { rectId: rect.id } : {}), beforeFd: encodeDocumentBinary(editor.authoredDocument) }
}

function paletteVariables(doc: DesignDocument) {
  return Object.values(doc.designSystem?.variables ?? {})
    .filter(variable => variable.kind === 'color' && variable.collection === 'SketchColors')
}

function promptHooks(
  paletteText: string,
  options: { decision?: 'Clear' | 'Cancel' | 'cancel' } = {},
) {
  let openCalls = 0
  let saveCalls = 0
  let promptCalls = 0
  let savedText = ''
  const hooks: PluginHooks = {
    openPaletteFile: async request => {
      openCalls += 1
      expect(request).toMatchObject({ kind: 'open', extension: 'sketchpalette' })
      return { cancelled: false, name: 'brand.sketchpalette', text: paletteText }
    },
    savePaletteFile: async request => {
      saveCalls += 1
      expect(request).toMatchObject({ kind: 'save', extension: 'sketchpalette', suggestedName: 'untitled.sketchpalette' })
      savedText = request.text
      return { cancelled: false, name: 'saved.sketchpalette' }
    },
    onPromptInput: async request => {
      promptCalls += 1
      expect(request).toMatchObject({ message: 'Clear Palette', type: 'selection' })
      if (options.decision === 'cancel') return { cancelled: true }
      return { cancelled: false, value: options.decision ?? 'Clear' }
    },
  }
  return {
    hooks,
    counts: () => ({ openCalls, saveCalls, promptCalls }),
    savedText: () => savedText,
  }
}

describe('#5548 Sketch Palettes 2.22 original package local workflows', () => {
  it.each([
    ['zip', true],
    ['zip', false],
    ['folder', true],
    ['folder', false],
  ] as const)('loads the original package (%s, selected=%s), runs load/save/clear with grants, selection preservation, undo and FD reopen', async (format, withSelection) => {
    const bundle = format === 'zip' ? pluginBundleFromZip(fixtureZip()) : await pluginBundleFromFiles(fixtureFolder())
    expect(bundle.manifest.name).toBe('Sketch Palettes')
    expect(bundle.manifest.commands.map(command => command.command)).toEqual(['loadPalette', 'savePalette', 'clearPalette'])

    const { editor, rectId, beforeFd } = paletteDoc(withSelection)
    const selection = [...editor.state.selection]
    const control = promptHooks(PALETTE_FILE)

    const loadRun = await openPlugin(editor, bundle, { command: 'loadPalette', ...control.hooks })
    loadRun.close()

    expect(control.counts()).toMatchObject({ openCalls: 1, saveCalls: 0, promptCalls: 0 })
    expect(editor.state.selection).toEqual(selection)
    if (rectId) expect(editor.state.selection).toEqual([rectId])
    const variables = paletteVariables(editor.authoredDocument)
    expect(variables.map(variable => variable.name)).toEqual(['Brand Red', 'Color 2'])
    expect(variables[0].values.Default).toBe('#ff0000')
    expect(variables[1].values.Default).toBe('color(srgb 0 0.5 1 / 0.5)')
    const loadedFd = encodeDocumentBinary(editor.authoredDocument)
    const reopened = validateDocument(decodeDocumentBinary(loadedFd))
    expect(paletteVariables(reopened)).toHaveLength(2)
    expect((reopened.designSystem?.sketchContainers?.sharedSwatches as { objects?: unknown[] })?.objects).toHaveLength(2)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(loadedFd)

    const saveRun = await openPlugin(editor, bundle, { command: 'savePalette', ...control.hooks })
    saveRun.close()
    expect(control.counts()).toMatchObject({ openCalls: 1, saveCalls: 1, promptCalls: 0 })
    expect(JSON.parse(control.savedText())).toEqual({
      compatibleVersion: '2.0',
      pluginVersion: '2.22',
      colors: [
        { name: 'Brand Red', red: 1, green: 0, blue: 0, alpha: 1 },
        { name: 'Color 2', red: 0, green: 0.5, blue: 1, alpha: 0.5 },
      ],
      gradients: [],
      images: [],
    })

    // Cancelling the explicit Clear confirmation never mutates the document.
    const cancel = promptHooks(PALETTE_FILE, { decision: 'cancel' })
    const cancelRun = await openPlugin(editor, bundle, { command: 'clearPalette', ...cancel.hooks })
    cancelRun.close()
    expect(cancel.counts().promptCalls).toBe(1)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(loadedFd)
    expect(editor.state.selection).toEqual(selection)

    const clear = promptHooks(PALETTE_FILE)
    const clearRun = await openPlugin(editor, bundle, { command: 'clearPalette', ...clear.hooks })
    clearRun.close()
    expect(clear.counts().promptCalls).toBe(1)
    expect(paletteVariables(editor.authoredDocument)).toHaveLength(0)
    expect(editor.state.selection).toEqual(selection)
    const cleared = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(paletteVariables(cleared)).toHaveLength(0)
    expect((cleared.designSystem?.sketchContainers?.sharedSwatches as { objects?: unknown[] } | undefined)?.objects ?? []).toHaveLength(0)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(loadedFd)
    expect(paletteVariables(editor.authoredDocument)).toHaveLength(2)
    expect(editor.state.selection).toEqual(selection)
  })

  it('saves an empty local palette with the original notice instead of writing a file', async () => {
    const bundle = createAdaptedSketchPalettesBundle()
    expect(ADAPTED_SKETCH_PALETTES_MANIFEST.commands.map(command => command.identifier)).toEqual(['loadPalette', 'savePalette', 'clearPalette'])
    const editor = makeEditor()
    const control = promptHooks(PALETTE_FILE)
    const notices: string[] = []
    const run = await openPlugin(editor, bundle, { command: 'savePalette', ...control.hooks, onNotify: message => notices.push(message) })
    run.close()
    expect(notices).toContain('No presets available!')
    expect(control.counts().saveCalls).toBe(0)
    expect(editor.canUndo).toBe(false)
  })

  it('fails closed on missing, cancelled, invalid and unsupported palette grants without mutating FD or selection', async () => {
    const bundle = pluginBundleFromZip(fixtureZip())
    const doc = blank('Sketch Palettes boundaries')
    createSketchSwatch(doc, 'Existing', '#00aa00')
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    // No host file grant: permission_denied, never ambient filesystem access.
    await expect(openPlugin(editor, bundle, { command: 'loadPalette' })).rejects.toMatchObject({
      code: 'permission_denied', message: expect.stringContaining('host-owned file grant'),
    })
    await expect(openPlugin(editor, bundle, { command: 'savePalette' })).rejects.toMatchObject({
      code: 'permission_denied', message: expect.stringContaining('host-owned file grant'),
    })
    await expect(openPlugin(editor, bundle, { command: 'clearPalette' })).rejects.toMatchObject({
      code: 'ui_input_unavailable', message: expect.stringContaining('Interactive input prompt'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.state.selection).toEqual([rect.id])
    expect(editor.canUndo).toBe(false)

    // User cancellation is a clean no-op with one picker invocation.
    let openCalls = 0
    let saveCalls = 0
    const cancelled: PluginHooks = {
      openPaletteFile: async () => { openCalls += 1; return { cancelled: true } },
      savePaletteFile: async () => { saveCalls += 1; return { cancelled: true } },
    }
    const loadCancel = await openPlugin(editor, bundle, { command: 'loadPalette', ...cancelled })
    loadCancel.close()
    const saveCancel = await openPlugin(editor, bundle, { command: 'savePalette', ...cancelled })
    saveCancel.close()
    expect({ openCalls, saveCalls }).toEqual({ openCalls: 1, saveCalls: 1 })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)

    const expectFailure = async (text: string, patch: Partial<PluginHooks>, code: string) => {
      await expect(openPlugin(editor, bundle, {
        command: 'loadPalette',
        ...patch,
        openPaletteFile: patch.openPaletteFile ?? (async () => ({ cancelled: false, name: 'bad.sketchpalette', text })),
      })).rejects.toMatchObject({ code })
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.state.selection).toEqual([rect.id])
    }
    await expectFailure('{ not json', {}, 'invalid_value')
    await expectFailure(JSON.stringify({ compatibleVersion: '3.0', colors: [{ red: 1, green: 0, blue: 0, alpha: 1 }] }), {}, 'unsupported_api')
    await expectFailure(JSON.stringify({ compatibleVersion: '1.4', colors: [{ red: 1, green: 0, blue: 0, alpha: 1 }], gradients: [{ stops: [] }] }), {}, 'unsupported_api')
    await expectFailure(JSON.stringify({ compatibleVersion: '1.4', colors: [{ red: 1, green: 0, blue: 0, alpha: 1 }], images: [{ data: 'AA==' }] }), {}, 'unsupported_api')
    await expectFailure(JSON.stringify({ compatibleVersion: '1.4', colors: [{ red: 2, green: 0, blue: 0, alpha: 1 }] }), {}, 'invalid_value')
    await expectFailure('x'.repeat(512 * 1024 + 1), {}, 'plugin_limit')

    // Save grant failures and write callback errors also fail closed.
    await expect(openPlugin(editor, bundle, {
      command: 'savePalette',
      savePaletteFile: async () => { throw new PluginApiError('permission_denied', 'Host denied palette write') },
    })).rejects.toMatchObject({ code: 'permission_denied', message: expect.stringContaining('denied palette write') })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)

    // The guest cannot bypass the grant with NSString file APIs or native panels.
    const stringFile = buildSketchPluginBundle(
      {
        name: 'String file boundary', identifier: 'qa.sketch.palette.string-file', version: '1.0',
        commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'run' }],
      },
      new Map([['main.js', `
        function run() { NSString.stringWithContentsOfFile('/etc/passwd') }
        module.exports = { run }
      `]]),
    )
    await expect(openPlugin(editor, stringFile, { command: 'run' })).rejects.toMatchObject({
      code: 'unsupported_api', message: expect.stringContaining('NSString file reads/writes'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
  })

  it('refuses to clear local swatches referenced by a layer binding and leaves FD unchanged', async () => {
    const bundle = pluginBundleFromZip(fixtureZip())
    const doc = blank('Sketch Palettes referenced swatch')
    const swatchId = createSketchSwatch(doc, 'Bound Red', '#ff0000')
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.fills = [paint('#ff0000')]
    rect.bindings = { 'fills.0.color': swatchId }
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    await expect(openPlugin(editor, bundle, {
      command: 'clearPalette',
      onPromptInput: async () => ({ cancelled: false, value: 'Clear' }),
    })).rejects.toMatchObject({
      code: 'unsupported_api', message: expect.stringMatching(/referenced/),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.state.selection).toEqual([rect.id])
    expect(editor.canUndo).toBe(false)
  })

  it('reports malformed JavaScript as structured invalid_plugin instead of a raw parser error', async () => {
    const doc = blank('Sketch Palettes syntax fallback')
    const editor = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const broken = buildSketchPluginBundle(
      {
        name: 'Sketch Palettes',
        identifier: 'com.andrewfiorillo.sketch.sketch-palettes',
        version: '2.22',
        commands: [
          { name: 'Load Palette...', identifier: 'loadPalette', script: 'sketchPalettes.js', handler: 'loadPalette' },
          { name: 'Save Palette...', identifier: 'savePalette', script: 'sketchPalettes.js', handler: 'savePalette' },
          { name: 'Clear Palette...', identifier: 'clearPalette', script: 'sketchPalettes.js', handler: 'clearPalette' },
        ],
      },
      new Map([['sketchPalettes.js', `
        function loadPalette(context) { var showColors = (context.values.length > 0) ? true : false); }
        function savePalette(context) {}
        function clearPalette(context) {}
      `]]),
    )
    await expect(openPlugin(editor, broken, { command: 'loadPalette' })).rejects.toMatchObject({
      // The fixture has an unmatched closing parenthesis, not a supported
      // legacy selector. Lazy script admission marks malformed input invalid.
      code: 'invalid_plugin',
      message: expect.stringMatching(/Sketch script "sketchPalettes\.js" is not valid JavaScript/),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })
})
