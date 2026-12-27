import assert from 'node:assert/strict'
import test from 'node:test'
import { readSymbolOverrides } from '../src/sketch-symbol-overrides.mjs'
import {
  bytesFromPreview,
  clientList,
  downloadNodeIds,
  exportPlan,
  validateFigmaOperation,
} from '../src/figma-facade-helpers.mjs'

function makeOperation(handlers) {
  return {
    target: { documentId: 'doc-1', session: 1 },
    async callTool(method, request) {
      const handler = handlers[method]
      if (!handler) return { ok: false, error: { code: 'not_found', message: method } }
      const result = handler(request.params)
      if (result?.ok === false) return result
      return {
        ok: true,
        documentId: 'doc-1',
        session: 1,
        revision: 1,
        result,
      }
    },
  }
}

test('#8147 sketch-symbol-overrides rejects unsafe IDs, ghost pageIds, and empty nested componentIds', async () => {
  const baseOp = makeOperation({
    design_document_get: () => ({
      id: 'doc-1',
      pages: [{ id: 'page-1', name: 'Page 1', children: ['inst-1'] }],
    }),
    design_node_get: ({ id }) => ({
      node: {
        id,
        kind: 'frame',
        name: 'Instance',
        instance: { componentId: 'comp-1', overrides: {} },
      },
      parentId: 'page-1',
      pageId: 'page-1',
    }),
    design_component_get: () => ({
      id: 'comp-1',
      component: { disabledOverrides: [] },
      children: [],
      template: {},
    }),
  })

  // Control characters, DEL, and lone surrogates in instanceID must be rejected.
  for (const badId of ['inst\x001', 'inst\n1', 'inst\x7f1', 'inst\uD8001', '__proto__']) {
    const res = await readSymbolOverrides(baseOp, true, {
      targetDocumentID: 'doc-1',
      instanceID: badId,
      expectedSession: 1,
      expectedRevision: 1,
    })
    assert.equal(res.ok, false, `expected invalid_params for ${JSON.stringify(badId)}`)
    assert.equal(res.error.code, 'invalid_params')
  }

  // Ghost pageId not in doc.pages must fail closed.
  const ghostOp = makeOperation({
    design_document_get: () => ({
      id: 'doc-1',
      pages: [{ id: 'page-1', name: 'Page 1', children: [] }],
    }),
    design_node_get: ({ id }) => ({
      node: {
        id,
        kind: 'frame',
        name: 'Ghost',
        instance: { componentId: 'comp-1', overrides: {} },
      },
      parentId: 'nonexistent-page-id',
      pageId: 'nonexistent-page-id',
    }),
    design_component_get: () => ({
      id: 'comp-1',
      component: { disabledOverrides: [] },
      children: [],
      template: {},
    }),
  })
  const ghostRes = await readSymbolOverrides(ghostOp, true, {
    targetDocumentID: 'doc-1',
    instanceID: 'inst-ghost',
    expectedSession: 1,
    expectedRevision: 1,
  })
  assert.equal(ghostRes.ok, false)
  assert.equal(ghostRes.error.code, 'not_found')

  // Malformed nested instance with empty componentId must return invalid_override_snapshot instead of recursing children.
  const badNestedOp = makeOperation({
    design_document_get: () => ({
      id: 'doc-1',
      pages: [{ id: 'page-1', name: 'Page 1', children: ['inst-1'] }],
    }),
    design_node_get: ({ id }) => {
      if (id === 'inst-1') {
        return {
          node: { id: 'inst-1', kind: 'frame', name: 'RootInst', instance: { componentId: 'comp-1', overrides: {} } },
          parentId: 'page-1',
          pageId: 'page-1',
        }
      }
      if (id === 'nested-inst') {
        return {
          node: {
            id: 'nested-inst',
            kind: 'frame',
            name: 'BrokenNested',
            componentKey: 'nested-inst',
            instance: { componentId: '' },
            children: ['child-text'],
          },
          parentId: 'comp-1',
          pageId: 'page-1',
        }
      }
      return {
        node: { id: 'child-text', kind: 'text', name: 'Leaked', componentKey: 'child-text', text: 'Should not read' },
        parentId: 'nested-inst',
        pageId: 'page-1',
      }
    },
    design_component_get: () => ({
      id: 'comp-1',
      component: { disabledOverrides: [] },
      children: ['nested-inst'],
      template: { 'nested-inst': 'nested-inst', 'child-text': 'child-text' },
    }),
  })
  const nestedRes = await readSymbolOverrides(badNestedOp, true, {
    targetDocumentID: 'doc-1',
    instanceID: 'inst-1',
    expectedSession: 1,
    expectedRevision: 1,
  })
  assert.equal(nestedRes.ok, false)
  assert.equal(nestedRes.error.code, 'invalid_override_snapshot')
})

