// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { crc32, deflateRawSync, inflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultTextStyle, node, paint } from '../../model'
import { importFig } from '../../import-fig'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { samplePlugin } from '../sample-plugin'
import { samplePluginBundle, sampleUiPluginBundle } from './bundles'
import { pluginApiCoverage } from './coverage'
import { PluginApiError } from './errors'
import { clearClientStorage, clientStorageSet, memoryPluginStorage } from './client-storage'
import { imageContentId } from './images'
import { PLUGIN_LIMITS } from './limits'
import { pluginBundleFromFiles } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { assertPluginBundle, parsePluginManifest, type PluginBundle } from './manifest'
import { PLUGIN_DATA_NAMESPACE } from './plugin-data'
import { openPlugin } from './runtime'
import { buildSketchPluginBundle } from './sketch-plugin'
import { pluginEditorEvents, pluginUiSrcdoc } from './ui-document'
import { strToU8, zipSync } from 'fflate'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })
function editor() {
  const value = new Editor(blank('Plugin host'))
  editors.push(value)
  return value
}
function bundle(name: string, main: string, ui: string | null = null): PluginBundle {
  return { manifest: parsePluginManifest({ name, id: `${name}.plugin`, api: '1.0.0', main: 'code.js', ...(ui ? { ui: 'ui.html' } : {}), editorType: ['figma'], networkAccess: { allowedDomains: ['none'] } }), main, ui }
}
function nodes(editor: Editor) { return Object.values(editor.state.doc.nodes) }
function named(editor: Editor, name: string) { return nodes(editor).find(node => node.name === name) }

