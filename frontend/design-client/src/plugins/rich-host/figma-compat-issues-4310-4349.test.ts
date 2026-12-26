import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { setLayerExportOptions } from '../../export-metadata'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument, type Kind } from '../../model'
import { PLUGIN_LIMITS, openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
})

function makeEditor(doc: DesignDocument = blank('Figma compat issues')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function figmaZip(code: string, extraManifest: Record<string, unknown> = {}, extraFiles: Record<string, Uint8Array> = {}) {
  return zipSync({
    'manifest.json': strToU8(JSON.stringify({
      name: 'Compat Test',
      id: 'test.figma.compat',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      ...extraManifest,
    })),
    'code.js': strToU8(code),
    ...extraFiles,
  })
}

function makeFolderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const full = join(directory, name)
    if (statSync(full).isDirectory()) walk(full, base, out)
    else if (statSync(full).isFile()) out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

function fixtureFiles(relativeDir: string): PluginFile[] {
  const dir = join(fixtureRoot, relativeDir)
  return walk(dir, dir).map(name => {
    const full = join(dir, name)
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

function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}

describe('Figma plugin compatibility regressions (#4349, #4348, #4345, #4341, #4339, #4328, #4326, #4310)', () => {
  it('#4349 moves selected component master into a non-empty Components page via temporary group and restores cleanly on Undo', async () => {
    const doc = blank('Component Page Move')
    const workPage = doc.pages[0]
    workPage.name = 'Work'
    const compPage = { ...blank('Components').pages[0], name: 'Components' }
    doc.pages.push(compPage)

    const existingMaster = node('frame', 40, 60, 100, 50)
    existingMaster.name = 'Existing Master'
    existingMaster.component = { variants: {}, properties: {} }
    const existingFill = node('rectangle', 5, 5, 30, 20)
    existingFill.fills = [paint('#00aa88')]
    existingMaster.children.push(existingFill.id)

    const targetMaster = node('frame', 18, 22, 80, 40)
    targetMaster.name = 'Moved Master'
    targetMaster.component = { variants: {}, properties: {} }
    const targetFill = node('rectangle', 4, 4, 24, 16)
    targetFill.fills = [paint('#3366ff')]
    targetMaster.children.push(targetFill.id)

    for (const item of [existingMaster, existingFill, targetMaster, targetFill]) doc.nodes[item.id] = item
    compPage.children.push(existingMaster.id)
    workPage.children.push(targetMaster.id)

    const ed = makeEditor(doc)
    ed.select([targetMaster.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    const componentPageCode = `
      const componentSpacing = 24
      const componentsPage = figma.root.children.find(p => p.name.toLowerCase() === 'components')
      function getWidthAndPosition() {
        if (componentsPage.children.length > 0) {
          const componentGroup = figma.group(componentsPage.children, componentsPage)
          const result = { x: componentGroup.x + componentGroup.width + componentSpacing, y: componentGroup.y }
          for (const child of componentGroup.children) componentGroup.parent.appendChild(child)
          return result
        }
        return { x: 0, y: 0 }
      }
      const node = figma.currentPage.selection[0]
      const parent = node.parent
      const instance = node.createInstance()
      const index = parent.children.indexOf(node)
      const xCoord = node.x
      const yCoord = node.y
      const info = getWidthAndPosition()
      componentsPage.appendChild(node)
      node.x = info.x
      node.y = info.y
      parent.insertChild(index, instance)
      instance.x = xCoord
      instance.y = yCoord
      figma.closePlugin('Successfully moved 1 component.')
    `
    const bundle = pluginBundleFromZip(figmaZip(componentPageCode))
    const run = await openPlugin(ed, bundle)
    try {
      expect(run.closeMessage).toBe('Successfully moved 1 component.')
      const after = roundtrip(ed.authoredDocument)
      const afterWork = after.pages.find(p => p.name === 'Work')!
      const afterComp = after.pages.find(p => p.name === 'Components')!
      // Work page holds only the in-place instance at (18, 22), not an orphan at (0, 0).
      expect(afterWork.children).toHaveLength(1)
      const inst = after.nodes[afterWork.children[0]]!
      expect(inst.instance?.componentId).toBe(targetMaster.id)
      expect(inst.transform[4]).toBe(18)
      expect(inst.transform[5]).toBe(22)
      // Components page has both masters, zero empty group debris, and existing master stayed at (40, 60).
      expect(afterComp.children).toEqual([existingMaster.id, targetMaster.id])
      expect(after.nodes[existingMaster.id].transform[4]).toBe(40)
      expect(after.nodes[existingMaster.id].transform[5]).toBe(60)
      expect(after.nodes[targetMaster.id].transform[4]).toBe(40 + 100 + 24)
      expect(after.nodes[targetMaster.id].transform[5]).toBe(60)

      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
    } finally {
      run.close()
    }
  })

  it('#4349 rolls back mid-turn committed instances atomically when an uncommitted turn fails', async () => {
    const doc = blank('Atomic rollback')
    const master = node('frame', 18, 22, 60, 40)
    master.name = 'Master'
    master.component = { variants: {}, properties: {} }
    doc.nodes[master.id] = master
    doc.pages[0].children.push(master.id)
    const ed = makeEditor(doc)
    ed.select([master.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    const bundle = pluginBundleFromZip(figmaZip(`
      const m = figma.currentPage.selection[0]
      const inst = m.createInstance()
      inst.name = 'Leaked Instance'
      throw new Error('forced mid-turn failure')
    `))
    await expect(openPlugin(ed, bundle)).rejects.toThrow(/forced mid-turn failure/)
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    expect(Object.keys(ed.authoredDocument.nodes)).toEqual([master.id])
    expect(ed.canUndo).toBe(false)
    expect(ed.canRedo).toBe(false)

    // Positive control: edits committed via commitUndo() survive while later uncommitted instances roll back.
    const splitBundle = pluginBundleFromZip(figmaZip(`
      const m = figma.currentPage.selection[0]
      const kept = figma.createRectangle()
      kept.name = 'KeptBeforeCommit'
      figma.commitUndo()
      const leaked = m.createInstance()
      leaked.name = 'LeakedAfterCommit'
      throw new Error('fail after commitUndo')
    `))
    await expect(openPlugin(ed, splitBundle)).rejects.toThrow(/fail after commitUndo/)
    const remainingNames = Object.values(ed.authoredDocument.nodes).map(n => n.name)
    expect(remainingNames).toContain('KeptBeforeCommit')
    expect(remainingNames).not.toContain('LeakedAfterCommit')
    ed.undo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
  })

  it('#4348 provides DocumentNode.findAll/findOne/findAllWithCriteria in pre-order across pages with stable pageProxy identity', async () => {
    const doc = blank('Collect components')
    const page1 = doc.pages[0]
    page1.name = 'Page 1'
    const page2 = { ...blank('Page 2').pages[0], name: 'Page 2' }
    const compPage = { ...blank('Components').pages[0], name: 'Components' }
    doc.pages.push(page2, compPage)

    const c1 = node('frame', 10, 12, 40, 30)
    c1.name = 'Stray A'
    c1.component = { variants: {}, properties: {} }
    const c2 = node('frame', 20, 24, 50, 30)
    c2.name = 'Stray B'
    c2.component = { variants: {}, properties: {} }
    const already = node('frame', 0, 0, 40, 30)
    already.name = 'Already Collected'
    already.component = { variants: {}, properties: {} }

    for (const item of [c1, c2, already]) doc.nodes[item.id] = item
    page1.children.push(c1.id)
    page2.children.push(c2.id)
    compPage.children.push(already.id)

    const ed = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    const bundle = pluginBundleFromZip(figmaZip(`
      const componentsPage = figma.root.children.find(p => p.name === 'Components')
      const allOrder = figma.root.findAll().map(n => n.type + ':' + n.name)
      const stray = figma.root.findAll(c => c.type === 'COMPONENT' && c.parent != componentsPage)
      const firstComp = figma.root.findOne(n => n.type === 'COMPONENT')
      const byCriteria = figma.root.findAllWithCriteria({ types: ['COMPONENT'] }).map(n => n.name)
      for (const comp of stray) {
        const parent = comp.parent
        const index = parent.children.indexOf(comp)
        const x = comp.x, y = comp.y
        const inst = comp.createInstance()
        componentsPage.appendChild(comp)
        parent.insertChild(index, inst)
        inst.x = x
        inst.y = y
      }
      figma.closePlugin(JSON.stringify({ allOrder, strayNames: stray.map(n => n.name), first: firstComp && firstComp.name, byCriteria }))
    `))
    const run = await openPlugin(ed, bundle)
    try {
      const report = JSON.parse(run.closeMessage)
      expect(report.allOrder).toEqual([
        'PAGE:Page 1', 'COMPONENT:Stray A',
        'PAGE:Page 2', 'COMPONENT:Stray B',
        'PAGE:Components', 'COMPONENT:Already Collected',
      ])
      expect(report.strayNames).toEqual(['Stray A', 'Stray B'])
      expect(report.first).toBe('Stray A')
      expect(report.byCriteria).toEqual(['Stray A', 'Stray B', 'Already Collected'])
      const reopened = roundtrip(ed.authoredDocument)
      expect(reopened.pages.find(p => p.name === 'Components')!.children).toEqual([already.id, c1.id, c2.id])
      expect(reopened.nodes[reopened.pages[0].children[0]].instance?.componentId).toBe(c1.id)
      expect(reopened.nodes[reopened.pages[1].children[0]].instance?.componentId).toBe(c2.id)
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    } finally {
      run.close()
    }
  })

  it('#4345 supports default-locale numeric localeCompare in QuickJS and sorts numbered layers naturally with real Sort It', async () => {
    const ed = makeEditor()
    const control = await openPlugin(ed, pluginBundleFromZip(figmaZip(`
      figma.closePlugin(JSON.stringify({
        numTrue: Math.sign('layer 2'.localeCompare('layer 10', undefined, { numeric: true })),
        numFalse: Math.sign('layer 2'.localeCompare('layer 10', undefined, { numeric: false })),
        mixedCase: Math.sign('Layer 2'.localeCompare('layer 10', undefined, { numeric: true })),
        alphaZoo: Math.sign('alpha'.localeCompare('zoo', undefined, { numeric: true })),
        bigInt: Math.sign('v999999999999999999999'.localeCompare('v1000000000000000000000', undefined, { numeric: true })),
      }))
    `)))
    try {
      expect(JSON.parse(control.closeMessage)).toEqual({
        numTrue: -1,
        numFalse: 1,
        mixedCase: -1,
        alphaZoo: -1,
        bigInt: -1,
      })
    } finally {
      control.close()
    }

    // Exercise the actual pinned community/figma-sort-it fixture.
    const { compilePluginTypeScript } = await import(new URL('../../../../design-desktop/src/plugin-source.mjs', import.meta.url).href)
    const sortIt = await pluginBundleFromFiles(fixtureFiles('community/figma-sort-it'), (src: string) => compilePluginTypeScript(src))
    const sortDoc = blank('Sort It')
    const names = ['Layer 10', 'layer 2', 'Layer 1', 'layer 20']
    const layers = names.map((name, i) => {
      const r = node('rectangle', i * 20, 0, 16, 16)
      r.name = name
      sortDoc.nodes[r.id] = r
      sortDoc.pages[0].children.push(r.id)
      return r
    })
    const sortEd = makeEditor(sortDoc)
    sortEd.select(layers.map(l => l.id))
    const ascRun = await openPlugin(sortEd, sortIt, { command: 'asc' })
    ascRun.close()
    // Figma layer-list order puts top-most item at highest child index, so asc places Layer 1 at top (last index).
    expect(sortEd.authoredDocument.pages[0].children.map(id => sortEd.authoredDocument.nodes[id].name))
      .toEqual(['layer 20', 'Layer 10', 'layer 2', 'Layer 1'])
    const descRun = await openPlugin(sortEd, sortIt, { command: 'desc' })
    descRun.close()
    expect(sortEd.authoredDocument.pages[0].children.map(id => sortEd.authoredDocument.nodes[id].name))
      .toEqual(['Layer 1', 'layer 2', 'Layer 10', 'layer 20'])
  })

  it('#4341, #4339, #4326 expose accurate Figma mixin membership for geometry, opacity, cornerRadius, arcData, clipsContent, and strokes', async () => {
    const doc = blank('Mixin membership')
    doc.schemaVersion = 10
    const kinds: Kind[] = ['rectangle', 'ellipse', 'frame', 'group', 'slice', 'section', 'line', 'text', 'polygon', 'star', 'vector']
    const created: Record<string, string> = {}
    for (const kind of kinds) {
      const item = node(kind, 10, 10, 40, 20)
      item.name = kind
      if (kind === 'frame') item.clip = true
      doc.nodes[item.id] = item
      doc.pages[0].children.push(item.id)
      created[kind] = item.id
    }
    const comp = node('frame', 0, 0, 40, 20)
    comp.name = 'component'
    comp.clip = true
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children.push(comp.id)
    created.component = comp.id

    const ed = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)
    const report: Record<string, Record<string, boolean>> = {}
    const run = await openPlugin(ed, pluginBundleFromZip(figmaZip(`
      for (const n of figma.currentPage.children) {
        figma.notify(JSON.stringify([n.name, {
          x: 'x' in n, y: 'y' in n, width: 'width' in n, height: 'height' in n,
          opacity: 'opacity' in n, cornerRadius: 'cornerRadius' in n, arcData: 'arcData' in n,
          clipsContent: 'clipsContent' in n, strokes: 'strokes' in n,
          rotation: 'rotation' in n, layerBlur: 'layerBlur' in n,
        }]))
      }
      figma.notify(JSON.stringify(['page', {
        x: 'x' in figma.currentPage, opacity: 'opacity' in figma.currentPage,
        clipsContent: 'clipsContent' in figma.currentPage, strokes: 'strokes' in figma.currentPage,
      }]))
      figma.closePlugin()
    `)), {
      onNotify: msg => {
        const [k, v] = JSON.parse(msg) as [string, Record<string, boolean>]
        report[k] = v
      },
    })
    try {
      expect(report.rectangle).toEqual({
        x: true, y: true, width: true, height: true, opacity: true,
        cornerRadius: true, arcData: false, clipsContent: false, strokes: true,
        rotation: true, layerBlur: false,
      })
      expect(report.ellipse).toMatchObject({ opacity: true, cornerRadius: false, arcData: true, clipsContent: false, strokes: true, rotation: true })
      expect(report.frame).toMatchObject({ opacity: true, cornerRadius: true, clipsContent: true, strokes: true, rotation: true })
      expect(report.component).toMatchObject({ opacity: true, cornerRadius: true, clipsContent: true, strokes: true, rotation: true })
      expect(report.group).toMatchObject({ x: true, opacity: true, cornerRadius: false, clipsContent: false, strokes: false, rotation: true })
      expect(report.slice).toMatchObject({ x: true, opacity: false, cornerRadius: false, clipsContent: false, strokes: false, rotation: true })
      expect(report.section).toMatchObject({ x: true, opacity: false, cornerRadius: false, clipsContent: false, strokes: false, rotation: false })
      expect(report.line).toMatchObject({ opacity: true, cornerRadius: false, strokes: true, rotation: true })
      expect(report.text).toMatchObject({ opacity: true, cornerRadius: false, strokes: true, rotation: true })
      expect(report.page).toEqual({ x: false, opacity: false, clipsContent: false, strokes: false })
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
    } finally {
      run.close()
    }

    // Removed node must report false for all mixin properties.
    const removedCheck = await openPlugin(ed, pluginBundleFromZip(figmaZip(`
      const temp = figma.createRectangle()
      temp.remove()
      figma.closePlugin(JSON.stringify({
        x: 'x' in temp, rotation: 'rotation' in temp, opacity: 'opacity' in temp, cornerRadius: 'cornerRadius' in temp,
        strokes: 'strokes' in temp, clipsContent: 'clipsContent' in temp, exportSettings: 'exportSettings' in temp,
      }))
    `)))
    try {
      expect(JSON.parse(removedCheck.closeMessage)).toEqual({
        x: false, rotation: false, opacity: false, cornerRadius: false, strokes: false, clipsContent: false, exportSettings: false,
      })
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    } finally {
      removedCheck.close()
    }

    // Verify Property Randomizer style writes survive FD roundtrip and undo in one step.
    const rectId = created.rectangle
    const ellipseId = created.ellipse
    ed.select([rectId, ellipseId])
    const mutateRun = await openPlugin(ed, pluginBundleFromZip(figmaZip(`
      for (const n of figma.currentPage.selection) {
        if ('x' in n) n.x = 90
        if ('width' in n) n.resize(80, n.height)
        if ('opacity' in n) n.opacity = 0.4
        if ('cornerRadius' in n) n.cornerRadius = 5
        if ('arcData' in n) n.arcData = { startingAngle: 0, endingAngle: Math.PI, innerRadius: 0 }
      }
      figma.closePlugin('randomized')
    `)))
    try {
      const after = roundtrip(ed.authoredDocument)
      expect(after.nodes[rectId].transform[4]).toBe(90)
      expect(after.nodes[rectId].width).toBe(80)
      expect(after.nodes[rectId].opacity).toBeCloseTo(0.4, 5)
      expect(after.nodes[rectId].radii).toEqual([5, 5, 5, 5])
      expect(after.nodes[ellipseId].arc?.sweepAngle).toBeCloseTo(Math.PI, 5)
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    } finally {
      mutateRun.close()
    }
  })

  it('#4328 exposes representable layer exportSettings, clones reads defensively, omits local-only formats, and rejects unsupported formats on write', async () => {
    const doc = blank('Export presets')
    doc.schemaVersion = 10
    const marked = node('rectangle', 0, 0, 40, 40)
    marked.name = 'Marked'
    marked.exportSettings = [
      { id: 'e1', format: 'svg', scale: 1, suffix: '-icon' },
      { id: 'e2', format: 'png', scale: 2, suffix: '@2x', includeBoundingBox: false },
      { id: 'e3', format: 'jpeg', scale: 1.5, suffix: '-photo' },
      { id: 'e4', format: 'pdf-vector', scale: 1, suffix: '' },
      { id: 'e5', format: 'webp', scale: 1, suffix: '-local' },
      { id: 'e6', format: 'avif', scale: 1, suffix: '-local2' },
    ]
    const plain = node('rectangle', 50, 0, 20, 20)
    plain.name = 'Plain'
    doc.nodes[marked.id] = marked
    doc.nodes[plain.id] = plain
    doc.pages[0].children.push(marked.id, plain.id)
    setLayerExportOptions(doc, marked, 1, { contentsOnly: false })

    const ed = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    const reports: unknown[] = []
    const run = await openPlugin(ed, pluginBundleFromZip(figmaZip(`
      const [m, p] = figma.currentPage.children
      const firstRead = m.exportSettings
      firstRead.push({ format: 'PNG' })
      const secondRead = m.exportSettings
      let writeRejected = null
      try { m.exportSettings = [{ format: 'JSON_REST_V1' }] } catch (e) { writeRejected = e.message }
      figma.ui.postMessage({
        hasMarked: 'exportSettings' in m,
        hasPlain: 'exportSettings' in p,
        secondRead,
        plainRead: p.exportSettings,
        writeRejected,
      })
      figma.closePlugin()
    `)), { onPostMessage: message => reports.push(message) })
    try {
      expect(reports).toHaveLength(1)
      const report = reports[0] as { hasMarked: boolean; hasPlain: boolean; secondRead: unknown; plainRead: unknown; writeRejected: string }
      expect(report.hasMarked).toBe(true)
      expect(report.hasPlain).toBe(true)
      expect(report.secondRead).toEqual([
        { format: 'SVG', suffix: '-icon', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', svgIdAttribute: false, svgOutlineText: true, svgSimplifyStroke: true },
        { format: 'PNG', suffix: '@2x', contentsOnly: false, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', constraint: { type: 'SCALE', value: 2 } },
        { format: 'JPG', suffix: '-photo', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', constraint: { type: 'SCALE', value: 1.5 } },
        { format: 'PDF', suffix: '', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT' },
      ])
      expect(report.plainRead).toEqual([])
      expect(report.writeRejected).toContain('unsupported_api')
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
    } finally {
      run.close()
    }
  })

  it('#4310 rejects oversized offline plugin UI in both ZIP and folder loaders with exact byte count and 524,288-byte panel limit', async () => {
    const oversizedHtml = strToU8('<div>' + 'x'.repeat(644_289 - 11) + '</div>')
    expect(oversizedHtml.byteLength).toBe(644_289)
    const entries: Record<string, Uint8Array> = {
      'manifest.json': strToU8(JSON.stringify({
        name: 'Maanak', id: 'maanak.local', api: '1.0.0', main: 'code.js', ui: 'dist/ui.html', editorType: ['figma'],
      })),
      'code.js': strToU8('figma.closePlugin()'),
      'dist/ui.html': oversizedHtml,
    }
    expect(() => pluginBundleFromZip(zipSync(entries))).toThrow(expect.objectContaining({
      code: 'plugin_too_large',
      message: expect.stringMatching(new RegExp(`644289 bytes.*${PLUGIN_LIMITS.uiBytes} bytes`)),
    }))
    await expect(pluginBundleFromFiles(makeFolderFiles(entries))).rejects.toMatchObject({
      code: 'plugin_too_large',
      message: expect.stringMatching(new RegExp(`644289 bytes.*${PLUGIN_LIMITS.uiBytes} bytes`)),
    })
  })
})
