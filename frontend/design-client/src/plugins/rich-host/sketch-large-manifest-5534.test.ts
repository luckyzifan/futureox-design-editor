import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc = blank('Sketch large manifest #5534')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function entryPath(name: string) {
  return `automate-sketch.sketchplugin/Contents/Sketch/${name}`
}

function automateFixture(): { manifest: Record<string, unknown>; manifestText: string; scripts: Record<string, string> } {
  const commands: Record<string, unknown>[] = [
    { handlers: { actions: { OpenDocument: 'onOpenDocument' } }, script: 'Help/Change_Languages.js' },
  ]
  const localCommands: Array<[string, string, string, string?]> = [
    ['change_language', 'Change Menu Language', 'Help/Change_Languages.js'],
    ['unlock_all_layers', 'Unlock All Layers', 'Layer/Unlock_All_Layers.js'],
    ['clear_layer_name', 'Clear Layer Name', 'Layer/Clear_Layer_Name.js'],
    ['select_layers_by_type_text', 'Text Layers', 'Layer/Select_Layers_By_Type.js', 'selectAllTextsInSelection'],
    ['copy_layer_position_and_size', 'Copy Layer Position and Size', 'Layer/Copy_Paste_Position_and_Size.js'],
  ]
  for (const [identifier, name, script, handler] of localCommands) {
    commands.push({ name, identifier, script, ...(handler ? { handler } : {}), icon: 'icon_runner.png' })
  }
  for (let i = 0; i < 286; i++) {
    const n = String(i + 1).padStart(3, '0')
    const helpCaseMismatch = i === 285
    commands.push({
      name: `Automation Command ${n}`,
      identifier: helpCaseMismatch ? 'help_command' : `automation_command_${n}`,
      script: helpCaseMismatch ? 'Help/help.js' : i < 2 ? `Group/Command_${n}.js` : 'Shared/run.js',
      icon: 'icon_runner.png',
    })
  }
  commands.push({
    script: 'Data/Supply_Data.js',
    handlers: {
      actions: {
        Startup: 'onStartup',
        Shutdown: 'onShutdown',
        SupplyTextFromFile: 'onSupplyTextFromFile',
      },
    },
  })
  const menu = {
    isRoot: false,
    title: 'Automate',
    items: commands
      .filter(command => typeof command.identifier === 'string')
      .map(command => ({ title: command.name, items: [command.identifier] })),
  }
  const manifest = {
    name: 'Automate Sketch',
    description: 'Local automation commands for Sketch — realistic 293-entry #5534 fixture. '.repeat(14),
    author: 'ashung',
    version: '96.3.20230530',
    identifier: 'com.ashung.hung.automate_sketch',
    suppliesData: true,
    compatibleVersion: '49',
    bundleVersion: 1,
    commands,
    menu,
  }
  const manifestText = JSON.stringify(manifest, null, 2)
  expect(commands).toHaveLength(293)
  expect(Buffer.byteLength(manifestText, 'utf8')).toBeGreaterThan(64 * 1024)
  const scripts: Record<string, string> = {
    'Help/Change_Languages.js': `var onRun = function() { figma.closePlugin('language') }`,
    'Help/Help.js': `var onRun = function() { figma.closePlugin('help') }`,
    'Layer/Unlock_All_Layers.js': `var onRun = function(context) {
      var page = context.document.currentPage()
      var loop = page.children().objectEnumerator()
      var layer
      while (layer = loop.nextObject()) {
        if (layer.isLocked()) layer.setIsLocked(false)
      }
    }`,
    'Layer/Clear_Layer_Name.js': `var onRun = function(context) {
      var page = context.document.currentPage()
      var loop = page.children().objectEnumerator()
      var layer
      while (layer = loop.nextObject()) {
        if (/copy$/i.test(layer.name())) layer.setName(layer.name().replace(/ copy$/i, ''))
      }
    }`,
    'Layer/Select_Layers_By_Type.js': `function selectAllTextsInSelection(context) {
      var page = context.document.currentPage()
      page.deselectAllLayers()
      var loop = page.children().objectEnumerator()
      var layer
      while (layer = loop.nextObject()) {
        if (layer.class() == 'MSTextLayer') layer.select_byExtendingSelection(true, true)
      }
    }`,
    'Layer/Copy_Paste_Position_and_Size.js': `var onRun = function() { figma.closePlugin('copy-size') }`,
    'Shared/run.js': `var onRun = function(context) { figma.closePlugin('ran:' + context.command.identifier()) }`,
    'Group/Command_001.js': `var onRun = function() { figma.closePlugin('group-1') }`,
    'Group/Command_002.js': `var onRun = function() { figma.closePlugin('group-2') }`,
    'Data/Supply_Data.js': `function onStartup() {} function onShutdown() {} function onSupplyTextFromFile() {}`,
  }
  return { manifest, manifestText, scripts }
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name: name.slice(name.lastIndexOf('/') + 1),
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

describe('Sketch large manifest bounded admission (#5534)', () => {
  it('admits a realistic 293-command 75 KiB manifest from ZIP and folder with bounded page/index budgets', async () => {
    const fixture = automateFixture()
    const entries: Record<string, Uint8Array> = {
      [entryPath('manifest.json')]: strToU8(fixture.manifestText),
      ...Object.fromEntries(Object.entries(fixture.scripts).map(([path, source]) => [entryPath(path), strToU8(source)])),
    }
    const zip = pluginBundleFromZip(zipSync(entries))
    const folder = await pluginBundleFromFiles(folderFiles(entries))
    for (const bundle of [zip, folder]) {
      expect(bundle.sketchCommandIndex?.total).toBe(291)
      expect(bundle.sketchCommandIndex?.commands).toHaveLength(291)
      expect(bundle.sketchCommandSubset).toMatchObject({ total: 291, admitted: 40, omitted: 251, page: 0, pageSize: 40, pageCount: 8 })
      expect(bundle.manifest.commands.length).toBeLessThanOrEqual(40)
      expect(bundle.manifest.commands.map(command => command.command)).toContain('unlock_all_layers')
      const admittedManifest = bundle.sketchBundleFiles?.get('Contents/Sketch/manifest.json')
      expect(admittedManifest).toBeTruthy()
      expect(new TextDecoder().decode(admittedManifest)).not.toContain('automation_command_286')
      expect(admittedManifest!.byteLength).toBeLessThanOrEqual(64 * 1024)
      expect(new TextEncoder().encode(JSON.stringify(bundle.sketchCommandIndex)).length).toBeLessThanOrEqual(64 * 1024)
      const help = bundle.sketchCommandIndex?.commands.find(command => command.identifier === 'help_command')
      expect(help?.script).toBe('Help/Help.js')
    }
  })

  it('keeps explicit page subset selection and runtime dispatch for indexed commands beyond the first page', async () => {
    const fixture = automateFixture()
    const entries = {
      [entryPath('manifest.json')]: strToU8(fixture.manifestText),
      ...Object.fromEntries(Object.entries(fixture.scripts).map(([path, source]) => [entryPath(path), strToU8(source)])),
    }
    const bytes = zipSync(entries)
    const laterPage = pluginBundleFromZip(bytes, { sketchCommandPage: 7 })
    expect(laterPage.sketchCommandSubset?.page).toBe(7)
    expect(laterPage.sketchCommandSubset?.admittedIdentifiers).toContain('help_command')
    expect(laterPage.manifest.commands.map(command => command.command)).toContain('help_command')
    const selected = pluginBundleFromZip(bytes, { sketchCommandSelection: ['copy_layer_position_and_size'] })
    expect(selected.manifest.commands.map(command => command.command)).toEqual(['copy_layer_position_and_size'])
    expect(selected.sketchCommandSubset).toMatchObject({ admitted: 1, omitted: 290 })
    const editor = makeEditor()
    const run = await openPlugin(editor, selected, { command: 'copy_layer_position_and_size' })
    expect(run.closeMessage).toBe('copy-size')
    run.close()
    // A command outside the admitted first page still runs through the bounded index.
    const defaultBundle = pluginBundleFromZip(bytes)
    expect(defaultBundle.manifest.commands.map(command => command.command)).not.toContain('automation_command_200')
    const laterRun = await openPlugin(editor, defaultBundle, { command: 'automation_command_200' })
    expect(laterRun.closeMessage).toBe('ran:automation_command_200')
    laterRun.close()
    await expect(openPlugin(editor, defaultBundle, { command: 'missing_command' })).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('not declared'),
    })
  })

  it('runs local layer/name/selection commands, selection isolation, undo, FD round trip and close lifecycle', async () => {
    const fixture = automateFixture()
    const entries = {
      [entryPath('manifest.json')]: strToU8(fixture.manifestText),
      ...Object.fromEntries(Object.entries(fixture.scripts).map(([path, source]) => [entryPath(path), strToU8(source)])),
    }
    const bundle = await pluginBundleFromFiles(folderFiles(entries))
    const doc = blank('Automate local commands')
    const locked = node('rectangle', 0, 0, 30, 20)
    locked.name = 'Rectangle 1'
    locked.locked = true
    const text = node('text', 40, 0, 60, 20)
    text.name = 'Text copy'
    text.text = 'hello'
    doc.nodes = { [locked.id]: locked, [text.id]: text }
    doc.pages[0].children = [locked.id, text.id]
    const editor = makeEditor(doc)

    const unlock = await openPlugin(editor, bundle, { command: 'unlock_all_layers' })
    expect(editor.state.doc.nodes[locked.id].locked).toBe(false)
    expect(unlock.closed).toBe(true)
    unlock.close()
    unlock.close()
    expect(unlock.closed).toBe(true)

    const beforeName = encodeDocumentBinary(editor.authoredDocument)
    const clear = await openPlugin(editor, bundle, { command: 'clear_layer_name' })
    clear.close()
    expect(editor.state.doc.nodes[text.id].name).toBe('Text')
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc.nodes[text.id].name).toBe('Text copy')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeName)

    const beforeSelection = encodeDocumentBinary(editor.authoredDocument)
    const select = await openPlugin(editor, bundle, { command: 'select_layers_by_type_text' })
    select.close()
    expect(editor.state.selection).toEqual([text.id])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeSelection)

    const reopened = new Editor(validateDocument(decodeDocumentBinary(beforeName)))
    editors.push(reopened)
    expect(reopened.authoredDocument.pages[0].children).toEqual([locked.id, text.id])
    expect(Object.values(reopened.authoredDocument.nodes).map(item => item.name).sort()).toEqual(['Rectangle 1', 'Text copy'])
  })

  it('keeps malformed unused sibling scripts fail-closed only when selected and preserves ordinary manifest limits', async () => {
    const fixture = automateFixture()
    fixture.scripts['Shared/run.js'] = 'var onRun = function(context) { figma.closePlugin(context.command.identifier()) }'
    fixture.scripts['Group/Command_001.js'] = 'var onRun = function( { this is not valid javascript'
    const entries = {
      [entryPath('manifest.json')]: strToU8(fixture.manifestText),
      ...Object.fromEntries(Object.entries(fixture.scripts).map(([path, source]) => [entryPath(path), strToU8(source)])),
    }
    const bundle = pluginBundleFromZip(zipSync(entries))
    const editor = makeEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const first = await openPlugin(editor, bundle, { command: 'automation_command_200' })
    expect(first.closeMessage).toBe('automation_command_200')
    first.close()
    await expect(openPlugin(editor, bundle, { command: 'automation_command_001' })).rejects.toMatchObject({
      code: 'invalid_plugin',
      message: expect.stringContaining('not valid JavaScript'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)

    const oversizedFigma = JSON.stringify({
      name: 'Oversized Figma', id: 'oversized.figma', api: '1.0.0', main: 'code.js',
      description: 'x'.repeat(65 * 1024),
    })
    expect(() => pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(oversizedFigma),
      'code.js': strToU8('figma.closePlugin()'),
    }))).toThrow(expect.objectContaining({ code: 'plugin_too_large' }))
    const oversizedSketch = JSON.stringify({
      name: 'Oversized Sketch', identifier: 'oversized.sketch',
      commands: [{ identifier: 'run', name: 'Run', script: 'run.js' }],
      description: 'x'.repeat(256 * 1024),
    })
    expect(() => pluginBundleFromZip(zipSync({
      [entryPath('manifest.json')]: strToU8(oversizedSketch),
      [entryPath('run.js')]: strToU8('function onRun() {}'),
    }))).toThrow(expect.objectContaining({ code: 'plugin_too_large' }))
  })
})
