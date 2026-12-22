import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, effect, node, paint, validateDocument, type DesignDocument } from '../../model'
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
    name: 'Clean Document 2.2.0 regression',
    id: 'local.test.figma.clean-document-4522',
    api: '1.0.0',
    main: 'code.js',
    editorType,
    networkAccess: { allowedDomains: ['none'] },
    menu: [{ name: 'Ungroup Single-Layer Groups', command: 'ungroup-single-node-groups' }],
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
        name: 'Clean Document 2.2.0 regression',
        id: 'local.test.figma.clean-document-4522',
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

function membershipFixture() {
  const doc = blank('Group backgrounds membership #4522')
  const page = doc.pages[0]
  page.background = '#336699'
  const emptyGroup = node('group', 10, 10, 60, 50)
  emptyGroup.name = 'Empty Group'
  emptyGroup.blend = 'pass-through'
  const filledGroup = node('group', 80, 10, 60, 50)
  filledGroup.name = 'Filled Group'
  filledGroup.blend = 'pass-through'
  filledGroup.fills = [paint('#ff0000')]
  const frame = node('frame', 150, 10, 80, 60)
  frame.name = 'Frame'
  frame.fills = [paint('#112233')]
  const component = node('frame', 240, 10, 80, 60)
  component.name = 'Component'
  component.component = { variants: {}, properties: {} }
  component.fills = [paint('#00aa88')]
  const componentSet = node('frame', 330, 10, 80, 60)
  componentSet.name = 'Component Set'
  componentSet.componentSet = true
  componentSet.fills = [paint('#445566')]
  const instance = node('frame', 420, 10, 80, 60)
  instance.name = 'Instance'
  instance.instance = { componentId: component.id, overrides: {}, propertyValues: {} }
  instance.fills = [paint('#778899')]
  const rectangle = node('rectangle', 10, 90, 40, 30)
  rectangle.name = 'Rectangle'
  rectangle.fills = [paint('#abcdef')]
  const section = node('section', 70, 90, 140, 80)
  section.name = 'Section'
  section.fills = [paint('#ddeeff')]
  const layers = [emptyGroup, filledGroup, frame, component, componentSet, instance, rectangle, section]
  for (const layer of layers) doc.nodes[layer.id] = layer
  page.children = layers.map(layer => layer.id)
  return { doc, ids: { emptyGroup: emptyGroup.id, filledGroup: filledGroup.id, frame: frame.id, component: component.id, componentSet: componentSet.id, instance: instance.id, rectangle: rectangle.id, section: section.id } }
}

