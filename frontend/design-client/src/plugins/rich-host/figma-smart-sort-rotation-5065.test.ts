import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument, type Kind } from '../../model'
import { withRotation } from './figma-geometry'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument = blank('Smart Sort #5065')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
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

const CLEAN_DOCUMENT_MANIFEST = {
  name: 'Clean Document Smart Sort Regression',
  id: '767379019764649932',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
  networkAccess: { allowedDomains: ['none'] },
}

// Mirrors @create-figma-plugin/utilities 4.0.1 computeBoundingBox + Clean Document 2.2.0
// smartSortChildNodes + updateNodesSortOrder.
const CLEAN_DOCUMENT_SMART_SORT_SOURCE = `
let tempGroupCalls = 0
function computeBoundingBox(node) {
  if ('rotation' in node && node.rotation === 0) {
    return {
      x: node.absoluteTransform[0][2],
      y: node.absoluteTransform[1][2],
      width: node.width,
      height: node.height,
    }
  }
  tempGroupCalls += 1
  const parentNode = node.parent
  const index = parentNode.children.indexOf(node)
  const group = figma.group([node], parentNode, index)
  const box = {
    x: group.absoluteTransform[0][2],
    y: group.absoluteTransform[1][2],
    width: group.width,
    height: group.height,
  }
  parentNode.insertChild(index, node)
  return box
}

function updateNodesSortOrder(siblingNodes) {
  if (siblingNodes.length === 0) return false
  const parent = siblingNodes[0].parent
  if (parent === null) throw new Error('Node has no parent')
  for (let i = 1; i < siblingNodes.length; i++) {
    if (siblingNodes[i].parent !== parent) {
      throw new Error('Nodes in siblingNodes do not have the same parent')
    }
  }
  // Verify every parent proxy is live and readable (catches stale removed temp group).
  const parentTypes = siblingNodes.map(function (n) { return n.parent.type })
  const insertIndex = Math.max.apply(null, siblingNodes.map(function (n) {
    return parent.children.indexOf(n)
  })) + 1
  for (let i = 0; i < siblingNodes.length; i++) {
    parent.insertChild(insertIndex, siblingNodes[i])
  }
  return parentTypes
}

function smartSortSiblings(nodes) {
  const entries = nodes.map(function (n) {
    return { node: n, box: computeBoundingBox(n) }
  })
  // Clean Document Smart Sort places top-left items at the top of the layer list
  // (highest child index), so higher X sorts earlier in children[] => A(x=10), B(x=100), C(x=200) -> [C, B, A].
  entries.sort(function (left, right) {
    if (Math.abs(left.box.y - right.box.y) > 0.5) return right.box.y - left.box.y
    return right.box.x - left.box.x
  })
  const sorted = entries.map(function (entry) { return entry.node })
  const parentTypes = updateNodesSortOrder(sorted)
  return {
    tempGroupCalls: tempGroupCalls,
    parentTypes: parentTypes,
    order: sorted[0].parent.children.map(function (n) { return n.name }),
  }
}

const targetNodes = figma.currentPage.selection.length > 0
  ? figma.currentPage.selection.slice()
  : figma.currentPage.children.slice()
const summary = smartSortSiblings(targetNodes)
figma.closePlugin(JSON.stringify(summary))
`

async function smartSortBundle(format: 'zip' | 'folder') {
  const entries = {
    'manifest.json': strToU8(JSON.stringify(CLEAN_DOCUMENT_MANIFEST)),
    'code.js': strToU8(CLEAN_DOCUMENT_SMART_SORT_SOURCE),
  }
  return format === 'zip'
    ? pluginBundleFromZip(zipSync(entries))
    : pluginBundleFromFiles(folderFiles(entries))
}

function threeRectanglesDoc(rotations: [number, number, number], insideFrame = false) {
  const doc = blank('Smart Sort 3 siblings')
  const a = node('rectangle', 10, 50, 40, 20)
  const c = node('rectangle', 200, 50, 40, 20)
  const b = node('rectangle', 100, 50, 40, 20)
  a.name = 'A'
  c.name = 'C'
  b.name = 'B'
  if (rotations[0] !== 0) a.transform = withRotation(a.transform, rotations[0])
  if (rotations[1] !== 0) c.transform = withRotation(c.transform, rotations[1])
  if (rotations[2] !== 0) b.transform = withRotation(b.transform, rotations[2])
  doc.nodes[a.id] = a
  doc.nodes[c.id] = c
  doc.nodes[b.id] = b
  if (insideFrame) {
    const frame = node('frame', 20, 30, 400, 200)
    frame.name = 'Board'
    frame.children = [a.id, c.id, b.id]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    return { doc, a, c, b, containerId: frame.id }
  }
  doc.pages[0].children = [a.id, c.id, b.id]
  return { doc, a, c, b, containerId: doc.pages[0].id }
}

