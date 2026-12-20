import { record } from './security.mjs'
import { workspaceNodeId } from './workspace-node-ids.mjs'

// Only the host resolves the active workspace. No renderer-selected file,
// SQL, index offsets or execution limits cross this boundary.
export function registerWorkspaceReads(register, request, workspaceIdentity, workspaceRevision, workspacePublic) {
  // Workspace reads share the workspace lane with writes so a background
  // commit cannot exhaust the sidecar's aggregate transfer admission while a
  // history compare or tab switch is reading. File dialogs/imports keep their
  // independent lane and still never report false BUSY for these reads.
  register('workspace-head', async (value) => {
    const { id } = record(value, ['id'])
    workspaceIdentity(id)
    return workspacePublic(await request('workspace.head', { id }))
  }, 'workspace')
  register('workspace-open', async (value) => {
    const r = record(value, ['id', 'revision'])
    workspaceIdentity(r.id)
    if (r.revision !== undefined) workspaceRevision(r.revision)
    return workspacePublic(await request('workspace.open', r))
  }, 'workspace')
  register('workspace-open-current', async (value) => {
    const r = record(value, ['id', 'revision', 'hash'])
    workspaceIdentity(r.id)
    workspaceRevision(r.revision)
    if (typeof r.hash !== 'string' || !/^[0-9a-f]{64}$/.test(r.hash)) throw new Error('Invalid workspace digest')
    return workspacePublic(await request('workspace.openCurrent', r))
  }, 'workspace')
  register('workspace-nodes', async value => {
    const { id, revision, nodeIds } = record(value, ['id', 'revision', 'nodeIds'])
    workspaceIdentity(id)
    workspaceRevision(revision)
    if (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.length > 128 || new Set(nodeIds).size !== nodeIds.length)
      throw Error('Invalid workspace node selection')
    for (const key of nodeIds) workspaceNodeId(key)
    const result = await request('workspace.nodes', { id, revision, nodeIds })
    const nodes = result?.nodes
    if (result?.id !== id || result.revision !== revision || !nodes || Array.isArray(nodes) ||
        Object.keys(nodes).length !== nodeIds.length ||
        nodeIds.some(key => !Object.hasOwn(nodes, key) || nodes[key]?.id !== key))
      throw Error('Invalid workspace node response')
    return { status: 'ok', id, revision, nodes }
  }, 'workspace')
}
