import type { CanvasOverlay } from './gpu/canvas-overlay'
import type { CanvasCamera } from '../canvas-camera'

// The same projection that moves the editor SVG owns the optional native
// layer. The native producer must never invent a second animation clock.
type Sink = (camera: CanvasCamera | undefined, reveal?: () => void) => boolean
type Supply = (view: CanvasCamera, width: number, height: number, dpr: number) => boolean
type Owner = { sink: Sink; supply?: Supply; ready?: () => boolean; covers: (view: CanvasCamera, zoomingOut: boolean) => boolean }
const owners = new WeakMap<HTMLElement, Owner>()

/** A compositor hint only. Never read DOM attributes as a coverage proof. */
export function nativeProjectionCovers(host: HTMLElement | null, view: CanvasCamera, zoomingOut = false) {
  return !!host && owners.get(host)?.covers(view, zoomingOut) === true
}

// A live owner may coalesce interruptible previews beyond the overscan.
// This is never coverage proof and must not be used for an exact ACK.
export function nativeZoomReady(canvas: HTMLCanvasElement | null) {
  const host = canvas?.closest<HTMLElement>('.kernel-tiles')
  return !!host && owners.get(host)?.ready?.() === true
}

export function nativeZoomSupplies(host: HTMLElement, view: CanvasCamera, width: number, height: number, dpr: number) {
  const tiles = host.closest<HTMLElement>('.kernel-tiles')
  return !!tiles && owners.get(tiles)?.supply?.(view,width,height,dpr) === true
}

export function bindNativeProjection(host: HTMLElement, sink: Sink, covers: Owner['covers'], ready?: Owner['ready'], supply?: Supply) {
  const owner = {sink, covers, ready, supply}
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
