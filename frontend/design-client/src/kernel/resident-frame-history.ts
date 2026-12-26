import { hasProjectedNode, immutableDocument, projectedNode, projectedNodeCount } from '../immutable-document'
import type { CanvasCamera } from '../canvas-camera'
import type { SurfaceProps } from './Surface'
import type { TileResult, KernelClient } from './client'
import type { BackendPreference } from './gpu/types'
import type { RasterTile } from './tile-cache'
import type { ViewportPreviewCacheEntry } from './viewport-preview-cache'
import type { PresentationOwnership } from './presentation-ownership'
import { tileHasNativePhase } from './tile-preview'
import { pageHasSketchBackdrop } from './canvas-effect-sampling'
import { documentTransitionNodeIds } from '../document-patch'
import { committedFlatEdit } from '../component-edit-scope'

/** On a proved removal keep trying the worker's certified viewport repair
 * first. When there is no bounded region, let it compile the filtered view
 * in this same request. Never change the sampling domain of a Sketch blur. */
export function filteredSubtreeCut(before: SurfaceProps['document'], after: SurfaceProps['document']) {
  const cut = committedFlatEdit(after)
  // Small cuts stay on the existing tile plan: the affected area can be
  // much smaller than a frame, even when it is a filtered instance.
  return cut?.before === before && cut.charge === 0 &&
    projectedNodeCount(before) - projectedNodeCount(after) >= 512
}

/** A filtered board resize invalidates the child layout and cannot use the
 * translation lease. Start the same exact viewport the settled path uses
 * while the editor is publishing, instead of first requesting a tile repair. */
export function resizingBoard(before: SurfaceProps['document'], after: SurfaceProps['document'],
  pageId: string, selected: { id: string } | undefined): boolean {
  if (!selected || before === after || before.id !== after.id || before.pages !== after.pages) return false
  const old = projectedNode(before, selected.id)
  if (old !== selected || old.kind !== 'frame' || !old.clip || !old.children.length ||
      !before.pages.find(page => page.id === pageId)?.children.includes(selected.id)) return false
  const next = projectedNode(after, selected.id)
  return next?.kind === 'frame' && next.clip && (old.width !== next.width || old.height !== next.height) &&
    selectionSubtreeExceeds(after, [selected.id], 16) && !pageHasSketchBackdrop(after, pageId)
}

/** A bounded root repair can cross below the slow-frame threshold. Keep
 * history eligible in both directions, including deletion with no selection.
 * This is a retention hint only. Restoration still requires the exact
 * document witness, native pixels, camera, epoch, and live device ownership. */
export function pageShapeHistoryCandidate(
  previous: SurfaceProps['document'] | undefined,
  next: SurfaceProps['document'],
  pageId: string,
): boolean {
  if (!previous || previous === next || previous.id !== next.id) return false
  if (previous.pages === next.pages) {
    // Removing an expanded instance clears selection. Keep the exact last
    // viewport eligible across that edge in either direction. This never
    // substitutes for the device, camera, budget or publication checks.
    if (!immutableDocument(previous) || !immutableDocument(next)) return false
    const changed = documentTransitionNodeIds(previous, next)
    if (!changed || changed.size > 4096) return false
    for (const id of changed) {
      const old = projectedNode(previous, id), row = projectedNode(next, id)
      if (old && row) {
        if (old.opacity !== row.opacity && (old.instance || row.instance)) return true
        // A pure rotation or translation already has an exact pose lease.
        // Retaining another viewport here can evict that reusable work.
        if (old.kind === 'frame' && old.clip && row.kind === 'frame' && row.clip &&
            (old.width !== row.width || old.height !== row.height) &&
            previous.pages.some(page => page.id === pageId && page.children.includes(id)) &&
            selectionSubtreeExceeds(previous, [id], 16)) return true
      } else if ((old ?? row)?.children.length && ((old ?? row).instance || changed.size > 16)) return true
    }
    return false
  }
  const a = previous.pages.find(p => p.id === pageId)?.children
  const b = next.pages.find(p => p.id === pageId)?.children
  if (!a || !b || Math.abs(a.length - b.length) !== 1) return false
  const adding = a.length < b.length
  const short = adding ? a : b, long = adding ? b : a
  const id = long[long.length - 1]
  if (!id || hasProjectedNode(adding ? previous : next, id)) return false
  const leaf = projectedNode(adding ? next : previous, id)
  return !!leaf && (leaf.kind === 'rectangle' || leaf.kind === 'ellipse') &&
    !leaf.mask && !leaf.children.length && !leaf.effects.length &&
    short.every((child, i) => child === long[i])
}

