import { expect, test, vi } from 'vitest'
import { blank, node, defaultLayout, defaultSizing, type DesignDocument, type DesignNode } from '../model'
import { emptySystem } from '../design-system'
import { produceDocumentDraft } from '../document-patch'
import { freezeOwnedDocument, immutableDocument, projectionShape, publishImmutableRows } from '../immutable-document'
import { PoseTopology, translationOnlyChanges, TranslationPreviewPlan } from './translation-preview'

test('the published pose index exposes page and node parents without a writable proof', () => {
  const { document, parent, moving } = fixture()
  const index = new PoseTopology(document)
  expect(index.get(parent.id)).toBe(document.pages[0].id)
  expect(index.nodeParent(parent.id)).toBeUndefined()
  expect(index.get(moving.id)).toBe(parent.id)
  expect('set' in index).toBe(false)
  index.forEach((_value, _key, view) => expect(view).toBe(index))
  const patches = { [moving.id]: {transform: [0, 1, -1, 0, 10, 10] as DesignNode['transform']} }
  expect(new TranslationPreviewPlan(document, [moving.id], index).acceptsAffine(patches)).toBe(true)
  const otherRoot = { ...document, nodes: { ...document.nodes } }
  expect(new TranslationPreviewPlan(otherRoot, [moving.id], index).acceptsAffine(patches)).toBe(false)
})

function fixture() {
  const document = blank()
  const parent = node('frame', 0, 0, 300, 200)
  const moving = node('group', 20, 30, 40, 50)
  const other = node('vector', 200, 100, 20, 20)
  other.booleanOperation = 'subtract'
  parent.children = [moving.id]
  document.nodes = { [parent.id]: parent, [moving.id]: moving, [other.id]: other }
  document.pages[0].children = [parent.id, other.id]
  document.designSystem = { ...emptySystem(), sketchContainers: { nodeMetadata: { [moving.id]: { source: true } } } }
  const translated = (source = document): DesignDocument => ({ ...source, nodes: { ...source.nodes,
    [moving.id]: { ...source.nodes[moving.id], transform: [1, 0, 0, 1, 25, 37] } } })
  return { document, parent, moving, other, translated }
}

test('placement reuse accepts opaque metadata and retains unrelated resolved boolean nodes', () => {
  const { document, moving, other, translated } = fixture()
  const after = translated()
  expect(translationOnlyChanges(document, after)).toEqual([moving.id])
  expect(after.nodes[other.id]).toBe(document.nodes[other.id])
  expect(after.designSystem).toBe(document.designSystem)
})

test('a no-op immutable node map needs no resolver', () => {
  const { document } = fixture()
  expect(translationOnlyChanges(document, { ...document, nodes: { ...document.nodes } })).toEqual([])
})

test('transaction translation plans retain the same exact constraint and dependency decisions',()=>{
 for(const horizontal of ['start','center','end','stretch','scale'] as const)for(const x of [-0,0,.125,-100,1e7]){
  const {document,moving,translated}=fixture();moving.constraints={horizontal,vertical:'center',referenceWidth:300,referenceHeight:200}
  const after=translated();after.nodes[moving.id].transform=[1,0,0,1,x,37]
  const ids=[moving.id],plan=new TranslationPreviewPlan(document,ids);ids.length=0
  expect(plan.accepts({[moving.id]:{transform:after.nodes[moving.id].transform}})).toBe(translationOnlyChanges(document,after)!==null)
 }
 const {document,moving}=fixture();moving.instance={componentId:'source',overrides:{},propertyValues:{}}
 expect(new TranslationPreviewPlan(document,[moving.id]).accepts({[moving.id]:{transform:[1,0,0,1,2,3]}})).toBe(false)
})

test.each(['width', 'height', 'children', 'text', 'fontSize', 'textStyle', 'network', 'opacity', 'extension'])(
  'any non-placement node change falls back: %s', field => {
    const { document, moving, translated } = fixture()
    const after = translated()
    const value: Record<string, unknown> = { width: 41, height: 51, children: [], text: 'changed',
      fontSize: 29, textStyle: {}, network: {}, opacity: 0.5, extension: { future: true } }
    Object.assign(after.nodes[moving.id], { [field]: value[field] })
    expect(translationOnlyChanges(document, after)).toBeNull()
  })