function cleanDocumentFixture() {
  const doc = blank('Clean Document #4522')
  const page = doc.pages[0]
  page.name = 'Page 1'

  const leading = node('rectangle', 0, 0, 20, 20)
  leading.name = 'Leading'
  leading.fills = [paint('#111111')]

  const plainChild = node('rectangle', 12, 18, 40, 24)
  plainChild.name = 'Plain Child'
  plainChild.fills = [paint('#22c55e')]
  const plainGroup = node('group', 50, 60, 64, 60)
  plainGroup.name = 'Plain Group'
  plainGroup.blend = 'pass-through'
  plainGroup.fills = []
  plainGroup.children = [plainChild.id]

  const filledChild = node('rectangle', 4, 5, 14, 12)
  filledChild.name = 'Filled Child'
  filledChild.fills = [paint('#3b82f6')]
  const filledGroup = node('group', 120, 60, 64, 60)
  filledGroup.name = 'Filled Group'
  filledGroup.blend = 'pass-through'
  filledGroup.fills = [paint('#ef4444')]
  filledGroup.children = [filledChild.id]

  const normalChild = node('rectangle', 3, 4, 16, 10)
  normalChild.name = 'Normal Child'
  const normalGroup = node('group', 190, 60, 64, 60)
  normalGroup.name = 'Normal Group'
  normalGroup.blend = 'normal'
  normalGroup.fills = []
  normalGroup.children = [normalChild.id]

  const effectChild = node('rectangle', 6, 7, 18, 11)
  effectChild.name = 'Effect Child'
  const effectGroup = node('group', 260, 60, 64, 60)
  effectGroup.name = 'Effect Group'
  effectGroup.blend = 'pass-through'
  effectGroup.fills = []
  effectGroup.effects = [effect('shadow')]
  effectGroup.children = [effectChild.id]

  const multiA = node('rectangle', 2, 3, 10, 10)
  multiA.name = 'Multi A'
  const multiB = node('rectangle', 20, 3, 10, 10)
  multiB.name = 'Multi B'
  const multiGroup = node('group', 330, 60, 48, 30)
  multiGroup.name = 'Multi Group'
  multiGroup.blend = 'pass-through'
  multiGroup.fills = []
  multiGroup.children = [multiA.id, multiB.id]

  const nestedChild = node('rectangle', 5, 6, 20, 12)
  nestedChild.name = 'Nested Child'
  nestedChild.fills = [paint('#a855f7')]
  const nestedGroup = node('group', 10, 15, 44, 36)
  nestedGroup.name = 'Nested Group'
  nestedGroup.blend = 'pass-through'
  nestedGroup.fills = []
  nestedGroup.children = [nestedChild.id]
  const frame = node('frame', 300, 40, 180, 140)
  frame.name = 'Nested Frame'
  frame.fills = [paint('#ffffff')]
  frame.children = [nestedGroup.id]

  const trailing = node('rectangle', 10, 220, 30, 20)
  trailing.name = 'Trailing'
  trailing.fills = [paint('#999999')]

  const layers = [
    leading, plainChild, plainGroup, filledChild, filledGroup, normalChild, normalGroup,
    effectChild, effectGroup, multiA, multiB, multiGroup, nestedChild, nestedGroup, frame, trailing,
  ]
  for (const layer of layers) doc.nodes[layer.id] = layer
  page.children = [leading.id, plainGroup.id, filledGroup.id, normalGroup.id, effectGroup.id, multiGroup.id, frame.id, trailing.id]
  return { doc, ids: { plainGroup: plainGroup.id, filledGroup: filledGroup.id, normalGroup: normalGroup.id, effectGroup: effectGroup.id, multiGroup: multiGroup.id, frame: frame.id, plainChild: plainChild.id, nestedChild: nestedChild.id, nestedGroup: nestedGroup.id, leading: leading.id, trailing: trailing.id, filledChild: filledChild.id, normalChild: normalChild.id } }
}

const cleanDocumentMain = `
(function () {
  function isSingleLayerGroup(node) {
    return node.type === 'GROUP' &&
      node.children.length === 1 &&
      node.backgrounds.length === 0 &&
      node.blendMode === 'PASS_THROUGH' &&
      'constraints' in node === false &&
      node.effects.length === 0 &&
      node.exportSettings.length === 0
  }
  function ungroupSingleNodeGroup(node) {
    if (isSingleLayerGroup(node) === false) return false
    const parent = node.parent
    if (parent === null) return false
    const index = parent.children.indexOf(node)
    if ('children' in node) {
      const child = node.children[0]
      const selection = figma.currentPage.selection
      if (selection.indexOf(node) !== -1) {
        const nextSelection = selection.filter(function (item) { return item.id !== node.id })
        nextSelection.push(child)
        figma.currentPage.selection = nextSelection
      }
      parent.insertChild(index, child)
      return true
    }
    return false
  }
  function visit(node, fn, stop) {
    if (stop(node)) return
    const children = 'children' in node ? node.children.slice() : null
    fn(node)
    if (children) for (const child of children) visit(child, fn, stop)
  }
  const selection = figma.currentPage.selection
  const nodes = selection.length ? selection.slice() : figma.currentPage.children.slice()
  const dissolved = []
  const skipped = []
  for (const node of nodes) {
    visit(node, function (item) {
      if (item.type !== 'GROUP') return
      const entryName = item.name
      if (ungroupSingleNodeGroup(item) === true) dissolved.push(entryName)
      else skipped.push(entryName)
    }, function (item) { return item.type === 'INSTANCE' })
  }
  const frame = figma.currentPage.children.find(function (item) { return item.type === 'FRAME' })
  const plainChild = figma.currentPage.children.find(function (item) { return item.name === 'Plain Child' })
  const nestedChild = frame && frame.children.find(function (item) { return item.name === 'Nested Child' })
  const box = function (item) {
    if (!item) return null
    const bounds = item.absoluteBoundingBox
    return [bounds.x, bounds.y, bounds.width, bounds.height]
  }
  figma.ui.postMessage({
    dissolved: dissolved,
    skipped: skipped,
    pageChildren: figma.currentPage.children.map(function (item) { return item.name }),
    frameChildren: frame ? frame.children.map(function (item) { return item.name }) : [],
    selection: figma.currentPage.selection.map(function (item) { return item.name }),
    plainBox: box(plainChild),
    nestedBox: box(nestedChild),
    plainGroupGone: figma.currentPage.children.every(function (item) { return item.name !== 'Plain Group' }),
    nestedGroupGone: !!frame && frame.children.every(function (item) { return item.name !== 'Nested Group' }),
  })
  figma.closePlugin('done')
})()
`