test('#8147 figma-facade-helpers validates exportPlan, bytesFromPreview, clientList, downloadNodeIds, and validateFigmaOperation', () => {
  assert.throws(() => exportPlan({}, { defaultFormat: 'exe', defaultScale: -99 }), RangeError)
  assert.throws(() => exportPlan({}, { defaultScale: Number.NaN }), RangeError)
  assert.deepEqual(exportPlan({}, { defaultFormat: 'png', defaultScale: 2 }), {
    format: 'png',
    scale: 2,
    scaleFromSettings: false,
    pdfEncoding: undefined,
    authoredScaleIgnored: false,
  })

  // bytesFromPreview rejects unsafe SVG and non-PNG payloads, accepts valid headers.
  assert.equal(bytesFromPreview({ content: '<script>alert(1)</script>' }, 'image/svg+xml'), null)
  assert.equal(bytesFromPreview({ content: '<svg onload="alert(1)"></svg>' }, 'image/svg+xml'), null)
  assert.equal(bytesFromPreview({ dataUrl: `data:image/png;base64,${Buffer.from('not-a-png').toString('base64')}` }, 'image/png'), null)
  assert.ok(bytesFromPreview({ content: '<svg width="10" height="10"/>' }, 'image/svg+xml'))
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.deepEqual(bytesFromPreview({ dataUrl: `data:image/png;base64,${pngHeader.toString('base64')}` }, 'image/png'), pngHeader)

  // clientList & downloadNodeIds reject prototype keys, control chars, and lone surrogates.
  assert.ok(clientList('__proto__', 'clientFrameworks').error)
  assert.ok(clientList('react\u0000', 'clientFrameworks').error)
  assert.ok(clientList('react\uD800', 'clientFrameworks').error)
  assert.ok(downloadNodeIds('__proto__').error)
  assert.ok(downloadNodeIds('constructor').error)

  // validateFigmaOperation enforces safe IDs, finite bounds, invertible transforms, name length, and fill count.
  assert.ok(validateFigmaOperation({ op: 'update', nodeId: '__proto__', width: 10 }))
  assert.ok(validateFigmaOperation({ op: 'update', nodeId: 'n1', width: 1e308 }))
  assert.ok(validateFigmaOperation({ op: 'update', nodeId: 'n1', transform: [0, 0, 0, 0, 0, 0] }))
  assert.ok(validateFigmaOperation({ op: 'update', nodeId: 'n1', name: 'x'.repeat(100_000) }))
  assert.ok(validateFigmaOperation({ op: 'update', nodeId: 'n1', fills: Array.from({ length: 2000 }, () => ({ bogus: true })) }))
  assert.ok(validateFigmaOperation({ op: 'create', kind: 'rectangle', parentId: 'p\x001', width: 10 }))
  assert.ok(validateFigmaOperation({ op: 'create', kind: 'rectangle', parentId: 'p\uD8001', width: 10 }))
  assert.ok(validateFigmaOperation({ op: 'create', kind: 'rectangle', width: 1e308 }))
  assert.equal(validateFigmaOperation({ op: 'create', kind: 'rectangle', width: 100, height: 50 }), null)
})
