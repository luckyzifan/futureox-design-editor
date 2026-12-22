import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, type Kind } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'

const POLYCHROM_MANIFEST = {
  name: 'Polychrom',
  id: '1281280685402026529',
  api: '1.0.0',
  main: 'dist/api.js',
  ui: 'dist/index.html',
  editorType: ['figma'],
  networkAccess: { allowedDomains: ['none'] },
}

const POLYCHROM_SOURCE = `
function hasBoundingBox(node) {
  return 'absoluteBoundingBox' in node && node.absoluteBoundingBox !== null && node.absoluteBoundingBox !== undefined
}
function isContainedIn(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
}
function areNodesIntersecting(node, selectedNode) {
  if (!hasBoundingBox(selectedNode)) return false
  return hasBoundingBox(node) &&
    isContainedIn(node.absoluteBoundingBox, selectedNode.absoluteBoundingBox) &&
    'visible' in node && node.visible
}
function getNodeFills(node) {
  if ('fills' in node) return typeof node.fills === 'symbol' ? [] : Array.from(node.fills)
  if ('backgrounds' in node) return typeof node.backgrounds === 'symbol' ? [] : Array.from(node.backgrounds)
  return []
}
function createPolychromNode(node, selectedNodeId) {
  return {
    id: node.id,
    name: node.name,
    isSelected: node.id === selectedNodeId,
    visible: 'visible' in node ? node.visible : true,
    opacity: 'opacity' in node ? node.opacity : 1,
    blendMode: 'blendMode' in node ? node.blendMode : 'PASS_THROUGH',
    fills: getNodeFills(node),
    children: [],
  }
}
function traverseAndCheckIntersections(nodes, selectedNode) {
  var out = []
  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i]
    if (areNodesIntersecting(node, selectedNode)) {
      var polychromNode = createPolychromNode(node, selectedNode.id)
      if ('children' in node && node.children.length > 0) {
        polychromNode.children = traverseAndCheckIntersections(Array.from(node.children), selectedNode)
      }
      out.push(polychromNode)
    }
  }
  return out
}
function flatten(tree, parentLevel) {
  var level = parentLevel || 0
  var flat = [tree]
  tree.children.forEach(function (node) {
    var updated = Object.assign({}, node, { nestingLevel: level + 1 })
    flat.push(updated)
    if (node.children.length > 0) flat = flat.concat(flatten(node, updated.nestingLevel))
  })
  return flat
}
function isValidForSelection(node) {
  if (!node.visible) return false
  if ('opacity' in node && node.opacity === 0) return false
  if ('fills' in node) {
    if (typeof node.fills === 'symbol') return false
    return node.fills.some(function (fill) {
      return fill.visible === true && (fill.opacity === undefined || fill.opacity === null || fill.opacity > 0)
    })
  }
  return false
}
function isValidForBackground(tree) {
  var flat = flatten(tree, 0)
  // Check explicit covering scene layers (topmost first) before falling back to
  // the PageNode canvas background (#5104).
  var background = flat.filter(function (node) { return node.isSelected === false }).reverse()
  var actual = background.find(function (node) {
    return node.visible === true && node.opacity > 0 && node.fills.length > 0 &&
      node.fills.some(function (fill) {
        return fill.visible === true && (fill.opacity === undefined || fill.opacity === null || fill.opacity > 0)
      })
  })
  if (!actual) return null
  var actualFill = Array.from(actual.fills).reverse().find(function (fill) {
    return fill.visible === true && (fill.opacity === undefined || fill.opacity === null || fill.opacity > 0)
  })
  if (!actualFill || actualFill.type !== 'SOLID') return null
  return actual
}
var selection = Array.from(figma.currentPage.selection)
var selected = selection[0]
var pageNodes = Array.from(figma.currentPage.children)
var targetIndex = pageNodes.findIndex(function (node) { return node.id === selected.id })
var lookup = targetIndex === -1 ? pageNodes : pageNodes.slice(0, targetIndex + 1)
var tree = createPolychromNode(figma.currentPage, selected.id)
tree.children = traverseAndCheckIntersections(lookup, selected)
var pairs = []
var invalidBackground = false
selection.filter(isValidForSelection).forEach(function (node) {
  var actual = isValidForBackground(tree)
  if (actual) {
    var isPageFallback = actual.id === figma.currentPage.id
    var original = isPageFallback ? figma.currentPage : figma.getNodeById(actual.id)
    pairs.push({
      selectedId: node.id,
      backgroundId: actual.id,
      selectedBox: node.absoluteBoundingBox,
      backgroundBox: isPageFallback ? null : original.absoluteBoundingBox,
      selectedVisible: node.visible,
      backgroundVisible: isPageFallback ? true : original.visible,
      selectedBlendMode: node.blendMode,
    })
  } else {
    invalidBackground = true
  }
})
figma.ui.postMessage({
  invalidBackground: invalidBackground,
  membership: {
    visible: 'visible' in selected,
    absoluteBoundingBox: 'absoluteBoundingBox' in selected,
    backgrounds: 'backgrounds' in selected,
    unknown: 'notARealProperty' in selected,
  },
  page: {
    visibleIn: 'visible' in figma.currentPage,
    boxIn: 'absoluteBoundingBox' in figma.currentPage,
    backgroundsIn: 'backgrounds' in figma.currentPage,
  },
  pairs: pairs,
})
figma.closePlugin()
`