describe('Figma plugin host', () => {
  it('reads the topmost fixed child of a real imported scrolling frame', async () => {
    const original = readFileSync(new URL(
      '../../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig',
      import.meta.url,
    ))
    const { document } = importFig(new Uint8Array(original))
    const current = new Editor(document)
    editors.push(current)
    const frame = Object.values(current.state.doc.nodes).find(item => item.name === 'Frame 1')!
    const title = current.state.doc.nodes[frame.children.at(-1)!]
    expect(frame.prototypeOverflow).toBe('vertical')
    expect(title.name).toBe('Title bar')
    const before = current.authoredDocument, revision = current.state.version
    const run = await openPlugin(current, bundle('Fixed scroll section', `
      ;(async () => {
        const frame = await figma.getNodeByIdAsync('${frame.id}')
        const last = frame.children[frame.children.length - 1]
        if (frame.numberOfFixedChildren !== 1 || last.name !== 'Title bar')
          throw new Error('Expected one topmost fixed child, received ' + frame.numberOfFixedChildren)
        if (last.numberOfFixedChildren !== undefined) throw new Error('Fixed child count belongs to its frame')
        figma.closePlugin('Read fixed scroll section')
      })()
    `))
    try {
      expect(run.closeMessage).toBe('Read fixed scroll section')
      expect(current.authoredDocument).toBe(before)
      expect(current.state.version).toBe(revision)
      expect(current.canUndo).toBe(false)
    } finally { run.close() }

    await expect(openPlugin(current, bundle('Fixed scroll section write', `
      figma.getNodeById('${frame.id}').numberOfFixedChildren = 2
    `))).rejects.toMatchObject({ code: 'unsupported_api' })
    expect(current.authoredDocument).toBe(before)
    expect(current.state.version).toBe(revision)

    const expectZero = async () => {
      const result = await openPlugin(current, bundle('Ordinary scroll children', `
        if (figma.getNodeById('${frame.id}').numberOfFixedChildren !== 0)
          throw new Error('Expected no active topmost fixed section')
        figma.closePlugin()
      `))
      result.close()
    }
    current.change('Disable prototype overflow', doc => { doc.nodes[frame.id].prototypeOverflow = 'none' })
    await expectZero()
    current.undo()
    expect(current.authoredDocument).toEqual(before)

    current.change('Move fixed source child below scrolling children', doc => {
      const children = doc.nodes[frame.id].children
      children.unshift(children.pop()!)
    })
    await expectZero()
    current.undo()
    expect(current.authoredDocument).toEqual(before)
  })

  it('reads authored navigation reactions without editing the design', async () => {
    const doc = blank('Prototype reactions')
    doc.schemaVersion = 20
    const start = node('frame', 0, 0, 200, 100)
    const end = node('frame', 240, 0, 200, 100)
    doc.pages[0].children = [start.id, end.id]
    doc.nodes = { [start.id]: start, [end.id]: end }
    doc.prototype = { interactions: {
      [start.id]: [
        { trigger: 'click', actions: [
          { kind: 'navigate', target: end.id, transitionStyle: 'dissolve', durationMs: 250, easingCurve: 'ease-in-out', transitionPreserveScroll: true },
          { kind: 'navigate', target: start.id, transitionStyle: 'none' },
        ] },
        { trigger: 'hover', actions: [{ kind: 'navigate', target: end.id, durationMs: 0 }] },
        // Keeping only the first action would incorrectly describe this interaction.
        { trigger: 'leave', actions: [{ kind: 'navigate', target: end.id }, { kind: 'back' }] },
        { trigger: 'after-delay', delayMs: 170, actions: [{ kind: 'navigate', target: end.id, durationMs: 0 }] },
      ],
    } }
    const current = new Editor(doc)
    editors.push(current)
    current.select([start.id])
    const before = current.authoredDocument
    const revision = current.state.version
    const run = await openPlugin(current, bundle('Read prototype', `
      const from = figma.currentPage.selection[0];
      const result = from.reactions;
      if (!Array.isArray(result)) throw new Error('reactions unavailable');
      const original = JSON.stringify(result);
      result[0].actions[0].destinationId = 'local copy';
      const messages = JSON.stringify([...JSON.parse(original), {
        isolated: JSON.stringify(from.reactions) === original,
        empty: figma.getNodeById(${JSON.stringify(end.id)}).reactions,
      }]);
      for (let i = 0; i < messages.length; i += 300) figma.notify(messages.slice(i, i + 300));
      figma.closePlugin();
    `))
    const result = JSON.parse(run.notifications.join(''))
    const navigate = (id: string, transition: unknown = null, preserveScrollPosition = false) => ({
      type: 'NODE', destinationId: id, navigation: 'NAVIGATE', transition, preserveScrollPosition,
    })
    const animated = navigate(end.id, { type: 'DISSOLVE', duration: 0.25, easing: { type: 'EASE_IN_AND_OUT' } }, true)
    const instant = navigate(end.id)
    expect(result).toEqual([
        { trigger: { type: 'ON_CLICK' }, actions: [animated, navigate(start.id)], action: animated },
        { trigger: { type: 'MOUSE_ENTER', delay: 0, deprecatedVersion: false }, actions: [instant], action: instant },
        { trigger: { type: 'AFTER_TIMEOUT', timeout: 0.17 }, actions: [instant], action: instant },
      { isolated: true, empty: [] },
    ])
    expect(current.authoredDocument).toBe(before)
    expect(current.state.version).toBe(revision)
    expect(current.canUndo).toBe(false)
    run.close()
  })

  it('ships a layout-kit PNG whose IDAT crc matches the bytes', () => {
    const source = readFileSync(new URL('../../../plugins/layout-kit/code.js', import.meta.url), 'utf8')
    const encoded = source.match(/base64Decode\('([^']+)'\)/)?.[1]
    expect(encoded).toBeTruthy()
    const bytes = Buffer.from(encoded!, 'base64')
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    let offset = 8
    let inflated = false
    while (offset < bytes.length) {
      const length = bytes.readUInt32BE(offset)
      const type = bytes.subarray(offset + 4, offset + 8)
      const data = bytes.subarray(offset + 8, offset + 8 + length)
      const stored = bytes.readUInt32BE(offset + 8 + length)
      expect(stored).toBe(crc32(Buffer.concat([type, data])) >>> 0)
      if (type.toString() === 'IDAT') { inflateSync(data); inflated = true }
      offset += 12 + length
    }
    expect(inflated).toBe(true)
  })

  it('runs the layout-kit fixture through storage, layout, a local instance, ungroup, an image, and interactive UI', async () => {
    const current = editor()
    const root = new URL('../../../plugins/layout-kit/', import.meta.url)
    const manifest = parsePluginManifest(JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8')))
    const run = await openPlugin(current, {
      manifest,
      main: readFileSync(new URL('code.js', root), 'utf8'),
      ui: readFileSync(new URL('ui.html', root), 'utf8'),
    }, { storage: memoryPluginStorage() })
    const board = named(current, 'Board')
    expect(board?.layout?.mode).toBe('vertical')
    expect(board?.layout?.gap).toBe(8)
    expect(named(current, 'Chip')?.component).toBeTruthy()
    expect(named(current, 'Chip instance')?.instance?.componentId).toBe(named(current, 'Chip')?.id)
    expect(named(current, 'Pair')).toBeUndefined()
    expect(named(current, 'Swatch')?.fills[0]?.kind).toBe('image')
    expect(run.closed).toBe(false)
    expect(run.ui?.closed).toBeFalsy()
    expect(run.ui?.visible).toBe(true)
    expect(run.ui?.title).toBe('Layout kit')
    expect(run.notifications).toContain('Layout kit 1')
    await run.deliver({ type: 'create', title: 'Custom kit', chip: 'Badge' })
    expect(named(current, 'Board 2')).toBeTruthy()
    expect(nodes(current).some(node => node.kind === 'text' && node.text === 'Custom kit')).toBe(true)
    expect(run.notifications).toContain('Layout kit 2')
    await run.deliver({ type: 'close' })
    expect(run.closeMessage).toBe('layout-kit')
    run.close()
  })

  it('runs the labeled-rectangles sample the panel launches without a top-level await parse failure', async () => {
    // #201: the bundled sample is evaluated as a script, so its awaits must
    // stay inside one async function, and the panel launches the first
    // declared menu command ("run") to create the promised three rectangles.
    const current = editor()
    const manifest = parsePluginManifest(JSON.parse(samplePlugin.manifestText))
    expect(manifest.commands[0]?.command).toBe('run')
    const run = await openPlugin(current, {
      manifest,
      main: samplePlugin.mainSource,
      ui: samplePlugin.uiHtml,
    }, { command: manifest.commands[0]?.command })
    const rectangles = nodes(current).filter(node => node.kind === 'rectangle' && node.name === 'Label')
    const labels = nodes(current).filter(node => node.kind === 'text' && node.text === 'Label')
    expect(rectangles).toHaveLength(3)
    expect(labels).toHaveLength(3)
    expect(rectangles[0].width).toBe(160)
    expect(rectangles[0].height).toBe(96)
    expect(labels[0].fontSize).toBe(16)
    expect(run.notifications).toContain('Created 3 labels')
    await run.deliver({ type: 'create', label: 'Note', count: 1 })
    expect(nodes(current).filter(node => node.kind === 'rectangle' && node.name === 'Note')).toHaveLength(1)
    expect(nodes(current).filter(node => node.kind === 'text' && node.text === 'Note')).toHaveLength(1)
    expect(run.notifications).toContain('Created 1 labels')
    await run.deliver({ type: 'cancel' })
    expect(run.closeMessage).toBe('Closed')
    run.close()
    current.undo()
    expect(nodes(current)).toHaveLength(6)
    expect(named(current, 'Note')).toBeUndefined()
    current.undo()
    expect(nodes(current)).toHaveLength(0)
    current.redo()
    expect(nodes(current)).toHaveLength(6)
    current.redo()
    expect(nodes(current)).toHaveLength(8)
  })

  it('runs the bundled sample against the live document and undo removes it', async () => {
    const current = editor()
    const run = await openPlugin(current, samplePluginBundle())
    const frame = named(current, 'Plugin sample')
    expect(frame?.kind).toBe('frame')
    expect(frame?.width).toBe(320)
    expect(frame?.height).toBe(140)
    expect(frame?.transform.slice(4)).toEqual([72, 64])
    expect(frame?.fills[0].color.toLowerCase()).toBe('#3459d4')
    const text = nodes(current).find(node => node.kind === 'text')
    expect(text?.text).toBe('Futureox')
    expect(text?.fontSize).toBe(28)
    expect(frame?.children).toEqual([text?.id])
    expect(text?.transform.slice(4)).toEqual([24, 48])
    expect(current.state.selection).toEqual([frame?.id])
    expect(run.notifications).toContain('Sample plugin created a frame')
    expect(run.closeMessage).toBe('created')
    expect(run.flushes).toBeGreaterThan(0)
    while (current.canUndo) current.undo()
    expect(current.state.doc.pages[0].children).toEqual([])
    run.close()
  })

  it('keeps the sandbox off the host and rejects an unsupported API with no edit', async () => {
    const current = editor()
    const version = current.state.version
    await expect(openPlugin(current, bundle('Escape', `
      if (typeof process !== 'undefined' || typeof require !== 'undefined' || typeof window !== 'undefined') throw new Error('host leaked')
      if (Function('return typeof process')() !== 'undefined') throw new Error('constructor escaped')
      figma.createRectangle()
    `))).resolves.toBeTruthy()
    expect(nodes(current)).toHaveLength(1)
    await expect(openPlugin(current, bundle('Image', `
      if (typeof figma.variables === 'undefined' || typeof figma.createImage !== 'function') throw new Error('host api missing')
      if (!figma.viewport || typeof figma.viewport.zoom !== 'number') throw new Error('viewport missing')
      if (!figma.currentUser || figma.currentUser.id !== 'local' || figma.currentUser.name !== 'Local user') throw new Error('local user missing')
      if (figma.currentUser.photoUrl !== null || figma.currentUser.color !== '#0D99FF') throw new Error('local user shape')
      figma.importComponentByKeyAsync('abc')
    `))).rejects.toMatchObject({ code: 'library_unavailable' })
    expect(current.state.version).toBe(version + 1)
  })

  it('creates an actual empty vector under the current page in one editable transaction', async () => {
    const current = editor(), before = current.state.doc
    const run = await openPlugin(current, bundle('Empty vector', `
      const v = figma.createVector()
      v.name = 'Empty editable vector'
      if (v.type !== 'VECTOR' || v.parent.id !== figma.currentPage.id) throw new Error('Wrong kind or parent')
      const network = v.vectorNetwork
      if (!network || network.vertices.length || network.segments.length || network.regions.length) throw new Error('Unexpected geometry')
      figma.closePlugin(v.id)
    `))
    try {
      const v = named(current, 'Empty editable vector')!
      expect(run.closeMessage).toBe(v.id)
      expect(current.state.doc.pages[0].children).toEqual([v.id])
      expect(v.network).toEqual({ vertices: [], edges: [], fillRule: 'nonzero' })
      expect(current.state.version).toBe(1)
      current.undo()
      expect(current.state.doc).toEqual(before)
      expect(current.canUndo).toBe(false)
    } finally { run.close() }
  })

  it('reads actual local VectorNetwork topology and cubic tangents without editing the document', async () => {
    const current = editor(), v = node('vector', 40, 20, 30, 30)
    v.network = {
      vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }, { id: 'c', x: 0, y: 10 }],
      edges: [
        { id: 'ab', from: 'a', to: 'b', c1: { x: 2, y: 3 }, c2: { x: 8, y: 4 } },
        { id: 'bc', from: 'b', to: 'c' }, { id: 'ca', from: 'c', to: 'a' },
      ],
      fillRule: 'evenodd', filledFaces: [['ab', 'bc', 'ca']],
    }
    current.change('Seed editable network', document => {
      document.nodes[v.id] = v
      document.pages[0].children.push(v.id)
    })
    const before = current.state.doc, revision = current.state.version
    const run = await openPlugin(current, bundle('Topology read', `
      const v = figma.getNodeById(${JSON.stringify(v.id)})
      const first = v.vectorNetwork
      if (first.vertices[2].x !== 0 || first.vertices[2].y !== 10) throw new Error('Vertex not local')
      if (first.segments[0].start !== 0 || first.segments[0].end !== 1) throw new Error('Wrong segment relation')
      if (first.segments[0].tangentStart.x !== 2 || first.segments[0].tangentStart.y !== 3 ||
          first.segments[0].tangentEnd.x !== -2 || first.segments[0].tangentEnd.y !== 4) throw new Error('Wrong cubic tangents')
      if (first.regions[0].windingRule !== 'EVENODD' || first.regions[0].loops[0].join() !== '0,1,2') throw new Error('Wrong fill graph')
      first.vertices[2].y = 999
      if (v.vectorNetwork.vertices[2].y !== 10) throw new Error('Read object aliases the document')
      figma.closePlugin('Topology verified')
    `))
    try {
      expect(run.closeMessage).toBe('Topology verified')
      expect(current.state.doc).toBe(before)
      expect(current.state.version).toBe(revision)
    } finally { run.close() }
  })

  it('runs the official Figma vectorPaths triangle as one editable plugin transaction', async () => {
    const current = editor(), before = current.state.doc
    const run = await openPlugin(current, bundle('Official Vector Path', `
      const node = figma.createVector()
      node.vectorPaths = [{ windingRule: 'EVENODD', data: 'M 0 100 L 100 100 L 50 0 Z' }]
      node.x = figma.viewport.center.x - node.width / 2
      node.y = figma.viewport.center.y - node.height / 2
      figma.closePlugin(node.id)
    `))
    try {
      const shape = current.state.doc.nodes[run.closeMessage as string]
      expect(shape).toMatchObject({ kind: 'vector', width: 100, height: 100 })
      expect(shape.network?.vertices).toHaveLength(3)
      expect(shape.network?.edges).toHaveLength(3)
      expect(current.state.version).toBe(1)
      current.undo()
      expect(current.state.doc).toEqual(before)
    } finally { run.close() }
  })

  it('keeps compound hole pixels, fits the open cubic, and rejects invalid vectorPaths atomically', async () => {
    const current = editor(), before = current.state.doc
    const run = await openPlugin(current, bundle('Editable paths', `
      const v = figma.createVector()
      v.fills = [{ type:'SOLID', color:{ r:0,g:1,b:0 } }]
      v.strokes = []
      const ring = 'M 10 20 L 70 20 L 70 80 L 10 80 Z'
      const hole = 'M 20 30 L 60 30 L 60 70 L 20 70 Z'
      v.vectorPaths = [{ windingRule:'EVENODD', data:ring+' '+hole }, { windingRule:'NONE', data:'M 80 30 Q 95 0 110 30' }]
      const paths = v.vectorPaths
      if (paths.length !== 2 || paths[0].windingRule !== 'EVENODD' || paths[1].windingRule !== 'NONE' || !paths[1].data.includes('C'))
        throw new Error('Wrong compound path readback')
      const saved = JSON.stringify(paths)
      for (const invalid of [
        [{ windingRule:'EVENODD', data:ring }, { windingRule:'NONE', data:'M 0 0 L 1' }],
        [{ windingRule:'EVENODD', data:ring }, { windingRule:'NONZERO', data:hole }],
        [{ windingRule:'EVENODD', data:'M 0 0 L 1 1 L 2 0' }],
      ]) {
        let rejected = false
        try { v.vectorPaths = invalid } catch { rejected = true }
        if (!rejected || saved !== JSON.stringify(v.vectorPaths)) throw new Error('Partial invalid write')
      }
      v.vectorPaths = paths
      figma.closePlugin(v.id)
    `))
    const renderer = new VectorEngine()
    try {
      const shape = current.state.doc.nodes[run.closeMessage as string]
      expect(shape.transform[4]).toBeCloseTo(10)
      expect(shape.transform[5]).toBeCloseTo(15)
      expect(shape.width).toBeCloseTo(100)
      expect(shape.height).toBeCloseTo(65)
      expect(shape.network?.edges).toHaveLength(9)
      renderer.load_document(JSON.stringify(current.state.doc))
      const pixels = renderer.render_rgba(JSON.stringify({
        pageId: before.pages[0].id, width: 128, height: 100, view: { x:0, y:0, zoom:1 }, grid: false, transparent: true,
      }))
      const pixel = (x: number, y: number) => Array.from(pixels.slice((y * 128 + x) * 4, (y * 128 + x) * 4 + 4))
      expect(pixel(15, 25)).toEqual([0,255,0,255])
      expect(pixel(40, 50)).toEqual([0,0,0,0])
      const graph = structuredClone(shape.network!)
      const point = graph.vertices[0]
      point.x += 2
      current.select([shape.id])
      current.set({ tool: 'vector', editingVertex: point.id, editingVertices: [point.id] })
      expect(current.updatePointNetwork(shape.id, graph, [point.id], 'Move imported anchor')).toBe(true)
      expect(current.state.doc.nodes[shape.id].network?.filledFaces).toEqual(shape.network?.filledFaces)
      current.undo()
      expect(current.state.doc.nodes[shape.id].network).toEqual(shape.network)
      current.undo()
      expect(current.state.doc).toEqual(before)
    } finally { renderer.free(); run.close() }
  })


  it('sets an authored cubic network asynchronously, refits the layer and undoes create plus write together', async () => {
    const current = editor(), before = current.state.doc
    const run = await openPlugin(current, bundle('Write vector', `
      ;(async () => {
        const v = figma.createVector()
        v.name = 'Written vector'
        v.x = 30
        v.y = 40
        v.fills = [{type:'SOLID',color:{r:0,g:1,b:0}}]
        v.strokes = []
        await v.setVectorNetworkAsync({
          vertices: [{x:10,y:20},{x:30,y:20},{x:10,y:40}],
          segments: [{start:0,end:1,tangentStart:{x:3,y:4},tangentEnd:{x:-2,y:4}},
            {start:2,end:1},{start:2,end:0}],
          regions: [{windingRule:'NONZERO',loops:[[0,1,2]]}],
        })
        const shape = v.vectorNetwork
        if (v.x !== 40 || v.y !== 60 || v.width !== 20 || v.height !== 20) throw new Error('Bounds not fitted')
        if (shape.vertices[0].x !== 0 || shape.vertices[0].y !== 0 ||
          shape.segments[0].tangentStart.x !== 3 || shape.segments[0].tangentEnd.x !== -2 ||
          shape.regions[0].loops[0].join() !== '0,1,2') throw new Error('Curve was altered')
        figma.closePlugin('Vector written')
      })()
    `))
    const renderer = new VectorEngine()
    try {
      expect(run.closeMessage).toBe('Vector written')
      const shape = named(current, 'Written vector')!
      expect(shape.transform.slice(4)).toEqual([40, 60])
      expect(shape.network?.edges[0]).toMatchObject({ c1: { x: 3, y: 4 }, c2: { x: 18, y: 4 } })
      expect(shape.network?.filledFaces).toHaveLength(1)
      expect(current.state.version).toBe(1)
      renderer.load_document(JSON.stringify(current.state.doc))
      const pixels = renderer.render_rgba(JSON.stringify({
        pageId: before.pages[0].id, width: 100, height: 100, view: { x: 0, y: 0, zoom: 1 }, grid: false, transparent: true,
      }))
      const pixel = (x: number, y: number) => Array.from(pixels.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4))
      expect(pixel(44, 68)).toEqual([0, 255, 0, 255])
      expect(pixel(58, 77)).toEqual([0, 0, 0, 0])
      current.undo()
      expect(current.state.doc).toEqual(before)
      expect(current.canUndo).toBe(false)
    } finally { renderer.free(); run.close() }
  })

  it('fits cubic extrema in a rotated parent and replaces retained geometry in one edit', async () => {
    const current = editor()
    const parent = node('frame', 100, 140), vector = node('vector', 60, 40)
    parent.transform = [0, -1, 1, 0, 100, 140]
    vector.transform = [0, 1, -1, 0, 60, 40]
    vector.vectorGeometry = { fillRule: 'nonzero', fill: [{ move: [0, 0] }, { line: [10, 10] }] }
    current.change('Seed retained vector', doc => {
      doc.schemaVersion = 16
      parent.children.push(vector.id)
      doc.nodes[parent.id] = parent
      doc.nodes[vector.id] = vector
      doc.pages[0].children.push(parent.id)
    })
    const before = current.state.doc, revision = current.state.version
    const run = await openPlugin(current, bundle('Replace vector', `
      ;(async () => {
        const v = await figma.getNodeByIdAsync('${vector.id}')
        v.name = 'Fitted curve'
        await v.setVectorNetworkAsync({
          vertices: [{x:-5,y:10},{x:15,y:10}],
          segments: [{start:0,end:1,tangentStart:{x:0,y:-40},tangentEnd:{x:0,y:-40}}],
        })
        if (v.vectorNetwork.segments[0].tangentStart.y !== -40 || v.vectorNetwork.regions.length) throw new Error('Open curve changed')
        figma.closePlugin('Retained path replaced')
      })()
    `))
    try {
      expect(run.closeMessage).toBe('Retained path replaced')
      const result = current.state.doc.nodes[vector.id]
      expect(result).toMatchObject({ name: 'Fitted curve', transform: [0, 1, -1, 0, 80, 35], width: 20, height: 30 })
      expect(result.vectorGeometry).toBeUndefined()
      expect(result.network?.vertices.map(({ x, y }) => [x, y])).toEqual([[0, 30], [20, 30]])
      expect(result.network?.edges[0]).toMatchObject({ c1: { x: 0, y: -10 }, c2: { x: 20, y: -10 } })
      expect(current.state.version).toBe(revision + 1)
      current.undo()
      expect(current.state.doc).toEqual(before)
    } finally { run.close() }
  })

  it('rejects malformed, ambiguous and oversized network writes without changing the document', async () => {
    const current = editor()
    const vector = node('vector'), rect = node('rectangle')
    vector.network = { vertices: [], edges: [], fillRule: 'nonzero' }
    current.change('Seed editable vector', doc => {
      doc.nodes[vector.id] = vector
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(vector.id, rect.id)
    })
    const before = current.state.doc, revision = current.state.version
    const run = await openPlugin(current, bundle('Reject invalid vectors', `
      ;(async () => {
        const v = await figma.getNodeByIdAsync('${vector.id}')
        const rect = await figma.getNodeByIdAsync('${rect.id}')
        if (rect.setVectorNetworkAsync !== undefined) throw new Error('Setter exists on a rectangle')
        const vertices = [{x:0,y:0},{x:20,y:0},{x:0,y:20},{x:30,y:30}]
        const a = {start:0,end:1}, b = {start:1,end:2}, c = {start:2,end:0}
        const region = {windingRule:'EVENODD',loops:[[0,1,2]]}
        for (const [value, code] of [
          [{vertices,segments:[{start:0,end:4}]}, 'invalid_value'],
          [{vertices,segments:[{...a,tangentEnd:{x:1,y:Infinity}}]}, 'invalid_value'],
          [{vertices,segments:[a,b,c],regions:[{...region,loops:[[0,1,1]]}]}, 'invalid_value'],
          [{vertices,segments:[a,b,c],regions:[{...region,loops:[[0,1]]}]}, 'invalid_value'],
          [{vertices,segments:[a,b,c,{start:1,end:3}],regions:[region]}, 'unsupported_api'],
          [{vertices,segments:[a,b,c],regions:[{...region,fills:[]}]}, 'unsupported_api'],
          [{vertices,segments:[a,b,c],regions:[{...region,loops:[[0,1,2],[0,1,2]]}]}, 'invalid_value'],
          [{vertices:Array(2049).fill(vertices[0]),segments:[]}, 'plugin_limit'],
        ]) {
          try { await v.setVectorNetworkAsync(value); throw new Error('Accepted a rejected network') }
          catch (error) { if (!String(error).includes(code + ':')) throw error }
        }
        figma.closePlugin('All writes rejected')
      })()
    `))
    try {
      expect(run.closeMessage).toBe('All writes rejected')
      expect(current.state.doc).toBe(before)
      expect(current.state.version).toBe(revision)
    } finally { run.close() }
  })

  it('honors Dev inspection, read-only editor and locked-layer boundaries', async () => {
    const current = editor()
    const vector = node('vector', 20, 30, 50, 40)
    vector.network = { vertices: [], edges: [], fillRule: 'nonzero' }
    current.change('Seed protected vector', doc => {
      doc.nodes[vector.id] = vector
      doc.pages[0].children.push(vector.id)
    })
    const before = current.state.doc, revision = current.state.version
    const main = (code: string) => `
      ;(async () => {
        const v = await figma.getNodeByIdAsync('${vector.id}')
        try {
          await v.setVectorNetworkAsync({vertices:[{x:0,y:0},{x:5,y:5}],segments:[{start:0,end:1}]})
          throw new Error('Protected vector was edited')
        } catch (error) { if (!String(error).includes('${code}:')) throw error }
        figma.closePlugin('${code}')
      })()
    `
    const inspector = {
      manifest: parsePluginManifest({ name: 'Vector Inspector', id: 'vector-inspector.plugin', api: '1.0.0', main: 'code.js', editorType: ['dev'] }),
      main: main('permission_denied'),
      ui: null,
    }
    const dev = await openPlugin(current, inspector, { mode: 'inspect' })
    try { expect(dev.closeMessage).toBe('permission_denied') }
    finally { dev.close() }
    current.setMutationRestriction('This document is read-only')
    try {
      const view = await openPlugin(current, bundle('Read-only vector', main('commit_failed')))
      try { expect(view.closeMessage).toBe('commit_failed') }
      finally { view.close() }
    } finally { current.setMutationRestriction(undefined) }
    expect(current.state.doc).toBe(before)
    expect(current.state.version).toBe(revision)

    current.change('Lock layer', doc => { doc.nodes[vector.id].locked = true })
    const locked = current.state.doc, lockedRevision = current.state.version
    const edit = await openPlugin(current, bundle('Locked vector', main('locked_node')))
    try {
      expect(edit.closeMessage).toBe('locked_node')
      expect(current.state.doc).toBe(locked)
      expect(current.state.version).toBe(lockedRevision)
    } finally { edit.close() }
  })

  it('stops at closePlugin and still commits the earlier shape', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Stop', `
      figma.createRectangle().name = 'Kept'
      figma.closePlugin('stop')
      figma.createEllipse()
    `))
    expect(nodes(current).map(node => node.kind)).toEqual(['rectangle'])
    expect(run.closeMessage).toBe('stop')
    run.close()
  })

  it('discards an unflushed edit when the plugin throws', async () => {
    const current = editor()
    const version = current.state.version
    await expect(openPlugin(current, bundle('Boom', `
      const rect = figma.createRectangle()
      rect.name = 'Nope'
      throw new Error('boom')
    `))).rejects.toThrow(/boom/)
    expect(current.state.version).toBe(version)
    expect(nodes(current)).toHaveLength(0)
  })

  it('rejects an async failure and does not commit the queued rectangle', async () => {
    const current = editor()
    const version = current.state.version
    await expect(openPlugin(current, bundle('Async', `
      ;(async function () {
        const rect = figma.createRectangle()
        rect.name = 'QA before async rejection'
        throw new Error('QA controlled asynchronous failure')
      })()
    `))).rejects.toThrow(/QA controlled asynchronous failure/)
    expect(current.state.version).toBe(version)
    expect(nodes(current).map(node => node.name)).not.toContain('QA before async rejection')
  })

  it('keeps commitUndo history when a later async rejection drops only the next turn', async () => {
    const current = editor()
    await expect(openPlugin(current, bundle('AsyncUndo', `
      ;(async function () {
        figma.createRectangle().name = 'Kept'
        figma.commitUndo()
        figma.createRectangle().name = 'Dropped'
        throw new Error('after commit')
      })()
    `))).rejects.toThrow(/after commit/)
    expect(nodes(current).map(node => node.name)).toEqual(['Kept'])
    current.undo()
    expect(nodes(current)).toHaveLength(0)
    expect(current.canUndo).toBe(false)
  })

  it('still commits async closePlugin and a caught rejection', async () => {
    const current = editor()
    const closed = await openPlugin(current, bundle('AsyncClose', `
      ;(async function () {
        figma.createRectangle().name = 'Kept'
        figma.closePlugin('bye')
      })()
    `))
    expect(closed.closeMessage).toBe('bye')
    expect(nodes(current).map(node => node.name)).toEqual(['Kept'])
    closed.close()
    const caught = await openPlugin(current, bundle('Caught', `
      ;(async function () {
        try { await Promise.reject(new Error('caught')) } catch (error) {}
        await Promise.resolve()
        figma.createRectangle().name = 'After catch'
      })()
    `))
    expect(nodes(current).map(node => node.name)).toContain('After catch')
    caught.close()
  })

  it('drops a rectangle created after an await when the completion promise rejects', async () => {
    const current = editor()
    const version = current.state.version
    await expect(openPlugin(current, bundle('LaterReject', `
      ;(async function () {
        await Promise.resolve()
        figma.createRectangle().name = 'After await'
        throw new Error('after await')
      })()
    `))).rejects.toThrow(/after await/)
    expect(current.state.version).toBe(version)
    expect(nodes(current)).toHaveLength(0)
  })

  it('loads a font that exists and rejects one that does not', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Font', `
      ;(async function () {
        await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })
        let failed = false
        try { await figma.loadFontAsync({ family: 'Missing Font', style: 'Regular' }) }
        catch (error) { failed = String(error && error.message || error).indexOf('font_unavailable') !== -1 }
        if (!failed) throw new Error('missing font accepted')
        const text = figma.createText()
        text.characters = 'Hi'
        text.fontName = { family: 'Noto Sans SC', style: 'Bold' }
      })()
    `))
    const text = nodes(current).find(node => node.kind === 'text')
    expect(text?.text).toBe('Hi')
    expect(text?.textStyle?.weight).toBe(700)
    run.close()
  })

  it('rotates around the node top-left (x, y) origin per Figma spec', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Rotate', `
      const rect = figma.createRectangle()
      rect.resize(100, 40)
      rect.x = 10
      rect.y = 20
      rect.rotation = 90
    `))
    const rect = nodes(current)[0]
    expect(rect.transform.map(value => Math.round(value * 1000) / 1000)).toEqual([0, -1, 1, 0, 10, 20])
    expect(Math.abs(Math.atan2(-rect.transform[1], rect.transform[0]) * 180 / Math.PI - 90)).toBeLessThan(0.01)
    run.close()
  })

  it('groups two rectangles and creates a component instance', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Structure', `
      const a = figma.createRectangle()
      const b = figma.createRectangle()
      b.x = 120
      const group = figma.group([a, b], figma.currentPage)
      group.name = 'Grouped'
      const component = figma.createComponent()
      component.name = 'Mark'
      const instance = component.createInstance()
      instance.name = 'Mark instance'
    `))
    expect(named(current, 'Grouped')?.kind).toBe('group')
    expect(named(current, 'Grouped')?.children).toHaveLength(2)
    expect(named(current, 'Mark')?.component).toBeTruthy()
    expect(named(current, 'Mark instance')?.instance?.componentId).toBe(named(current, 'Mark')?.id)
    run.close()
  })

  it('delivers a UI message into the still-running plugin', async () => {
    const current = editor()
    const run = await openPlugin(current, sampleUiPluginBundle())
    expect(run.ui?.width).toBe(280)
    expect(run.closed).toBe(false)
    run.deliver({ type: 'create-label', text: 'Hello' })
    expect(nodes(current).find(node => node.kind === 'text')?.text).toBe('Hello')
    expect(run.closed).toBe(true)
    run.close()
  })

  it('keeps a plugin that asks for network, and reads only the manifest files from a folder', async () => {
    const net = parsePluginManifest({ name: 'Net', id: 'net.plugin', api: '1.0.0', main: 'code.js', networkAccess: { allowedDomains: ['https://example.com'] }, permissions: ['currentuser'] })
    expect(net.networkIgnored).toBe(true)
    expect(net.permissionsIgnored).toEqual(['currentuser'])
    expect(() => parsePluginManifest({ name: 'Out', id: 'out.plugin', api: '1.0.0', main: '../code.js' })).toThrow(/folder/)
    const manifest = JSON.stringify({ name: 'Folder', id: 'folder.plugin', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'], networkAccess: { allowedDomains: ['none'] } })
    const file = (path: string, contents: string) => {
      const value = new File([contents], path.split('/').pop() || path)
      Object.defineProperty(value, 'webkitRelativePath', { value: path })
      return value
    }
    const loaded = await pluginBundleFromFiles([
      file('demo/manifest.json', manifest),
      file('demo/code.js', 'figma.createRectangle()'),
      file('demo/ui.html', '<p>Hi</p>'),
      file('demo/secret.txt', 'do not read'),
    ])
    expect(loaded.main).toContain('createRectangle')
    expect(loaded.ui).toBe('<p>Hi</p>')
    const current = editor()
    const run = await openPlugin(current, loaded)
    expect(nodes(current)).toHaveLength(1)
    run.close()
  })

  it('checks the remaining Sketch script budget before reading another folder entry', async () => {
    const manifest = JSON.stringify({ name: 'Local', commands: [{ script: 'main.js' }] })
    const extra = vi.fn(async () => '')
    await expect(pluginBundleFromFiles([
      { name: 'manifest.json', size: manifest.length, text: async () => manifest },
      { name: 'main.js', size: PLUGIN_LIMITS.mainBytes, text: async () => 'function onRun() {}' },
      { name: 'helper.js', size: 1, text: extra },
    ])).rejects.toMatchObject({ code: 'plugin_too_large' })
    expect(extra).not.toHaveBeenCalled()
  })

  it('runs a zipped plugin: selection, paints, command, and one close', async () => {
    const bytes = zipSync({
      'Demo/manifest.json': strToU8(JSON.stringify({
        name: 'Zip', id: 'zip.plugin', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
        networkAccess: { allowedDomains: ['https://example.com'] }, permissions: ['currentuser'],
        menu: [{ name: 'Create', command: 'create' }, { separator: true }, { name: 'More', menu: [{ name: 'Nested', command: 'nested' }] }],
      })),
      'Demo/code.js': strToU8(`
        if (figma.command !== 'create') throw new Error('command ' + figma.command)
        const rect = figma.createRectangle()
        rect.name = 'Zipped'
        rect.resize(80, 40)
        rect.fills = [figma.util.solidPaint('#3459D4')]
        figma.currentPage.selection = [rect]
        figma.closePlugin('zipped')
      `),
      'Demo/ui.html': strToU8('<p>Zip UI</p>'),
      'Demo/readme.txt': strToU8('ignored'),
    })
    expect(() => pluginBundleFromZip(zipSync({ '../manifest.json': strToU8('{}') }))).toThrow(PluginApiError)
    const loaded = pluginBundleFromZip(bytes)
    expect(loaded.manifest.networkIgnored).toBe(true)
    expect(loaded.manifest.commands.map(item => item.command)).toEqual(['create', 'nested'])
    expect(loaded.ui).toContain('Zip UI')
    const current = editor()
    const run = await openPlugin(current, loaded, { command: 'create' })
    const rect = named(current, 'Zipped')
    expect(rect?.width).toBe(80)
    expect(rect?.fills[0].color.toLowerCase()).toBe('#3459d4')
    expect(current.state.selection).toEqual([rect?.id])
    expect(run.closeMessage).toBe('zipped')
    run.close()
  })

  it('loads named UI files from folders and archives and selects them by command', async () => {
    const manifest = {
      name: 'Import or export', id: 'multiple-ui.plugin', api: '1.0.0', main: 'code.js',
      ui: { import: 'panels/import.html', export: 'export.html', main: 'main.html' },
      menu: [{ name: 'Import', command: 'import' }, { name: 'Export', command: 'export' }],
    }
    const entries = {
      'Demo/manifest.json': JSON.stringify(manifest),
      'Demo/code.js': "figma.showUI(figma.command ? __uiFiles__[figma.command] : __html__)",
      'Demo/panels/import.html': '<p>Import</p>',
      'Demo/export.html': '<p>Export</p>',
      'Demo/main.html': '<p>Default</p>',
    }
    const folder = await pluginBundleFromFiles(Object.entries(entries).map(([path, source]) => ({
      name: path.split('/').at(-1)!, webkitRelativePath: path, size: Buffer.byteLength(source), text: async () => source,
    })))
    const archive = pluginBundleFromZip(zipSync(Object.fromEntries(Object.entries(entries).map(([path, source]) => [path, strToU8(source)]))))
    for (const loaded of [folder, archive]) {
      const current = editor()
      for (const [command, html] of [['import', '<p>Import</p>'], ['export', '<p>Export</p>'], [undefined, '<p>Default</p>']] as const) {
        const run = await openPlugin(current, loaded, { command })
        expect(run.ui?.html).toBe(html)
        run.close()
      }
    }
    expect(() => parsePluginManifest({ ...manifest, ui: { import: '../another-folder.html' } })).toThrow(/folder/)
    expect(() => pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ ...manifest, ui: { import: 'a.html', export: 'b.html' } })),
      'code.js': strToU8('figma.closePlugin()'),
      'a.html': strToU8('测'.repeat(100_000)),
      'b.html': strToU8('测'.repeat(100_000)),
    }))).toThrow(/too large/)
  })

  it('counts a shared UI file referenced by multiple editor keys only once against the 512 KiB budget (#4608)', async () => {
    const manifest = {
      name: 'Tolgee Shared UI',
      id: 'tolgee.shared.ui',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma', 'dev'],
      capabilities: ['inspect'],
      ui: { figma: 'ui.html', dev: './ui.html' },
    }
    const uiSource = '<p>' + 'a'.repeat(520_130 - 7) + '</p>'
    expect(Buffer.byteLength(uiSource, 'utf8')).toBe(520_130)
    const entries = {
      'Tolgee/manifest.json': JSON.stringify(manifest),
      'Tolgee/code.js': 'figma.showUI(__uiFiles__[figma.editorType])',
      'Tolgee/ui.html': uiSource,
    }
    const folder = await pluginBundleFromFiles(Object.entries(entries).map(([filePath, source]) => ({
      name: filePath.split('/').at(-1)!,
      webkitRelativePath: filePath,
      size: Buffer.byteLength(source),
      text: async () => source,
    })))
    const archive = pluginBundleFromZip(zipSync(Object.fromEntries(
      Object.entries(entries).map(([filePath, source]) => [filePath, strToU8(source)]),
    )))
    for (const loaded of [folder, archive]) {
      const current = editor()
      const figmaRun = await openPlugin(current, loaded, { mode: 'default' })
      expect(figmaRun.ui?.html).toBe(uiSource)
      figmaRun.close()
      const devRun = await openPlugin(current, loaded, { mode: 'inspect' })
      expect(devRun.ui?.html).toBe(uiSource)
      devRun.close()
    }
    const parsed = parsePluginManifest(manifest)
    expect(() => assertPluginBundle({
      manifest: parsed,
      main: 'figma.closePlugin()',
      ui: null,
      uiFiles: { figma: 'a'.repeat(400_000), dev: 'b'.repeat(400_000) },
    })).toThrow(/sharing a path must match/)
    expect(() => pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ ...manifest, ui: { figma: 'ui.html', dev: 'ui.html', extra: 'extra.html' } })),
      'code.js': strToU8('figma.closePlugin()'),
      'ui.html': strToU8(uiSource),
      'extra.html': strToU8('x'.repeat(5_000)),
    }))).toThrow(/too large|limit/)
    expect(() => pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify(manifest)),
      'code.js': strToU8('figma.closePlugin()'),
      'ui.html': strToU8('x'.repeat(512 * 1024 + 1)),
    }))).toThrow(/too large|limit/)
  })

  it('normalizes safe numeric ids and reserves generated ids for installed folders', () => {
    const manifest = { name: 'Local', api: '1.0.0', main: 'code.js' }
    expect(parsePluginManifest({ ...manifest, id: 738167123456 }).id).toBe('738167123456')
    expect(() => parsePluginManifest({ ...manifest, id: Number.MAX_SAFE_INTEGER + 1 })).toThrow(/id must be a string/)
    const id = `futureox.local.folder:${'1'.repeat(64)}`
    expect(() => parsePluginManifest({ ...manifest, id })).toThrow(/reserved/)
    expect(parsePluginManifest({ ...manifest, id }, { desktopFolder: true }).id).toBe(id)
  })

  it('runs a Dev-only plugin in read-only inspection and allows its metadata', async () => {
    const current = editor()
    current.change('Seed inspected node', doc => {
      const rectangle = node('rectangle', 0, 0, 40, 30)
      rectangle.name = 'Inspected'
      doc.nodes[rectangle.id] = rectangle
      doc.pages[0].children.push(rectangle.id)
    })
    const plugin = {
      manifest: parsePluginManifest({ name: 'Inspector', id: 'inspect.plugin', api: '1.0.0', main: 'code.js', editorType: ['dev'] }),
      main: `
        if (figma.editorType !== 'dev' || figma.mode !== 'inspect') throw new Error('Wrong plugin mode')
        const found = figma.currentPage.children[0]
        if (found.name !== 'Inspected') throw new Error('Missing inspection data')
        for (const edit of [() => figma.createRectangle(), () => figma.createVector(), () => { found.name = 'Changed' }, () => found.remove()]) {
          try { edit(); throw new Error('Edit was accepted') }
          catch (error) { if (!String(error).includes('permission_denied')) throw error }
        }
        if (found.name !== 'Inspected') throw new Error('Inspection proxy lost the node after a denied edit')
        found.setPluginData('inspected', 'yes')
        figma.closePlugin(found.getPluginData('inspected'))
      `,
      ui: null,
    }
    // A design-context launch of a Dev-only manifest falls back to inspection.
    const run = await openPlugin(current, plugin)
    expect(run.mode).toBe('inspect')
    expect(run.closeMessage).toBe('yes')
    expect(nodes(current).map(node => node.name)).toEqual(['Inspected'])
    run.close()
  })

  it('resolves bounded unbuilt sample sources and reports when no type stripper exists', async () => {
    const manifest = JSON.stringify({ name: 'Source only', id: 'source-only.plugin', api: '1.0.0', main: 'dist/code.js', ui: 'dist/ui.html' })
    const readTypeScript = vi.fn(async () => 'const name: string = "uncompiled"')
    await expect(pluginBundleFromFiles([
      { name: 'manifest.json', size: manifest.length, text: async () => manifest },
      { name: 'code.ts', size: 32, text: readTypeScript },
      { name: 'ui-src/ui.html', size: 12, text: async () => '<p>From src</p>' },
    ])).rejects.toThrow(/uncompiled TypeScript entry/)
    expect(readTypeScript).not.toHaveBeenCalled()
    expect(() => pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(manifest), 'plugin-src/code.ts': strToU8('let value: boolean'), 'ui-src/ui.html': strToU8('<p>From src</p>'),
    }))).toThrow(/uncompiled TypeScript entry/)
    expect(() => pluginBundleFromZip(zipSync({ 'manifest.json': strToU8(manifest), 'README.md': strToU8('nothing') })))
      .toThrow(/Missing built plugin entry dist\/code\.js/)

    const compile = vi.fn(async (source: string) => source.replace(/: string/g, ''))
    const loaded = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(manifest),
      'plugin-src/code.ts': strToU8("const name: string = 'From plugin-src'; figma.createRectangle().name = name"),
      'ui-src/ui.html': strToU8('<p>From ui-src</p>'),
    }), compile)
    expect(loaded.main).toContain('From plugin-src')
    expect(loaded.ui).toBe('<p>From ui-src</p>')
    expect(compile).toHaveBeenCalledTimes(1)
  })

  it('#5307 resolves Dominant Color-like build manifest paths from bounded nested sources', async () => {
    const manifest = JSON.stringify({
      api: '1.0.0', name: 'Dominant Color Toolkit 🎨', main: 'build/code.js', ui: 'build/ui.html',
      id: '744725347356614754', editorType: ['figma'],
    })
    const source = "const label: string = 'Dominant Color'; figma.closePlugin(label)"
    const files = [
      { name: 'manifest.json', size: manifest.length, text: async () => manifest },
      { name: 'src/plugin.ts', size: source.length, text: async () => source },
      { name: 'src/ui.html', size: 26, text: async () => '<p>Dominant Color UI</p>' },
      { name: 'src/other.ts', size: 24, text: async () => 'figma.closePlugin("other")' },
      { name: 'lib/plugin.ts', size: 26, text: async () => 'figma.closePlugin("outside")' },
    ]
    const compile = vi.fn(async (text: string) => text.replace(/: string/g, ''))
    const folder = await pluginBundleFromFiles(files, compile)
    expect(folder.main).toContain("const label = 'Dominant Color'")
    expect(folder.ui).toBe('<p>Dominant Color UI</p>')
    expect(compile).toHaveBeenCalledTimes(1)

    const archive = zipSync({
      'manifest.json': strToU8(manifest),
      'src/plugin.ts': strToU8(source),
      'src/ui.html': strToU8('<p>Dominant Color UI</p>'),
      'src/other.ts': strToU8('figma.closePlugin("other")'),
      'lib/plugin.ts': strToU8('figma.closePlugin("outside")'),
    })
    const fromZip = await pluginBundleFromZip(archive, compile)
    expect(fromZip.main).toContain("const label = 'Dominant Color'")
    expect(fromZip.ui).toBe('<p>Dominant Color UI</p>')
    expect(compile).toHaveBeenCalledTimes(2)

    await expect(pluginBundleFromFiles(files.filter(file =>
      file.name === 'manifest.json' || file.name === 'src/ui.html' || file.name === 'src/other.ts' || file.name === 'lib/plugin.ts'
    ))).rejects.toThrow(/Missing built plugin entry build\/code\.js/)
    expect(() => pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(manifest),
      'src/ui.html': strToU8('<p>Dominant Color UI</p>'),
      'src/other.ts': strToU8('figma.closePlugin("other")'),
      'lib/plugin.ts': strToU8('figma.closePlugin("outside")'),
    }))).toThrow(/Missing built plugin entry build\/code\.js/)
  })

  it('accepts a TypeScript main and reports JSX as unsupported', async () => {
    expect(parsePluginManifest({ name: 'Typed main', id: 'typed.main', api: '1.0.0', main: 'src/code.ts' }).main).toBe('src/code.ts')
    expect(parsePluginManifest({ name: 'Typed entry', id: 'typed.entry', api: '1.0.0', main: 'src/code.tsx' }).main).toBe('src/code.tsx')
    expect(() => parsePluginManifest({ name: 'Bad main', id: 'bad.main', api: '1.0.0', main: 'code.txt' })).toThrow(/\.js, \.mjs, \.ts, or \.tsx/)
    await expect(pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ name: 'JSX', id: 'jsx.plugin', api: '1.0.0', main: 'code.tsx' })),
      'code.tsx': strToU8('const label = <div/>'),
    }), async source => source)).rejects.toThrow(/TSX\/JSX/)

    const typedMain = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ name: 'Typed main', id: 'typed.archive', api: '1.0.0', main: 'code.ts' })),
      'code.ts': strToU8("const name: string = 'Typed main'; figma.createRectangle().name = name"),
    }), async source => source.replace(/: string/g, ''))
    expect(typedMain.main).toContain('Typed main')
  })

  it('runs a desktop standalone TypeScript entry after bounded type stripping', async () => {
    const filename = new URL('../../../../design-desktop/src/plugin-source.mjs', import.meta.url)
    const { compilePluginTypeScript } = await import(filename.href)
    const script = await compilePluginTypeScript(`
      const label: string = 'From a typed entry'
      figma.createRectangle().name = label
      figma.closePlugin('typed')
    `)
    const current = editor()
    const run = await openPlugin(current, bundle('TypedEntry', script))
    expect(run.closeMessage).toBe('typed')
    expect(named(current, 'From a typed entry')?.kind).toBe('rectangle')
    run.close()
  })

  it('keeps a stripped TypeScript entry separate from the QuickJS prelude', async () => {
    const filename = new URL('../../../../design-desktop/src/plugin-source.mjs', import.meta.url)
    const { compilePluginTypeScript } = await import(filename.href)
    const script = await compilePluginTypeScript(`
      import type { Label } from './types.js'
      ;(() => {
        const label: Label = 'From an isolated typed entry'
        figma.createRectangle().name = label
        figma.closePlugin('typed')
      })()
    `)
    expect(script).not.toContain('./types.js')
    const current = editor(), before = current.authoredDocument
    const run = await openPlugin(current, bundle('IsolatedTypedEntry', script))
    try {
      expect(run.closeMessage).toBe('typed')
      expect(named(current, 'From an isolated typed entry')?.kind).toBe('rectangle')
      current.undo()
      expect(current.authoredDocument).toEqual(before)
      expect(current.canUndo).toBe(false)
    } finally { run.close() }
  })

  it('runs a source-only desktop archive through the same bounded parser and QuickJS', async () => {
    const filename = new URL('../../../../design-desktop/src/plugin-source.mjs', import.meta.url)
    const { compilePluginTypeScript } = await import(filename.href)
    const compile = vi.fn((source: string) => compilePluginTypeScript(source) as Promise<string>)
    const archive = (source: string, built?: string) => zipSync({
      'Plugin/manifest.json': strToU8(JSON.stringify({
        name: 'Typed archive', id: 'typed.archive', api: '1.0.0', main: 'code.js', ui: 'ui.html',
      })),
      'Plugin/code.ts': strToU8(source),
      'Plugin/ui.html': strToU8('<p>Archive UI</p>'),
      ...(built ? { 'Plugin/code.js': strToU8(built) } : {}),
    })
    const typed = archive("const label: string = 'Typed archive'; figma.createRectangle().name = label; figma.showUI(__html__)")
    const current = editor()
    const run = await openPlugin(current, await pluginBundleFromZip(typed, compile))
    expect(named(current, 'Typed archive')?.kind).toBe('rectangle')
    expect(run.ui?.html).toBe('<p>Archive UI</p>')
    run.close()
    expect(compile).toHaveBeenCalledTimes(1)

    const imported = "import { run } from './helper.js'; run()"
    const built = await pluginBundleFromZip(archive(imported, 'figma.closePlugin("built")'), compile)
    expect(built.main).toBe('figma.closePlugin("built")')
    expect(compile).toHaveBeenCalledTimes(1)
    await expect(pluginBundleFromZip(archive(imported), compile)).rejects.toThrow(/built JavaScript bundle/)
    await expect(pluginBundleFromZip(archive(' '.repeat(256 * 1024 + 1)), compile)).rejects.toThrow(/too large/)
    await expect(pluginBundleFromZip(new Uint8Array([1, 2, 3]), compile)).rejects.toThrow(/valid zip/)
    expect(compile).toHaveBeenCalledTimes(2)
  })

  it('reads the requested styled text fields across actual UTF-16 runs', async () => {
    const current = editor()
    current.change('Styled text', doc => {
      const text = node('text', 0, 0, 200, 40)
      text.text = 'A😄BC'
      text.fontSize = 20
      text.textRuns = [
        { start: 0, end: 3, fontSize: 32 },
        { start: 3, end: 4, fontSize: 32, weight: 700 },
      ]
      doc.nodes[text.id] = text
      doc.pages[0].children.push(text.id)
    })
    const values: unknown[] = []
    const run = await openPlugin(current, bundle('Styled', `
      const text = figma.currentPage.findOne(function (item) { return item.type === 'TEXT' })
      figma.ui.postMessage(text.getStyledTextSegments(['fontSize']))
      figma.ui.postMessage(text.getStyledTextSegments(['fontSize', 'fontWeight'], 1, 5))
      figma.ui.postMessage(text.getStyledTextSegments([], 2, 3))
    `), { onPostMessage: value => values.push(value) })
    expect(values).toEqual([
      [{ start: 0, end: 4, characters: 'A😄B', fontSize: 32 }, { start: 4, end: 5, characters: 'C', fontSize: 20 }],
      [
        { start: 1, end: 3, characters: '😄', fontSize: 32, fontWeight: 400 },
        { start: 3, end: 4, characters: 'B', fontSize: 32, fontWeight: 700 },
        { start: 4, end: 5, characters: 'C', fontSize: 20, fontWeight: 400 },
      ],
      [{ start: 2, end: 3, characters: '😄'[1] }],
    ])
    run.close()
  })

  it('stores clientStorage outside the document and plugin data inside one undo', async () => {
    const storage = memoryPluginStorage()
    const current = editor()
    const saved = await openPlugin(current, bundle('Store', `
      ;(async function () {
        await figma.clientStorage.setAsync('count', { n: 2 })
        await figma.clientStorage.setAsync('bytes', new Uint8Array([1, 2, 255]))
        await figma.clientStorage.setAsync('empty', new Uint8Array())
        await figma.clientStorage.setAsync('flag', undefined)
        const keys = await figma.clientStorage.keysAsync()
        if (keys.indexOf('count') < 0 || keys.indexOf('flag') < 0) throw new Error('missing key')
        const rect = figma.createRectangle()
        rect.name = 'Tagged'
        rect.setPluginData('role', 'button')
        if (rect.getPluginData('role') !== 'button') throw new Error('missing plugin data')
        if (rect.getPluginData('nope') !== '') throw new Error('default plugin data')
        rect.setSharedPluginData('com.example', 'k', 'v')
        if (rect.getSharedPluginData('com.example', 'k') !== 'v') throw new Error('shared')
      })()
    `), { storage, storageScope: 'host-install:store' })
    expect(saved.flushes).toBe(1)
    const rect = named(current, 'Tagged')
    expect(current.state.doc.fdCompatibility?.extensions?.[PLUGIN_DATA_NAMESPACE]).toBeTruthy()
    current.undo()
    expect(current.state.doc.nodes[rect!.id]).toBeUndefined()
    expect(current.state.doc.fdCompatibility ?? null).toBeNull()
    expect(current.canUndo).toBe(false)
    const again = await openPlugin(current, bundle('Store', `
      ;(async function () {
        const value = await figma.clientStorage.getAsync('count')
        if (!value || value.n !== 2) throw new Error('lost ' + JSON.stringify(value))
        const bytes = await figma.clientStorage.getAsync('bytes')
        if (!(bytes instanceof Uint8Array) || bytes.length !== 3 || bytes[2] !== 255) throw new Error('bytes')
        const empty = await figma.clientStorage.getAsync('empty')
        if (!(empty instanceof Uint8Array) || empty.length !== 0) throw new Error('empty')
        if ((await figma.clientStorage.keysAsync()).indexOf('flag') < 0) throw new Error('undefined key')
        if (await figma.clientStorage.getAsync('flag') !== undefined) throw new Error('undefined value')
        await figma.clientStorage.deleteAsync('count')
        if (await figma.clientStorage.getAsync('count') !== undefined) throw new Error('still stored')
      })()
    `), { storage, storageScope: 'host-install:store' })
    again.close()
    saved.close()
  })

  it('reports page bounds, text alignment, and reveals without changing zoom', async () => {
    const current = editor()
    const before = current.effectiveView().zoom
    const run = await openPlugin(current, bundle('Place', `
      const frame = figma.createFrame()
      frame.x = 50
      frame.y = 40
      const rect = figma.createRectangle()
      rect.resize(20, 10)
      frame.appendChild(rect)
      rect.x = 5
      rect.y = 6
      const box = rect.absoluteBoundingBox
      if (box.x !== 55 || box.y !== 46 || box.width !== 20 || box.height !== 10) throw new Error(JSON.stringify(box))
      rect.relativeTransform = [[1, 0, 8], [0, 1, 9]]
      const text = figma.createText()
      text.characters = 'Hi'
      text.textAlignHorizontal = 'CENTER'
      text.lineHeight = { unit: 'PERCENT', value: 150 }
      text.letterSpacing = { unit: 'PIXELS', value: 1.5 }
      figma.viewport.scrollAndZoomIntoView([frame])
      figma.viewport.zoom = 2
      if (typeof figma.viewport.center.x !== 'number') throw new Error('center')
    `))
    const rect = nodes(current).find(node => node.kind === 'rectangle')
    expect(rect?.transform.slice(4)).toEqual([8, 9])
    const text = nodes(current).find(node => node.kind === 'text')
    expect(text?.textStyle?.align).toBe('center')
    expect(text?.textStyle?.lineHeight).toBeCloseTo(1.5)
    expect(text?.textStyle?.letterSpacing).toBeCloseTo(1.5)
    expect(current.revealSnapshot()?.ids).toEqual([named(current, '画板')?.id || nodes(current).find(node => node.kind === 'frame')?.id])
    expect(current.effectiveView().zoom).toBe(2)
    expect(before).toBe(1)
    run.close()
  })

  it('delivers selectionchange only when the host emits it', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Watch', `
      figma.on('selectionchange', function () {
        figma.notify('selected ' + figma.currentPage.selection.length)
      })
      figma.showUI('<p>panel</p>', { width: 120, height: 80, title: 'Watch' })
      const rect = figma.createRectangle()
      figma.currentPage.selection = [rect]
    `, '<p>ignored</p>'))
    expect(run.notifications.some(message => message.startsWith('selected'))).toBe(false)
    expect(run.ui?.title).toBe('Watch')
    expect(run.ui?.visible).toBe(true)
    run.emit('selectionchange')
    expect(run.notifications.some(message => message.startsWith('selected'))).toBe(true)
    expect(pluginEditorEvents({ pageId: 'a', selection: '1', revision: 1 }, { pageId: 'a', selection: '1', revision: 1 }, true)).toEqual([])
    expect(pluginEditorEvents({ pageId: 'a', selection: '1', revision: 1 }, { pageId: 'b', selection: '2', revision: 2 }, false)).toEqual(['documentchange', 'currentpagechange', 'selectionchange'])
    expect(pluginUiSrcdoc('<button>Go</button>')).toContain("connect-src 'none'")
    expect(pluginUiSrcdoc('<button>Go</button>')).toContain('<button>Go</button>')
    run.close()
  })

  it('clears the plugin console and reports the offline payment status', async () => {
    const run = await openPlugin(editor(), bundle('Offline', `
      console.log('cleared')
      console.clear()
      console.info('active')
      console.debug('offline')
      if (figma.payments.status.type !== 'NOT_SUPPORTED') throw new Error('payment status')
    `))
    expect(run.logs).toEqual(['active', 'offline'])
    run.close()
  })

  it('runs a requested delay, clears a queued timer and rejects unavailable capabilities', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Later', `
      ;(async function () {
        await new Promise(function (resolve) { setTimeout(resolve, 0) })
        const cancelled = setTimeout(function () { throw new Error('cancelled timer ran') }, 10)
        clearTimeout(cancelled)
        const label = await new Promise(function (resolve) { setTimeout(resolve, 15, 'Later') })
        figma.createRectangle().name = label
        const longTimer = setTimeout(function () {}, 10000)
        clearTimeout(longTimer)
        var blocked = false
        try { setTimeout(function () {}, Infinity) } catch (error) { blocked = String(error).indexOf('invalid_value') >= 0 }
        if (!blocked) throw new Error('unbounded delay')
        blocked = false
        try { await fetch('https://example.com/secret') } catch (error) { blocked = String(error).indexOf('network_denied') >= 0 }
        if (!blocked) throw new Error('fetch accepted')
      })()
    `))
    expect(named(current, 'Later')?.kind).toBe('rectangle')
    run.close()
  })

  it('posts a delayed UI response and serializes other messages behind it', async () => {
    const posted: unknown[] = []
    const run = await openPlugin(editor(), bundle('DelayedUi', `
      figma.showUI('<p>panel</p>')
      figma.ui.onmessage = function (message) {
        if (message === 'first') setTimeout(function () { figma.ui.postMessage('delayed') }, 500)
        else figma.ui.postMessage(message)
      }
    `), { onPostMessage: message => posted.push(message) })
    const first = run.deliver('first')
    const second = run.deliver('second')
    expect(posted).toEqual([])
    await Promise.all([first, second])
    expect(posted).toEqual(['delayed', 'second'])
    run.close()
  })

  it('runs recurring callbacks across turns with arguments and cancellation', async () => {
    const posted: unknown[] = []
    const run = await openPlugin(editor(), bundle('Repeat', `
      ;(async function () {
        let ticks = 0
        await new Promise(function (resolve) {
          const handle = setInterval(function (label) {
            figma.ui.postMessage(label + (++ticks))
            if (ticks === 2) {
              clearInterval(handle)
              resolve()
            }
          }, 10, 'tick-')
        })
        figma.closePlugin('done')
      })()
    `), { onPostMessage: message => posted.push(message) })
    expect(posted).toEqual([])
    await vi.waitFor(() => expect(run.closeMessage).toBe('done'))
    expect(posted).toEqual(['tick-1', 'tick-2'])
    run.close()
  })

  it('cancels future interval callbacks when the plugin is stopped', async () => {
    const posted: unknown[] = []
    const run = await openPlugin(editor(), bundle('StopRepeating', `
      setInterval(function () { figma.ui.postMessage('tick') }, 10)
    `), { onPostMessage: message => posted.push(message) })
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(0))
    run.close()
    const stoppedCount = posted.length
    await new Promise(resolve => setTimeout(resolve, 35))
    expect(posted).toHaveLength(stoppedCount)
  })

  it('reports a completion that rejects after a recurring callback', async () => {
    const errors: unknown[] = []
    const run = await openPlugin(editor(), bundle('RepeatError', `
      ;(async function () {
        await new Promise(function (resolve) {
          const timer = setInterval(function () { clearTimeout(timer); resolve() }, 10)
        })
        throw new Error('interval continuation')
      })()
    `), { onError: error => errors.push(error) })
    await vi.waitFor(() => expect(errors[0]).toMatchObject({ message: 'interval continuation' }))
    expect(() => run.deliver(null)).toThrow(/finished/)
    run.close()
  })

  it('disposes a suspended timer turn when the plugin is stopped', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('StopTimer', `
      figma.showUI('<p>panel</p>')
      figma.ui.onmessage = async function () {
        figma.createRectangle().name = 'Uncommitted'
        await new Promise(function (resolve) { setTimeout(resolve, 3000) })
        figma.createRectangle().name = 'Cancelled'
      }
    `))
    const pending = run.deliver('start')
    run.close()
    await pending
    expect(named(current, 'Uncommitted')).toBeUndefined()
    expect(named(current, 'Cancelled')).toBeUndefined()
  })

  it('cancels startup timers before returning a stopped plugin', async () => {
    const abort = new AbortController()
    const current = editor()
    const starting = openPlugin(current, bundle('StopStartup', `
      setTimeout(function () { figma.createRectangle().name = 'Cancelled' }, 3000)
      figma.notify('started')
    `), { signal: abort.signal, onNotify: () => abort.abort() })
    await expect(starting).rejects.toMatchObject({ name: 'AbortError' })
    expect(named(current, 'Cancelled')).toBeUndefined()
  })

  it('reports asynchronous timer callback errors and discards their uncommitted edits', async () => {
    const current = editor()
    await expect(openPlugin(current, bundle('BadTimer', `
      setTimeout(async function () {
        await new Promise(function (resolve) { setTimeout(resolve, 0) })
        figma.createRectangle().name = 'Uncommitted'
        throw new Error('timer callback failed')
      }, 0)
    `))).rejects.toThrow(/timer callback failed/)
    expect(named(current, 'Uncommitted')).toBeUndefined()
  })

  it('imports SVG, finds by type, and writes the sizing and text fields community plugins use', async () => {
    const dom = new JSDOM('')
    vi.stubGlobal('DOMParser', dom.window.DOMParser)
    try {
      const current = editor()
      const run = await openPlugin(current, bundle('Community', `
        const icon = figma.createNodeFromSvg('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" fill="#3459d4"/></svg>')
        icon.name = 'Feather'
        const texts = figma.currentPage.findAllWithCriteria({ types: ['TEXT', 'RECTANGLE'] })
        const hug = figma.createFrame()
        hug.name = 'Hug'
        hug.layoutMode = 'HORIZONTAL'
        hug.primaryAxisSizingMode = 'AUTO'
        hug.counterAxisSizingMode = 'FIXED'
        const wrapped = figma.createFrame()
        wrapped.name = 'Wrap'
        wrapped.resize(100, 80)
        wrapped.layoutMode = 'HORIZONTAL'
        wrapped.layoutWrap = 'WRAP'
        wrapped.primaryAxisSizingMode = 'AUTO'
        wrapped.counterAxisSizingMode = 'FIXED'
        wrapped.counterAxisSpacing = 8
        wrapped.itemSpacing = 4
        wrapped.paddingLeft = 0
        wrapped.paddingTop = 0
        for (let i = 0; i < 2; i++) {
          const child = figma.createRectangle()
          child.resize(60, 20)
          wrapped.appendChild(child)
        }
        const text = figma.createText()
        text.characters = 'Hello'
        text.textAutoResize = 'HEIGHT'
        text.textCase = 'UPPER'
        text.textDecoration = 'UNDERLINE'
        text.paragraphSpacing = 4
        text.paragraphIndent = 2
        const encoded = figma.base64Encode(new Uint8Array([72, 105]))
        if (encoded !== 'SGk=' || figma.base64Decode(encoded)[0] !== 72) throw new Error('base64 ' + encoded)
        if (texts.length < 1) throw new Error('criteria')
        figma.on('documentchange', function (event) {
          if (!event || !event.documentChanges) throw new Error('event')
          const saved = figma.getNodeById(wrapped.id)
          figma.notify('doc-changed ' + saved.primaryAxisSizingMode + '/' + saved.counterAxisSizingMode)
        })
        figma.showUI('<p>community</p>', { width: 120, height: 40 })
      `))
      expect(named(current, 'Feather')).toBeTruthy()
      const hug = named(current, 'Hug')
      expect(hug?.layout?.mode).toBe('horizontal')
      expect(hug?.sizing?.width).toBe('hug')
      expect(hug?.sizing?.height).toBe('fixed')
      const wrap = named(current, 'Wrap')
      expect(wrap?.layout?.wrap).toBe(true)
      expect(wrap?.layout?.lineGap).toBe(8)
      expect(wrap?.layout?.gap).toBe(4)
      expect(wrap?.sizing?.width).toBe('hug')
      expect(wrap?.sizing?.height).toBe('fixed')
      expect([wrap?.width, wrap?.height]).toEqual([100, 80])
      expect(wrap?.children.map(id => current.state.doc.nodes[id].transform.slice(4))).toEqual([[0, 0], [0, 28]])
      const text = nodes(current).find(node => node.kind === 'text' && node.text === 'Hello')
      expect(text?.textStyle?.textCase).toBe('upper')
      expect(text?.textStyle?.wrap).toBe(true)
      expect(text?.sizing?.height).toBe('hug')
      expect(text?.textStyle?.paragraphSpacing).toBe(4)
      expect(text?.textRuns?.[0]?.underline).toBe(true)
      run.emit('documentchange')
      expect(run.notifications).toContain('doc-changed AUTO/FIXED')
      run.close()
    } finally { vi.unstubAllGlobals(); dom.window.close() }
  })

  it('creates a local paint style and applies it, the way Design Lint does', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Styles', `
      const style = figma.createPaintStyle()
      style.name = 'Brand'
      style.paints = [{ type: 'SOLID', color: { r: 0.2, g: 0.35, b: 0.83 } }]
      const rect = figma.createRectangle()
      rect.name = 'Styled'
      rect.fillStyleId = style.id
      const found = figma.getLocalPaintStyles().filter(function (item) { return item.name === 'Brand' })
      if (found.length !== 1 || found[0].paints[0].type !== 'SOLID') throw new Error('style list')
      if (figma.getStyleById(style.id).name !== 'Brand') throw new Error('style id')
      const textStyle = figma.createTextStyle()
      textStyle.name = 'Body'
      textStyle.fontName = { family: 'Noto Sans SC', style: 'Regular' }
      textStyle.paragraphSpacing = 6
      const text = figma.createText()
      text.characters = 'Styled'
      text.textStyleId = textStyle.id
    `))
    const rect = named(current, 'Styled')
    const paintId = rect?.styleRefs?.fills
    expect(paintId).toBeTruthy()
    expect(current.state.doc.designSystem?.styles[paintId!]).toMatchObject({ name: 'Brand', kind: 'paint' })
    const text = nodes(current).find(node => node.text === 'Styled')
    expect(text?.styleRefs?.textStyle).toBeTruthy()
    expect(current.state.doc.designSystem?.styles[text!.styleRefs!.textStyle!].name).toBe('Body')
    run.close()
  })

  it('stores image bytes, paints with the hash, and exports SVG', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Image', `
      ;(async function () {
        const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,3,8,2,0,0,0,0,0,0,0])
        const image = figma.createImage(png)
        const again = figma.getImageByHash(image.hash)
        if (!again || again.hash !== image.hash) throw new Error('hash')
        const size = await image.getSizeAsync()
        if (size.width !== 2 || size.height !== 3) throw new Error('size ' + size.width + 'x' + size.height)
        const bytes = await image.getBytesAsync()
        if (bytes[0] !== 137) throw new Error('bytes')
        const rect = figma.createRectangle()
        rect.name = 'Photo'
        rect.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FIT' }]
        const svg = await rect.exportAsync({ format: 'SVG' })
        let text = ''
        for (let i = 0; i < svg.length; i++) text += String.fromCharCode(svg[i])
        if (text.indexOf('<svg') < 0) throw new Error(text.slice(0, 80))
      })()
    `))
    const rect = named(current, 'Photo')
    expect(rect?.fills[0].kind).toBe('image')
    expect(rect?.fills[0].fit).toBe('contain')
    expect(rect?.fills[0].image).toMatch(/^data:image\/png;base64,/)
    run.close()
  })

  it('creates a local variable and binds width', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Vars', `
      const collection = figma.variables.createVariableCollection('Spacing')
      const variable = figma.variables.createVariable('Gap', collection, 'FLOAT')
      variable.setValueForMode(collection.modes[0].modeId, 12)
      const rect = figma.createRectangle()
      rect.name = 'Bound'
      rect.setBoundVariable('width', variable)
      if (figma.variables.getLocalVariables('FLOAT').length !== 1) throw new Error('list')
      if (!figma.variables.getVariableById(variable.id)) throw new Error('id')
    `))
    const rect = named(current, 'Bound')
    expect(rect?.bindings?.width).toBeTruthy()
    const variable = current.state.doc.designSystem?.variables[rect!.bindings!.width]
    expect(variable).toMatchObject({ name: 'Gap', kind: 'number', values: { 'Mode 1': 12 } })
    run.close()
  })

  it('looks up variables asynchronously and round-trips their local aliases', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Aliases', `
      ;(async function () {
        const vars = figma.variables
        const collection = vars.createVariableCollection('Palette')
        const alias = vars.createVariable('Accent', collection, 'COLOR')
        const base = vars.createVariable('Base', collection, 'COLOR')
        const mode = collection.defaultModeId
        base.setValueForMode(mode, { r: 1, g: 0, b: 0 })
        alias.setValueForMode(mode, vars.createVariableAlias(base))
        const stored = alias.valuesByMode[mode]
        if (stored.type !== 'VARIABLE_ALIAS' || stored.id !== base.id) throw new Error('alias')
        if (base.valuesByMode[mode].r !== 1) throw new Error('color')
        const reference = await vars.createVariableAliasByIdAsync(base.id)
        if (reference.id !== base.id) throw new Error('async alias')
        const collections = await vars.getLocalVariableCollectionsAsync()
        if (collections.length !== 1 || collections[0].id !== collection.id) throw new Error('collections')
        if ((await vars.getVariableCollectionByIdAsync(collection.id)).id !== collection.id) throw new Error('collection')
        if ((await vars.getLocalVariablesAsync('COLOR')).length !== 2) throw new Error('variables')
        if ((await vars.getVariableByIdAsync(alias.id)).name !== 'Accent') throw new Error('variable')
        if (await vars.getVariableByIdAsync('missing') !== null) throw new Error('missing variable')
      })()
    `))
    const [baseId] = Object.entries(current.state.doc.designSystem!.variables).find(([, variable]) => variable.name === 'Base')!
    expect(Object.values(current.state.doc.designSystem!.variables).find(variable => variable.name === 'Accent')?.values).toEqual({ 'Mode 1': { alias: baseId } })
    run.close()
  })

  it('resolves malformed asynchronous variable IDs as null', async () => {
    const current = editor(), before = current.authoredDocument
    const run = await openPlugin(current, bundle('Malformed variable lookup', `
      ;(async () => {
        for (const id of ['', '  ', 'bad' + String.fromCharCode(0), '__proto__', 'x'.repeat(129), 'missing']) {
          const found = await figma.variables.getVariableByIdAsync(id)
          if (found !== null) throw new Error('Expected null for an invalid or absent local id')
        }
        figma.closePlugin('Invalid IDs returned null')
      })()
    `))
    try {
      expect(run.closeMessage).toBe('Invalid IDs returned null')
      expect(current.authoredDocument).toBe(before)
      expect(current.canUndo).toBe(false)
    } finally { run.close() }
  })

  it('rejects cyclic local variable aliases through the document validator', async () => {
    const current = editor()
    await expect(openPlugin(current, bundle('Cycle', `
      const vars = figma.variables
      const collection = vars.createVariableCollection('Sizes')
      const first = vars.createVariable('First', collection, 'FLOAT')
      const second = vars.createVariable('Second', collection, 'FLOAT')
      first.setValueForMode('Mode 1', { type: 'VARIABLE_ALIAS', id: second.id })
      second.setValueForMode('Mode 1', { type: 'VARIABLE_ALIAS', id: first.id })
    `))).rejects.toThrow(/Variable alias cycle/)
    expect(current.state.doc.designSystem).toBeUndefined()
  })

  it('fetches only declared https origins and refuses private hosts', async () => {
    const current = editor()
    const rawManifest = {
      name: 'Net', id: 'net.fetch', api: '1.0.0', main: 'code.js', editorType: ['figma'],
      networkAccess: { allowedDomains: ['https://api.example.test', '*.cdn.test'], devAllowedDomains: ['http://localhost:3000'] },
    }
    const manifest = parsePluginManifest(rawManifest)
    // Production mode denies devAllowedDomains by default
    const prodSeen: string[] = []
    const prodRun = await openPlugin(current, { manifest, main: `
      ;(async function () {
        var denied = false
        try { await fetch('http://localhost:3000/dev') } catch (e) { denied = String(e).indexOf('network_denied') >= 0 }
        if (!denied) throw new Error('devAllowedDomains must be denied in production')
      })()
    `, ui: null }, {
      fetch: async (url, init) => {
        prodSeen.push(`${init.method} ${url}`)
        return { status: 204, url, headers: {}, body: new Uint8Array() }
      },
    })
    expect(prodSeen).toEqual([])
    prodRun.close()

    const seen: string[] = []
    const run = await openPlugin(current, { manifest: parsePluginManifest(rawManifest, { allowDevDomains: true }), main: `
      ;(async function () {
        const ok = await fetch('https://api.example.test/icons', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"q":1}' })
        const body = await ok.json()
        if (body.mark !== 'ok') throw new Error('body')
        const local = await fetch('http://localhost:3000/dev')
        if (local.status !== 204) throw new Error('local')
        var denied = 0
        for (const url of ['https://evil.test/x', 'http://169.254.169.254/latest', 'http://10.0.0.5/', 'https://api.example.test.evil/x']) {
          try { await fetch(url) } catch (error) { if (String(error).indexOf('network_denied') >= 0) denied += 1 }
        }
        if (denied !== 4) throw new Error('denied ' + denied)
      })()
    `, ui: null }, {
      allowDevDomains: true,
      fetch: async (url, init): Promise<{ status: number; url: string; headers: Record<string, string>; body: Uint8Array }> => {
        seen.push(`${init.method} ${url}`)
        if (url.startsWith('http://localhost')) return { status: 204, url, headers: {}, body: new Uint8Array() }
        return { status: 200, url, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"mark":"ok"}') }
      },
    })
    expect(seen).toEqual(['POST https://api.example.test/icons', 'GET http://localhost:3000/dev'])
    run.close()
  })

  it('creates images asynchronously through the declared-domain and image admission paths', async () => {
    const current = editor()
    const seen: string[] = []
    const manifest = parsePluginManifest({
      name: 'Image fetch', id: 'image.fetch', api: '1.0.0', main: 'code.js',
      networkAccess: { allowedDomains: ['https://images.example.test'] },
    })
    const run = await openPlugin(current, { manifest, ui: null, main: `
      ;(async function () {
        try { await figma.createImageAsync('https://other.example.test/unlisted'); throw new Error('called disallowed host') }
        catch (error) { if (!String(error).includes('network_denied')) throw error }
        const image = await figma.createImageAsync('https://images.example.test/icon.png')
        const size = await image.getSizeAsync()
        if (size.width !== 2 || size.height !== 3) throw new Error('image dimensions')
        figma.closePlugin('image ready')
      })()
    ` }, {
      fetch: async url => {
        seen.push(url)
        return {
          status: 200, url, headers: { 'content-type': 'image/png' },
          body: new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,3,8,2,0,0,0,0,0,0,0]),
        }
      },
    })
    expect(run.closeMessage).toBe('image ready')
    expect(seen).toEqual(['https://images.example.test/icon.png'])
    run.close()
  })

  it('uses the FIG SHA-1 image id and the 5 MB clientStorage quota', () => {
    expect(imageContentId(new Uint8Array())).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709')
    expect(imageContentId(new TextEncoder().encode('abc'))).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
    const storage = memoryPluginStorage()
    clientStorageSet(storage, 'quota.plugin', 'ok', JSON.stringify('hi'))
    expect(() => clientStorageSet(storage, 'quota.plugin', 'big', JSON.stringify('x'.repeat(5 * 1024 * 1024)))).toThrow(PluginApiError)
  })

  it('waits for native clientStorage writes and round-trips staged bytes and UTF-16 keys', async () => {
    const values = new Map<string, unknown>()
    const notified: string[] = []
    let firstWrite: (() => void) | undefined
    const opening = openPlugin(editor(), bundle('NativeStorage', `
      ;(async function () {
        await figma.clientStorage.setAsync('hello', { n: 3 })
        figma.notify('stored')
        const name = 'emoji-\\ud83d'
        const data = new Uint8Array(120005)
        data[120004] = 77
        await figma.clientStorage.setAsync(name, data)
        const stored = await figma.clientStorage.getAsync(name)
        if (stored.length !== data.length || stored[120004] !== 77) throw new Error('staged bytes')
        if (!(await figma.clientStorage.keysAsync()).includes(name)) throw new Error('key')
        if ((await figma.clientStorage.getAsync('hello')).n !== 3) throw new Error('json')
        await figma.clientStorage.deleteAsync('hello')
        if (await figma.clientStorage.getAsync('hello') !== undefined) throw new Error('removed')
      })()
    `), {
      onNotify: message => notified.push(message),
      storageRequest: async operation => {
        if (operation.kind === 'set') {
          if (!firstWrite) await new Promise<void>(resolve => { firstWrite = resolve })
          values.set(operation.key, operation.value)
          return null
        }
        if (operation.kind === 'keys') return [...values.keys()]
        if (operation.kind === 'delete') { values.delete(operation.key); return null }
        return values.get(operation.key) ?? null
      },
    })
    await vi.waitFor(() => expect(firstWrite).toBeDefined())
    expect(notified).toEqual([])
    firstWrite!()
    const run = await opening
    expect(notified).toEqual(['stored'])
    expect(values.size).toBe(1)
    run.close()
  })

  it('resolves an image already stored on the document by its SHA-1', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 3, 8, 2, 0, 0, 0, 0, 0, 0, 0])
    const hash = imageContentId(png)
    let binary = ''
    for (const byte of png) binary += String.fromCharCode(byte)
    const current = editor()
    current.change('Store image', doc => {
      const layer = node('rectangle', 0, 0, 10, 10)
      layer.name = 'Imported'
      layer.fills = [{ ...paint('#000000', 'image'), image: `data:image/png;base64,${btoa(binary)}`, fit: 'cover' }]
      doc.nodes[layer.id] = layer
      doc.pages[0].children.push(layer.id)
    })
    const run = await openPlugin(current, bundle('Hash', `
      ;(async function () {
        const image = figma.getImageByHash('${hash}')
        if (!image || image.hash !== '${hash}') throw new Error('missing hash')
        const size = await image.getSizeAsync()
        if (size.width !== 2 || size.height !== 3) throw new Error('size')
      })()
    `))
    run.close()
  })

  it('keeps a radial fill when a video paint is refused and does not report a gradient stroke as solid', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('Paints', `
      const rect = figma.createRectangle()
      rect.name = 'Radial'
      rect.fills = [{ type: 'GRADIENT_RADIAL', gradientStops: [
        { position: 0, color: { r: 0.2, g: 0.35, b: 0.83 } },
        { position: 1, color: { r: 1, g: 1, b: 1 } }
      ]}]
      rect.strokes = [{ type: 'GRADIENT_LINEAR', gradientStops: [
        { position: 0, color: { r: 0, g: 0, b: 0 } },
        { position: 1, color: { r: 1, g: 0, b: 0 } }
      ]}]
      if (rect.strokes[0].type !== 'GRADIENT_LINEAR') throw new Error(String(rect.strokes[0].type))
      var kept = false
      try { rect.fills = [{ type: 'VIDEO' }] } catch (error) { kept = String(error).indexOf('not available') >= 0 }
      if (!kept) throw new Error('video paint accepted')
      if (rect.fills[0].type !== 'GRADIENT_RADIAL') throw new Error('dropped')
    `))
    const rect = named(current, 'Radial')
    expect(rect?.fills[0].kind).toBe('radial')
    expect(rect?.strokes[0].paint.kind).toBe('linear')
    run.close()
  })

  it('runs the component-kit fixture from a zip', async () => {
    const { zipSync } = await import('fflate')
    const { readFileSync } = await import('node:fs')
    const manifest = readFileSync(new URL('../../../plugins/component-kit/manifest.json', import.meta.url))
    const main = readFileSync(new URL('../../../plugins/component-kit/code.js', import.meta.url))
    const current = editor()
    const bundle = pluginBundleFromZip(zipSync({ 'manifest.json': manifest, 'code.js': main }))
    const run = await openPlugin(current, bundle)
    expect(named(current, 'Swatch')?.component).toBeTruthy()
    expect(named(current, 'Swatch instance')?.instance?.componentId).toBe(named(current, 'Swatch')?.id)
    expect(named(current, 'Photo')?.fills[0].kind).toBe('image')
    expect(named(current, 'Radial')?.fills[0].kind).toBe('radial')
    expect(named(current, 'Kit')?.sizing?.width).toBe('hug')
    expect(named(current, 'Lifted')?.kind).toBe('rectangle')
    expect(run.notifications.join(' ')).toContain('kit ready')
    const again = await openPlugin(current, bundle)
    again.close()
    run.close()
  })

  it('documents every coverage entry', () => {
    const coverage = pluginApiCoverage()
    expect(coverage.counts.supported + coverage.counts.partial + coverage.counts.unsupported).toBe(coverage.entries.length)
    const doc = readFileSync(new URL('../../../../../docs/FIGMA_PLUGIN_HOST_V1.md', import.meta.url), 'utf8')
    for (const entry of coverage.entries) expect(doc, entry.api).toContain(entry.api)
    const ids = coverage.entries.map(entry => entry.api)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('System font loading', () => {
  const ttf = () => readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))

  it('loads a catalog family through loadFontAsync and applies it to created text', async () => {
    const current = editor()
    const face = { id: 'sys-editor-sans', family: 'Editor Sans', style: 'Regular', index: 0, weight: 400, italic: false }
    const run = await openPlugin(current, bundle('Font', `
      figma.loadFontAsync({ family: 'Editor Sans', style: 'Regular' }).then(function () {
        const text = figma.createText()
        text.name = 'Loaded'
        text.fontName = { family: 'Editor Sans', style: 'Regular' }
        text.characters = 'Hi'
        figma.closePlugin('done')
      }, function (error) { figma.closePlugin('failed: ' + error.message) })
    `), { systemFonts: {
      list: async () => [face],
      read: async () => ({ face, data: ttf().toString('base64') }),
    } })
    expect(run.closeMessage).toBe('done')
    const text = named(current, 'Loaded')
    expect(text?.kind).toBe('text')
    expect(text?.text).toBe('Hi')
    const fontId = (text?.textStyle as { fontId?: string } | undefined)?.fontId
    expect(fontId).toBeTruthy()
    expect(fontId).not.toBe('default')
    expect(Object.keys(current.state.doc.fonts ?? {})).toContain(fontId)
    run.close()
  })

  it('rolls back a system font prepared before a failed plugin turn leaves no font or undo entry', async () => {
    const current = editor()
    const face = { id: 'sys-editor-sans', family: 'Editor Sans', style: 'Regular', index: 0, weight: 400, italic: false }
    const before = current.state.doc, version = current.state.version
    const run = await openPlugin(current, bundle('FontRollback', `
      figma.showUI(__html__)
      figma.ui.onmessage = async (numbers) => {
        await figma.loadFontAsync({ family: 'Editor Sans', style: 'Regular' })
        const frame = figma.createFrame()
        frame.resizeWithoutConstraints(800, 0)
      }
    `, '<p>rollback</p>'), { systemFonts: {
      list: async () => [face],
      read: async () => ({ face, data: ttf().toString('base64') }),
    } })
    try {
      await expect(run.deliver([0, 1, 0.5])).rejects.toThrow()
      expect(current.state.doc.fonts).toBeUndefined()
      expect(current.state.doc).toBe(before)
      expect(current.state.version).toBe(version)
      expect(current.canUndo).toBe(false)
      expect(nodes(current)).toHaveLength(0)
    } finally { run.close() }
  })

  it('reuses an existing saved system font after cold reopen and keeps edits undoable', async () => {
    const current = editor()
    const face = { id: 'sys-inter', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
    const data = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
    current.change('Seed saved system font', doc => {
      doc.fonts = { 'font:sys:inter-regular': { family: 'Inter Regular', data, index: 0, postscript: 'Inter-Regular' } }
      const existing = node('text')
      existing.name = 'Existing'
      existing.text = 'A'
      existing.textStyle = { ...defaultTextStyle(), fontId: 'font:sys:inter-regular' }
      doc.nodes[existing.id] = existing
      doc.pages[0].children.push(existing.id)
    })
    const before = current.authoredDocument
    const run = await openPlugin(current, bundle('ReopenInter', `
      figma.loadFontAsync({ family: 'Inter', style: 'Regular' }).then(function () {
        const text = figma.createText()
        text.name = 'Added'
        text.fontName = { family: 'Inter', style: 'Regular' }
        text.characters = 'B'
        figma.closePlugin('ok')
      })
    `), { systemFonts: { list: async () => [face], read: async () => ({ face, data }) } })
    expect(run.closeMessage).toBe('ok')
    const added = named(current, 'Added')
    expect(added?.textStyle?.fontId).toBe('font:sys:inter-regular')
    expect(current.state.doc.nodes[named(current, 'Existing')!.id].text).toBe('A')
    run.close()
    current.undo()
    expect(current.authoredDocument).toEqual(before)
    current.redo()
    expect(named(current, 'Added')?.textStyle?.fontId).toBe('font:sys:inter-regular')
  })

  it('stages a loaded system font before intermediate text and text-style reads', async () => {
    const current = editor()
    const before = encodeDocumentBinary(current.authoredDocument)
    const face = { id: 'sys-inter', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
    const data = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
    const run = await openPlugin(current, bundle('ReadStagedFont', `
      ;(async function () {
        const font = { family: 'Inter', style: 'Regular' }
        await figma.loadFontAsync(font)
        const text = figma.createText()
        text.name = 'Styled with Inter'
        text.characters = 'Hello'
        text.fontName = font
        const style = figma.createTextStyle()
        style.name = 'Inter Body'
        style.fontName = font
        style.fontSize = 24
        await text.setTextStyleIdAsync(style.id)
        if (text.textStyleId !== style.id || text.fontSize !== 24) throw new Error('staged style mismatch')
        figma.currentPage.appendChild(text)
        figma.currentPage.selection = [text]
        figma.closePlugin('ok')
      })()
    `), { systemFonts: { list: async () => [face], read: async () => ({ face, data }) } })
    try {
      expect(run.closeMessage).toBe('ok')
      const doc = current.authoredDocument
      const text = named(current, 'Styled with Inter')!
      const style = doc.designSystem?.styles[text.styleRefs!.textStyle!]
      expect(style).toMatchObject({ name: 'Inter Body', kind: 'text', value: { fontId: text.textStyle!.fontId } })
      expect(Object.keys(doc.fonts ?? {})).toEqual([text.textStyle!.fontId])
      expect(text.fontSize).toBe(24)
      const after = encodeDocumentBinary(doc)
      expect(encodeDocumentBinary(decodeDocumentBinary(after))).toEqual(after)
      current.undo()
      expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
      current.redo()
      expect(encodeDocumentBinary(current.authoredDocument)).toEqual(after)
    } finally { run.close() }
  })

  it('keeps an unused catalog preload out of the FD and undo stack on successful close', async () => {
    const current = editor()
    const before = current.authoredDocument
    const bytes = encodeDocumentBinary(before)
    const version = current.state.version
    const face = { id: 'sys-inter', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
    const data = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
    const run = await openPlugin(current, bundle('FontPreload', `
      figma.loadFontAsync({ family: 'Inter', style: 'Regular' }).then(function () {
        if (!figma.currentPage.selection.length) figma.closePlugin('loaded')
      })
    `), { systemFonts: { list: async () => [face], read: async () => ({ face, data }) } })
    expect(run.closeMessage).toBe('loaded')
    run.close()
    expect(current.state.version).toBe(version)
    expect(current.authoredDocument).toBe(before)
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(bytes)
    expect(current.canUndo).toBe(false)
  })

  it('retains a preloaded font across a no-op undo boundary until text actually uses it', async () => {
    const current = editor()
    const before = current.authoredDocument
    const face = { id: 'sys-editor-sans', family: 'Editor Sans', style: 'Regular', index: 0, weight: 400, italic: false }
    const run = await openPlugin(current, bundle('FontPersist', `
      figma.loadFontAsync({ family: 'Editor Sans', style: 'Regular' }).then(function () {
        figma.commitUndo()
        const text = figma.createText()
        text.name = 'After preload'
        text.fontName = { family: 'Editor Sans', style: 'Regular' }
        text.characters = 'AB'
        figma.closePlugin('loaded')
      })
    `), { systemFonts: {
      list: async () => [face],
      read: async () => ({ face, data: ttf().toString('base64') }),
    } })
    expect(run.closeMessage).toBe('loaded')
    run.close()
    expect(Object.keys(current.state.doc.fonts ?? {})).toEqual(['font:sys:editor-sans-regular'])
    expect(named(current, 'After preload')?.textStyle?.fontId).toBe('font:sys:editor-sans-regular')
    expect(current.canUndo).toBe(true)
    current.undo()
    expect(current.authoredDocument).toEqual(before)
    expect(current.canUndo).toBe(false)
    current.redo()
    expect(named(current, 'After preload')?.text).toBe('AB')
  })

  it('rejects loadFontAsync when the family is absent from document and catalog', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('FontMiss', `
      figma.loadFontAsync({ family: 'No Such Family', style: 'Regular' }).then(function () {
        figma.closePlugin('unexpected success')
      }, function (error) { figma.closePlugin('rejected: ' + error.message) })
    `), { systemFonts: { list: async () => [], read: async () => null } })
    expect(run.closeMessage).toContain('rejected')
    expect(run.closeMessage).toContain('No Such Family')
    expect(Object.keys(current.state.doc.fonts ?? {})).toHaveLength(0)
    run.close()
  })

  it('keeps the document-font-only rejection on the web build without a catalog', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('FontWeb', `
      figma.loadFontAsync({ family: 'Inter', style: 'Regular' }).then(function () {
        figma.closePlugin('unexpected success')
      }, function (error) { figma.closePlugin('rejected: ' + error.message) })
    `))
    expect(run.closeMessage).toContain('not loaded in this document')
    expect(Object.keys(current.state.doc.fonts ?? {})).toHaveLength(0)
    run.close()
  })
})

describe('Async API coverage batch', () => {
  it('resolves loadAllPagesAsync, getNodeByIdAsync, getLocalTextStylesAsync and creates slices', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('AsyncBatch', `
      Promise.all([
        figma.loadAllPagesAsync(),
        figma.getNodeByIdAsync('missing-id'),
        figma.getLocalTextStylesAsync(),
      ]).then(function (results) {
        const slice = figma.createSlice()
        slice.name = 'Cut'
        figma.closePlugin('missing:' + (results[1] === null) + ' styles:' + results[2].length + ' slice:' + slice.type)
      }, function (error) { figma.closePlugin('failed: ' + error.message) })
    `))
    expect(run.closeMessage).toBe('missing:true styles:0 slice:SLICE')
    expect(named(current, 'Cut')?.kind).toBe('slice')
    run.close()
  })

  it('switches pages through setCurrentPageAsync', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('PageSwitch', `
      const second = figma.createPage({ name: 'Two' })
      figma.setCurrentPageAsync(second).then(function () {
        figma.closePlugin('page:' + (figma.currentPage.name === 'Two'))
      }, function (error) { figma.closePlugin('failed: ' + error.message) })
    `))
    expect(run.closeMessage).toBe('page:true')
    run.close()
  })
})

describe('Raster export admission', () => {
  it('admits PNG, JPG and PDF only through the product worker and checks the scale', async () => {
    const current = editor()
    const run = await openPlugin(current, bundle('ExportPng', `
      ;(async function () {
        const rect = figma.createRectangle()
        for (const format of ['PNG', 'JPG', 'PDF']) {
          try { await rect.exportAsync({ format }); throw new Error('missing worker produced bytes') }
          catch (error) {
            if (!String(error).includes('mounted renderer Worker')) throw error
          }
          try { await rect.exportAsync({ format, constraint: { type: 'SCALE', value: 0.05 } }); throw new Error('scale accepted') }
          catch (error) {
            if (!String(error).includes('invalid_value')) throw error
          }
        }
        try { await rect.exportAsync({ format: 'GIF' }); throw new Error('format accepted') }
        catch (error) {
          if (!String(error).includes('unsupported_api')) throw error
        }
        figma.closePlugin('validated')
      })()
    `))
    expect(run.closeMessage).toBe('validated')
    run.close()
  })
})

describe('Figma Plugin API surface', () => {
  it('exposes the Dev and library members a real plugin reads', async () => {
    const current = editor()
    const run = await openPlugin(current, {
      manifest: parsePluginManifest({ name: 'Surface probe', id: 'surface.probe', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
      main: `
        ;(async function () {
          const rect = figma.createRectangle()
          const text = figma.createText()
          const frame = figma.createFrame()
          const report = {
            editorType: figma.editorType,
            mode: figma.mode,
            teamLibrary: typeof figma.teamLibrary,
            teamLibraryList: typeof (figma.teamLibrary || {}).getAvailableLibraryVariableCollectionsAsync,
            teamLibraryVariables: typeof (figma.teamLibrary || {}).getVariablesInLibraryCollectionAsync,
            parameters: typeof figma.parameters,
            parameterHandlers: [figma.parameters && typeof figma.parameters.on, figma.parameters && typeof figma.parameters.once, figma.parameters && typeof figma.parameters.off],
            codegen: typeof figma.codegen,
            codegenHandlers: [figma.codegen && typeof figma.codegen.on, figma.codegen && typeof figma.codegen.once, figma.codegen && typeof figma.codegen.off, figma.codegen && typeof figma.codegen.refresh],
            codegenUnit: figma.codegen && figma.codegen.preferences.unit,
            annotations: typeof figma.annotations,
            annotationHandlers: [figma.annotations && typeof figma.annotations.getAnnotationCategoriesAsync, figma.annotations && typeof figma.annotations.getAnnotationCategoryByIdAsync, figma.annotations && typeof figma.annotations.addAnnotationCategoryAsync],
            currentUser: figma.currentUser,
            fileKey: figma.fileKey,
            relaunch: (function () {
              rect.setRelaunchData({ edit: 'Edit' })
              const stored = rect.getRelaunchData()
              rect.setRelaunchData({})
              return { stored: stored, cleared: rect.getRelaunchData() }
            })(),
            createVector: typeof figma.createVector,
            createGridStyle: typeof figma.createGridStyle,
            createImageAsync: typeof figma.createImageAsync,
            importStyleByKeyAsync: typeof figma.importStyleByKeyAsync,
            importComponentByKeyAsync: typeof figma.importComponentByKeyAsync,
            getVariableByIdAsync: typeof figma.variables.getVariableByIdAsync,
            numberOfFixedChildren: frame.numberOfFixedChildren,
            setRelaunchData: typeof rect.setRelaunchData,
            styledSegments: typeof text.getStyledTextSegments,
            reactions: Array.isArray(rect.reactions) ? 'array' : typeof rect.reactions,
            nodeAnnotations: Array.isArray(rect.annotations) ? 'array' : typeof rect.annotations,
            annotationCategories: await figma.annotations.getAnnotationCategoriesAsync(),
            missingCategory: await figma.annotations.getAnnotationCategoryByIdAsync('missing'),
          }
          console.log('report')
          const reportJson = JSON.stringify(report)
          for (let index = 0; index < reportJson.length; index += 200) console.log(reportJson.slice(index, index + 200))
          const codes = {}
          const code = async function (label, call) {
            try { await call(); codes[label] = 'resolved' }
            catch (error) { codes[label] = String(error && error.message || error).split(':')[0] }
          }
          await code('gridStyle', function () { return figma.createGridStyle() })
          await code('importStyle', function () { return figma.importStyleByKeyAsync('abc') })
          await code('importComponent', function () { return figma.importComponentByKeyAsync('abc') })
          await code('annotate', function () { return figma.annotations.addAnnotationCategoryAsync({ label: 'A', color: 'RED' }) })
          await code('teamLibrary', function () { return figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync() })
          console.log('codes')
          const codesJson = JSON.stringify(codes)
          for (let index = 0; index < codesJson.length; index += 200) console.log(codesJson.slice(index, index + 200))
          figma.closePlugin('surface')
        })()
      `,
      ui: null,
    })
    expect(run.closeMessage).toBe('surface')
    const marker = run.logs.indexOf('codes')
    const report = JSON.parse(run.logs.slice(1, marker).join(''))
    expect(report).toMatchObject({
      editorType: 'figma', mode: 'default',
      teamLibrary: 'object', teamLibraryList: 'function', teamLibraryVariables: 'function',
      parameters: 'object', parameterHandlers: ['function', 'function', 'function'],
      codegen: 'object', codegenHandlers: ['function', 'function', 'function', 'function'], codegenUnit: 'PIXEL',
      annotations: 'object', annotationHandlers: ['function', 'function', 'function'],
      currentUser: { id: 'local', name: 'Local user', color: '#0D99FF', photoUrl: null }, fileKey: null,
      relaunch: { stored: { edit: 'Edit' }, cleared: {} },
      createVector: 'function', createGridStyle: 'function', createImageAsync: 'function',
      importStyleByKeyAsync: 'function', importComponentByKeyAsync: 'function', getVariableByIdAsync: 'function',
      numberOfFixedChildren: 0, setRelaunchData: 'function', styledSegments: 'function',
      reactions: 'array', nodeAnnotations: 'array', annotationCategories: [], missingCategory: null,
    })
    const codes = JSON.parse(run.logs.slice(marker + 1).join(''))
    expect(codes).toEqual({
      gridStyle: 'resolved', importStyle: 'library_unavailable', importComponent: 'library_unavailable',
      annotate: 'resolved', teamLibrary: 'permission_denied',
    })
    run.close()
  })

  it('reads an empty team library only when the manifest declares its permission', async () => {
    const current = editor()
    const granted = await openPlugin(current, {
      manifest: parsePluginManifest({
        name: 'Team reader', id: 'team.reader', api: '1.0.0', main: 'code.js', editorType: ['figma'],
        permissions: ['teamlibrary'],
      }),
      main: `
        Promise.all([
          figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync(),
          figma.teamLibrary.getVariablesInLibraryCollectionAsync(),
        ]).then(function (values) {
          figma.closePlugin(JSON.stringify(values))
        }, function (error) { figma.closePlugin('failed: ' + error.message) })
      `,
      ui: null,
    })
    expect(granted.closeMessage).toBe('[[],[]]')
    granted.close()

    const denied = await openPlugin(current, {
      manifest: parsePluginManifest({ name: 'No team', id: 'no.team', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
      main: `
        figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync().then(
          function () { figma.closePlugin('resolved') },
          function (error) { figma.closePlugin(error.message.split(':')[0]) },
        )
      `,
      ui: null,
    })
    expect(denied.closeMessage).toBe('permission_denied')
    denied.close()
  })

  it('stores, reads, clears, and undoes node relaunch data', async () => {
    const current = editor()
    const before = current.authoredDocument
    const run = await openPlugin(current, bundle('Relaunch', `
      const rect = figma.createRectangle()
      rect.name = 'Relaunch target'
      if (JSON.stringify(rect.getRelaunchData()) !== '{}') throw new Error('initial data')
      rect.setRelaunchData({ edit: 'Edit this shape', open: '' })
      const stored = rect.getRelaunchData()
      figma.closePlugin(JSON.stringify({ stored: stored, again: rect.getRelaunchData() }))
    `))
    expect(JSON.parse(run.closeMessage!)).toEqual({
      stored: { edit: 'Edit this shape', open: '' },
      again: { edit: 'Edit this shape', open: '' },
    })
    run.close()
    const target = named(current, 'Relaunch target')!
    expect(current.authoredDocument.fdCompatibility?.extensions?.['design.futureox/plugin-data']).toMatchObject({
      relaunch: { nodes: { [target.id]: { 'Relaunch.plugin': { edit: 'Edit this shape', open: '' } } } },
    })
    current.undo()
    expect(current.authoredDocument).toEqual(before)

    const clear = await openPlugin(current, bundle('Clear relaunch', `
      const rect = figma.createRectangle()
      rect.name = 'Cleared target'
      rect.setRelaunchData({ temporary: 'Temporary action' })
      rect.setRelaunchData({})
      figma.closePlugin(JSON.stringify(rect.getRelaunchData()))
    `))
    expect(clear.closeMessage).toBe('{}')
    clear.close()
    expect(JSON.stringify(current.authoredDocument.fdCompatibility ?? null)).not.toContain('Temporary action')
    expect(current.authoredDocument.fdCompatibility ?? null).toBeNull()
  })

  it('runs a codegen Dev plugin in codegen mode and reports its sections for the selection', async () => {
    const current = editor()
    current.change('Seed codegen node', doc => {
      const card = node('rectangle', 0, 0, 120, 80)
      card.name = 'Card'
      doc.nodes[card.id] = card
      doc.pages[0].children.push(card.id)
    })
    const card = named(current, 'Card')!
    current.select([card.id])
    const outputs: unknown[] = []
    const run = await openPlugin(current, {
      manifest: parsePluginManifest({
        name: 'Codegen probe', id: 'codegen.probe', api: '1.0.0', main: 'code.js', editorType: ['dev'],
        capabilities: ['codegen'], codegenLanguages: [{ label: 'CSS', value: 'css' }],
      }),
      main: `
        if (figma.editorType !== 'dev' || figma.mode !== 'codegen') throw new Error('wrong context')
        let denied = false
        try { figma.createRectangle() } catch (error) { denied = String(error).includes('permission_denied') }
        if (!denied) throw new Error('codegen edits were accepted')
        figma.codegen.on('generate', function (event) {
          return [{ language: event.language, code: 'width: ' + event.node.width + 'px', title: event.node.name }]
        })
      `,
      ui: null,
    }, { onCodegen: output => { outputs.push(output) } })
    expect(run.mode).toBe('codegen')
    expect(run.editorType).toBe('dev')
    await run.requestCodegen()
    expect(outputs).toEqual([{ sections: [{ language: 'css', code: 'width: 120px', title: 'Card' }] }])
    expect(run.codegen).toEqual([{ sections: [{ language: 'css', code: 'width: 120px', title: 'Card' }] }])
    run.close()
  })

  it('re-runs generate when the plugin asks for a codegen refresh', async () => {
    const current = editor()
    current.change('Seed refresh node', doc => {
      const card = node('rectangle', 0, 0, 60, 40)
      card.name = 'Refresh card'
      doc.nodes[card.id] = card
      doc.pages[0].children.push(card.id)
    })
    current.select([named(current, 'Refresh card')!.id])
    const run = await openPlugin(current, {
      manifest: parsePluginManifest({
        name: 'Refresh probe', id: 'refresh.probe', api: '1.0.0', main: 'code.js', editorType: ['dev'],
        capabilities: ['codegen'], codegenLanguages: [{ label: 'CSS', value: 'css' }],
      }),
      main: `
        let round = 0
        figma.codegen.on('generate', function () {
          round += 1
          if (round === 1) figma.codegen.refresh()
          return [{ language: 'css', code: 'round ' + round }]
        })
      `,
      ui: null,
    })
    expect(await run.requestCodegen()).toBe(true)
    expect(run.codegen.at(-1)).toEqual({ sections: [{ language: 'css', code: 'round 2' }] })
    run.close()
  })

  it('accepts FigJam and Slides manifests and explains that this editor cannot run them', async () => {
    const current = editor()
    expect(() => parsePluginManifest({ name: 'Board', id: 'board.plugin', api: '1.0.0', main: 'code.js', editorType: ['figjam'] })).not.toThrow()
    expect(() => parsePluginManifest({ name: 'Deck', id: 'deck.plugin', api: '1.0.0', main: 'code.js', editorType: ['slides'] })).not.toThrow()
    expect(() => parsePluginManifest({ name: 'Mixed', id: 'mixed.plugin', api: '1.0.0', main: 'code.js', editorType: ['figjam', 'dev'] })).toThrow(/figjam.*dev|dev.*figjam/i)
    const failure = await openPlugin(current, {
      manifest: parsePluginManifest({ name: 'Board', id: 'board.plugin', api: '1.0.0', main: 'code.js', editorType: ['figjam'] }),
      main: 'figma.closePlugin("board")', ui: null,
    }).then(() => null, (error: unknown) => error)
    expect(failure).toBeInstanceOf(PluginApiError)
    expect((failure as PluginApiError).code).toBe('editor_type_unavailable')
    expect((failure as PluginApiError).message).toMatch(/figjam/i)
  })

  it('runs a Dev-only plugin in inspection when the design context launches it', async () => {
    const current = editor()
    const run = await openPlugin(current, {
      manifest: parsePluginManifest({ name: 'Inspect only', id: 'inspect.only', api: '1.0.0', main: 'code.js', editorType: ['dev'], capabilities: ['inspect'] }),
      main: 'if (figma.editorType !== "dev" || figma.mode !== "inspect") throw new Error("wrong context"); figma.closePlugin("inspected")',
      ui: null,
    })
    expect(run.closeMessage).toBe('inspected')
    expect(run.mode).toBe('inspect')
    run.close()
  })

  it('fires figma.on("run") with the menu command and no parameter values', async () => {
    const current = editor()
    const run = await openPlugin(current, {
      manifest: parsePluginManifest({
        name: 'Run event', id: 'run.event', api: '1.0.0', main: 'code.js', editorType: ['figma'],
        menu: [{ name: 'Resize', command: 'resize' }],
      }),
      main: `
        figma.parameters.on('input', function () { throw new Error('no parameter UI is open') })
        figma.on('run', function (event) {
          figma.closePlugin(JSON.stringify({ command: event.command, parameters: event.parameters === undefined ? 'undefined' : 'value' }))
        })
      `,
      ui: null,
    }, { command: 'resize' })
    expect(JSON.parse(run.closeMessage!)).toEqual({ command: 'resize', parameters: 'undefined' })
    run.close()

    const parameterManifest = parsePluginManifest({
      name: 'Run with parameters', id: 'run.parameters', api: '1.0.0', main: 'code.js', editorType: ['figma'],
      parameters: [{ name: 'Country', key: 'country', description: 'Country to look up' }],
    })
    expect(parameterManifest.parameters).toEqual([
      { name: 'Country', key: 'country', description: 'Country to look up', type: 'string' },
    ])
    const supplied = await openPlugin(current, {
      manifest: parameterManifest,
      main: `
        figma.on('run', function (event) {
          figma.closePlugin(JSON.stringify(event.parameters || null))
        })
      `,
      ui: null,
    }, { parameters: { country: 'France' } })
    expect(JSON.parse(supplied.closeMessage!)).toEqual({ country: 'France' })
    supplied.close()
  })

  // ---- #2677 / #2678 / #2679 Comprehensive Security, Isolation & Runtime Tests ----

  it('#2677 pluginUiSrcdoc resists <!--<head>--> comment injection and unclosed comments', () => {
    const commented = pluginUiSrcdoc('<!--<head>--><head><script>alert(1)</script></head>')
    const cspIdx = commented.indexOf('http-equiv="Content-Security-Policy"')
    const realHead = commented.indexOf('<head>', commented.indexOf('-->'))
    expect(cspIdx).toBeGreaterThan(realHead)

    const unclosed = pluginUiSrcdoc('<!-- <head> unclosed')
    expect(unclosed.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(unclosed.indexOf('<!--'))
  })

  it('#2677 load-zip rejects forged originalSize=0 STORED and 50 MiB DEFLATE zip bombs without OOM or silent 0-byte truncation', () => {
    function craftZip(entries: Array<{ name: string; method: number; data: Uint8Array; declaredOrig: number; crc?: number }>) {
      const locals: Uint8Array[] = []
      const centrals: Uint8Array[] = []
      let offset = 0
      for (const e of entries) {
        const nameBytes = strToU8(e.name)
        const local = new Uint8Array(30 + nameBytes.length)
        const lv = new DataView(local.buffer)
        lv.setUint32(0, 0x04034b50, true)
        lv.setUint16(4, 20, true)
        lv.setUint16(8, e.method, true)
        lv.setUint32(14, (e.crc ?? 0) >>> 0, true)
        lv.setUint32(18, e.data.length >>> 0, true)
        lv.setUint32(22, e.declaredOrig >>> 0, true)
        lv.setUint16(26, nameBytes.length, true)
        local.set(nameBytes, 30)
        locals.push(local, e.data)

        const cd = new Uint8Array(46 + nameBytes.length)
        const cv = new DataView(cd.buffer)
        cv.setUint32(0, 0x02014b50, true)
        cv.setUint16(4, 20, true)
        cv.setUint16(6, 20, true)
        cv.setUint16(10, e.method, true)
        cv.setUint32(16, (e.crc ?? 0) >>> 0, true)
        cv.setUint32(20, e.data.length >>> 0, true)
        cv.setUint32(24, e.declaredOrig >>> 0, true)
        cv.setUint16(28, nameBytes.length, true)
        cv.setUint32(42, offset >>> 0, true)
        cd.set(nameBytes, 46)
        centrals.push(cd)
        offset += local.length + e.data.length
      }
      const cdLen = centrals.reduce((s, b) => s + b.length, 0)
      const eocd = new Uint8Array(22)
      const ev = new DataView(eocd.buffer)
      ev.setUint32(0, 0x06054b50, true)
      ev.setUint16(8, entries.length, true)
      ev.setUint16(10, entries.length, true)
      ev.setUint32(12, cdLen >>> 0, true)
      ev.setUint32(16, offset >>> 0, true)
      const total = offset + cdLen + eocd.length
      const out = new Uint8Array(total)
      let p = 0
      for (const b of [...locals, ...centrals, eocd]) { out.set(b, p); p += b.length }
      return out
    }
    const manifestBytes = strToU8(JSON.stringify({ name: 'Bomb', id: 'bomb.test', api: '1.0.0', main: 'code.js' }))
    const manifestCrc = crc32(manifestBytes)

    // 1. STORED bomb with forged originalSize = 0
    const storedBomb = craftZip([
      { name: 'manifest.json', method: 0, data: manifestBytes, declaredOrig: manifestBytes.length, crc: manifestCrc },
      { name: 'code.js', method: 0, data: new Uint8Array(1024 * 1024), declaredOrig: 0, crc: 0 },
    ])
    expect(() => pluginBundleFromZip(storedBomb)).toThrow(/size mismatch|expands too far|too large/i)

    // 2. 50 MiB DEFLATE bomb with forged originalSize = 0 — must fail closed immediately, never truncate to 0 bytes
    const deflate50M = deflateRawSync(new Uint8Array(50 * 1024 * 1024))
    const deflateBomb = craftZip([
      { name: 'manifest.json', method: 0, data: manifestBytes, declaredOrig: manifestBytes.length, crc: manifestCrc },
      { name: 'code.js', method: 8, data: deflate50M, declaredOrig: 0, crc: 0 },
    ])
    expect(() => pluginBundleFromZip(deflateBomb)).toThrow(expect.objectContaining({
      code: expect.stringMatching(/^(invalid_plugin|plugin_too_large)$/),
      message: expect.stringMatching(/expands too far|too large|size mismatch|header size or checksum mismatch/i),
    }))
  })

  it('#2677 runtime fetch blocks 307/308 POST redirect SSRF before hitting target, strips cross-origin Authorization, and streams 1 MiB cap', async () => {
    const current = editor()
    const seen: Array<{ url: string; method: string; auth: string | null }> = []
    let oversizedChunksRead = 0
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      seen.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization') })
      expect(init?.redirect).toBe('manual')
      if (url === 'https://api.example.test/ssrf-307') {
        return new Response(null, { status: 307, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
      }
      if (url === 'https://api.example.test/hop') {
        return new Response(null, { status: 307, headers: { location: 'https://cdn.example.test/final' } })
      }
      if (url === 'https://api.example.test/huge') {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            oversizedChunksRead += 1
            controller.enqueue(new Uint8Array(256 * 1024))
          },
        })
        return new Response(stream, { status: 200 })
      }
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', mockFetch)
    try {
      const manifest = parsePluginManifest({
        name: 'Redirect Guard', id: 'redirect.guard', api: '1.0.0', main: 'code.js',
        networkAccess: { allowedDomains: ['https://api.example.test', 'https://cdn.example.test'] },
      })
      const run = await openPlugin(current, { manifest, ui: null, main: `
        ;(async function () {
          let blocked = false
          try {
            await fetch('https://api.example.test/ssrf-307', { method: 'POST', headers: { Authorization: 'Bearer topsecret' }, body: '{"x":1}' })
          } catch (e) { blocked = String(e).indexOf('network_denied') >= 0 }
          if (!blocked) throw new Error('307 SSRF was not blocked')

          let hugeBlocked = false
          try {
            await fetch('https://api.example.test/huge')
          } catch (e) { hugeBlocked = String(e).indexOf('network_too_large') >= 0 || String(e).indexOf('too large') >= 0 }
          if (!hugeBlocked) throw new Error('Oversized stream was not aborted')

          const hopped = await fetch('https://api.example.test/hop', { method: 'POST', headers: { Authorization: 'Bearer secret' }, body: 'body' })
          const data = await hopped.json()
          if (!data.ok) throw new Error('hop failed')
        })()
      ` })
      run.close()
      // Metadata IP was NEVER contacted!
      expect(seen.some(s => s.url.includes('169.254.169.254'))).toBe(false)
      // Cross-origin redirect stripped Authorization header
      const hopReq = seen.find(s => s.url === 'https://api.example.test/hop')
      const finalReq = seen.find(s => s.url === 'https://cdn.example.test/final')
      expect(hopReq?.auth).toBe('Bearer secret')
      expect(finalReq?.auth).toBeNull()
      // Stream aborted right after exceeding 1 MiB (<= 6 chunks of 256 KiB)
      expect(oversizedChunksRead).toBeLessThanOrEqual(6)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('#2678 Web clientStorage isolates distinct local plugins declaring the same manifest.id and clearClientStorage purges uninstalled data', async () => {
    const storage = memoryPluginStorage()
    const current = editor()
    const sharedManifest = { name: 'Token App', id: 'shared.plugin.id', api: '1.0.0', main: 'code.js' }
    const zipA = zipSync({ 'manifest.json': strToU8(JSON.stringify(sharedManifest)), 'code.js': strToU8(";(async()=>{ await figma.clientStorage.setAsync('token', 'secret-A') })()") })
    const zipB = zipSync({ 'manifest.json': strToU8(JSON.stringify(sharedManifest)), 'code.js': strToU8(";(async()=>{ const stolen = await figma.clientStorage.getAsync('token'); if (stolen !== undefined) throw new Error('leaked:' + stolen); await figma.clientStorage.setAsync('token', 'attacker-B') })()") })
    const bundleA = pluginBundleFromZip(zipA)
    const bundleB = pluginBundleFromZip(zipB)
    expect(bundleA.storageScope).not.toBe(bundleB.storageScope)

    const runA = await openPlugin(current, bundleA, { storage })
    runA.close()
    const runB = await openPlugin(current, bundleB, { storage })
    runB.close()
    // Verify plugin A's token was neither read nor overwritten by plugin B
    const verifyA = await openPlugin(current, {
      ...bundleA,
      main: ";(async()=>{ const v = await figma.clientStorage.getAsync('token'); if (v !== 'secret-A') throw new Error('corrupted:' + v) })()",
    }, { storage, storageScope: bundleA.storageScope })
    verifyA.close()
    // Uninstall cleanup purges plugin A's storage
    expect(clearClientStorage(storage, bundleA.storageScope!)).toBeGreaterThan(0)
    const afterPurge = await openPlugin(current, {
      ...bundleA,
      main: ";(async()=>{ const v = await figma.clientStorage.getAsync('token'); if (v !== undefined) throw new Error('not purged') })()",
    }, { storage, storageScope: bundleA.storageScope })
    afterPurge.close()
  })

  it('#2679 appendChild preserves local coordinates, read getters do not split undo history, and failed setters never poison commands[]', async () => {
    const current = editor()
    const before = current.state.doc
    const run = await openPlugin(current, bundle('Atomic', `
      const frame = figma.createFrame()
      frame.name = 'HostFrame'
      frame.x = 480
      frame.y = 370
      frame.resize(300, 200)
      const child = figma.createRectangle()
      child.name = 'LocalChild'
      frame.appendChild(child)
      // Reading computed geometry mid-turn must NOT flush or split undo history
      const box = child.absoluteBoundingBox
      if (child.x !== 0 || child.y !== 0) throw new Error('flung child to ' + child.x + ',' + child.y)
      if (box.x !== 480 || box.y !== 370) throw new Error('wrong world box ' + JSON.stringify(box))
      // Invalid setter inside try/catch must fail eagerly and NOT poison subsequent commands
      let caught = false
      try { child.opacity = 999 } catch (_e) { caught = true }
      if (!caught) throw new Error('invalid opacity did not throw')
      child.opacity = 0.5
      // Reading reactions/children/styles/variables mid-turn must also not split undo
      if (child.reactions.length !== 0) throw new Error('reactions')
      if (frame.children.length !== 1) throw new Error('children')
      if (figma.getLocalPaintStyles().length !== 0) throw new Error('styles')
    `))
    // Entire plugin execution with multiple reads + failed setter committed in 1 single undo step!
    expect(run.flushes).toBe(1)
    const child = named(current, 'LocalChild')!
    expect(child.transform[4]).toBe(0)
    expect(child.transform[5]).toBe(0)
    expect(child.opacity).toBe(0.5)
    current.undo()
    expect(current.state.doc).toEqual(before)
    expect(current.canUndo).toBe(false)
    run.close()
  })

  it('#2679 512 KB fetch succeeds without __finishFetch crash, and response.json() + *Async APIs return rejected Promises (never throw synchronously)', async () => {
    const current = editor()
    const bigPayload = new Uint8Array(512 * 1024)
    for (let i = 0; i < bigPayload.length; i++) bigPayload[i] = i & 0xff
    const manifest = parsePluginManifest({
      name: 'LargeFetch', id: 'large.fetch', api: '1.0.0', main: 'code.js',
      networkAccess: { allowedDomains: ['https://api.example.test'] },
    })
    const run = await openPlugin(current, { manifest, ui: null, main: `
      ;(async function () {
        const res = await fetch('https://api.example.test/blob')
        const ab = await res.arrayBuffer()
        const u8 = new Uint8Array(ab)
        if (u8.length !== 524288 || u8[0] !== 0 || u8[255] !== 255) throw new Error('bad 512KB payload ' + u8.length)

        // response.json() on invalid JSON must reject asynchronously (not throw synchronously)
        const badRes = await fetch('https://api.example.test/not-json')
        let jsonRejected = false
        let syncThrew = false
        try {
          const p = badRes.json()
          if (!p || typeof p.then !== 'function') throw new Error('json() did not return a Promise')
          await p.catch(function () { jsonRejected = true })
        } catch (_e) { syncThrew = true }
        if (syncThrew || !jsonRejected) throw new Error('response.json() threw synchronously or did not reject')

        // *Async APIs must always return Promises and reject asynchronously on invalid arguments
        async function mustRejectAsync(fn, label) {
          let p
          try { p = fn() } catch (e) { throw new Error(label + ' threw synchronously: ' + e) }
          if (!p || typeof p.then !== 'function') throw new Error(label + ' did not return a Promise')
          let rejected = false
          await p.then(function () {}, function () { rejected = true })
          if (!rejected) throw new Error(label + ' resolved instead of rejecting')
        }
        await mustRejectAsync(function () { return figma.importComponentByKeyAsync('missing') }, 'importComponentByKeyAsync')
        await mustRejectAsync(function () { return figma.setCurrentPageAsync(null) }, 'setCurrentPageAsync')
        const rect = figma.createRectangle()
        await mustRejectAsync(function () { return rect.exportAsync({ format: 'NOPE' }) }, 'exportAsync')
        // Valid *Async methods return Promises
        const p1 = figma.loadAllPagesAsync()
        const p2 = figma.getNodeByIdAsync(rect.id)
        const p3 = figma.getStyleByIdAsync('nonexistent')
        const p4 = figma.getLocalPaintStylesAsync()
        const p5 = figma.getLocalTextStylesAsync()
        const p6 = figma.getLocalEffectStylesAsync()
        if ([p1, p2, p3, p4, p5, p6].some(function (p) { return !p || typeof p.then !== 'function' })) {
          throw new Error('*Async did not return Promise')
        }
        await Promise.all([p1, p2, p3, p4, p5, p6])
      })()
    ` }, {
      fetch: async url => {
        if (url.endsWith('/blob')) return { status: 200, url, headers: { 'content-type': 'application/octet-stream' }, body: bigPayload }
        return { status: 200, url, headers: { 'content-type': 'text/plain' }, body: new TextEncoder().encode('not-json{{{') }
      },
    })
    run.close()
  })

  it('#2679 figma.ui.on supports multiple listeners alongside onmessage and round-trips large Uint8Array payloads', async () => {
    const current = editor()
    const posted: unknown[] = []
    const run = await openPlugin(current, bundle('UiEvents', `
      const seen = []
      figma.showUI('<p>ui</p>')
      figma.ui.onmessage = function (msg) { seen.push('onmessage:' + msg.kind + ':' + (msg.bytes ? msg.bytes.length : 0)) }
      figma.ui.on('message', function (msg) { seen.push('on1:' + msg.kind) })
      figma.ui.on('message', function (msg) {
        seen.push('on2:' + msg.kind)
        const out = new Uint8Array(80000)
        out[0] = 7
        out[79999] = 9
        figma.ui.postMessage({ log: seen.join('|'), data: out })
      })
    `), { onPostMessage: msg => posted.push(msg) })
    const inbound = new Uint8Array(70000)
    inbound[0] = 42
    await run.deliver({ kind: 'ping', bytes: inbound })
    expect(posted).toHaveLength(1)
    const reply = posted[0] as { log: string; data: Uint8Array }
    expect(reply.log).toBe('onmessage:ping:70000|on1:ping|on2:ping')
    expect(reply.data).toBeInstanceOf(Uint8Array)
    expect(reply.data.length).toBe(80000)
    expect(reply.data[0]).toBe(7)
    expect(reply.data[79999]).toBe(9)
    run.close()
  })

  it('#2679 Variables, Strokes, Gradients, LineNode, Rich Text, Util, Group/Union, WebP, and defaults match Figma spec', async () => {
    const current = editor()
    // Seed a Display P3 COLOR variable directly to verify readback does not turn black
    const seeded = current.change('Seed P3 variable', doc => {
      doc.schemaVersion = 3
      doc.rasterProfile = 'figma'
      doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 203 }
      doc.designSystem = {
        styles: {},
        collections: { colP3: { name: 'P3', modes: ['Default'], defaultMode: 'Default' } },
        variables: { varP3: { name: 'RedP3', collection: 'colP3', kind: 'color', values: { Default: 'color(display-p3 1 0 0 / 0.5)' } } },
        activeModes: { colP3: 'Default' },
        libraries: {},
      }
    })
    expect(seeded.status).toBe('committed')
    // Minimal lossless WebP (VP8L) 16x12 header: width-1=15 (0x000f), height-1=11 (0x000b)
    // bits = (11 << 14) | 15 = 0x2c00f
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50,
      0x56, 0x50, 0x38, 0x4c, 0x0a, 0x00, 0x00, 0x00,
      0x2f, 0x0f, 0xc0, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ])
    const run = await openPlugin(current, bundle('Compat', `
      ;(async function () {
        // 1. Variables: string collectionId, renameMode + old modeId, alpha COLOR, Display P3 readback
        const col = figma.variables.createVariableCollection('Theme')
        const origMode = col.defaultModeId
        const colorVar = figma.variables.createVariable('Accent', col.id, 'COLOR')
        col.renameMode(origMode, 'Light')
        colorVar.setValueForMode(origMode, { r: 0.2, g: 0.4, b: 0.8, a: 0.4 })
        const readBack = colorVar.valuesByMode['Light']
        if (Math.abs(readBack.a - 0.4) > 0.02 || Math.abs(readBack.b - 0.8) > 0.02) {
          throw new Error('alpha color variable lost: ' + JSON.stringify(readBack))
        }
        const p3 = figma.variables.getVariableById('varP3').valuesByMode['Default']
        if (p3.r < 0.9 || Math.abs(p3.a - 0.5) > 0.02) throw new Error('Display P3 turned black: ' + JSON.stringify(p3))

        // 2. Strokes: strokeWeight on strokeless node must NOT invent a black stroke; setting strokes preserves strokeWeight/dashPattern
        const sNode = figma.createRectangle()
        sNode.name = 'StrokeCheck'
        sNode.strokeWeight = 5
        sNode.dashPattern = [8, 4]
        if (sNode.strokes.length !== 0) throw new Error('invented black stroke')
        sNode.strokes = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]
        if (sNode.strokeWeight !== 5 || sNode.dashPattern.join(',') !== '8,4') {
          throw new Error('strokes reset weight/dash: ' + sNode.strokeWeight + ' / ' + sNode.dashPattern)
        }

        // 3. Gradients preserve stop alpha and gradientTransform
        const gNode = figma.createRectangle()
        gNode.name = 'GradCheck'
        gNode.fills = [{
          type: 'GRADIENT_LINEAR',
          gradientTransform: [[0, 1, 0], [-1, 0, 1]],
          gradientStops: [
            { position: 0, color: { r: 1, g: 0, b: 0, a: 0.25 } },
            { position: 1, color: { r: 0, g: 0, b: 1, a: 0.75 } },
          ],
        }]
        const gf = gNode.fills[0]
        if (Math.abs(gf.gradientStops[0].color.a - 0.25) > 0.02) throw new Error('grad alpha lost: ' + JSON.stringify(gf.gradientStops[0]))
        if (Math.abs(gf.gradientTransform[0][1] - 1) > 0.02) throw new Error('grad transform lost: ' + JSON.stringify(gf.gradientTransform))

        // 4. LineNode resize(200, 0) succeeds and reports height 0
        const line = figma.createLine()
        line.resize(200, 0)
        for (const resize of ['resize', 'resizeWithoutConstraints']) {
          let denied = false
          try { line[resize](311, 5) } catch { denied = true }
          if (!denied || line.width !== 200 || line.height !== 0) throw new Error('invalid line resize mutated the line')
          line[resize](200, 0)
        }
        if (line.width !== 200 || line.height !== 0) throw new Error('line size ' + line.width + 'x' + line.height)

        // 5. Rich text: insertCharacters BEFORE mid-run, textDecoration NONE preserves runs, textCase TITLE, lineHeight AUTO
        const text = figma.createText()
        text.characters = 'Hello World'
        text.setRangeFontSize(0, 11, 24)
        text.setRangeTextDecoration(0, 5, 'UNDERLINE')
        text.insertCharacters(3, 'X', 'BEFORE')
        if (text.getRangeFontSize(3, 4) !== 24) throw new Error('insertCharacters BEFORE dropped mid-run fontSize')
        text.textDecoration = 'NONE'
        if (text.getRangeFontSize(0, 1) !== 24) throw new Error('textDecoration NONE wiped fontSize runs')
        text.textCase = 'TITLE'
        if (text.textCase !== 'TITLE') throw new Error('textCase TITLE failed: ' + text.textCase)
        text.lineHeight = { unit: 'AUTO' }
        if (text.lineHeight.unit !== 'AUTO') throw new Error('lineHeight AUTO failed: ' + JSON.stringify(text.lineHeight))

        // 6. figma.util.rgb / rgba / solidPaint Figma signatures
        const rgb = figma.util.rgb('#ff8000')
        if (Math.abs(rgb.r - 1) > 0.01 || Math.abs(rgb.g - 128 / 255) > 0.02) throw new Error('util.rgb hex failed')
        const rgba = figma.util.rgba('rgba(0, 255, 0, 0.5)')
        if (Math.abs(rgba.g - 1) > 0.01 || Math.abs(rgba.a - 0.5) > 0.02) throw new Error('util.rgba failed')
        const sp = figma.util.solidPaint('#0000ff', { opacity: 0.3 })
        if (sp.type !== 'SOLID' || Math.abs(sp.color.b - 1) > 0.01 || sp.opacity !== 0.3) throw new Error('util.solidPaint failed')

        // 7. Default minWidth null and fillStyleId ''
        const fresh = figma.createRectangle()
        if (fresh.minWidth !== null || fresh.maxWidth !== null || fresh.minHeight !== null || fresh.maxHeight !== null) {
          throw new Error('sizing defaults not null')
        }
        if (fresh.fillStyleId !== '' || fresh.strokeStyleId !== '' || fresh.effectStyleId !== '') {
          throw new Error('styleId defaults not empty string')
        }

        // 8. figma.group and figma.union honor parent and index
        const targetFrame = figma.createFrame()
        targetFrame.name = 'TargetFrame'
        const existing = figma.createRectangle()
        existing.name = 'Existing'
        targetFrame.appendChild(existing)
        const gA = figma.createRectangle()
        const gB = figma.createRectangle()
        const grp = figma.group([gA, gB], targetFrame, 0)
        if (grp.parent.id !== targetFrame.id || targetFrame.children[0].id !== grp.id) {
          throw new Error('figma.group ignored parent/index')
        }
        const uA = figma.createRectangle()
        uA.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]
        const uB = figma.createRectangle()
        uB.x = 20
        uB.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1 } }]
        const uni = figma.union([uA, uB], targetFrame, 0)
        if (uni.parent.id !== targetFrame.id || targetFrame.children[0].id !== uni.id) {
          throw new Error('figma.union ignored parent/index')
        }

        // 9. WebP getSizeAsync
        const webpImg = figma.createImage(new Uint8Array(${JSON.stringify([...webp])}))
        const sz = await webpImg.getSizeAsync()
        if (sz.width !== 16 || sz.height !== 12) throw new Error('WebP size wrong: ' + JSON.stringify(sz))
      })()
    `))
    run.close()
  })

  it('#2679 Sketch compat: top-level Group reports type Group, style.shadows has getter + preserves blur, and require("toString") throws cleanly', async () => {
    const current = editor()
    const sketchBundle = buildSketchPluginBundle(
      {
        name: 'Sketch Compat',
        identifier: 'com.example.sketch.compat',
        commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
      },
      new Map([
        ['main.js', `
          const dom = require('sketch/dom')
          module.exports = function onRun() {
            // 1. require('toString') must NOT leak Object.prototype.toString
            let requireFailed = false
            try { require('toString') } catch (_e) { requireFailed = true }
            if (!requireFailed) throw new Error('require(toString) leaked prototype')

            // 2. Top-level Group reports type 'Group', NOT 'Artboard'
            const g = new dom.Group({ name: 'TopGroup', frame: { x: 10, y: 10, width: 100, height: 100 } })
            if (g.type !== 'Group') throw new Error('Top-level Group reported ' + g.type)

            // 3. Child inside offset Artboard keeps local coordinates
            const ab = new dom.Artboard({ name: 'Board', frame: { x: 480, y: 370, width: 400, height: 300 } })
            const rect = new dom.ShapePath({ name: 'Child', parent: ab, frame: { x: 12, y: 16, width: 40, height: 40 } })
            if (rect.frame.x !== 12 || rect.frame.y !== 16) throw new Error('Sketch child flung: ' + JSON.stringify(rect.frame))

            // 4. style.shadows getter works and setting style.shadows preserves non-DROP_SHADOW effects (blur)
            rect._figmaNode.effects = [{ type: 'LAYER_BLUR', visible: true, radius: 6 }]
            rect.style.shadows = [{ color: '#00000080', x: 1, y: 2, blur: 5, spread: 0 }]
            const shadows = rect.style.shadows
            if (!Array.isArray(shadows) || shadows.length !== 1 || shadows[0].blur !== 5) {
              throw new Error('style.shadows getter failed: ' + JSON.stringify(shadows))
            }
            const effects = rect._figmaNode.effects
            if (!effects.some(function (e) { return e.type === 'LAYER_BLUR' })) {
              throw new Error('style.shadows wiped LAYER_BLUR')
            }
          }
        `],
      ]),
    )
    const run = await openPlugin(current, sketchBundle)
    run.close()
  })
})

it.each(['rename', 'delete', 'undo-redo', 'explicit', 'uninterrupted'] as const)(
  'plugin undo groups never amend an intervening %s history entry',
  async scenario => {
    const current = editor()
    const original = node('rectangle', 5, 5, 20, 20)
    original.name = 'Original'
    current.change('Fixture', draft => {
      draft.nodes[original.id] = original
      draft.pages[0].children.push(original.id)
    })
    const names = () => current.authoredDocument.pages[0].children.map(id => current.authoredDocument.nodes[id].name)
    let resume!: () => void
    const gate = new Promise<void>(resolve => { resume = resolve })
    let entered!: () => void
    const paused = new Promise<void>(resolve => { entered = resolve })
    const opening = openPlugin(current, bundle('Undo probe', `
      (async () => {
        const a = figma.createRectangle(); a.name = 'A'
        await a.exportAsync({format:'SVG_STRING'})
        ${scenario === 'explicit' ? 'figma.commitUndo()' : ''}
        await figma.clientStorage.getAsync('pause')
        const b = figma.createRectangle(); b.name = 'B'
      })()
    `), { storageRequest: async operation => {
      expect(operation.kind).toBe('get')
      entered()
      await gate
      return null
    } })
    try {
      await Promise.race([paused, opening.then(() => { throw new Error('Expected storage to pause the plugin') })])
      expect(names()).toEqual(['Original', 'A'])
      if (scenario === 'delete') current.change('Delete original', draft => {
        delete draft.nodes[original.id]
        draft.pages[0].children = draft.pages[0].children.filter(id => id !== original.id)
      })
      else if (scenario !== 'uninterrupted') current.change('Rename original', draft => { draft.nodes[original.id].name = 'Renamed' })
      if (scenario === 'undo-redo') { current.undo(); current.redo() }
      const interleaved = names()
      resume()
      await opening
      expect(names()).toEqual([...interleaved, 'B'])
      current.undo()
      expect(names()).toEqual(scenario === 'uninterrupted' ? ['Original'] : interleaved)
      if (scenario !== 'uninterrupted') {
        current.undo(); expect(names()).toEqual(['Original', 'A'])
        current.undo(); expect(names()).toEqual(['Original'])
      }
    } finally {
      resume()
      await opening.then(run => run.close(), () => {})
    }
  },
)

it('keeps a zero-height local plugin panel alive without relaxing size bounds (#4545)', async () => {
  const current = editor()
  const panels: Array<{ width: number; height: number; visible: boolean }> = []
  const messages: unknown[] = []
  const run = await openPlugin(current, bundle('Collapsed local panel', `
    figma.showUI(__html__, { width: 70, height: 0 });
    figma.ui.postMessage("collapsed");
    figma.ui.resize(0, 0);
    for (const dimensions of [[0, 10], [-1, 0], [70, -1], [70, NaN], [Infinity, 0], [70, 10001]]) {
      try { figma.ui.resize(...dimensions); figma.ui.postMessage("invalid accepted"); }
      catch (_) { figma.ui.postMessage("rejected"); }
    }
    figma.ui.onmessage = () => {
      figma.ui.resize(380, 200);
      figma.ui.show();
      figma.ui.postMessage("restored");
    };
  `, '<!doctype html><p>Collapsed working UI</p>'), {
    onUi: panel => panels.push(panel),
    onPostMessage: message => messages.push(message),
  })
  try {
    expect(run.ui?.height).toBe(0)
    expect(messages).toEqual(['collapsed', ...Array(6).fill('rejected')])
    expect(panels.map(p => [p.width, p.height])).toEqual([[80, 0], [80, 0]])
    await run.deliver({})
    expect(run.ui).toMatchObject({ width: 380, height: 200, visible: true })
    expect(messages.at(-1)).toBe('restored')
    expect(current.canUndo).toBe(false)
  } finally { run.close() }
})

it('fires figma.once listeners only once, preserves on, and cancels via the original callback (#4549)', async () => {
  const e = editor()
  const received: unknown[] = []
  const run = await openPlugin(e, bundle('Once lifecycle', `
    const tell = name => () => figma.ui.postMessage(name);
    const cancelled = tell('unexpected');
    figma.once('run', tell('run-once'));
    figma.once('selectionchange', cancelled);
    figma.off('selectionchange', cancelled);
    figma.on('selectionchange', tell('selection-on'));
    figma.once('selectionchange', tell('selection-once'));
    figma.once('currentpagechange', tell('page-once'));
    figma.on('close', tell('close-on'));
    figma.once('close', tell('close-once'));
    figma.ui.onmessage = message => { if (message === 'exit') figma.closePlugin(); };
  `), { onPostMessage: value => received.push(value) })
  try {
    expect(received).toEqual(['run-once'])
    expect(run.watches('run')).toBe(false)
    expect(run.watches('selectionchange')).toBe(true)
    expect(run.watches('currentpagechange')).toBe(true)
    await run.emit('selectionchange')
    await run.emit('currentpagechange')
    await run.emit('selectionchange')
    await run.emit('currentpagechange')
    expect(run.watches('currentpagechange')).toBe(false)
    expect(run.watches('selectionchange')).toBe(true)
    await run.deliver('exit')
    expect(received).toEqual(['run-once', 'selection-on', 'selection-once', 'page-once', 'selection-on', 'close-on', 'close-once'])
    expect(e.canUndo).toBe(false)
  } finally { run.close() }
})

it.each(['default', 'inspect'] as const)('loads local off-page data without changing active page in %s', async mode => {
  const d = blank('Local pages')
  const target = node('rectangle', 8, 9, 28, 35)
  target.name = 'Other page item'
  const otherId = 'qa-other-page'
  d.nodes[target.id] = target
  d.pages.push({ ...d.pages[0], id: otherId, name: 'Other page', children: [target.id] })
  const e = new Editor(d)
  editors.push(e)
  const before = encodeDocumentBinary(e.authoredDocument)
  const messages: unknown[] = []
  const plugin = bundle('Page loader', `
    (async () => {
      const active = figma.currentPage;
      const other = figma.root.children.find(page => page.id === '${otherId}');
      const result = await other.loadAsync();
      if (result !== undefined || figma.currentPage !== active) throw Error('changed current page');
      figma.ui.postMessage(other.children[0].name);
    })()
  `)
  if (mode === 'inspect') {
    plugin.manifest.editorType = ['figma', 'dev']
    plugin.manifest.capabilities = ['inspect']
  }
  const run = await openPlugin(e, plugin, { mode, onPostMessage: value => messages.push(value) })
  try {
    expect(messages).toEqual(['Other page item'])
    expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
    expect(e.canUndo).toBe(false)
  } finally { run.close() }
})
