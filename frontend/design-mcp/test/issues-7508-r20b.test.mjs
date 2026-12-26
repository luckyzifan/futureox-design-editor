import test from 'node:test'
import assert from 'node:assert/strict'
import { readSketchLayerTree } from '../src/sketch-layer-tree.mjs'
import { LocalWeaveRuntime, encodeRgbaPng } from '../src/figma-weave.mjs'
import { bindingRefs, selectSvgAssetNodes } from '../src/figma-facade-helpers.mjs'

function makeOperation(document) {
  return {
    target: { documentId: document.id, session: 5 },
    callTool: async () => ({
      ok: true,
      method: 'design_document_get',
      documentId: document.id,
      session: 5,
      revision: 9,
      result: document,
    }),
  }
}

test('#7508 readSketchLayerTree accepts unattached archived components, excludes hidden library pages from nodeCount budget, and formats grid layout metadata', async () => {
  // 1. Document with legitimate unattached archived main component (and its child subtree)
  const docWithArchived = {
    id: 'doc-archived',
    name: 'Archived Fixture',
    nodeCount: 4,
    pages: [{ id: 'p1', name: 'Main', children: ['n1'] }],
    nodes: {
      n1: {
        id: 'n1',
        name: 'GridBox',
        kind: 'frame',
        transform: [1, 0, 0, 1, 0, 0],
        width: 400,
        height: 200,
        layout: {
          mode: 'grid',
          gap: 8,
          lineGap: 16,
          columns: 3,
          padding: [4, 8, 4, 8],
          gridColumns: [
            { mode: 'flex', value: 1 },
            { mode: 'fixed', value: 120 },
            { mode: 'hug' },
          ],
          gridRows: [
            { mode: 'fixed', value: 80 },
            { mode: 'flex', value: 2, min: 40 },
          ],
        },
        children: ['c1'],
      },
      c1: { id: 'c1', name: 'Cell', kind: 'rectangle', transform: [1, 0, 0, 1, 0, 0], width: 50, height: 50, children: [] },
      archivedMaster: { id: 'archivedMaster', name: 'ArchivedButton', kind: 'frame', component: {}, children: ['archivedLabel'] },
      archivedLabel: { id: 'archivedLabel', name: 'Label', kind: 'text', text: 'Old', children: [] },
    },
  }

  const archivedScoped = await readSketchLayerTree(makeOperation(docWithArchived), { layerID: 'n1' })
  assert.equal(archivedScoped.ok, true)
  assert.match(archivedScoped.result.text, /stack=grid gap=8 lineGap=16 columns=3 gridColumns=1fr,120px,hug gridRows=80px,minmax\(40px,2fr\) padding=4,8,4,8/)
  assert.doesNotMatch(archivedScoped.result.text, /archivedMaster|archivedLabel/)

  // Stray non-component unmounted node still fails closed with invalid_document_snapshot
  const corruptedOrphan = {
    ...docWithArchived,
    nodeCount: 3,
    nodes: {
      n1: docWithArchived.nodes.n1,
      c1: docWithArchived.nodes.c1,
      strayRect: { id: 'strayRect', name: 'Stray', kind: 'rectangle', children: [] },
    },
  }
  const orphanRes = await readSketchLayerTree(makeOperation(corruptedOrphan), {})
  assert.equal(orphanRes.ok, false)
  assert.equal(orphanRes.error.code, 'invalid_document_snapshot')

  // 2. Document whose hidden external library page exceeds 10,000 nodes does NOT trigger document_limit on user queries
  const hiddenCount = 10050
  const nodes = {
    u1: { id: 'u1', name: 'UserCard', kind: 'frame', transform: [1, 0, 0, 1, 10, 20], width: 200, height: 100, children: [] },
  }
  const libChildren = []
  for (let i = 0; i < hiddenCount; i++) {
    const id = `lib-${i}`
    libChildren.push(id)
    nodes[id] = { id, name: `LibNode${i}`, kind: 'rectangle', children: [] }
  }
  const hugeLibDoc = {
    id: 'doc-huge-lib',
    name: 'Huge Lib Doc',
    nodeCount: hiddenCount + 1,
    pages: [
      { id: 'page-user', name: 'User Page', children: ['u1'] },
      { id: 'page-lib', name: 'External Library', children: libChildren },
    ],
    nodes,
    designSystem: {
      libraries: {
        kit: { name: 'Giant Kit', pageId: 'page-lib', componentIds: [] },
      },
    },
  }
  const userNodeLookup = await readSketchLayerTree(makeOperation(hugeLibDoc), { layerID: 'u1' })
  assert.equal(userNodeLookup.ok, true)
  assert.equal(userNodeLookup.result.visited, 1)
  assert.match(userNodeLookup.result.text, /id=u1/)

  const userFullSummary = await readSketchLayerTree(makeOperation(hugeLibDoc), {})
  assert.equal(userFullSummary.ok, true)
  assert.equal(userFullSummary.result.visited, 1)
  assert.doesNotMatch(userFullSummary.result.text, /lib-0/)

  // Visible user page exceeding 10,000 nodes STILL fails closed with document_limit
  const hugeUserDoc = {
    id: 'doc-huge-user',
    name: 'Huge User Doc',
    nodeCount: hiddenCount,
    pages: [{ id: 'page-user', name: 'User Page', children: libChildren }],
    nodes: Object.fromEntries(libChildren.map(id => [id, nodes[id]])),
  }
  const hugeUserRes = await readSketchLayerTree(makeOperation(hugeUserDoc), {})
  assert.equal(hugeUserRes.ok, false)
  assert.equal(hugeUserRes.error.code, 'document_limit')
})

