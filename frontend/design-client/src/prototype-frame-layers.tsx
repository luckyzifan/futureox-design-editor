import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AnimationSample } from './animation'
import { KernelSurface, type PresentedFrame } from './kernel/Surface'
import type { DesignDocument } from './model'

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
