import type { DesignDocument, DesignNode } from './model'
import { frameCropPatches } from './selection-properties'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

function readLayerFlags(doc: DesignDocument, node: DesignNode): Record<string, unknown> | undefined {
  const raw = readSketchNodeBinding(doc, node, 'sketchLayerFlags')
  if (typeof raw !== 'string') return
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** Sketch frames adjust their contents on resize unless explicitly disabled. */
export function sketchFrameAdjustsContent(doc: DesignDocument, node: DesignNode | undefined): boolean {
  if (!node || node.kind !== 'frame' || node.graphic) return true
  const flags = readLayerFlags(doc, node)
  return flags?.resizesContent !== false
}

export function setSketchFrameAdjustsContent(doc: DesignDocument, node: DesignNode, adjusts: boolean) {
  if (node.kind !== 'frame' || node.graphic) return
  const flags = { ...(readLayerFlags(doc, node) ?? {}), resizesContent: adjusts }
  setSketchNodeBinding(doc, node, 'sketchLayerFlags', JSON.stringify(flags))
}

/** Keep direct children at their current geometry when a Sketch frame resizes
 * with "Adjust content on resize" off. Rebasing constraint references suppresses
 * the kernel's constraint delta; relative-sized children stay fixed. */
export function sketchFrameContentPatches(
  doc: DesignDocument,
  id: string,
  patch: Partial<DesignNode>,
): Record<string, Partial<DesignNode>> | undefined {
  const frame = doc.nodes[id]
  if (!frame || frame.kind !== 'frame' || frame.graphic || sketchFrameAdjustsContent(doc, frame)) return
  const width = patch.width ?? frame.width
  const height = patch.height ?? frame.height
  if (width === frame.width && height === frame.height) return
  const patches = frameCropPatches(doc, id, {
    transform: patch.transform ?? frame.transform,
    width, height, sizing: patch.sizing ?? frame.sizing,
  })
  for (const childId of frame.children) {
    const child = doc.nodes[childId]
    if (!child?.sizing) continue
    const widthRelative = child.sizing.width === 'relative'
    const heightRelative = child.sizing.height === 'relative'
    if (!widthRelative && !heightRelative) continue
    const sizing = { ...child.sizing }
    if (widthRelative) {
      // Preserve relative `%` mode by rebasing the ratio against the new frame
      // width so the child keeps its exact current pixel width (#5151).
      const nextRatio = width > 0 ? child.width / width : NaN
      if (Number.isFinite(nextRatio) && nextRatio >= 0 && nextRatio <= 100) {
        sizing.widthRatio = nextRatio
      } else {
        sizing.width = 'fixed'
        delete sizing.widthRatio
      }
    }
    if (heightRelative) {
      const nextRatio = height > 0 ? child.height / height : NaN
      if (Number.isFinite(nextRatio) && nextRatio >= 0 && nextRatio <= 100) {
        sizing.heightRatio = nextRatio
      } else {
        sizing.height = 'fixed'
        delete sizing.heightRatio
      }
    }
    patches[childId] = { ...patches[childId], sizing }
  }
  return patches
}
