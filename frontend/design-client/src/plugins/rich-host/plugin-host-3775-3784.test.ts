import { parseDocumentJson } from '../../document-compact-json'
import { readFileSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { importFig } from '../../import-fig'
import { import_sketch_json } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultLayout, node, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor(document: DesignDocument = blank('Offline plugin compatibility')) {
  const editor = new Editor(document)
  editors.push(editor)
  return editor
}

function bundle(name: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name,
      id: `local.test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

function layoutDocument(layout: Partial<NonNullable<DesignDocument['nodes'][string]['layout']>> = {}) {
  const document = blank('Cold layout')
  document.schemaVersion = 38
  const frame = node('frame', 0, 0, 100, 200)
  frame.name = 'Cold frame'
  frame.layout = {
    ...defaultLayout(),
    mode: 'horizontal',
    gap: 10,
    lineGap: 8,
    padding: [0, 0, 0, 0],
    ...layout,
  }
  document.nodes[frame.id] = frame
  document.pages[0].children = [frame.id]
  return { document, frame }
}

describe('offline Figma plugin layout and variables (#3775–#3784)', () => {
  it('#3784 returns scalar aliases and resolves direct and alias variables in the consumer mode without editing', async () => {
    const document = blank('Consumer variable modes')
    document.schemaVersion = 6
    document.designSystem = emptySystem()
    document.designSystem.collections.sizes = { name: 'Sizes', modes: ['Default', 'Alternative'], defaultMode: 'Default' }
    document.designSystem.activeModes.sizes = 'Default'
    document.designSystem.variables.direct = {
      name: 'Direct', collection: 'sizes', kind: 'number', values: { Default: 72, Alternative: 96 },
    }
    document.designSystem.variables.alias = {
      name: 'Alias', collection: 'sizes', kind: 'number', values: { Default: { alias: 'direct' }, Alternative: { alias: 'direct' } },
    }
    const standard = node('rectangle', 0, 0, 72, 20)
    standard.name = 'Default consumer'
    standard.bindings = { width: 'direct' }
    const alternative = node('rectangle', 0, 40, 96, 20)
    alternative.name = 'Alternative consumer'
    alternative.bindings = { width: 'alias' }
    alternative.variableModes = { sizes: 'Alternative' }
    document.nodes = { [standard.id]: standard, [alternative.id]: alternative }
    document.pages[0].children = [standard.id, alternative.id]
    const current = makeEditor(document)
    const before = current.authoredDocument
    const version = current.state.version

    const run = await openPlugin(current, bundle('Consumer variables', `
      const direct = figma.variables.getVariableById('direct')
      const alias = figma.variables.getVariableById('alias')
      const standard = figma.getNodeById('${standard.id}')
      const alternative = figma.getNodeById('${alternative.id}')
      figma.closePlugin(JSON.stringify({
        directShape: standard.boundVariables.width,
        aliasShape: alternative.boundVariables.width,
        directDefault: direct.resolveForConsumer(standard),
        aliasDefault: alias.resolveForConsumer(standard),
        directAlternative: direct.resolveForConsumer(alternative),
        aliasAlternative: alias.resolveForConsumer(alternative),
        unboundHeight: Object.prototype.hasOwnProperty.call(standard.boundVariables, 'height'),
      }))
    `))
    const result = JSON.parse(run.closeMessage!)
    expect(result).toEqual({
      directShape: { type: 'VARIABLE_ALIAS', id: 'direct' },
      aliasShape: { type: 'VARIABLE_ALIAS', id: 'alias' },
      directDefault: { value: 72, resolvedType: 'FLOAT' },
      aliasDefault: { value: 72, resolvedType: 'FLOAT' },
      directAlternative: { value: 96, resolvedType: 'FLOAT' },
      aliasAlternative: { value: 96, resolvedType: 'FLOAT' },
      unboundHeight: false,
    })
    expect(current.authoredDocument).toBe(before)
    expect(current.state.version).toBe(version)
    expect(current.canUndo).toBe(false)
    run.close()
  })

  it('#3784 returns typed consumer values after an FD reopen with page and parent modes', async () => {
    const doc = blank('Consumer inheritance')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Day', 'Night'], defaultMode: 'Day' }
    system.activeModes.theme = 'Day'
    system.variables.title = { name: 'Label', collection: 'theme', kind: 'string',
      values: { Day: 'Sun', Night: 'Moon' } }
    system.variables.enabled = { name: 'Flag', collection: 'theme', kind: 'boolean',
      values: { Day: true, Night: false } }
    system.variables.tint = { name: 'Tint', collection: 'theme', kind: 'color',
      values: { Day: '#ffffff', Night: '#0000ff' } }
    const parent = node('frame'), inherited = node('rectangle'), sibling = node('rectangle')
    parent.variableModes = { theme: 'Day' }
    parent.children = [inherited.id]
    doc.nodes = { [parent.id]: parent, [inherited.id]: inherited, [sibling.id]: sibling }
    doc.pages[0].children = [parent.id, sibling.id]
    doc.pages[0].variableModes = { theme: 'Night' }
    const editor = makeEditor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc))))
    const revision = editor.state.version
    const run = await openPlugin(editor, bundle('Modes', `
      const child = figma.getNodeById('${inherited.id}')
      const other = figma.getNodeById('${sibling.id}')
      const resolveToken = (id, node) => figma.variables.getVariableById(id).resolveForConsumer(node)
      figma.closePlugin(JSON.stringify([resolveToken('title', child), resolveToken('title', other),
        resolveToken('enabled', other), resolveToken('tint', other)]))
    `))
    expect(JSON.parse(run.closeMessage!)).toEqual([
      { value: 'Sun', resolvedType: 'STRING' }, { value: 'Moon', resolvedType: 'STRING' },
      { value: false, resolvedType: 'BOOLEAN' }, { value: { r: 0, g: 0, b: 1, a: 1 }, resolvedType: 'COLOR' },
    ])
    expect(editor.state.version).toBe(revision)
    expect(editor.canUndo).toBe(false)
    run.close()
  })

  it('#3778 reads and writes SPACE_AROUND and SPACE_EVENLY while preserving distribution and undo', async () => {
    const current = makeEditor()
    const version = current.state.version
    const run = await openPlugin(current, bundle('Primary distribution', `
      const frame = figma.createFrame()
      frame.name = 'Distribution'
      frame.resize(300, 100)
      frame.layoutMode = 'HORIZONTAL'
      frame.paddingTop = frame.paddingRight = frame.paddingBottom = frame.paddingLeft = 0
      frame.itemSpacing = 0
      for (let i = 0; i < 2; i++) {
        const child = figma.createRectangle()
        child.resize(20, 20)
        frame.appendChild(child)
      }
      function positions() { return frame.children.map(function (child) { return child.x }) }
      frame.primaryAxisAlignItems = 'SPACE_AROUND'
      const around = { read: frame.primaryAxisAlignItems, x: positions() }
      frame.primaryAxisAlignItems = 'SPACE_EVENLY'
      const evenly = { read: frame.primaryAxisAlignItems, x: positions() }
      frame.primaryAxisAlignItems = 'SPACE_BETWEEN'
      const between = { read: frame.primaryAxisAlignItems, x: positions() }
      frame.primaryAxisAlignItems = 'CENTER'
      const center = { read: frame.primaryAxisAlignItems, x: positions() }
      frame.primaryAxisAlignItems = 'SPACE_EVENLY'
      figma.closePlugin(JSON.stringify({ id: frame.id, around, evenly, between, center }))
    `))
    const result = JSON.parse(run.closeMessage!)
    expect(result.around.read).toBe('SPACE_AROUND')
    expect(result.around.x[0]).toBeCloseTo(65, 6)
    expect(result.around.x[1]).toBeCloseTo(215, 6)
    expect(result.evenly.read).toBe('SPACE_EVENLY')
    expect(result.evenly.x[0]).toBeCloseTo(260 / 3, 6)
    expect(result.evenly.x[1]).toBeCloseTo(20 + 520 / 3, 6)
    expect(result.between).toEqual({ read: 'SPACE_BETWEEN', x: [0, 280] })
    expect(result.center).toEqual({ read: 'CENTER', x: [130, 150] })
    expect(current.state.doc.nodes[result.id].layout?.justify).toBe('space-evenly')
    expect(current.state.version).toBeGreaterThan(version)
    current.undo()
    expect(Object.keys(current.state.doc.nodes)).toHaveLength(0)
    run.close()
  })

  it('#3779 maps wrapped counterAxisAlignContent to real alignContent and row coordinates', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, bundle('Counter content', `
      const frame = figma.createFrame()
      frame.name = 'Wrapped content'
      frame.resize(100, 200)
      frame.layoutMode = 'HORIZONTAL'
      frame.primaryAxisSizingMode = 'FIXED'
      frame.counterAxisSizingMode = 'FIXED'
      frame.layoutWrap = 'WRAP'
      frame.paddingTop = frame.paddingRight = frame.paddingBottom = frame.paddingLeft = 0
      frame.itemSpacing = 10
      frame.counterAxisSpacing = 8
      for (let i = 0; i < 2; i++) {
        const child = figma.createRectangle()
        child.resize(60, 30)
        frame.appendChild(child)
      }
      const initial = frame.counterAxisAlignContent
      frame.counterAxisAlignContent = 'SPACE_BETWEEN'
      const spaced = { read: frame.counterAxisAlignContent, y: frame.children.map(function (child) { return child.y }) }
      frame.counterAxisAlignContent = 'AUTO'
      const automatic = { read: frame.counterAxisAlignContent, y: frame.children.map(function (child) { return child.y }) }
      let rejected = false
      try { frame.counterAxisAlignContent = 'CENTER' } catch (error) { rejected = true }
      frame.counterAxisAlignContent = 'SPACE_BETWEEN'
      figma.closePlugin(JSON.stringify({ id: frame.id, initial, spaced, automatic, rejected }))
    `))
    const result = JSON.parse(run.closeMessage!)
    expect(result.initial).toBe('AUTO')
    expect(result.spaced).toEqual({ read: 'SPACE_BETWEEN', y: [0, 170] })
    expect(result.automatic).toEqual({ read: 'AUTO', y: [0, 38] })
    expect(result.rejected).toBe(true)
    expect(current.state.doc.nodes[result.id].layout?.alignContent).toBe('space-between')
    expect(current.state.doc.schemaVersion).toBe(38)
    current.undo()
    expect(current.state.doc.schemaVersion).toBe(2)
    expect(Object.keys(current.state.doc.nodes)).toHaveLength(0)
    run.close()
  })

  it('#3779 rejects counterAxisAlignContent on a non-wrapped frame without a document edit', async () => {
    const { document, frame } = layoutDocument({ wrap: false })
    document.schemaVersion = 2
    delete frame.layout!.alignContent
    const current = makeEditor(document)
    const before = current.authoredDocument
    const version = current.state.version
    await expect(openPlugin(current, bundle('Rejected counter content', `
      figma.getNodeById('${frame.id}').counterAxisAlignContent = 'SPACE_BETWEEN'
    `))).rejects.toThrow(/counterAxisAlignContent/)
    expect(current.authoredDocument).toBe(before)
    expect(current.state.version).toBe(version)
    expect(current.canUndo).toBe(false)
  })

  it('#3777 supports NO_WRAP and NONE, persists null spacing linkage through FD, and keeps undo atomic', async () => {
    const current = makeEditor()
    const schema = current.state.doc.schemaVersion
    const first = await openPlugin(current, bundle('Linked counter spacing', `
      const frame = figma.createFrame()
      frame.name = 'Linked spacing'
      frame.layoutMode = 'HORIZONTAL'
      frame.layoutWrap = 'WRAP'
      frame.itemSpacing = 6
      frame.counterAxisSpacing = 14
      frame.counterAxisSpacing = null
      const linked = frame.counterAxisSpacing
      frame.itemSpacing = 22
      const synchronized = frame.counterAxisSpacing
      frame.layoutWrap = 'NO_WRAP'
      const official = frame.layoutWrap
      frame.layoutWrap = 'NONE'
      const legacy = frame.layoutWrap
      frame.layoutWrap = 'WRAP'
      figma.closePlugin(JSON.stringify({ id: frame.id, linked, synchronized, official, legacy }))
    `))
    const created = JSON.parse(first.closeMessage!)
    expect(created).toMatchObject({ linked: null, synchronized: null, official: 'NO_WRAP', legacy: 'NO_WRAP' })
    expect(current.state.doc.nodes[created.id].layout).toMatchObject({ gap: 22, lineGap: 22, wrap: true })
    expect(current.state.doc.schemaVersion).toBe(schema)
    const beforeSecond = current.authoredDocument

    const reopened = makeEditor(decodeDocumentBinary(encodeDocumentBinary(current.authoredDocument)) as DesignDocument)
    const second = await openPlugin(reopened, bundle('Explicit counter spacing', `
      const frame = figma.getNodeById('${created.id}')
      const inherited = frame.counterAxisSpacing
      frame.itemSpacing = 32
      const synchronized = frame.counterAxisSpacing
      frame.counterAxisSpacing = 32
      frame.itemSpacing = 40
      figma.closePlugin(JSON.stringify({ inherited, synchronized, explicit: frame.counterAxisSpacing }))
    `))
    expect(JSON.parse(second.closeMessage!)).toEqual({ inherited: null, synchronized: null, explicit: 32 })
    expect(reopened.state.doc.nodes[created.id].layout).toMatchObject({ gap: 40, lineGap: 32 })
    reopened.undo()
    expect(reopened.authoredDocument).toEqual(beforeSecond)
    current.undo()
    expect(Object.keys(current.state.doc.nodes)).toHaveLength(0)
    first.close()
    second.close()
  })

  it('#3775 accepts finite negative itemSpacing within the document bounds and rejects wider values atomically', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, bundle('Negative spacing', `
      const frame = figma.createFrame()
      frame.name = 'Negative spacing'
      frame.layoutMode = 'HORIZONTAL'
      frame.itemSpacing = -100000
      const lower = frame.itemSpacing
      frame.itemSpacing = 100000
      const upper = frame.itemSpacing
      frame.itemSpacing = -12
      const rejected = []
      for (const value of [-100001, 100001, Infinity, -Infinity, NaN]) {
        try { frame.itemSpacing = value } catch (error) { rejected.push(String(error)) }
      }
      figma.closePlugin(JSON.stringify({ id: frame.id, lower, upper, spacing: frame.itemSpacing, rejected: rejected.length }))
    `))
    const result = JSON.parse(run.closeMessage!)
    expect(result).toMatchObject({ lower: -100000, upper: 100000, spacing: -12, rejected: 5 })
    expect(current.state.doc.nodes[result.id].layout?.gap).toBe(-12)
    current.undo()
    expect(Object.keys(current.state.doc.nodes)).toHaveLength(0)
    run.close()

    const { document, frame } = layoutDocument({ gap: 8, wrap: false })
    document.schemaVersion = 2
    const atomic = makeEditor(document)
    const before = atomic.authoredDocument
    const version = atomic.state.version
    await expect(openPlugin(atomic, bundle('Atomic spacing failure', `
      const frame = figma.getNodeById('${frame.id}')
      frame.itemSpacing = 24
      frame.itemSpacing = -100001
    `))).rejects.toMatchObject({ code: 'invalid_value' })
    expect(atomic.authoredDocument).toBe(before)
    expect(atomic.state.version).toBe(version)
    expect(atomic.canUndo).toBe(false)
  })

  it('cold-reads official alignment and wrapped content from FD without mutating it', async () => {
    const { document, frame } = layoutDocument({ justify: 'space-around', wrap: true, alignContent: 'space-between' })
    const reopened = decodeDocumentBinary(encodeDocumentBinary(document)) as DesignDocument
    const current = makeEditor(reopened)
    const before = current.authoredDocument
    const version = current.state.version
    const run = await openPlugin(current, bundle('FD cold layout', `
      const frame = figma.getNodeById('${frame.id}')
      figma.closePlugin(JSON.stringify({
        primary: frame.primaryAxisAlignItems,
        counter: frame.counterAxisAlignContent,
        wrap: frame.layoutWrap,
      }))
    `))
    expect(JSON.parse(run.closeMessage!)).toEqual({ primary: 'SPACE_AROUND', counter: 'SPACE_BETWEEN', wrap: 'WRAP' })
    expect(current.authoredDocument).toBe(before)
    expect(current.state.version).toBe(version)
    run.close()
  })

  it('cold-reads NO_WRAP and CENTER from a real FIG through the offline host', async () => {
    const source = readFileSync(new URL('../../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/stacks_wrap.fig', import.meta.url))
    const { document } = importFig(new Uint8Array(source))
    const vertical = Object.values(document.nodes).find(item => item.name === 'Vertical top left')!
    const centered = Object.values(document.nodes).find(item => item.name === 'Horizontal wrap middle center')!
    const current = makeEditor(document)
    const before = current.authoredDocument
    const run = await openPlugin(current, bundle('FIG cold layout', `
      const vertical = figma.getNodeById('${vertical.id}')
      const centered = figma.getNodeById('${centered.id}')
      figma.closePlugin(JSON.stringify({ wrap: vertical.layoutWrap, primary: centered.primaryAxisAlignItems }))
    `))
    expect(JSON.parse(run.closeMessage!)).toEqual({ wrap: 'NO_WRAP', primary: 'CENTER' })
    expect(current.authoredDocument).toBe(before)
    expect(current.canUndo).toBe(false)
    run.close()
  })

  it('cold-reads SPACE_AROUND and NO_WRAP from a real Sketch archive through the offline host', async () => {
    const source = readFileSync(new URL('../../../../../testing/fixtures/regression/sketch-explicit-clipped-group.sketch', import.meta.url))
    const files = unzipSync(source)
    const pagePath = 'pages/1d9ac055-2c28-4335-9d29-92ecb61f427f.json'
    const page = JSON.parse(strFromU8(files[pagePath]))
    const layer = page.layers[0]
    layer.groupBehavior = 1
    layer.groupLayout = {
      _class: 'MSImmutableFlexGroupLayout', flexDirection: 0, justifyContent: 4, alignItems: 0,
      allGuttersGap: 9, crossAxisGutterGap: 9, wrappingEnabled: false,
    }
    files[pagePath] = strToU8(JSON.stringify(page))
    const { document } = parseDocumentJson(import_sketch_json(zipSync(files))) as { document: DesignDocument }
    const frame = Object.values(document.nodes).find(item => item.layout?.justify === 'space-around')!
    const current = makeEditor(document)
    const before = current.authoredDocument
    const run = await openPlugin(current, bundle('Sketch cold layout', `
      const frame = figma.getNodeById('${frame.id}')
      figma.closePlugin(JSON.stringify({ primary: frame.primaryAxisAlignItems, wrap: frame.layoutWrap }))
    `))
    expect(JSON.parse(run.closeMessage!)).toEqual({ primary: 'SPACE_AROUND', wrap: 'NO_WRAP' })
    expect(current.authoredDocument).toBe(before)
    expect(current.canUndo).toBe(false)
    run.close()
  })
})
