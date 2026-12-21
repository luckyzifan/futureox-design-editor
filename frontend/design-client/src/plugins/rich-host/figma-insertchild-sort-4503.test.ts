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

const manifest = parsePluginManifest({
  name: 'Sort Layers 1.4.0 regression',
  id: 'local.test.figma.sort-layers-4503',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
  networkAccess: { allowedDomains: ['none'] },
  menu: [
    { name: 'Sort by name', command: 'name' },
    { name: 'Sort by X', command: 'x' },
    { name: 'Sort by Y', command: 'y' },
    { name: 'Reverse', command: 'reverse' },
  ],
})

function manifestJson() {
  return {
    name: 'Sort Layers 1.4.0 regression',
    id: 'local.test.figma.sort-layers-4503',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
    menu: [
      { name: 'Sort by name', command: 'name' },
      { name: 'Sort by X', command: 'x' },
      { name: 'Sort by Y', command: 'y' },
      { name: 'Reverse', command: 'reverse' },
    ],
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

async function bundleFor(format: 'zip' | 'folder' | 'direct', main: string): Promise<PluginBundle> {
  if (format === 'direct') return { manifest, main, ui: null }
  if (format === 'zip') {
    return pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify(manifestJson())),
      'code.js': strToU8(main),
    }))
  }
  return pluginBundleFromFiles(folderFiles({
    'manifest.json': strToU8(JSON.stringify(manifestJson())),
    'code.js': strToU8(main),
  }))
}

const sortMain = `
(function () {
  const selection = figma.currentPage.selection.slice()
  if (selection.length === 0) { figma.closePlugin('Select two or more layers'); return }
  const parent = selection[0].parent
  if (!parent) { figma.closePlugin('Select two or more layers'); return }
  for (const layer of selection) {
    if (!layer.parent || layer.parent.id !== parent.id) {
      figma.closePlugin('Select two or more layers'); return
    }
  }
  const idsBefore = parent.children.map(function (layer) { return layer.id })
  let insertIndex = -1
  for (const layer of selection) {
    const at = idsBefore.indexOf(layer.id)
    if (at > insertIndex) insertIndex = at
  }
  insertIndex += 1
  const ordered = selection.slice()
  if (figma.command === 'name') {
    ordered.sort(function (a, b) {
      return b.name.toLowerCase().localeCompare(a.name.toLowerCase(), undefined, { numeric: true })
    })
  } else if (figma.command === 'x') {
    ordered.sort(function (a, b) {
      return (b.x - a.x) || (b.y - a.y) || b.name.toLowerCase().localeCompare(a.name.toLowerCase())
    })
  } else if (figma.command === 'y') {
    ordered.sort(function (a, b) {
      return (b.y - a.y) || (b.x - a.x) || b.name.toLowerCase().localeCompare(a.name.toLowerCase())
    })
  } else if (figma.command === 'reverse') {
    ordered.reverse()
  }
  for (const layer of ordered) parent.insertChild(insertIndex, layer)
  figma.closePlugin('done')
})()
`

const readMain = (frameId: string) => `
(function () {
  const frame = figma.getNodeById(${JSON.stringify(frameId)})
  figma.closePlugin(JSON.stringify({
    children: frame.children.map(function (layer) { return layer.id }),
    names: frame.children.map(function (layer) { return layer.name }),
    allInFrame: frame.children.every(function (layer) { return layer.parent && layer.parent.id === frame.id }),
  }))
})()
`

interface SortFixture {
  doc: DesignDocument
  frame: DesignNode
  base: DesignNode
  charlie: DesignNode
  alpha: DesignNode
  divider: DesignNode
  bravo: DesignNode
  top: DesignNode
}

function sortFixture(): SortFixture {
  const doc = blank('Sort Layers #4503')
  const frame = node('frame', 20, 30, 640, 420)
  frame.name = 'Board'
  const specs: Array<[string, number, number, string]> = [
    ['Base', 7, 11, '#334155'],
    ['Charlie', 30, 30, '#ef4444'],
    ['Alpha', 10, 50, '#22c55e'],
    ['Divider', 90, 5, '#eab308'],
    ['Bravo', 50, 20, '#3b82f6'],
    ['Top', 120, 60, '#a855f7'],
  ]
  const layers: DesignNode[] = specs.map(([name, x, y, color]) => {
    const layer = node('rectangle', x, y, 48, 32)
    layer.name = name
    layer.fills = [paint(color)]
    doc.nodes[layer.id] = layer
    frame.children.push(layer.id)
    return layer
  })
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  return {
    doc, frame,
    base: layers[0], charlie: layers[1], alpha: layers[2],
    divider: layers[3], bravo: layers[4], top: layers[5],
  }
}

function expectedSortOrder(children: string[], selectedIds: string[], orderedIds: string[]) {
  const selected = new Set(selectedIds)
  const split = Math.max(...selectedIds.map(id => children.indexOf(id))) + 1
  return [
    ...children.slice(0, split).filter(id => !selected.has(id)),
    ...orderedIds,
    ...children.slice(split),
  ]
}

