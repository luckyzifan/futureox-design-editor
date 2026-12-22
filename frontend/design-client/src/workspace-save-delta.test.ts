import { captureImmutable } from './immutable-document'
import { expect, test } from 'vitest'
import { blank, node, paint } from './model'
import { recoveryDelta, workspaceSaveDelta } from './workspace-save-delta'

test('one recovery turn shares deltas only for the same snapshots, generation and head', () => {
  const a = captureImmutable(blank())
  if (!a) throw Error('Expected immutable base')
  const b = captureImmutable({...a, name: 'second'})
  if (!b) throw Error('Expected immutable snapshot')
  const compute = recoveryDelta()
  const delta = compute(a, b, 2, 3)
  expect(delta?.name).toBe('second')
  expect(compute(a, b, 2, 3)).toBe(delta)
  expect(compute(a, b, 3, 3)).not.toBe(delta)
  expect(compute(a, b, 2, 4)).not.toBe(delta)
  expect(compute(a, {...b, name: 'third'}, 2, 4)?.name).toBe('third')
})

test('oversized upserts take the full snapshot path while scalar-only edits still use deltas', () => {
  const a = blank(), n = node('rectangle', 0, 0, 100, 80)
  n.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,' + 'A'.repeat(200000) }]
  const b = {...a, nodes: {[n.id]: n}}
  expect(workspaceSaveDelta(a, b)).toBeUndefined()
  const c = {...b, nodes: {[n.id]: {...n, opacity: 0.4}}}
  expect(workspaceSaveDelta(b, c)?.nodes[n.id]).toEqual({opacity: 0.4})
})
