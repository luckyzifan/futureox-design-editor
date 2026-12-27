import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultTextStyle, node, paint, stroke, uid, type DesignDocument, type DesignNode } from '../../model'
import { PLUGIN_LIMITS } from './limits'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { isOfflineCodegenPluginManifest, parsePluginManifest, pluginUiLimitBytes } from './manifest'
import { openPlugin } from './runtime'
import { buildSketchPluginBundle } from './sketch-plugin'
import {
  ADAPTED_SKETCH_SELECT_SIMILAR_CRITERIA,
  ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST,
  ADAPTED_SKETCH_SELECT_SIMILAR_SCOPES,
  createAdaptedSketchSelectSimilarBundle,
} from './sketch-select-similar-adapted'
import { createSketchSelectionListener } from './sketch-selection-listener'
import { isVerifiedSketchDebugSourceMapBytes } from './sketch-resources'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []

afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
})

function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function makeFolderFiles(entries: Record<string, Uint8Array>, root = 'plugin'): PluginFile[] {
  return Object.entries(entries).map(([rel, bytes]) => ({
    name: rel.split('/').pop() ?? rel,
    webkitRelativePath: `${root}/${rel}`,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  }))
}

function makeSketchEntries(
  manifest: Record<string, unknown>,
  scripts: Record<string, string>,
  resources: Record<string, Uint8Array> = {},
): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {
    'Test.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(manifest)),
  }
  for (const [rel, content] of Object.entries(scripts)) {
    out[`Test.sketchplugin/Contents/Sketch/${rel}`] = strToU8(content)
  }
  for (const [rel, bytes] of Object.entries(resources)) {
    out[`Test.sketchplugin/Contents/Resources/${rel}`] = bytes
  }
  return out
}

function walkDir(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const full = join(directory, name)
    if (statSync(full).isDirectory()) walkDir(full, base, out)
    else if (statSync(full).isFile()) out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

function fixtureFolderFiles(relativeDir: string): PluginFile[] {
  const directory = join(fixtureRoot, relativeDir)
  return walkDir(directory, directory).map(name => {
    const full = join(directory, name)
    return {
      name,
      webkitRelativePath: name,
      size: statSync(full).size,
      text: async () => readFileSync(full, 'utf8'),
      arrayBuffer: async () => {
        const bytes = readFileSync(full)
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      },
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const directory = join(fixtureRoot, relativeDir)
  return zipSync(
    Object.fromEntries(walkDir(directory, directory).map(name => [name, new Uint8Array(readFileSync(join(directory, name)))])),
  )
}

function buildValidV3SourceMap(fileName: string, targetBytes: number): Uint8Array {
  const base = {
    version: 3,
    file: fileName,
    sourceRoot: '',
    sources: [`src/${fileName}`],
    names: ['alpha', 'beta'],
    mappings: '',
  }
  const overhead = new TextEncoder().encode(JSON.stringify(base)).byteLength
  const padLen = Math.max(8, targetBytes - overhead)
  const mappings = 'AAAA;'.repeat(Math.ceil(padLen / 5)).slice(0, padLen)
  return strToU8(JSON.stringify({ ...base, mappings }))
}

function renderWorkingPagePixels(doc: DesignDocument, width = 320, height = 240): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return new Uint8Array(engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 120, y: 100, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'figma',
    })))
  } finally {
    engine.free()
  }
}