function polychromEntries(): Record<string, Uint8Array> {
  return {
    'manifest.json': strToU8(JSON.stringify(POLYCHROM_MANIFEST)),
    'dist/api.js': strToU8(POLYCHROM_SOURCE),
    'dist/index.html': strToU8('<!doctype html><html><body>Polychrom</body></html>'),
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

function polychromScene(backgroundVisible = true, pageBackground = '#eeeff3') {
  const document = blank('Polychrom membership')
  document.pages[0].background = pageBackground
  const background = node('rectangle', 0, 0, 100, 100)
  background.name = 'Background'
  background.fills = [paint('#ffffff')]
  background.visible = backgroundVisible
  const foreground = node('rectangle', 10, 10, 35, 25)
  foreground.name = 'Foreground'
  foreground.fills = [paint('#000000')]
  document.nodes[background.id] = background
  document.nodes[foreground.id] = foreground
  document.pages[0].children.push(background.id, foreground.id)
  const editor = new Editor(document)
  editor.select([foreground.id])
  return { editor, background, foreground, pageId: document.pages[0].id }
}

async function runPolychrom(
  bundle: Awaited<ReturnType<typeof pluginBundleFromZip>>,
  backgroundVisible = true,
  pageBackground = '#eeeff3',
) {
  const { editor, background, foreground, pageId } = polychromScene(backgroundVisible, pageBackground)
  const before = editor.authoredDocument
  try {
    const posted: unknown[] = []
    const plugin = await openPlugin(editor, bundle, { onPostMessage: value => posted.push(value) })
    plugin.close()
    return {
      report: posted[0],
      unchanged: editor.authoredDocument === before,
      canUndo: editor.canUndo,
      backgroundId: background.id,
      foregroundId: foreground.id,
      pageId,
    }
  } finally {
    editor.dispose()
  }
}

it('reports visible and absoluteBoundingBox membership with original values for every live scene node', async () => {
  const document = blank('Node membership')
  const kinds: Kind[] = ['rectangle', 'ellipse', 'frame', 'group', 'slice', 'section', 'line', 'text', 'polygon', 'star', 'vector']
  const expected = kinds.map((kind, index) => {
    const item = node(kind, 10 + index * 7, 20 + index * 3, 35 + index, 25 + index)
    item.name = 'Membership ' + kind
    item.visible = kind !== 'ellipse'
    item.blend = kind === 'rectangle' ? 'multiply' : 'normal'
    document.nodes[item.id] = item
    document.pages[0].children.push(item.id)
    return {
      id: item.id,
      name: item.name,
      visible: item.visible,
      blendMode: kind === 'rectangle' ? 'MULTIPLY' : 'NORMAL',
      mixinVisible: kind !== 'slice' && kind !== 'section',
      backgroundsIn: kind === 'frame' || kind === 'group',
      box: { x: 10 + index * 7, y: 20 + index * 3, width: 35 + index, height: 25 + index },
    }
  })
  const editor = new Editor(document)
  const before = editor.authoredDocument
  try {
    const bundle = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ ...POLYCHROM_MANIFEST, main: 'code.js', ui: undefined })),
      'code.js': strToU8(`
        const expected = ${JSON.stringify(expected)}
        const rows = expected.map(function (item) {
          const n = figma.getNodeById(item.id)
          return {
            id: n.id,
            visibleIn: 'visible' in n,
            boxIn: 'absoluteBoundingBox' in n,
            visible: n.visible,
            box: n.absoluteBoundingBox,
            typeIn: 'type' in n,
            type: n.type,
            nameIn: 'name' in n,
            name: n.name,
            blendModeIn: 'blendMode' in n,
            blendMode: n.blendMode,
            backgroundsIn: 'backgrounds' in n,
            unsupported: ['layerBlur', 'notARealProperty'].map(function (key) { return key in n }),
          }
        })
        figma.ui.postMessage({
          rows: rows,
          page: {
            visibleIn: 'visible' in figma.currentPage,
            boxIn: 'absoluteBoundingBox' in figma.currentPage,
            fillsIn: 'fills' in figma.currentPage,
            backgroundsIn: 'backgrounds' in figma.currentPage,
          },
          root: {
            visibleIn: 'visible' in figma.root,
            boxIn: 'absoluteBoundingBox' in figma.root,
          },
        })
        figma.closePlugin()
      `),
    }))
    const posted: unknown[] = []
    const plugin = await openPlugin(editor, bundle, { onPostMessage: message => posted.push(message) })
    plugin.close()
    const report = posted[0] as {
      rows: Array<Record<string, unknown>>
      page: Record<string, boolean>
      root: Record<string, boolean>
    }
    expect(report.page).toEqual({ visibleIn: false, boxIn: false, fillsIn: false, backgroundsIn: true })
    expect(report.root).toEqual({ visibleIn: false, boxIn: false })
    expect(report.rows).toEqual(expected.map(item => ({
      id: item.id,
      visibleIn: true,
      boxIn: true,
      visible: item.visible,
      box: item.box,
      typeIn: true,
      type: expect.any(String),
      nameIn: true,
      name: item.name,
      blendModeIn: item.mixinVisible,
      blendMode: item.blendMode,
      backgroundsIn: item.backgroundsIn,
      unsupported: [false, false],
    })))
    expect(editor.authoredDocument === before).toBe(true)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
  }
})

