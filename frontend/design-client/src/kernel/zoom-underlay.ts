import { MAX_CANVAS_ZOOM, zoomAt, type CanvasCamera } from '../canvas-camera'
import { selectSharperCoverage, tileVisibleWorld } from './coverage-stack'
import { tilesCoverBounds, type RasterTile } from './tile-cache'
import { clipAlignedTile } from './tile-plan-aligned'
import { navigationCoverageBounds } from './navigation-coverage'

export type CameraSample = {
  view: CanvasCamera
  width: number
  height: number
  dpr: number
}

function inwardZoomAnchor(view: CanvasCamera, previous: CanvasCamera) {
  const delta = view.zoom - previous.zoom
  if (!(delta > 0)) return
  return { x: (previous.x * view.zoom - view.x * previous.zoom) / delta,
    y: (previous.y * view.zoom - view.y * previous.zoom) / delta }
}

/** A retained maximum-zoom window already supplies sharper pixels around this
 * wheel anchor. This only defers intermediate focus work. The actual endpoint
 * still has to pass its ordinary camera, phase, and coverage checks. */
export function hasCachedMaximumZoomCoverage(tiles: readonly RasterTile[], view: CanvasCamera,
  previous: CanvasCamera, size: { width: number; height: number; dpr: number }) {
  const point = inwardZoomAnchor(view, previous)
  const { width, height, dpr } = size
  if (!point || !(point.x >= 0 && point.x < width && point.y >= 0 && point.y < height) ||
      !(dpr > 0) || !Number.isFinite(dpr) || view.zoom >= MAX_CANVAS_ZOOM) return false
  const nativeScale = MAX_CANVAS_ZOOM * dpr
  const residents = tiles.filter(tile => tile.zoom === nativeScale)
  if (!residents.length) return false
  const endpoint = zoomAt(view, MAX_CANVAS_ZOOM, point)
  return endpoint.zoom === MAX_CANVAS_ZOOM &&
    tilesCoverBounds(residents, navigationCoverageBounds(endpoint, width, height))
}

/** The incremental camera transform identifies the unchanged screen point.
 * Clamp to the viewport center for a compound zoom and pan whose pivot lies
 * outside it. Use an integer grid on the tile's own sample lattice. */
export function focusTileDuringZoom(
  tiles: readonly RasterTile[], view: CanvasCamera, previous: CanvasCamera,
  size: { width: number; height: number },
) {
  const point = inwardZoomAnchor(view, previous)
  if (!point) return
  const x = ((point.x >= 0 && point.x < size.width ? point.x : size.width / 2) - view.x) / view.zoom
  const y = ((point.y >= 0 && point.y < size.height ? point.y : size.height / 2) - view.y) / view.zoom
  const tile = tiles.find(tile => {
    const core = tileVisibleWorld(tile, view, size)
    return core && x >= core.x && y >= core.y && x < core.x + core.width && y < core.y + core.height
  })
  if (!tile) return
  const side = 160
  const gutter = tile.gutter ?? 1
  // Global 160-pixel cells cross 512-pixel world tile edges. Slide the
  // bounded crop inside its parent so a focus at a seam does not publish
  // only a narrow strip while the surrounding vector edge stays stretched.
  const start = (point: number, phase: number, origin: number, length: number) => {
    const aligned = Math.floor((point * tile.zoom + phase) / side) * side
    return Math.max(origin, Math.min(aligned, origin + Math.max(0, length - side)))
  }
  const crop = clipAlignedTile(tile, {
    x: start(x, tile.phaseX ?? 0, tile.x + gutter, tile.width - 2 * gutter),
    y: start(y, tile.phaseY ?? 0, tile.y + gutter, tile.height - 2 * gutter),
    w: side, h: side,
  })
  return crop === tile ? tile : { ...crop, key: `${crop.key}/zoom-focus` }
}

