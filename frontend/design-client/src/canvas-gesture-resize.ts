import { dragPixelSnapEnabled } from './canvas-drag-constrain'
import { resizeInBasis } from './canvas-view'
import type { Drag } from './canvas-types'
import type { Editor } from './engine'
import { interfacePreference, type UiMode } from './interface-preference'
import { allowResizeFlip } from './figma-preferences'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import type { ParentMap } from './geometry'
import { frameCropPatches } from './selection-properties'
import { transformCursor } from './selection-handles'
import { shortcutPlatform, type ShortcutPlatform } from './shortcut-profiles'
import { sketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'

/** Figma/Sketch modifier that temporarily ignores child constraints while
 * resizing a frame: Command on macOS, Control on Windows/Linux. */
export function isIgnoreConstraintsResizeModifier(
  e: { metaKey?: boolean; ctrlKey?: boolean },
  platform: ShortcutPlatform = shortcutPlatform(),
): boolean {
  return platform === 'mac' ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey
}

/** Collect all editable frame/section IDs in a resize selection eligible for
 * temporary ignore-child-constraints resizing. */
export function commandCropFrameIds(
  doc: DesignDocument,
  ids: readonly string[],
  parents: ParentMap,
): string[] {
  return ids.filter(id => {
    const node = doc.nodes[id]
    return !!node && (node.kind === 'frame' || node.kind === 'section') &&
      !isEffectivelyLocked(doc, id, parents)
  })
}

/** Aspect-lock contract shared by resize handle preview and patch generation.
 * On Windows/Linux, Control on a frame resize ignores child constraints without
 * cancelling an explicit Shift proportional lock. */
export function resizeGestureKeepAspect(
  d: Pick<Drag, 'kind' | 'commandCropFrame' | 'commandCropFrames'>,
  e: { shiftKey: boolean; ctrlKey: boolean; metaKey?: boolean },
  constrained: boolean,
  platform: ShortcutPlatform = shortcutPlatform(),
): boolean {
  if (d.kind === 'scale') return true
  const nonMacFrameIgnore =
    platform !== 'mac' &&
    d.kind === 'resize' &&
    isIgnoreConstraintsResizeModifier(e, platform) &&
    (!!d.commandCropFrame || !!d.commandCropFrames?.length)
  if (nonMacFrameIgnore) return e.shiftKey || constrained
  return !e.ctrlKey && (constrained || e.shiftKey)
}

/** Resolve frame resize patches, honoring explicit Sketch crop, Figma/Sketch
 * Cmd/Ctrl temporary ignore-child-constraints (single or multi-frame), and
 * Sketch's "Adjust content on resize = OFF" flag. */
export function resolveFrameResizePatches(
  doc: DesignDocument,
  d: Pick<Drag, 'kind' | 'ids' | 'cropFrame' | 'commandCropFrame' | 'commandCropFrames'>,
  basePatches: Record<string, Partial<DesignNode>>,
  uiMode: UiMode,
  e: { metaKey?: boolean; ctrlKey?: boolean },
  platform: ShortcutPlatform = shortcutPlatform(),
): Record<string, Partial<DesignNode>> {
  if (d.cropFrame && basePatches[d.cropFrame]) {
    return frameCropPatches(doc, d.cropFrame, basePatches[d.cropFrame])
  }
  if (d.kind === 'resize' && isIgnoreConstraintsResizeModifier(e, platform)) {
    if (d.commandCropFrame && basePatches[d.commandCropFrame]) {
      return frameCropPatches(doc, d.commandCropFrame, basePatches[d.commandCropFrame])
    }
    if (d.commandCropFrames?.length) {
      const merged: Record<string, Partial<DesignNode>> = { ...basePatches }
      for (const frameId of d.commandCropFrames) {
        const framePatch = basePatches[frameId]
        if (!framePatch) continue
        Object.assign(merged, frameCropPatches(doc, frameId, framePatch))
      }
      return merged
    }
  }
  if (uiMode === 'sketch' && d.kind === 'resize') {
    let merged: Record<string, Partial<DesignNode>> | undefined
    const multi = d.ids.length > 1
    for (const id of d.ids) {
      const frame = doc.nodes[id]
      const framePatch = basePatches[id]
      if (!frame || !framePatch || frame.kind !== 'frame' ||
          frame.graphic || frame.instance || frame.instanceOrigin ||
          sketchFrameAdjustsContent(doc, frame)) continue
      // Multi-selection box drags both translate and resize each frame; anchor
      // children to their frame's own origin instead of subtracting the box's
      // repositioning shift, while still rebasing constraints and relative ratios.
      const effectivePatch = multi ? { ...framePatch, transform: frame.transform } : framePatch
      const extra = sketchFrameContentPatches(doc, id, effectivePatch)
      if (!extra) continue
      merged ??= { ...basePatches }
      for (const [patchId, patch] of Object.entries(extra)) {
        if (patchId === id && multi) continue
        merged[patchId] = { ...merged[patchId], ...patch }
      }
    }
    if (merged) return merged
  }
  return basePatches
}

/** Basis, handle and modifier contract for a resize/scale gesture. */
export function resizeGestureArgs(
  editor: Editor,
  d: Drag,
  e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey?: boolean },
  p: Point,
  platform: ShortcutPlatform = shortcutPlatform(),
): Parameters<typeof resizeInBasis> | null {
  if (d.kind !== 'resize' && d.kind !== 'scale') return null
  const snapPixels = d.kind !== 'scale' && dragPixelSnapEnabled(editor.state.snapPixels, e.ctrlKey)
  const flip = allowResizeFlip(interfacePreference.getSnapshot())
  const constrained = d.ids.length > 0 && d.ids.every(id => !!editor.state.doc.nodes[id]?.constrainProportions)
  const keepAspect = resizeGestureKeepAspect(d, e, constrained, platform)
  if (d.basis && d.localBox) {
    if (d.ids.length === 1 && !d.vectorScaleVertices && !editor.state.doc.nodes[d.ids[0]]) return null
    return [d.basis, d.localBox, d.start, p, d.handle || 0,
      keepAspect,
      e.altKey,
      snapPixels, undefined, d.view.zoom, flip]
  }
  return [[1, 0, 0, 1, d.box.x, d.box.y], { x: 0, y: 0, width: d.box.width, height: d.box.height },
    d.start, p, d.handle || 0,
    keepAspect, e.altKey,
    snapPixels, undefined, d.view.zoom, flip]
}

