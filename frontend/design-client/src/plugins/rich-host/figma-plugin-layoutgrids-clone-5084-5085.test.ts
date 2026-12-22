import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { createEditorDesignAutomation } from '../../automation'
import { blank, defaultLayoutGrid, node, paint, validateDocument, type DesignDocument, type Kind } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin } from './index'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import type { PluginBundle } from './manifest'
import { PLUGIN_MAX_LAYOUT_GRIDS } from './layout-grids'
import { gridStyleCreate, nodeGridStyleSet, pluginDataExtension } from './plugin-data'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc = blank('Plugin 5084/5085')) {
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
    id: 'qa.compat.5084.5085',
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
    name,
    webkitRelativePath: name,
    size: text.length,
    text: async () => text,
  }))
  return pluginBundleFromFiles(files)
}

function reopenEditor(editor: Editor): Editor {
  const decoded = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
  return makeEditor(decoded)
}

async function runAndParse<T>(editor: Editor, code: string, packaging: 'zip' | 'directory' = 'zip'): Promise<T> {
  const wrapped = code.replace(/figma\.closePlugin\(JSON\.stringify\(([\s\S]*?)\)\)\s*$/m, 'figma.ui.postMessage($1); figma.closePlugin("done")')
  const bundle = await bundleFor(wrapped, packaging)
  const posted: unknown[] = []
  const run = await openPlugin(editor, bundle, { onPostMessage: message => posted.push(message) })
  try {
    expect(run.closeMessage).toBe('done')
    expect(posted).toHaveLength(1)
    return posted[0] as T
  } finally {
    run.close()
  }
}

const COMPONENT_UTILITIES_HELPERS = `
  const OFFSET = 50
  function insertBeforeNode(node, referenceNode) {
    const parent = referenceNode.parent
    parent.insertChild(parent.children.indexOf(referenceNode), node)
  }
  function copyAttributes(sourceNode, destinationNode) {
    const attributes = [
      'clipsContent', 'cornerRadius', 'blendMode', 'effects', 'effectStyleId',
      'exportSettings', 'fills', 'fillStyleId', 'gridStyleId', 'layoutGrids',
      'opacity', 'strokes', 'strokeStyleId',
    ]
    for (const attribute of attributes) {
      const value = sourceNode[attribute]
      if (typeof value !== 'undefined' && attribute !== 'exportSettings') {
        destinationNode[attribute] = value
      }
    }
  }
  function createComponentFromFrame(source) {
    const component = figma.createComponent()
    component.name = source.name
    component.resizeWithoutConstraints(source.width, source.height)
    component.x = source.absoluteTransform[0][2]
    component.y = source.absoluteTransform[1][2]
    component.fills = []
    for (const child of source.children) {
      if ('clone' in child) component.appendChild(child.clone())
    }
    copyAttributes(source, component)
    insertBeforeNode(component, source)
    const instance = component.createInstance()
    instance.x = source.x
    instance.y = source.y
    insertBeforeNode(instance, source)
    source.remove()
    component.x += OFFSET
    component.y += OFFSET
    figma.currentPage.selection = [component]
    return { component, instance }
  }
  function convertComponentOrInstanceToFrame(source) {
    const frame = figma.createFrame()
    frame.name = source.name
    frame.resizeWithoutConstraints(source.width, source.height)
    frame.x = source.x
    frame.y = source.y
    frame.fills = []
    for (const child of source.children) {
      if ('clone' in child) frame.appendChild(child.clone())
    }
    copyAttributes(source, frame)
    insertBeforeNode(frame, source)
    return frame
  }
`

