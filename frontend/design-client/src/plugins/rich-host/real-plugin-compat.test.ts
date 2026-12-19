import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { installDom } from '../../test-dom'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { openPlugin } from './runtime'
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
    return { name, webkitRelativePath: name, size: statSync(path).size, text: async () => readFileSync(path, 'utf8') }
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
      const arcs = ellipses.map(node => node.arc!).sort((a, b) => a.startAngle - b.startAngle)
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

  it('loads the built Sketch selection-changed example through NSThread and actionContext shims', async () => {
    const bundle = await pluginBundleFromFiles(pluginFiles('sketch/selection-changed/plugin.sketchplugin'))
    const current = editor()
    const run = await openPlugin(current, bundle)
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('')
    run.close()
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

  it('accepts bounded Sketch archives with hundreds of bundled resource entries', async () => {
    const entries: Record<string, Uint8Array> = {
      'Contents/Sketch/manifest.json': strToU8(JSON.stringify({
        name: 'Bundled resources', identifier: 'fixture.resources',
        commands: [{ identifier: 'run', name: 'Run', script: 'run.js', handler: 'onRun' }],
      })),
      'Contents/Sketch/run.js': strToU8('function onRun() { figma.closePlugin() }'),
    }
    for (let index = 0; index < 400; index++) entries[`Contents/Resources/asset-${index}.txt`] = strToU8('resource')
    const bundle = pluginBundleFromZip(zipSync(entries))
    expect(bundle.manifest.name).toBe('Bundled resources')
  })

  it('installs the real folder fixtures through the Figma and Sketch zip loaders', async () => {
    const figma = await pluginBundleFromZip(fixtureZip('figma/piechart'), await compiler())
    expect(figma.manifest.name).toBe('Pie Chart Sample')
    const sketch = pluginBundleFromZip(fixtureZip('sketch/hello-world/plugin.sketchplugin'))
    expect(sketch.manifest.name).toBe('Hello World')
    expect(sketch.sketchAdapter).toBe(true)
  })
})
