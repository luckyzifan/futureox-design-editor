import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument = blank('Root find #4422')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function rootFindDoc() {
  const doc = blank('Root find #4422')
  const page1 = doc.pages[0]
  page1.name = 'Page 1'
  const page2 = { ...blank('Page 2').pages[0], name: 'Page 2' }
  doc.pages.push(page2)

  const outer = node('frame', 0, 0, 120, 80)
  outer.name = 'Selected Nested Frame'
  const inner = node('rectangle', 8, 8, 40, 24)
  inner.name = 'Inner Target'
  outer.children.push(inner.id)

  const secondRoot = node('frame', 160, 0, 100, 60)
  secondRoot.name = 'Second Page Frame'
  const deep = node('frame', 12, 12, 32, 32)
  deep.name = 'Deep Target'
  secondRoot.children.push(deep.id)

  for (const item of [outer, inner, secondRoot, deep]) doc.nodes[item.id] = item
  page1.children.push(outer.id)
  page2.children.push(secondRoot.id)
  return { doc, outerId: outer.id, page1Id: page1.id, page2Id: page2.id }
}

function figmaZip(code: string) {
  return zipSync({
    'manifest.json': strToU8(JSON.stringify({
      name: 'Reattach Instance style',
      id: 'test.figma.root-find-4422',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
    })),
    'code.js': strToU8(code),
  })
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

describe('Figma root document find regressions (#4422)', () => {
  it('returns no-match results and finds nested nodes across pages without FIND_LIMIT errors', async () => {
    const { doc, outerId, page1Id, page2Id } = rootFindDoc()
    const editor = makeEditor(doc)
    const run = await openPlugin(editor, pluginBundleFromZip(figmaZip(`
      const missingOne = figma.root.findOne(n => n.name === 'Missing Component')
      const missingAll = figma.root.findAll(n => n.name === 'Missing Component')
      const missingCriteria = figma.root.findAllWithCriteria({ types: ['COMPONENT'] })
      const matchedOne = figma.root.findOne(n => n.name === 'Deep Target')
      const matchedAll = figma.root.findAll(n => n.type === 'FRAME')
      figma.closePlugin(JSON.stringify({
        missingOne: missingOne && missingOne.name,
        missingAll: missingAll.length,
        missingCriteria: missingCriteria.length,
        matchedOne: matchedOne && matchedOne.name,
        matchedAll: matchedAll.map(n => n.name),
        pageOrder: figma.root.findAll(n => n.type === 'PAGE').map(p => p.id),
      }))
    `)))
    try {
      const report = JSON.parse(run.closeMessage)
      expect(report.missingOne).toBeNull()
      expect(report.missingAll).toBe(0)
      expect(report.missingCriteria).toBe(0)
      expect(report.matchedOne).toBe('Deep Target')
      expect(report.matchedAll).toEqual(['Selected Nested Frame', 'Second Page Frame', 'Deep Target'])
      expect(report.pageOrder).toEqual([page1Id, page2Id])
    } finally {
      run.close()
    }

    // Selecting a nested frame and searching the whole document for a same-name
    // component returns null instead of throwing a FIND_LIMIT ReferenceError.
    const flowCode = `
      const selection = figma.currentPage.selection
      let processed = 0
      let skipped = 0
      for (const node of selection) {
        const component = figma.root.findOne(n => n.type === 'COMPONENT' && n.name === node.name)
        if (component) processed += 1
        else skipped += 1
      }
      figma.closePlugin(processed + ' processed, ' + skipped + ' skipped')
    `
    editor.select([outerId])
    const zipRun = await openPlugin(editor, pluginBundleFromZip(figmaZip(flowCode)))
    try {
      expect(zipRun.closeMessage).toBe('0 processed, 1 skipped')
    } finally {
      zipRun.close()
    }
    const folderEntries = {
      'manifest.json': strToU8(JSON.stringify({
        name: 'Reattach Instance style',
        id: 'test.figma.root-find-4422',
        api: '1.0.0',
        main: 'code.js',
        editorType: ['figma'],
      })),
      'code.js': strToU8(flowCode),
    }
    const folderRun = await openPlugin(editor, await pluginBundleFromFiles(folderFiles(folderEntries)))
    try {
      expect(folderRun.closeMessage).toBe('0 processed, 1 skipped')
    } finally {
      folderRun.close()
    }
  })

  it('applies the host-narrowed findNodes limit to root findAll and findOne and fails closed on overflow', async () => {
    const { doc } = rootFindDoc()
    const editor = makeEditor(doc)
    // 2 pages + 4 scene nodes (outer, inner, secondRoot, deep) = 6 visited nodes.
    const code = `
      function capture(run) {
        try { return { ok: true, value: run() } }
        catch (error) { return { ok: false, message: String(error && error.message || error) } }
      }
      const allResult = capture(() => figma.root.findAll().length)
      const missingResult = capture(() => figma.root.findOne(() => false))
      const hitResult = capture(() => figma.root.findOne(n => n.name === 'Deep Target').name)
      figma.closePlugin(JSON.stringify({ allResult, missingResult, hitResult }))
    `
    const withinLimit = await openPlugin(editor, pluginBundleFromZip(figmaZip(code)), { limits: { findNodes: 6 } })
    try {
      expect(JSON.parse(withinLimit.closeMessage)).toEqual({
        allResult: { ok: true, value: 6 },
        missingResult: { ok: true, value: null },
        hitResult: { ok: true, value: 'Deep Target' },
      })
    } finally {
      withinLimit.close()
    }

    const narrowed = await openPlugin(editor, pluginBundleFromZip(figmaZip(code)), { limits: { findNodes: 5 } })
    try {
      const report = JSON.parse(narrowed.closeMessage)
      expect(report.allResult).toEqual({ ok: false, message: expect.stringContaining('plugin_limit') })
      expect(report.allResult.message).toContain('5')
      expect(report.missingResult).toEqual({ ok: false, message: expect.stringContaining('plugin_limit') })
      expect(report.missingResult.message).toContain('5')
      expect(report.hitResult).toEqual({ ok: false, message: expect.stringContaining('plugin_limit') })
    } finally {
      narrowed.close()
    }

    // Uncaught overflow surfaces as a structured PluginApiError code.
    await expect(openPlugin(editor, pluginBundleFromZip(figmaZip('figma.root.findAll()')), {
      limits: { findNodes: 5 },
    })).rejects.toMatchObject({ code: 'plugin_limit' })
  })

  it('re-reads reparented children during a find callback and keeps the plugin undo boundary', async () => {
    const { doc, outerId } = rootFindDoc()
    const editor = makeEditor(doc)
    const before = editor.authoredDocument.nodes[outerId].children
    const run = await openPlugin(editor, pluginBundleFromZip(figmaZip(
      "const target = figma.root.findOne(n => n.name === 'Selected Nested Frame');" +
      "const list = figma.root.findAll(n => {" +
      "  if (n === target) { const layer = figma.createRectangle(); layer.name = 'Inserted During Find'; target.appendChild(layer); }" +
      "  return true;" +
      "});" +
      "const seen = list.filter(n => n.name === 'Inserted During Find');" +
      "figma.closePlugin(JSON.stringify({ count: seen.length, sameProxy: seen[0] === target.children[1], children: target.children.map(n => n.name) }));",
    )))
    try {
      expect(JSON.parse(run.closeMessage)).toEqual({
        count: 1,
        sameProxy: true,
        children: ['Inner Target', 'Inserted During Find'],
      })
      expect(editor.authoredDocument.nodes[outerId].children).toHaveLength(2)
      expect(editor.canUndo).toBe(true)
      editor.undo()
      expect(editor.authoredDocument.nodes[outerId].children).toEqual(before)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(editor.authoredDocument.nodes[outerId].children).toHaveLength(2)
    } finally {
      run.close()
    }
  })
})
