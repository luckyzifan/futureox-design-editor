import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/community/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function fixtureFiles(directory: string, names: readonly string[]): PluginFile[] {
  return names.map(name => {
    const path = join(fixtureRoot, directory, name)
    const text = readFileSync(path, 'utf8')
    return { name, size: Buffer.byteLength(text), text: async () => text }
  })
}

function componentNode(index: number, x: number, y: number, width = 80, height = 60) {
  const master = node('frame', x, y, width, height)
  master.name = `Icon ${index}`
  master.component = { variants: {}, properties: {} }
  return master
}

function addComponent(doc: DesignDocument, parentId: string, master: ReturnType<typeof node>, index?: number) {
  doc.nodes[master.id] = master
  for (let child = 0; child < 2; child++) {
    const layer = node('rectangle', child * 12, child * 8, 24, 24)
    layer.name = `Layer ${child}`
    doc.nodes[layer.id] = layer
    master.children.push(layer.id)
  }
  if (parentId.startsWith('page:')) {
    const page = doc.pages.find(item => item.id === parentId.slice(5))!
    if (index === undefined) page.children.push(master.id)
    else page.children.splice(index, 0, master.id)
  } else {
    const parent = doc.nodes[parentId]
    if (index === undefined) parent.children.push(master.id)
    else parent.children.splice(index, 0, master.id)
  }
}

/** Scaled Eva-like fixture: a Symbols page with an existing master and stray
 * masters both at page root and nested inside frames. */
function scaledComponentDocument(rootMasters = 30, nestedFrames = 3, perFrame = 4) {
  const doc = blank('Component Page 4909')
  const workPage = doc.pages[0]
  workPage.name = 'Page 1'
  const symbols = { ...blank('Symbols').pages[0], name: 'Symbols' }
  doc.pages.push(symbols)
  const existing = componentNode(0, 40, 60, 100, 50)
  existing.name = 'Existing'
  addComponent(doc, `page:${symbols.id}`, existing)
  symbols.children = [existing.id]
  let serial = 1
  for (let index = 0; index < nestedFrames; index++) {
    const frame = node('frame', 900 + index * 220, 40, 200, 300)
    frame.name = `Nested ${index}`
    doc.nodes[frame.id] = frame
    workPage.children.push(frame.id)
    for (let child = 0; child < perFrame; child++) {
      const master = componentNode(serial, child * 45, child * 70, 40 + serial % 30, 30 + serial % 20)
      addComponent(doc, frame.id, master)
      serial += 1
      // Mix a root master after the frame to exercise pre-order discovery.
      if (child === 0 && index < rootMasters) {
        const root = componentNode(serial, (serial % 20) * 90, Math.floor(serial / 20) * 70 + 450, 50 + serial % 25, 40 + serial % 15)
        addComponent(doc, `page:${workPage.id}`, root)
        serial += 1
      }
    }
  }
  for (let index = 0; index < rootMasters; index++) {
    const master = componentNode(serial, (serial % 22) * 85 + 20, Math.floor(serial / 22) * 65 + 800, 45 + serial % 30, 35 + serial % 20)
    addComponent(doc, `page:${workPage.id}`, master)
    serial += 1
  }
  return { doc, workPage, symbols, existing }
}

function collectOrder(doc: DesignDocument): string[] {
  const order: string[] = []
  const visit = (id: string) => {
    const item = doc.nodes[id]
    if (!item) return
    if (item.component) order.push(id)
    for (const child of item.children) visit(child)
  }
  for (const page of doc.pages) for (const id of page.children) visit(id)
  return order
}