test.each([[2, 0, 0, 1, 25, 37], [1, 0.1, 0, 1, 25, 37], [1, 0, 0, 1, NaN, 37], [1, 0, 0, 1, Infinity, 37]])(
  'linear transform changes and invalid coordinates fall back: %j', (...matrix) => {
    const { document, moving, translated } = fixture()
    const after = translated()
    after.nodes[moving.id].transform = matrix as DesignNode['transform']
    expect(translationOnlyChanges(document, after)).toBeNull()
  })

test.each(['pages', 'fonts', 'designSystem', 'prototype', 'schemaVersion', 'id'])(
  'document/resource/semantic identities must remain stable: %s', field => {
    const { document, translated } = fixture()
    const after = translated()
    Object.assign(after, { [field]: field === 'schemaVersion' ? 12 : field === 'id' ? 'other' : {} })
    expect(translationOnlyChanges(document, after)).toBeNull()
  })

test.each(['component', 'componentSet', 'componentKey', 'instance', 'instanceOrigin', 'bindings', 'styleRefs',
  'variableModes', 'booleanOperation', 'layout', 'sizing'])(
  'moving nodes or ancestors with dependencies fall back: %s', field => {
    for (const target of ['moving', 'parent'] as const) {
      const data = fixture()
      const value: Record<string, unknown> = { component: {}, componentSet: true, componentKey: 'c', instance: {},
        instanceOrigin: {}, bindings: { width: 'v' }, styleRefs: { fills: 's' }, variableModes: { c: 'mode' },
        booleanOperation: 'subtract', constraints: { horizontal: 'scale', vertical: 'scale' },
        layout: { ...defaultLayout(), mode: 'horizontal' }, sizing: { ...defaultSizing(), width: 'hug' } }
      Object.assign(data.document.nodes[data[target].id], { [field]: value[field] })
      expect(translationOnlyChanges(data.document, data.translated())).toBeNull()
    }
  })

test('reparent, node-set changes, parent resize, attached connectors and animations fall back', () => {
  for (const variant of ['reparent', 'insert', 'parentResize', 'connector', 'animation']) {
    const { document, parent, moving, other, translated } = fixture()
    if (variant === 'connector') other.connector = { from: { point: { x: 0, y: 0 }, nodeId: moving.id, anchor: { x: 0, y: 0 } }, to: { point: { x: 1, y: 1 } }, style: 'straight' }
    if (variant === 'animation') Object.assign(document, { animations: [{}] })
    const after = translated()
    if (variant === 'reparent') after.nodes[parent.id] = { ...parent, children: [] }
    if (variant === 'parentResize') after.nodes[parent.id] = { ...parent, width: 400 }
    if (variant === 'insert') { const added = node('rectangle', 0, 0, 5, 5); after.nodes[added.id] = added }
    expect(translationOnlyChanges(document, after)).toBeNull()
  }
})

test('an unrelated connector or code block still allows an affine pose; an attached connector does not', () => {
  const { document, moving, other } = fixture()
  other.connector = { from: { point: { x: 0, y: 0 } }, to: { point: { x: 1, y: 1 } }, style: 'straight' }
  other.board = { kind: 'code-block', language: 'rust' }
  const patches = { [moving.id]: { transform: [0, 1, -1, 0, 10, 10] as DesignNode['transform'] } }
  expect(new PoseTopology(document).permitsPose).toBe(true)
  expect(new TranslationPreviewPlan(document, [moving.id]).acceptsAffine(patches)).toBe(true)
  const attachedNode = { ...other, connector: { from: { point: { x: 0, y: 0 }, nodeId: moving.id, anchor: { x: 0, y: 0 } }, to: { point: { x: 1, y: 1 } }, style: 'straight' as const } }
  const attached = { ...document, nodes: { ...document.nodes, [other.id]: attachedNode } }
  expect(new TranslationPreviewPlan(attached, [moving.id]).acceptsAffine(patches)).toBe(false)
})