function snapshotGeometry(doc: DesignDocument) {
  const result = new Map<string, { transform: number[]; width: number; height: number }>()
  for (const item of Object.values(doc.nodes)) {
    result.set(item.id, { transform: [...item.transform], width: item.width, height: item.height })
  }
  return result
}

describe('Figma insertChild Sort Layers regression (#4503)', () => {
  it('sorts and reverses selected same-parent siblings through ZIP and folder bundles with fixed unselected siblings, unchanged coordinates, cold FD read, and one undo', async () => {
    const commands = ['name', 'x', 'y', 'reverse'] as const
    for (const format of ['zip', 'folder'] as const) {
      for (const command of commands) {
        const fixture = sortFixture()
        const editor = makeEditor(fixture.doc)
        const selected = [fixture.charlie, fixture.alpha, fixture.bravo]
        const selectedIds = selected.map(layer => layer.id)
        editor.select(selectedIds)
        const beforeFd = encodeDocumentBinary(editor.authoredDocument)
        const beforeVersion = editor.state.version
        const beforeGeometry = snapshotGeometry(editor.authoredDocument)
        const childrenBefore = [...fixture.frame.children]
        const orderedByCommand: Record<typeof command, string[]> = {
          name: [fixture.charlie.id, fixture.bravo.id, fixture.alpha.id],
          x: [fixture.bravo.id, fixture.charlie.id, fixture.alpha.id],
          y: [fixture.alpha.id, fixture.charlie.id, fixture.bravo.id],
          reverse: [fixture.bravo.id, fixture.alpha.id, fixture.charlie.id],
        }
        const expected = expectedSortOrder(childrenBefore, selectedIds, orderedByCommand[command])

        const run = await openPlugin(editor, await bundleFor(format, sortMain), { command })
        try {
          expect(run.closeMessage).toBe('done')
          expect(editor.state.version).toBe(beforeVersion + 1)
          expect(editor.canUndo).toBe(true)
          expect(editor.authoredDocument.nodes[fixture.frame.id].children).toEqual(expected)
          expect(editor.authoredDocument.nodes[fixture.frame.id].kind).toBe('frame')
          expect(editor.authoredDocument.pages[0].children).toEqual([fixture.frame.id])
          expect(Object.keys(editor.authoredDocument.nodes).sort()).toEqual(Object.keys(fixture.doc.nodes).sort())
          // The unselected tail sibling keeps its exact position above the sorted block.
          expect(editor.authoredDocument.nodes[fixture.frame.id].children.at(-1)).toBe(fixture.top.id)
          expect(editor.authoredDocument.nodes[fixture.frame.id].children.slice(0, 2)).toEqual([fixture.base.id, fixture.divider.id])
          for (const [id, geometry] of beforeGeometry) {
            const after = editor.authoredDocument.nodes[id]
            expect(after.transform, id).toEqual(geometry.transform)
            expect(after.width, id).toBe(geometry.width)
            expect(after.height, id).toBe(geometry.height)
          }

          const after = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
          expect(after.nodes[fixture.frame.id].children).toEqual(expected)
          const coldEditor = makeEditor(after)
          const coldRun = await openPlugin(coldEditor, await bundleFor(format, readMain(fixture.frame.id)))
          try {
            expect(JSON.parse(coldRun.closeMessage ?? '')).toEqual({
              children: expected,
              names: expected.map(id => after.nodes[id].name),
              allInFrame: true,
            })
          } finally { coldRun.close() }

          editor.undo()
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
          expect(editor.canUndo).toBe(false)
          expect(editor.canRedo).toBe(true)
        } finally {
          run.close()
        }
      }
    }
  })

  it('accepts the end position for three selected siblings on a page across all four commands and both package formats', async () => {
    const specs: Array<[string, number, number]> = [
      ['Bravo', 30, 30],
      ['Alpha', 10, 40],
      ['Charlie', 20, 10],
    ]
    const expectedByCommand: Record<'name' | 'x' | 'y' | 'reverse', string[]> = {
      name: ['Charlie', 'Bravo', 'Alpha'],
      x: ['Bravo', 'Charlie', 'Alpha'],
      y: ['Alpha', 'Bravo', 'Charlie'],
      reverse: ['Charlie', 'Alpha', 'Bravo'],
    }
    for (const format of ['zip', 'folder'] as const) {
      for (const command of ['name', 'x', 'y', 'reverse'] as const) {
        const doc = blank('Sort Layers three siblings #4503')
        const layers = specs.map(([name, x, y]) => {
          const layer = node('rectangle', x, y, 30, 20)
          layer.name = name
          doc.nodes[layer.id] = layer
          doc.pages[0].children.push(layer.id)
          return layer
        })
        const editor = makeEditor(doc)
        editor.select(layers.map(layer => layer.id))
        const beforeFd = encodeDocumentBinary(editor.authoredDocument)
        const beforeTransforms = Object.fromEntries(layers.map(layer => [layer.id, [...layer.transform]]))
        const run = await openPlugin(editor, await bundleFor(format, sortMain), { command })
        try {
          expect(run.closeMessage).toBe('done')
          const children = editor.authoredDocument.pages[0].children
          expect(children.map(id => editor.authoredDocument.nodes[id].name)).toEqual(expectedByCommand[command])
          for (const layer of layers) expect(editor.authoredDocument.nodes[layer.id].transform).toEqual(beforeTransforms[layer.id])
          editor.undo()
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
          expect(editor.canUndo).toBe(false)
        } finally {
          run.close()
        }
      }
    }
  })

  it('accepts the legal end position, resolves current-list slots, and rejects only truly out-of-range indexes atomically', async () => {
    const fixture = sortFixture()
    const editor = makeEditor(fixture.doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const frameId = fixture.frame.id

    // insertChild appends at the legal end position equal to the current sibling count.
    const endRun = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const parent = figma.getNodeById(${JSON.stringify(frameId)})
        const child = figma.getNodeById(${JSON.stringify(fixture.charlie.id)})
        parent.insertChild(parent.children.length, child)
        figma.closePlugin(JSON.stringify(parent.children.map(function (layer) { return layer.id })))
      })()
    `))
    try {
      expect(JSON.parse(endRun.closeMessage ?? '')).toEqual([
        fixture.base.id, fixture.alpha.id, fixture.divider.id,
        fixture.bravo.id, fixture.top.id, fixture.charlie.id,
      ])
    } finally { endRun.close() }
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)

    // A slot before an unselected tail sibling keeps that sibling fixed at its index.
    const slotRun = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const parent = figma.getNodeById(${JSON.stringify(frameId)})
        const c = figma.getNodeById(${JSON.stringify(fixture.bravo.id)})
        const a = figma.getNodeById(${JSON.stringify(fixture.charlie.id)})
        parent.insertChild(5, c)
        const afterFirst = parent.children.map(function (layer) { return layer.id })
        parent.insertChild(5, a)
        const afterSecond = parent.children.map(function (layer) { return layer.id })
        figma.closePlugin(JSON.stringify({ afterFirst, afterSecond }))
      })()
    `))
    try {
      expect(JSON.parse(slotRun.closeMessage ?? '')).toEqual({
        afterFirst: [fixture.base.id, fixture.charlie.id, fixture.alpha.id, fixture.divider.id, fixture.bravo.id, fixture.top.id],
        afterSecond: [fixture.base.id, fixture.alpha.id, fixture.divider.id, fixture.bravo.id, fixture.charlie.id, fixture.top.id],
      })
    } finally { slotRun.close() }
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)

    // Out-of-range errors are synchronous, structured, leave no history, and abort the turn atomically.
    const caughtBeforeVersion = editor.state.version
    const caughtRun = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const parent = figma.getNodeById(${JSON.stringify(frameId)})
        const child = figma.getNodeById(${JSON.stringify(fixture.alpha.id)})
        let message = ''
        try { parent.insertChild(parent.children.length + 1, child) }
        catch (error) { message = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({ message }))
      })()
    `))
    try {
      const report = JSON.parse(caughtRun.closeMessage ?? '') as { message: string }
      expect(report.message).toContain('invalid_value')
      expect(report.message).toContain('between 0 and 6')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
      expect(editor.state.version).toBe(caughtBeforeVersion)
    } finally { caughtRun.close() }

    const atomicBeforeVersion = editor.state.version
    await expect(openPlugin(editor, await bundleFor('direct', `
      (function () {
        const parent = figma.getNodeById(${JSON.stringify(frameId)})
        parent.insertChild(parent.children.length, figma.getNodeById(${JSON.stringify(fixture.charlie.id)}))
        parent.insertChild(parent.children.length + 1, figma.getNodeById(${JSON.stringify(fixture.alpha.id)}))
        figma.closePlugin('must not commit')
      })()
    `))).rejects.toMatchObject({ code: 'invalid_value' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.version).toBe(atomicBeforeVersion)
  })

  it('keeps empty selections as a no-mutation notice across ZIP and folder commands in two rounds', async () => {
    for (const format of ['zip', 'folder'] as const) {
      const fixture = sortFixture()
      const editor = makeEditor(fixture.doc)
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)
      const beforeVersion = editor.state.version
      for (const command of ['name', 'x', 'y', 'reverse']) {
        for (let round = 0; round < 2; round += 1) {
          const run = await openPlugin(editor, await bundleFor(format, sortMain), { command })
          try {
            expect(run.closeMessage).toBe('Select two or more layers')
          } finally { run.close() }
        }
      }
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
      expect(editor.state.version).toBe(beforeVersion)
    }
  })
})