/** Bounded cursor-centered focal patch (up to a 2×2 window of native-density
 * crops around the wheel anchor, ordered closest-to-anchor first) so one
 * coalesced refinement RPC promotes a crisp focal region instead of issuing
 * dozens of serial 1-crop round-trips during continuous wheel zoom (#59, #1507). */
export function focusTilesDuringZoom(
  tiles: readonly RasterTile[],
  view: CanvasCamera,
  previous: CanvasCamera,
  size: { width: number; height: number },
  options?: { maxTiles?: number; side?: number },
): RasterTile[] {
  const point = inwardZoomAnchor(view, previous)
  if (!point || !tiles.length) return []
  const screenX = point.x >= 0 && point.x < size.width ? point.x : size.width / 2
  const screenY = point.y >= 0 && point.y < size.height ? point.y : size.height / 2
  const worldX = (screenX - view.x) / view.zoom
  const worldY = (screenY - view.y) / view.zoom
  const maxTiles = Math.max(1, Math.min(4, options?.maxTiles ?? 4))
  const side = Math.max(64, options?.side ?? 256)
  // Radius of the 2×2 focal window in world units (~half of 2 * side device px).
  const firstZoom = tiles[0]?.zoom ?? 0
  if (!(firstZoom > 0)) return []
  const halfPatchWorld = side / firstZoom
  const patchLeft = worldX - halfPatchWorld
  const patchTop = worldY - halfPatchWorld
  const patchRight = worldX + halfPatchWorld
  const patchBottom = worldY + halfPatchWorld

  const candidates: { tile: RasterTile; distSq: number }[] = []
  const seen = new Set<string>()
  // Allow both halves straddling a 256px internal tile seam to be promoted in
  // one coalesced focal RPC whenever maxTiles >= 2 (matching ProgressiveSurface's
  // 2-tile focal budget), not only when maxTiles >= 4.
  const offsets = maxTiles >= 2 ? [-side / 2, side / 2] : [0]
  for (const tile of tiles) {
    const core = tileVisibleWorld(tile, view, size)
    if (!core) continue
    if (core.x + core.width <= patchLeft || core.x >= patchRight ||
        core.y + core.height <= patchTop || core.y >= patchBottom) continue
    const gutter = tile.gutter ?? 1
    const coreW = tile.width - 2 * gutter
    const coreH = tile.height - 2 * gutter
    if (coreW <= side && coreH <= side) {
      if (!seen.has(tile.key)) {
        seen.add(tile.key)
        const dx = core.x + core.width / 2 - worldX
        const dy = core.y + core.height / 2 - worldY
        candidates.push({ tile, distSq: dx * dx + dy * dy })
      }
      continue
    }
    const phaseX = tile.phaseX ?? 0
    const phaseY = tile.phaseY ?? 0
    const originX = tile.x + gutter
    const originY = tile.y + gutter
    const clampStart = (devCoord: number, origin: number, length: number) => {
      const aligned = Math.floor(devCoord / side) * side
      return Math.max(origin, Math.min(aligned, origin + Math.max(0, length - side)))
    }
    const anchorDevX = worldX * tile.zoom + phaseX
    const anchorDevY = worldY * tile.zoom + phaseY
    for (let yi = 0; yi < offsets.length; yi++) {
      const sy = clampStart(anchorDevY + offsets[yi], originY, coreH)
      for (let xi = 0; xi < offsets.length; xi++) {
        const sx = clampStart(anchorDevX + offsets[xi], originX, coreW)
        const crop = clipAlignedTile(tile, { x: sx, y: sy, w: side, h: side })
        const cropped = crop === tile ? tile : { ...crop, key: `${crop.key}/zoom-focus:${sx}:${sy}` }
        if (seen.has(cropped.key)) continue
        const cropVis = tileVisibleWorld(cropped, view, size)
        if (!cropVis) continue
        seen.add(cropped.key)
        const dx = (sx + Math.min(side, coreW) / 2 - phaseX) / tile.zoom - worldX
        const dy = (sy + Math.min(side, coreH) / 2 - phaseY) / tile.zoom - worldY
        candidates.push({ tile: cropped, distSq: dx * dx + dy * dy })
      }
    }
  }
  candidates.sort((a, b) => a.distSq - b.distSq)
  return candidates.slice(0, maxTiles).map(entry => entry.tile)
}