test('a connector aimed at a descendant of the rotated parent is outside the pose and translation proofs', () => {
  const document = blank('descendant wire')
  document.schemaVersion = 21
  const board = node('frame', 0, 0, 200, 160)
  const child = node('frame', 24, 18, 80, 60)
  const leaf = node('rectangle', 6, 4, 12, 10)
  const outside = node('rectangle', 280, 0, 20, 20)
  child.children = [leaf.id]
  board.children = [child.id]
  const wire = node('vector', 0, 220, 80, 10)
  const connect = (nodeId: string) => { wire.connector = { from: { point: { x: 0, y: 0 }, nodeId, anchor: { x: 0.5, y: 0.5 } }, to: { point: { x: 80, y: 0 } }, style: 'straight' } }
  document.nodes = { [board.id]: board, [child.id]: child, [leaf.id]: leaf, [outside.id]: outside, [wire.id]: wire }
  document.pages[0].children = [board.id, outside.id, wire.id]
  const rotation = { [board.id]: { transform: [0, 1, -1, 0, 15, 4] as DesignNode['transform'] } }
  const translated: DesignDocument = { ...document, nodes: { ...document.nodes, [board.id]: { ...board, transform: [1, 0, 0, 1, 40, 28] } } }
  connect(outside.id)
  expect(new PoseTopology(document).permitsPose).toBe(true)
  expect(new TranslationPreviewPlan(document, [board.id], undefined, 'document-pose').acceptsAffine(rotation)).toBe(true)
  expect(translationOnlyChanges(document, translated)).toEqual([board.id])
  for (const nodeId of [child.id, leaf.id]) {
    connect(nodeId)
    const aimed = { ...document, nodes: { ...document.nodes, [wire.id]: { ...wire } } }
    expect(new TranslationPreviewPlan(aimed, [board.id], undefined, 'document-pose').acceptsAffine(rotation)).toBe(false)
    const moved: DesignDocument = { ...aimed, nodes: { ...aimed.nodes, [board.id]: { ...board, transform: [1, 0, 0, 1, 40, 28] } } }
    expect(translationOnlyChanges(aimed, moved)).toBeNull()
  }
})

test('a connector or code block on another node does not reject a placement-only edit', () => {
  const { document, moving, other, translated } = fixture()
  other.connector = { from: { point: { x: 0, y: 0 } }, to: { point: { x: 1, y: 1 } }, style: 'straight' }
  other.board = { kind: 'code-block', language: 'rust' }
  expect(translationOnlyChanges(document, translated())).toEqual([moving.id])
})

test.each(['start', 'center', 'end', 'stretch', 'scale'] as const)('constraints admit only exact per-axis fixed points: %s', mode => {
  const f = fixture()
  f.moving.constraints = { horizontal: mode, vertical: mode, referenceWidth: 300, referenceHeight: 200 }
  expect(translationOnlyChanges(f.document, f.translated())).toEqual([f.moving.id])
})

test('missing/mismatched references, rounding and signed zero keep full resolution', () => {
  for (const variant of ['missing', 'mismatch', 'end-rounding', 'negative-zero']) {
    const f = fixture()
    f.moving.constraints = { horizontal: 'end', vertical: 'center', referenceWidth: 300, referenceHeight: 200 }
    if (variant === 'missing') delete f.moving.constraints.referenceWidth
    if (variant === 'mismatch') f.moving.constraints.referenceWidth = 299
    if (variant === 'end-rounding') { f.parent.width = 1e7; f.moving.constraints.referenceWidth = 1e7 }
    const after = f.translated()
    if (variant === 'end-rounding') after.nodes[f.moving.id].transform[4] = 0.1
    if (variant === 'negative-zero') after.nodes[f.moving.id].transform[4] = -0
    expect(translationOnlyChanges(f.document, after)).toBeNull()
  }
})

test('constraints on an actual page root are inert while orphans remain inadmissible', () => {
  const f = fixture()
  f.parent.constraints = { horizontal: 'scale', vertical: 'scale' }
  expect(translationOnlyChanges(f.document, f.translated())).toEqual([f.moving.id])
  f.document.pages[0].children = []
  expect(translationOnlyChanges(f.document, f.translated())).toBeNull()
})

