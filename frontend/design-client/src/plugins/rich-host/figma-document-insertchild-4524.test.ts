import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument, type DesignNode } from '../../model'
import { openPlugin, parsePluginManifest, pluginBundleFromFiles, pluginBundleFromZip, type PluginBundle, type PluginFile } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function manifestJson(editorType: string[] = ['figma']) {
  return {
    name: 'Sort Layers 1.4.0 regression',
    id: 'local.test.figma.sort-pages-4524',
    api: '1.0.0',
    main: 'code.js',
    editorType,
    networkAccess: { allowedDomains: ['none'] },
    menu: [{ name: 'Sort Pages by Name', command: 'sort-pages-by-name' }],
  }
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

async function bundleFor(format: 'zip' | 'folder' | 'direct', main: string, editorType: string[] = ['figma']): Promise<PluginBundle> {
  if (format === 'direct') {
    return {
      manifest: parsePluginManifest({
        name: 'Sort Layers 1.4.0 regression',
        id: 'local.test.figma.sort-pages-4524',
        api: '1.0.0',
        main: 'code.js',
        editorType: editorType as ['figma'],
        networkAccess: { allowedDomains: ['none'] },
      }),
      main,
      ui: null,
    }
  }
  const json = JSON.stringify(manifestJson(editorType))
  if (format === 'zip') {
    return pluginBundleFromZip(zipSync({ 'manifest.json': strToU8(json), 'code.js': strToU8(main) }))
  }
  return pluginBundleFromFiles(folderFiles({ 'manifest.json': strToU8(json), 'code.js': strToU8(main) }))
}

type PageSpec = { name: string; x: number; y: number; width: number; height: number; color: string }

function pagesFixture(names: string[]) {
  const doc = blank('Sort Pages #4524')
  const specs: Record<string, Omit<PageSpec, 'name'>> = {
    zebra: { x: 140, y: 30, width: 64, height: 44, color: '#ef4444' },
    'Page 10': { x: 24, y: 48, width: 88, height: 32, color: '#22c55e' },
    'Page 2': { x: 260, y: 18, width: 52, height: 70, color: '#3b82f6' },
  }
  const pages = names.map(name => {
    const spec = specs[name]
    const page = { ...blank(name).pages[0], name, background: spec.color === '#ef4444' ? '#fef2f2' : '#f8fafc', children: [] as string[] }
    const layer = node('rectangle', spec.x, spec.y, spec.width, spec.height)
    layer.name = `${name} layer`
    layer.fills = [paint(spec.color)]
    doc.nodes[layer.id] = layer
    page.children = [layer.id]
    doc.pages.push(page)
    return { page, layer }
  })
  doc.pages = pages.map(item => item.page)
  const byName = Object.fromEntries(pages.map(item => [item.page.name, item.page]))
  const layersByName = Object.fromEntries(pages.map(item => [item.page.name, item.layer]))
  return { doc, pages: pages.map(item => item.page), byName, layersByName }
}

const sortMain = `
(function () {
  const pages = figma.root.children.slice().sort(function (a, b) {
    const aName = a.name.toLowerCase()
    const bName = b.name.toLowerCase()
    if (aName !== bName) return aName.localeCompare(bName, undefined, { numeric: true })
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  const idsBefore = figma.root.children.map(function (page) { return page.id })
  const insertIndex = figma.root.children.length
  pages.forEach(function (page) {
    figma.root.insertChild(insertIndex, page)
  })
  const idsAfter = figma.root.children.map(function (page) { return page.id })
  figma.closePlugin(JSON.stringify({
    changed: idsBefore.join(',') !== idsAfter.join(','),
    order: idsAfter,
    names: figma.root.children.map(function (page) { return page.name }),
    currentPageId: figma.currentPage.id,
    currentPageName: figma.currentPage.name,
  }))
})()
`

describe('Figma DocumentNode.insertChild page sorting (#4524)', () => {
  it('sorts pages with Sort Layers-style calls across ZIP and folder packages, preserving current page, contents and geometry', async () => {
    for (const format of ['zip', 'folder'] as const) {
      for (const state of ['reversed', 'sorted', 'single'] as const) {
        for (let round = 0; round < 2; round += 1) {
          const names = state === 'single' ? ['Page 2'] : state === 'sorted' ? ['Page 2', 'Page 10', 'zebra'] : ['zebra', 'Page 10', 'Page 2']
          const fixture = pagesFixture(names)
          const editor = makeEditor(fixture.doc)
          const currentName = state === 'single' ? 'Page 2' : 'Page 10'
          const currentId = fixture.byName[currentName].id
          expect(editor.switchPage(currentId)).toBe(true)
          const beforeFd = encodeDocumentBinary(editor.authoredDocument)
          const beforeVersion = editor.state.version
          const beforePages = fixture.pages.map(page => structuredClone(page))
          const beforeNodes = structuredClone(fixture.doc.nodes)

          const run = await openPlugin(editor, await bundleFor(format, sortMain), { command: 'sort-pages-by-name' })
          let report: { changed: boolean; order: string[]; names: string[]; currentPageId: string; currentPageName: string }
          try {
            report = JSON.parse(run.closeMessage ?? '')
          } finally { run.close() }

          const expectedNames = state === 'single' ? ['Page 2'] : ['Page 2', 'Page 10', 'zebra']
          expect(report.names).toEqual(expectedNames)
          expect(report.order).toEqual(expectedNames.map(name => fixture.byName[name].id))
          expect(report.changed).toBe(state === 'reversed')
          expect(report.currentPageId).toBe(currentId)
          expect(report.currentPageName).toBe(currentName)
          expect(editor.state.page).toBe(currentId)
          expect(editor.authoredDocument.pages.map(page => page.name)).toEqual(expectedNames)

          // Page identity, layer records, geometry and paints stay byte-for-byte intact.
          for (const page of beforePages) {
            const next = editor.authoredDocument.pages.find(item => item.id === page.id)
            expect(next).toEqual(page)
            const childId = page.children[0]
            expect(editor.authoredDocument.nodes[childId]).toEqual(beforeNodes[childId])
            expect(editor.authoredDocument.nodes[childId].transform).toEqual(beforeNodes[childId].transform)
            expect(editor.authoredDocument.nodes[childId].width).toBe(beforeNodes[childId].width)
            expect(editor.authoredDocument.nodes[childId].height).toBe(beforeNodes[childId].height)
          }
          expect(Object.keys(editor.authoredDocument.nodes).sort()).toEqual(Object.keys(beforeNodes).sort())

          if (state === 'reversed') {
            expect(editor.state.version).toBe(beforeVersion + 1)
            expect(editor.canUndo).toBe(true)
            expect(editor.canRedo).toBe(false)
            const sortedFd = encodeDocumentBinary(editor.authoredDocument)
            expect(sortedFd).not.toEqual(beforeFd)
            const roundTrip = validateDocument(decodeDocumentBinary(sortedFd))
            expect(roundTrip.pages.map(page => page.name)).toEqual(expectedNames)
            expect(roundTrip.nodes).toEqual(editor.authoredDocument.nodes)
            expect(roundTrip.pages.map(page => page.id)).toEqual(expectedNames.map(name => fixture.byName[name].id))
            editor.undo()
            expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
            expect(editor.state.page).toBe(currentId)
            expect(editor.canUndo).toBe(false)
            expect(editor.canRedo).toBe(true)
          } else {
            expect(editor.state.version).toBe(beforeVersion)
            expect(editor.canUndo).toBe(false)
            expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
          }
        }
      }
    }
  })

  it('exposes insertChild/appendChild membership on the document and pages with current-list indexes and atomic validation', async () => {
    const fixture = pagesFixture(['zebra', 'Page 10', 'Page 2'])
    const editor = makeEditor(fixture.doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const beforeVersion = editor.state.version

    const membership = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const root = figma.root
        const page = figma.currentPage
        const layer = page.children[0]
        figma.closePlugin(JSON.stringify({
          rootHasInsert: 'insertChild' in root,
          rootInsertType: typeof root.insertChild,
          rootHasAppend: 'appendChild' in root,
          rootAppendType: typeof root.appendChild,
          pageHasInsert: 'insertChild' in page,
          pageInsertType: typeof page.insertChild,
          layerHasInsert: 'insertChild' in layer,
          rootHasBackgrounds: 'backgrounds' in root,
        }))
      })()
    `))
    try {
      expect(JSON.parse(membership.closeMessage ?? '')).toEqual({
        rootHasInsert: true, rootInsertType: 'function',
        rootHasAppend: true, rootAppendType: 'function',
        pageHasInsert: true, pageInsertType: 'function',
        layerHasInsert: false,
        rootHasBackgrounds: false,
      })
    } finally { membership.close() }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)

    const reorder = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const root = figma.root
        const names = () => root.children.map(function (page) { return page.name })
        const [a, b, c] = root.children
        root.insertChild(3, a)
        const afterEnd = names()
        root.insertChild(1, a)
        const afterEarlier = names()
        root.insertChild(root.children.length, b)
        const afterAppend = names()
        const beforeUnknown = figma.currentPage.id
        let invalid = ''
        try { root.insertChild(root.children.length + 1, c) }
        catch (error) { invalid = String(error && error.message || error) }
        let nonPage = ''
        try { root.insertChild(0, figma.currentPage.children[0]) }
        catch (error) { nonPage = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({ afterEnd, afterEarlier, afterAppend, invalid, nonPage, current: figma.currentPage.id, beforeUnknown }))
      })()
    `))
    try {
      expect(JSON.parse(reorder.closeMessage ?? '')).toEqual({
        afterEnd: ['Page 10', 'Page 2', 'zebra'],
        afterEarlier: ['Page 10', 'zebra', 'Page 2'],
        afterAppend: ['zebra', 'Page 2', 'Page 10'],
        invalid: expect.stringContaining('invalid_value'),
        nonPage: expect.stringContaining('not_found'),
        current: fixture.byName.zebra.id,
        beforeUnknown: fixture.byName.zebra.id,
      })
    } finally { reorder.close() }
    const reorderReport = JSON.parse(reorder.closeMessage ?? '')
    expect(reorderReport.invalid).toContain('between 0 and 3')
    expect(editor.authoredDocument.pages.map(page => page.name)).toEqual(['zebra', 'Page 2', 'Page 10'])
    expect(editor.state.version).toBe(beforeVersion + 1)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)

    const append = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const moved = figma.root.appendChild(figma.root.children[0])
        figma.closePlugin(JSON.stringify({
          moved: moved.name,
          names: figma.root.children.map(function (page) { return page.name }),
        }))
      })()
    `))
    try {
      expect(JSON.parse(append.closeMessage ?? '')).toEqual({ moved: 'zebra', names: ['Page 10', 'Page 2', 'zebra'] })
    } finally { append.close() }
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)

    // Out-of-range errors are synchronous and leave no history or partial writes.
    const beforeCaughtVersion = editor.state.version
    const caught = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        let message = ''
        try { figma.root.insertChild(figma.root.children.length + 1, figma.root.children[0]) }
        catch (error) { message = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({ message }))
      })()
    `))
    try {
      const report = JSON.parse(caught.closeMessage ?? '') as { message: string }
      expect(report.message).toContain('invalid_value')
      expect(report.message).toContain('between 0 and 3')
    } finally { caught.close() }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.state.version).toBe(beforeCaughtVersion)
    expect(editor.canUndo).toBe(false)

    const atomicBefore = editor.state.version
    await expect(openPlugin(editor, await bundleFor('direct', `
      (function () {
        const root = figma.root
        root.insertChild(root.children.length, root.children[0])
        root.insertChild(root.children.length + 1, root.children[1])
        figma.closePlugin('must not commit')
      })()
    `))).rejects.toMatchObject({ code: 'invalid_value' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.state.version).toBe(atomicBefore)
    expect(editor.canUndo).toBe(false)

    // A page created in the same turn can be inserted into the current-list order.
    const createInsert = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const created = figma.createPage({ name: 'New Page', makeCurrent: false })
        figma.root.insertChild(0, created)
        figma.closePlugin(JSON.stringify({
          names: figma.root.children.map(function (page) { return page.name }),
          order: figma.root.children.map(function (page) { return page.id }),
          createdId: created.id,
          current: figma.currentPage.name,
        }))
      })()
    `))
    try {
      const report = JSON.parse(createInsert.closeMessage ?? '')
      expect(report.names).toEqual(['New Page', 'zebra', 'Page 10', 'Page 2'])
      expect(report.order[0]).toBe(report.createdId)
      expect(report.current).toBe('zebra')
    } finally { createInsert.close() }
    expect(editor.authoredDocument.pages.map(page => page.name)).toEqual(['New Page', 'zebra', 'Page 10', 'Page 2'])
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
  })

  it('keeps PageNode.insertChild on current-list indexes and denies page reordering in read-only permissions', async () => {
    const doc = blank('Page child insert #4524')
    const page = doc.pages[0]
    const specs: Array<[string, number, number]> = [['A', 10, 20], ['B', 40, 20], ['C', 70, 20]]
    const layers = specs.map(([name, x, y]) => {
      const layer = node('rectangle', x, y, 24, 18)
      layer.name = name
      doc.nodes[layer.id] = layer
      page.children.push(layer.id)
      return layer
    })
    const editor = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const beforeVersion = editor.state.version

    const run = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const page = figma.currentPage
        const [a, b, c] = page.children
        const names = () => page.children.map(function (item) { return item.name })
        page.insertChild(3, a)
        const afterEnd = names()
        page.insertChild(1, c)
        const afterSame = names()
        page.insertChild(2, b)
        const afterEarlier = names()
        let invalid = ''
        try { page.insertChild(page.children.length + 1, a) }
        catch (error) { invalid = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({
          afterEnd, afterSame, afterEarlier, invalid,
          transforms: page.children.map(function (item) { return [item.x, item.y] }),
        }))
      })()
    `))
    try {
      const report = JSON.parse(run.closeMessage ?? '')
      expect(report.afterEnd).toEqual(['B', 'C', 'A'])
      expect(report.afterSame).toEqual(['B', 'C', 'A'])
      expect(report.afterEarlier).toEqual(['C', 'B', 'A'])
      expect(report.invalid).toContain('invalid_value')
      expect(report.invalid).toContain('between 0 and 3')
      expect(report.transforms).toEqual([[70, 20], [40, 20], [10, 20]])
    } finally { run.close() }
    expect(editor.authoredDocument.pages[0].children.map(id => editor.authoredDocument.nodes[id].name)).toEqual(['C', 'B', 'A'])
    for (const layer of layers) expect(editor.authoredDocument.nodes[layer.id].transform).toEqual(layer.transform)
    expect(editor.state.version).toBe(beforeVersion + 1)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)

    const beforeInspectVersion = editor.state.version
    const inspect = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const names = figma.root.children.map(function (page) { return page.name })
        let denied = ''
        try { figma.root.insertChild(0, figma.root.children[figma.root.children.length - 1]) }
        catch (error) { denied = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({ names, denied }))
      })()
    `, ['dev']), { mode: 'inspect' })
    try {
      expect(JSON.parse(inspect.closeMessage ?? '')).toEqual({
        names: ['页面 1'],
        denied: expect.stringContaining('permission_denied'),
      })
    } finally { inspect.close() }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.state.version).toBe(beforeInspectVersion)
    expect(editor.canUndo).toBe(false)
  })
})