/** UV of the next viewport inside the retained picture's device texture.
 * Undefined when that picture does not contain the viewport. A zoom-out,
 * a size change, and a DPR change are not this hold. */
export function retainedPreviewUnderlay(
  base: CameraSample & { textureWidth: number; textureHeight: number },
  next: CameraSample,
) {
  if (!(base.dpr > 0) || base.dpr !== next.dpr) return
  if (!(base.width > 0) || base.width !== next.width || base.height !== next.height) return
  if (!(base.view.zoom > 0) || !(next.view.zoom > base.view.zoom)) return
  if (!(base.textureWidth > 0) || !(base.textureHeight > 0)) return
  const world = (camera: CameraSample) => ({
    x: -camera.view.x / camera.view.zoom,
    y: -camera.view.y / camera.view.zoom,
    w: camera.width / camera.view.zoom,
    h: camera.height / camera.view.zoom,
  })
  const nextWorld = world(next)
  const baseWorld = world(base)
  const eps = 1e-6
  if (nextWorld.x < baseWorld.x - eps || nextWorld.y < baseWorld.y - eps) return
  if (nextWorld.x + nextWorld.w > baseWorld.x + baseWorld.w + eps) return
  if (nextWorld.y + nextWorld.h > baseWorld.y + baseWorld.h + eps) return
  const u = (x: number) => (x * base.view.zoom + base.view.x) * base.dpr / base.textureWidth
  const v = (y: number) => (y * base.view.zoom + base.view.y) * base.dpr / base.textureHeight
  const u0 = u(nextWorld.x), v0 = v(nextWorld.y)
  const u1 = u(nextWorld.x + nextWorld.w), v1 = v(nextWorld.y + nextWorld.h)
  if (![u0, v0, u1, v1].every(value => Number.isFinite(value) && value >= -1e-6 && value <= 1 + 1e-6)) return
  return { u0, v0, u1, v1 }
}

/** A ready tile improves a zoom underlay when it is finer than the retained
 * picture and the retained tiles do not already paint its rectangle at that
 * density. The retained bitmap still fills everything else.
 * `pictureDensity` is the original picture, in device pixels per world unit.
 * An accepted underlay frame's camera is closer than that picture; comparing
 * with the camera would hide a tile that is already finer than the stretch. */
export function zoomUnderlayImproves(
  previous: { view: CanvasCamera; dpr: number },
  tiles: readonly RasterTile[],
  view: CanvasCamera,
  size: { width: number; height: number },
  former: readonly RasterTile[],
  pictureDensity?: number,
) {
  const density = pictureDensity !== undefined && pictureDensity > 0 ? pictureDensity : previous.view.zoom * previous.dpr
  if (!(density > 0) || !Number.isFinite(density)) return false
  const minZoom = density + 1e-6
  const invZoom = 1 / view.zoom
  const viewLeft = -view.x * invZoom
  const viewTop = -view.y * invZoom
  const viewRight = (size.width - view.x) * invZoom
  const viewBottom = (size.height - view.y) * invZoom
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i]
    if (!(tile.zoom > minZoom)) continue
    const gutter = tile.gutter ?? 1
    const tileInv = 1 / tile.zoom
    const coreX = (tile.x + gutter - (tile.phaseX ?? 0)) * tileInv
    const coreY = (tile.y + gutter - (tile.phaseY ?? 0)) * tileInv
    const x = Math.max(coreX, viewLeft)
    const y = Math.max(coreY, viewTop)
    const right = Math.min(coreX + (tile.width - 2 * gutter) * tileInv, viewRight)
    const bottom = Math.min(coreY + (tile.height - 2 * gutter) * tileInv, viewBottom)
    if (!(right > x) || !(bottom > y)) continue
    if (!tilesCoverBounds(former, { x, y, width: right - x, height: bottom - y }, tile.zoom)) return true
  }
  return false
}

