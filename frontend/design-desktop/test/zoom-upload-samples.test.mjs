import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { observeUploads } from '../scripts/lib/zoom-upload-samples.mjs'

test('opt-in upload observations are bounded and reject invalid, partial and unrelated records', () => {
  const input = new PassThrough()
  const stats = observeUploads(input)
  const row = { v: 1, session: 1, seq: 1, at: 1, event: 'cache', source: 'worker',
    imageUploadCount: 1, imageMipLevel: 2, imageUploadWallMs: 0.75, uri: 'private' }
  const send = value => input.write('[render-diag] ' + JSON.stringify(value) + '\n')
  input.write('x'.repeat(262145))
  send(row)
  input.write('[render-')
  input.write('diag] ' + JSON.stringify(row) + '\n')
  send({ batch: [{ ...row, imageMipLevel: 0 }, { ...row, source: 'host' }, { ...row, imageMipLevel: -1 }] })
  send({ batch: Array(65).fill(row) })
  assert.deepEqual(stats, { observed: 2, wallMs: 1.5, mip: 1, droppedRows: 0, workerRows: 3 })
})