describe('#5070 Sketch Select Similar Layers 1.6.1 fail-closed CocoaScript boundary & 33-command restricted JS adaptation', () => {
  it('keeps original Objective-C CocoaScript Select Similar Layers failing closed without mutating FD or selection', async () => {
    const entries = makeSketchEntries(
      {
        name: 'Select Similar Layers',
        identifier: 'com.wonderbit.sketch.select-similar-layers',
        version: '1.6.1',
        commands: [
          { name: 'Same Fill Color (Page)', identifier: 'same-fill-page', script: 'script.cocoascript', handler: 'sameFillColor' },
        ],
      },
      {
        'script.cocoascript': 'function sameFillColor(context) {\n  var selectedLayer = context.selection[0];\n  var klass = [selectedLayer class];\n  return klass;\n}',
      },
    )
    const doc = blank('Original Select Similar')
    const r1 = node('rectangle', 0, 0, 40, 40)
    const r2 = node('rectangle', 60, 0, 40, 40)
    r1.fills = [paint('#ff0000')]
    r2.fills = [paint('#ff0000')]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]
    const ed = makeEditor(doc)
    ed.select([r1.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    for (const bundle of [pluginBundleFromZip(zipSync(entries)), await pluginBundleFromFiles(makeFolderFiles(entries))]) {
      await expect(openPlugin(ed, bundle, { command: 'same-fill-page' })).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('CocoaScript Objective-C selector syntax'),
      })
      expect(ed.state.selection).toEqual([r1.id])
      expect(ed.canUndo).toBe(false)
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    }
  })

  it('executes all 11 criteria x 3 scopes (33 commands) with exact scope isolation, empty/mixed selection handling, and zero FD mutation', async () => {
    expect(ADAPTED_SKETCH_SELECT_SIMILAR_CRITERIA).toHaveLength(11)
    expect(ADAPTED_SKETCH_SELECT_SIMILAR_SCOPES).toHaveLength(3)
    expect(ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST.commands).toHaveLength(33)
    expect(ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST.identifier).toBe('futureox.adapted.sketch.select-similar-layers')
    expect(ADAPTED_SKETCH_SELECT_SIMILAR_MANIFEST.name).toContain('Restricted JS Adaptation')

    const bundle = createAdaptedSketchSelectSimilarBundle()
    expect(bundle.manifest.commands).toHaveLength(33)

    const doc = blank('Select Similar 33')
    doc.schemaVersion = 4
    const page1 = doc.pages[0]
    const page2 = { id: uid(), name: 'Page 2', background: page1.background, children: [] as string[] }
    const symbolsPage = { id: uid(), name: 'Symbols', background: page1.background, children: [] as string[] }
    doc.pages.push(page2, symbolsPage)

    // Shared text style for text-style tests
    doc.designSystem = {
      ...emptySystem(),
      styles: {
        'ts-heading': { name: 'Heading', kind: 'text', value: defaultTextStyle() },
      },
    }

    // Two SymbolMasters on Symbols page
    const master1 = node('frame', 0, 0, 40, 40)
    master1.name = 'Icon/Check'
    master1.component = { variants: {}, properties: {} }
    const master2 = node('frame', 80, 0, 40, 40)
    master2.name = 'Icon/Cross'
    master2.component = { variants: {}, properties: {} }
    doc.nodes[master1.id] = master1
    doc.nodes[master2.id] = master2
    symbolsPage.children.push(master1.id, master2.id)

    const makeRect = (
      id: string,
      name: string,
      x: number,
      opts: {
        fill?: string
        extraFill?: string
        strokeColor?: string
        strokeWidth?: number
        opacity?: number
        blend?: DesignNode['blend']
      },
    ): DesignNode => {
      const r = node('rectangle', x, 0, 30, 30)
      r.id = id
      r.name = name
      r.fills = opts.fill ? [paint(opts.fill)] : []
      if (opts.extraFill) r.fills.push(paint(opts.extraFill))
      r.strokes = opts.strokeColor ? [stroke(opts.strokeColor, opts.strokeWidth ?? 2)] : []
      r.opacity = opts.opacity ?? 1
      r.blend = opts.blend ?? 'normal'
      doc.nodes[r.id] = r
      return r
    }

    const makeText = (
      id: string,
      name: string,
      x: number,
      opts: { size: number; color: string; family?: string; sharedStyleId?: string },
    ): DesignNode => {
      const t = node('text', x, 50, 80, 24)
      t.id = id
      t.name = name
      t.text = name
      t.fontSize = opts.size
      t.textStyle = { ...defaultTextStyle(), ...(opts.family ? { family: opts.family } : {}) }
      t.fills = [paint(opts.color)]
      if (opts.sharedStyleId) t.styleRefs = { textStyle: opts.sharedStyleId }
      doc.nodes[t.id] = t
      return t
    }

    const makeInst = (id: string, name: string, componentId: string, x: number): DesignNode => {
      const inst = node('frame', x, 90, 40, 40)
      inst.id = id
      inst.name = name
      inst.instance = { componentId, overrides: {}, propertyValues: {} }
      doc.nodes[inst.id] = inst
      return inst
    }

    // Artboard A: Group 1 (primary targets) + Group 2 (same-artboard matches)
    const abA = node('frame', 0, 0, 400, 300)
    abA.id = 'ab-a'
    abA.name = 'Artboard A'
    abA.fills = []
    const g1 = node('group', 10, 10, 180, 180)
    g1.id = 'g-1'
    g1.name = 'Group 1'
    const g2 = node('group', 200, 10, 180, 180)
    g2.id = 'g-2'
    g2.name = 'Group 2'

    // Group 1 members
    const rA1 = makeRect('r-a1', 'Chip', 0, { fill: '#ff0000', strokeColor: '#00ff00', strokeWidth: 2, opacity: 0.5, blend: 'multiply' })
    const rA2 = makeRect('r-a2', 'Chip', 40, { fill: '#ff0000', strokeColor: '#00ff00', strokeWidth: 2, opacity: 0.5, blend: 'multiply' })
    const rA3 = makeRect('r-a3', 'Alt', 80, { fill: '#ff0000', extraFill: '#0000ff', strokeColor: '#00ff00', strokeWidth: 4, opacity: 0.8, blend: 'screen' })
    const rBlue = makeRect('r-blue', 'BlueBox', 120, { fill: '#0000ff', strokeColor: '#222222', strokeWidth: 1 })
    const tA1 = makeText('t-a1', 'Title', 0, { size: 24, color: '#111111', sharedStyleId: 'ts-heading' })
    const tA2 = makeText('t-a2', 'Title', 90, { size: 24, color: '#111111', sharedStyleId: 'ts-heading' })
    const tA3 = makeText('t-a3', 'Body', 0, { size: 14, color: '#333333' })
    const iA1 = makeInst('i-a1', 'IconA1', master1.id, 0)
    const iA2 = makeInst('i-a2', 'IconA2', master1.id, 50)
    const iA3 = makeInst('i-a3', 'IconA3', master2.id, 100)
    g1.children = [rA1.id, rA2.id, rA3.id, rBlue.id, tA1.id, tA2.id, tA3.id, iA1.id, iA2.id, iA3.id]

    // Group 2 (same Artboard A, different Group)
    const rG2 = makeRect('r-g2', 'Chip', 0, { fill: '#ff0000', strokeColor: '#00ff00', strokeWidth: 2, opacity: 0.5, blend: 'multiply' })
    const tG2 = makeText('t-g2', 'Title', 0, { size: 24, color: '#111111', sharedStyleId: 'ts-heading' })
    const iG2 = makeInst('i-g2', 'IconG2', master1.id, 0)
    g2.children = [rG2.id, tG2.id, iG2.id]
    abA.children = [g1.id, g2.id]

    // Artboard B (same Page 1, different Artboard)
    const abB = node('frame', 500, 0, 300, 300)
    abB.id = 'ab-b'
    abB.name = 'Artboard B'
    abB.fills = []
    const rB1 = makeRect('r-b1', 'Chip', 0, { fill: '#ff0000', strokeColor: '#00ff00', strokeWidth: 2, opacity: 0.5, blend: 'multiply' })
    const rBBlue = makeRect('r-b-blue', 'BlueBox', 40, { fill: '#0000ff', strokeColor: '#222222', strokeWidth: 1 })
    const tB1 = makeText('t-b1', 'Title', 0, { size: 24, color: '#111111', sharedStyleId: 'ts-heading' })
    const iB1 = makeInst('i-b1', 'IconB1', master1.id, 0)
    abB.children = [rB1.id, rBBlue.id, tB1.id, iB1.id]

    // Page 2 mirror layer (must NEVER be matched while Page 1 is active)
    const rPage2 = makeRect('r-p2', 'Chip', 0, { fill: '#ff0000', strokeColor: '#00ff00', strokeWidth: 2, opacity: 0.5, blend: 'multiply' })

    doc.nodes[abA.id] = abA
    doc.nodes[g1.id] = g1
    doc.nodes[g2.id] = g2
    doc.nodes[abB.id] = abB
    page1.children.push(abA.id, abB.id)
    page2.children.push(rPage2.id)

    const ed = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    const runCommand = async (seedSelection: string[], command: string) => {
      ed.select(seedSelection)
      const run = await openPlugin(ed, bundle, { command })
      const notifications = [...run.notifications]
      run.close()
      return { selection: [...ed.state.selection], notifications }
    }

    // 1. Empty selection guard: notifies, keeps selection empty, FD untouched
    const emptyRes = await runCommand([], 'same-fill-color-page')
    expect(emptyRes.selection).toEqual([])
    expect(emptyRes.notifications.length).toBeGreaterThan(0)

    // 2. Verify all 33 commands (11 criteria x 3 scopes) with exact expectations
    const cases: Array<{ seed: string[]; command: string; expected: string[] }> = [
      // fill-color: r-a1 has single red fill; r-a3 has red+blue multi-fill so differs!
      { seed: ['r-a1'], command: 'same-fill-color-group', expected: ['r-a1', 'r-a2'] },
      { seed: ['r-a1'], command: 'same-fill-color-artboard', expected: ['r-a1', 'r-a2', 'r-g2'] },
      { seed: ['r-a1'], command: 'same-fill-color-page', expected: ['r-a1', 'r-a2', 'r-g2', 'r-b1'] },
      // fill-style: distinguishes single red vs red+blue
      { seed: ['r-a1'], command: 'same-fill-style-group', expected: ['r-a1', 'r-a2'] },
      { seed: ['r-a1'], command: 'same-fill-style-artboard', expected: ['r-a1', 'r-a2', 'r-g2'] },
      { seed: ['r-a1'], command: 'same-fill-style-page', expected: ['r-a1', 'r-a2', 'r-g2', 'r-b1'] },
      // border-color: r-a3 ALSO has #00ff00 border (width 4), so border-color matches r-a3 too!
      { seed: ['r-a1'], command: 'same-border-color-group', expected: ['r-a1', 'r-a2', 'r-a3'] },
      { seed: ['r-a1'], command: 'same-border-color-artboard', expected: ['r-a1', 'r-a2', 'r-a3', 'r-g2'] },
      { seed: ['r-a1'], command: 'same-border-color-page', expected: ['r-a1', 'r-a2', 'r-a3', 'r-g2', 'r-b1'] },
      // border-style: includes thickness (2 vs 4), so excludes r-a3!
      { seed: ['r-a1'], command: 'same-border-style-group', expected: ['r-a1', 'r-a2'] },
      { seed: ['r-a1'], command: 'same-border-style-artboard', expected: ['r-a1', 'r-a2', 'r-g2'] },
      { seed: ['r-a1'], command: 'same-border-style-page', expected: ['r-a1', 'r-a2', 'r-g2', 'r-b1'] },
      // font-and-size
      { seed: ['t-a1'], command: 'same-font-and-size-group', expected: ['t-a1', 't-a2'] },
      { seed: ['t-a1'], command: 'same-font-and-size-artboard', expected: ['t-a1', 't-a2', 't-g2'] },
      { seed: ['t-a1'], command: 'same-font-and-size-page', expected: ['t-a1', 't-a2', 't-g2', 't-b1'] },
      // text-style (shared text style id)
      { seed: ['t-a1'], command: 'same-text-style-group', expected: ['t-a1', 't-a2'] },
      { seed: ['t-a1'], command: 'same-text-style-artboard', expected: ['t-a1', 't-a2', 't-g2'] },
      { seed: ['t-a1'], command: 'same-text-style-page', expected: ['t-a1', 't-a2', 't-g2', 't-b1'] },
      // opacity (0.5)
      { seed: ['r-a1'], command: 'same-opacity-group', expected: ['r-a1', 'r-a2'] },
      { seed: ['r-a1'], command: 'same-opacity-artboard', expected: ['r-a1', 'r-a2', 'r-g2'] },
      { seed: ['r-a1'], command: 'same-opacity-page', expected: ['r-a1', 'r-a2', 'r-g2', 'r-b1'] },
      // blending-mode (Multiply)
      { seed: ['r-a1'], command: 'same-blending-mode-group', expected: ['r-a1', 'r-a2'] },
      { seed: ['r-a1'], command: 'same-blending-mode-artboard', expected: ['r-a1', 'r-a2', 'r-g2'] },
      { seed: ['r-a1'], command: 'same-blending-mode-page', expected: ['r-a1', 'r-a2', 'r-g2', 'r-b1'] },
      // layer-name ('Chip')
      { seed: ['r-a1'], command: 'same-layer-name-group', expected: ['r-a1', 'r-a2'] },
      { seed: ['r-a1'], command: 'same-layer-name-artboard', expected: ['r-a1', 'r-a2', 'r-g2'] },
      { seed: ['r-a1'], command: 'same-layer-name-page', expected: ['r-a1', 'r-a2', 'r-g2', 'r-b1'] },
      // layer-type ('Text')
      { seed: ['t-a1'], command: 'same-layer-type-group', expected: ['t-a1', 't-a2', 't-a3'] },
      { seed: ['t-a1'], command: 'same-layer-type-artboard', expected: ['t-a1', 't-a2', 't-a3', 't-g2'] },
      { seed: ['t-a1'], command: 'same-layer-type-page', expected: ['t-a1', 't-a2', 't-a3', 't-g2', 't-b1'] },
      // symbol-master (master1)
      { seed: ['i-a1'], command: 'same-symbol-master-group', expected: ['i-a1', 'i-a2'] },
      { seed: ['i-a1'], command: 'same-symbol-master-artboard', expected: ['i-a1', 'i-a2', 'i-g2'] },
      { seed: ['i-a1'], command: 'same-symbol-master-page', expected: ['i-a1', 'i-a2', 'i-g2', 'i-b1'] },
    ]
    expect(cases).toHaveLength(33)
    for (const tc of cases) {
      const res = await runCommand(tc.seed, tc.command)
      expect(res.selection, `command ${tc.command}`).toEqual(tc.expected)
    }

    // 3. Mixed multi-layer selection union (red + blue across page)
    const mixedFill = await runCommand(['r-a1', 'r-blue'], 'same-fill-color-page')
    expect(mixedFill.selection).toEqual(['r-a1', 'r-a2', 'r-blue', 'r-g2', 'r-b1', 'r-b-blue'])

    // 4. Mixed selection with irrelevant layer type (Text + ShapePath on font-and-size)
    const mixedFont = await runCommand(['t-a1', 'r-a1'], 'same-font-and-size-artboard')
    expect(mixedFont.selection).toEqual(['t-a1', 't-a2', 't-g2'])

    // 5. Incompatible selection (ShapePath only on symbol-master): notifies and keeps selection untouched
    const incompatible = await runCommand(['r-a1'], 'same-symbol-master-page')
    expect(incompatible.selection).toEqual(['r-a1'])
    expect(incompatible.notifications.length).toBeGreaterThan(0)

    // 6. Zero FD mutation and zero undo entries across all 36 runs
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    expect(ed.canUndo).toBe(false)
  })
})