describe('#5084: Frame/Component/Instance layoutGrids setter', () => {
  it('supports minimal reproduction dst.layoutGrids = src.layoutGrids for empty and populated grids with undo/redo and FD reopen', async () => {
    const current = makeEditor()
    const emptyRes = await runAndParse<{
      srcId: string
      dstId: string
      dstGrids: unknown[]
      srcHas: boolean
      dstHas: boolean
    }>(current, `
      const src = figma.createFrame()
      const dst = figma.createComponent()
      dst.layoutGrids = src.layoutGrids
      figma.closePlugin(JSON.stringify({
        srcId: src.id,
        dstId: dst.id,
        dstGrids: dst.layoutGrids,
        srcHas: 'layoutGrids' in src,
        dstHas: 'layoutGrids' in dst,
      }))
    `)
    expect(emptyRes.srcHas).toBe(true)
    expect(emptyRes.dstHas).toBe(true)
    expect(emptyRes.dstGrids).toEqual([])
    expect(current.authoredDocument.nodes[emptyRes.dstId].layoutGrids).toBeUndefined()

    const populatedRes = await runAndParse<{
      srcId: string
      dstId: string
      copied: Array<Record<string, unknown>>
      mutatedCheck: number
    }>(current, `
      const src = figma.getNodeById(${JSON.stringify(emptyRes.srcId)})
      const dst = figma.getNodeById(${JSON.stringify(emptyRes.dstId)})
      src.layoutGrids = [
        { pattern: 'GRID', sectionSize: 8, visible: false, color: { r: 0, g: 0.5, b: 1, a: 0.25 } },
        { pattern: 'COLUMNS', alignment: 'STRETCH', count: 12, gutterSize: 16, offset: 24, visible: true, color: { r: 1, g: 0, b: 0, a: 0.15 } },
        { pattern: 'ROWS', alignment: 'MIN', count: Infinity, sectionSize: 32, gutterSize: 12, offset: 8, visible: true, color: { r: 0, g: 1, b: 0, a: 0.4 } },
        { pattern: 'COLUMNS', alignment: 'CENTER', count: 6, sectionSize: 48, gutterSize: 20, offset: 0, visible: true, color: { r: 0.2, g: 0.4, b: 0.6, a: 0 } },
        { pattern: 'ROWS', alignment: 'MAX', count: Infinity, sectionSize: 20, gutterSize: 4, offset: 10, visible: false, color: { r: 1, g: 1, b: 0 } },
      ]
      dst.layoutGrids = src.layoutGrids
      const snapshot = dst.layoutGrids
      snapshot[0].sectionSize = 999
      const fresh = dst.layoutGrids
      figma.closePlugin(JSON.stringify({
        srcId: src.id,
        dstId: dst.id,
        copied: fresh.map(g => ({
          pattern: g.pattern,
          alignment: g.alignment,
          count: g.count === Infinity ? 'AUTO' : g.count,
          sectionSize: g.sectionSize,
          gutterSize: g.gutterSize,
          offset: g.offset,
          visible: g.visible,
          alpha: g.color.a,
        })),
        mutatedCheck: fresh[0].sectionSize,
      }))
    `)

    expect(populatedRes.mutatedCheck).toBe(8)
    expect(populatedRes.copied).toEqual([
      { pattern: 'GRID', alignment: 'STRETCH', count: 0, sectionSize: 8, gutterSize: 0, offset: 0, visible: false, alpha: 0.25 },
      { pattern: 'COLUMNS', alignment: 'STRETCH', count: 12, sectionSize: 10, gutterSize: 16, offset: 24, visible: true, alpha: 0.15 },
      { pattern: 'ROWS', alignment: 'MIN', count: 'AUTO', sectionSize: 32, gutterSize: 12, offset: 8, visible: true, alpha: 0.4 },
      { pattern: 'COLUMNS', alignment: 'CENTER', count: 6, sectionSize: 48, gutterSize: 20, offset: 0, visible: true, alpha: 0 },
      { pattern: 'ROWS', alignment: 'MAX', count: 'AUTO', sectionSize: 20, gutterSize: 4, offset: 10, visible: false, alpha: 0.1 },
    ])
    expect(current.authoredDocument.schemaVersion).toBeGreaterThanOrEqual(12)
    expect(current.authoredDocument.nodes[populatedRes.dstId].layoutGrids).toHaveLength(5)

    // Cold FD binary reopen preserves all values, order, finite and Auto counts, and opacity.
    const reopened = reopenEditor(current)
    const afterReopen = await runAndParse<{ copied: Array<Record<string, unknown>> }>(reopened, `
      const dst = figma.getNodeById(${JSON.stringify(emptyRes.dstId)})
      figma.closePlugin(JSON.stringify({
        copied: dst.layoutGrids.map(g => ({
          pattern: g.pattern,
          alignment: g.alignment,
          count: g.count === Infinity ? 'AUTO' : g.count,
          sectionSize: g.sectionSize,
          gutterSize: g.gutterSize,
          offset: g.offset,
          visible: g.visible,
          alpha: g.color.a,
        })),
      }))
    `)
    expect(afterReopen.copied).toEqual(populatedRes.copied)

    // Undo clears populated grids back to empty; redo restores them identically.
    expect(current.undo()).toMatchObject({ status: 'committed' })
    expect(current.authoredDocument.nodes[emptyRes.dstId].layoutGrids).toBeUndefined()
    expect(current.redo()).toMatchObject({ status: 'committed' })
    expect(current.authoredDocument.nodes[emptyRes.dstId].layoutGrids).toHaveLength(5)
    expect(current.authoredDocument.nodes[emptyRes.dstId].layoutGrids?.[2]).toMatchObject({
      axis: 'row',
      count: 0,
      alignment: 'start',
      sectionSize: 32,
      gutter: 12,
      margin: 8,
      opacity: 0.4,
    })
  })

  it('detaches shared styleRefs.layoutGrids and legacy grid bindings when explicit layoutGrids are assigned, without mutating the style', async () => {
    const current = makeEditor()
    const setup = await runAndParse<{
      frameId: string
      legacyFrameId: string
      peerLegacyId: string
      styleId: string
      fillStyleId: string
    }>(current, `
      const fillStyle = figma.createPaintStyle()
      fillStyle.name = 'Card Fill'
      fillStyle.paints = [{ type: 'SOLID', color: { r: 0.9, g: 0.9, b: 0.9 } }]
      const gridStyle = figma.createGridStyle()
      gridStyle.name = '12-Col'
      gridStyle.layoutGrids = [{ pattern: 'COLUMNS', alignment: 'STRETCH', count: 12, gutterSize: 16, offset: 24, visible: true }]
      const frame = figma.createFrame()
      frame.fillStyleId = fillStyle.id
      frame.gridStyleId = gridStyle.id
      const legacyFrame = figma.createFrame()
      const peerLegacy = figma.createFrame()
      figma.closePlugin(JSON.stringify({
        frameId: frame.id,
        legacyFrameId: legacyFrame.id,
        peerLegacyId: peerLegacy.id,
        styleId: gridStyle.id,
        fillStyleId: fillStyle.id,
      }))
    `)

    // Seed a legacy plugin-data grid binding on legacyFrame and peerLegacy.
    const doc = structuredClone(current.authoredDocument)
    const legacyId = 'plugin-grid:legacy-10px'
    const store = {}
    gridStyleCreate(store, legacyId, { name: 'Legacy 10px', layoutGrids: [{ pattern: 'GRID', sectionSize: 10 }] })
    nodeGridStyleSet(store, setup.legacyFrameId, legacyId)
    nodeGridStyleSet(store, setup.peerLegacyId, legacyId)
    pluginDataExtension.execute(doc, { json: JSON.stringify(store) }, { pageId: doc.pages[0].id, selection: [], createdIds: [] })
    const legacyEditor = makeEditor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc))))

    // Also verify clearing a legacy single node.layoutGrid field.
    const withSingle = structuredClone(legacyEditor.authoredDocument)
    withSingle.schemaVersion = Math.max(withSingle.schemaVersion, 12) as DesignDocument['schemaVersion']
    const singleFrame = node('frame', 0, 0, 100, 100)
    singleFrame.layoutGrid = defaultLayoutGrid()
    withSingle.nodes[singleFrame.id] = singleFrame
    withSingle.pages[0].children.push(singleFrame.id)
    const editor = makeEditor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(withSingle))))

    const result = await runAndParse<{
      frameGridStyleId: string
      frameFillStyleId: string
      frameGrids: Array<{ pattern: string; sectionSize: number }>
      styleCount: number
      legacyGridStyleId: string
      legacySize: number
      peerGridStyleId: string
      peerSize: number
      clearedSingle: number
    }>(editor, `
      const frame = figma.getNodeById(${JSON.stringify(setup.frameId)})
      const style = figma.getStyleById(${JSON.stringify(setup.styleId)})
      frame.layoutGrids = [{ pattern: 'GRID', sectionSize: 16, visible: true, color: { r: 0, g: 0, b: 1, a: 0.3 } }]
      // Mutating the style after detachment must not overwrite frame.layoutGrids.
      style.layoutGrids = [{ pattern: 'COLUMNS', alignment: 'STRETCH', count: 4, gutterSize: 8, offset: 8, visible: true }]

      const legacy = figma.getNodeById(${JSON.stringify(setup.legacyFrameId)})
      legacy.layoutGrids = [{ pattern: 'GRID', sectionSize: 24 }]
      const peer = figma.getNodeById(${JSON.stringify(setup.peerLegacyId)})

      const single = figma.getNodeById(${JSON.stringify(singleFrame.id)})
      single.layoutGrids = []

      figma.closePlugin(JSON.stringify({
        frameGridStyleId: frame.gridStyleId,
        frameFillStyleId: frame.fillStyleId,
        frameGrids: frame.layoutGrids.map(g => ({ pattern: g.pattern, sectionSize: g.sectionSize })),
        styleCount: style.layoutGrids[0].count,
        legacyGridStyleId: legacy.gridStyleId,
        legacySize: legacy.layoutGrids[0].sectionSize,
        peerGridStyleId: peer.gridStyleId,
        peerSize: peer.layoutGrids[0].sectionSize,
        clearedSingle: single.layoutGrids.length,
      }))
    `)

    expect(result).toEqual({
      frameGridStyleId: '',
      frameFillStyleId: setup.fillStyleId,
      frameGrids: [{ pattern: 'GRID', sectionSize: 16 }],
      styleCount: 4,
      legacyGridStyleId: '',
      legacySize: 24,
      peerGridStyleId: legacyId,
      peerSize: 10,
      clearedSingle: 0,
    })
    expect(editor.authoredDocument.nodes[setup.frameId].styleRefs).toEqual({ fills: setup.fillStyleId })
    expect(editor.authoredDocument.nodes[singleFrame.id].layoutGrid).toBeUndefined()
    expect(editor.authoredDocument.nodes[singleFrame.id].layoutGrids).toBeUndefined()

    const reopened = reopenEditor(editor)
    expect(reopened.authoredDocument.nodes[setup.frameId].styleRefs).toEqual({ fills: setup.fillStyleId })
    expect(reopened.authoredDocument.nodes[setup.frameId].layoutGrids).toHaveLength(1)
    expect(reopened.authoredDocument.nodes[setup.frameId].layoutGrids?.[0]).toMatchObject({
      axis: 'uniform',
      sectionSize: 16,
      opacity: 0.3,
    })
  })

  it('supports overriding and clearing layoutGrids on linked INSTANCE nodes without mutating their main COMPONENT', async () => {
    const current = makeEditor()
    const created = await runAndParse<{
      compId: string
      instId: string
      instInherited: number
      instOverridden: number
      compUnchanged: number
    }>(current, `
      const comp = figma.createComponent()
      comp.resize(200, 120)
      comp.layoutGrids = [{ pattern: 'COLUMNS', alignment: 'STRETCH', count: 8, gutterSize: 12, offset: 16, visible: true }]
      const inst = comp.createInstance()
      inst.x = 260
      const instInherited = inst.layoutGrids[0].count
      inst.layoutGrids = [{ pattern: 'ROWS', alignment: 'MIN', count: Infinity, sectionSize: 20, gutterSize: 8, offset: 4, visible: true }]
      figma.closePlugin(JSON.stringify({
        compId: comp.id,
        instId: inst.id,
        instInherited,
        instOverridden: inst.layoutGrids[0].count === Infinity ? 0 : inst.layoutGrids[0].count,
        compUnchanged: comp.layoutGrids[0].count,
      }))
    `)
    expect(created).toMatchObject({ instInherited: 8, instOverridden: 0, compUnchanged: 8 })

    // In a subsequent turn, explicitly clear the instance's layoutGrids to [] while master stays intact.
    const cleared = await runAndParse<{ instLen: number; compCount: number }>(current, `
      const comp = figma.getNodeById(${JSON.stringify(created.compId)})
      const inst = figma.getNodeById(${JSON.stringify(created.instId)})
      inst.layoutGrids = []
      figma.closePlugin(JSON.stringify({
        instLen: inst.layoutGrids.length,
        compCount: comp.layoutGrids[0].count,
      }))
    `)
    expect(cleared).toEqual({ instLen: 0, compCount: 8 })

    const reopened = reopenEditor(current)
    const reopenedView = await runAndParse<{ instLen: number; compCount: number }>(reopened, `
      const comp = figma.getNodeById(${JSON.stringify(created.compId)})
      const inst = figma.getNodeById(${JSON.stringify(created.instId)})
      figma.closePlugin(JSON.stringify({ instLen: inst.layoutGrids.length, compCount: comp.layoutGrids[0].count }))
    `)
    expect(reopenedView).toEqual({ instLen: 0, compCount: 8 })

    // Undo restores the instance override; redo clears it again.
    expect(current.undo()).toMatchObject({ status: 'committed' })
    expect(current.authoredDocument.nodes[created.instId].layoutGrids).toHaveLength(1)
    expect(current.redo()).toMatchObject({ status: 'committed' })
    expect(current.authoredDocument.nodes[created.instId].layoutGrids ?? []).toHaveLength(0)
  })

  it('rejects non-grid-capable nodes (including COMPONENT_SET), malformed grids, locked nodes, and read-only inspect/codegen modes without writes', async () => {
    const doc = blank('Grid guards')
    const styledFrame = node('frame', 0, 0, 200, 120)
    styledFrame.name = 'Valid Frame'
    styledFrame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', count: 6, gutter: 12, margin: 16, opacity: 0.25 }]
    const lockedFrame = node('frame', 240, 0, 120, 100)
    lockedFrame.locked = true
    const nonGridKinds: Kind[] = ['rectangle', 'ellipse', 'text', 'group', 'section', 'line', 'vector', 'polygon', 'star', 'slice']
    const nonGridIds: Record<string, string> = {}
    doc.schemaVersion = 12
    doc.nodes[styledFrame.id] = styledFrame
    doc.nodes[lockedFrame.id] = lockedFrame
    doc.pages[0].children.push(styledFrame.id, lockedFrame.id)
    for (const kind of nonGridKinds) {
      const item = node(kind, 0, 180, 40, 40)
      doc.nodes[item.id] = item
      doc.pages[0].children.push(item.id)
      nonGridIds[kind] = item.id
    }
    const current = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(current.authoredDocument)
    const beforeVersion = current.state.version

    const guardReport = await runAndParse<{
      nonGridResults: Record<string, { hasProp: boolean; readUndefined: boolean; emptyErr: string; populatedErr: string }>
      malformedErrors: string[]
      lockedErr: string
      preservedCount: number
    }>(current, `
      const nonGridIds = ${JSON.stringify(nonGridIds)}
      const nonGridResults = {}
      for (const [kind, id] of Object.entries(nonGridIds)) {
        const n = figma.getNodeById(id)
        let emptyErr = ''
        let populatedErr = ''
        try { n.layoutGrids = [] } catch (e) { emptyErr = String(e && e.message || e) }
        try { n.layoutGrids = [{ pattern: 'GRID', sectionSize: 10 }] } catch (e) { populatedErr = String(e && e.message || e) }
        nonGridResults[kind] = { hasProp: 'layoutGrids' in n, readUndefined: n.layoutGrids === undefined, emptyErr, populatedErr }
      }
      const frame = figma.getNodeById(${JSON.stringify(styledFrame.id)})
      const badPayloads = [
        null,
        'not-an-array',
        {},
        [null],
        [{}],
        [{ pattern: 'BOGUS', sectionSize: 10 }],
        [{ pattern: 'GRID', sectionSize: 0 }],
        [{ pattern: 'GRID', sectionSize: -4 }],
        [{ pattern: 'GRID', sectionSize: 10, count: Infinity }],
        [{ pattern: 'GRID', sectionSize: 10, count: 4 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', sectionSize: 20 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: null }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: -1 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: 65 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: 3.5 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: -Infinity }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: NaN }],
        [{ pattern: 'COLUMNS', alignment: 'INVALID', count: 4 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: 4, gutterSize: -1 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: 4, offset: -1 }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: 4, visible: 'yes' }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: 4, color: { r: 1.5, g: 0, b: 0, a: 0.1 } }],
        [{ pattern: 'COLUMNS', alignment: 'MIN', count: 4, color: { r: 0, g: 0, b: 0, a: -0.1 } }],
        [{ pattern: 'GRID', sectionSize: 10 }, { pattern: 'BOGUS' }],
        Array.from({ length: ${PLUGIN_MAX_LAYOUT_GRIDS + 1} }, () => ({ pattern: 'GRID', sectionSize: 10 })),
      ]
      const malformedErrors = badPayloads.map(payload => {
        try { frame.layoutGrids = payload; return '' } catch (e) { return String(e && e.message || e) }
      })
      const locked = figma.getNodeById(${JSON.stringify(lockedFrame.id)})
      let lockedErr = ''
      try { locked.layoutGrids = [{ pattern: 'GRID', sectionSize: 10 }] } catch (e) { lockedErr = String(e && e.message || e) }
      figma.closePlugin(JSON.stringify({
        nonGridResults,
        malformedErrors,
        lockedErr,
        preservedCount: frame.layoutGrids[0].count,
      }))
    `)

    for (const kind of nonGridKinds) {
      expect(guardReport.nonGridResults[kind].hasProp).toBe(false)
      expect(guardReport.nonGridResults[kind].readUndefined).toBe(true)
      expect(guardReport.nonGridResults[kind].emptyErr).toContain('invalid_kind')
      expect(guardReport.nonGridResults[kind].populatedErr).toContain('invalid_kind')
    }
    for (const err of guardReport.malformedErrors) {
      expect(err).toContain('invalid_value')
    }
    expect(guardReport.lockedErr).toContain('locked_node')
    expect(guardReport.preservedCount).toBe(6)
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(beforeBytes)
    expect(current.state.version).toBe(beforeVersion)
    expect(current.canUndo).toBe(false)

    // ComponentSetNode (section-backed) also rejects layoutGrids cleanly.
    const setCheck = await runAndParse<{ hasProp: boolean; err: string }>(current, `
      const c1 = figma.createComponent()
      c1.name = 'Size=S'
      const c2 = figma.createComponent()
      c2.name = 'Size=L'
      const set = figma.combineAsVariants([c1, c2], figma.currentPage)
      let err = ''
      try { set.layoutGrids = [] } catch (e) { err = String(e && e.message || e) }
      figma.closePlugin(JSON.stringify({ hasProp: 'layoutGrids' in set, err }))
    `)
    expect(setCheck.hasProp).toBe(false)
    expect(setCheck.err).toContain('invalid_kind')

    // Read-only inspect and codegen modes reject layoutGrids writes without mutating the document.
    for (const launchMode of ['inspect', 'codegen'] as const) {
      const roEditor = makeEditor(structuredClone(doc))
      const roBefore = encodeDocumentBinary(roEditor.authoredDocument)
      const roVersion = roEditor.state.version
      const manifest = launchMode === 'inspect'
        ? {
            name: 'Dev inspect', id: 'qa.dev.grid', api: '1.0.0', main: 'code.js',
            editorType: ['dev'], capabilities: ['inspect'], networkAccess: { allowedDomains: ['none'] },
          }
        : {
            name: 'Codegen', id: 'qa.codegen.grid', api: '1.0.0', main: 'code.js',
            editorType: ['dev'], capabilities: ['codegen'], codegenLanguages: [{ label: 'CSS', value: 'css' }],
            networkAccess: { allowedDomains: ['none'] },
          }
      const bundle = await bundleFor(`
        let err = ''
        try { figma.getNodeById(${JSON.stringify(styledFrame.id)}).layoutGrids = [] } catch (e) { err = String(e && e.message || e) }
        figma.closePlugin(err)
      `, 'zip', manifest)
      const run = await openPlugin(roEditor, bundle, { mode: launchMode })
      try {
        expect(run.closeMessage).toContain('permission_denied')
        expect(encodeDocumentBinary(roEditor.authoredDocument)).toEqual(roBefore)
        expect(roEditor.state.version).toBe(roVersion)
        expect(roEditor.canUndo).toBe(false)
      } finally {
        run.close()
      }
    }
  })

  it.each(['zip', 'directory'] as const)('completes Component Utilities Create Component from Frame and Convert Component to Frame (%s)', async packaging => {
    const doc = blank('Component Utilities 5084')
    const frame = node('frame', 30, 40, 220, 140)
    frame.name = 'Card Frame'
    frame.fills = [paint('#ffffff')]
    frame.layoutGrids = [
      { ...defaultLayoutGrid(), axis: 'column', count: 4, gutter: 12, margin: 16, opacity: 0.2 },
    ]
    const child = node('rectangle', 14, 18, 90, 50)
    child.name = 'Badge'
    child.fills = [paint('#0d99ff')]
    frame.children = [child.id]
    doc.schemaVersion = 12
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]
    const current = makeEditor(doc)
    current.select([frame.id])

    const step1 = await runAndParse<{
      componentId: string
      instanceId: string
      componentGridCount: number
      componentChildName: string
    }>(current, `${COMPONENT_UTILITIES_HELPERS}
      const { component, instance } = createComponentFromFrame(figma.currentPage.selection[0])
      figma.closePlugin(JSON.stringify({
        componentId: component.id,
        instanceId: instance.id,
        componentGridCount: component.layoutGrids[0].count,
        componentChildName: component.children[0].name,
      }))
    `, packaging)

    expect(step1).toMatchObject({ componentGridCount: 4, componentChildName: 'Badge' })
    expect(current.authoredDocument.nodes[step1.componentId].component).toBeTruthy()
    expect(current.authoredDocument.nodes[step1.componentId].layoutGrids?.[0].count).toBe(4)

    // Convert Component master back to Frame.
    current.select([step1.componentId])
    const step2 = await runAndParse<{
      frameId: string
      frameType: string
      frameGridCount: number
      frameChildName: string
    }>(current, `${COMPONENT_UTILITIES_HELPERS}
      const frame = convertComponentOrInstanceToFrame(figma.currentPage.selection[0])
      figma.closePlugin(JSON.stringify({
        frameId: frame.id,
        frameType: frame.type,
        frameGridCount: frame.layoutGrids[0].count,
        frameChildName: frame.children[0].name,
      }))
    `, packaging)

    expect(step2).toMatchObject({ frameType: 'FRAME', frameGridCount: 4, frameChildName: 'Badge' })
    const reopened = reopenEditor(current)
    expect(reopened.authoredDocument.nodes[step2.frameId].layoutGrids?.[0].count).toBe(4)
  })
})

