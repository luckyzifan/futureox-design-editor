import type { CanvasOverlay } from './gpu/canvas-overlay'
import type { CanvasCamera } from '../canvas-camera'

// The same projection that moves the editor SVG owns the optional native
// layer. The native producer must never invent a second animation clock.
type Sink = (camera: CanvasCamera | undefined) => boolean
type Owner = { sink: Sink; covers: (view: CanvasCamera) => boolean }
const owners = new WeakMap<HTMLElement, Owner>()

/** A compositor hint only. Never read DOM attributes as a coverage proof. */
export function nativeProjectionCovers(host: HTMLElement | null, view: CanvasCamera) {
  return !!host && owners.get(host)?.covers(view) === true
}

export function bindNativeProjection(host: HTMLElement, sink: Sink, covers: Owner['covers']) {
  const owner = {sink, covers}
  owners.set(host, owner)
  return () => {
    if (owners.get(host) === owner) owners.delete(host)
    sink(undefined)
  }
}

export function followNativeProjection(el: HTMLCanvasElement, view?: CanvasCamera) {
  const host = el.closest<HTMLElement>('.kernel-tiles')
  return host ? owners.get(host)?.sink(view) === true : false
}

/** Only chrome with a matching, mounted SVG representation can be handed
 * back to the stage. Unknown label kinds and live edit overlays stay on GPU. */
export function motionChromeSupported(commands?: CanvasOverlay) {
  if (!commands) return true
  if (commands.selection || commands.guides?.length || commands.measurements?.length ||
      (commands.transforms && Object.keys(commands.transforms).length)) return false
  return !commands.labels?.some(label => label.kind !== 'frame-title' && label.kind !== 'section-title')
}
