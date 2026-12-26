import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DOMAttributes } from 'react'
import type { AnimationSample } from './animation'
import type { SceneEntry } from './geometry'
import { KernelSurface, type PresentedFrame } from './kernel/Surface'
import type { Bounds, DesignDocument } from './model'
import { effectivePrototypeInteractions, normalizeSafePrototypeUrl } from './prototype'
import { collectTextLinkHotspots, interceptsTextLink, prototypeHotspotStyle, prototypeTextLinkTarget } from './prototype-player-helpers'

export type PrototypeVisualLayer = {
  key: string
  document: DesignDocument
  pageId: string
  width: number
  height: number
  x: number
  y: number
  zoom: number
  animation?: AnimationSample | null
  left: number
  top: number
  transform: string
  transformOrigin: string
  opacity: number
  radii?: string
}

/** Keep the last complete prototype picture mounted over the next screen until
 * its own surface presents a frame. Instant hotspot navigation used to unmount
 * the painted canvas immediately, exposing the blank page backdrop (#6085). */
export function usePrototypeFrameLayers(activeVisualLayer: PrototypeVisualLayer) {
  const [presentedLayerKey, setPresentedLayerKey] = useState<string | null>(null)
  const activeLayerContractRef = useRef({ key: activeVisualLayer.key, document: activeVisualLayer.document, pageId: activeVisualLayer.pageId })
  activeLayerContractRef.current = { key: activeVisualLayer.key, document: activeVisualLayer.document, pageId: activeVisualLayer.pageId }
  const onActiveLayerPresented = useCallback((frame: PresentedFrame | null) => {
    const active = activeLayerContractRef.current
    if (!frame || frame.pageId !== active.pageId || frame.document !== active.document) return
    setPresentedLayerKey(active.key)
  }, [])
  const committedActiveLayerRef = useRef<PrototypeVisualLayer | null>(null)
  const retainedLayerRef = useRef<PrototypeVisualLayer | null>(null)
  const retainedVisualLayer = useMemo(() => {
    if (presentedLayerKey === activeVisualLayer.key) return null
    const persisted = retainedLayerRef.current
    if (persisted && persisted.key !== activeVisualLayer.key) return persisted
    const previouslyActive = committedActiveLayerRef.current
    if (previouslyActive && previouslyActive.key !== activeVisualLayer.key &&
        presentedLayerKey === previouslyActive.key) return previouslyActive
    return null
  }, [activeVisualLayer.key, presentedLayerKey])
  useLayoutEffect(() => {
    committedActiveLayerRef.current = activeVisualLayer
    retainedLayerRef.current = presentedLayerKey === activeVisualLayer.key ? null : retainedVisualLayer
  }, [activeVisualLayer, retainedVisualLayer, presentedLayerKey])
  return { retainedVisualLayer, onActiveLayerPresented }
}

export function PrototypeFrameLayer({ layer, retained = false, hidden = false, onPresentation }: {
  layer: PrototypeVisualLayer
  retained?: boolean
  hidden?: boolean
  onPresentation?: (frame: PresentedFrame | null) => void
}) {
  return <div
    data-testid={retained ? 'prototype-retained-frame' : 'prototype-frame-surface'}
    data-prototype-frame={layer.key}
    aria-hidden={retained ? 'true' : undefined}
    style={{
      position: 'absolute',
      left: layer.left,
      top: layer.top,
      width: layer.width,
      height: layer.height,
      borderRadius: layer.radii,
      overflow: 'hidden',
      pointerEvents: 'none',
      transform: `translate(${layer.transform})`,
      transformOrigin: layer.transformOrigin,
      opacity: layer.opacity,
      visibility: hidden ? 'hidden' : 'visible',
      zIndex: retained ? 3 : undefined,
    }}
  >
    <StillFrame
      document={layer.document}
      pageId={layer.pageId}
      width={layer.width}
      height={layer.height}
      x={layer.x}
      y={layer.y}
      zoom={layer.zoom}
      animation={layer.animation ?? undefined}
      onPresentation={onPresentation}
    />
  </div>
}

export const StillFrame = memo(function StillFrame({ document, pageId, width, height, x, y, zoom, animation, transparent, onPresentation }: {
  document: DesignDocument
  pageId: string
  width: number
  height: number
  x: number
  y: number
  zoom: number
  animation?: AnimationSample | null
  transparent?: boolean
  onPresentation?: (frame: PresentedFrame | null) => void
}) {
  return <KernelSurface document={document} pageId={pageId} width={width} height={height} view={{ x, y, zoom }} grid={false} suppressLoadingPlaceholder animation={animation ?? undefined} transparent={transparent} gpuFallbackOnBusy onPresentation={onPresentation} />
})

const EMPTY_TEXT_LINK_IDS: ReadonlySet<string> = new Set()

export function PrototypeTextLinkHotspots({
  doc,
  entries,
  entryTable,
  descendants,
  excludeFixedIds = EMPTY_TEXT_LINK_IDS,
  excludeStickyIds = EMPTY_TEXT_LINK_IDS,
  frame,
  zoom,
  disabled,
  fallbackLabel,
  keyPrefix,
  dx,
  dy,
  pointerEvents,
  stickyNodeId,
  stickyPinned,
  clipForEntry,
  hotspotEvents,
  onOpenLink,
}: {
  doc: DesignDocument
  entries: readonly SceneEntry[]
  entryTable: ReadonlyMap<string, SceneEntry>
  descendants: ReadonlySet<string>
  excludeFixedIds?: ReadonlySet<string>
  excludeStickyIds?: ReadonlySet<string>
  frame: Bounds
  zoom: number
  disabled: boolean
  fallbackLabel: string
  keyPrefix: string
  dx?: number
  dy?: number
  pointerEvents?: CSSProperties['pointerEvents']
  stickyNodeId?: string
  stickyPinned?: boolean
  clipForEntry?: (entry: SceneEntry, localSize?: { width: number; height: number }) => string | undefined
  hotspotEvents?: (id: string) => DOMAttributes<HTMLButtonElement>
  onOpenLink: (url: string) => void
}) {
  const links = collectTextLinkHotspots(
    doc,
    entries,
    descendants,
    excludeFixedIds,
    excludeStickyIds,
    id => interceptsTextLink(effectivePrototypeInteractions(doc, id)),
    normalizeSafePrototypeUrl,
  )
  return <>{links.map((link, index) => {
    const entry = entryTable.get(link.id)
    const node = doc.nodes[link.id]
    if (!entry || !node) return null
    const hover = hotspotEvents?.(link.id)
    const target = prototypeTextLinkTarget(node, entry, link)
    const clipPath = clipForEntry?.(target.entry, target.localSize)
    return <button
      type="button"
      key={`${keyPrefix}-${link.key ?? `${link.id}-${index}`}`}
      data-sticky-node={stickyNodeId}
      data-sticky-pinned={stickyPinned === undefined ? undefined : (stickyPinned ? 'true' : 'false')}
      aria-label={`${link.name || fallbackLabel}: ${link.url}`}
      title={link.url}
      className="prototype-hotspot prototype-text-link-hotspot"
      data-testid="prototype-text-link-hotspot"
      data-link-url={link.url}
      data-prototype-owner={link.id}
      onPointerEnter={hover?.onPointerEnter}
      onPointerLeave={hover?.onPointerLeave}
      disabled={disabled}
      style={{ ...prototypeHotspotStyle(target.node, target.entry, frame, zoom, { dx, dy, pointerEvents, clipPath }), cursor: 'pointer' }}
      onClick={event => {
        event.stopPropagation()
        onOpenLink(link.url)
      }}
    />
  })}</>
}