function boxOf(doc: DesignDocument, id: string) {
  const item = doc.nodes[id]
  const t = item.transform
  const points = [0, item.width].flatMap(x => [0, item.height].map(y => ({
    x: t[0] * x + t[2] * y + t[4], y: t[1] * x + t[3] * y + t[5],
  })))
  const minX = Math.min(...points.map(p => p.x)), maxX = Math.max(...points.map(p => p.x))
  const minY = Math.min(...points.map(p => p.y)), maxY = Math.max(...points.map(p => p.y))
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function unionBoxes(boxes: Array<{ x: number; y: number; width: number; height: number }>) {
  const minX = Math.min(...boxes.map(box => box.x)), minY = Math.min(...boxes.map(box => box.y))
  const maxX = Math.max(...boxes.map(box => box.x + box.width)), maxY = Math.max(...boxes.map(box => box.y + box.height))
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

describe('Figma Component Page collect on large documents (#4909)', () => {
  it('collects scaled stray masters in one commit with exact placement, undo/redo and cold FD reopen', async () => {
    const { doc, workPage, existing } = scaledComponentDocument()
    const editor = makeEditor(doc)
    const before = editor.authoredDocument
    const beforeBytes = encodeDocumentBinary(before)
    const masters = collectOrder(before).filter(id => before.nodes[id].component && before.nodes[id].id !== existing.id)
    expect(masters.length).toBeGreaterThan(35)
    const masterInfo = new Map(masters.map(id => {
      const parentId = before.pages.find(page => page.children.includes(id))?.id
        ?? Object.values(before.nodes).find(item => item.children.includes(id))?.id
      const parent = before.pages.find(page => page.id === parentId) ?? before.nodes[parentId!]
      const children = (parent as { children: string[] }).children
      return [id, {
        parentId: parentId!,
        index: children.indexOf(id),
        parentLength: children.length,
        node: { ...before.nodes[id], transform: [...before.nodes[id].transform] },
      }]
    }))
    const bundle = await pluginBundleFromFiles(fixtureFiles('component-to-page', ['manifest.json', 'code.js', 'ui.html']))
    const started = performance.now()
    const run = await openPlugin(editor, bundle, { command: 'collect' })
    const elapsed = performance.now() - started
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe(`Successfully moved ${masters.length} components.`)
      // Structural churn is coalesced into one authoritative plugin commit.
      expect(run.flushes).toBe(1)
      expect(editor.state.version).toBe(1)
      expect(elapsed).toBeLessThan(20_000)
      const after = editor.authoredDocument
      const afterBytes = encodeDocumentBinary(after)
      const symbolsAfter = after.pages.find(page => page.name === 'Symbols')!
      expect(symbolsAfter.children).toEqual([existing.id, ...masters])
      // Exact placement matches the plugin's group-bounds layout loop.
      let cursor = boxOf(before, existing.id)
      for (const id of masters) {
        const master = masterInfo.get(id)!
        const x = cursor.x + cursor.width + 24
        const y = cursor.y
        const placed = after.nodes[id]
        expect(placed.kind).toBe('frame')
        expect(placed.component).toBeTruthy()
        expect(placed.transform[4]).toBeCloseTo(x, 6)
        expect(placed.transform[5]).toBeCloseTo(y, 6)
        cursor = unionBoxes([cursor, { x, y, width: master.node.width, height: master.node.height }])
        // The instance replaces the master at its original parent slot.
        const parent = after.pages.find(page => page.id === master.parentId) ?? after.nodes[master.parentId]
        const siblings = (parent as { children: string[] }).children
        expect(siblings).toHaveLength(master.parentLength)
        const instance = after.nodes[siblings[master.index]]
        expect(instance.instance?.componentId).toBe(id)
        expect(instance.transform[4]).toBeCloseTo(master.node.transform[4], 6)
        expect(instance.transform[5]).toBeCloseTo(master.node.transform[5], 6)
        expect(instance.width).toBeCloseTo(master.node.width, 6)
        expect(instance.height).toBeCloseTo(master.node.height, 6)
        expect(siblings).not.toContain(id)
      }
      // Existing master is restored to its original place, with no transient group left on either page.
      expect(after.nodes[existing.id].transform[4]).toBeCloseTo(40, 6)
      expect(after.nodes[existing.id].transform[5]).toBeCloseTo(60, 6)
      for (const id of [...symbolsAfter.children, ...workPage.children]) expect(after.nodes[id].kind).not.toBe('group')
      expect(Object.values(after.nodes).filter(item => item.kind === 'group' && item.children.length === 0)).toHaveLength(0)
      // One native undo entry reverses the full collect, and redo restores it.
      expect(editor.canUndo).toBe(true)
      expect(editor.undo()?.status).toBe('committed')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
      expect(editor.canUndo).toBe(false)
      expect(editor.redo()?.status).toBe('committed')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBytes)
      // Cold FD reopen preserves placement, component links and instance ownership.
      const reopened = validateDocument(decodeDocumentBinary(afterBytes))
      expect(reopened.pages.find(page => page.name === 'Symbols')!.children).toEqual([existing.id, ...masters])
      for (const id of masters) {
        const master = masterInfo.get(id)!
        const parent = reopened.pages.find(page => page.id === master.parentId) ?? reopened.nodes[master.parentId]
        const siblings = (parent as { children: string[] }).children
        const instance = reopened.nodes[siblings[master.index]]
        expect(instance.instance?.componentId).toBe(id)
        expect(instance.transform[4]).toBeCloseTo(master.node.transform[4], 6)
        expect(instance.transform[5]).toBeCloseTo(master.node.transform[5], 6)
        expect(reopened.nodes[id].component).toBeTruthy()
        expect(reopened.nodes[id].transform[4]).toBeCloseTo(after.nodes[id].transform[4], 6)
        expect(reopened.nodes[id].transform[5]).toBeCloseTo(after.nodes[id].transform[5], 6)
      }
    } finally {
      run.close()
    }
  }, 60_000)

  it('host abort during a long collect turn discards staged structural work atomically', async () => {
    const { doc } = scaledComponentDocument(24, 2, 3)
    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const beforePages = editor.authoredDocument.pages.map(page => page.name)
    const beforeVersion = editor.state.version
    const code = readFileSync(join(fixtureRoot, 'component-to-page', 'code.js'), 'utf8').replace(/\r\n/g, '\n').replace(
      'componentNodes.forEach(node => {\n            replaceWithInstanceAndMove(node);\n            componentCount++;\n        });',
      "componentNodes.forEach(node => {\n            replaceWithInstanceAndMove(node);\n            componentCount++;\n            figma.notify('progress ' + componentCount);\n        });",
    )
    expect(code).toContain("figma.notify('progress ' + componentCount)")
    const abort = new AbortController()
    let notifications = 0
    const failure = await openPlugin(editor, {
      manifest: parsePluginManifest({
        name: 'Component Page', id: 'local.test.component-to-page.abort', api: '1.0.0', main: 'code.js', ui: 'ui.html',
        editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
      }),
      main: code,
      ui: null,
    }, {
      command: 'collect',
      signal: abort.signal,
      onNotify: () => {
        notifications += 1
        if (notifications === 3) abort.abort()
      },
    }).then(() => null, (error: unknown) => error)
    expect(failure).toMatchObject({ name: 'AbortError' })
    expect(notifications).toBeGreaterThanOrEqual(3)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    expect(editor.authoredDocument.pages.map(page => page.name)).toEqual(beforePages)
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.canUndo).toBe(false)
  }, 30_000)

  it('keeps same-turn edits to a new instance and its generated children across reads and cold reopen', async () => {
    const editor = makeEditor(blank('New instance overrides'))
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({
        name: 'Instance overrides', id: 'local.test.instance-overrides', api: '1.0.0', main: 'code.js',
        editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
      })),
      'code.js': strToU8(`
        const component = figma.createComponent()
        component.name = 'Badge'
        const swatch = figma.createRectangle()
        swatch.name = 'Swatch'
        component.appendChild(swatch)
        const instance = component.createInstance()
        instance.name = 'Badge Instance'
        const generated = instance.children[0]
        generated.name = 'Swatch Override'
        generated.opacity = 0.4
        const seen = figma.currentPage.findOne(n => n.name === 'Badge Instance')
        figma.closePlugin(JSON.stringify({
          name: seen && seen.name,
          childName: seen && seen.children[0] && seen.children[0].name,
          opacity: seen && seen.children[0] && seen.children[0].opacity,
        }))
      `),
    })))
    try {
      expect(JSON.parse(run.closeMessage)).toEqual({
        name: 'Badge Instance', childName: 'Swatch Override', opacity: 0.4,
      })
      const after = editor.authoredDocument
      const instance = Object.values(after.nodes).find(item => item.instance && !item.instanceOrigin)!
      const child = Object.values(after.nodes).find(item => item.instanceOrigin?.owner === instance.id)!
      expect(instance.name).toBe('Badge Instance')
      expect(instance.instance?.overrides.$root?.name).toBe('Badge Instance')
      expect(child.name).toBe('Swatch Override')
      expect(child.opacity).toBe(0.4)
      expect(instance.instance?.overrides[child.instanceOrigin!.key]).toMatchObject({
        name: 'Swatch Override', opacity: 0.4,
      })
      const reopened = decodeDocumentBinary(encodeDocumentBinary(after)) as DesignDocument
      expect(reopened.nodes[instance.id].name).toBe('Badge Instance')
      expect(reopened.nodes[child.id].name).toBe('Swatch Override')
      expect(reopened.nodes[child.id].opacity).toBe(0.4)
      expect(editor.undo()?.status).toBe('committed')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    } finally {
      run.close()
    }
  }, 30_000)

  it('re-reads reparented children during a root.findAll callback with stable proxy identity and one undo', async () => {
    const doc = blank('Find callback mutation')
    const outer = node('frame', 0, 0, 200, 160)
    outer.name = 'Outer'
    const inner = node('frame', 10, 10, 100, 80)
    inner.name = 'Inner Target'
    const nested = node('rectangle', 4, 4, 20, 12)
    nested.name = 'Inner Target'
    inner.children.push(nested.id)
    outer.children.push(inner.id)
    doc.nodes[outer.id] = outer
    doc.nodes[inner.id] = inner
    doc.nodes[nested.id] = nested
    doc.pages[0].children.push(outer.id)
    const editor = makeEditor(doc)
    const run = await openPlugin(editor, pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({
        name: 'Find callback', id: 'local.test.find-callback', api: '1.0.0', main: 'code.js',
        editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
      })),
      'code.js': strToU8(`
        const target = figma.root.findOne(n => n.name === 'Inner Target')
        const list = figma.root.findAll(n => {
          if (n === target) {
            const layer = figma.createRectangle()
            layer.name = 'Inserted During Find'
            target.appendChild(layer)
          }
          return true
        })
        const seen = list.filter(n => n.name === 'Inserted During Find')
        figma.closePlugin(JSON.stringify({
          count: seen.length,
          sameProxy: seen[0] === target.children[1],
          children: target.children.map(child => child.name),
        }))
      `),
    })))
    try {
      expect(JSON.parse(run.closeMessage)).toEqual({
        count: 1,
        sameProxy: true,
        children: ['Inner Target', 'Inserted During Find'],
      })
      expect(editor.authoredDocument.nodes[inner.id].children).toHaveLength(2)
      expect(editor.canUndo).toBe(true)
      editor.undo()
      expect(editor.authoredDocument.nodes[inner.id].children).toEqual([nested.id])
      editor.redo()
      expect(editor.authoredDocument.nodes[inner.id].children).toHaveLength(2)
    } finally {
      run.close()
    }
  })
})
