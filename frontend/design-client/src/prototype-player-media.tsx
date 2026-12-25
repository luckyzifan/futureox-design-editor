import { rasterUri } from './raster-assets'
import type { SceneEntry } from './geometry'
import type { Bounds, DesignDocument, DesignNode, Paint } from './model'
import type { PrototypeMediaRuntime } from './prototype'
import { computeEffectiveLayerOpacity, computeVideoLocalClipPath, PrototypeVideoLayer } from './PrototypeVideoLayer'

export function findPrototypeGifFill(node: DesignNode | undefined): Paint | undefined {
  return node?.fills.find(fill =>
    fill.visible && !fill.video && typeof fill.image === 'string' && fill.image.startsWith('data:image/gif;base64,'))
}

export function findPrototypeVideoFill(node: DesignNode | undefined): Paint | undefined {
  return node?.fills.find(fill => fill.visible && typeof fill.video === 'string' && fill.video.length > 0)
}

export function PrototypeVideoFromFill({ document, entry, node, frame, zoom, dx = 0, dy = 0, opacityRoot, table, nestedRanges, runtime, onRuntimeSync }: {
  document: DesignDocument
  entry: SceneEntry
  node: DesignNode
  frame: Pick<Bounds, 'x' | 'y'>
  zoom: number
  dx?: number
  dy?: number
  opacityRoot: string
  table: ReadonlyMap<string, SceneEntry>
  nestedRanges?: ReadonlyMap<string, unknown>
  runtime?: PrototypeMediaRuntime
  onRuntimeSync?: (nodeId: string, update: { currentTime: number; playing?: boolean; ended?: boolean }) => void
}) {
  const fill = findPrototypeVideoFill(node)
  if (!fill?.video) return null
  const m = entry.matrix
  return (
    <PrototypeVideoLayer
      nodeId={entry.id}
      src={fill.video}
      poster={fill.image}
      fit={fill.fit}
      width={Math.max(1, node.width)}
      height={Math.max(1, node.height)}
      transform={`matrix(${m[0] * zoom},${m[1] * zoom},${m[2] * zoom},${m[3] * zoom},${(m[4] - frame.x + dx) * zoom},${(m[5] - frame.y + dy) * zoom})`}
      opacity={computeEffectiveLayerOpacity(document, entry, opacityRoot, fill.opacity)}
      clipPath={computeVideoLocalClipPath(document, table, entry, opacityRoot, nestedRanges)}
      radii={node.radii}
      runtime={runtime}
      onRuntimeSync={onRuntimeSync}
      settings={fill.videoSettings}
    />
  )
}

/** Animated GIF fills stay DOM images above the kernel surface on every
 * main, sticky, fixed and overlay layer. */
export function PrototypeGifLayer({ document, nodeId, fill, left, top, width, height, zoom, radii }: {
  document: DesignDocument
  nodeId: string
  fill: Paint
  left: number
  top: number
  width: number
  height: number
  zoom: number
  radii: readonly [number, number, number, number]
}) {
  if (!fill.image) return null
  const objectFit = fill.fit === 'contain' ? 'contain' : fill.fit === 'stretch' ? 'fill' : 'cover'
  return (
    <img
      data-testid={`prototype-gif-${nodeId}`}
      src={rasterUri(document, fill.image)}
      alt=""
      aria-hidden="true"
      style={{
        position: 'absolute',
        left,
        top,
        width,
        height,
        objectFit,
        borderRadius: `${radii[0] * zoom}px ${radii[1] * zoom}px ${radii[2] * zoom}px ${radii[3] * zoom}px`,
        pointerEvents: 'none',
        zIndex: 1,
      }}
    />
  )
}