test('#7508 LocalWeaveRuntime validates media magic/dimensions, sanitizes fileName, enforces recipeId on getToolRunOutput, and propagates AbortSignal on cancel', async () => {
  const runtime = new LocalWeaveRuntime()
  try {
    // 1. Spoofed non-PNG bytes rejected fail-closed before storage/publish
    let publishCalls = 0
    const spoofed = runtime.uploadAsset(
      {
        recipeId: 'local:asset-inspect',
        assetData: Buffer.from('THIS_IS_NOT_A_PNG_AT_ALL').toString('base64'),
        mimeType: 'image/png',
        fileName: 'spoof.png',
      },
      {
        publishAsset: () => {
          publishCalls += 1
          return { url: 'http://127.0.0.1/assets/x', expiresAt: new Date().toISOString() }
        },
      },
    )
    assert.equal(spoofed.ok, false)
    assert.equal(spoofed.error.code, 'invalid_params')
    assert.equal(publishCalls, 0)
    assert.equal(runtime.uploadedAssets.size, 0)

    // Spoofed SVG rejected fail-closed too
    const spoofedSvg = runtime.uploadAsset({
      recipeId: 'local:asset-inspect',
      content: '<html><script>alert(1)</script></html>',
      mimeType: 'image/svg+xml',
    })
    assert.equal(spoofedSvg.ok, false)
    assert.equal(spoofedSvg.error.code, 'invalid_params')

    // 2. Valid PNG with path-traversal + Content-Disposition injection filename is sanitized
    const pngBytes = encodeRgbaPng(2, 2, Buffer.alloc(2 * 2 * 4, 255))
    let publishedName = ''
    const validUpload = runtime.uploadAsset(
      {
        recipeId: 'local:asset-inspect',
        assetData: pngBytes.toString('base64'),
        mimeType: 'image/png',
        fileName: '../../evil;filename="pwn\r\n.png',
      },
      {
        publishAsset: (_bytes, _mime, name) => {
          publishedName = name
          return { url: 'http://127.0.0.1/assets/ok', expiresAt: new Date().toISOString() }
        },
      },
    )
    assert.equal(validUpload.ok, true)
    assert.equal(validUpload.result.width, 2)
    assert.equal(validUpload.result.height, 2)
    for (const candidate of [validUpload.result.fileName, publishedName]) {
      assert.doesNotMatch(candidate, /\.\.|[/\\;"'\r\n]/)
      assert.ok(candidate.length > 0)
    }

    // 3. getToolRunOutput enforces recipeId matching
    const inspectRun = await runtime.runTool({
      recipeId: 'local:asset-inspect',
      inputs: { assetId: validUpload.result.assetId },
    })
    assert.equal(inspectRun.ok, true)
    const inspectRunId = inspectRun.result.runIds[0]

    const crossRecipe = runtime.getToolRunOutput({
      recipeId: 'local:png-resize',
      runIds: [inspectRunId],
    })
    assert.equal(crossRecipe.ok, false)
    assert.equal(crossRecipe.error.code, 'invalid_params')

    const matchingRecipe = runtime.getToolRunOutput({
      recipeId: 'local:asset-inspect',
      runIds: [inspectRunId],
    })
    assert.equal(matchingRecipe.ok, true)
    assert.equal(matchingRecipe.result.runs[0].recipeId, 'local:asset-inspect')

    // 4. cancelToolRun propagates AbortSignal to underlying desktop IPC call('preview.capture' / 'vector.export')
    for (const [recipeId, expectedMethod] of [
      ['local:node-preview', 'preview.capture'],
      ['local:svg-export', 'vector.export'],
    ]) {
      let receivedSignal = null
      let receivedMethod = null
      let signalAbortedEvent = false
      let resolveStarted
      const started = new Promise(resolve => { resolveStarted = resolve })
      const runPromise = runtime.runTool(
        { recipeId, inputs: { nodeId: '1:2' } },
        {
          call: (method, _params, options) => {
            receivedMethod = method
            receivedSignal = options?.signal ?? null
            receivedSignal?.addEventListener('abort', () => { signalAbortedEvent = true }, { once: true })
            resolveStarted()
            return new Promise(() => {})
          },
        },
      )
      await started
      assert.equal(receivedMethod, expectedMethod)
      assert.ok(receivedSignal instanceof AbortSignal, `${recipeId} must pass AbortSignal to call()`)
      assert.equal(receivedSignal.aborted, false)
      const activeRunId = [...runtime.runs.values()].find(r => r.recipeId === recipeId && r.status === 'running').runId
      const cancelRes = runtime.cancelToolRun({ recipeId, runIds: [activeRunId] })
      assert.equal(cancelRes.ok, true)
      assert.deepEqual(cancelRes.result.cancelledRunIds, [activeRunId])
      assert.equal(receivedSignal.aborted, true)
      assert.equal(signalAbortedEvent, true)
      const finalRun = await runPromise
      assert.equal(finalRun.result.runs[0].status, 'cancelled')
    }
  } finally {
    runtime.close()
  }
})

test('#7508 selectSvgAssetNodes selects nested Frame>Group>Vector as outer icon and skips visible:false vectors; bindingRefs scans stroke.paint and effects', () => {
  const nodes = [
    { id: 'card', kind: 'frame', name: 'Card', parentId: 'page-1' },
    { id: 'label', kind: 'text', name: 'Title', parentId: 'card' },
    { id: 'iconFrame', kind: 'frame', name: 'Icon', parentId: 'card' },
    { id: 'innerGroup', kind: 'group', name: 'Group', parentId: 'iconFrame' },
    { id: 'vec1', kind: 'vector', name: 'Path', parentId: 'innerGroup' },
    { id: 'hiddenVec', kind: 'vector', name: 'Hidden', parentId: 'card', visible: false },
    { id: 'hiddenGroup', kind: 'group', name: 'HiddenGroup', parentId: 'card', visible: false },
    { id: 'vecUnderHidden', kind: 'vector', name: 'HiddenChild', parentId: 'hiddenGroup', visible: true },
    { id: 'emptyFrame', kind: 'frame', name: 'Empty', parentId: 'card' },
    { id: 'emptyGroup', kind: 'group', name: 'EmptyGroup', parentId: 'emptyFrame' },
  ]
  const selected = selectSvgAssetNodes(nodes)
  assert.deepEqual(selected.map(n => n.id), ['iconFrame'])

  const nodeWithBindings = {
    id: 'n1',
    fills: [
      {
        visible: true,
        kind: 'linear',
        stops: [{ position: 0, color: '#000000', bindings: { color: 'var-stop-fill' } }],
      },
    ],
    strokes: [
      {
        visible: true,
        paint: {
          visible: true,
          bindings: { color: 'var-stroke-paint' },
          stops: [{ position: 1, color: '#ffffff', bindings: { color: 'var-stroke-stop' } }],
        },
      },
      {
        visible: false,
        paint: { visible: true, bindings: { color: 'var-hidden-stroke' } },
      },
    ],
    effects: [
      { visible: true, kind: 'shadow', bindings: { color: 'var-effect-shadow' } },
      { visible: true, kind: 'glass', glass: { bindings: { tintColor: 'var-effect-glass' } } },
      { visible: false, kind: 'shadow', bindings: { color: 'var-hidden-effect' } },
    ],
  }
  const refs = bindingRefs(nodeWithBindings)
  const collected = new Set()
  for (const ref of refs) {
    if (ref?.bindings) {
      for (const value of Object.values(ref.bindings)) collected.add(value)
    }
  }
  assert.equal(collected.has('var-stop-fill'), true)
  assert.equal(collected.has('var-stroke-paint'), true)
  assert.equal(collected.has('var-stroke-stop'), true)
  assert.equal(collected.has('var-effect-shadow'), true)
  assert.equal(collected.has('var-effect-glass'), true)
  assert.equal(collected.has('var-hidden-stroke'), false)
  assert.equal(collected.has('var-hidden-effect'), false)
})

test('protected pages survive malformed siblings and archived roots must be genuine components', async () => {
  const { protectedPageIds, validArchivedComponents } = await import('../src/protected-pages.mjs')
  const doc = { designSystem: { libraries: [], sketchContainers: {
    figDocument: { internalPages: ['secret', ''] }, sketchAuxiliaryPages: { aux: true, '': true },
  } } }
  assert.deepEqual(protectedPageIds(doc, { strict: false }).hidden, new Set(['secret', 'aux']))
  for (const bad of [{ pages: 'bad' }, { pages: [{ id: 'page', internalOnly: 'true' }] },
    { designSystem: { sketchContainers: { sketchAuxiliaryPages: { '': true } } } }]) {
    assert.ok(protectedPageIds(bad).error)
  }
  assert.equal(validArchivedComponents({ nodes: null }, new Set()), false)
  const root = { id: 'master', kind: 'frame', children: [], component: {} }
  for (const invalid of [{ component: 'bad' }, { instanceOrigin: {} }, { component: null, componentSet: true }]) {
    assert.equal(validArchivedComponents({ nodeCount: 1, nodes: { master: { ...root, ...invalid } } }, new Set()), false)
  }
})
