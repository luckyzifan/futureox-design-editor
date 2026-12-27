import assert from 'node:assert/strict'
import test from 'node:test'
import { ArtifactResources, previewImage } from '../src/artifacts.mjs'
import { encodeRgbaPng } from '../src/figma-png-codec.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

test('#8112 artifacts.mjs: prepare handles null/invalid metadataBytes and previewImage fails closed on NaN maxBytes', () => {
  const resources = new ArtifactResources()

  // Non-object responses return safely without throwing TypeError
  assert.equal(resources.prepare(null).value, null)
  assert.equal(resources.prepare(undefined).value, undefined)

  // Invalid metadataBytes fails closed with RangeError
  assert.throws(() => resources.prepare({ ok: true, result: {} }, { metadataBytes: 0 }), RangeError)
  assert.throws(() => resources.prepare({ ok: true, result: {} }, { metadataBytes: Number.NaN }), RangeError)
  assert.throws(() => resources.prepare({ ok: true, result: {} }, { metadataBytes: -10 }), RangeError)

  // previewImage with NaN or <= 0 maxBytes fails closed (undefined)
  const validPng = encodeRgbaPng(2, 2, Buffer.alloc(16, 255))
  const previewResp = {
    ok: true,
    method: 'preview.capture',
    result: {
      format: 'futureox.design-preview.v1',
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${validPng.toString('base64')}`,
    },
  }
  assert.equal(previewImage(previewResp, Number.NaN), undefined)
  assert.equal(previewImage(previewResp, 0), undefined)
  assert.ok(previewImage(previewResp, 1024 * 1024))
})

test('#8112 artifacts.mjs: rejects 9-byte truncated PNG, SVG <script>, unvalidated asset-batch PNG, and trims oversized document.get', () => {
  const resources = new ArtifactResources()

  // 9-byte truncated PNG header must fail closed in preview and asset-batch
  const truncatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64')
  assert.throws(() => resources.capture({
    ok: true,
    method: 'preview.capture',
    result: {
      format: 'futureox.design-preview.v1',
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${truncatedPng}`,
    },
  }), { code: 'artifact_unavailable' })

  // <script> masquerading as image/svg+xml must fail closed
  const fakeSvg = Buffer.from('<script>alert(1)</script>').toString('base64')
  assert.throws(() => resources.capture({
    ok: true,
    method: 'download_assets',
    result: {
      format: 'futureox.design-asset-batch.v1',
      assets: [{ nodeId: 'n1', mimeType: 'image/svg+xml', base64: fakeSvg }],
    },
  }), { code: 'artifact_unavailable' })

  // asset-batch validates binary headers too
  assert.throws(() => resources.capture({
    ok: true,
    method: 'download_assets',
    result: {
      format: 'futureox.design-asset-batch.v1',
      assets: [{ nodeId: 'n1', mimeType: 'image/png', base64: truncatedPng }],
    },
  }), { code: 'artifact_unavailable' })

  // document.get with huge pages trims under metadataBytes while keeping compact id
  const hugePages = Array.from({ length: 200 }, (_, i) => ({
    id: `page-${i}`,
    name: `Page ${i} ${'x'.repeat(120)}`,
  }))
  const projected = resources.project({
    ok: true,
    method: 'document.get',
    documentId: 'doc-1',
    revision: 4,
    result: { id: 'doc-1', name: 'Big Doc', pages: hugePages },
  }, { metadataBytes: 512 })
  assert.equal(projected.value.result.id, 'doc-1')
  assert.equal(projected.value.result.pages, undefined)
  assert.ok(projected.links.length >= 1)
})