describe('Figma rotation membership and Clean Document Smart Sort (#5065)', () => {
  it('exposes rotation membership only on official Figma LayoutMixin node types and omits Section/Page/Document/removed', async () => {
    const doc = blank('Rotation membership')
    doc.schemaVersion = 10
    const kinds: Kind[] = ['rectangle', 'ellipse', 'frame', 'group', 'slice', 'section', 'line', 'text', 'polygon', 'star', 'vector']
    for (const kind of kinds) {
      const item = node(kind, 10, 20, 40, 20)
      item.name = kind
      doc.nodes[item.id] = item
      doc.pages[0].children.push(item.id)
    }
    const comp = node('frame', 0, 0, 40, 20)
    comp.name = 'component'
    comp.component = { variants: {}, properties: {} }
    const compSet = node('frame', 60, 0, 40, 20)
    compSet.name = 'component_set'
    compSet.componentSet = true
    const inst = node('frame', 120, 0, 40, 20)
    inst.name = 'instance'
    inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
    const boolChild = node('rectangle', 0, 0, 20, 20)
    const boolOp = node('vector', 180, 0, 40, 20)
    boolOp.name = 'boolean_operation'
    boolOp.booleanOperation = 'union'
    boolOp.children = [boolChild.id]
    doc.nodes[boolChild.id] = boolChild
    for (const extra of [comp, compSet, inst, boolOp]) {
      doc.nodes[extra.id] = extra
      doc.pages[0].children.push(extra.id)
    }

    const editor = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const bundle = pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify(CLEAN_DOCUMENT_MANIFEST)),
      'code.js': strToU8(`
        const rows = {}
        for (const n of figma.currentPage.children) {
          rows[n.type] = { inRotation: 'rotation' in n, typeofRotation: typeof n.rotation }
        }
        const temp = figma.createRectangle()
        const beforeRemove = 'rotation' in temp
        temp.remove()
        const afterRemove = 'rotation' in temp
        figma.ui.postMessage({
          rows,
          pageIn: 'rotation' in figma.currentPage,
          rootIn: 'rotation' in figma.root,
          beforeRemove,
          afterRemove,
        })
        figma.closePlugin()
      `),
    }))
    const posted: unknown[] = []
    const run = await openPlugin(editor, bundle, { onPostMessage: msg => posted.push(msg) })
    try {
      const report = posted[0] as {
        rows: Record<string, { inRotation: boolean; typeofRotation: string }>
        pageIn: boolean
        rootIn: boolean
        beforeRemove: boolean
        afterRemove: boolean
      }
      for (const supported of [
        'RECTANGLE', 'ELLIPSE', 'FRAME', 'GROUP', 'SLICE', 'LINE', 'TEXT',
        'POLYGON', 'STAR', 'VECTOR', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'BOOLEAN_OPERATION',
      ]) {
        expect(report.rows[supported], supported).toEqual({ inRotation: true, typeofRotation: 'number' })
      }
      expect(report.rows.SECTION).toEqual({ inRotation: false, typeofRotation: 'undefined' })
      expect(report.pageIn).toBe(false)
      expect(report.rootIn).toBe(false)
      expect(report.beforeRemove).toBe(true)
      expect(report.afterRemove).toBe(false)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    } finally {
      run.close()
    }
  })

  it.each(['zip', 'folder'] as const)('sorts zero-rotation siblings A/C/B -> C/B/A without temp grouping in full-page and selection modes (%s)', async format => {
    const bundle = await smartSortBundle(format)
    for (const mode of ['page', 'selection'] as const) {
      const { doc, a, c, b } = threeRectanglesDoc([0, 0, 0])
      const editor = makeEditor(doc)
      if (mode === 'selection') editor.select([a.id, c.id, b.id])
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)

      const run = await openPlugin(editor, bundle)
      try {
        const summary = JSON.parse(run.closeMessage) as { tempGroupCalls: number; parentTypes: string[]; order: string[] }
        expect(summary).toEqual({
          tempGroupCalls: 0,
          parentTypes: ['PAGE', 'PAGE', 'PAGE'],
          order: ['C', 'B', 'A'],
        })
      } finally {
        run.close()
      }

      const committedFd = encodeDocumentBinary(editor.authoredDocument)
      const reopened = validateDocument(decodeDocumentBinary(committedFd))
      expect(reopened.pages[0].children).toEqual([c.id, b.id, a.id])
      expect(Object.values(reopened.nodes).filter(n => n.kind === 'group')).toEqual([])
      expect(reopened.nodes[a.id].transform).toEqual([1, 0, 0, 1, 10, 50])
      expect(reopened.nodes[b.id].transform).toEqual([1, 0, 0, 1, 100, 50])
      expect(reopened.nodes[c.id].transform).toEqual([1, 0, 0, 1, 200, 50])

      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(committedFd)
    }
  })

  it.each(['zip', 'folder'] as const)('keeps live node.parent after non-zero rotation temp-grouping and reparenting on Page and Frame (%s)', async format => {
    const bundle = await smartSortBundle(format)

    // Page-level rotated siblings with identical rotation (30°): all 3 share the same
    // rotated bounding-box Y and sort purely by X into C/B/A through the figma.group()
    // + parentNode.insertChild() temp-group branch.
    {
      const { doc, a, c, b } = threeRectanglesDoc([30, 30, 30], false)
      const beforeTransforms = {
        a: [...a.transform],
        c: [...c.transform],
        b: [...b.transform],
      }
      const editor = makeEditor(doc)
      editor.select([a.id, c.id, b.id])
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)

      const run = await openPlugin(editor, bundle)
      try {
        const summary = JSON.parse(run.closeMessage) as { tempGroupCalls: number; parentTypes: string[]; order: string[] }
        expect(summary).toEqual({
          tempGroupCalls: 3,
          parentTypes: ['PAGE', 'PAGE', 'PAGE'],
          order: ['C', 'B', 'A'],
        })
      } finally {
        run.close()
      }

      const committedFd = encodeDocumentBinary(editor.authoredDocument)
      const reopened = validateDocument(decodeDocumentBinary(committedFd))
      expect(reopened.pages[0].children).toEqual([c.id, b.id, a.id])
      expect(Object.values(reopened.nodes).filter(n => n.kind === 'group')).toEqual([])
      for (let i = 0; i < 6; i++) {
        expect(reopened.nodes[a.id].transform[i]).toBeCloseTo(beforeTransforms.a[i], 6)
        expect(reopened.nodes[c.id].transform[i]).toBeCloseTo(beforeTransforms.c[i], 6)
        expect(reopened.nodes[b.id].transform[i]).toBeCloseTo(beforeTransforms.b[i], 6)
      }

      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(committedFd)
    }

    // Frame-child rotated siblings with distinct rotations (+30°, +45°, -15°):
    // verifies temp-group bounding boxes sort by rotated Y (B=50, A=30, C≈21.7 => B/A/C)
    // and every node.parent stays the live FRAME after temp-group auto-deletion.
    {
      const { doc, a, c, b, containerId } = threeRectanglesDoc([30, 45, -15], true)
      const editor = makeEditor(doc)
      editor.select([a.id, c.id, b.id])
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)

      const run = await openPlugin(editor, bundle)
      try {
        const summary = JSON.parse(run.closeMessage) as { tempGroupCalls: number; parentTypes: string[]; order: string[] }
        expect(summary).toEqual({
          tempGroupCalls: 3,
          parentTypes: ['FRAME', 'FRAME', 'FRAME'],
          order: ['B', 'A', 'C'],
        })
      } finally {
        run.close()
      }

      const committedFd = encodeDocumentBinary(editor.authoredDocument)
      const reopened = validateDocument(decodeDocumentBinary(committedFd))
      expect(reopened.nodes[containerId].children).toEqual([b.id, a.id, c.id])
      expect(Object.values(reopened.nodes).filter(n => n.kind === 'group')).toEqual([])

      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(committedFd)
    }
  })
})
