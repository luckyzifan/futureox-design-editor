import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { blank, node, defaultSizing, defaultTextStyle, validateDocument, type DesignNode } from './model'
import { Editor } from './engine'
import { readSketchNodeBinding, setSketchNodeBinding, sketchOrdinaryGroupBinding } from './sketch-node-bindings'
import { scene } from './geometry'
import { createClip } from './animation'
import { prepareDocumentForEditing } from './kernel/picking'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { importFig, retainFigTextBoxes } from './import-fig'
import { matchBundledImportFonts } from './bundled-import-fonts'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

test('appending the same animated source twice isolates IDs, references and history without replacing the canvas', () => {
  const source = blank('Imported'), a = node('rectangle', 40, 20, 100, 80), b = node('rectangle', 180, 20, 100, 80)
  source.nodes = { [a.id]: a, [b.id]: b }; source.pages[0].children = [a.id, b.id]
  source.animations = [createClip(source, source.pages[0].id, [a.id])]
  source.schemaVersion = 4
  source.prototype = { startNode: a.id, interactions: { [a.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id }] }] } }
  const editor = new Editor(prepareDocumentForEditing(blank()))
  try {
    const documentId = editor.state.doc.id, first = editor.appendDocument(source), before = editor.state.doc
    const second = editor.appendDocument(source), after = editor.state.doc
    expect(after.id).toBe(documentId)
    expect(Object.keys(after.nodes)).toHaveLength(6)
    expect(after.pages[0].children).toEqual([...first, ...second])
    for (const id of Object.keys(before.nodes)) expect(after.nodes[id]).toEqual(before.nodes[id])
    const firstChild = after.nodes[first[0]].children[0], secondChildren = after.nodes[second[0]].children
    expect(after.prototype?.startNode).toBe(firstChild)
    expect(after.prototype?.interactions[secondChildren[0]][0].actions[0].target).toBe(secondChildren[1])
    expect(after.animations?.map(c => c.tracks[0].nodeId)).toEqual([firstChild, secondChildren[0]])
    expect(new Set(after.animations?.map(c => c.id)).size).toBe(2)
    const boxes = scene(after, after.pages[0].id).filter(n => [...first, ...second].includes(n.id)).map(n => n.bounds)
    expect(boxes[1].x).toBeGreaterThan(boxes[0].x + boxes[0].width)
    editor.undo(); expect(editor.state.doc).toEqual(before)
    editor.redo(); expect(Object.keys(editor.state.doc.nodes)).toHaveLength(6)
  } finally { editor.dispose() }
})

test('appended pages preserve drawing order and use visible root bounds for placement', () => {
  const source = blank('Pages'), group = node('group', 20, 10, 1, 1)
  const child = node('rectangle', -50, -5, 30, 20), right = node('rectangle', 80, 30, 10, 10)
  const hidden = node('rectangle', 3000, 1000, 100, 50), second = node('rectangle', -12, 6, 20, 10)
  hidden.visible = false
  group.children = [child.id]
  source.nodes = Object.fromEntries([group, child, right, hidden, second].map(n => [n.id, n]))
  source.pages[0].children = [group.id, hidden.id, right.id]
  source.pages.push({ ...source.pages[0], id: crypto.randomUUID(), name: 'Second', children: [second.id] })
  const target = blank(), anchor = node('rectangle', 5, 7, 25, 10)
  target.nodes[anchor.id] = anchor
  target.pages[0].children = [anchor.id]
  const editor = new Editor(target)
  try {
    const roots = editor.appendDocument(source), after = editor.state.doc
    expect(after.pages[0].children).toEqual([anchor.id, ...roots])
    expect(roots).toHaveLength(2)
    const placed = roots.map(id => after.nodes[id])
    expect(placed.map(n => [n.transform[4], n.transform[5], n.width, n.height]))
      .toEqual([[180, 2, 120, 35], [402, 1, 20, 10]])
    expect(placed[0].children.map(id => after.nodes[id].visible)).toEqual([true, false, true])
    expect(placed[1].children).toHaveLength(1)
  }
  finally { editor.dispose() }
})

