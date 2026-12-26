import type { CanvasCamera } from '../canvas-camera'

// The same projection that moves the editor SVG owns the optional native
// layer. The native producer must never invent a second animation clock.
type Sink = (camera: CanvasCamera | undefined) => boolean
const owners = new WeakMap<HTMLElement, Sink>()

export function bindNativeProjection(host: HTMLElement, sink: Sink) {
  owners.set(host, sink)
  return () => {
    if (owners.get(host) === sink) owners.delete(host)
    sink(undefined)
  }
}

export function followNativeProjection(el: HTMLCanvasElement, view?: CanvasCamera) {
  const host = el.closest<HTMLElement>('.kernel-tiles')
  return host ? owners.get(host)?.(view) === true : false
}
