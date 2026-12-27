import assert from 'node:assert/strict'
import test from 'node:test'
import { samplePixels } from './desktop-review/window.mjs'

const expected = { camera: [3, -2, 1.25], revision: '8', dpr: 1.5, document: 'test', epoch: '4' }

for (const [name, change, message] of [
  ['preview', ({ frame }) => { frame.preview = true }, /CONTENT_FRAME_MISMATCH/],
  ['interaction', ({ frame }) => { frame.interaction = true }, /CONTENT_FRAME_MISMATCH/],
  ['different camera', ({ frame }) => { frame.view.x++ }, /CONTENT_FRAME_MISMATCH/],
  ['different resolution', ({ bitmap }) => { bitmap.width += 2 }, /CONTENT_FRAME_MISMATCH/],
  ['pending revision', ({ tiles }) => { tiles.requestedRevision = '9' }, /CONTENT_FRAME_CHANGED/],
  ['new session', ({ surface }) => { surface.displayedEpoch = '5' }, /CONTENT_FRAME_CHANGED/],
]) {
  test('certified content closes a rejected bitmap after ' + name, async () => {
    const frame = { presentationId: '1', view: { x: 3, y: -2, zoom: 1.25 }, dpr: 1.5, width: 100, height: 80 }
    let closed = 0
    const bitmap = { width: 150, height: 120, close() { closed++ } }
    const tiles = { revision: '8', requestedRevision: '8', detailReady: 'true', previewActive: 'false' }
    const surface = {
      displayedDocument: 'test', requestedDocument: 'test', displayedEpoch: '4', requestedEpoch: '4',
      presentationReady: 'true', presentationBackend: 'gpu', previewActive: 'false', pixelRatio: '1.5',
      cameraX: '3', cameraY: '-2', cameraZoom: '1.25', requestedCameraX: '3', requestedCameraY: '-2', requestedCameraZoom: '1.25',
    }
    const client = { async captureContentBitmap() {
      change({ frame, tiles, surface, bitmap })
      return { bitmap, frame }
    } }
    const target = {
      ownerDocument: { defaultView: { devicePixelRatio: 1.5 } },
      width: 150, height: 120, isConnected: true, checkVisibility: () => true,
      closest: () => ({ dataset: surface, querySelector: () => ({ dataset: tiles }) }),
      parentElement: { __reactFiber$test: { memoizedProps: { client } } },
    }
    const canvas = { evaluate: (fn, args) => fn({ querySelectorAll: () => [target] }, args) }
    await assert.rejects(samplePixels(canvas, '.kernel-compositor', true, expected), message)
    assert.equal(closed, 1)
  })
}