describe('#5085: Cloning instance descendants via child.clone()', () => {
  it.each(['zip', 'directory'] as const)('clones an instance child into an independent frame with resolved overrides, preserving source instance/master, undo/redo, and FD reopen (%s)', async packaging => {
    const current = makeEditor()
    const setup = await runAndParse<{
      compId: string
      rectInCompId: string
      textInCompId: string
      instId: string
      instRectId: string
      instTextId: string
    }>(current, `
      const comp = figma.createComponent()
      comp.name = 'Button'
      comp.x = 10
      comp.y = 20
      comp.resize(180, 64)
      comp.layoutGrids = [{ pattern: 'GRID', sectionSize: 8, visible: true, color: { r: 1, g: 0, b: 0, a: 0.15 } }]
      const bg = figma.createRectangle()
      bg.name = 'Bg'
      bg.x = 12
      bg.y = 10
      bg.resize(156, 44)
      bg.cornerRadius = 6
      bg.fills = [{ type: 'SOLID', color: { r: 0.8, g: 0.2, b: 0.2 } }]
      const label = figma.createText()
      label.name = 'Label'
      label.x = 24
      label.y = 18
      label.characters = 'Default'
      comp.appendChild(bg)
      comp.appendChild(label)

      const inst = comp.createInstance()
      inst.x = 300
      inst.y = 220
      const instBg = inst.children[0]
      const instLabel = inst.children[1]
      instBg.name = 'Primary Bg'
      instBg.fills = [{ type: 'SOLID', color: { r: 0.1, g: 0.5, b: 0.9 } }]
      instBg.opacity = 0.85
      instLabel.characters = 'Submit'
      figma.currentPage.selection = [inst]
      figma.closePlugin(JSON.stringify({
        compId: comp.id,
        rectInCompId: bg.id,
        textInCompId: label.id,
        instId: inst.id,
        instRectId: instBg.id,
        instTextId: instLabel.id,
      }))
    `, packaging)

    const instOverridesBefore = structuredClone(current.authoredDocument.nodes[setup.instId].instance?.overrides)
    const instChildrenBefore = [...current.authoredDocument.nodes[setup.instId].children]
    const compChildrenBefore = [...current.authoredDocument.nodes[setup.compId].children]

    // Execute Component Utilities Convert Component to Frame on the linked instance.
    const converted = await runAndParse<{
      frameId: string
      frameType: string
      frameX: number
      frameY: number
      frameGridsLen: number
      child0: { id: string; name: string; x: number; y: number; width: number; height: number; opacity: number; fillR: number; fillB: number }
      child1: { id: string; name: string; x: number; y: number; characters: string }
      instStillInstance: boolean
      instMainId: string | null
      instChildIds: string[]
      selectionUnchanged: string[]
    }>(current, `${COMPONENT_UTILITIES_HELPERS}
      const inst = figma.currentPage.selection[0]
      const frame = convertComponentOrInstanceToFrame(inst)
      const c0 = frame.children[0]
      const c1 = frame.children[1]
      figma.closePlugin(JSON.stringify({
        frameId: frame.id,
        frameType: frame.type,
        frameX: frame.x,
        frameY: frame.y,
        frameGridsLen: frame.layoutGrids.length,
        child0: {
          id: c0.id,
          name: c0.name,
          x: c0.x,
          y: c0.y,
          width: c0.width,
          height: c0.height,
          opacity: c0.opacity,
          fillR: c0.fills[0].color.r,
          fillB: c0.fills[0].color.b,
        },
        child1: {
          id: c1.id,
          name: c1.name,
          x: c1.x,
          y: c1.y,
          characters: c1.characters,
        },
        instStillInstance: inst.type === 'INSTANCE',
        instMainId: inst.mainComponent ? inst.mainComponent.id : null,
        instChildIds: inst.children.map(c => c.id),
        selectionUnchanged: figma.currentPage.selection.map(n => n.id),
      }))
    `, packaging)

    expect(converted.frameType).toBe('FRAME')
    expect(converted.frameX).toBe(300)
    expect(converted.frameY).toBe(220)
    expect(converted.frameGridsLen).toBe(1)
    expect(converted.child0.id).not.toBe(setup.instRectId)
    expect(converted.child0).toMatchObject({ name: 'Primary Bg', x: 12, y: 10, width: 156, height: 44, opacity: 0.85 })
    expect(converted.child0.fillR).toBeCloseTo(0.1, 1)
    expect(converted.child0.fillB).toBeCloseTo(0.9, 1)
    expect(converted.child1.id).not.toBe(setup.instTextId)
    expect(converted.child1).toMatchObject({ name: 'Label', x: 24, y: 18, characters: 'Submit' })

    // Source instance and master remain completely linked and unmutated.
    expect(converted.instStillInstance).toBe(true)
    expect(converted.instMainId).toBe(setup.compId)
    expect(converted.instChildIds).toEqual(instChildrenBefore)
    expect(converted.selectionUnchanged).toEqual([setup.instId])

    const docAfter = current.authoredDocument
    expect(docAfter.nodes[setup.instId].instance?.componentId).toBe(setup.compId)
    expect(docAfter.nodes[setup.instId].instance?.overrides).toEqual(instOverridesBefore)
    expect(docAfter.nodes[setup.instId].children).toEqual(instChildrenBefore)
    expect(docAfter.nodes[setup.compId].component).toBeTruthy()
    expect(docAfter.nodes[setup.compId].children).toEqual(compChildrenBefore)
    expect(docAfter.nodes[converted.child0.id].instanceOrigin).toBeUndefined()
    expect(docAfter.nodes[converted.child1.id].instanceOrigin).toBeUndefined()

    // Independent FD binary reopen preserves both the new frame's cloned children and the linked instance.
    const reopened = reopenEditor(current)
    const reopenedCheck = await runAndParse<{
      frameChild0Name: string
      frameChild1Chars: string
      instMainId: string | null
      instChild0Name: string
      compChild0Name: string
    }>(reopened, `
      const frame = figma.getNodeById(${JSON.stringify(converted.frameId)})
      const inst = figma.getNodeById(${JSON.stringify(setup.instId)})
      const comp = figma.getNodeById(${JSON.stringify(setup.compId)})
      figma.closePlugin(JSON.stringify({
        frameChild0Name: frame.children[0].name,
        frameChild1Chars: frame.children[1].characters,
        instMainId: inst.mainComponent ? inst.mainComponent.id : null,
        instChild0Name: inst.children[0].name,
        compChild0Name: comp.children[0].name,
      }))
    `)
    expect(reopenedCheck).toEqual({
      frameChild0Name: 'Primary Bg',
      frameChild1Chars: 'Submit',
      instMainId: setup.compId,
      instChild0Name: 'Primary Bg',
      compChild0Name: 'Bg',
    })

    // Undo cleanly removes the cloned frame and its children; redo restores them cleanly.
    expect(current.undo()).toMatchObject({ status: 'committed' })
    expect(current.authoredDocument.nodes[converted.frameId]).toBeUndefined()
    expect(current.authoredDocument.nodes[converted.child0.id]).toBeUndefined()
    expect(current.authoredDocument.nodes[setup.instId].instance?.componentId).toBe(setup.compId)
    expect(current.redo()).toMatchObject({ status: 'committed' })
    expect(current.authoredDocument.nodes[converted.frameId].children).toEqual([converted.child0.id, converted.child1.id])
    expect(current.authoredDocument.nodes[converted.child1.id].text).toBe('Submit')
  })

  it('places a standalone instance-child clone under currentPage, handles nested instances and deep descendants, and reflects same-turn master edits', async () => {
    const current = makeEditor()
    const report = await runAndParse<{
      pageId: string
      standaloneParentId: string
      standaloneId: string
      standaloneX: number
      standaloneY: number
      standaloneName: string
      standaloneFillG: number
      nestedInstCloneId: string
      nestedInstCloneType: string
      nestedInstCloneMainId: string | null
      nestedInstCloneChildText: string
      grandChildCloneId: string
      grandChildCloneText: string
      outerInstMainId: string | null
    }>(current, `
      const innerComp = figma.createComponent()
      innerComp.name = 'IconChip'
      innerComp.resize(80, 30)
      const innerText = figma.createText()
      innerText.name = 'ChipText'
      innerText.x = 6
      innerText.y = 4
      innerText.characters = 'Base'
      innerComp.appendChild(innerText)

      const outerComp = figma.createComponent()
      outerComp.name = 'Card'
      outerComp.resize(240, 120)
      const nested = innerComp.createInstance()
      nested.name = 'ChipInstance'
      nested.x = 16
      nested.y = 14
      const box = figma.createFrame()
      box.name = 'InnerBox'
      box.x = 20
      box.y = 60
      box.resize(120, 40)
      const dot = figma.createRectangle()
      dot.name = 'Dot'
      dot.x = 8
      dot.y = 9
      dot.resize(16, 16)
      dot.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]
      box.appendChild(dot)
      outerComp.appendChild(nested)
      outerComp.appendChild(box)

      const outerInst = outerComp.createInstance()
      outerInst.x = 400
      outerInst.y = 100
      const instNested = outerInst.children[0]
      instNested.children[0].characters = 'Overridden Chip'
      // Edit master's dot color in the same turn before cloning the instance descendant.
      dot.fills = [{ type: 'SOLID', color: { r: 0, g: 1, b: 0 } }]
      const instDot = outerInst.children[1].children[0]

      const standalone = instDot.clone()
      const nestedClone = instNested.clone()
      const grandChildClone = instNested.children[0].clone()

      figma.closePlugin(JSON.stringify({
        pageId: figma.currentPage.id,
        standaloneParentId: standalone.parent.id,
        standaloneId: standalone.id,
        standaloneX: standalone.x,
        standaloneY: standalone.y,
        standaloneName: standalone.name,
        standaloneFillG: standalone.fills[0].color.g,
        nestedInstCloneId: nestedClone.id,
        nestedInstCloneType: nestedClone.type,
        nestedInstCloneMainId: nestedClone.mainComponent ? nestedClone.mainComponent.id : null,
        nestedInstCloneChildText: nestedClone.children[0].characters,
        grandChildCloneId: grandChildClone.id,
        grandChildCloneText: grandChildClone.characters,
        outerInstMainId: outerInst.mainComponent ? outerInst.mainComponent.id : null,
      }))
    `)

    expect(report.standaloneParentId).toBe(report.pageId)
    expect(report.standaloneX).toBe(8)
    expect(report.standaloneY).toBe(9)
    expect(report.standaloneName).toBe('Dot')
    expect(report.standaloneFillG).toBeCloseTo(1, 2)
    expect(report.nestedInstCloneType).toBe('INSTANCE')
    expect(report.nestedInstCloneMainId).toBeTruthy()
    expect(report.nestedInstCloneChildText).toBe('Overridden Chip')
    expect(report.grandChildCloneText).toBe('Overridden Chip')
    expect(report.outerInstMainId).toBeTruthy()
    expect(current.authoredDocument.nodes[report.standaloneId].instanceOrigin).toBeUndefined()
    expect(current.authoredDocument.nodes[report.nestedInstCloneId].instanceOrigin).toBeUndefined()
    expect(current.authoredDocument.nodes[report.nestedInstCloneId].instance).toBeTruthy()
    expect(current.authoredDocument.nodes[report.grandChildCloneId].instanceOrigin).toBeUndefined()

    const reopened = reopenEditor(current)
    expect(reopened.authoredDocument.nodes[report.nestedInstCloneId].instance).toBeTruthy()
    expect(reopened.authoredDocument.nodes[report.grandChildCloneId].text).toBe('Overridden Chip')
  })

  it('does NOT weaken structural edit guards on undetached instances, and rejects locked or read-only instance-child clones', async () => {
    const current = makeEditor()
    const setup = await runAndParse<{
      instId: string
      childId: string
      otherRectId: string
      targetFrameId: string
    }>(current, `
      const comp = figma.createComponent()
      const rect = figma.createRectangle()
      rect.name = 'Locked Guard Rect'
      comp.appendChild(rect)
      const inst = comp.createInstance()
      inst.x = 200
      const other = figma.createRectangle()
      const frame = figma.createFrame()
      figma.closePlugin(JSON.stringify({
        instId: inst.id,
        childId: inst.children[0].id,
        otherRectId: other.id,
        targetFrameId: frame.id,
      }))
    `)

    // 1. Direct automation/editor node.duplicate on an instance child still fails closed with exact guard message.
    const api = createEditorDesignAutomation(current)
    try {
      const dupRes = api.execute({
        method: 'node.duplicate',
        params: { ids: [setup.childId] },
        documentId: current.state.doc.id,
        expectedRevision: current.state.version,
        session: current.sessionGeneration,
      })
      expect(dupRes.ok).toBe(false)
      if (!dupRes.ok) {
        expect(dupRes.error.message).toContain('Detach the instance before changing its internal structure')
      }
    } finally {
      api.dispose()
    }

    // 2. Structural plugin mutations on the source instance still fail closed without modifying the instance.
    const beforeBytes = encodeDocumentBinary(current.authoredDocument)
    const beforeVersion = current.state.version
    const guardErrors = await runAndParse<{
      insertErr: string
      removeErr: string
      reparentErr: string
      groupErr: string
    }>(current, `
      const inst = figma.getNodeById(${JSON.stringify(setup.instId)})
      const child = figma.getNodeById(${JSON.stringify(setup.childId)})
      const other = figma.getNodeById(${JSON.stringify(setup.otherRectId)})
      const frame = figma.getNodeById(${JSON.stringify(setup.targetFrameId)})
      let insertErr = ''
      let removeErr = ''
      let reparentErr = ''
      let groupErr = ''
      try { inst.insertChild(0, other); inst.children } catch (e) { insertErr = String(e && e.message || e) }
      try { child.remove(); inst.children } catch (e) { removeErr = String(e && e.message || e) }
      try { frame.insertChild(0, child); frame.children } catch (e) { reparentErr = String(e && e.message || e) }
      try { figma.group([child], figma.currentPage) } catch (e) { groupErr = String(e && e.message || e) }
      figma.closePlugin(JSON.stringify({ insertErr, removeErr, reparentErr, groupErr }))
    `)
    expect(guardErrors.insertErr).toMatch(/Detach the instance/)
    expect(guardErrors.removeErr).toMatch(/Detach the instance/)
    expect(guardErrors.reparentErr).toMatch(/Detach the instance/)
    expect(guardErrors.groupErr).toMatch(/instance_structure|Component and instance/)
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(beforeBytes)
    expect(current.state.version).toBe(beforeVersion)

    // 3. Dev inspection mode rejects instance-child clone fail-closed without writes.
    const inspectBundle = await bundleFor(`
      let err = ''
      try { figma.getNodeById(${JSON.stringify(setup.childId)}).clone() } catch (e) { err = String(e && e.message || e) }
      figma.closePlugin(err)
    `, 'zip', {
      name: 'Dev inspect clone', id: 'qa.dev.inst.clone', api: '1.0.0', main: 'code.js',
      editorType: ['dev'], capabilities: ['inspect'], networkAccess: { allowedDomains: ['none'] },
    })
    const inspectRun = await openPlugin(current, inspectBundle, { mode: 'inspect' })
    try {
      expect(inspectRun.closeMessage).toContain('permission_denied')
      expect(encodeDocumentBinary(current.authoredDocument)).toEqual(beforeBytes)
      expect(current.state.version).toBe(beforeVersion)
    } finally {
      inspectRun.close()
    }

    // 4. Locked source instance rejects cloning its descendant fail-closed.
    current.change('Lock instance', draft => {
      draft.nodes[setup.instId].locked = true
    })
    const lockedBefore = encodeDocumentBinary(current.authoredDocument)
    const lockedRes = await runAndParse<{ err: string }>(current, `
      let err = ''
      try { figma.getNodeById(${JSON.stringify(setup.childId)}).clone() } catch (e) { err = String(e && e.message || e) }
      figma.closePlugin(JSON.stringify({ err }))
    `)
    expect(lockedRes.err).toContain('locked_node')
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(lockedBefore)
  })
})
