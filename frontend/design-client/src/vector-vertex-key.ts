/** Layer-qualified vector vertex selection keys. Single-layer selections keep
 * plain vertex IDs for backwards compatibility; multi-layer selections qualify
 * every key with its owning node ID so duplicated vectors sharing vertex IDs
 * (`v0`, `v1`, ...) never collide across layers (#6545). */
const VECTOR_VERTEX_KEY_SEP = '\u0000'

export function vectorVertexKey(nodeId: string, vertexId: string): string {
  return `${nodeId}${VECTOR_VERTEX_KEY_SEP}${vertexId}`
}

export function parseVectorVertexKey(entry: string): { nodeId?: string; vertexId: string } {
  const split = entry.indexOf(VECTOR_VERTEX_KEY_SEP)
  return split > 0
    ? { nodeId: entry.slice(0, split), vertexId: entry.slice(split + 1) }
    : { vertexId: entry }
}

export function formatVectorVertexSelectionKey(
  selection: readonly string[],
  nodeId: string,
  vertexId: string,
): string {
  return selection.length > 1 ? vectorVertexKey(nodeId, vertexId) : vertexId
}

export function selectedVectorVertexEntries(
  editingVertices: readonly string[] | undefined,
  editingVertex: string | null | undefined,
): string[] {
  return editingVertices?.length ? [...editingVertices] : editingVertex ? [editingVertex] : []
}

/** Resolve the raw vertex IDs targeted on `nodeId` from a flat or layer-scoped
 * selection list. Qualified entries for other layers are strictly ignored;
 * legacy unqualified entries still match for backwards compatibility. */
export function vertexIdsForNode(entries: readonly string[], nodeId: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const parsed = parseVectorVertexKey(entry)
    if (parsed.nodeId !== undefined && parsed.nodeId !== nodeId) continue
    if (!parsed.vertexId || seen.has(parsed.vertexId)) continue
    seen.add(parsed.vertexId)
    ids.push(parsed.vertexId)
  }
  return ids
}

/** Normalize and filter saved or live point-edit vertex selections against each
 * selected layer's valid vertex ID set on undo/redo (#6545). */
export function filterPointHistoryEntries(
  validByNode: ReadonlyMap<string, ReadonlySet<string>>,
  selection: readonly string[],
  points: { editingVertex: string | null; editingVertices?: string[] },
): { editingVertex: string | null; editingVertices: string[] } {
  const scoped = selection.length > 1
  const normalize = (entry: string): string | null => {
    const parsed = parseVectorVertexKey(entry)
    if (scoped) {
      if (parsed.nodeId !== undefined) return validByNode.get(parsed.nodeId)?.has(parsed.vertexId) ? entry : null
      for (const [nodeId, set] of validByNode) if (set.has(parsed.vertexId)) return vectorVertexKey(nodeId, parsed.vertexId)
      return null
    }
    const onlyId = selection[0]
    if (!onlyId || (parsed.nodeId !== undefined && parsed.nodeId !== onlyId)) return null
    return validByNode.get(onlyId)?.has(parsed.vertexId) ? parsed.vertexId : null
  }
  const editingVertices: string[] = []
  const seen = new Set<string>()
  for (const entry of points.editingVertices ?? []) {
    const next = normalize(entry)
    if (next && !seen.has(next)) { seen.add(next); editingVertices.push(next) }
  }
  const primary = points.editingVertex ? normalize(points.editingVertex) : null
  return { editingVertices, editingVertex: primary ?? editingVertices[0] ?? null }
}
