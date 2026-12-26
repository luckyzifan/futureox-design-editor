import type { DisplayFrame, PaintedTile } from './resident-frame-history'
import type { CanvasOverlay } from './gpu/canvas-overlay'
import type { CanvasCamera } from '../canvas-camera'

// The same projection that moves the editor SVG owns the optional native
// layer. The native producer must never invent a second animation clock.
type Sink = (camera: CanvasCamera | undefined, reveal?: () => void) => boolean
type Supply = (view: CanvasCamera, width: number, height: number, dpr: number) => boolean
type Owner = { sink: Sink; detail?: Supply; supply?: Supply; covers: (view: CanvasCamera, zoomingOut: boolean) => boolean }
const owners = new WeakMap<HTMLElement, Owner>()

/** A compositor hint only. Never read DOM attributes as a coverage proof. */
export function nativeProjectionCovers(host: HTMLElement | null, view: CanvasCamera, zoomingOut = false) {
  return !!host && owners.get(host)?.covers(view, zoomingOut) === true
}

export function nativeZoomSupplies(host: HTMLElement, view: CanvasCamera, width: number, height: number, dpr: number) {
  const tiles = host.closest<HTMLElement>('.kernel-tiles')
  return !!tiles && owners.get(tiles)?.supply?.(view,width,height,dpr) === true
}

export function previewDetailCovers(host: HTMLElement, view: CanvasCamera, width: number, height: number, dpr: number) {
  const tiles = host.closest<HTMLElement>('.kernel-tiles')
  return !!tiles && owners.get(tiles)?.detail?.(view,width,height,dpr) === true
}

export function bindNativeProjection(host: HTMLElement, sink: Sink, covers: Owner['covers'], supply?: Supply, detail?: Supply) {
  const owner = {sink, covers, supply, detail}
  owners.set(host, owner)
  return () => {
    if (owners.get(host) === owner) owners.delete(host)
    sink(undefined)
  }
}

export function followNativeProjection(el: HTMLCanvasElement, view?: CanvasCamera, reveal?: () => void) {
  const host = el.closest<HTMLElement>('.kernel-tiles')
  return host ? owners.get(host)?.sink(view, reveal) === true : false
}

/** Only chrome with a matching, mounted SVG representation can be handed
 * back to the stage. Unknown label kinds and live edit overlays stay on GPU. */
export function motionChromeSupported(commands?: CanvasOverlay) {
  if (!commands) return true
  if (commands.selection || commands.guides?.length || commands.measurements?.length ||
      (commands.transforms && Object.keys(commands.transforms).length)) return false
  return !commands.labels?.some(label => label.kind !== 'frame-title' && label.kind !== 'section-title')
}

/** Avoid rebuilding a shrinking series of previews on the way back to a
 * still-resident anchor. This can only suppress speculative work while
 * another layer visibly covers the entire camera. It cannot certify the
 * requested camera or suppress the final, equal-zoom handoff. */
export function insideResidentReturn(frame: DisplayFrame, view: CanvasCamera, w: number, h: number,
  dpr: number, live: ReadonlyMap<string, PaintedTile>, ready: ReadonlySet<string>,
  device: {client:object | null; key?:string}) {
  if (!device.client || !device.key || frame.preview || frame.adaptivePan ||
      frame.width !== w || frame.height !== h || frame.dpr !== dpr || frame.samplingMode !== 'native' ||
      !frame.ids.size || frame.rasterScale !== frame.view.zoom*dpr) return false
  const scale = view.zoom / frame.view.zoom
  const x = view.x - frame.view.x * scale, y = view.y - frame.view.y * scale
  if (!(scale > 1 && scale <= 1.125 && x <= 0 && y <= 0 && x + w*scale >= w && y + h*scale >= h)) return false
  for (const key of frame.ids) {
    const tile = live.get(key)
    if (!tile?.gpuTile || tile !== frame.residents.get(key) || !ready.has(key) ||
        tile.document !== frame.document || tile.revision !== frame.revision ||
        tile.zoom !== frame.rasterScale || tile.viewportPreview ||
        tile.residentDevice?.client !== device.client || tile.residentDevice.key !== device.key) return false
  }
  return true
}