test('#8112 sketch-layer-preview.mjs: rejects Bidi/surrogate IDs, invalid syntax before size, phantom pageId, and >256 nodeIds', async () => {
  const tools = [{ name: 'design_node_get' }, { name: 'design_preview_capture' }, { name: 'design_document_get' }]
  const target = { documentId: 'doc-preview', session: 3 }
  const base = { ok: true, ...target, revision: 5 }
  const validPng = encodeRgbaPng(2, 1, Buffer.from([255, 0, 0, 255, 0, 255, 0, 255]))

  function makeBackend({ docResult, nodeResult, previewResult }) {
    const op = {
      target,
      listTools: () => tools,
      callTool: async (name) => {
        if (name === 'design_document_get') return { ...base, result: docResult }
        if (name === 'design_node_get') return { ...base, result: nodeResult }
        return { ...base, result: previewResult }
      },
    }
    return new SketchCompatibilityBackend({ connect: async () => op })
  }

  // 1. Bidi and lone-surrogate layerID rejected before dispatch
  const b1 = makeBackend({ docResult: { id: target.documentId, pages: [{ id: 'p1' }] }, nodeResult: {}, previewResult: {} })
  for (const badId of ['layer\u202e1', 'layer\u00851', 'layer\u20281', 'layer\ud8001']) {
    const res = await b1.callTool('get_screenshot', { targetDocumentID: target.documentId, layerID: badId })
    assert.equal(res.ok, false)
  }

  // 2. Oversized non-Base64 returns invalid_preview_snapshot (not preview_limit)
  const badBase64Backend = makeBackend({
    docResult: { id: target.documentId, pages: [{ id: 'p1' }] },
    nodeResult: { id: 'n1', node: { id: 'n1' }, pageId: 'p1' },
    previewResult: {
      ...target, revision: 5, format: 'futureox.design-preview.v1', pageId: 'p1',
      nodeIds: ['n1'], target: 'selection', mimeType: 'image/png', width: 2, height: 1,
      scale: 1, requestedScale: 1, bytes: validPng.length, contentsOnly: true,
      renderer: 'product-cpu-export', screenshot: false, backend: 'cpu',
      dataUrl: `data:image/png;base64,${'!'.repeat(200_000)}`,
    },
  })
  const syntaxErr = await badBase64Backend.callTool('get_screenshot', { targetDocumentID: target.documentId, layerID: 'n1' })
  assert.equal(syntaxErr.ok, false)
  assert.equal(syntaxErr.error.code, 'invalid_preview_snapshot')

  // 3. Phantom pageId not listed in doc.pages fails closed on active-page preview
  const phantomBackend = makeBackend({
    docResult: { id: target.documentId, pages: [{ id: 'p1' }] },
    nodeResult: {},
    previewResult: {
      ...target, revision: 5, format: 'futureox.design-preview.v1', pageId: 'phantom-page',
      nodeIds: ['n1'], target: 'page', mimeType: 'image/png', width: 2, height: 1,
      scale: 1, requestedScale: 1, bytes: validPng.length, contentsOnly: true,
      renderer: 'product-cpu-export', screenshot: false, backend: 'cpu',
      dataUrl: `data:image/png;base64,${validPng.toString('base64')}`,
    },
  })
  const phantomRes = await phantomBackend.callTool('get_screenshot', { targetDocumentID: target.documentId })
  assert.equal(phantomRes.ok, false)
  assert.equal(phantomRes.error.code, 'invalid_preview_snapshot')

  // 4. Active-page preview with > 256 nodeIds fails closed with preview_limit (no silent truncation)
  const overflowBackend = makeBackend({
    docResult: { id: target.documentId, pages: [{ id: 'p1' }] },
    nodeResult: {},
    previewResult: {
      ...target, revision: 5, format: 'futureox.design-preview.v1', pageId: 'p1',
      nodeIds: Array.from({ length: 257 }, (_, i) => `n-${i}`),
      target: 'page', mimeType: 'image/png', width: 2, height: 1,
      scale: 1, requestedScale: 1, bytes: validPng.length, contentsOnly: true,
      renderer: 'product-cpu-export', screenshot: false, backend: 'cpu',
      dataUrl: `data:image/png;base64,${validPng.toString('base64')}`,
    },
  })
  const overflowRes = await overflowBackend.callTool('get_screenshot', { targetDocumentID: target.documentId })
  assert.equal(overflowRes.ok, false)
  assert.equal(overflowRes.error.code, 'preview_limit')
})