describe('#5101 Sketch Rename It 4.5.4 webpack v3 debug source maps resource classification', () => {
  it('admits Rename It-shaped package with ~2.46 MiB v3 .js.map files + 398 KiB runtime resources, excluding source maps from runtime access', async () => {
    const resources: Record<string, Uint8Array> = {}
    // Six webpack v3 debug source maps totaling ~2.46 MiB (> 2 MiB runtime cap on their own)
    for (let i = 1; i <= 6; i++) {
      const mapName = `_webpack_resources/bundle-${i}.js.map`
      const mapBytes = buildValidV3SourceMap(`bundle-${i}.js`, 410_000)
      expect(isVerifiedSketchDebugSourceMapBytes(mapName, mapBytes)).toBe(true)
      resources[mapName] = mapBytes
    }
    // Companion CSS v3 source map as well
    resources['styles/panel.css.map'] = buildValidV3SourceMap('panel.css', 12_000)
    // Twelve real runtime resources totaling ~398 KiB (< 2 MiB runtime cap)
    const runtimeAssets: Record<string, Uint8Array> = {
      'webview.html': strToU8('<!doctype html><html><body>Rename It</body></html>'),
      'webview.js': strToU8('console.log("ok");' + ' '.repeat(180_000)),
      'vendor.js': strToU8('var v=1;' + ' '.repeat(180_000)),
      'strings.json': strToU8(JSON.stringify({ ok: true })),
    }
    for (let i = 0; i < 8; i++) {
      runtimeAssets[`icons/icon-${i}.svg`] = strToU8('<svg width="16" height="16"></svg>' + ' '.repeat(4_000))
    }
    Object.assign(resources, runtimeAssets)

    const entries = makeSketchEntries(
      {
        name: 'Rename It',
        identifier: 'com.rodi01.sketch.renameit',
        version: '4.5.4',
        commands: [
          { name: 'Rename Selected Layers', identifier: 'rename-layers', script: 'command.js', handler: 'onRun' },
        ],
      },
      {
        'command.js': `
          const fs = require('fs');
          function onRun(context) {
            const htmlUrl = context.plugin.urlForResourceNamed('webview.html');
            const mapUrl = context.plugin.urlForResourceNamed('_webpack_resources/bundle-1.js.map');
            let mapReadError = '';
            try {
              fs.readFileSync('Contents/Resources/_webpack_resources/bundle-1.js.map', 'utf8');
            } catch (err) {
              mapReadError = String(err && err.message || err);
            }
            const html = fs.readFileSync('Contents/Resources/webview.html', 'utf8');
            figma.ui.postMessage({
              hasHtmlUrl: Boolean(htmlUrl),
              mapUrl: mapUrl,
              htmlContainsTitle: html.indexOf('Rename It') >= 0,
              mapReadRejected: mapReadError.length > 0,
            });
          }
          module.exports = { onRun };
        `,
        // Companion command .js.map under Contents/Sketch/ is also ignored
        'command.js.map': new TextDecoder().decode(buildValidV3SourceMap('command.js', 50_000)),
      },
      resources,
    )

    for (const bundle of [pluginBundleFromZip(zipSync(entries)), await pluginBundleFromFiles(makeFolderFiles(entries))]) {
      expect(bundle.sketchResources?.size).toBe(Object.keys(runtimeAssets).length)
      expect(bundle.sketchResources?.has('webview.html')).toBe(true)
      expect(bundle.sketchResources?.has('_webpack_resources/bundle-1.js.map')).toBe(false)
      expect(bundle.sketchResources?.has('styles/panel.css.map')).toBe(false)

      const ed = makeEditor(blank('Rename It Resource Probe'))
      const messages: unknown[] = []
      const run = await openPlugin(ed, bundle, {
        command: 'rename-layers',
        onPostMessage: msg => messages.push(msg),
      })
      run.close()
      expect(messages).toEqual([{
        hasHtmlUrl: true,
        mapUrl: null,
        htmlContainsTitle: true,
        mapReadRejected: true,
      }])
    }
  })

  it('still fails closed on spoofed .js.map payloads and real > 2 MiB runtime resources', async () => {
    const manifest = {
      name: 'Oversized Probe',
      identifier: 'qa.oversized.probe',
      commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
    }
    const script = { 'main.js': 'function onRun() {}' }

    const spoofedCases: Array<[string, Uint8Array]> = [
      // Not valid JSON
      ['fake-text.js.map', strToU8('x'.repeat(2 * 1024 * 1024 + 64))],
      // Wrong source map version
      ['v2.js.map', strToU8(JSON.stringify({ version: 2, sources: ['a.js'], mappings: 'A'.repeat(2 * 1024 * 1024 + 64) }))],
      // Unexpected extra key smuggling arbitrary data
      ['smuggle.js.map', strToU8(JSON.stringify({ version: 3, sources: ['a.js'], mappings: 'AAAA', payload: 'X'.repeat(2 * 1024 * 1024 + 64) }))],
      // Invalid non-VLQ characters in mappings
      ['bad-vlq.js.map', strToU8(JSON.stringify({ version: 3, sources: ['a.js'], mappings: 'alert(1);' + '!'.repeat(2 * 1024 * 1024 + 64) }))],
      // Real runtime asset exceeding unchanged 2 MiB cap
      ['real-bundle.js', strToU8('a'.repeat(2 * 1024 * 1024 + 64))],
    ]

    for (const [name, bytes] of spoofedCases) {
      expect(isVerifiedSketchDebugSourceMapBytes(name, bytes)).toBe(false)
      const entries = makeSketchEntries(manifest, script, { [name]: bytes })
      expect(() => pluginBundleFromZip(zipSync(entries)), `zip ${name}`).toThrow(expect.objectContaining({
        code: 'plugin_limit',
        message: expect.stringContaining('2 MiB'),
      }))
      await expect(pluginBundleFromFiles(makeFolderFiles(entries)), `folder ${name}`).rejects.toMatchObject({
        code: 'plugin_limit',
        message: expect.stringContaining('2 MiB'),
      })
    }
  })
})