test('appended Figma Hug text keeps its measured box until that copy is edited', () => {
  const source = blank('Pricing'), label = node('text', 12, 8, 137.25, 29.5)
  source.schemaVersion = 12
  label.text = 'From'; label.textStyle = defaultTextStyle()
  label.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  source.nodes[label.id] = label; source.pages[0].children = [label.id]
  retainFigTextBoxes(source)
  const target = structuredClone(source)
  target.id = crypto.randomUUID()
  target.nodes[label.id].width = 82.125
  retainFigTextBoxes(target)
  const editor = new Editor(target), sourceJson = JSON.stringify(source)
  try {
    const append = () => {
      const [group] = editor.appendDocument(source)
      return editor.state.doc.nodes[group].children[0]
    }
    const first = append(), second = append()
    expect(new Set([label.id, first, second]).size).toBe(3)
    const expected = { width: 137.25, height: 29.5, transform: label.transform }
    for (const id of [first, second]) expect(editor.state.doc.nodes[id]).toMatchObject(expected)
    expect(editor.state.doc.nodes[label.id].width).toBe(82.125)
    editor.updateProperties([first], { text: 'An edited independently measured label' }, 'Edit text')
    expect(editor.state.doc.nodes[first].width).not.toBe(137.25)
    expect(editor.state.doc.nodes[second]).toMatchObject(expected)
    editor.undo()
    expect(editor.state.doc.nodes[first]).toMatchObject(expected)
    expect(JSON.stringify(source)).toBe(sourceJson)
  } finally { editor.dispose() }
})

test.runIf(!!process.env.SKETCH_FIXTURE)('real 117 repeated three times: independent nodes, fonts, editable groups and one-step undo', async () => {
  const raw = parseDocumentJson(import_sketch_json(new Uint8Array(await readFile(process.env.SKETCH_FIXTURE!))))
  const document = raw.document || raw
  document.id = crypto.randomUUID(); document.name = '117'
  const source = prepareDocumentForEditing(document), editor = new Editor(blank())
  try {
    const roots = [editor.appendDocument(source), editor.appendDocument(source), editor.appendDocument(source)].flat()
    expect(roots).toHaveLength(3)
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(Object.keys(source.nodes).length * 3 + 3)
    expect(editor.state.doc.fonts).toEqual(source.fonts)
    editor.select([roots[2]]); editor.change('Move imported group', d => { d.nodes[roots[2]].transform[4] += 40; d.nodes[roots[2]].transform[5] += 30 })
    expect(editor.state.doc.nodes[roots[2]].transform[5]).toBe(30 - scene(source, source.pages[0].id)[0].bounds.y)
    editor.undo(); editor.undo()
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(Object.keys(source.nodes).length * 2 + 2)
  } finally { editor.dispose() }
}, 30000)

test.runIf(!!process.env.FIGMA_APPEND_TEST_FILE && !!process.env.SKETCH_FIXTURE)(
  'all 817 Figma layer boxes survive append to a separate real 117 Sketch canvas', async () => {
    const [fig, sketch] = await Promise.all([readFile(process.env.FIGMA_APPEND_TEST_FILE!), readFile(process.env.SKETCH_FIXTURE!)])
    const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
    expect(hash(fig)).toBe('5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783')
    expect(hash(sketch)).toBe('d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
    const imported = importFig(fig)
    await matchBundledImportFonts(imported.document, undefined, imported.instanceTextLayouts)
    retainFigTextBoxes(imported.document)
    const separate = prepareDocumentForEditing(imported.document)
    const target = new Editor(parseDocumentJson(import_sketch_json(sketch)).document)
    const prior = target.state.doc, priorIds = new Set(Object.keys(prior.nodes))
    const original = hash(JSON.stringify(imported.document))
    const measure = (node: DesignNode) => [node.kind, node.name, node.transform, node.width, node.height]
    try {
      const groups = target.appendDocument(imported.document), after = target.state.doc
      expect([priorIds.size, Object.keys(separate.nodes).length, groups.length, Object.keys(after.nodes).length])
        .toEqual([752, 9403, 3, 10158])
      const copied = new Set<string>()
      const compare = (sourceId: string, targetId: string) => {
        const a = separate.nodes[sourceId], b = after.nodes[targetId]
        assert.ok(!priorIds.has(targetId) && !copied.has(targetId))
        copied.add(targetId)
        assert.deepEqual(measure(b), measure(a), a.name)
        assert.equal(b.children.length, a.children.length, a.name)
        a.children.forEach((child, index) => compare(child, b.children[index]))
      }
      separate.pages.filter(page => page.children.length).forEach((page, index) => {
        const group = after.nodes[groups[index]]
        assert.equal(group.children.length, page.children.length)
        page.children.forEach((id, i) => compare(id, group.children[i]))
      })
      expect(copied.size).toBe(9403)
      for (const id of priorIds) assert.deepEqual(measure(after.nodes[id]), measure(prior.nodes[id]))
      target.undo()
      expect(target.state.doc).toBe(prior)
      target.redo()
      expect(target.state.doc).toBe(after)
      expect(hash(JSON.stringify(imported.document))).toBe(original)
    } finally { target.dispose() }
  }, 150000,
)
