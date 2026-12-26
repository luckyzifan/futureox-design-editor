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

function makeFacade({ includeDocumentGet = true, documentReply = null, nextOffset = null } = {}) {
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
          result: { items: sampleReviews, total: sampleReviews.length, nextOffset },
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

  // An unfiltered read still needs page metadata to exclude internal threads.
  const plainRes = await facade.callTool('get_comments', {})
  assert.equal(plainRes.ok, false)
  assert.equal(plainRes.error.code, 'unsupported_method')
  assert.deepEqual(requests, [])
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

test('#7456 get_comments isolates protected pages across full & filtered paths, rejects component/instance frameID, and save_comment enforces strict pageID/pageId exclusivity', async () => {
  const revOn = (id, pageId, nodeId) => ({
    id,
    pageId,
    ...(nodeId === undefined ? {} : { nodeId }),
    kind: 'comment',
    resolved: false,
    position: { x: 10, y: 20 },
    messages: [{ id: `${id}-m1`, author: 'Reviewer', text: id, createdAt: 1 }],
  })
  const reviews = [
    revOn('rev_main', 'page_main', 'frame_main'),
    revOn('rev_inst', 'page_main', 'inst_main'),
    revOn('rev_comp', 'page_main', 'comp_main'),
    revOn('rev_lib', 'page_ext_lib', 'lib_frame'),
    revOn('rev_lib_sec', 'page_ext_lib', 'lib_sec'),
    revOn('rev_hidden', 'page_hidden', 'hidden_frame'),
    revOn('rev_aux', 'page_aux', 'aux_frame'),
    revOn('rev_internal_flag', 'page_internal_flag', 'internal_flag_frame'),
  ]
  const tree = {
    id: DOC_ID,
    name: 'Protected Comments 7456',
    nodeCount: 9,
    pages: [
      { id: 'page_main', name: 'Main Page', children: ['frame_main', 'comp_main', 'inst_main'] },
      { id: 'page_ext_lib', name: 'ExtLib', children: ['lib_sec'] },
      { id: 'page_hidden', name: 'Internal', children: ['hidden_frame'] },
      { id: 'page_aux', name: 'Symbols', children: ['aux_frame'] },
      { id: 'page_internal_flag', name: 'FlaggedInternal', internalOnly: true, children: ['internal_flag_frame'] },
    ],
    nodes: {
      archived: {id:'archived',kind:'frame',component:{},children:[]},
      frame_main: { id: 'frame_main', name: 'MainFrame', kind: 'frame', children: [] },
      comp_main: { id: 'comp_main', name: 'MainComponent', kind: 'frame', component: {}, children: [] },
      inst_main: { id: 'inst_main', name: 'MainInstance', kind: 'frame', instance: { componentId: 'comp_main' }, children: [] },
      lib_sec: { id: 'lib_sec', name: 'LibSection', kind: 'section', children: ['lib_frame'] },
      lib_frame: { id: 'lib_frame', name: 'LibFrame', kind: 'frame', children: [] },
      hidden_frame: { id: 'hidden_frame', name: 'HiddenFrame', kind: 'frame', children: [] },
      aux_frame: { id: 'aux_frame', name: 'AuxFrame', kind: 'frame', children: [] },
      internal_flag_frame: { id: 'internal_flag_frame', name: 'InternalFlagFrame', kind: 'frame', children: [] },
    },
    designSystem: {
      libraries: {
        lib1: { name: 'ExtLib', pageId: 'page_ext_lib', componentIds: ['lib_frame'] },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: ['page_hidden'] },
        sketchAuxiliaryPages: { page_aux: 'Symbols' },
      },
    },
  }
  const createRequests = [], otherWrites = []
  const methods = [
    ...['review.reply', 'review.edit', 'review.delete', 'review.deleteMessage'].map(name => ({
      name, description: 'mutate', mutates: true, inputSchema: { type: 'object', additionalProperties: true },
    })),
    { name: 'document.get', description: 'doc', mutates: false, inputSchema: { type: 'object' } },
    { name: 'review.list', description: 'list', mutates: false, inputSchema: { type: 'object' } },
    { name: 'review.create', description: 'create', mutates: true, inputSchema: { type: 'object', additionalProperties: true } },
  ]
  const backend = new OperationBackend({
    capabilities: { version: 1, methods },
    scope: 'write',
    target: { documentId: DOC_ID, session: SESSION },
    execute: async request => {
      if (request.method === 'document.get') {
        const result = request.params?.includeNodes ? tree : {
          id: tree.id, name: tree.name, pages: tree.pages, designSystem: tree.designSystem, nodeCount: tree.nodeCount,
        }
        return { ok: true, method: request.method, documentId: DOC_ID, session: SESSION, revision: REVISION, result }
      }
      if (request.method === 'review.list') {
        const filtered = request.params?.pageId
          ? reviews.filter(r => r.pageId === request.params.pageId)
          : reviews
        return {
          ok: true,
          method: request.method,
          documentId: DOC_ID,
          session: SESSION,
          revision: REVISION,
          result: { items: filtered, total: filtered.length, nextOffset: null },
        }
      }
      if (request.method !== 'review.create') {
        otherWrites.push(request)
        return { ok: true, documentId: DOC_ID, session: SESSION, revision: REVISION + 1, result: {} }
      }
      if (request.method === 'review.create') {
        createRequests.push(request)
        return {
          ok: true,
          method: request.method,
          documentId: DOC_ID,
          session: SESSION,
          revision: REVISION + 1,
          result: revOn('rev_created', request.params.pageId),
        }
      }
      return { ok: false, error: { code: 'unsupported_method' } }
    },
  })
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })

  // 1. Unfiltered full listing excludes every protected page comment and reports accurate total.
  const all = await facade.callTool('get_comments', {})
  assert.equal(all.ok, true)
  assert.deepEqual(all.result.threads.map(t => t.id), ['rev_main', 'rev_inst', 'rev_comp'])
  assert.equal(all.result.total, 3)

  // Direct thread ID lookups on protected pages return not_found.
  for (const hiddenThread of ['rev_lib', 'rev_lib_sec', 'rev_hidden', 'rev_aux', 'rev_internal_flag']) {
    const byId = await facade.callTool('get_comments', { annotationID: hiddenThread })
    assert.equal(byId.ok, false, hiddenThread)
    assert.equal(byId.error.code, 'not_found', hiddenThread)
  }

  // Protected pageID / frameID / sectionID filters fail closed with not_found.
  for (const pageID of ['page_ext_lib', 'page_hidden', 'page_aux', 'page_internal_flag']) {
    const res = await facade.callTool('get_comments', { pageID })
    assert.equal(res.ok, false, pageID)
    assert.equal(res.error.code, 'not_found', pageID)
  }
  for (const frameID of ['lib_frame', 'hidden_frame', 'aux_frame', 'internal_flag_frame']) {
    const res = await facade.callTool('get_comments', { frameID })
    assert.equal(res.ok, false, frameID)
    assert.equal(res.error.code, 'not_found', frameID)
  }
  const libSec = await facade.callTool('get_comments', { sectionID: 'lib_sec' })
  assert.equal(libSec.ok, false)
  assert.equal(libSec.error.code, 'not_found')

  // 2. frameID rejects component instances and main components, while accepting ordinary frames.
  const instAsFrame = await facade.callTool('get_comments', { frameID: 'inst_main' })
  assert.equal(instAsFrame.ok, false)
  assert.equal(instAsFrame.error.code, 'invalid_params')

  const compAsFrame = await facade.callTool('get_comments', { frameID: 'comp_main' })
  assert.equal(compAsFrame.ok, false)
  assert.equal(compAsFrame.error.code, 'invalid_params')

  const mainFrame = await facade.callTool('get_comments', { frameID: 'frame_main' })
  assert.equal(mainFrame.ok, true)
  assert.deepEqual(mainFrame.result.threads.map(t => t.id), ['rev_main'])

  // 3. save_comment rejects supplying both pageID and pageId even when equal.
  const fence = { targetDocumentID: DOC_ID, expectedSession: SESSION, expectedRevision: REVISION, text: 'Hello', x: 5, y: 10 }
  const dualEqual = await facade.callTool('save_comment', { ...fence, pageID: 'page_main', pageId: 'page_main' })
  assert.equal(dualEqual.ok, false)
  assert.equal(dualEqual.error.code, 'invalid_params')

  const dualDifferent = await facade.callTool('save_comment', { ...fence, pageID: 'page_main', pageId: 'page_other' })
  assert.equal(dualDifferent.ok, false)
  assert.equal(dualDifferent.error.code, 'invalid_params')
  assert.equal(createRequests.length, 0)

  // Single pageID or single pageId succeeds.
  for (const pageID of ['page_ext_lib', 'page_hidden', 'page_internal_flag']) {
    const denied = await facade.callTool('save_comment', {...fence,pageID})
    assert.equal(denied.ok,false)
  }
  assert.equal((await facade.callTool('save_comment',{...fence,pageID:'page_main',text:'  '})).ok,false)
  assert.equal(createRequests.length,0)
  const guard = { targetDocumentID: DOC_ID, expectedSession: SESSION, expectedRevision: REVISION }
  for (const [method, extra] of [['save_comment', { text: 'Reply' }], ['edit_comment', { text: 'Edit', messageID: 'm1' }],
    ['delete_comment', {}], ['delete_comment', { messageID: 'm1' }]]) {
    const denied = await facade.callTool(method, { ...guard, annotationID: 'rev_hidden', ...extra })
    assert.equal(denied.error?.code, 'not_found')
  }
  assert.equal(otherWrites.length, 0)
  for (const nodeID of ['hidden_frame', 'lib_frame', 'archived', 'missing']) {
    const denied = await facade.callTool('save_comment', { ...fence, pageID: 'page_main', nodeID })
    assert.equal(denied.error?.code, 'not_found')
  }
  assert.equal(createRequests.length, 0)
  const singleUpper = await facade.callTool('save_comment', { ...fence, pageID: 'page_main', nodeID: 'frame_main' })
  assert.equal(singleUpper.ok, true)
  const singleLower = await facade.callTool('save_comment', { ...fence, pageId: 'page_main' })
  assert.equal(singleLower.ok, true)
  assert.equal(createRequests.length, 2)
})

test('#7645 a non-advancing review cursor fails on the first reply',async()=>{
  const {facade,requests}=makeFacade({nextOffset:0})
  const result=await facade.callTool('get_comments',{resolved:false})
  assert.equal(result.ok,false)
  assert.equal(result.error.code,'invalid_comments_snapshot')
  assert.equal(requests.filter(r=>r.method==='review.list').length,1)
})