/** Signed uniform scale factor clamped to the supported range. Crossing the
 * anchor or opposite edge mirrors the raw handle transform; keeping that sign
 * clamps at the minimum instead of bouncing outward with the absolute
 * determinant. */
export function scaleGestureFactor(basis: Matrix, transform: Matrix, magnitude: number): number {
  const axisSign = (x: number, y: number) => {
    const length2 = x * x + y * y
    if (!(length2 > 1e-12)) return 1
    const scale = ((transform[0] * x + transform[2] * y) * x + (transform[1] * x + transform[3] * y) * y) / length2
    return scale < 0 ? -1 : 1
  }
  const sign = axisSign(basis[0], basis[1]) < 0 || axisSign(basis[2], basis[3]) < 0 ? -1 : 1
  return Math.max(.01, Math.min(1e4, magnitude * sign))
}

/** Screen-space direction of the handle a resize gesture grabbed. Local
 * corner diagonals and edge normals turn with the live gesture matrix, so a
 * drag across the opposite edge mirrors the double arrow like Figma. */
export function resizeTransformCursor(d: Drag, transform: Matrix, p: Point): string {
  if (d.kind === 'rotate') {
    const center = d.rotationCenter
    const angle = center ? Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI : 0
    return transformCursor('rotate', angle + 90)
  }
  const handle = d.handle ?? 0
  const basis = d.basis && d.localBox ? d.basis : ([1, 0, 0, 1, d.box.x, d.box.y] as Matrix)
  const [dx, dy] = handle >= 4
    ? ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[handle - 4] ?? [1, 0]
    : ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const)[handle] ?? [1, 1]
  // Baseline world direction of this local axis, then the gesture's turn.
  const worldX = basis[0] * dx + basis[2] * dy, worldY = basis[1] * dx + basis[3] * dy
  const liveX = transform[0] * worldX + transform[2] * worldY,
    liveY = transform[1] * worldX + transform[3] * worldY
  const angle = Math.atan2(liveY, liveX) * 180 / Math.PI
  return transformCursor('resize', handle >= 4 ? angle + 90 : angle)
}