/** A finished tile may paint over the retained picture as soon as this camera
 * is closer than the picture. The preview-ratio limit still refuses to call
 * that picture screen-ready; it is not a reason to keep the finished tile
 * hidden until the stretch passes that limit. */
export function zoomInCanShowReadyTile(backingZoom: number, viewZoom: number) {
  return Number.isFinite(backingZoom) && Number.isFinite(viewZoom) && backingZoom > 0 &&
    viewZoom > backingZoom * (1 + 1e-9)
}

/** Finer residents that can paint over a stretched picture before they cover
 * the viewport. The retained picture supplies every pixel they do not.
 * Undefined when nothing finer is ready.
 * The presenter clears and resamples the original picture on every underlay,
 * so a later ready tile has to be published together with the earlier ones.
 * `basisDensity` is that picture. Omit it to return only the new tiles. */
export function zoomInPartialTiles<T extends RasterTile>(
  cached: Iterable<T>,
  backing: readonly RasterTile[],
  view: CanvasCamera,
  size: { width: number; height: number; dpr?: number },
  basisDensity = 0,
) {
  if (!backing.length) return
  const available: readonly T[] = Array.isArray(cached) ? cached : [...cached]
  const extra = selectSharperCoverage(available, view, size, backing)
  if (!extra.length) return
  if (!(basisDensity > 0) || !Number.isFinite(basisDensity)) return extra
  const minZoom = basisDensity * (1 + 1e-9)
  const live = new Map<string, T>()
  for (let i = 0; i < available.length; i++) {
    const tile = available[i]
    live.set(tile.key, tile)
  }
  const seen = new Set<string>()
  const kept: T[] = []
  const keptVisible: { x: number; y: number; width: number; height: number }[] = []
  let maxCombinedZoom = 0
  for (let i = 0; i < backing.length; i++) {
    const current = live.get(backing[i].key)
    if (!current || seen.has(current.key) || !(current.zoom > minZoom)) continue
    const visible = tileVisibleWorld(current, view, size)
    if (!visible) continue
    seen.add(current.key)
    kept.push(current)
    keptVisible.push(visible)
    if (current.zoom > maxCombinedZoom) maxCombinedZoom = current.zoom
  }
  // A coarse resident can fill a hole beside the earlier tile. The underlay
  // already is that picture. Drawing it again, after the sharp tiles, covers them.
  const fresh: T[] = []
  for (let i = 0; i < extra.length; i++) {
    const tile = extra[i]
    if (!seen.has(tile.key) && tile.zoom > minZoom) {
      fresh.push(tile)
      if (tile.zoom > maxCombinedZoom) maxCombinedZoom = tile.zoom
    }
  }
  if (!fresh.length) return
  if (!kept.length) return fresh
  const survivingKept: T[] = []
  const finer: T[] = []
  for (let i = 0; i < kept.length; i++) {
    const tile = kept[i]
    const threshold = tile.zoom * (1 + 1e-9)
    if (threshold >= maxCombinedZoom) {
      survivingKept.push(tile)
      if (survivingKept.length >= 24) break
      continue
    }
    finer.length = 0
    for (let j = 0; j < kept.length; j++) {
      if (j !== i && kept[j].zoom > threshold) finer.push(kept[j])
    }
    for (let j = 0; j < fresh.length; j++) {
      if (fresh[j].zoom > threshold) finer.push(fresh[j])
    }
    if (!finer.length || !tilesCoverBounds(finer, keptVisible[i], threshold)) {
      survivingKept.push(tile)
      if (survivingKept.length >= 24) break
    }
  }
  return survivingKept.length ? [...survivingKept, ...fresh] : fresh
}
