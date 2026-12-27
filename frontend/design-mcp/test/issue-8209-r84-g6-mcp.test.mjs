import assert from 'node:assert/strict'
import test from 'node:test'
import { discoverSketchAssets } from '../src/sketch-design-assets.mjs'
import { readSymbolOverrides } from '../src/sketch-symbol-overrides.mjs'

function makeOperation(handlers) {
  return {
    target: { documentId: 'doc-8209', session: 3 },
    async callTool(method, request) {
      const handler = handlers[method]
      if (!handler) return { ok: false, error: { code: 'not_found', message: method } }
      const reply = handler(request.params)
      if (reply && typeof reply.ok === 'boolean') return reply
      return { ok: true, documentId: 'doc-8209', session: 3, revision: 7, result: reply }
    },
  }
}

test('#8209 sketch-symbol-overrides redacts DATA:/file:/// URIs, supports variantTargets & $root.propertyValues, and rejects corrupt override fields', async () => {
  // 1. Uppercase DATA: and file:/// URIs are redacted to null in both source and stored image overrides
  const uriOp = makeOperation({
    design_document_get: () => ({ id: 'doc-8209', pages: [{ id: 'p1', name: 'P1', children: ['inst-1'] }] }),
    design_node_get: ({ id }) => {
      if (id === 'inst-1') {
        return {
          node: {
            id: 'inst-1',
            kind: 'frame',
            name: 'Inst',
            instance: {
              componentId: 'comp-1',
              overrides: {
                photo: { fills: [{ kind: 'image', visible: true, image: 'file:///Users/alice/secret.png' }] },
              },
            },
          },
          parentId: 'p1',
          pageId: 'p1',
        }
      }
      return {
        node: {
          id: 'photo-1',
          kind: 'rectangle',
          name: 'Photo',
          componentKey: 'photo',
          fills: [{ kind: 'image', visible: true, image: 'DATA:image/png;base64,iVBORw0KGgo=' }],
        },
        parentId: 'comp-1',
        pageId: 'p1',
      }
    },
    design_component_get: () => ({
      id: 'comp-1',
      component: { disabledOverrides: [] },
      children: ['photo-1'],
      template: { photo: 'photo-1' },
    }),
  })
  const uriRes = await readSymbolOverrides(uriOp, true, {
    targetDocumentID: 'doc-8209',
    instanceID: 'inst-1',
    expectedSession: 3,
    expectedRevision: 7,
  })
  assert.equal(uriRes.ok, true)
  const imageRow = uriRes.result.rows.find(row => row.property === 'image')
  assert.equal(imageRow.sourceValue, null)
  assert.equal(imageRow.storedValue, null)

  // 2. ComponentSet prop.variantTargets and overrides.$root.propertyValues resolve storedValue
  const propOp = makeOperation({
    design_document_get: () => ({ id: 'doc-8209', pages: [{ id: 'p1', name: 'P1', children: ['inst-v2'] }] }),
    design_node_get: ({ id }) => {
      if (id === 'inst-v2') {
        return {
          node: {
            id: 'inst-v2',
            kind: 'frame',
            name: 'VariantInstance',
            instance: {
              componentId: 'comp-v2',
              overrides: {
                $root: { propertyValues: { titleProp: 'From Root Override' } },
              },
            },
          },
          parentId: 'p1',
          pageId: 'p1',
        }
      }
      return {
        node: {
          id: 'label-v2',
          kind: 'text',
          name: 'Label',
          componentKey: 'label-key-v2',
          text: 'Default Label',
        },
        parentId: 'comp-v2',
        pageId: 'p1',
      }
    },
    design_component_get: () => ({
      id: 'comp-v2',
      component: {
        disabledOverrides: [],
        properties: {
          titleProp: {
            kind: 'text',
            targetKey: 'label-key-v1',
            variantTargets: { 'comp-v1': ['label-key-v1'], 'comp-v2': ['label-key-v2'] },
          },
        },
      },
      children: ['label-v2'],
      template: { 'label-key-v2': 'label-v2' },
    }),
  })
  const propRes = await readSymbolOverrides(propOp, true, {
    targetDocumentID: 'doc-8209',
    instanceID: 'inst-v2',
    expectedSession: 3,
    expectedRevision: 7,
  })
  assert.equal(propRes.ok, true)
  const textRow = propRes.result.rows.find(row => row.property === 'stringValue')
  assert.equal(textRow.storedValue, 'From Root Override')

  // 3. Corrupt override fields fail closed with invalid_override_snapshot
  for (const corrupt of [
    { fills: 12345 },
    { styleRefs: 'corrupt' },
    { bindings: 'corrupt' },
  ]) {
    const corruptOp = makeOperation({
      design_document_get: () => ({ id: 'doc-8209', pages: [{ id: 'p1', name: 'P1', children: ['inst-bad'] }] }),
      design_node_get: ({ id }) => {
        if (id === 'inst-bad') {
          return {
            node: {
              id: 'inst-bad',
              kind: 'frame',
              name: 'BadInst',
              instance: { componentId: 'comp-1', overrides: { box: corrupt } },
            },
            parentId: 'p1',
            pageId: 'p1',
          }
        }
        return {
          node: { id: 'box-1', kind: 'rectangle', name: 'Box', componentKey: 'box', fills: [] },
          parentId: 'comp-1',
          pageId: 'p1',
        }
      },
      design_component_get: () => ({
        id: 'comp-1',
        component: { disabledOverrides: [] },
        children: ['box-1'],
        template: { box: 'box-1' },
      }),
    })
    const corruptRes = await readSymbolOverrides(corruptOp, true, {
      targetDocumentID: 'doc-8209',
      instanceID: 'inst-bad',
      expectedSession: 3,
      expectedRevision: 7,
    })
    assert.equal(corruptRes.ok, false)
    assert.equal(corruptRes.error.code, 'invalid_override_snapshot')
  }
})