test('early authoritative sync admits standalone hug text leaves for rigid translation while keeping default-off conservative', () => {
  const document = blank('hug-text')
  const parent = node('frame', 0, 0, 400, 300)
  const label = node('text', 20, 30, 80, 24)
  label.text = '87,859'
  label.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  parent.children = [label.id]
  document.nodes = { [parent.id]: parent, [label.id]: label }
  document.pages[0].children = [parent.id]
  const translated: DesignDocument = {
    ...document,
    nodes: { ...document.nodes, [label.id]: { ...label, transform: [1, 0, 0, 1, 60, 75] } },
  }
  const rotated: DesignDocument = {
    ...document,
    nodes: { ...document.nodes, [label.id]: { ...label, transform: [0, 1, -1, 0, 60, 75] } },
  }

  // Promoted default-on permits hug-sized text leaf translations; explicit '0' kill-switch disables it.
  expect(translationOnlyChanges(document, translated)).toEqual([label.id])
  expect(translationOnlyChanges(document, rotated)).toBeNull()
  expect(new TranslationPreviewPlan(document, [label.id], undefined, 'pixels').accepts({ [label.id]: { transform: [1, 0, 0, 1, 60, 75] } })).toBe(false)
  expect(new TranslationPreviewPlan(document, [label.id], undefined, 'document-pose').accepts({ [label.id]: { transform: [1, 0, 0, 1, 60, 75] } })).toBe(true)
  expect(new TranslationPreviewPlan(document, [label.id], undefined, 'document-pose').acceptsAffine({ [label.id]: { transform: [0, 1, -1, 0, 60, 75] } })).toBe(false)

  vi.stubEnv('VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC', '0')
  try {
    expect(translationOnlyChanges(document, translated)).toBeNull()
    expect(new TranslationPreviewPlan(document, [label.id], undefined, 'document-pose').accepts({ [label.id]: { transform: [1, 0, 0, 1, 60, 75] } })).toBe(false)
  } finally {
    vi.unstubAllEnvs()
  }
})

test('published paged snapshots inherit exact topology without materializing the node table', () => {
  const doc = blank('paged topology')
  for (let index = 0; index < 600; index++) {
    const item = node('rectangle', index % 20 * 20, Math.floor(index / 20) * 20, 10, 10)
    doc.nodes[item.id] = item
    doc.pages[0].children.push(item.id)
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const registered = publishImmutableRows(doc, doc, []) as DesignDocument
  expect(immutableDocument(registered)).toBe(true)
  const target = doc.pages[0].children[300]
  const updated = produceDocumentDraft(registered, draft => { draft.nodes[target].name = 'renamed' })
  expect(projectionShape(updated, registered)?.materialized).toBe(false)
  const fresh = new PoseTopology(registered)
  const inherited = new PoseTopology(updated)
  expect(inherited.matches(updated)).toBe(true)
  expect(projectionShape(updated, registered)?.materialized).toBe(false)
  expect([...inherited.entries()]).toEqual([...fresh.entries()])
  expect(inherited.hasSketchMasks).toBe(fresh.hasSketchMasks)
  expect(inherited.hasRepeats).toBe(fresh.hasRepeats)
  expect(inherited.permitsPose).toBe(fresh.permitsPose)
})

test('topology inheritance rejects mask visibility and corner changes', () => {
  const doc = blank('mask topology')
  for (let index = 0; index < 600; index++) {
    const item = node('rectangle', index % 20 * 20, Math.floor(index / 20) * 20, 10, 10)
    doc.nodes[item.id] = item
    doc.pages[0].children.push(item.id)
  }
  const base = doc.nodes[doc.pages[0].children[0]]
  const mask = doc.nodes[doc.pages[0].children[1]]
  mask.mask = true
  mask.maskType = 'alpha'
  expect(freezeOwnedDocument(doc)).toBe(true)
  const paged = produceDocumentDraft(publishImmutableRows(doc, doc, []) as DesignDocument, draft => {
    draft.nodes[base.id].name = 'paged'
  })
  expect(new PoseTopology(paged).hasSketchMasks).toBe(true)
  const hidden = produceDocumentDraft(paged, draft => { draft.nodes[mask.id].visible = false })
  expect(new PoseTopology(hidden).hasSketchMasks).toBe(false)
  const cornered = produceDocumentDraft(paged, draft => { draft.nodes[base.id].autoCorners = true })
  expect(new PoseTopology(cornered).permitsPose).toBe(false)
})