describe('#5135 Sketch Batch Create Symbols 3.0.0: 200 & 500 layers within unchanged 20,000 host-call budget', () => {
  const batchCreateEntries = makeSketchEntries(
    {
      name: 'Batch Create Symbols',
      identifier: 'com.example.sketch-batch-create-symbols',
      version: '3.0.0',
      commands: [{ name: 'Use Layer Names', identifier: 'use-layer-names', script: 'batch.js', handler: 'createSymbols' }],
    },
    {
      'batch.js': `
        const sketch = require('sketch');
        function createSymbols(context) {
          const selections = Array.from(context.selection);
          if (!selections.length) {
            sketch.UI.message('Please choose a layer or artboard.');
            return;
          }
          selections.map(function (selection) {
            MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([selection], selection.name(), true);
          });
        }
        module.exports = { createSymbols };
      `,
    },
  )

  it('keeps PLUGIN_LIMITS.hostCalls unchanged at 20,000 and completes 200 and 500 layers across ZIP and folder packages with single undo/redo', async () => {
    expect(PLUGIN_LIMITS.hostCalls).toBe(20_000)

    const zipBundle = pluginBundleFromZip(zipSync(batchCreateEntries))
    const folderBundle = await pluginBundleFromFiles(makeFolderFiles(batchCreateEntries))

    for (const [count, bundle] of [[200, zipBundle], [200, folderBundle], [500, zipBundle]] as const) {
      const doc = blank(`Batch ${count}`)
      const layerIds: string[] = []
      for (let i = 0; i < count; i++) {
        const r = node('rectangle', (i % 20) * 30, Math.floor(i / 20) * 30, 24, 18)
        r.name = `Layer-${i + 1}`
        r.fills = [paint('#3366ff')]
        doc.nodes[r.id] = r
        doc.pages[0].children.push(r.id)
        layerIds.push(r.id)
      }
      const ed = makeEditor(doc)
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)
      ed.select(layerIds)

      const run = await openPlugin(ed, bundle, { command: 'use-layer-names' })
      run.close()

      const after = decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument
      const symbolsPage = after.pages.find(p => p.name === 'Symbols')
      expect(symbolsPage).toBeDefined()
      if (!symbolsPage) throw new Error('Symbols page missing')
      expect(symbolsPage.children).toHaveLength(count)
      expect(after.pages[0].children).toHaveLength(count)

      // Check exact symbol order, right-edge spacing (+40), and in-place linked instances
      for (let i = 0; i < count; i++) {
        const masterId = symbolsPage.children[i]
        const master = after.nodes[masterId]
        expect(master.name).toBe(`Layer-${i + 1}`)
        expect(Boolean(master.component)).toBe(true)
        expect(master.transform[4]).toBe(i * (24 + 40))
        expect(master.transform[5]).toBe(0)

        const inst = after.nodes[after.pages[0].children[i]]
        expect(inst.instance?.componentId).toBe(masterId)
        expect(inst.name).toBe(`Layer-${i + 1}`)
        expect(inst.transform[4]).toBe((i % 20) * 30)
        expect(inst.transform[5]).toBe(Math.floor(i / 20) * 30)
      }

      // Single undo restores exact original FD bytes; redo restores all N symbols
      expect(ed.canUndo).toBe(true)
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
      ed.redo()
      const redone = ed.authoredDocument
      expect(redone.pages.find(p => p.name === 'Symbols')?.children).toHaveLength(count)
    }
  }, 60_000)

  it('preserves existing Symbols-page layers, rotated & negative coordinates, staged edits, pixels, and atomic rollback on locked layers', async () => {
    const doc = blank('Batch Edge Cases')
    const symbolsPage = { id: uid(), name: 'Symbols', background: doc.pages[0].background, children: [] as string[] }
    doc.pages.push(symbolsPage)

    // Pre-existing arbitrary layers on Symbols page (including negative X and right-most edge at 500)
    const negExisting = node('rectangle', -200, 0, 50, 50)
    negExisting.name = 'NegativeExisting'
    const wideExisting = node('rectangle', 300, 20, 200, 80)
    wideExisting.name = 'WideExisting'
    doc.nodes[negExisting.id] = negExisting
    doc.nodes[wideExisting.id] = wideExisting
    symbolsPage.children.push(negExisting.id, wideExisting.id)

    // Rotated layer + negative-coordinate layer on working page
    const rotated = node('rectangle', 40, 50, 60, 30)
    rotated.name = 'RotatedBox'
    rotated.fills = [paint('#e11d48')]
    const angle = Math.PI / 4
    rotated.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 40, 50]

    const negative = node('rectangle', -80, -60, 44, 28)
    negative.name = 'NegBox'
    negative.fills = [paint('#2563eb')]

    doc.nodes[rotated.id] = rotated
    doc.nodes[negative.id] = negative
    doc.pages[0].children.push(rotated.id, negative.id)

    const ed = makeEditor(doc)
    const beforePixels = renderWorkingPagePixels(ed.authoredDocument)

    // Plugin performs a staged edit (renames & nudges NegBox) before calling MSSymbolCreator
    const stagedBundle = buildSketchPluginBundle(
      {
        name: 'Staged Symbol Probe',
        identifier: 'qa.staged.symbols',
        commands: [{ name: 'Run', identifier: 'run', script: 'run.js', handler: 'onRun' }],
      },
      new Map([['run.js', `
        function onRun(context) {
          const sel = Array.from(context.selection);
          sel[1].setName('NegBoxStaged');
          MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([sel[0]], sel[0].name(), true);
          MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([sel[1]], sel[1].name(), true);
        }
        module.exports = { onRun };
      `]]),
    )

    ed.select([rotated.id, negative.id])
    const run = await openPlugin(ed, stagedBundle, { command: 'run' })
    run.close()

    const after = ed.authoredDocument
    const symPage = after.pages.find(p => p.name === 'Symbols')!
    // 2 pre-existing + 2 newly created
    expect(symPage.children).toHaveLength(4)
    const rotMaster = after.nodes[symPage.children[2]]
    const negMaster = after.nodes[symPage.children[3]]
    // Right edge of WideExisting is 300 + 200 = 500 -> +40 spacing = 540
    expect(rotMaster.transform[4]).toBe(540)
    expect(rotMaster.name).toBe('RotatedBox')
    // 45-degree rotated 60x30 rectangle has affine AABB width 60*cos(pi/4) + 30*sin(pi/4)
    const rotBoxSpan = 60 * Math.cos(angle) + 30 * Math.sin(angle)
    const rotLeftOffset = 30 * Math.sin(angle)
    expect(rotMaster.width).toBeCloseTo(rotBoxSpan, 5)
    expect(rotMaster.height).toBeCloseTo(rotBoxSpan, 5)
    // Next master placed at 540 + rotMaster.width + 40
    expect(negMaster.transform[4]).toBeCloseTo(540 + rotBoxSpan + 40, 5)
    expect(negMaster.name).toBe('NegBoxStaged')
    // Rotated child inside master retains its rotation matrix and fits inside master bounds
    const rotChild = after.nodes[rotMaster.children[0]]
    expect(rotChild.transform[0]).toBeCloseTo(Math.cos(angle), 5)
    expect(rotChild.transform[1]).toBeCloseTo(Math.sin(angle), 5)
    expect(rotChild.transform[4]).toBeCloseTo(rotLeftOffset, 5)
    expect(rotChild.transform[5]).toBeCloseTo(0, 5)
    // Working page instances sit at the exact affine bounding origin so rendered pixels match identically
    const inst0 = after.nodes[after.pages[0].children[0]]
    const inst1 = after.nodes[after.pages[0].children[1]]
    expect(inst0.transform[4]).toBeCloseTo(40 - rotLeftOffset, 5)
    expect(inst0.transform[5]).toBeCloseTo(50, 5)
    expect(inst1.transform[4]).toBe(-80)
    expect(inst1.transform[5]).toBe(-60)
    // Rendered CPU viewport pixels match identically before vs after symbolization
    const afterPixels = renderWorkingPagePixels(ed.authoredDocument)
    expect(afterPixels).toEqual(beforePixels)

    // Rollback guard: locked second layer rolls back the ENTIRE command atomically
    const lockDoc = blank('Lock Rollback')
    const okLayer = node('rectangle', 0, 0, 20, 20)
    const lockedLayer = node('rectangle', 40, 0, 20, 20)
    lockedLayer.locked = true
    lockDoc.nodes = { [okLayer.id]: okLayer, [lockedLayer.id]: lockedLayer }
    lockDoc.pages[0].children = [okLayer.id, lockedLayer.id]
    const lockEd = makeEditor(lockDoc)
    const beforeLockFd = encodeDocumentBinary(lockEd.authoredDocument)
    lockEd.select([okLayer.id, lockedLayer.id])
    const zipBundle = pluginBundleFromZip(zipSync(batchCreateEntries))
    await expect(openPlugin(lockEd, zipBundle, { command: 'use-layer-names' })).rejects.toThrow(/lock/i)
    expect(encodeDocumentBinary(lockEd.authoredDocument)).toEqual(beforeLockFd)
    expect(lockEd.canUndo).toBe(false)
  })
})

