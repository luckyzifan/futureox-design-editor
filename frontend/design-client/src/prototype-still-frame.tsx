import { memo } from 'react'
import { KernelSurface } from './kernel/Surface'
import type { AnimationSample } from './animation'
import type { DesignDocument } from './model'

export const StillFrame = memo(function StillFrame({ document, pageId, width, height, x, y, zoom, animation, transparent }: {
  document: DesignDocument
  pageId: string
  width: number
  height: number
  x: number
  y: number
  zoom: number
  animation?: AnimationSample | null
  transparent?: boolean
}) {
  return <KernelSurface document={document} pageId={pageId} width={width} height={height} view={{ x, y, zoom }} grid={false} suppressLoadingPlaceholder animation={animation ?? undefined} transparent={transparent} gpuFallbackOnBusy />
})
