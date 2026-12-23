import type { DesignDocument } from './model'

/** The corner radius a layer's concentric (Auto) corners follow: its parent's
 * first radius, 0 when the parent lends none, undefined for an unknown layer.
 * `parents` is the snapshot's child → container index (`editor.parentMap`), so
 * a layer's parent costs one lookup instead of a walk of the node table. */
export function concentricParentRadius(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): number | undefined {
  if (!doc.nodes[id]) return undefined
  const parentId = parents.get(id)
  const parent = parentId === undefined ? undefined : doc.nodes[parentId]
  // A page parent is no node and lends no radius. The index keeps one container
  // per child, so only a page that shares its id with a node — which the
  // validators accept — needs its own children to tell a root of that page
  // from a child of that node.
  if (parent && doc.pages.some(page => page.id === parentId && page.children.includes(id))) return 0
  if (!parent || parent.kind === 'section' || parent.instance) return 0
  return Math.max(0, parent.radii?.[0] ?? parent.cornerRadius ?? 0)
}