/** Inspect at most `limit + 1` nodes for a selected container over budget.
 * Single or <=16 leaf selections stay false so localized leaf edits preserve
 * their 512px world-tile cache; complex artboard/group transforms (`Products`,
 * 9k+ nodes) become eligible for atomic `wholeViewportCommit` once >=75% of the
 * visible tile lattice is damaged (#1507). */
export function selectionSubtreeExceeds(
  doc: SurfaceProps['document'],
  selection: readonly string[] | undefined,
  limit: number,
): boolean {
  if (!selection?.length || selection.length > 4096) return false
  let hasContainer = false
  for (const id of selection) {
    if (projectedNode(doc,id)?.children.length) { hasContainer = true; break }
  }
  if (!hasContainer) return false
  const stack = [...selection]
  const seen = new Set<string>()
  let count = 0
  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined) break
    if (seen.has(id)) continue
    seen.add(id)
    const entry = projectedNode(doc,id)
    if (!entry) continue
    count += 1
    if (count > limit) return true
    for (let i = 0; i < entry.children.length; i += 1) stack.push(entry.children[i])
  }
  return false
}

export type PaintedTile = TileResult & {
  revision: number
  serial: number
  document?: SurfaceProps['document']
  color: SurfaceProps['document']['colorManagement']
  /** Transient coarse-layer tile (Sketch drawTiles-style LOD pre-layer):
   * rendered at a bucket scale below the exact camera, displayed upscaled
   * until the exact tiles of the active plan commit. */
  lod?: boolean
  overview?: boolean
  viewportCache?: ViewportPreviewCacheEntry
  /** A complete viewport result may atomically activate a new revision. This
   * records production ownership, not GPU completion or alpha opacity. */
  previewSource?: Readonly<{ contract: object; generation: number; client: KernelClient;
    view: Readonly<SurfaceProps['view']>; width: number; height: number; dpr: number; device?: string;
    precision: string; profile: string }>
  /** Native navigation may hand off only to the presenter known at capture. */
  nativeNavigationDevice?: string
  /** Stamped only for ready handles named by an actual presenter ACK. */
  residentDevice?: Readonly<{ client: object; key: string }>
}
/** Every resident pixel participates in display, including overlap gutters. */
export function tileWorldRect(tile: RasterTile) {
  return {
    x: (tile.x - (tile.phaseX || 0)) / tile.zoom,
    y: (tile.y - (tile.phaseY || 0)) / tile.zoom,
    width: tile.width / tile.zoom,
    height: tile.height / tile.zoom,
  }
}
export type DisplayFrame = {
  /** Preview activation preserves continuity, never certifies exact quality. */
  preview?: true
  adaptivePan?: true
  key: string
  revision: number
  document: SurfaceProps['document']
  view: SurfaceProps['view']
  dpr: number
  rasterScale: number
  samplingDensity: number
  samplingMode: 'native' | 'density-cache'
  width: number
  height: number
  pageId: string
  epoch: number
  checkerboard?: boolean
  grid: boolean
  pixelPreview: SurfaceProps['pixelPreview']
  rasterProfile: SurfaceProps['rasterProfile']
  managed: boolean
  computeBackend: BackendPreference
  displayCapability?: string
  settleMilliseconds?: number
  ids: Set<string>
  /** Hold the actual mounted canvases through same-key pixel replacement.
   * Key equality alone cannot identify a completed document's pixels. */
  residents: Map<string, PaintedTile>
}
export function nativeHistoryFrame(frame: DisplayFrame, client: KernelClient, deviceKey: string, ownership: PresentationOwnership) {
  return !frame.preview && !frame.managed && frame.computeBackend === 'webgpu' &&
    !frame.grid && !frame.checkerboard && !frame.pixelPreview && frame.rasterProfile === 'analytic' &&
    frame.rasterScale === frame.view.zoom * frame.dpr &&
    frame.residents.size > 0 && frame.residents.size === frame.ids.size &&
    [...frame.residents.values()].every(tile =>
      tile.backend === 'webgpu' && !tile.bitmap && tile.gpuTile !== undefined && ownership.has(tile.gpuTile) &&
      tile.residentDevice?.client === client && tile.residentDevice.key === deviceKey &&
      (tile.committedViewport || !tile.viewportPreview && !tile.lod) && tileHasNativePhase(tile, frame.view, frame.dpr))
}
export function historyViewportMatches(frame: DisplayFrame, view: CanvasCamera, width: number, height: number, dpr: number) {
  return frame.width === width && frame.height === height && frame.dpr === dpr &&
    Object.is(frame.view.x, view.x) && Object.is(frame.view.y, view.y) && Object.is(frame.view.zoom, view.zoom)
}
