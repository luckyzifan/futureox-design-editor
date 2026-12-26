import test from 'node:test'
import assert from 'node:assert/strict'
import { OperationBackend } from '../src/operation-backend.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

const DOC_ID = 'doc-7341'
const SESSION = 5
const REVISION = 9

const review = (id, nodeId) => ({
  id,
  pageId: 'page-1',
  ...(nodeId === undefined ? {} : { nodeId }),
  kind: 'comment',
  resolved: false,
  position: { x: 10, y: 20 },
  messages: [{ id: `${id}-m1`, author: 'Reviewer', text: id, createdAt: 1 }],
})

const sampleReviews = [
  review('rev-section-direct', 'sec-1'),
  review('rev-frame-direct', 'frame-1'),
  review('rev-child-descendant', 'rect-1'),
  review('rev-variant-child', 'variant-rect'),
  review('rev-graphic-child', 'graphic-rect'),
  review('rev-page', undefined),
]

const sampleTree = {
  id: DOC_ID,
  name: 'Comments Tree 7341',
  nodeCount: 7,
  pages: [{ id: 'page-1', name: 'Page 1', children: ['sec-1', 'vset-1', 'graphic-1'] }],
  nodes: {
    'sec-1': { id: 'sec-1', name: 'HeroSection', kind: 'section', children: ['frame-1'] },
    'frame-1': { id: 'frame-1', name: 'CardFrame', kind: 'frame', children: ['rect-1'] },
    'rect-1': { id: 'rect-1', name: 'PlainRect', kind: 'rectangle', children: [] },
    'vset-1': { id: 'vset-1', name: 'ButtonSet', kind: 'frame', componentSet: true, children: ['variant-rect'] },
    'variant-rect': { id: 'variant-rect', name: 'VariantInner', kind: 'rectangle', children: [] },
    'graphic-1': { id: 'graphic-1', name: 'IconGraphic', kind: 'frame', graphic: true, children: ['graphic-rect'] },
    'graphic-rect': { id: 'graphic-rect', name: 'GraphicInner', kind: 'rectangle', children: [] },
  },
}

function makeFacade({ includeDocumentGet = true, documentReply = null } = {}) {
  const methods = [
    { name: 'review.list', description: 'list', mutates: false, inputSchema: { type: 'object' } },
    ...(includeDocumentGet
      ? [{ name: 'document.get', description: 'doc', mutates: false, inputSchema: { type: 'object' } }]
      : []),
  ]
  const requests = []
  const backend = new OperationBackend({
    capabilities: { version: 1, methods },
    scope: 'read',
    target: { documentId: DOC_ID, session: SESSION },
    execute: async request => {
      requests.push(request)
      if (request.method === 'review.list') {
        return {
          ok: true,
          method: request.method,
          documentId: DOC_ID,
          session: SESSION,
          revision: REVISION,
          result: { items: sampleReviews, total: sampleReviews.length, nextOffset: null },
        }
      }
      if (request.method === 'document.get') {
        if (documentReply) return documentReply
        return {
          ok: true,
          method: request.method,
          documentId: DOC_ID,
          session: SESSION,
          revision: REVISION,
          result: sampleTree,
        }
      }
      return { ok: false, error: { code: 'unsupported_method' } }
    },
  })
  return { facade: new SketchCompatibilityBackend({ connect: async () => backend }), requests }
}

test('#7341 get_comments fails closed when design_document_get is not granted for frameID/sectionID', async () => {
  const { facade, requests } = makeFacade({ includeDocumentGet: false })

  const frameRes = await facade.callTool('get_comments', { frameID: 'frame-1' })
  assert.equal(frameRes.ok, false)
  assert.equal(frameRes.error.code, 'unsupported_filter')

  const sectionRes = await facade.callTool('get_comments', { sectionID: 'sec-1' })
  assert.equal(sectionRes.ok, false)
  assert.equal(sectionRes.error.code, 'unsupported_filter')

  // Fails closed before scanning reviews.
  assert.deepEqual(requests, [])

  // Unfiltered reads still work when review.list is granted.
  const plainRes = await facade.callTool('get_comments', {})
  assert.equal(plainRes.ok, true)
  assert.equal(plainRes.result.total, sampleReviews.length)
})

