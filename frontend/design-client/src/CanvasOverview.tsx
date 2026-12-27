import { Component, memo, useEffect, useId, useMemo, useRef, type ReactNode } from 'react'
import type { Editor, View } from './engine'
import { unionBounds, type SceneEntry } from './geometry'
import { isCompositionKey } from './modal-keyboard'
import type { Bounds, DesignDocument } from './model'
import { Scene } from './Renderer'

function releaseCapture(target: Element | null, pointerId: number) {
  if (!target) return
  try {
    if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture?.(pointerId)
  } catch (error) { void error }
}

const SIZE = { width: 156, height: 112 }

/** Fail closed to the root boxes when an exotic layer cannot be expressed in
 * the SVG thumbnail renderer. The minimap must never take down the canvas. */
class OverviewPreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? null : this.props.children }
}

/** Isolated from camera updates: panning only changes the surrounding SVG
 * transform, not the document preview tree. */
const OverviewPreview = memo(function OverviewPreview({ doc, pageId }: { doc: DesignDocument; pageId: string }) {
  return <Scene doc={doc} pageId={pageId} exporting textMode="outlines" simplifyStroke />
})

export const CanvasOverview = memo(function CanvasOverview({ editor, entries, view, size, contentBounds, label }: {
  editor: Editor
  entries: readonly SceneEntry[]
  view: View
  size: { width: number; height: number }
  contentBounds?: Bounds
  label: string
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const draggingPointer = useRef<number | null>(null)
  useEffect(() => {
    const cancelDrag = () => {
      const pointerId = draggingPointer.current
      if (pointerId === null) return
      draggingPointer.current = null
      releaseCapture(svgRef.current, pointerId)
    }
    const onEscape = (event: KeyboardEvent) => {
      if (draggingPointer.current === null || event.defaultPrevented || isCompositionKey(event) || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancelDrag()
    }
    window.addEventListener('keydown', onEscape, true)
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('keydown', onEscape, true)
      window.removeEventListener('blur', cancelDrag)
      cancelDrag()
    }
  }, [])
  const clipId = `canvas-overview-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const nodes = editor.state.doc.nodes
  const roots = useMemo(() => entries.filter(entry => {
    if (entry.depth === 0) return true
    if (nodes[entry.id]?.kind !== 'frame') return false
    // Sketch sections are containers; their child frames are the visible
    // boards and must be drawn instead of one anonymous top-level box.
    if (nodes[entry.parent]?.kind === 'section') return true
    let section = false
    for (const ancestor of entry.ancestors) {
      const kind = nodes[ancestor]?.kind
      if (kind === 'frame') return false
      if (kind === 'section') section = true
    }
    return section
  }), [entries, nodes])
  const base = useMemo(() => contentBounds ?? unionBounds(roots.map(entry => entry.bounds)), [contentBounds, roots])
  const viewportWorld = view.zoom > 0
    ? { x: -view.x / view.zoom, y: -view.y / view.zoom, width: size.width / view.zoom, height: size.height / view.zoom }
    : null
  const content = useMemo(() => {
    const hasBase = base.width > 0 || base.height > 0
    if (!hasBase) return viewportWorld ?? { x: 0, y: 0, width: 1, height: 1 }
    return viewportWorld ? unionBounds([base, viewportWorld]) : base
  }, [base, viewportWorld?.x, viewportWorld?.y, viewportWorld?.width, viewportWorld?.height])
  const zoom = Math.min((SIZE.width - 16) / Math.max(content.width, 1), (SIZE.height - 16) / Math.max(content.height, 1))
  const camera = {
    zoom,
    x: SIZE.width / 2 - (content.x + content.width / 2) * zoom,
    y: SIZE.height / 2 - (content.y + content.height / 2) * zoom,
  }
  const map = (b: Bounds) => ({
    x: camera.x + b.x * camera.zoom,
    y: camera.y + b.y * camera.zoom,
    width: Math.max(1, b.width * camera.zoom),
    height: Math.max(1, b.height * camera.zoom),
  })
  const panToClient = (target: Element, clientX: number, clientY: number) => {
    if (editor.interactionActive) return
    const rect = target.getBoundingClientRect()
    const x = (clientX - rect.left - camera.x) / camera.zoom
    const y = (clientY - rect.top - camera.y) / camera.zoom
    const current = editor.flushPendingView()
    editor.set({ view: { ...current, x: size.width / 2 - x * current.zoom, y: size.height / 2 - y * current.zoom } })
  }
  const viewport = viewportWorld ? map(viewportWorld) : null
  return <svg ref={svgRef} className="canvas-overview" width={SIZE.width} height={SIZE.height}
    role="group" aria-label={label} data-testid="canvas-overview" tabIndex={0}
    onPointerDown={event => {
      event.stopPropagation()
      if (event.button !== 0 || event.isPrimary === false || draggingPointer.current !== null || editor.interactionActive) return
      event.preventDefault()
      draggingPointer.current = event.pointerId
      try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch (error) { void error }
      panToClient(event.currentTarget, event.clientX, event.clientY)
    }}
    onPointerMove={event => {
      event.stopPropagation()
      if (draggingPointer.current !== event.pointerId) return
      panToClient(event.currentTarget, event.clientX, event.clientY)
    }}
    onPointerUp={event => {
      event.stopPropagation()
      if (draggingPointer.current === event.pointerId) {
        draggingPointer.current = null
        releaseCapture(event.currentTarget, event.pointerId)
      }
    }}
    onPointerCancel={event => {
      if (draggingPointer.current === event.pointerId) {
        draggingPointer.current = null
        releaseCapture(event.currentTarget, event.pointerId)
      }
    }}
    onLostPointerCapture={event => {
      if (draggingPointer.current === event.pointerId) draggingPointer.current = null
    }}
    onDoubleClick={event => { event.stopPropagation() }}
    onClick={event => { event.stopPropagation() }}
    onKeyDown={event => {
      if (event.defaultPrevented || isCompositionKey(event.nativeEvent) || event.metaKey || event.ctrlKey || event.altKey) return
      const x = event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0
      const y = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
      if ((!x && !y) || editor.interactionActive) return
      event.preventDefault()
      event.stopPropagation()
      const current = editor.flushPendingView()
      editor.set({ view: { ...current, x: current.x + x * size.width * .25, y: current.y + y * size.height * .25 } })
    }}>
    <defs><clipPath id={clipId}><rect width={SIZE.width} height={SIZE.height} /></clipPath></defs>
    {roots.length
      ? roots.map(entry => <rect key={entry.id} data-node-id={entry.id} {...map(entry.bounds)} className="canvas-overview-layer" />)
      : <rect {...map(content)} className="canvas-overview-layer" />}
    <g className="canvas-overview-thumbnail" data-testid="canvas-overview-thumbnail" aria-hidden="true"
      pointerEvents="none" clipPath={`url(#${clipId})`}
      transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
      <OverviewPreviewBoundary>
        <OverviewPreview doc={editor.state.doc} pageId={editor.state.page} />
      </OverviewPreviewBoundary>
    </g>
    {viewport && <rect {...viewport} className="canvas-overview-viewport" data-testid="canvas-overview-viewport" />}
  </svg>
})