it('does not advertise node membership on an already removed node', async () => {
  const { editor } = polychromScene()
  try {
    const bundle = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ ...POLYCHROM_MANIFEST, main: 'code.js', ui: undefined })),
      'code.js': strToU8(`
        const n = figma.currentPage.selection[0]
        const before = ['visible', 'absoluteBoundingBox', 'type', 'name', 'blendMode'].map(function (key) { return key in n })
        n.remove()
        const after = ['visible', 'absoluteBoundingBox', 'type', 'name', 'blendMode'].map(function (key) { return key in n })
        figma.notify(JSON.stringify({ before: before, after: after }))
        figma.closePlugin()
      `),
    }))
    const reports: unknown[] = []
    const plugin = await openPlugin(editor, bundle, { onNotify: value => reports.push(JSON.parse(value)) })
    plugin.close()
    expect(reports).toEqual([{ before: [true, true, true, true, true], after: [false, false, false, false, false] }])
  } finally {
    editor.dispose()
  }
})

it.each(['zip', 'folder'] as const)('keeps the Polychrom-like single-selection background flow valid from %s', async loader => {
  const bundle = loader === 'zip'
    ? pluginBundleFromZip(zipSync(polychromEntries()))
    : pluginBundleFromFiles(folderFiles(Object.fromEntries(
      Object.entries(polychromEntries()).map(([path, bytes]) => [`polychrom/${path}`, bytes]),
    )))
  const outcome = await runPolychrom(await bundle)
  expect(outcome.report).toEqual({
    invalidBackground: false,
    membership: { visible: true, absoluteBoundingBox: true, backgrounds: false, unknown: false },
    page: { visibleIn: false, boxIn: false, backgroundsIn: true },
    pairs: [{
      selectedId: outcome.foregroundId,
      backgroundId: outcome.backgroundId,
      selectedBox: { x: 10, y: 10, width: 35, height: 25 },
      backgroundBox: { x: 0, y: 0, width: 100, height: 100 },
      selectedVisible: true,
      backgroundVisible: true,
      selectedBlendMode: 'NORMAL',
    }],
  })
  expect(outcome.unchanged).toBe(true)
  expect(outcome.canUndo).toBe(false)
})

it('falls back to PageNode.backgrounds when covering layers are hidden and reports invalidBackground when page background is transparent', async () => {
  const bundle = await pluginBundleFromZip(zipSync(polychromEntries()))
  const pageFallback = await runPolychrom(bundle, false, '#eeeff3')
  expect(pageFallback.report).toEqual({
    invalidBackground: false,
    membership: { visible: true, absoluteBoundingBox: true, backgrounds: false, unknown: false },
    page: { visibleIn: false, boxIn: false, backgroundsIn: true },
    pairs: [{
      selectedId: pageFallback.foregroundId,
      backgroundId: pageFallback.pageId,
      selectedBox: { x: 10, y: 10, width: 35, height: 25 },
      backgroundBox: null,
      selectedVisible: true,
      backgroundVisible: true,
      selectedBlendMode: 'NORMAL',
    }],
  })
  expect(pageFallback.unchanged).toBe(true)
  expect(pageFallback.canUndo).toBe(false)

  const noBackground = await runPolychrom(bundle, false, '#00000000')
  expect(noBackground.report).toEqual({
    invalidBackground: true,
    membership: { visible: true, absoluteBoundingBox: true, backgrounds: false, unknown: false },
    page: { visibleIn: false, boxIn: false, backgroundsIn: true },
    pairs: [],
  })
  expect(noBackground.unchanged).toBe(true)
  expect(noBackground.canUndo).toBe(false)
})
