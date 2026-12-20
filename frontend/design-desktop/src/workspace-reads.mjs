import { record } from './security.mjs'

// Only the host resolves the active workspace. No renderer-selected file,
// SQL, index offsets or execution limits cross this boundary.
export function registerWorkspaceReads(register, request, workspaceIdentity, workspaceRevision, workspacePublic) {
  register('workspace-head', async (value) => {
    const { id } = record(value, ['id'])
    workspaceIdentity(id)
    return workspacePublic(await request('workspace.head', { id }))
  }, false)
  // Tab switches read an already-admitted workspace row. They must not take the
  // file-dialog/write gate, or an in-progress import/open reports BUSY and the
  // current canvas cannot change. The sidecar still admits the read on its own queue.
  register('workspace-open', async (value) => {
    const r = record(value, ['id', 'revision'])
    workspaceIdentity(r.id)
    if (r.revision !== undefined) workspaceRevision(r.revision)
    return workspacePublic(await request('workspace.open', r))
  }, false)
  register('workspace-open-current', async (value) => {
    const r = record(value, ['id', 'revision', 'hash'])
    workspaceIdentity(r.id)
    workspaceRevision(r.revision)
    if (typeof r.hash !== 'string' || !/^[0-9a-f]{64}$/.test(r.hash)) throw new Error('Invalid workspace digest')
    return workspacePublic(await request('workspace.openCurrent', r))
  }, false)
  register('workspace-nodes', async value => {
    const { id, revision, nodeIds } = record(value, ['id', 'revision', 'nodeIds'])
    workspaceIdentity(id)
    workspaceRevision(revision)
    if (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.length > 128 || new Set(nodeIds).size !== nodeIds.length)
      throw Error('Invalid workspace node selection')
    for (const key of nodeIds) workspaceIdentity(key)
    const result = await request('workspace.nodes', { id, revision, nodeIds })
    const nodes = result?.nodes
    if (result?.id !== id || result.revision !== revision || !nodes || Array.isArray(nodes) ||
        Object.keys(nodes).length !== nodeIds.length ||
        nodeIds.some(key => !Object.hasOwn(nodes, key) || nodes[key]?.id !== key))
      throw Error('Invalid workspace node response')
    return { status: 'ok', id, revision, nodes }
  }, false)
}
