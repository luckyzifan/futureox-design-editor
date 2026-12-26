import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { prepareDocument, takePreparedDocument } from '../prepared-document'
import { blank, node, type DesignDocument } from '../model'
import { freezeOwnedDocument, indexPreparedRows } from '../immutable-document'
import { documentPatch, produceDocumentDraft } from '../document-patch'
import { removeLayers } from '../remove-layers'
import { committedFlatEdit, instanceOpacityOnly, structuralEdit } from '../component-edit-scope'
import { Graph } from './graph'
import { createGraphHistoryState } from './graph-history-state'
import { augmentedDocumentJson } from './op-sync'
import { closedRemoval } from './subtree-commit'
import { kernelLayout } from './picking'

function projection(d: DesignDocument) {
  const g = Graph.open(augmentedDocumentJson(d))
  try { return g.documentJson() } finally { g.free() }
}

function fixture(instance: boolean) {
  let doc = blank()
  doc.schemaVersion = 21
  const parent = node('frame'), branch = node(instance ? 'frame' : 'group'), leaf = node('ellipse')
  parent.children.push(branch.id)
  doc.pages[0].children.push(parent.id)
  doc.nodes[parent.id] = parent
  doc.nodes[branch.id] = branch
  if (instance) {
    const master = node('frame')
    master.children.push(leaf.id)
    master.component = { variants: {}, properties: {} }
    doc.nodes[master.id] = master
    doc.pages[0].children.push(master.id)
    branch.instance = { componentId: master.id, propertyValues: {}, overrides: {} }
  } else branch.children.push(leaf.id)
  doc.nodes[leaf.id] = leaf
  for (let i = 0; i < 520; i++) {
    const sibling = node('rectangle', i, 0, 4, 4)
    doc.nodes[sibling.id] = sibling
    parent.children.push(sibling.id)
  }
  doc = kernelLayout(doc)
  expect(freezeOwnedDocument(doc)).toBe(true)
  indexPreparedRows(doc)
  const remove = (draft: DesignDocument) => removeLayers(draft, [branch.id], true, doc)
  return { doc, parent, branch, remove }
}

test.each([true, false])('a whole nested subtree matches fresh layout and graph history, instance=%s', instance => {
  const { doc, branch, remove } = fixture(instance)
  const next = produceDocumentDraft(doc, remove)
  expect(structuralEdit(doc, next)?.validateAll).toBe(true)
  expect(kernelLayout(next)).toEqual(next)
  const g = Graph.open(augmentedDocumentJson(doc)), h = createGraphHistoryState(doc, g)
  const cut = vi.spyOn(g, 'removeSubtree'), replace = vi.spyOn(g, 'replaceDocument')
  try {
    const handle = g.api.node_handle(branch.id)
    g.api.set_document_readonly(true)
    expect(() => h.apply(0, next)).toThrow()
    expect(committedFlatEdit(next)).toBeUndefined()
    expect(h.document).toBe(doc)
    expect(g.api.node_exists(handle)).toBe(true)
    g.api.set_document_readonly(false)
    h.apply(0, next)
    expect(committedFlatEdit(h.document)?.before).toBe(doc)
    expect(cut).toHaveBeenCalledTimes(2)
    expect(replace).not.toHaveBeenCalled()
    expect(g.documentJson()).toBe(projection(next))
    expect(g.api.node_exists(handle)).toBe(false)
    h.undo()
    expect(g.documentJson()).toBe(projection(doc))
    h.redo()
    expect(g.documentJson()).toBe(projection(next))
  } finally { h.free() }
})

test('mixed property edits and missing descendant evidence cannot authorize a cut', () => {
  const { doc, parent, remove, branch } = fixture(true)
  const mixed = produceDocumentDraft(doc, draft => {
    remove(draft)
    draft.nodes[parent.id].width++
  })
  expect(structuralEdit(doc, mixed)).toBeUndefined()
  const pure = produceDocumentDraft(doc, remove), patch = documentPatch(doc, pure)
  delete patch.nodes[doc.nodes[branch.id].children[0]]
  expect(closedRemoval(doc, pure, patch)).toBeUndefined()
})

test('instance root opacity must match the override and preserve every other authored field', () => {
  const { doc, branch } = fixture(true)
  const change = (mixed: boolean, mismatch: boolean) => produceDocumentDraft(doc, draft => {
    const n = draft.nodes[branch.id]
    n.opacity = 0.43
    if (n.instance) n.instance.overrides.$root = { opacity: mismatch ? 0.65 : 0.43 }
    if (mixed) n.width++
  })
  const only = change(false, false)
  expect(instanceOpacityOnly(doc, only)).toBeTruthy()
  expect(committedFlatEdit(only)).toBeUndefined()
  expect(kernelLayout(only)).toEqual(only)
  expect(instanceOpacityOnly(doc, change(false, true))).toBe(false)
  expect(instanceOpacityOnly(doc, change(true, false))).toBe(false)
})

test.runIf(!!process.env.FIGMA817_PREPARED_JSON)('real expanded instance and group cuts keep the full solver and projection outputs', () => {
  const input = JSON.parse(readFileSync(process.env.FIGMA817_PREPARED_JSON!, 'utf8'))
  const doc = takePreparedDocument(prepareDocument(input.document ?? input))!
  const sha = (s: string) => createHash('sha256').update(s).digest('hex')
  const targets: { id: string; size: number; instance: boolean }[] = []
  function measure(id: string, depth: number, active: boolean, nested: boolean): number {
    const n = doc.nodes[id]
    const live = active && n.visible && !n.locked && n.opacity > 0
    let size = 1
    for (const child of n.children) size += measure(child, depth + 1, live, nested || !!n.instance || !!n.component)
    if (depth > 0 && size > 1 && size < 4096 && live && !nested && n.width > 3 && n.height > 3 &&
        !n.instanceOrigin && !n.component && (n.instance || n.kind === 'frame' || n.kind === 'group'))
      targets.push({id, size, instance: !!n.instance})
    return size
  }
  for (const id of doc.pages[0].children) measure(id, 0, true, false)
  targets.sort((a, b) => b.size - a.size)
  for (const instance of [true, false]) {
    const target = targets.find(t => t.instance === instance)!
    const candidate = produceDocumentDraft(doc, draft => removeLayers(draft, [target.id], true, doc))
    expect(closedRemoval(doc, candidate, documentPatch(doc, candidate))?.checked.length).toEqual(target.size)
    expect(structuralEdit(doc, candidate)?.validateAll).toBe(true)
    const reference = kernelLayout(candidate)
    expect(sha(JSON.stringify(candidate))).toBe(sha(JSON.stringify(reference)))
    const g = Graph.open(augmentedDocumentJson(doc)), h = createGraphHistoryState(doc, g)
    try {
      const previous = sha(g.documentJson()), remove = vi.spyOn(g, 'removeSubtree')
      h.apply(0, candidate)
      expect(remove).toHaveBeenCalledOnce()
      const committed = sha(g.documentJson())
      expect(committed).toBe(sha(projection(reference)))
      h.undo()
      expect(sha(g.documentJson())).toBe(previous)
      h.redo()
      expect(sha(g.documentJson())).toBe(committed)
    } finally { h.free() }
  }
}, 90000)
