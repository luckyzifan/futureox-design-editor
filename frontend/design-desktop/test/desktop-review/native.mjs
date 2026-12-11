import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { layer, dismissImportNotice } from './gestures.mjs'
import { certifiedPixels, importLocal } from './window.mjs'

export function nativeFrameRecovery(build) {
  const document = {
    schemaVersion: 38, id: 'native-review', name: 'Native review',
    pages: [{ id: 'p', name: 'Page', children: ['r'], background: '#ffffff' }],
    nodes: { r: { id: 'r', name: 'Leaf', kind: 'rectangle', width: 64, height: 64,
      transform: [1, 0, 0, 1, 10, 10], fills: [{ kind: 'solid', color: '#625aff' }] } },
  }
  const frame = { cmd: 'frame', options: {
    pageId: 'p', width: 120, height: 92, view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'analytic',
  } }
  const commands = [{ cmd: 'load', document: JSON.stringify(document) }, frame, { cmd: 'frame' }, frame, { cmd: 'stop' }]
  const binary = path.join(build.desktop, 'dist/bin/design-render')
  const out = spawnSync(binary, ['--serve', '--backend', 'auto', '--serve-protocol', 'json'], {
    input: commands.map(command => JSON.stringify(command)).join('\n') + '\n',
    encoding: 'utf8', maxBuffer: 256 * 1024, timeout: 18_000, killSignal: 'SIGKILL',
  })
  assert.equal(out.status, 0, 'NATIVE_RENDER_PROCESS_FAILED')
  const [loaded, before, invalid, after] = out.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(loaded?.type, 'loaded', 'NATIVE_DOCUMENT_LOAD_FAILED')
  assert.equal(invalid?.type, 'error', 'INVALID_NATIVE_FRAME_WAS_ACCEPTED')
  for (const valid of [before, after]) {
    assert.equal(valid?.type, 'frame', 'NATIVE_FRAME_FAILED')
    assert.equal(valid.stats.backend, 'Metal', 'NATIVE_FRAME_LOST_METAL_AFTER_REJECTION')
  }
  assert.equal(after.rgba, before.rgba, 'NATIVE_FRAME_PIXELS_CHANGED_AFTER_REJECTION')
  assert.equal(Buffer.from(before.rgba, 'base64').length, 120 * 92 * 4, 'INVALID_NATIVE_FRAME_SIZE')
  return { observations: { backend: 'Metal', frameDigest: createHash('sha256').update(Buffer.from(before.rgba, 'base64')).digest('hex') } }
}

// The input is exported back out of Figma Desktop after importing the
// generated synthetic assets document. This case verifies the returned bytes.
export async function nativeFigAssets(window, fixture) {
  const { page, expect } = window
  const { canvas } = await importLocal(window, fixture, 'native-assets.fig')
  await expect(layer(page, 'Bound Accent')).toBeVisible({ timeout: 25_000 })
  await dismissImportNotice(page)
  const details = await canvas.evaluate(element => {
    let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (owner && !owner.memoizedProps?.editor) owner = owner.return
    const doc = owner.memoizedProps.editor.authoredDocument
    const collection = Object.entries(doc.designSystem?.collections ?? {}).find(([, item]) => item.name === 'Review Palette')
    const variable = Object.entries(doc.designSystem?.variables ?? {}).find(([, item]) => item.name === 'Review/Accent')
    const style = Object.entries(doc.designSystem?.styles ?? {}).find(([, item]) => item.name === 'Review/Violet Surface')
    const accent = Object.values(doc.nodes).find(node => node.name === 'Bound Accent')
    const surface = Object.values(doc.nodes).find(node => node.name === 'Shared Style Frame')
    return {
      modes: collection?.[1].modes ?? [],
      bound: !!variable && variable[1].collection === collection?.[0] && accent?.bindings?.['fills.0.color'] === variable[0],
      linked: !!style && surface?.styleRefs?.fills === style[0],
      modeOverride: !!collection && surface?.variableModes?.[collection[0]] === 'Night',
    }
  })
  assert.deepEqual(details, { modes: ['Day', 'Night'], bound: true, linked: true, modeOverride: true }, 'NATIVE_FIG_ASSETS_DID_NOT_SURVIVE')
  return { frames: { imported: await certifiedPixels(canvas, page) }, metrics: {}, observations: details }
}