test('#7341 get_comments fails closed when design_document_get fails or returns invalid snapshot', async () => {
  const failedDoc = makeFacade({
    documentReply: { ok: false, error: { code: 'internal_error', message: 'snapshot failed' } },
  })
  const errExisting = await failedDoc.facade.callTool('get_comments', { frameID: 'frame-1' })
  assert.equal(errExisting.ok, false)
  assert.equal(errExisting.error.code, 'comment_unavailable')

  const errMissing = await failedDoc.facade.callTool('get_comments', { frameID: 'does-not-exist' })
  assert.equal(errMissing.ok, false)
  assert.equal(errMissing.error.code, 'comment_unavailable')

  const badCount = makeFacade({
    documentReply: {
      ok: true,
      method: 'document.get',
      documentId: DOC_ID,
      session: SESSION,
      revision: REVISION,
      result: { ...sampleTree, nodeCount: 999 },
    },
  })
  const badSnapshotRes = await badCount.facade.callTool('get_comments', { sectionID: 'sec-1' })
  assert.equal(badSnapshotRes.ok, false)
  assert.equal(badSnapshotRes.error.code, 'invalid_comments_snapshot')

  const revDrift = makeFacade({
    documentReply: {
      ok: true,
      method: 'document.get',
      documentId: DOC_ID,
      session: SESSION,
      revision: REVISION + 1,
      result: sampleTree,
    },
  })
  const revDriftRes = await revDrift.facade.callTool('get_comments', { frameID: 'frame-1' })
  assert.equal(revDriftRes.ok, false)
  assert.equal(revDriftRes.error.code, 'revision_mismatch')
})

test('#7341 get_comments validates frameID and sectionID target node kinds and existence', async () => {
  const { facade } = makeFacade()

  // Missing IDs return not_found.
  assert.equal((await facade.callTool('get_comments', { frameID: 'does-not-exist' })).error.code, 'not_found')
  assert.equal((await facade.callTool('get_comments', { sectionID: 'does-not-exist' })).error.code, 'not_found')

  // Plain rectangle rejected for both sectionID and frameID.
  const rectAsSection = await facade.callTool('get_comments', { sectionID: 'rect-1' })
  assert.equal(rectAsSection.ok, false)
  assert.equal(rectAsSection.error.code, 'invalid_params')

  const rectAsFrame = await facade.callTool('get_comments', { frameID: 'rect-1' })
  assert.equal(rectAsFrame.ok, false)
  assert.equal(rectAsFrame.error.code, 'invalid_params')

  // Plain frame rejected as sectionID; section and componentSet rejected as frameID.
  assert.equal((await facade.callTool('get_comments', { sectionID: 'frame-1' })).error.code, 'invalid_params')
  assert.equal((await facade.callTool('get_comments', { frameID: 'sec-1' })).error.code, 'invalid_params')
  assert.equal((await facade.callTool('get_comments', { frameID: 'vset-1' })).error.code, 'invalid_params')

  // Valid frame (plain & graphic) and valid section / Variant Set succeed with descendants.
  const validFrame = await facade.callTool('get_comments', { frameID: 'frame-1' })
  assert.equal(validFrame.ok, true)
  assert.deepEqual(validFrame.result.threads.map(t => t.id), ['rev-frame-direct', 'rev-child-descendant'])

  const validGraphic = await facade.callTool('get_comments', { frameID: 'graphic-1' })
  assert.equal(validGraphic.ok, true)
  assert.deepEqual(validGraphic.result.threads.map(t => t.id), ['rev-graphic-child'])

  const validSection = await facade.callTool('get_comments', { sectionID: 'sec-1' })
  assert.equal(validSection.ok, true)
  assert.deepEqual(
    validSection.result.threads.map(t => t.id),
    ['rev-section-direct', 'rev-frame-direct', 'rev-child-descendant'],
  )

  const validVariantSet = await facade.callTool('get_comments', { sectionID: 'vset-1' })
  assert.equal(validVariantSet.ok, true)
  assert.deepEqual(validVariantSet.result.threads.map(t => t.id), ['rev-variant-child'])
})
