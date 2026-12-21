import assert from 'node:assert/strict'
import test from 'node:test'
import { registerWorkspaceReads } from '../src/workspace-reads.mjs'
import { workspaceNodeId } from '../src/workspace-node-ids.mjs'

test('workspace node identity accepts bounded opaque import IDs and rejects invalid shapes', () => {
  for (const value of ['fig-1-2', '1:3', 'layer.4_a-b', '10000000-0000-4000-8000-000000000001']) {
    assert.equal(workspaceNodeId(value), value)
  }
  for (const value of ['', '.', '..', '../layer', 'layer/x', 'layer\\x', 'layer..x', '*', 'a'.repeat(129), 7, null]) {
    assert.throws(() => workspaceNodeId(value), /Invalid workspace node identity/)
  }
})

test('workspace node reads use the workspace lane and project opaque IDs through IPC', async () => {
  const handlers = new Map()
  const lanes = new Map()
  const requests = []
  const validId = '10000000-0000-4000-8000-000000000001'
  registerWorkspaceReads(
    (name, action, lane = true) => { handlers.set(name, action); lanes.set(name, lane) },
    async (method, params) => {
      requests.push({ method, params })
      if (method === 'workspace.nodes') {
        return { id: params.id, revision: params.revision, nodes: Object.fromEntries(params.nodeIds.map(id => [id, { id }])) }
      }
      return { id: params.id, revision: params.revision ?? 1, documents: [] }
    },
    value => { if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw Error('Invalid workspace identity'); return value },
    value => { if (!Number.isSafeInteger(value) || value < 1) throw Error('Invalid workspace revision'); return value },
    result => ({ status: 'ok', ...result }),
  )
  for (const name of ['workspace-head', 'workspace-open', 'workspace-open-current', 'workspace-nodes']) {
    assert.equal(lanes.get(name), 'workspace', `${name} must serialize on the workspace lane`)
  }
  const nodeIds = ['fig-1-2', '1:3']
  const selected = await handlers.get('workspace-nodes')({ id: validId, revision: 2, nodeIds })
  assert.equal(selected.status, 'ok')
  assert.deepEqual(Object.keys(selected.nodes), nodeIds)
  assert.equal(requests.at(-1).method, 'workspace.nodes')
  const before = requests.length
  for (const bad of [['..'], ['../layer'], ['layer/x'], ['*'], ['a'.repeat(129)], [7]]) {
    await assert.rejects(handlers.get('workspace-nodes')({ id: validId, revision: 2, nodeIds: bad }))
  }
  assert.equal(requests.length, before)
})
