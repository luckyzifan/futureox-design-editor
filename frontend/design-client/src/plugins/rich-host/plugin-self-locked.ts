import type { Editor } from '../../engine'

// Host-owned, process-memory-only registry of nodes locked by a specific
// plugin identity (`storageScope`) on a specific `Editor`. Never derived from
// document content, pluginData, or guest parameters: pre-existing user-locked
// layers and layers locked by any other plugin remain strictly protected.
const MAX_SCOPES_PER_EDITOR = 64
const MAX_IDS_PER_SCOPE = 256
const selfLockedByEditor = new WeakMap<Editor, Map<string, Set<string>>>()

function scopeSet(editor: Editor, scope: string, create: boolean): Set<string> | undefined {
  let byScope = selfLockedByEditor.get(editor)
  if (!byScope) {
    if (!create) return undefined
    byScope = new Map()
    selfLockedByEditor.set(editor, byScope)
  }
  let ids = byScope.get(scope)
  if (!ids && create) {
    if (byScope.size >= MAX_SCOPES_PER_EDITOR) {
      const oldest = byScope.keys().next().value
      if (oldest !== undefined) byScope.delete(oldest)
    }
    ids = new Set()
    byScope.set(scope, ids)
  }
  return ids
}

export function readPluginSelfLockedIds(editor: Editor, scope: string): Set<string> {
  const stored = scopeSet(editor, scope, false)
  const live = new Set<string>()
  if (!stored) return live
  for (const id of [...stored]) {
    const target = editor.authoredDocument.nodes[id]
    if (target?.locked) live.add(id)
    else stored.delete(id)
  }
  return live
}

export function syncPluginSelfLockedIds(
  editor: Editor,
  scope: string,
  sessionIds: Set<string>,
  turnAdds: Set<string>,
  commitAdds: boolean,
): void {
  const stored = scopeSet(editor, scope, commitAdds && turnAdds.size > 0)
  if (commitAdds) {
    for (const id of turnAdds) {
      sessionIds.add(id)
      if (stored) {
        if (stored.size >= MAX_IDS_PER_SCOPE) {
          const oldest = stored.values().next().value
          if (oldest !== undefined) stored.delete(oldest)
        }
        stored.add(id)
      }
    }
  }
  turnAdds.clear()
  for (const id of [...sessionIds]) {
    const target = editor.authoredDocument.nodes[id]
    if (!target || !target.locked) {
      sessionIds.delete(id)
      stored?.delete(id)
    }
  }
  if (stored) {
    for (const id of [...stored]) {
      const target = editor.authoredDocument.nodes[id]
      if (!target || !target.locked) stored.delete(id)
    }
  }
}
