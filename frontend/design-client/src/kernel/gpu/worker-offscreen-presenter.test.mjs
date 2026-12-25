import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CAMERA_MAILBOX_BYTES,
  CameraSeqlockMailbox,
  computeCameraReprojectionQuad,
  workerOffscreenPresentEnabled,
} from './worker-offscreen-presenter.ts'

test('VITE_DESIGN_WORKER_OFFSCREEN_PRESENT defaults on and disables only on exact "0" kill switch', () => {
  for (const on of [undefined, '', '1', 'true', 'false', 0, true]) {
    assert.equal(
      workerOffscreenPresentEnabled({ VITE_DESIGN_WORKER_OFFSCREEN_PRESENT: on }),
      true,
    )
  }
  assert.equal(
    workerOffscreenPresentEnabled({ VITE_DESIGN_WORKER_OFFSCREEN_PRESENT: '0' }),
    false,
  )
})

test('CameraSeqlockMailbox roundtrips 120Hz/240Hz camera updates atomically and rejects stale or malformed frames', () => {
  const mailbox = new CameraSeqlockMailbox()
  assert.equal(mailbox.buffer.byteLength, CAMERA_MAILBOX_BYTES)
  assert.equal(mailbox.read(0), null)

  const seq1 = mailbox.publish({
    generation: 3,
    view: { x: -120.5, y: 48.25, zoom: 2.5 },
    width: 1440,
    height: 900,
    dpr: 2,
  })
  assert.equal(seq1, 1)

  // Stale generation (< activeGeneration) is discarded cleanly.
  assert.equal(mailbox.read(4), null)
  // Future generation (> activeGeneration) fails closed as invalid.
  assert.equal(mailbox.read(2), null)

  const snap = mailbox.read(3)
  assert.deepEqual(snap, {
    sequence: 1,
    generation: 3,
    view: { x: -120.5, y: 48.25, zoom: 2.5 },
    width: 1440,
    height: 900,
    dpr: 2,
  })

  // Invalid camera inputs fail closed without corrupting the last published snapshot.
  assert.throws(
    () =>
      mailbox.publish({
        generation: 3,
        view: { x: Number.NaN, y: 0, zoom: 1 },
        width: 800,
        height: 600,
        dpr: 2,
      }),
    RangeError,
  )
  assert.throws(
    () =>
      mailbox.publish({
        generation: 3,
        view: { x: 0, y: 0, zoom: 0 },
        width: 800,
        height: 600,
        dpr: 2,
      }),
    RangeError,
  )
  assert.deepEqual(mailbox.read(3), snap)
})

test('computeCameraReprojectionQuad maps retained backing pixels onto target OffscreenCanvas coordinates without drift', () => {
  const source = {
    view: { x: -100, y: -50, zoom: 1 },
    width: 800,
    height: 600,
    dpr: 2,
  }
  // Identity camera yields exact [0, 0, 1600, 1200] physical quad.
  assert.deepEqual(computeCameraReprojectionQuad(source, source), {
    box: [0, 0, 1600, 1200],
    uv: [0, 0, 1, 1],
  })

  // 2x zoom centered at world (100, 50) -> target view (-200, -100, zoom 2) keeps top-left at (0, 0) and scales 2x.
  const zoomed = {
    view: { x: -200, y: -100, zoom: 2 },
    width: 800,
    height: 600,
    dpr: 2,
  }
  assert.deepEqual(computeCameraReprojectionQuad(source, zoomed), {
    box: [0, 0, 3200, 2400],
    uv: [0, 0, 1, 1],
  })

  // Pure pan (+30 CSS px right, -15 CSS px up) at dpr=2 shifts physical quad by (+60, -30).
  const panned = {
    view: { x: -70, y: -65, zoom: 1 },
    width: 800,
    height: 600,
    dpr: 2,
  }
  assert.deepEqual(computeCameraReprojectionQuad(source, panned), {
    box: [60, -30, 1600, 1200],
    uv: [0, 0, 1, 1],
  })
})
