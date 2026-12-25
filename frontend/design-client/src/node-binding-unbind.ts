import type { Drag } from './canvas-types'
import {
  cornerRadiiAfterDrag,
  maxCornerRadius as maxRectCornerRadius,
  rectangleCornerTarget,
  sketchRadiiAfterDrag,
  type CornerIndex,
} from './canvas-material-handles'
import type { LayoutHandle, LayoutPaddingMode } from './canvas-layout-handles'
import type { Editor } from './engine'
import { apply, inverse } from './geometry'
import type { UiMode } from './interface-preference'
import type { DesignNode, Point } from './model'

/** Return a shallow `bindings` patch stripping the edited numeric variable
 * paths (leaving unrelated bindings and Sketch metadata untouched). */
export function unbindBindingsPatch(
  node: Pick<DesignNode, 'bindings'> | undefined,
  paths: readonly string[],
): Pick<Partial<DesignNode>, 'bindings'> {
  const current = node?.bindings
  if (!current || !paths.length) return {}
  let changed = false
  for (const path of paths) {
    if (Object.hasOwn(current, path)) {
      changed = true
      break
    }
  }
  if (!changed) return {}
  const next = { ...current }
  for (const path of paths) delete next[path]
  return { bindings: Object.keys(next).length ? next : undefined }
}

/** Mutate a draft node in place to remove any bound variable paths in `paths`. */
export function unbindNodeBindings(node: DesignNode, paths: readonly string[]): boolean {
  const current = node.bindings
  if (!current || !paths.length) return false
  let changed = false
  for (const path of paths) {
    if (Object.hasOwn(current, path)) {
      changed = true
      break
    }
  }
  if (!changed) return false
  const next = { ...current }
  for (const path of paths) delete next[path]
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
  return true
}

/** Variable binding paths affected by an Auto Layout gap or padding handle edit. */
export function layoutHandleBindingPaths(
  h: Pick<LayoutHandle, 'padding' | 'property'>,
  options: { alt: boolean; shift: boolean; paddingMode?: LayoutPaddingMode },
): string[] {
  if (h.padding === undefined) return h.property ? [`layout.${h.property}`] : []
  if (
    options.paddingMode === 'paired' ||
    (options.paddingMode === undefined && options.alt && options.shift)
  ) {
    return ['layout.padding.0', 'layout.padding.1', 'layout.padding.2', 'layout.padding.3']
  }
  if (options.paddingMode === 'unpaired' || (options.paddingMode === undefined && options.alt)) {
    return [`layout.padding.${h.padding}`, `layout.padding.${(h.padding + 2) % 4}`]
  }
  return [`layout.padding.${h.padding}`]
}

/** Variable binding paths affected by dragging a rectangle/frame/boolean corner handle. */
export function cornerRadiusUnbindPaths(
  node: Pick<DesignNode, 'radii'>,
  nextRadii: readonly number[],
  handleIndex: CornerIndex,
  uniform: boolean,
): string[] {
  if (uniform) return ['cornerRadius', 'radii.0', 'radii.1', 'radii.2', 'radii.3']
  const paths = ['cornerRadius', `radii.${handleIndex}`]
  for (let i = 0; i < 4; i++) {
    if (i !== handleIndex && nextRadii[i] !== (node.radii[i] ?? 0)) {
      paths.push(`radii.${i}`)
    }
  }
  return paths
}

/** Compute canvas corner-handle drag patches for primary + multi-selected peers,
 * unbinding affected `cornerRadius` / `radii.*` numeric variables so edits do
 * not snap back on commit (#6755). */
export function rectangleCornerDragPatches(
  d: Drag,
  p: Point,
  uiMode: UiMode,
  modifiers: { altKey: boolean; metaKey: boolean; ctrlKey: boolean },
  editor: Editor,
): Record<string, Partial<DesignNode>> {
  if (!d.node || d.handle === undefined) return {}
  const handleIndex = d.handle as CornerIndex
  const inv = inverse(d.matrices[d.node.id])
  const local = apply(inv, p)
  const from = apply(inv, d.start)
  const primaryUniform = d.node.booleanOperation
    ? true
    : uiMode === 'sketch'
      ? !(modifiers.metaKey || modifiers.ctrlKey) && modifiers.altKey
      : !modifiers.altKey
  const primaryRadii = d.node.booleanOperation
    ? cornerRadiiAfterDrag(d.node.width, d.node.height, d.node.radii, handleIndex, local, true, from)
    : uiMode === 'sketch'
      ? sketchRadiiAfterDrag(d.node, handleIndex, local, from, modifiers.metaKey || modifiers.ctrlKey, modifiers.altKey)
      : cornerRadiiAfterDrag(d.node.width, d.node.height, d.node.radii, handleIndex, local, !modifiers.altKey, from)
  const patches: Record<string, Partial<DesignNode>> = {
    [d.node.id]: {
      radii: primaryRadii,
      ...(uiMode !== 'sketch' && d.node.autoCorners ? { autoCorners: undefined } : {}),
      ...unbindBindingsPatch(d.node, cornerRadiusUnbindPaths(d.node, primaryRadii, handleIndex, primaryUniform)),
    },
  }
  if (d.ids.length > 1) {
    const delta = primaryRadii[handleIndex] - (d.node.radii[handleIndex] ?? 0)
    const uniform = uiMode === 'sketch' ? !(modifiers.metaKey || modifiers.ctrlKey) : !modifiers.altKey
    for (const peerId of d.ids) {
      if (peerId === d.node.id) continue
      const peer = d.sourceDocument?.nodes[peerId] ?? editor.authoredDocument.nodes[peerId]
      if (!peer || peer.locked || !rectangleCornerTarget(peer) || (uiMode === 'sketch' && peer.autoCorners)) continue
      const limit = maxRectCornerRadius(peer.width, peer.height)
      const detach = uiMode !== 'sketch' && peer.autoCorners ? { autoCorners: undefined } : {}
      const peerUniform = uniform || !!peer.booleanOperation || !!d.node.booleanOperation
      if (peerUniform) {
        const nextVal = Math.max(0, Math.min(limit, primaryRadii[handleIndex]))
        const nextRadii: [number, number, number, number] = [nextVal, nextVal, nextVal, nextVal]
        patches[peerId] = {
          radii: nextRadii,
          ...detach,
          ...unbindBindingsPatch(peer, cornerRadiusUnbindPaths(peer, nextRadii, handleIndex, true)),
        }
      } else {
        const nextRadii: [number, number, number, number] = [
          peer.radii[0] ?? 0, peer.radii[1] ?? 0, peer.radii[2] ?? 0, peer.radii[3] ?? 0,
        ]
        nextRadii[handleIndex] = Math.max(0, Math.min(limit, nextRadii[handleIndex] + delta))
        patches[peerId] = {
          radii: nextRadii,
          ...detach,
          ...unbindBindingsPatch(peer, cornerRadiusUnbindPaths(peer, nextRadii, handleIndex, false)),
        }
      }
    }
  }
  return patches
}
