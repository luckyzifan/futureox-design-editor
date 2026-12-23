import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../../engine'
import { parseDocumentJson } from '../../document-compact-json'
import { export_sketch_json, import_sketch_json, VectorEngine } from '../../generated/design-kernel/design_kernel'
import * as Components from '../../components'
import { blank, defaultTextStyle, node, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { installDom } from '../../test-dom'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { openPlugin } from './runtime'
import { createSketchSelectionListener } from './sketch-selection-listener'
import { buildSketchPluginBundle } from './sketch-plugin'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  for (const editor of editors.splice(0)) editor.dispose()
})

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path, base, out)
    else if (statSync(path).isFile()) out.push(relative(base, path).replaceAll('\\', '/'))
  }
  return out.sort()
}

function pluginFiles(relativeDir: string): PluginFile[] {
  const directory = join(fixtureRoot, relativeDir)
  return walk(directory, directory).map(name => {
    const path = join(directory, name)
    return {
      name, webkitRelativePath: name, size: statSync(path).size,
      text: async () => readFileSync(path, 'utf8'),
      arrayBuffer: async () => {
        const bytes = readFileSync(path)
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      },
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const directory = join(fixtureRoot, relativeDir)
  return zipSync(Object.fromEntries(walk(directory, directory).map(name => [name, new Uint8Array(readFileSync(join(directory, name))) ])))
}

function editor() {
  const value = new Editor(blank('Real plugin compatibility'))
  editors.push(value)
  return value
}

async function compiler() {
  const { compilePluginTypeScript } = await import(new URL('../../../../design-desktop/src/plugin-source.mjs', import.meta.url).href)
  return (source: string) => compilePluginTypeScript(source) as Promise<string>
}

const INTER_FONT = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
const systemFonts = {
  list: async () => [{ id: 'fixture-inter-regular', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }],
  read: async () => ({ face: { id: 'fixture-inter-regular', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }, data: INTER_FONT }),
}

describe('real Figma and Sketch plugin compatibility', () => {
  it('runs the official Figma piechart sample, including EllipseNode.arcData', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('figma/piechart'), await compiler())
    const current = editor()
    const run = await openPlugin(current, bundle)
    try {
      await run.deliver([3, 5, 2])
      expect(run.closed).toBe(true)
      const ellipses = Object.values(current.state.doc.nodes).filter(node => node.kind === 'ellipse')
      expect(ellipses).toHaveLength(3)
      const arcs = ellipses.flatMap(node => node.arc ? [node.arc] : []).sort((a, b) => a.startAngle - b.startAngle)
      expect(arcs).toHaveLength(3)
      expect(arcs[0].startAngle).toBeCloseTo(-Math.PI / 2, 12)
      expect(arcs[0].innerRadius).toBe(0)
      expect(arcs.reduce((sum, arc) => sum + arc.sweepAngle, 0)).toBeCloseTo(Math.PI * 2, 12)
      expect(arcs[1].startAngle).toBeCloseTo(arcs[0].startAngle + arcs[0].sweepAngle, 12)
    } finally { run.close() }
  })

  it('round-trips EllipseNode.arcData and fails closed on invalid arcs', async () => {
    const current = editor()
    const run = await openPlugin(current, {
      manifest: {
        name: 'ArcData probe', id: 'fixture.arcdata', api: '1.0.0', main: 'code.js', ui: null,
        editorType: ['figma'], capabilities: [], codegenLanguages: [], parameters: [], commands: [],
        networkIgnored: false, networkDomains: [], permissionsIgnored: [],
      },
      main: `
        const ellipse = figma.createEllipse()
        const before = ellipse.arcData
        ellipse.arcData = { startingAngle: 0.5, endingAngle: 2.0, innerRadius: 0.25 }
        const after = ellipse.arcData
        let invalid = ''
        try { ellipse.arcData = { startingAngle: 0, endingAngle: Math.PI * 3, innerRadius: 0 } }
        catch (error) { invalid = String(error.message) }
        let wrongKind = ''
        try { figma.createRectangle().arcData = { startingAngle: 0, endingAngle: 1, innerRadius: 0 } }
        catch (error) { wrongKind = String(error.message) }
        figma.closePlugin(JSON.stringify({ before, after, invalid, wrongKind }))`,
      ui: null,
    })
    const result = JSON.parse(run.closeMessage)
    expect(result.before).toEqual({ startingAngle: 0, endingAngle: Math.PI * 2, innerRadius: 0 })
    expect(result.after).toEqual({ startingAngle: 0.5, endingAngle: 2, innerRadius: 0.25 })
    expect(result.invalid).toContain('invalid_value')
    expect(result.wrongKind).toContain('invalid_kind')
    run.close()
  })

  it('runs the official create-rects-shapes sample and its installer folder path', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('figma/create-rects-shapes'), await compiler())
    const current = editor()
    const run = await openPlugin(current, bundle)
    expect(run.closed).toBe(true)
    expect(Object.values(current.state.doc.nodes).filter(node => node.kind === 'rectangle')).toHaveLength(5)
    run.close()
  })

  it('accepts the official png-crop drop listener registration without unsupported_api', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('figma/png-crop'), await compiler())
    const current = editor()
    const run = await openPlugin(current, bundle)
    try {
      expect(run.watches('drop')).toBe(true)
      expect(run.notifications).toContain('Drop a PNG image')
    } finally { run.close() }
  })

  it('runs the official svg-inserter sample with declared parameters and the mounted XML parser', async () => {
    const dom = installDom(['DOMParser'])
    const bundle = await pluginBundleFromFiles(pluginFiles('figma/svg-inserter'), await compiler())
    const current = editor()
    const run = await openPlugin(current, bundle, {
      parameters: { icon: '<svg width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" fill="black"/></svg>', size: '24', color: 'black' },
    })
    expect(run.closed).toBe(true)
    expect(Object.keys(current.state.doc.nodes).length).toBeGreaterThan(0)
    run.close()
  })

  it('runs the official barchart sample after the host supplies its system font', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('figma/barchart'), await compiler())
    const current = editor()
    const run = await openPlugin(current, bundle, { systemFonts })
    try {
      await run.deliver([3, 5, 2, 8])
      expect(run.closed).toBe(true)
      expect(Object.values(current.state.doc.nodes).some(node => node.kind === 'text' && node.text === '3')).toBe(true)
    } finally { run.close() }
  })

  it('runs the built Sketch hello-world example, including Document.centerOnLayer', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('sketch/hello-world/plugin.sketchplugin'))
    const current = editor()
    const run = await openPlugin(current, bundle)
    expect(run.closed).toBe(true)
    expect(Object.values(current.state.doc.nodes).some(node => node.kind === 'text' && node.text === 'Hello World')).toBe(true)
    run.close()
  })

  it.each((['zip', 'directory'] as const).flatMap(packaging =>
    (['figma-first', 'sketch-first'] as const).map(order => ({ packaging, order })),
  ))('keeps official Figma and Sketch edits independently undoable ($packaging, $order)', async ({ packaging, order }) => {
    const compile = await compiler()
    const install = (path: string) => packaging === 'zip'
      ? Promise.resolve(pluginBundleFromZip(fixtureZip(path), compile))
      : pluginBundleFromFiles(pluginFiles(path), compile)
    const [figma, sketch] = await Promise.all([
      install('figma/create-rects-shapes'),
      install('sketch/hello-world/plugin.sketchplugin'),
    ])
    const current = editor()
    const snapshot = () => encodeDocumentBinary(current.authoredDocument)
    const before = snapshot()
    const run = async (bundle: typeof figma) => {
      const execution = await openPlugin(current, bundle, { systemFonts })
      try { expect(execution.closed).toBe(true) } finally { execution.close() }
    }

    await run(order === 'figma-first' ? figma : sketch)
    const first = snapshot()
    const firstNodes = Object.values(current.authoredDocument.nodes)
    expect(firstNodes.filter(layer => layer.kind === 'rectangle')).toHaveLength(order === 'figma-first' ? 5 : 0)
    expect(firstNodes.filter(layer => layer.kind === 'text' && layer.text === 'Hello World')).toHaveLength(order === 'figma-first' ? 0 : 1)

    await run(order === 'figma-first' ? sketch : figma)
    const after = snapshot()
    const reopened = decodeDocumentBinary(after) as DesignDocument
    const reopenedNodes = Object.values(reopened.nodes)
    expect(reopenedNodes.filter(layer => layer.kind === 'rectangle')
      .map(layer => layer.transform[4]).sort((a, b) => a - b)).toEqual([0, 150, 300, 450, 600])
    expect(reopenedNodes.filter(layer => layer.kind === 'text' && layer.text === 'Hello World')).toHaveLength(1)

    current.undo()
    expect(snapshot()).toEqual(first)
    current.undo()
    expect(snapshot()).toEqual(before)
    current.redo()
    current.redo()
    expect(snapshot()).toEqual(after)
  })

  it('runs a command from the built Sketch text-utilities example through fromNative(context.document)', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('sketch/text-utilities/plugin.sketchplugin'))
    const current = editor()
    const run = await openPlugin(current, bundle, { command: 'baselines' })
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('')
    run.close()
  })

  it('loads the built Sketch date-time plugin through NSLocale and DataSupplier shims', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('sketch/date-time/plugin.sketchplugin'))
    const current = editor()
    const run = await openPlugin(current, bundle, { locale: 'en-US' })
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('')
    run.close()
  })

  it('admits SelectionChanged.finish-only bundles without auto-running, rejects ordinary command launch, and delivers selection events when explicitly started (#5137)', async () => {
    const source = 'sketch/selection-changed/plugin.sketchplugin'
    for (const load of [() => pluginBundleFromFiles(pluginFiles(source)), () => pluginBundleFromZip(fixtureZip(source))]) {
      const bundle = await Promise.resolve().then(load)
      expect(bundle.sketchSelectionActionOnly).toBe(true)
      expect(bundle.manifest.commands).toEqual([])
      const current = editor()
      const beforeFd = encodeDocumentBinary(current.authoredDocument)
      await expect(openPlugin(current, bundle)).rejects.toMatchObject({
        code: 'unsupported_api', message: expect.stringContaining('SelectionChanged'),
      })
      expect(encodeDocumentBinary(current.authoredDocument)).toEqual(beforeFd)
      expect(current.canUndo).toBe(false)
    }
    const sourceBundle = buildSketchPluginBundle(
      {
        name: 'Selection Changed',
        identifier: 'com.sketchapp.examples.selection-changed',
        commands: [{
          name: 'Selection Changed',
          identifier: 'selection-changed',
          script: 'selection-changed.js',
          handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
        }],
      },
      new Map([['selection-changed.js', `
        const sketch = require('sketch');
        const { toArray } = require('util');
        exports.onSelectionChanged = function (context) {
          const doc = sketch.fromNative(context.actionContext.document);
          const count = toArray(context.actionContext.newSelection).length;
          sketch.UI.message(count === 0 ? 'No layers selected' : count === 1 ? '1 layer selected' : count + ' layers selected', doc);
        };
      `]]),
    )
    const doc = blank('Selection Changed Run')
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('ellipse', 40, 0, 20, 20)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const current = new Editor(doc)
    editors.push(current)
    const beforeFd = encodeDocumentBinary(current.authoredDocument)
    const notices: string[] = []
    const listener = createSketchSelectionListener(current, sourceBundle, {
      onNotify: message => notices.push(message),
    })
    listener.start()
    try {
      current.select([a.id])
      await listener.whenIdle()
      current.select([a.id, b.id])
      await listener.whenIdle()
      current.select([])
      await listener.whenIdle()
      expect(notices).toEqual(['1 layer selected', '2 layers selected', 'No layers selected'])
      expect(encodeDocumentBinary(current.authoredDocument)).toEqual(beforeFd)
      expect(current.canUndo).toBe(false)
    } finally {
      listener.stop('user')
    }
  })

  it('can use NSThread and a supplied action context inside a declared manual command', async () => {
    const bundle = buildSketchPluginBundle({
      identifier: 'local.manual', name: 'Thread', commands: [{ script: 'main.js', handler: 'onRun' }],
    }, new Map([['main.js', `function onRun(context) {
      const dictionary = NSThread.mainThread().threadDictionary()
      dictionary.count = context.actionContext.count
      figma.closePlugin(String(NSThread.mainThread().threadDictionary().count))
    }`]]))
    const run = await openPlugin(editor(), bundle, { sketchActionContext: { count: 7 } })
    expect(run.closeMessage).toBe('7')
    run.close()
  })

  it('runs the built Sketch resources example with its bundled World.pdf', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('sketch/resources/plugin.sketchplugin'))
    expect([...(bundle.sketchResources?.keys() ?? [])]).toEqual(['World.pdf'])
    const current = editor()
    const run = await openPlugin(current, bundle)
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('')
      const nodes = Object.values(current.state.doc.nodes)
      const image = nodes.find(node => node.fills?.some(fill => fill.kind === 'image' && String(fill.image).startsWith('data:image/png;base64,')))
      if (!image) throw new Error('Expected the PDF resource image layer')
      expect(image.kind).toBe('rectangle')
      expect(image.width).toBe(100)
      expect(image.height).toBe(100)
      expect(image.transform).toEqual([1, 0, 0, 1, 50, 50])
      const group = nodes.find(node => node.kind === 'frame' && node.children?.includes(image.id))
      if (!group) throw new Error('Expected the enclosing Group layer')
      expect(group.width).toBe(200)
      expect(group.height).toBe(200)
    } finally { run.close() }

    const zipped = await pluginBundleFromZip(fixtureZip('sketch/resources/plugin.sketchplugin'))
    expect([...(zipped.sketchResources?.keys() ?? [])]).toEqual(['World.pdf'])
    const zipEditor = editor()
    const zipRun = await openPlugin(zipEditor, zipped)
    expect(zipRun.closed).toBe(true)
    zipRun.close()
  })

  it.each(['directory', 'zip'])('#5029 World.pdf keeps edited frame clipping through Sketch and FD (%s)', async input => {
    const path = 'sketch/resources/plugin.sketchplugin'
    const bundle = input === 'zip' ? await pluginBundleFromZip(fixtureZip(path)) : await pluginBundleFromFiles(pluginFiles(path))
    const current = editor()
    const run = await openPlugin(current, bundle)
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('')
      const group = Object.values(current.authoredDocument.nodes).find(n => n.kind === 'frame' && n.children.length)
      if (!group) throw new Error('Expected the original Resources group')
      const rgba = (doc: DesignDocument) => {
        const engine = new VectorEngine()
        try {
          engine.load_document(JSON.stringify(doc))
          return Buffer.from(engine.render_rgba(JSON.stringify({
            pageId: doc.pages[0].id, width: 220, height: 220, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
          })))
        } finally { engine.free() }
      }
      const check = (clip: boolean) => {
        const doc = current.authoredDocument
        const reference = rgba(doc)
        expect(reference.byteLength).toBe(220 * 220 * 4)
        expect(reference.some(x => x !== 0)).toBe(true)
        for (const source of [doc, decodeDocumentBinary(encodeDocumentBinary(doc)) as DesignDocument]) {
          const archive = export_sketch_json(JSON.stringify(source))
          const files = unzipSync(archive)
          const page = Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
          expect(JSON.parse(strFromU8(files[page])).layers[0]._class).toBe(clip ? 'artboard' : 'group')
          const reopened = parseDocumentJson(import_sketch_json(archive)).document as DesignDocument
          const container = reopened.nodes[reopened.pages[0].children[0]]
          expect([container.kind, container.clip]).toEqual([clip ? 'frame' : 'group', clip])
          expect(rgba(reopened).equals(reference)).toBe(true)
        }
        return reference
      }
      const baseline = encodeDocumentBinary(current.authoredDocument)
      const full = check(false)
      current.update([group.id], { width: 80, height: 80, clip: true }, 'Clip PDF group')
      const cropped = check(true)
      expect(cropped.equals(full)).toBe(false)
      current.undo()
      expect(encodeDocumentBinary(current.authoredDocument)).toEqual(baseline)
      current.redo()
      expect(rgba(current.authoredDocument).equals(cropped)).toBe(true)
    } finally { run.close() }
  })

  it('runs the built svgo-export example through resource paths and the bundled child_process bridge', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('sketch/svgo-export/plugin.sketchplugin'))
    expect(bundle.sketchResources?.has('node_modules/svgo/bin/svgo')).toBe(true)
    const directory = mkdtempSync(join(tmpdir(), 'futureox-svgo-'))
    try {
      const svgPath = join(directory, 'Rectangle.svg')
      writeFileSync(svgPath, '<svg>\n  <!-- exported -->\n  <rect width="10" height="10" />\n</svg>\n')
      const current = editor()
      const run = await openPlugin(current, bundle, {
        command: 'ExportSlices',
        runSketchCommand: request => {
          // Only this checked-in fixture and the test-owned SVG are authorized.
          const tool = join(fixtureRoot, 'sketch/svgo-export/plugin.sketchplugin/Contents/Resources/node_modules/svgo/bin/svgo')
          expect(request.file).toBe('Contents/Resources/node_modules/svgo/bin/svgo')
          expect(request.args).toContain(svgPath)
          const stdout = execFileSync(process.execPath, ['--permission', '--allow-fs-read=' + tool,
            '--allow-fs-read=' + svgPath, '--allow-fs-write=' + svgPath, tool, svgPath],
            { encoding: 'utf8', timeout: 5000, env: {} })
          return { status: 0, stdout, stderr: '' }
        },
        sketchActionContext: { exports: [{ path: svgPath, request: { format: 'svg' } }] },
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
        expect(readFileSync(svgPath, 'utf8')).toBe('<svg><rect width="10" height="10" /></svg>')
        expect(run.notifications).toContain('Compressing 1 SVG file')
        expect(run.notifications).toContain('Compressed 1 SVG file')
      } finally { run.close() }
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('loads Paddy through @import, NSUserDefaults and documentData shims while failing closed on synchronous prompts', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('sketch/paddy/Paddy.sketchplugin'))
    expect(bundle.manifest.id).toBe('com.davidwilliames.sketch-plugin.paddy')
    expect(bundle.sketchResources?.has('icon.png')).toBe(true)
    const toggled = await openPlugin(editor(), bundle, { command: 'toggleAutomaticUpdating' })
    try {
      expect(toggled.closed).toBe(true)
      expect(toggled.closeMessage).toBe('')
      expect(toggled.notifications).toContain('Paddy automation: disabled ❌')
    } finally { toggled.close() }
    expect(bundle.manifest.commands.map(command => command.command)).toEqual([
      'promptToApplyPadding', 'autoApplyPadding', 'applySpacing', 'toggleAutomaticUpdating',
    ])
    expect(bundle.sketchSelectionFinished).toEqual([
      'promptToApplyPadding', 'autoApplyPadding', 'applySpacing', 'toggleAutomaticUpdating',
    ])
    await expect(openPlugin(editor(), bundle, { command: 'SelectionChanged.finish' }))
      .rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('SelectionChanged') })
    await expect(openPlugin(editor(), bundle, { command: 'promptToApplyPadding' }))
      .rejects.toThrow(/getStringFromUser prompts are unavailable/)
  })

  it('expands CocoaScript @import chains and skips a cycle back edge', async () => {
    const bundle = buildSketchPluginBundle(
      {
        name: 'Import fixture', identifier: 'fixture.import',
        commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
      },
      new Map([
        ['command.js', "const prefix = 'imported';\n@import 'utils.js'\nfunction onRun() { figma.closePlugin(prefix + ':' + utilValue) }"],
        ['utils.js', "var utilValue = 42;\n@import 'command.js'"],
      ]),
    )
    const run = await openPlugin(editor(), bundle)
    expect(run.closeMessage).toBe('imported:42')
    run.close()
    expect(() => buildSketchPluginBundle(
      { name: 'Missing import', commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }] },
      new Map([['command.js', "@import 'absent.js'\nfunction onRun() {}"]]),
    )).toThrow(/Sketch @import could not find/)
  })

  it('loads and runs the community Figma sort-it and nester plugins', async () => {
    const sortIt = await pluginBundleFromFiles(pluginFiles('community/figma-sort-it'), await compiler())
    const sortEditor = editor()
    const sorted = await openPlugin(sortEditor, sortIt, { command: 'asc' })
    expect(sorted.closed).toBe(true)
    expect(sorted.closeMessage).toContain('sorted')
    sorted.close()

    const nester = await pluginBundleFromFiles(pluginFiles('community/nester'))
    const nestEditor = editor()
    const nested = await openPlugin(nestEditor, nester)
    expect(nested.closed).toBe(true)
    expect(nested.closeMessage).toContain('nothing to nest')
    nested.close()
  })

  it('accepts 1240-entry Sketch bundles through both archive and folder loaders', async () => {
    const entries: Record<string, Uint8Array> = {
      'Contents/Sketch/manifest.json': strToU8(JSON.stringify({
        name: 'Bundled resources', identifier: 'fixture.resources',
        commands: [{ identifier: 'run', name: 'Run', script: 'run.js', handler: 'onRun' }],
      })),
      'Contents/Sketch/run.js': strToU8('function onRun() { figma.closePlugin() }'),
    }
    for (let index = 0; index < 1238; index++) entries[`Contents/Resources/node_modules/svgo/bin/asset-${index}.txt`] = strToU8(String(index))
    const bundle = await pluginBundleFromZip(zipSync(entries))
    expect(bundle.manifest.name).toBe('Bundled resources')
    expect(bundle.sketchResources?.size).toBe(1238)
    expect(bundle.sketchResources?.get('node_modules/svgo/bin/asset-7.txt')).toEqual(strToU8('7'))

    const files = Object.entries(entries).map(([name, bytes]) => ({
      name, webkitRelativePath: name, size: bytes.byteLength,
      text: async () => new TextDecoder().decode(bytes),
      arrayBuffer: async () => bytes.slice().buffer,
    }))
    const folder = await pluginBundleFromFiles(files)
    expect(folder.sketchResources?.size).toBe(1238)
    expect(folder.sketchResources?.get('node_modules/svgo/bin/asset-1237.txt')).toEqual(strToU8('1237'))
  })

  it('installs the real folder fixtures through the Figma and Sketch zip loaders', async () => {
    const figma = await pluginBundleFromZip(fixtureZip('figma/piechart'), await compiler())
    expect(figma.manifest.name).toBe('Pie Chart Sample')
    const sketch = pluginBundleFromZip(fixtureZip('sketch/hello-world/plugin.sketchplugin'))
    expect(sketch.manifest.name).toBe('Hello World')
    expect(sketch.sketchAdapter).toBe(true)
  })

  function nestedCardDocument() {
    const doc = blank('Nested card reattach')
    doc.schemaVersion = 38
    const master = node('frame', 180, 40, 100, 47)
    master.name = 'Unique Nested Card'
    const masterText = node('text', 0, 0, 100, 20)
    masterText.name = 'Title'
    masterText.text = 'Original'
    masterText.fontSize = 16
    masterText.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    master.children = [masterText.id]
    const frame = node('frame', 34, 31, 100, 47)
    frame.name = 'Unique Nested Card'
    const frameText = node('text', 0, 0, 100, 20)
    frameText.name = 'Title'
    frameText.text = 'Updated'
    frameText.fontSize = 16
    frameText.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    frame.children = [frameText.id]
    doc.nodes[master.id] = master
    doc.nodes[masterText.id] = masterText
    doc.nodes[frame.id] = frame
    doc.nodes[frameText.id] = frameText
    doc.pages[0].children = [master.id, frame.id]
    Components.createMain(doc, [master.id], doc.pages[0].id)
    return { doc, masterId: master.id, masterTextId: masterText.id, frameId: frame.id, frameTextId: frameText.id }
  }

  async function communityBundle(packaging: 'zip' | 'directory', path: string) {
    const compile = await compiler()
    return packaging === 'zip'
      ? pluginBundleFromZip(fixtureZip(path), compile)
      : pluginBundleFromFiles(pluginFiles(path), compile)
  }

  it.each(['zip', 'directory'] as const)('reattach instance keeps nested custom text and undo through %s', async packaging => {
    const fixture = nestedCardDocument()
    const current = new Editor(fixture.doc)
    editors.push(current)
    current.select([fixture.frameId])
    const before = current.authoredDocument
    const bundle = await communityBundle(packaging, 'community/reattach-instance')
    const run = await openPlugin(current, bundle)
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('1 processed, 0 skipped')
      expect(run.logs.join('\n')).not.toContain('TypeError')
      expect(current.state.doc.nodes[fixture.frameId]).toBeUndefined()
      const instances = Object.values(current.state.doc.nodes).filter(item => item.instance)
      expect(instances).toHaveLength(1)
      expect(instances[0].name).toBe('Unique Nested Card')
      expect(instances[0].transform.slice(4)).toEqual([34, 31])
      expect(instances[0].width).toBe(100)
      expect(instances[0].height).toBe(47)
      expect(instances[0].children).toHaveLength(1)
      expect(current.state.doc.nodes[instances[0].children[0]]?.text).toBe('Updated')
      expect(current.state.doc.nodes[fixture.masterTextId]?.text).toBe('Original')
      expect(current.undo()?.status).toBe('committed')
      expect(current.authoredDocument).toEqual(before)
    } finally { run.close() }
  })

  it.each(['zip', 'directory'] as const)('reattach instance preserves mixed nested text styles through %s', async packaging => {
    const fixture = nestedCardDocument()
    const sourceText = fixture.doc.nodes[fixture.frameTextId]
    sourceText.textRuns = [{ start: 0, end: 3, fontSize: 24, color: '#ff0000' }]
    const current = new Editor(fixture.doc)
    editors.push(current)
    current.select([fixture.frameId])
    const bundle = await communityBundle(packaging, 'community/reattach-instance')
    const run = await openPlugin(current, bundle)
    try {
      expect(run.closeMessage).toBe('1 processed, 0 skipped')
      expect(run.logs.join('\n')).not.toContain('TypeError')
      const instance = Object.values(current.state.doc.nodes).find(item => item.instance)
      expect(instance?.children).toHaveLength(1)
      const text = current.state.doc.nodes[instance?.children[0] ?? '']
      expect(text?.text).toBe('Updated')
      const runs = text?.textRuns ?? []
      const runAt = (index: number) => runs.find(item => item.start <= index && item.end > index)
      for (const index of [0, 1, 2]) expect(runAt(index)).toMatchObject({ fontSize: 24, color: '#ff0000' })
      for (const index of [3, 4, 5, 6]) {
        expect(runAt(index)?.fontSize ?? 16).toBe(16)
        expect(runAt(index)?.color).not.toBe('#ff0000')
      }
    } finally { run.close() }
  })

  it.each(['zip', 'directory'] as const)('reattach instance no-selection and no-match controls leave the document unchanged (%s)', async packaging => {
    const fixture = nestedCardDocument()
    fixture.doc.nodes[fixture.frameId].name = 'No Matching Frame'
    const current = new Editor(fixture.doc)
    editors.push(current)
    const before = current.authoredDocument
    const revision = current.state.version
    const bundle = await communityBundle(packaging, 'community/reattach-instance')
    const none = await openPlugin(current, bundle)
    try {
      expect(none.closeMessage).toBe('Select frames you want to replace with instances')
      expect(current.state.version).toBe(revision)
      expect(current.authoredDocument).toBe(before)
      expect(current.canUndo).toBe(false)
    } finally { none.close() }
    current.select([fixture.frameId])
    const unmatched = await openPlugin(current, bundle)
    try {
      expect(unmatched.closeMessage).toBe('0 processed, 1 skipped')
      expect(current.state.version).toBe(revision)
      expect(current.authoredDocument).toBe(before)
      expect(current.canUndo).toBe(false)
      expect(current.state.doc.nodes[fixture.frameId]).toBeDefined()
      expect(current.state.doc.nodes[fixture.frameTextId]?.text).toBe('Updated')
    } finally { unmatched.close() }
  })

  it.each(['zip', 'directory'] as const)('Component Page move plus Reattach Instance relinks across pages through %s', async packaging => {
    const fixture = nestedCardDocument()
    const current = new Editor(fixture.doc)
    editors.push(current)
    const untouched = editor()
    const untouchedBefore = untouched.authoredDocument
    current.select([fixture.masterId])
    const componentPage = await communityBundle(packaging, 'community/component-to-page')
    const moved = await openPlugin(current, componentPage, { command: 'move' })
    try {
      expect(moved.closed).toBe(true)
      expect(moved.closeMessage).toContain('Successfully moved 1 component')
      const componentsPage = current.state.doc.pages.find(page => page.name === 'Components')
      expect(componentsPage).toBeDefined()
      expect(componentsPage?.children).toContain(fixture.masterId)
      expect(current.state.doc.pages[0].children).not.toContain(fixture.masterId)
      const linked = current.state.doc.pages[0].children
        .map(id => current.state.doc.nodes[id])
        .find(item => item?.instance && item.name === 'Unique Nested Card')
      expect(linked?.instance?.componentId).toBe(fixture.masterId)
      expect(linked?.transform.slice(4)).toEqual([180, 40])
    } finally { moved.close() }

    current.select([fixture.frameId])
    const reattach = await communityBundle(packaging, 'community/reattach-instance')
    const relinked = await openPlugin(current, reattach)
    try {
      expect(relinked.closed).toBe(true)
      expect(relinked.closeMessage).toBe('1 processed, 0 skipped')
      expect(relinked.logs.join('\n')).not.toMatch(/TypeError|cannot read/i)
      expect(current.state.doc.nodes[fixture.frameId]).toBeUndefined()
      const instances = Object.values(current.state.doc.nodes).filter(item => item.instance)
      expect(instances).toHaveLength(2)
      const replacement = instances.find(item => item.transform.slice(4).join(',') === '34,31')
      expect(replacement?.instance?.componentId).toBe(fixture.masterId)
      expect(replacement?.width).toBe(100)
      expect(replacement?.height).toBe(47)
      expect(replacement?.children).toHaveLength(1)
      expect(current.state.doc.nodes[replacement?.children[0] ?? '']?.text).toBe('Updated')
      expect(untouched.authoredDocument).toBe(untouchedBefore)
    } finally { relinked.close() }
  })

  it('removing a linked master fails closed and leaves the document untouched', async () => {
    const fixture = nestedCardDocument()
    const current = new Editor(fixture.doc)
    editors.push(current)
    current.select([fixture.frameId])
    const before = encodeDocumentBinary(current.authoredDocument)
    const bundle = await communityBundle('zip', 'community/reattach-instance')
    const failure = await openPlugin(current, {
      manifest: { ...bundle.manifest, name: 'Failing reattach copy' },
      main: `
        const frame = figma.currentPage.selection[0]
        const target = frame.clone()
        target.remove()
        throw new Error('controlled reattach failure after remove')
      `,
      ui: null,
    }).then(() => null, (error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(current.state.doc.nodes[fixture.frameId]).toBeDefined()
    expect(current.state.doc.nodes[fixture.frameTextId]?.text).toBe('Updated')
    expect(current.canUndo).toBe(false)
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
  })
})
