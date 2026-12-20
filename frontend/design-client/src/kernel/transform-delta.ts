import type { EditScope, Op } from './graph'

// FTD1 is private to one synchronous Graph.applyOps call. The Rust receiver
// checks its own base revision, decodes every operation, then admits one edit.
// This local payload cannot set a permission or opt out of the undo journal.
const encoder = new TextEncoder()
const maxBytes = 512 * 1024

export function transformDelta(ops: readonly Op[], scope: EditScope, revision: () => bigint) {
  if (ops.length < 1 || ops.length > 4096 || !['user', 'ai'].includes(scope.source) ||
      Object.keys(scope).some(k => k !== 'source')) return
  let bound = 16
  for (const op of ops) {
    if (op.type !== 'setTransform' || typeof op.id !== 'string' || !op.id.length || op.id.length > 1024 ||
        /[\uD800-\uDFFF]/u.test(op.id) || Object.keys(op).length !== 3 ||
        !Array.isArray(op.matrix) || op.matrix.length !== 6) return
    for (let i = 0; i < 6; i++)
      if (!Number.isFinite(op.matrix[i]) || Object.is(op.matrix[i], -0)) return
    // UTF-8 uses at most three bytes per UTF-16 code unit.
    bound += 50 + op.id.length * 3
    if (bound > maxBytes) return
  }
  const bytes = new Uint8Array(bound)
  const view = new DataView(bytes.buffer)
  bytes.set([70, 84, 68, 49])
  view.setUint32(4, ops.length, true)
  view.setBigUint64(8, revision(), true)
  let offset = 16
  for (const op of ops) {
    if (op.type !== 'setTransform') throw Error('Transform batch changed during encoding')
    const { read, written } = encoder.encodeInto(op.id, bytes.subarray(offset + 2))
    if (read !== op.id.length || written > 1024) return
    view.setUint16(offset, written, true)
    offset += 2 + written
    for (const value of op.matrix) {
      view.setFloat64(offset, value, true)
      offset += 8
    }
  }
  return bytes.subarray(0, offset)
}
