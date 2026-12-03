// REAL117x10 uses the production Sketch operation on the original archive every time.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withMatrixPage, matrixBuildIdentity } from './render-matrix-browser.mjs'

const fixtures = new URL('../../../testing/fixtures/user-regression-20261109/', import.meta.url)
const input = process.argv[2] || fileURLToPath(new URL('117.sketch', fixtures))
// Optional, private fixture for replaying the exact same IDs and assets in
// two freshly built desktop applications. Never overwrite an existing file.
const layoutPath = process.argv[4]
if (layoutPath) assert.ok(isAbsolute(layoutPath) && layoutPath.endsWith('.fd'))
const manifest = JSON.parse(await readFile(new URL('manifest.json', fixtures), 'utf8'))
const expected = manifest.files.find((row) => row.file === '117.sketch')
const bytes = await readFile(input)
const digest = (value) => createHash('sha256').update(value).digest('hex')
assert.equal(bytes.length, expected.bytes)
assert.equal(digest(bytes), expected.sha256)

const result = await withMatrixPage(async (page, browserVersion) => {
  const { layoutBytes, ...receipt } = await page.evaluate(async ({ base64, layout }) => {
    const { Editor } = await import('/src/engine.ts')
    const { initializePicking } = await import('/src/kernel/picking.ts')
    const { blank } = await import('/src/model.ts')
    const { createEditorDesignAutomation } = await import('/src/automation/index.ts')
    const { encodeDocumentBinary, decodeDocumentBinary } = await import('/src/kernel/binfmt.ts')
    const { createExportSession } = await import('/src/export.tsx')
    const hash = async (bytes) =>
      [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('')
    const text = new TextEncoder()
    const hashedResources = new Map()
    async function resourceHash(value) {
      if (!hashedResources.has(value)) hashedResources.set(value, await hash(text.encode(value)))
      return hashedResources.get(value)
    }
    const colors = Array.from(
      { length: 10 },
      (_, i) => '#' + (31 + 19 * i).toString(16).padStart(2, '0') + '80d0',
    )
    await initializePicking()
    const editor = new Editor(blank('REAL117x10'))
    const api = createEditorDesignAutomation(editor)
    const copies = [],
      all = new Set(),
      representatives = []
    let sourceKey, originalName, originalFill, initialSourceIds, reopened
    try {
      for (let ordinal = 0; ordinal < 10; ordinal++) {
        const start = performance.now(),
          before = editor.state.doc
        const reply = await api.execute({
          method: 'sketch.import',
          documentId: before.id,
          session: editor.sessionGeneration,
          expectedRevision: editor.state.version,
          params: { base64, name: '117.sketch' },
        })
        if (!reply.ok) throw Error('Append ' + (ordinal + 1) + ' failed: ' + JSON.stringify(reply.error))
        const receipt = reply.result.operations[0].result
        const ids = new Set(receipt.createdIds)
        const sourceIds = Object.keys(receipt.nodeIdMap).sort()
        if (!ordinal) {
          initialSourceIds = sourceIds
          sourceKey = sourceIds.find((key) => {
            const node = editor.state.doc.nodes[receipt.nodeIdMap[key]]
            return (
              node &&
              !node.locked &&
              !node.instance &&
              !node.instanceOrigin &&
              !node.children.length &&
              node.visible !== false &&
              ['rectangle', 'vector'].includes(node.kind) &&
              !(node.effects?.length) &&
              (node.opacity ?? 1) === 1 &&
              node.width > 2 &&
              node.width <= 256 &&
              node.height > 2 &&
              node.height <= 256 &&
              !node.mask &&
              !node.styleRefs?.fill &&
              node.fills.length === 1 &&
              node.fills[0].kind === 'solid' &&
              node.fills[0].visible !== false &&
              (node.fills[0].opacity ?? 1) === 1
            )
          })
          if (!sourceKey) throw Error('Original archive has no editable leaf to exercise')
          originalName = editor.state.doc.nodes[receipt.nodeIdMap[sourceKey]].name
          originalFill = editor.state.doc.nodes[receipt.nodeIdMap[sourceKey]].fills[0].color
        }
        if (JSON.stringify(sourceIds) !== JSON.stringify(initialSourceIds))
          throw Error('Source mapping changed between imports')
        if (!ids.size || ids.size !== receipt.createdIds.length || receipt.rootIds.some((id) => !ids.has(id)))
          throw Error('Incomplete import receipt')
        const images = new Set(),
          fonts = new Set()
        let instances = 0
        for (const id of ids) {
          if (all.has(id) || before.nodes[id] || !editor.state.doc.nodes[id])
            throw Error('Reused or unpublished imported node ' + id)
          all.add(id)
          const node = editor.state.doc.nodes[id]
          if (node.children.some((child) => !ids.has(child))) throw Error('A child belongs to another import')
          if (node.instance) {
            instances++
            if (!ids.has(node.instance.componentId)) throw Error('A symbol targets another copy')
          }
          for (const p of [...node.fills, ...node.strokes.map((stroke) => stroke.paint)]) {
            if (p?.image) images.add(await resourceHash(p.image))
          }
          for (const font of [node.textStyle?.fontId, ...(node.textRuns ?? []).map((run) => run.fontId)]) {
            const data = editor.state.doc.fonts?.[font]?.data
            if (data) fonts.add(await resourceHash(data))
          }
        }
        const leaf = receipt.nodeIdMap[sourceKey]
        if (!ids.has(leaf) || editor.state.doc.nodes[leaf].name !== originalName)
          throw Error('Imported leaf changed before edit')
        representatives.push(leaf)
        const resources = { images: [...images].sort(), fonts: [...fonts].sort(), instances }
        if (ordinal && JSON.stringify(resources) !== JSON.stringify(copies[0].resources))
          throw Error('Copies did not retain identical resource payloads')
        const mapDigest = await hash(
          text.encode(JSON.stringify(sourceIds.map((key) => [key, receipt.nodeIdMap[key]]))),
        )
        copies.push({
          ordinal: ordinal + 1,
          resources,
          mapDigest,
          nodes: ids.size,
          mapped: sourceIds.length,
          roots: receipt.rootIds,
          representative: leaf,
          revision: editor.state.version,
          totalNodes: Object.keys(editor.state.doc.nodes).length,
          milliseconds: performance.now() - start,
        })
      }
      editor.undo()
      if (
        Object.keys(editor.state.doc.nodes).length !== copies[8].totalNodes ||
        editor.state.doc.nodes[representatives[9]]
      )
        throw Error('Undo did not remove exactly the tenth import')
      editor.redo()
      if (Object.keys(editor.state.doc.nodes).length !== copies[9].totalNodes)
        throw Error('Redo did not restore the tenth import')
      for (const [index, id] of representatives.entries()) {
        const name = 'Independent copy ' + (index + 1)
        const before = editor.state.doc
        const edit = editor.change('Rename one imported layer', (draft) => {
          draft.nodes[id].name = name
          draft.nodes[id].fills[0].color = colors[index]
        })
        if (edit.status !== 'committed' || before.nodes[id].name !== originalName)
          throw Error('Edit or immutable snapshot failed')
        copies[index].editRevision = editor.state.version
        for (let n = 0; n < representatives.length; n++) {
          const wanted = n <= index ? 'Independent copy ' + (n + 1) : originalName
          if (
            editor.state.doc.nodes[representatives[n]].name !== wanted ||
            editor.state.doc.nodes[representatives[n]].fills[0].color !==
              (n <= index ? colors[n] : originalFill)
          )
            throw Error('Edit crossed copies')
        }
      }
      if (layout) {
        if (copies.some(copy => copy.roots.length !== 1)) throw Error('Expected one page per archive')
        const first = editor.state.doc.nodes[copies[0].roots[0]]
        const placed = editor.change('Arrange imported pages', draft => {
          copies.forEach(({ roots }, i) => {
            const root = draft.nodes[roots[0]]
            root.transform[4] = first.transform[4] + (i % 3) * (first.width + 120)
            root.transform[5] = first.transform[5] + Math.floor(i / 3) * (first.height + 120)
          })
        })
        if (placed.status !== 'committed') throw Error('Layout edit was not committed')
      }
      const saved = encodeDocumentBinary(editor.state.doc)
      reopened = new Editor(decodeDocumentBinary(saved))
      for (const [i, id] of representatives.entries()) {
        if (
          reopened.state.doc.nodes[id].name !== 'Independent copy ' + (i + 1) ||
          reopened.state.doc.nodes[id].fills[0].color !== colors[i]
        )
          throw Error('Reopened edit missing')
      }
      if (
        Object.keys(reopened.state.doc.nodes).length !== copies[9].totalNodes ||
        copies.some((row) => row.roots.some((id) => !reopened.state.doc.nodes[id]))
      )
        throw Error('Reopened graph lost an import')
      const session = createExportSession(reopened.state.doc)
      try {
        for (const [i, id] of representatives.entries()) {
          const out = await session.exportImage(reopened.state.page, 'png', 1, undefined, {
            kind: 'selection',
            nodeIds: [id],
          })
          const bitmap = await createImageBitmap(out.blob)
          try {
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height),
              ctx = canvas.getContext('2d')
            ctx.drawImage(bitmap, 0, 0)
            const rgba = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
            const ink = [1, 3, 5].map((at) => parseInt(colors[i].slice(at, at + 2), 16))
            let count = 0
            for (let at = 0; at < rgba.length; at += 4)
              if (
                rgba[at] === ink[0] &&
                rgba[at + 1] === ink[1] &&
                rgba[at + 2] === ink[2] &&
                rgba[at + 3] === 255
              )
                count++
            if (!count) throw Error('Reopened export does not contain its own edited color: ' + id)
            copies[i].export = {
              width: bitmap.width,
              height: bitmap.height,
              pngSha256: await hash(await out.blob.arrayBuffer()),
              editedPixels: count,
            }
          } finally {
            bitmap.close()
          }
        }
      } finally {
        session.dispose()
      }
      if (new Set(copies.map((row) => row.export.pngSha256)).size !== 10)
        throw Error('Different copies produced identical exports')
      if (layout) {
        const { scene } = await import('/src/geometry.ts')
        const roots = scene(reopened.state.doc, reopened.state.page).filter(e => e.depth === 0)
        if (roots.length !== copies.length) throw Error('Missing layout roots')
        for (const [i, entry] of roots.entries()) {
          const { x, y, width, height } = entry.bounds
          if (entry.id !== copies[i].roots[0] || x !== (i % 3) * (width + 120) ||
              y !== Math.floor(i / 3) * (height + 120)) throw Error('Reopened layout differs')
          copies[i].bounds = entry.bounds
        }
      }
      return {
        copies,
        layoutBytes: layout ? new Uint8Array(saved).toBase64() : undefined,
        sourceKey,
        savedBytes: saved.length,
        savedSha256: await hash(saved),
        totalNodes: copies.at(-1).totalNodes,
      }
    } finally {
      api.dispose()
      reopened?.dispose()
      editor.dispose()
    }
  }, { base64: bytes.toString('base64'), layout: !!layoutPath })
  if (layoutPath) {
    const fd = Buffer.from(layoutBytes, 'base64')
    assert.equal(digest(fd), receipt.savedSha256)
    await writeFile(layoutPath, fd, { flag: 'wx', mode: 0o600 })
  }
  return {
    ...receipt,
    ...matrixBuildIdentity(),
    browserVersion,
    sourceBytes: bytes.length,
    sourceSha256: expected.sha256,
  }
})
assert.equal(digest(await readFile(input)), expected.sha256)
if (process.argv[3]) await writeFile(process.argv[3], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
console.log(
  'REAL117x10: ten archive imports,',
  result.totalNodes,
  'nodes, ten isolated edits, undo/redo and FD reopen',
)
