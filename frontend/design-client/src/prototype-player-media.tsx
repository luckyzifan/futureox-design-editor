import { embeddedRasterUri, isRasterReference } from './raster-assets'
import type { SceneEntry } from './geometry'
import type { Bounds, DesignDocument, DesignNode, Paint } from './model'
import type { PrototypeMediaRuntime } from './prototype'
import { computeEffectiveLayerOpacity, computeVideoLocalClipPath, PrototypeVideoLayer, resolveVideoPosterUri } from './PrototypeVideoLayer'

const GIF_DATA_URI_PREFIX = /^data:image\/gif(?:\s*;\s*[^,;]+)*\s*;\s*base64,/i

export function resolvePrototypeGifUri(
  doc: Pick<DesignDocument, 'designSystem'> | undefined,
  image: string | undefined,
): string | undefined {
  if (typeof image !== 'string' || !image) return undefined
  if (GIF_DATA_URI_PREFIX.test(image)) return image
  if (!doc) return undefined
  const resolved = embeddedRasterUri(doc, image)
  if (resolved && GIF_DATA_URI_PREFIX.test(resolved)) return resolved
  if (isRasterReference(image)) {
    const table = doc.designSystem?.rasterAssets
    const raw = table && Object.hasOwn(table, image) ? table[image] : undefined
    if (typeof raw === 'string' && GIF_DATA_URI_PREFIX.test(raw)) return raw
  }
  return undefined
}

export function findPrototypeGifFill(
  node: DesignNode | undefined,
  doc?: Pick<DesignDocument, 'designSystem'>,
): Paint | undefined {
  const fills = node?.fills
  if (!fills?.length) return undefined
  for (let i = fills.length - 1; i >= 0; i -= 1) {
    const fill = fills[i]
    if (fill.visible && !fill.video && resolvePrototypeGifUri(doc, fill.image) !== undefined) return fill
  }
  return undefined
}

export function findPrototypeVideoFill(node: DesignNode | undefined): Paint | undefined {
  const fills = node?.fills
  if (!fills?.length) return undefined
  for (let i = fills.length - 1; i >= 0; i -= 1) {
    const fill = fills[i]
    if (fill.visible && typeof fill.video === 'string' && fill.video.length > 0) return fill
  }
  return undefined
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
  onRuntimeSync?: (nodeId: string, update: { currentTime: number; playing?: boolean; muted?: boolean; ended?: boolean }) => void
}) {
  const fill = findPrototypeVideoFill(node)
  if (!fill?.video) return null
  const m = entry.matrix
  return (
    <PrototypeVideoLayer
      document={document}
      nodeId={entry.id}
      src={fill.video}
      poster={resolveVideoPosterUri(document, fill.image)}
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
 * main, sticky, fixed and overlay layer, preserving transform, opacity and clip. */
export function PrototypeGifFromFill({ document, entry, node, frame, zoom, dx = 0, dy = 0, opacityRoot, table, nestedRanges }: {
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
}) {
  const fill = findPrototypeGifFill(node, document)
  if (!fill) return null
  const m = entry.matrix
  return (
    <PrototypeGifLayer
      document={document}
      nodeId={entry.id}
      fill={fill}
      left={0}
      top={0}
      width={Math.max(1, node.width)}
      height={Math.max(1, node.height)}
      zoom={zoom}
      transform={`matrix(${m[0] * zoom},${m[1] * zoom},${m[2] * zoom},${m[3] * zoom},${(m[4] - frame.x + dx) * zoom},${(m[5] - frame.y + dy) * zoom})`}
      opacity={computeEffectiveLayerOpacity(document, entry, opacityRoot, fill.opacity)}
      clipPath={computeVideoLocalClipPath(document, table, entry, opacityRoot, nestedRanges)}
      radii={node.radii}
    />
  )
}

export function PrototypeGifLayer({ document, nodeId, fill, left, top, width, height, zoom, transform, opacity = 1, clipPath, radii }: {
  document: DesignDocument
  nodeId: string
  fill: Paint
  left: number
  top: number
  width: number
  height: number
  zoom: number
  transform?: string
  opacity?: number
  clipPath?: string
  radii: readonly [number, number, number, number]
}) {
  const src = resolvePrototypeGifUri(document, fill.image)
  if (!src) return null
  const objectFit = fill.fit === 'contain' ? 'contain' : fill.fit === 'stretch' ? 'fill' : 'cover'
  const radiusScale = transform ? 1 : zoom
  return (
    <img
      data-testid={`prototype-gif-${nodeId}`}
      src={src}
      alt=""
      aria-hidden="true"
      style={{
        position: 'absolute',
        left,
        top,
        width,
        height,
        ...(transform ? { transformOrigin: '0 0', transform } : {}),
        opacity,
        clipPath,
        objectFit,
        borderRadius: `${radii[0] * radiusScale}px ${radii[1] * radiusScale}px ${radii[2] * radiusScale}px ${radii[3] * radiusScale}px`,
        pointerEvents: 'none',
        zIndex: 1,
      }}
    />
  )
}