describe('Figma GroupNode.backgrounds compatibility (#4522)', () => {
  it('exposes scene-container backgrounds and the PageNode canvas paint without writes', async () => {
    const { doc, ids } = membershipFixture()
    const editor = makeEditor(doc)
    const before = editor.authoredDocument
    const beforeFd = encodeDocumentBinary(before)
    const beforeVersion = editor.state.version

    const posted: unknown[] = []
    const run = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const names = ['Empty Group', 'Filled Group', 'Frame', 'Component', 'Component Set', 'Instance', 'Rectangle', 'Section']
        const ids = ${JSON.stringify(ids)}
        const keys = {
          'Empty Group': ids.emptyGroup,
          'Filled Group': ids.filledGroup,
          'Frame': ids.frame,
          'Component': ids.component,
          'Component Set': ids.componentSet,
          'Instance': ids.instance,
          'Rectangle': ids.rectangle,
          'Section': ids.section,
        }
        const report = {}
        for (const name of names) {
          const layer = figma.getNodeById(keys[name])
          report[name] = {
            type: layer.type,
            has: 'backgrounds' in layer,
            value: 'backgrounds' in layer ? layer.backgrounds.map(function (p) {
              return { type: p.type, color: p.color ? [p.color.r, p.color.g, p.color.b] : null, opacity: p.opacity, visible: p.visible, blendMode: p.blendMode }
            }) : null,
          }
        }
        figma.ui.postMessage({
          report: report,
          pageHasBackgrounds: 'backgrounds' in figma.currentPage,
          pageBackgrounds: figma.currentPage.backgrounds,
        })
        figma.closePlugin('done')
      })()
    `), { onPostMessage: message => posted.push(message) })
    try {
      expect(run.closeMessage).toBe('done')
    } finally { run.close() }
    const report = posted[0] as {
      report: Record<string, { type: string; has: boolean; value: Array<{ type: string; color: number[] | null; opacity: number }> | null }>
      pageHasBackgrounds: boolean
      pageBackgrounds: Array<{ type: string; color: {r:number;g:number;b:number}; opacity: number }>
    }

    // PageNode has its own single solid canvas paint; it is not a SceneNode.
    expect(report.pageHasBackgrounds).toBe(true)
    expect(report.pageBackgrounds).toHaveLength(1)
    expect(report.pageBackgrounds[0]).toMatchObject({ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.6 }, opacity: 1 })
    expect(report.report['Empty Group']).toEqual({ type: 'GROUP', has: true, value: [] })
    expect(report.report['Filled Group']).toMatchObject({
      type: 'GROUP', has: true,
      value: [{ type: 'SOLID', color: [1, 0, 0], opacity: 1 }],
    })
    expect(report.report.Frame).toMatchObject({ type: 'FRAME', has: true, value: [{ type: 'SOLID', opacity: 1 }] })
    expect(report.report.Component).toMatchObject({ type: 'COMPONENT', has: true, value: [{ type: 'SOLID', opacity: 1 }] })
    expect(report.report['Component Set']).toMatchObject({ type: 'COMPONENT_SET', has: true, value: [{ type: 'SOLID', opacity: 1 }] })
    expect(report.report.Instance).toMatchObject({ type: 'INSTANCE', has: true, value: [{ type: 'SOLID', opacity: 1 }] })
    expect(report.report.Rectangle).toEqual({ type: 'RECTANGLE', has: false, value: null })
    expect(report.report.Section).toEqual({ type: 'SECTION', has: false, value: null })

    // Reading the property must never edit the document or open history.
    expect(editor.authoredDocument).toBe(before)
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)

    // Cold FD roundtrip preserves the same read-only projection.
    const coldDoc = validateDocument(decodeDocumentBinary(beforeFd))
    const cold = makeEditor(coldDoc)
    const coldRun = await openPlugin(cold, await bundleFor('direct', `
      (function () {
        const group = figma.currentPage.children.find(function (item) { return item.name === 'Filled Group' })
        const empty = figma.currentPage.children.find(function (item) { return item.name === 'Empty Group' })
        figma.closePlugin(JSON.stringify({
          filled: group.backgrounds.map(function (p) { return [p.type, p.color.r, p.color.g, p.color.b] }),
          empty: empty.backgrounds.length,
        }))
      })()
    `))
    try {
      expect(JSON.parse(coldRun.closeMessage ?? '')).toEqual({ filled: [['SOLID', 1, 0, 0]], empty: 0 })
    } finally { coldRun.close() }
    expect(ids.filledGroup).toBeTruthy()
  })

  it('dissolves safe single-layer pass-through groups across ZIP and folder packages without touching skipped groups or geometry', async () => {
    for (const format of ['zip', 'folder'] as const) {
      const { doc, ids } = cleanDocumentFixture()
      const editor = makeEditor(doc)
      editor.select([ids.plainGroup, ids.filledGroup, ids.normalGroup, ids.effectGroup, ids.multiGroup, ids.frame])
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)
      const beforeVersion = editor.state.version
      const posted: unknown[] = []
      const run = await openPlugin(editor, await bundleFor(format, cleanDocumentMain), { command: 'ungroup-single-node-groups', onPostMessage: message => posted.push(message) })
      try {
        expect(run.closeMessage).toBe('done')
      } finally { run.close() }
      expect(posted).toHaveLength(1)
      const report = posted[0] as {
        dissolved: string[]
        skipped: string[]
        pageChildren: string[]
        frameChildren: string[]
        selection: string[]
        plainBox: number[] | null
        nestedBox: number[] | null
        plainGroupGone: boolean
        nestedGroupGone: boolean
      }

      expect(report.dissolved).toEqual(['Plain Group', 'Nested Group'])
      expect(report.skipped).toEqual(['Filled Group', 'Normal Group', 'Effect Group', 'Multi Group'])
      expect(report.pageChildren).toEqual(['Leading', 'Plain Child', 'Filled Group', 'Normal Group', 'Effect Group', 'Multi Group', 'Nested Frame', 'Trailing'])
      expect(report.frameChildren).toEqual(['Nested Child'])
      expect(report.selection).toContain('Plain Child')
      expect(report.selection).not.toContain('Plain Group')
      for (const kept of ['Filled Group', 'Normal Group', 'Effect Group', 'Multi Group']) expect(report.selection).toContain(kept)
      expect(report.plainBox).toEqual([62, 78, 40, 24])
      expect(report.nestedBox).toEqual([315, 61, 20, 12])
      expect(report.plainGroupGone).toBe(true)
      expect(report.nestedGroupGone).toBe(true)
      // The filled, non-pass-through, effect-bearing and multi-layer groups keep their child lists intact.
      const after = editor.authoredDocument
      expect(after.nodes[ids.filledGroup].children).toEqual([ids.filledChild])
      expect(after.nodes[ids.normalGroup].children).toEqual([expect.any(String)])
      expect(after.nodes[ids.effectGroup].children).toEqual([expect.any(String)])
      expect(after.nodes[ids.multiGroup].children).toHaveLength(2)
      expect(after.nodes[ids.plainGroup]).toBeUndefined()
      expect(after.nodes[ids.nestedGroup]).toBeUndefined()
      expect(after.nodes[ids.plainChild].transform[4]).toBe(62)
      expect(after.nodes[ids.plainChild].transform[5]).toBe(78)
      expect(after.nodes[ids.nestedChild].transform[4]).toBe(15)
      expect(after.nodes[ids.nestedChild].transform[5]).toBe(21)
      expect(after.nodes[ids.frame].transform[4]).toBe(300)
      expect(after.nodes[ids.frame].transform[5]).toBe(40)
      expect(editor.state.version).toBe(beforeVersion + 1)
      expect(editor.canUndo).toBe(true)

      const cold = makeEditor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(after))))
      const coldRun = await openPlugin(cold, await bundleFor(format, `
        (function () {
          const children = figma.currentPage.children.map(function (item) { return item.name })
          const filled = figma.currentPage.children.find(function (item) { return item.name === 'Filled Group' })
          const plain = figma.currentPage.children.find(function (item) { return item.name === 'Plain Child' })
          figma.closePlugin(JSON.stringify({
            children: children,
            filledBackgrounds: filled.backgrounds.length,
            plainX: plain.x,
            plainY: plain.y,
          }))
        })()
      `))
      try {
        expect(JSON.parse(coldRun.closeMessage ?? '')).toEqual({
          children: ['Leading', 'Plain Child', 'Filled Group', 'Normal Group', 'Effect Group', 'Multi Group', 'Nested Frame', 'Trailing'],
          filledBackgrounds: 1,
          plainX: 62,
          plainY: 78,
        })
      } finally { coldRun.close() }

      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
      expect(editor.canRedo).toBe(true)
    }
  })

  it('aliases background writes to fills with validation and fails closed in read-only permissions', async () => {
    const { doc } = cleanDocumentFixture()
    const editor = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const beforeVersion = editor.state.version

    const write = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const group = figma.currentPage.children.find(function (item) { return item.name === 'Plain Group' })
        const rectangle = figma.currentPage.children.find(function (item) { return item.name === 'Leading' })
        group.backgrounds = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 0.5, visible: true, blendMode: 'NORMAL' }]
        let rectError = ''
        try { rectangle.backgrounds = [] } catch (error) { rectError = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({
          length: group.backgrounds.length,
          type: group.backgrounds[0].type,
          color: [group.backgrounds[0].color.r, group.backgrounds[0].color.g, group.backgrounds[0].color.b],
          opacity: group.backgrounds[0].opacity,
          rectError: rectError,
        }))
      })()
    `))
    try {
      expect(JSON.parse(write.closeMessage ?? '')).toMatchObject({
        length: 1, type: 'SOLID', color: [1, 0, 0], opacity: 0.5, rectError: expect.stringContaining('unsupported_api'),
      })
    } finally { write.close() }
    const plainGroup = editor.authoredDocument.pages[0].children
      .map(id => editor.authoredDocument.nodes[id])
      .find(layer => layer.name === 'Plain Group')!
    expect(plainGroup.fills).toHaveLength(1)
    expect(plainGroup.fills[0]).toMatchObject({ kind: 'solid', color: '#ff0000', opacity: 0.5, visible: true })
    expect(editor.state.version).toBe(beforeVersion + 1)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)

    // Invalid paint values fail closed without changing the previous fills.
    const invalid = openPlugin(editor, await bundleFor('direct', `
      (function () {
        const group = figma.currentPage.children.find(function (item) { return item.name === 'Plain Group' })
        group.backgrounds = [{ type: 'SOLID', color: { r: 2, g: 0, b: 0 } }]
      })()
    `))
    await expect(invalid).rejects.toMatchObject({ code: 'invalid_value' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)

    // Dev inspection can read backgrounds but cannot write them.
    const beforeInspectVersion = editor.state.version
    const inspect = await openPlugin(editor, await bundleFor('direct', `
      (function () {
        const group = figma.currentPage.children.find(function (item) { return item.name === 'Plain Group' })
        const count = group.backgrounds.length
        let denied = ''
        try { group.backgrounds = [] } catch (error) { denied = String(error && error.message || error) }
        figma.closePlugin(JSON.stringify({ read: count, denied: denied }))
      })()
    `, ['dev']), { mode: 'inspect' })
    try {
      expect(JSON.parse(inspect.closeMessage ?? '')).toEqual({
        read: 0,
        denied: expect.stringContaining('permission_denied'),
      })
    } finally { inspect.close() }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.state.version).toBe(beforeInspectVersion)
    expect(editor.canUndo).toBe(false)
  })
})
