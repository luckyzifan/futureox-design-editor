import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type DesignDocument } from '../../model'
import { PLUGIN_LIMITS, openPlugin, parsePluginManifest, type PluginBundle } from './index'
import { readNodeSummaryBatch } from './node-summary-batch'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

const documentStatisticsSource = `
let nodeCount = 0
const nodeTypeCounts = new Map()
async function initialize() {
  await figma.loadAllPagesAsync()
}
function visit(node) {
  nodeTypeCounts.set(node.type, 1 + (nodeTypeCounts.get(node.type) | 0))
  nodeCount++
  if (node.children) node.children.forEach(visit)
}
initialize();
visit(figma.root)
let text = 'Node count: ' + nodeCount + '\\n'
const nodeTypes = Array.from(nodeTypeCounts.entries())
nodeTypes.sort((a, b) => b[1] - a[1])
text += 'Node types:' + nodeTypes.map(([k, v]) => '\\n  ' + k + ': ' + v).join('')
figma.showUI('<span style="white-space:pre-wrap;">' + text + '</span>', { width: 500, height: 500 })
`

function statisticsBundle(): PluginBundle {
  return {
    manifest: parsePluginManifest({
      id: 'document-statistics-sample',
      name: 'Document Statistics Sample',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma', 'figjam'],
      networkAccess: { allowedDomains: ['none'] },
      documentAccess: 'dynamic-page',
    }),
    main: documentStatisticsSource,
    ui: null,
  }
}

function largeDocument() {
  const doc = blank('Italia UI Kit Statistics #5221')
  const page = doc.pages[0]
  const frame = node('frame', 0, 0, 320, 200)
  frame.name = 'Card'
  const group = node('group', 8, 8, 120, 80)
  group.name = 'Content'
  const nestedA = node('rectangle', 0, 0, 40, 40)
  const nestedB = node('rectangle', 40, 0, 40, 40)
  const label = node('text', 8, 100, 120, 20)
  label.name = 'Label'
  label.text = 'Statistics'
  group.children = [nestedA.id, nestedB.id]
  frame.children = [group.id, label.id]
  for (const item of [frame, group, nestedA, nestedB, label]) doc.nodes[item.id] = item
  page.children = [frame.id]
  // Exceed the 20,000 host-call budget if traversal still reads every node alone.
  const flatCount = 20_050
  for (let index = 0; index < flatCount; index++) {
    const shape = node('rectangle', (index % 100) * 12, Math.floor(index / 100) * 12, 10, 10)
    shape.name = `Shape ${index}`
    doc.nodes[shape.id] = shape
    page.children.push(shape.id)
  }
  return { doc, expected: { total: 1 + 1 + 1 + 1 + flatCount + 2 + 1, rectangles: flatCount + 2 } }
}

describe('Document Statistics sample batched traversal (#5221)', () => {
  it('keeps the 20,000 host-call budget while counting every node on a large document', async () => {
    expect(PLUGIN_LIMITS.hostCalls).toBe(20_000)
    expect(PLUGIN_LIMITS.nodeReadBatch).toBe(512)
    const { doc, expected } = largeDocument()
    const editor = makeEditor(doc)
    const before = editor.authoredDocument
    const run = await openPlugin(editor, statisticsBundle())
    try {
      const html = run.ui?.html ?? ''
      expect(html).toContain(`Node count: ${expected.total}`)
      expect(html).toContain(`RECTANGLE: ${expected.rectangles}`)
      expect(html).toContain('DOCUMENT: 1')
      expect(html).toContain('PAGE: 1')
      expect(html).toContain('FRAME: 1')
      expect(html).toContain('GROUP: 1')
      expect(html).toContain('TEXT: 1')
      expect(editor.authoredDocument).toBe(before)
      expect(editor.canUndo).toBe(false)
    } finally {
      run.close()
    }
  })

  it('returns bounded breadth-first summaries with pages, children, and visibility', () => {
    const doc = blank('Summary batch')
    const page = doc.pages[0]
    const frame = node('frame', 0, 0, 100, 100)
    const hidden = node('rectangle', 0, 0, 10, 10)
    hidden.visible = false
    const child = node('text', 0, 0, 20, 10)
    hidden.children = [child.id]
    frame.children = [hidden.id]
    for (const item of [frame, hidden, child]) doc.nodes[item.id] = item
    page.children = [frame.id]

    const roots = readNodeSummaryBatch(doc, [page.id], 2)
    expect(roots).toEqual([
      { id: page.id, type: 'PAGE', childIds: [frame.id], visible: true },
      { id: frame.id, type: 'FRAME', childIds: [hidden.id], visible: true },
    ])
    const next = readNodeSummaryBatch(doc, [hidden.id], 8)
    expect(next).toEqual([
      { id: hidden.id, type: 'RECTANGLE', childIds: [child.id], visible: false },
      { id: child.id, type: 'TEXT', childIds: [], visible: true },
    ])
    expect(readNodeSummaryBatch(doc, ['missing-node'], 8)).toEqual([])
  })
})
