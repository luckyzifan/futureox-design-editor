import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultLayoutGrid, node, paint, validateDocument, type DesignDocument } from '../../model'
import { createEditorDesignAutomation } from '../../automation'
import { openPlugin } from './index'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import type { PluginBundle } from './manifest'
import { gridStyleCreate, nodeGridStyleSet, pluginDataExtension } from './plugin-data'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor(doc = blank('Component utilities 5084 5085')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function bundleFor(
  main: string,
  packaging: 'zip' | 'directory' = 'zip',
  manifest?: Record<string, unknown>,
): Promise<PluginBundle> {
  const manifestText = JSON.stringify(manifest ?? {
    name: 'Component Utilities Compat',
    id: 'qa.component-utilities.5084-5085',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  })
  const entries: Record<string, string> = { 'manifest.json': manifestText, 'code.js': main }
  if (packaging === 'zip') {
    return pluginBundleFromZip(zipSync(Object.fromEntries(
      Object.entries(entries).map(([name, text]) => [name, strToU8(text)]),
    )))
  }
  const files: PluginFile[] = Object.entries(entries).map(([name, text]) => ({
    name, webkitRelativePath: name, size: text.length, text: async () => text,
  }))
  return pluginBundleFromFiles(files)
}

function reopen(editor: Editor): Editor {
  const bytes = encodeDocumentBinary(editor.authoredDocument)
  const doc = validateDocument(decodeDocumentBinary(bytes)) as DesignDocument
  const revived = new Editor(doc)
  editors.push(revived)
  return revived
}

describe('#5084 FrameNode / ComponentNode layoutGrids assignment', () => {
  it.each(['zip', 'directory'] as const)('copies empty and populated grids (finite, Auto, uniform, opacity, order) across frames and components (%s)', async packaging => {
    const current = makeEditor()
    const posted: unknown[] = []
    const run = await openPlugin(current, await bundleFor(`
      const emptySrc = figma.createFrame()
      emptySrc.name = 'Empty Source'
      const emptyDst = figma.createComponent()
      emptyDst.name = 'Empty Dest'
      emptyDst.layoutGrids = emptySrc.layoutGrids

      const src = figma.createFrame()
      src.name = 'Rich Grid Frame'
      src.resize(400, 300)
      src.layoutGrids = [
        { pattern: 'COLUMNS', alignment: 'STRETCH', count: 12, gutterSize: 16, offset: 24, visible: true, color: { r: 1, g: 0, b: 0, a: 0.25 } },
        { pattern: 'ROWS', alignment: 'MIN', count: Infinity, sectionSize: 32, gutterSize: 8, offset: 12, visible: false, color: { r: 0, g: 0.5, b: 1, a: 0.5 } },
        { pattern: 'GRID', sectionSize: 16, visible: true, color: { r: 0, g: 0, b: 0, a: 0 } },
      ]
      const comp = figma.createComponent()
      comp.name = 'Converted Component'
      comp.resize(400, 300)
      comp.layoutGrids = src.layoutGrids

      const convertedFrame = figma.createFrame()
      convertedFrame.name = 'Converted Frame'
      convertedFrame.resize(400, 300)
      convertedFrame.layoutGrids = comp.layoutGrids

      figma.ui.postMessage({
        emptyDstId: emptyDst.id,
        emptyCount: emptyDst.layoutGrids.length,
        compId: comp.id,
        frameId: convertedFrame.id,
        compGrids: comp.layoutGrids.map(g => ({ ...g, auto: g.count === Infinity })),
        frameGrids: convertedFrame.layoutGrids.map(g => ({ ...g, auto: g.count === Infinity })),
      })
      figma.closePlugin('done')
    `, packaging), { onPostMessage: msg => posted.push(msg) })
    const live = posted[0] as Record<string, any>
    run.close()

    expect(live.emptyCount).toBe(0)
    expect(live.compGrids).toHaveLength(3)
    expect(live.compGrids[0]).toMatchObject({ pattern: 'COLUMNS', alignment: 'STRETCH', count: 12, gutterSize: 16, offset: 24, visible: true, auto: false })
    expect(live.compGrids[0].color.a).toBeCloseTo(0.25, 4)
    expect(live.compGrids[1]).toMatchObject({ pattern: 'ROWS', alignment: 'MIN', sectionSize: 32, gutterSize: 8, offset: 12, visible: false, auto: true })
    expect(live.compGrids[1].color.a).toBeCloseTo(0.5, 4)
    expect(live.compGrids[2]).toMatchObject({ pattern: 'GRID', sectionSize: 16, visible: true, auto: false })
    expect(live.compGrids[2].color.a).toBeCloseTo(0, 4)
    expect(live.frameGrids).toEqual(live.compGrids)

    // Independent cold FD reopen preserves values, order, Auto counts, and opacity.
    const revived = reopen(current)
    const coldPosted: unknown[] = []
    const readBack = await openPlugin(revived, await bundleFor(`
      const comp = figma.getNodeById(${JSON.stringify(live.compId)})
      const frame = figma.getNodeById(${JSON.stringify(live.frameId)})
      const emptyDst = figma.getNodeById(${JSON.stringify(live.emptyDstId)})
      figma.ui.postMessage({
        emptyCount: emptyDst.layoutGrids.length,
        compGrids: comp.layoutGrids.map(g => ({ ...g, auto: g.count === Infinity })),
        frameGrids: frame.layoutGrids.map(g => ({ ...g, auto: g.count === Infinity })),
      })
      figma.closePlugin('done')
    `, packaging), { onPostMessage: msg => coldPosted.push(msg) })
    const cold = coldPosted[0] as Record<string, any>
    readBack.close()
    expect(cold.emptyCount).toBe(0)
    expect(cold.compGrids).toEqual(live.compGrids)
    expect(cold.frameGrids).toEqual(live.frameGrids)

    // Undo and redo cleanly remove and restore the grids and nodes.
    current.undo()
    expect(current.state.doc.nodes[live.compId]).toBeUndefined()
    current.redo()
    expect(current.state.doc.nodes[live.compId].layoutGrids).toHaveLength(3)
    expect(current.state.doc.nodes[live.compId].layoutGrids?.[1]).toMatchObject({ axis: 'row', count: 0, opacity: 0.5, visible: false })
  })

  it('detaches shared and legacy grid styles on local layoutGrids assignment without mutating the shared style', async () => {
    const doc = blank('Grid style detach')
    const legacyFrame = node('frame', 0, 0, 200, 150)
    legacyFrame.layoutGrid = { ...defaultLayoutGrid(), axis: 'uniform', count: 0, sectionSize: 8 }
    doc.schemaVersion = 12
    doc.nodes[legacyFrame.id] = legacyFrame
    doc.pages[0].children.push(legacyFrame.id)
    const store = {}
    gridStyleCreate(store, 'legacy-grid-1', { name: 'Legacy', layoutGrids: [{ pattern: 'GRID', sectionSize: 9 }] })
    nodeGridStyleSet(store, legacyFrame.id, 'legacy-grid-1')
    pluginDataExtension.execute(doc, { json: JSON.stringify(store) }, { pageId: doc.pages[0].id, selection: [], createdIds: [] })

    const current = makeEditor(doc)
    const run = await openPlugin(current, await bundleFor(`
      const style = figma.createGridStyle()
      style.name = 'Shared Columns'
      style.layoutGrids = [{ pattern: 'COLUMNS', alignment: 'STRETCH', count: 6, gutterSize: 12, offset: 16 }]
      const src = figma.createFrame()
      src.gridStyleId = style.id
      const dst = figma.createComponent()
      dst.gridStyleId = style.id
      dst.layoutGrids = [{ pattern: 'ROWS', alignment: 'MIN', count: Infinity, sectionSize: 20, gutterSize: 4, offset: 0 }]

      const copyOnly = figma.createFrame()
      copyOnly.layoutGrids = src.layoutGrids

      const legacy = figma.getNodeById(${JSON.stringify(legacyFrame.id)})
      legacy.layoutGrids = [{ pattern: 'GRID', sectionSize: 12 }]

      figma.closePlugin(JSON.stringify({
        styleId: style.id,
        styleCount: style.layoutGrids[0].count,
        srcStyleId: src.gridStyleId,
        srcCount: src.layoutGrids[0].count,
        dstStyleId: dst.gridStyleId,
        dstAuto: dst.layoutGrids[0].count === Infinity,
        copyStyleId: copyOnly.gridStyleId,
        copyCount: copyOnly.layoutGrids[0].count,
        legacyStyleId: legacy.gridStyleId,
        legacySize: legacy.layoutGrids[0].sectionSize,
      }))
    `))
    const out = JSON.parse(run.closeMessage!)
    run.close()

    expect(out).toMatchObject({
      styleCount: 6,
      srcStyleId: out.styleId,
      srcCount: 6,
      dstStyleId: '',
      dstAuto: true,
      copyStyleId: '',
      copyCount: 6,
      legacyStyleId: '',
      legacySize: 12,
    })
    expect(current.state.doc.nodes[legacyFrame.id].layoutGrid).toBeUndefined()
    expect(current.state.doc.nodes[legacyFrame.id].layoutGrids).toHaveLength(1)
    expect(current.state.doc.designSystem?.styles?.[out.styleId].value).toEqual([
      expect.objectContaining({ axis: 'column', count: 6 }),
    ])
  })

  it('rejects invalid grid values, non-frame kinds, locked frames, and read-only inspect mode without writes', async () => {
    const doc = blank('Grid validation')
    const frame = node('frame', 0, 0, 200, 120)
    const locked = node('frame', 240, 0, 200, 120)
    locked.locked = true
    const rect = node('rectangle', 0, 160, 80, 60)
    doc.nodes[frame.id] = frame
    doc.nodes[locked.id] = locked
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(frame.id, locked.id, rect.id)

    const current = makeEditor(doc)
    const posted: unknown[] = []
    const run = await openPlugin(current, await bundleFor(`
      const style = figma.createGridStyle()
      style.layoutGrids = [{ pattern: 'COLUMNS', alignment: 'STRETCH', count: 4, gutterSize: 8, offset: 8 }]
      const f = figma.getNodeById(${JSON.stringify(frame.id)})
      f.gridStyleId = style.id
      const r = figma.getNodeById(${JSON.stringify(rect.id)})
      const l = figma.getNodeById(${JSON.stringify(locked.id)})
      const errors = {}
      const cases = {
        notArray: () => { f.layoutGrids = null },
        tooMany: () => { f.layoutGrids = Array.from({ length: 17 }, () => ({ pattern: 'GRID', sectionSize: 8 })) },
        missingPattern: () => { f.layoutGrids = [{}] },
        badPattern: () => { f.layoutGrids = [{ pattern: 'HEX' }] },
        negCount: () => { f.layoutGrids = [{ pattern: 'COLUMNS', count: -1 }] },
        fracCount: () => { f.layoutGrids = [{ pattern: 'COLUMNS', count: 2.5 }] },
        uniformAuto: () => { f.layoutGrids = [{ pattern: 'GRID', sectionSize: 10, count: Infinity }] },
        badAlpha: () => { f.layoutGrids = [{ pattern: 'GRID', sectionSize: 10, color: { r: 1, g: 0, b: 0, a: 2 } }] },
        nonFrame: () => { r.layoutGrids = [] },
        lockedFrame: () => { l.layoutGrids = [{ pattern: 'GRID', sectionSize: 10 }] },
      }
      for (const [k, fn] of Object.entries(cases)) {
        try { fn(); errors[k] = 'allowed' } catch (e) { errors[k] = String(e && e.message || e) }
      }
      figma.ui.postMessage({
        errors,
        preservedStyleId: f.gridStyleId,
        preservedGrids: f.layoutGrids,
      })
      figma.closePlugin('done')
    `), { onPostMessage: msg => posted.push(msg) })
    const out = posted[0] as Record<string, any>
    run.close()

    for (const [key, msg] of Object.entries(out.errors as Record<string, string>)) {
      expect(msg, key).not.toBe('allowed')
    }
    expect(out.errors.nonFrame).toContain('invalid_kind')
    expect(out.errors.lockedFrame).toContain('locked_node')
    // Failed writes must not detach the existing bound grid style.
    expect(out.preservedStyleId).toBeTruthy()
    expect(out.preservedGrids[0].count).toBe(4)

    // Read-only inspect mode fails closed without changing bytes, version, or undo stack.
    const inspectDoc = blank('Inspect grid')
    const inspectFrame = node('frame', 0, 0, 120, 120)
    inspectDoc.nodes[inspectFrame.id] = inspectFrame
    inspectDoc.pages[0].children.push(inspectFrame.id)
    const roEditor = makeEditor(inspectDoc)
    const before = encodeDocumentBinary(roEditor.authoredDocument)
    const version = roEditor.state.version
    const roRun = await openPlugin(roEditor, await bundleFor(`
      let result = 'allowed'
      try { figma.getNodeById(${JSON.stringify(inspectFrame.id)}).layoutGrids = [] }
      catch (e) { result = String(e && e.message || e) }
      figma.closePlugin(result)
    `, 'zip', {
      name: 'Dev grid probe',
      id: 'qa.dev.grid',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['dev'],
      capabilities: ['inspect'],
      networkAccess: { allowedDomains: ['none'] },
    }), { mode: 'inspect' })
    expect(roRun.closeMessage).toContain('permission_denied')
    roRun.close()
    expect(encodeDocumentBinary(roEditor.authoredDocument)).toEqual(before)
    expect(roEditor.state.version).toBe(version)
    expect(roEditor.canUndo).toBe(false)
  })
})

describe('#5085 Independent clone of resolved instance children', () => {
  it.each(['zip', 'directory'] as const)('copies instance children into an independent frame while preserving instance, master, overrides, undo/redo and FD reopen (%s)', async packaging => {
    const current = makeEditor()
    const setup = await openPlugin(current, await bundleFor(`
      const comp = figma.createComponent()
      comp.name = 'Card'
      comp.resize(180, 120)
      comp.x = 20
      comp.y = 30
      comp.layoutGrids = [{ pattern: 'GRID', sectionSize: 8 }]

      const bg = figma.createRectangle()
      bg.name = 'Bg'
      bg.x = 12
      bg.y = 16
      bg.resize(156, 88)
      bg.fills = [{ type: 'SOLID', color: { r: 0.8, g: 0.1, b: 0.1 } }]
      comp.appendChild(bg)

      const inst = comp.createInstance()
      inst.name = 'Card Instance'
      inst.x = 300
      inst.y = 140
      const instBg = inst.children[0]
      instBg.name = 'Overridden Bg'
      instBg.fills = [{ type: 'SOLID', color: { r: 0.1, g: 0.6, b: 0.2 } }]

      figma.currentPage.selection = [inst]
      figma.closePlugin(JSON.stringify({ compId: comp.id, instId: inst.id, instBgId: instBg.id }))
    `, packaging))
    const ids = JSON.parse(setup.closeMessage!)
    setup.close()

    const convertPosted: unknown[] = []
    const convert = await openPlugin(current, await bundleFor(`
      const source = figma.currentPage.selection[0]
      const standalone = source.children[0].clone()
      const standaloneParent = standalone.parent.id

      const frame = figma.createFrame()
      frame.name = source.name
      frame.resizeWithoutConstraints(source.width, source.height)
      frame.x = source.absoluteTransform[0][2]
      frame.y = source.absoluteTransform[1][2]
      for (const child of source.children) {
        frame.appendChild(child.clone())
      }
      frame.layoutGrids = source.layoutGrids

      figma.ui.postMessage({
        pageId: figma.currentPage.id,
        standaloneId: standalone.id,
        standaloneParent,
        frameId: frame.id,
        frameChildId: frame.children[0].id,
        frameChild: {
          name: frame.children[0].name,
          type: frame.children[0].type,
          x: frame.children[0].x,
          y: frame.children[0].y,
          width: frame.children[0].width,
          height: frame.children[0].height,
          fills: frame.children[0].fills,
        },
        frameGrids: frame.layoutGrids,
        sourceStillInstance: source.type === 'INSTANCE',
        sourceMainId: source.mainComponent && source.mainComponent.id,
        sourceChildCount: source.children.length,
        sourceChildName: source.children[0].name,
      })
      figma.closePlugin('done')
    `, packaging), { onPostMessage: msg => convertPosted.push(msg) })
    const out = convertPosted[0] as Record<string, any>
    convert.close()

    expect(out.standaloneParent).toBe(out.pageId)
    expect(out.frameChild).toMatchObject({
      name: 'Overridden Bg',
      type: 'RECTANGLE',
      x: 12,
      y: 16,
      width: 156,
      height: 88,
    })
    expect(out.frameChild.fills[0].color.g).toBeCloseTo(0.6, 2)
    expect(out.frameGrids).toHaveLength(1)
    expect(out.sourceStillInstance).toBe(true)
    expect(out.sourceMainId).toBe(ids.compId)
    expect(out.sourceChildCount).toBe(1)
    expect(out.sourceChildName).toBe('Overridden Bg')

    // Destination nodes are fully independent (no instanceOrigin) and source instance/master stay intact.
    const doc = current.state.doc
    expect(doc.nodes[out.standaloneId].instanceOrigin).toBeUndefined()
    expect(doc.nodes[out.frameChildId].instanceOrigin).toBeUndefined()
    expect(doc.nodes[out.frameChildId].fills[0]).toMatchObject({ kind: 'solid' })
    expect(doc.nodes[ids.instId].instance?.componentId).toBe(ids.compId)
    expect(doc.nodes[ids.instBgId].instanceOrigin?.owner).toBe(ids.instId)
    expect(doc.nodes[ids.compId].component).toBeTruthy()
    expect(doc.nodes[doc.nodes[ids.compId].children[0]].name).toBe('Bg')

    // Cold FD binary round-trip preserves independent frame copy, source instance overrides, and master.
    const revived = reopen(current)
    expect(revived.state.doc.nodes[out.frameId].children).toEqual([out.frameChildId])
    expect(revived.state.doc.nodes[out.frameChildId].instanceOrigin).toBeUndefined()
    expect(revived.state.doc.nodes[out.frameChildId].name).toBe('Overridden Bg')
    expect(revived.state.doc.nodes[ids.instId].instance?.componentId).toBe(ids.compId)
    expect(revived.state.doc.nodes[ids.instBgId].name).toBe('Overridden Bg')

    // Undo and redo cleanly restore state without damaging the source instance.
    current.undo()
    expect(current.state.doc.nodes[out.frameId]).toBeUndefined()
    expect(current.state.doc.nodes[out.standaloneId]).toBeUndefined()
    expect(current.state.doc.nodes[ids.instId].instance?.componentId).toBe(ids.compId)
    expect(current.state.doc.nodes[ids.instBgId].name).toBe('Overridden Bg')
    current.redo()
    expect(current.state.doc.nodes[out.frameId].children).toEqual([out.frameChildId])
    expect(current.state.doc.nodes[out.frameChildId].name).toBe('Overridden Bg')
  })

  it('preserves nested live instances with migrated overrides and keeps structural edit guards fail-closed', async () => {
    const current = makeEditor()
    const setup = await openPlugin(current, await bundleFor(`
      const badge = figma.createComponent()
      badge.name = 'Badge'
      badge.resize(40, 20)
      const dot = figma.createRectangle()
      dot.name = 'Dot'
      dot.resize(10, 10)
      dot.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]
      badge.appendChild(dot)

      const outer = figma.createComponent()
      outer.name = 'Card'
      outer.resize(120, 80)
      const nested = badge.createInstance()
      nested.name = 'Nested Badge'
      nested.x = 8
      nested.y = 8
      outer.appendChild(nested)

      const inst = outer.createInstance()
      inst.x = 200
      inst.y = 100
      const instNested = inst.children[0]
      instNested.children[0].fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1 } }]

      figma.closePlugin(JSON.stringify({
        badgeId: badge.id,
        instId: inst.id,
        instNestedId: instNested.id,
        instDotId: instNested.children[0].id,
      }))
    `))
    const ids = JSON.parse(setup.closeMessage!)
    setup.close()

    const nestedPosted: unknown[] = []
    const run = await openPlugin(current, await bundleFor(`
      const nested = figma.getNodeById(${JSON.stringify(ids.instNestedId)})
      const dot = figma.getNodeById(${JSON.stringify(ids.instDotId)})

      const nestedClone = nested.clone()
      const dotClone = dot.clone()

      figma.ui.postMessage({
        nestedCloneId: nestedClone.id,
        nestedCloneType: nestedClone.type,
        nestedCloneMain: nestedClone.mainComponent && nestedClone.mainComponent.id,
        nestedCloneDotColor: nestedClone.children[0].fills[0].color,
        dotCloneId: dotClone.id,
        dotCloneType: dotClone.type,
        dotCloneColor: dotClone.fills[0].color,
      })
      figma.closePlugin('done')
    `), { onPostMessage: msg => nestedPosted.push(msg) })
    const out = nestedPosted[0] as Record<string, any>
    run.close()

    expect(out.nestedCloneType).toBe('INSTANCE')
    expect(out.nestedCloneMain).toBe(ids.badgeId)
    expect(out.nestedCloneDotColor.b).toBeCloseTo(1, 2)
    expect(out.dotCloneType).toBe('RECTANGLE')
    expect(out.dotCloneColor.b).toBeCloseTo(1, 2)

    // Structural edit guards on instance internals remain strictly fail-closed.
    await expect(openPlugin(current, await bundleFor(`
      const inst = figma.getNodeById(${JSON.stringify(ids.instId)})
      const extra = figma.createRectangle()
      inst.appendChild(extra)
      figma.closePlugin('allowed')
    `))).rejects.toThrow(/Detach the instance/)
    await expect(openPlugin(current, await bundleFor(`
      figma.getNodeById(${JSON.stringify(ids.instNestedId)}).remove()
      figma.closePlugin('allowed')
    `))).rejects.toThrow(/Detach the instance/)

    // Underlying automation node.duplicate guard on instance descendants stays fail-closed.
    const api = createEditorDesignAutomation(current)
    const dupRes = api.execute({
      method: 'node.duplicate',
      documentId: current.state.doc.id,
      expectedRevision: current.state.version,
      session: current.sessionGeneration,
      params: { ids: [ids.instNestedId] },
    })
    expect(dupRes.ok).toBe(false)
    if (!dupRes.ok) expect(dupRes.error.code).toBe('instance_structure')

    // Cold FD binary reopen validates cleanly.
    const revived = reopen(current)
    expect(revived.state.doc.nodes[out.nestedCloneId].instance?.componentId).toBe(ids.badgeId)
    expect(revived.state.doc.nodes[out.nestedCloneId].instanceOrigin).toBeUndefined()
    expect(revived.state.doc.nodes[out.dotCloneId].instanceOrigin).toBeUndefined()
  })

  it('keeps inspect mode fail-closed when cloning an instance child', async () => {
    const current = makeEditor()
    const setup = await openPlugin(current, await bundleFor(`
      const comp = figma.createComponent()
      const rect = figma.createRectangle()
      comp.appendChild(rect)
      const inst = comp.createInstance()
      figma.closePlugin(JSON.stringify({ childId: inst.children[0].id }))
    `))
    const { childId } = JSON.parse(setup.closeMessage!)
    setup.close()

    const before = encodeDocumentBinary(current.authoredDocument)
    const version = current.state.version
    const roRun = await openPlugin(current, await bundleFor(`
      let result = 'allowed'
      try { figma.getNodeById(${JSON.stringify(childId)}).clone() }
      catch (e) { result = String(e && e.message || e) }
      figma.closePlugin(result)
    `, 'zip', {
      name: 'Dev instance clone probe',
      id: 'qa.dev.instance-clone',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['dev'],
      capabilities: ['inspect'],
      networkAccess: { allowedDomains: ['none'] },
    }), { mode: 'inspect' })
    expect(roRun.closeMessage).toContain('permission_denied')
    roRun.close()
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
    expect(current.state.version).toBe(version)
  })
})