test('#8209 sketch-design-assets rejects prototype/control/bidi chars, duplicate pages, cycles, corrupt swatches, and preserves document_mismatch', async () => {
  const allKinds = ['symbol', 'text-style', 'frame-template', 'graphic-template', 'color-swatch', 'layer-style']

  // 1. Prototype keys and control/bidi characters in styles and symbols fail closed
  const protoStyles = Object.defineProperty({}, '__proto__', {
    value: { kind: 'paint', name: 'Proto\x00Style' },
    enumerable: true,
    configurable: true,
    writable: true,
  })
  const badStyleOp = makeOperation({
    design_document_get: () => ({ id: 'doc-8209', designSystem: { styles: protoStyles } }),
  })
  const protoRes = await discoverSketchAssets(badStyleOp, allKinds, { kind: 'layer-style' })
  assert.equal(protoRes.ok, false)
  assert.equal(protoRes.error.code, 'invalid_assets_snapshot')

  const ctrlStyleOp = makeOperation({
    design_document_get: () => ({
      id: 'doc-8209',
      designSystem: { styles: { 'style\nctrl': { kind: 'text', name: 'Line1\nLine2' } } },
    }),
  })
  const ctrlRes = await discoverSketchAssets(ctrlStyleOp, allKinds, { kind: 'text-style' })
  assert.equal(ctrlRes.ok, false)
  assert.equal(ctrlRes.error.code, 'invalid_assets_snapshot')

  const bidiSymbolOp = makeOperation({
    design_document_get: () => ({
      id: 'doc-8209',
      nodeCount: 1,
      pages: [{ id: 'p1', children: ['c1'] }],
      nodes: {
        c1: { id: 'c1', name: 'Btn\x07\n\u202eEvil', kind: 'frame', component: {}, children: [] },
      },
    }),
  })
  const bidiRes = await discoverSketchAssets(bidiSymbolOp, allKinds, { kind: 'symbol' })
  assert.equal(bidiRes.ok, false)
  assert.equal(bidiRes.error.code, 'invalid_assets_snapshot')

  // 2. Duplicate page IDs and cyclic node graphs fail closed
  const dupPageOp = makeOperation({
    design_document_get: () => ({
      id: 'doc-8209',
      nodeCount: 1,
      pages: [{ id: 'p1', children: ['c1'] }, { id: 'p1', children: [] }],
      nodes: { c1: { id: 'c1', name: 'Valid', kind: 'frame', component: {}, children: [] } },
    }),
  })
  const dupRes = await discoverSketchAssets(dupPageOp, allKinds, { kind: 'symbol' })
  assert.equal(dupRes.ok, false)
  assert.equal(dupRes.error.code, 'invalid_assets_snapshot')

  const cycleOp = makeOperation({
    design_document_get: () => ({
      id: 'doc-8209',
      nodeCount: 2,
      pages: [{ id: 'p1', children: ['n1'] }],
      nodes: {
        n1: { id: 'n1', name: 'LoopA', kind: 'frame', component: {}, children: ['n2'] },
        n2: { id: 'n2', name: 'LoopB', kind: 'frame', children: ['n1'] },
      },
    }),
  })
  const cycleRes = await discoverSketchAssets(cycleOp, allKinds, { kind: 'symbol' })
  assert.equal(cycleRes.ok, false)
  assert.equal(cycleRes.error.code, 'invalid_assets_snapshot')

  // 3. Corrupt swatch values fail closed with invalid_assets_snapshot
  for (const sketchSwatchVariables of [
    { sw1: 'missing-var' },
    { sw2: 12345 },
    { sw3: null },
  ]) {
    const swatchOp = makeOperation({
      design_document_get: () => ({
        id: 'doc-8209',
        designSystem: { variables: {}, sketchContainers: { sketchSwatchVariables } },
      }),
    })
    const swatchRes = await discoverSketchAssets(swatchOp, allKinds, { kind: 'color-swatch' })
    assert.equal(swatchRes.ok, false)
    assert.equal(swatchRes.error.code, 'invalid_assets_snapshot')
  }

  // 4. Native document_mismatch is preserved instead of collapsing to assets_unavailable
  const mismatchOp = makeOperation({
    design_document_get: () => ({
      ok: false,
      error: { code: 'document_mismatch', message: 'Different document active' },
    }),
  })
  const mismatchRes = await discoverSketchAssets(mismatchOp, allKinds, { kind: 'symbol' })
  assert.equal(mismatchRes.ok, false)
  assert.equal(mismatchRes.error.code, 'document_mismatch')
})
