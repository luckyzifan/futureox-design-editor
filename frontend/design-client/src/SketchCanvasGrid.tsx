import type { CanvasGridSettings } from './canvas-grid-preference'

/** Sketch regular canvas grid drawn as view chrome from the sheet parameters.
 * Screen-anchored like Sketch: lines follow the camera while zooming about the
 * scroll origin. Never part of export, readback or the document. */
export function SketchCanvasGrid({ view, settings }: {
  view: { x: number; y: number; zoom: number }
  settings: CanvasGridSettings
}) {
  const minor = settings.blockSize * view.zoom
  if (!Number.isFinite(minor) || minor < 2) return null
  const major = minor * settings.thickEvery
  const phase = (period: number, start: number) => `${((start % period) + period) % period}px`
  const minorX = phase(minor, view.x), minorY = phase(minor, view.y)
  const majorX = phase(major, view.x), majorY = phase(major, view.y)
  return <div aria-hidden="true" className="sketch-canvas-grid" data-testid="sketch-canvas-grid" style={{
    position: 'absolute', inset: 0, pointerEvents: 'none',
    backgroundImage: [
      `linear-gradient(to right, ${settings.light} 1px, transparent 1px)`,
      `linear-gradient(to bottom, ${settings.light} 1px, transparent 1px)`,
      `linear-gradient(to right, ${settings.dark} 1px, transparent 1px)`,
      `linear-gradient(to bottom, ${settings.dark} 1px, transparent 1px)`,
    ].join(', '),
    backgroundSize: `${minor}px ${minor}px, ${minor}px ${minor}px, ${major}px ${major}px, ${major}px ${major}px`,
    backgroundPosition: `${minorX} ${minorY}, ${minorX} ${minorY}, ${majorX} ${majorY}, ${majorX} ${majorY}`,
  }} />
}