describe('#5136 Figma official Codegen Sample offline formatter UI bounded budget', () => {
  const formatterController = `
    figma.showUI(__html__, { visible: false });
    const pending = new Map();
    let seq = 0;
    figma.ui.onmessage = (msg) => {
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg.formatted);
      }
    };
    function formatInUi(language, source) {
      const id = ++seq;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        figma.ui.postMessage({ type: 'FORMAT', id, language, source });
      });
    }
    figma.codegen.on('generate', async ({ node }) => {
      const samples = [
        ['HTML', '<div><span>' + node.name + '</span></div>'],
        ['CSS', '.box{width:' + Math.round(node.width) + 'px;height:' + Math.round(node.height) + 'px}'],
        ['JAVASCRIPT', 'export const size={w:' + Math.round(node.width) + ',h:' + Math.round(node.height) + '};'],
        ['JSON', '{"name":"' + node.name + '","w":' + Math.round(node.width) + '}'],
      ];
      const sections = [];
      for (const [language, source] of samples) {
        sections.push({
          title: language,
          language,
          code: await formatInUi(language, source),
        });
      }
      return sections;
    });
  `

  it('admits ~1.1 MiB offline codegen formatter UI across ZIP and folder loaders and formats HTML/CSS/JS/JSON cleanly', async () => {
    expect(PLUGIN_LIMITS.uiBytes).toBe(512 * 1024)
    expect(PLUGIN_LIMITS.codegenUiBytes).toBe(2 * 1024 * 1024)
    expect(PLUGIN_LIMITS.codegenUiBytes).toBeLessThanOrEqual(PLUGIN_LIMITS.mainBytes)

    const offlineUiBytes = strToU8(
      '<!doctype html><html><body><script>/* offline prettier bundle */\nconst pad = "' + 'p'.repeat(1_089_800) + '";</script></body></html>',
    )
    expect(offlineUiBytes.byteLength).toBeGreaterThan(1_050_000)
    expect(offlineUiBytes.byteLength).toBeLessThan(PLUGIN_LIMITS.codegenUiBytes)

    const manifestObj = {
      name: 'Codegen Sample',
      id: 'figma.official.codegen.sample',
      api: '1.0.0',
      main: 'dist/code.js',
      ui: 'dist/index.html',
      editorType: ['dev'],
      capabilities: ['codegen'],
      codegenLanguages: [
        { label: 'HTML', value: 'html' },
        { label: 'CSS', value: 'css' },
        { label: 'JavaScript', value: 'js' },
        { label: 'JSON', value: 'json' },
      ],
      networkAccess: { allowedDomains: ['none'] },
    }
    const parsedManifest = parsePluginManifest(manifestObj)
    expect(isOfflineCodegenPluginManifest(parsedManifest)).toBe(true)
    expect(pluginUiLimitBytes(parsedManifest)).toBe(PLUGIN_LIMITS.codegenUiBytes)

    const entries: Record<string, Uint8Array> = {
      'manifest.json': strToU8(JSON.stringify(manifestObj)),
      'dist/code.js': strToU8(formatterController),
      'dist/index.html': offlineUiBytes,
    }

    const doc = blank('Codegen Offline')
    const box = node('rectangle', 0, 0, 120, 48)
    box.name = 'Card'
    doc.nodes[box.id] = box
    doc.pages[0].children.push(box.id)
    const ed = makeEditor(doc)
    ed.select([box.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    for (const bundle of [pluginBundleFromZip(zipSync(entries)), await pluginBundleFromFiles(makeFolderFiles(entries))]) {
      let runRef: Awaited<ReturnType<typeof openPlugin>> | null = null
      let uiVisible: boolean | undefined
      let uiLength = 0
      let closed = false
      let resolveCodegen!: () => void
      const codegenReady = new Promise<void>(resolve => { resolveCodegen = resolve })
      const pendingDeliveries: Array<Promise<void>> = []
      const run = await openPlugin(ed, bundle, {
        mode: 'codegen',
        onUi: ui => {
          uiVisible = ui.visible
          uiLength = new TextEncoder().encode(ui.html).byteLength
        },
        onCodegen: () => resolveCodegen(),
        onPostMessage: raw => {
          const msg = raw as { type?: string; id?: number; language?: string; source?: string }
          if (msg.type === 'FORMAT' && typeof msg.id === 'number') {
            const replyId = msg.id
            const replyLang = msg.language
            const replySrc = msg.source
            pendingDeliveries.push(Promise.resolve().then(async () => {
              if (closed || !runRef || runRef.closed) return
              await runRef.deliver({ id: replyId, formatted: `/*formatted:${replyLang}*/ ${replySrc}` })
            }))
          }
        },
      })
      runRef = run
      try {
        expect(uiVisible).toBe(false)
        expect(uiLength).toBe(offlineUiBytes.byteLength)
        expect(await run.requestCodegen()).toBe(true)
        await codegenReady
        await Promise.all(pendingDeliveries)
        expect(run.codegen).toHaveLength(1)
        expect(run.codegen[0].sections).toEqual([
          { title: 'HTML', language: 'HTML', code: '/*formatted:HTML*/ <div><span>Card</span></div>' },
          { title: 'CSS', language: 'CSS', code: '/*formatted:CSS*/ .box{width:120px;height:48px}' },
          { title: 'JAVASCRIPT', language: 'JAVASCRIPT', code: '/*formatted:JAVASCRIPT*/ export const size={w:120,h:48};' },
          { title: 'JSON', language: 'JSON', code: '/*formatted:JSON*/ {"name":"Card","w":120}' },
        ])
        expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
        expect(ed.canUndo).toBe(false)
      } finally {
        closed = true
        run.close()
      }
    }
  })

  it('still fails closed at 512 KiB for non-codegen UIs, dual-mode UIs, and networked codegen UIs, and at 2 MiB for oversized offline codegen UIs', async () => {
    const ui600k = strToU8('<div>' + 'x'.repeat(600_000) + '</div>')
    const baseCode = strToU8('figma.closePlugin()')

    const rejectAt512k: Array<[string, Record<string, unknown>]> = [
      ['figma design plugin', { name: 'Design', id: 'qa.design', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'] }],
      ['dev inspect plugin', { name: 'Inspect', id: 'qa.inspect', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['dev'], capabilities: ['inspect'] }],
      ['dual figma+dev codegen', { name: 'Dual', id: 'qa.dual', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma', 'dev'], capabilities: ['codegen'], codegenLanguages: [{ label: 'CSS', value: 'css' }] }],
      ['networked codegen (weather)', { name: 'Weather Codegen', id: 'qa.net.codegen', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['dev'], capabilities: ['codegen'], codegenLanguages: [{ label: 'CSS', value: 'css' }], networkAccess: { allowedDomains: ['https://api.weather.gov'] } }],
      ['devAllowedDomains codegen', { name: 'DevNet Codegen', id: 'qa.devnet.codegen', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['dev'], capabilities: ['codegen'], codegenLanguages: [{ label: 'CSS', value: 'css' }], networkAccess: { allowedDomains: ['none'], devAllowedDomains: ['http://localhost:3000'] } }],
    ]

    for (const [label, manifest] of rejectAt512k) {
      const entries = { 'manifest.json': strToU8(JSON.stringify(manifest)), 'code.js': baseCode, 'ui.html': ui600k }
      expect(() => pluginBundleFromZip(zipSync(entries)), `zip ${label}`).toThrow(expect.objectContaining({
        code: 'plugin_too_large',
        message: expect.stringContaining(`${PLUGIN_LIMITS.uiBytes} bytes`),
      }))
      await expect(pluginBundleFromFiles(makeFolderFiles(entries)), `folder ${label}`).rejects.toMatchObject({
        code: 'plugin_too_large',
        message: expect.stringContaining(`${PLUGIN_LIMITS.uiBytes} bytes`),
      })
    }

    // Offline codegen UI > 2 MiB fails closed at 2,097,152 bytes
    const over2MiB = strToU8('<div>' + 'x'.repeat(PLUGIN_LIMITS.codegenUiBytes + 128) + '</div>')
    const offlineCodegenManifest = {
      name: 'Too Big Codegen', id: 'qa.big.codegen', api: '1.0.0', main: 'code.js', ui: 'ui.html',
      editorType: ['dev'], capabilities: ['codegen'], codegenLanguages: [{ label: 'CSS', value: 'css' }],
      networkAccess: { allowedDomains: ['none'] },
    }
    const overEntries = { 'manifest.json': strToU8(JSON.stringify(offlineCodegenManifest)), 'code.js': baseCode, 'ui.html': over2MiB }
    expect(() => pluginBundleFromZip(zipSync(overEntries))).toThrow(expect.objectContaining({
      code: 'plugin_too_large',
      message: expect.stringContaining(`${PLUGIN_LIMITS.codegenUiBytes} bytes`),
    }))
    await expect(pluginBundleFromFiles(makeFolderFiles(overEntries))).rejects.toMatchObject({
      code: 'plugin_too_large',
      message: expect.stringContaining(`${PLUGIN_LIMITS.codegenUiBytes} bytes`),
    })
  })
})

describe('#5137 Official Sketch Selection Changed example: explicit start/stop, 0/1/many, document switch & FD isolation', () => {
  it('admits checked-in SketchAPI selection-changed package without auto-execution and rejects ordinary command launch', async () => {
    const source = 'sketch/selection-changed/plugin.sketchplugin'
    for (const bundle of [pluginBundleFromZip(fixtureZip(source)), await pluginBundleFromFiles(fixtureFolderFiles(source))]) {
      expect(bundle.sketchSelectionActionOnly).toBe(true)
      expect(bundle.manifest.commands).toEqual([])
      const ed = makeEditor(blank('Selection Changed Fixture'))
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)
      await expect(openPlugin(ed, bundle)).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('SelectionChanged'),
      })
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
    }
  })

  it('runs official SketchAPI selection-changed source across ZIP and folder with explicit start/stop, 0/1/many, document switch & FD isolation', async () => {
    // Official SketchAPI examples/selection-changed manifest & controller source
    const entries = makeSketchEntries(
      {
        name: 'Selection Changed',
        identifier: 'com.sketchapp.examples.selection-changed',
        version: '2.0.0',
        compatibleVersion: 3,
        bundleVersion: 1,
        commands: [
          {
            name: 'Selection Changed',
            identifier: 'selection-changed',
            script: 'selection-changed.js',
            handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
          },
        ],
      },
      {
        'selection-changed.js': `
          const sketch = require('sketch');
          const { toArray } = require('util');
          function onSelectionChanged(context) {
            const action = context.actionContext;
            const document = sketch.fromNative(action.document);
            const selection = toArray(action.newSelection);
            const count = selection.length;
            if (count === 0) {
              sketch.UI.message('No layers selected', document);
            } else {
              const message = count === 1 ? '1 layer selected' : String(count) + ' layers selected';
              sketch.UI.message(message, document);
            }
          }
          module.exports = { onSelectionChanged };
        `,
      },
    )
    const zipBundle = pluginBundleFromZip(zipSync(entries))
    const folderBundle = await pluginBundleFromFiles(makeFolderFiles(entries))

    for (const bundle of [zipBundle, folderBundle]) {
      expect(bundle.sketchSelectionActionOnly).toBe(true)
      expect(bundle.manifest.commands).toEqual([])

      const doc = blank('Selection Changed Doc 1')
      const a = node('rectangle', 0, 0, 20, 20)
      const b = node('ellipse', 30, 0, 20, 20)
      const c = node('rectangle', 60, 0, 20, 20)
      doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
      doc.pages[0].children = [a.id, b.id, c.id]
      const ed = makeEditor(doc)
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)

      const notices: string[] = []
      const stopReasons: string[] = []
      const listener = createSketchSelectionListener(ed, bundle, {
        onNotify: message => notices.push(message),
        onStop: reason => stopReasons.push(reason),
      })

      // Before explicit start(): changing selection executes ZERO plugin code
      ed.select([a.id])
      await listener.whenIdle()
      expect(notices).toEqual([])
      expect(listener.active).toBe(false)

      // Explicit start(): delivers 0 / 1 / many repeated selection events
      ed.select([])
      listener.start()
      expect(listener.active).toBe(true)

      ed.select([a.id])
      await listener.whenIdle()
      ed.select([a.id, b.id, c.id])
      await listener.whenIdle()
      ed.select([])
      await listener.whenIdle()
      expect(notices).toEqual(['1 layer selected', '3 layers selected', 'No layers selected'])

      // Explicit stop(): subsequent selections fire ZERO plugin code
      listener.stop('user')
      expect(listener.active).toBe(false)
      expect(stopReasons).toEqual(['user'])
      ed.select([b.id])
      await listener.whenIdle()
      expect(notices).toEqual(['1 layer selected', '3 layers selected', 'No layers selected'])

      // Re-start and switch document -> automatic teardown with zero cross-document events
      listener.start()
      const doc2 = blank('Selection Changed Doc 2')
      const d2Layer = node('rectangle', 0, 0, 20, 20)
      doc2.nodes = { [d2Layer.id]: d2Layer }
      doc2.pages[0].children = [d2Layer.id]
      ed.load(doc2)
      await listener.whenIdle()
      expect(listener.active).toBe(false)
      expect(stopReasons).toEqual(['user', 'document_changed'])
      ed.select([d2Layer.id])
      await listener.whenIdle()
      expect(notices).toEqual(['1 layer selected', '3 layers selected', 'No layers selected'])

      // Verify original doc FD & undo stayed clean
      const verifyEd = makeEditor(doc)
      expect(encodeDocumentBinary(verifyEd.authoredDocument)).toEqual(beforeFd)
      expect(verifyEd.canUndo).toBe(false)
    }
  })

  it('delivers exact real oldSelection and newSelection IDs with objectID() across repeated transitions', async () => {
    const probeBundle = buildSketchPluginBundle(
      {
        name: 'Selection Probe',
        identifier: 'qa.selection.probe',
        commands: [
          {
            name: 'Selection Probe',
            identifier: 'probe',
            script: 'probe.js',
            handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
          },
        ],
      },
      new Map([['probe.js', `
        function onSelectionChanged(context) {
          const action = context.actionContext;
          figma.ui.postMessage({
            oldIds: action.oldSelection.map(function (l) { return l.objectID(); }),
            newIds: action.newSelection.map(function (l) { return l.objectID(); }),
          });
        }
      `]]),
    )
    const doc = blank('Selection Probe')
    const l1 = node('rectangle', 0, 0, 20, 20)
    const l2 = node('rectangle', 30, 0, 20, 20)
    doc.nodes = { [l1.id]: l1, [l2.id]: l2 }
    doc.pages[0].children = [l1.id, l2.id]
    const ed = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    const observed: unknown[] = []
    const listener = createSketchSelectionListener(ed, probeBundle, {
      onPostMessage: msg => observed.push(msg),
    })
    listener.start()
    try {
      ed.select([l1.id])
      await listener.whenIdle()
      ed.select([l1.id, l2.id])
      await listener.whenIdle()
      ed.select([l2.id])
      await listener.whenIdle()
      ed.select([])
      await listener.whenIdle()
    } finally {
      listener.stop('user')
    }
    expect(observed).toEqual([
      { oldIds: [], newIds: [l1.id] },
      { oldIds: [l1.id], newIds: [l1.id, l2.id] },
      { oldIds: [l1.id, l2.id], newIds: [l2.id] },
      { oldIds: [l2.id], newIds: [] },
    ])
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    expect(ed.canUndo).toBe(false)
  })
})
