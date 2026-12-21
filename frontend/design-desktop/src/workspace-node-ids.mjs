// Document node IDs are opaque layer identities, not file paths or workspace
// capabilities. Imports such as native .fig layers legitimately use short
// non-UUID IDs (for example "fig-1-2"); admit only bounded, single-segment
// identifier characters and reject traversal or glob shapes before IPC.
const NODE_ID = /^[A-Za-z0-9._:-]{1,128}$/

export function workspaceNodeId(value) {
  if (typeof value !== 'string' || !NODE_ID.test(value) || value === '.' || value === '..' || value.includes('..')) {
    throw Error('Invalid workspace node identity')
  }
  return value
}
