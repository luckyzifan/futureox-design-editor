import { afterEach, describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { Editor } from '../../engine'
import { blank, node, paint } from '../../model'
import { pluginBundleFromFiles } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { matchNetworkAccess } from './network'
import { openPlugin } from './runtime'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor() {
  const editor = new Editor(blank('Issue 5446'))
  editors.push(editor)
  return editor
}

function bundle(main: string, manifest: Record<string, unknown> = {}): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Issue 5446 probe', id: 'issue.5446.probe', api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] }, ...manifest,
    }),
    main,
    ui: null,
  }
}

async function probe(editor: Editor, main: string, manifest: Record<string, unknown> = {}) {
  const posted: unknown[] = []
  const run = await openPlugin(editor, bundle(main, manifest), { onPostMessage: message => posted.push(message) })
  expect(run.closed).toBe(true)
  return { run, posted }
}

describe('issue 5446 runtime compatibility', () => {
  it('allows bare manifest domains in plugin fetch policy', () => {
    expect(matchNetworkAccess('https://api.example.com/v1', ['api.example.com']).ok).toBe(true)
    expect(matchNetworkAccess('https://api.example.com/v1', ['https://api.example.com']).ok).toBe(true)
    expect(matchNetworkAccess('https://evil.example.com/v1', ['api.example.com']).ok).toBe(false)
  })

  it('parses missing ids, cjs entries, relaunch buttons and parameter flags', () => {
    const manifest = parsePluginManifest({
      name: 'Manifest 5446', api: '1.0.0', main: 'dist/code.cjs',
      parameterOnly: false,
      parameters: [{ name: 'Query', key: 'query', optional: true, allowFreeform: true }],
      relaunchButtons: [{ command: 'edit', name: 'Edit', multipleSelection: true }],
      menu: [{ name: 'Run', command: 'run', parameters: [{ name: 'Mode', key: 'mode', optional: true }], parameterOnly: false }],
    })
    expect(manifest.id).toMatch(/^local\.plugin:/)
    expect(manifest.main).toBe('dist/code.cjs')
    expect(manifest.parameterOnly).toBe(false)
    expect(manifest.parameters[0]).toMatchObject({ key: 'query', optional: true, allowFreeform: true })
    expect(manifest.relaunchButtons).toEqual([{ command: 'edit', name: 'Edit', multipleSelection: true }])
    expect(manifest.commands[0]).toMatchObject({ command: 'run', parameterOnly: false })
    expect(manifest.commands[0].parameters?.[0]).toMatchObject({ key: 'mode', optional: true })
    expect(parsePluginManifest({ name: 'Numeric', id: 738167123456, api: '1.0.0', main: 'code.js' }).id).toBe('738167123456')
  })

  it('loads local zip and folder plugins with missing ids, cjs entries and 1–2 MiB main scripts', async () => {
    const main = `/*${'x'.repeat(1100 * 1024)}*/\nfigma.closePlugin()`
    const manifestText = `\uFEFF${JSON.stringify({ name: 'Zip 5446', api: '1.0.0', main: 'dist/code.cjs' })}`
    const archive = zipSync({
      'manifest.json': strToU8(manifestText),
      'dist/code.cjs': strToU8(main),
    })
    const bundle = pluginBundleFromZip(archive)
    expect(bundle.manifest.id).toMatch(/^local\.plugin:/)
    expect(bundle.manifest.main).toBe('dist/code.cjs')
    expect(bundle.main.length).toBeGreaterThan(1024 * 1024)

    const folder = await pluginBundleFromFiles([
      { name: 'manifest.json', webkitRelativePath: 'Folder/manifest.json', size: manifestText.length, text: async () => manifestText },
      { name: 'code.cjs', webkitRelativePath: 'Folder/dist/code.cjs', size: main.length, text: async () => main },
      { name: 'manifest.json', webkitRelativePath: 'Folder/nested/manifest.json', size: 2, text: async () => '{}' },
      { name: 'junk', webkitRelativePath: 'Folder/__MACOSX/._manifest.json', size: 4, text: async () => 'junk' },
    ])
    expect(folder.manifest.id).toMatch(/^local\.plugin:/)
    expect(folder.manifest.main).toBe('dist/code.cjs')
    expect(folder.main.length).toBeGreaterThan(1024 * 1024)
  })

  it('flushes end-of-script appendChild before completing a no-UI plugin', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, bundle(`
      const frame = figma.createFrame()
      const rectangle = figma.createRectangle()
      frame.appendChild(rectangle)
    `))
    try {
      const doc = current.state.doc
      const frames = Object.values(doc.nodes).filter(node => node.kind === 'frame')
      expect(frames).toHaveLength(1)
      expect(frames[0].children).toHaveLength(1)
      expect(doc.nodes[frames[0].children[0]].kind).toBe('rectangle')
      expect(doc.pages[0].children).toEqual([frames[0].id])
    } finally { run.close() }
  })

  it('flushes appendChild at turn end and keeps standard proxy membership', async () => {
    const current = makeEditor()
    const { posted } = await probe(current, `
      figma.ui.postMessage((() => {
        const frame = figma.createFrame()
        const rectangle = figma.createRectangle()
        frame.appendChild(rectangle)
        const parent = figma.createFrame()
        const child = figma.createRectangle()
        parent.appendChild(child)
        const before = child.removed
        parent.remove()
        return {
          frameId: frame.id,
          children: frame.children.length,
          childParent: rectangle.parent.id,
          findAllInRect: 'findAll' in rectangle,
          createInstanceInRect: 'createInstance' in rectangle,
          skipDefault: figma.skipInvisibleInstanceChildren,
          before,
          after: child.removed,
        }
      })())
      figma.closePlugin('done')
    `)
    const result = posted[0] as Record<string, any>
    expect(result).toMatchObject({
      children: 1,
      childParent: result.frameId,
      findAllInRect: false,
      createInstanceInRect: false,
      skipDefault: false,
      before: false,
      after: true,
    })
  })

  it('provides bounded timers, nested binary clientStorage, and Web globals', async () => {
    const current = makeEditor()
    const { posted } = await probe(current, `
      ;(async function () {
        const timer = setTimeout(function () { throw new Error('late timer ran') }, 10000)
        clearTimeout(timer)
        await figma.clientStorage.setAsync('nested', { bytes: new Uint8Array([1, 2, 255]), list: [new Uint8Array([7])] })
        const stored = await figma.clientStorage.getAsync('nested')
        const encoded = new TextEncoder().encode('héllo 😀')
        const decoded = new TextDecoder().decode(encoded)
        const url = new URL('https://example.com/a/b?x=1#h')
        url.searchParams.set('y', 'two words')
        const b64 = btoa('abc')
        const cloned = structuredClone({ a: [1, 2], d: new Date(0), m: new Map([['k', 'v']]), bytes: new Uint8Array([9, 8]) })
        const headers = new Headers([['X-Test', 'one'], ['x-test', 'two']])
        const controller = new AbortController()
        let aborted = false
        controller.signal.addEventListener('abort', function () { aborted = true })
        controller.abort('stop')
        const random = new Uint8Array(8)
        crypto.getRandomValues(random)
        figma.ui.postMessage({
          text: decoded,
          url: url.href,
          param: url.searchParams.get('y'),
          atob: atob(b64),
          clonedArray: cloned.a,
          clonedDate: cloned.d instanceof Date,
          clonedMap: cloned.m instanceof Map,
          clonedBytes: Array.from(cloned.bytes),
          header: headers.get('x-test'),
          aborted,
          reason: controller.signal.reason,
          throws: (() => { try { controller.signal.throwIfAborted() } catch (error) { return String(error) } })(),
          digits: decoded.length > 0,
          randomLength: random.length,
          uuid: crypto.randomUUID(),
          performanceNow: typeof performance.now(),
          stored: {
            bytes: stored.bytes instanceof Uint8Array ? Array.from(stored.bytes) : null,
            list: Array.isArray(stored.list) && stored.list[0] instanceof Uint8Array ? Array.from(stored.list[0]) : null,
          },
        })
        figma.closePlugin('done')
      })()
    `)
    const result = posted[0] as Record<string, any>
    expect(result.text).toBe('héllo 😀')
    expect(result.url).toBe('https://example.com/a/b?x=1&y=two+words#h')
    expect(result.param).toBe('two words')
    expect(result.atob).toBe('abc')
    expect(result.clonedArray).toEqual([1, 2])
    expect(result.clonedDate).toBe(true)
    expect(result.clonedMap).toBe(true)
    expect(result.clonedBytes).toEqual([9, 8])
    expect(result.header).toBe('one, two')
    expect(result.aborted).toBe(true)
    expect(result.reason).toBe('stop')
    expect(result.throws).toContain('stop')
    expect(result.randomLength).toBe(8)
    expect(result.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(result.performanceNow).toBe('number')
    expect(result.stored).toEqual({ bytes: [1, 2, 255], list: [7] })
  })

  it('triggerUndo reverts to the last commitUndo state', async () => {
    const current = makeEditor()
    const { posted } = await probe(current, `
      const first = figma.createRectangle()
      first.name = 'First'
      figma.commitUndo()
      const second = figma.createEllipse()
      second.name = 'Second'
      figma.triggerUndo()
      const names = figma.currentPage.children.map(function (node) { return node.name })
      figma.ui.postMessage({ names })
      figma.closePlugin('done')
    `)
    expect((posted[0] as { names: string[] }).names).toEqual(['First'])
    expect(Object.values(current.state.doc.nodes).map(node => node.name)).toEqual(['First'])
  })

  it('routes openExternal through the host-owned opener and rejects unsafe schemes', async () => {
    const current = makeEditor()
    const opened: string[] = []
    const run = await openPlugin(current, bundle(`
      ;(async () => {
        await figma.openExternal('https://example.com/docs?q=1')
        let rejected = false
        try { await figma.openExternal('javascript:alert(1)') } catch (error) { rejected = true }
        if (!rejected) throw new Error('unsafe url accepted')
        figma.closePlugin('opened')
      })()
    `), { openExternal: url => { opened.push(url) } })
    try {
      expect(run.closeMessage).toBe('opened')
      expect(opened).toEqual(['https://example.com/docs?q=1'])
    } finally { run.close() }
  })

  it('keeps closePlugin uncatchable inside try/catch', async () => {
    const current = makeEditor()
    const original = current.state.doc.pages[0].name
    const run = await openPlugin(current, bundle(`
      let caught = false
      try {
        figma.closePlugin('finished')
      } catch (error) {
        caught = true
      }
      figma.currentPage.name = caught ? 'caught' : 'after'
    `))
    try {
      expect(run.closeMessage).toBe('finished')
      expect(current.state.doc.pages[0].name).toBe(original)
    } finally { run.close() }
  })

  it('exposes modern page, style, variable, reaction, export and widget APIs', async () => {
    const current = makeEditor()
    const { posted } = await probe(current, `
      ;(async function () {
        const page = figma.currentPage
        page.guides = [{ axis: 'X', offset: 12.5 }, { axis: 'Y', offset: 20 }]
        const guides = page.guides
        const paintStyle = figma.createPaintStyle()
        paintStyle.name = 'P'
        paintStyle.paints = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]
        const rect = figma.createRectangle()
        const asyncStyle = {}
        for (const method of ['setFillStyleIdAsync', 'setStrokeStyleIdAsync', 'setTextStyleIdAsync', 'setEffectStyleIdAsync', 'setGridStyleIdAsync'])
          asyncStyle[method] = typeof rect[method]
        await rect.setFillStyleIdAsync(paintStyle.id)
        const fillStyleId = rect.fillStyleId
        rect.cornerRadius = 8
        rect.cornerSmoothing = 0.6
        rect.strokeTopWeight = 1
        rect.strokeRightWeight = 2
        rect.strokeBottomWeight = 3
        rect.strokeLeftWeight = 4
        const renderBounds = rect.absoluteRenderBounds
        const collection = figma.variables.createVariableCollection('Modes')
        const variable = figma.variables.createVariable('Color', collection, 'COLOR')
        variable.setValueForMode(collection.defaultModeId, { r: 0.25, g: 0.5, b: 0.75, a: 1 })
        const numberVariable = figma.variables.createVariable('Spacing', collection, 'FLOAT')
        numberVariable.setValueForMode(collection.defaultModeId, 12)
        await rect.setExplicitVariableModeForCollection(collection, collection.defaultModeId)
        const modes = rect.explicitVariableModes
        const effect = figma.variables.setBoundVariableForEffect({ type: 'DROP_SHADOW', color: { r: 1, g: 1, b: 1, a: 1 }, offset: { x: 0, y: 1 }, radius: 4, spread: 0, visible: true, blendMode: 'NORMAL' }, 'color', variable)
        rect.effects = [effect]
        const grid = figma.variables.setBoundVariableForLayoutGrid({ pattern: 'COLUMNS', count: 2, gutterSize: 8, offset: 0, sectionSize: 10 }, 'gutterSize', numberVariable)
        const gridFrame = figma.createFrame()
        gridFrame.layoutGrids = [grid]
        const readGrid = gridFrame.layoutGrids[0]
        const pageClone = page.clone()
        const cloneName = pageClone.name
        const exportSettings = [{ format: 'PNG', suffix: '@2x', constraint: { type: 'SCALE', value: 2 } }]
        page.exportSettings = exportSettings
        const readSettings = page.exportSettings
        const svg = await rect.exportAsync({ format: 'SVG_STRING' })
        const pageSvg = await page.exportAsync({ format: 'SVG_STRING' })
        const destination = figma.createFrame()
        const nodeA = figma.createRectangle()
        const nodeB = figma.createRectangle()
        const reactionResult = await destination.setReactionsAsync([
          { trigger: { type: 'ON_CLICK' }, action: { type: 'NODE', destinationId: nodeA.id, navigation: 'NAVIGATE' } },
        ])
        const reactions = destination.reactions
        const resolvedMode = rect.explicitVariableModes[collection.id]
        pageClone.remove()
        const pageCount = figma.root.children.length
        figma.ui.postMessage({
          guides,
          asyncStyle,
          fillStyleId,
          paintStyleId: paintStyle.id,
          smoothing: rect.cornerSmoothing,
          weights: [rect.strokeTopWeight, rect.strokeRightWeight, rect.strokeBottomWeight, rect.strokeLeftWeight],
          hasRenderBounds: !!renderBounds && typeof renderBounds.width === 'number',
          modes,
          resolvedMode,
          effectBound: rect.effects[0] && rect.effects[0].boundVariables && rect.effects[0].boundVariables.color && rect.effects[0].boundVariables.color.id,
          effectsBlend: rect.effects[0] && rect.effects[0].blendMode,
          cloneName,
          readSettings,
          svgHasRect: /<svg/.test(svg) && String(svg).length > 64,
          pageSvg: /<svg/.test(pageSvg),
          reactions,
          reactionResult,
          pageCount,
          widget: typeof figma.widget === 'object' && typeof figma.widget.registerWidget === 'function',
          triggerUndo: typeof figma.triggerUndo === 'function',
          openExternal: typeof figma.openExternal === 'function',
          flatten: typeof figma.flatten === 'function',
          set: typeof figma.createComponentSet === 'function',
          grid: readGrid,
        })
        figma.closePlugin('done')
      })()
    `, { editorType: ['figma'] })
    const result = posted[0] as Record<string, any>
    expect(result.guides).toEqual([{ axis: 'X', offset: 12.5 }, { axis: 'Y', offset: 20 }])
    expect(result.asyncStyle).toEqual({
      setFillStyleIdAsync: 'function', setStrokeStyleIdAsync: 'function', setTextStyleIdAsync: 'function',
      setEffectStyleIdAsync: 'function', setGridStyleIdAsync: 'function',
    })
    expect(result.fillStyleId).toBe(result.paintStyleId)
    expect(result.smoothing).toBe(0.6)
    expect(result.weights).toEqual([1, 2, 3, 4])
    expect(result.hasRenderBounds).toBe(true)
    expect(result.resolvedMode).toBeTruthy()
    expect(result.effectBound).toBeTruthy()
    expect(result.effectsBlend).toBe('NORMAL')
    expect(result.cloneName).toContain('copy')
    expect(result.readSettings).toEqual(expect.arrayContaining([
      expect.objectContaining({ format: 'PNG', suffix: '@2x', constraint: { type: 'SCALE', value: 2 } }),
    ]))
    expect(result.svgHasRect).toBe(true)
    expect(result.pageSvg).toBe(true)
    expect(result.reactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ trigger: expect.objectContaining({ type: 'ON_CLICK' }) }),
    ]))
    expect(result.pageCount).toBe(1)
    expect(result.widget).toBe(true)
    expect(result.triggerUndo).toBe(true)
    expect(result.openExternal).toBe(true)
    expect(result.flatten).toBe(true)
    expect(result.set).toBe(true)
    expect(result.grid.boundVariables.gutterSize.id).toBeTruthy()
    expect(result.grid.gutterSize).toBe(12)
  })

  it('creates component sets, component properties, instance properties, swap/reset and flatten', async () => {
    const current = makeEditor()
    const { posted } = await probe(current, `
      ;(async function () {
        const set = figma.createComponentSet()
        const component = figma.createComponent()
        const text = figma.createText()
        text.characters = 'Hello'
        component.appendChild(text)
        const propName = component.addComponentProperty('Label', 'TEXT', 'Hello')
        const propertyId = propName.split('#')[1]
        const definitions = component.componentPropertyDefinitions
        const instance = component.createInstance()
        instance.setProperties({ [propName]: 'World' })
        const properties = instance.componentProperties
        const other = figma.createComponent()
        instance.swapComponent(other)
        const swapped = instance.mainComponent && instance.mainComponent.id === other.id
        instance.resetOverrides()
        const overrides = instance.overrides
        const edited = component.editComponentProperty(propName, { defaultValue: 'Default' })
        const flattenA = figma.createRectangle()
        const flattenB = figma.createEllipse()
        const flattened = figma.flatten([flattenA, flattenB], figma.currentPage)
        const tree = figma.createVector()
        tree.x = 10
        tree.y = 20
        tree.width = 40
        tree.height = 30
        await tree.setVectorNetworkAsync({
          vertices: [
            { x: 0, y: 0, handleMirroring: 'NONE', cornerRadius: 2, strokeCap: 'ROUND', strokeJoin: 'ROUND' },
            { x: 40, y: 0 },
            { x: 40, y: 30 },
            { x: 0, y: 30 },
          ],
          segments: [
            { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 },
          ],
        })
        const network = tree.vectorNetwork
        figma.ui.postMessage({
          setType: set.type,
          propName,
          definitions,
          properties,
          swapped,
          overrides,
          edited,
          flattenedType: flattened.type,
          flattenedRemoved: [flattenA.removed, flattenB.removed],
          networkVertices: network.vertices.length,
          networkRegions: network.regions.length,
        })
        figma.closePlugin('done')
      })()
    `)
    const result = posted[0] as Record<string, any>
    expect(result.setType).toBe('COMPONENT_SET')
    expect(result.propName).toMatch(/^Label#/)
    expect(result.definitions[result.propName]).toMatchObject({ type: 'TEXT', defaultValue: 'Hello' })
    expect(result.properties[result.propName]).toMatchObject({ type: 'TEXT', value: 'World' })
    expect(result.swapped).toBe(true)
    expect(result.overrides).toEqual([])
    expect(result.edited).toMatch(/^Label#/)
    expect(result.flattenedType).toBe('VECTOR')
    expect(result.flattenedRemoved).toEqual([true, true])
    expect(result.networkVertices).toBe(4)
  })

  it('supports rich text whole setters, mixed textCase, italic clears, pixel line height and stroke image bindings', async () => {
    const current = makeEditor()
    const { posted } = await probe(current, `
      ;(async function () {
        const text = figma.createText()
        text.characters = 'Hello world'
        text.setRangeFontSize(0, 5, 30)
        const mixedBefore = text.fontSize === figma.mixed
        text.fontSize = 16
        const fontSizeAfter = text.fontSize
        text.setRangeTextCase(0, 5, 'UPPER')
        const mixedCase = text.textCase === figma.mixed
        text.textCase = 'LOWER'
        const caseAfter = text.textCase
        text.setRangeTextCase(0, 5, 'UPPER')
        text.setRangeTextCase(0, 5, 'ORIGINAL')
        const originalRange = text.getRangeTextCase(0, 5)
        text.setRangeFontName(0, 5, { family: 'Noto Sans SC', style: 'Bold Italic' })
        const italicBefore = text.getRangeFontName(0, 5).style
        text.setRangeFontName(0, 5, { family: 'Noto Sans SC', style: 'Regular' })
        const italicAfter = text.getRangeFontName(0, 5).style
        let pixelsOk = true
        try { text.setRangeLineHeight(0, 5, { unit: 'PIXELS', value: 24 }) } catch (error) { pixelsOk = false }
        const style = figma.createTextStyle()
        style.name = 'Italic style'
        style.fontName = { family: 'Noto Sans SC', style: 'Italic' }
        const styleItalic = style.fontName.style
        const image = figma.createImage(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
        const rect = figma.createRectangle()
        rect.strokes = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'TILE', filters: { saturation: 0.25 }, rotation: 15 }]
        const stroke = rect.strokes[0]
        const collection = figma.variables.createVariableCollection('Vars')
        const colorVar = figma.variables.createVariable('Brand', collection, 'COLOR')
        colorVar.setValueForMode(collection.defaultModeId, { r: 0.2, g: 0.4, b: 0.8, a: 1 })
        const boundPaint = figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }, 'color', colorVar)
        rect.strokes = [boundPaint]
        const strokeBound = rect.strokes[0].boundVariables && rect.strokes[0].boundVariables.color && rect.strokes[0].boundVariables.color.id
        rect.effects = [{ type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.5 }, offset: { x: 1, y: 2 }, radius: 3, spread: 0, visible: true, blendMode: 'MULTIPLY', showShadowBehindNode: true }]
        const shadowRead = rect.effects[0]
        figma.ui.postMessage({ mixedBefore, fontSizeAfter, mixedCase, caseAfter, originalRange, italicBefore, italicAfter, pixelsOk, styleItalic, stroke, strokeBound, shadowRead })
        figma.closePlugin('done')
      })()
    `)
    const result = posted[0] as Record<string, any>
    expect(result.mixedBefore).toBe(true)
    expect(result.fontSizeAfter).toBe(16)
    expect(result.mixedCase).toBe(true)
    expect(result.caseAfter).toBe('LOWER')
    expect(result.originalRange).toBe('ORIGINAL')
    expect(result.italicBefore).toContain('Italic')
    expect(result.italicAfter).not.toContain('Italic')
    expect(result.pixelsOk).toBe(true)
    expect(result.styleItalic).toContain('Italic')
    expect(result.stroke).toMatchObject({ type: 'IMAGE', scaleMode: 'TILE', filters: { saturation: 0.25 }, rotation: 15 })
    expect(result.strokeBound).toBeTruthy()
    expect(result.shadowRead).toMatchObject({ blendMode: 'MULTIPLY', showShadowBehindNode: true })
  })
})
