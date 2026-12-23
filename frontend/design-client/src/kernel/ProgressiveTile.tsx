import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SurfaceProps } from './Surface'
import { renderExecutionPolicy } from './client'
import { rgba8ImageData } from './rgba8-image-data'
import type { ColorPresenter } from './color-presenter'
import { FloatDisplayError } from './float-canvas-configuration'
import { type InterfaceLocale } from '../interface-preference'
import { type DisplayFrame, type PaintedTile } from './resident-frame-history'
type DisplayOwner = {
  acquire: (canvas: HTMLCanvasElement) => Promise<ColorPresenter>
  dispose: () => void
}
export function displayOwner(): DisplayOwner {
  let root: Promise<ColorPresenter> | undefined,
    disposed = false
  return {
    async acquire(canvas) {
      if (disposed) throw new Error('Display closed')
      root ??= import('./color-presenter').then(async ({ ColorPresenter }) => {
        const presenter = await ColorPresenter.create(
          document.createElement('canvas'),
          renderExecutionPolicy.hdrCompositing,
          renderExecutionPolicy.gpuAdapterPreference,
        )
        if (disposed) {
          presenter.dispose()
          throw new Error('Display closed')
        }
        return presenter
      })
      const pending = root
      try {
        return (await pending).fork(canvas)
      } catch (error) {
        // A rejected creation or lost shared device must not poison every
        // later request. Published forks keep their own reference while this
        // owner's failed root is retired; the current request still fails.
        if (root === pending) root = undefined
        void pending.then((presenter) => presenter.dispose(), () => {})
        throw error
      }
    },
    dispose() {
      disposed = true
      void root?.then(
        (p) => p.dispose(),
        () => {},
      )
    },
  }
}
export const Tile = memo(function Tile({
  tile,
  color,
  owner,
  onReady,
  onGone,
  onError,
  onDisplayFailure,
  frame,
  active,
  layer,
  placement,
  underlay,
  publishLod,
  locale,
}: {
  locale: InterfaceLocale
  tile: PaintedTile
  color: SurfaceProps['document']['colorManagement']
  owner: DisplayOwner
  onReady: (id: string, serial: number, managed: boolean) => void
  onGone: (id: string, serial: number) => void
  onError: (id: string, serial: number, message: string) => void
  onDisplayFailure: (error: FloatDisplayError) => void
  frame: DisplayFrame | null
  active: boolean
  /** Completed-frame base, coarse fill, and current precision respectively. */
  layer?: number
  /** Temporary CSS geometry for completed or refining pixels, computed from
   * the live camera independently of the last committed exact frame. */
  placement?: { left: number; top: number; width: number; height: number }
  /** Per-tile coarse underlay (blitFromSourceTexture equivalent): the exact
   * tile shows its covering coarse bitmap until its own bytes land. */
  underlay?: { canvas: HTMLCanvasElement; sx: number; sy: number; sw: number; sh: number }
  /** The owner copies this producer canvas synchronously into an immutable
   * revision-scoped snapshot before the tile can unmount. */
  publishLod?: (revision: number, key: string, canvas: HTMLCanvasElement) => void
}) {
  const sdr = useRef<HTMLCanvasElement>(null),
    under = useRef<HTMLCanvasElement>(null),
    hdr = useRef<HTMLCanvasElement>(null)
  // Mipmap exact tiles carry pixels at their bucket scale, which can sit above
  // the committed frame's camera: committed placement maps tile device pixels
  // into the frame's CSS space by that ratio (identity when they match).
  const frameRatio = frame ? (frame.view.zoom * frame.dpr) / tile.zoom : 1
  const [ready, setReady] = useState<'sdr' | 'hdr' | null>(null)
  useLayoutEffect(() => {
    if (!underlay) return
    const canvas = under.current
    if (!canvas) return
    if (canvas.width !== tile.width) canvas.width = tile.width
    if (canvas.height !== tile.height) canvas.height = tile.height
    // The underlay only ever carries SDR byte frames (encoded sRGB primaries),
    // so it stays tagged `srgb`. The float presentation surface is the only one
    // that encodes into the host's wide-gamut space.
    const context = canvas.getContext('2d', { alpha: true, colorSpace: 'srgb' })
    if (!context) return
    context.imageSmoothingEnabled = false
    context.drawImage(
      underlay.canvas,
      underlay.sx, underlay.sy, underlay.sw, underlay.sh,
      0, 0, tile.width, tile.height,
    )
  }, [underlay, tile.width, tile.height])
  useEffect(() => {
    let alive = true,
      presenter: ColorPresenter | undefined
    const releasePresenter = () => {
      presenter?.dispose()
      presenter = undefined
    }
    void (async () => {
      try {
        let managed = false
        if (color) {
          if (!tile.linear) throw new Error('缺少浮点瓦片数据')
          presenter = await owner.acquire(hdr.current!)
          if (!alive) return
          await presenter.present(tile.linear, tile.width, tile.height, color)
          managed = true
        }
        if (!alive) return
        if (!managed) {
          const canvas = sdr.current!
          if (canvas.width !== tile.width) canvas.width = tile.width
          if (canvas.height !== tile.height) canvas.height = tile.height
          // SDR byte frame only: the worker emits sRGB-encoded bytes unless the
          // float/HDR presentation path produced this tile, in which case the
          // ColorPresenter (above) owns the presentation-space canvas instead.
          const context = canvas.getContext('2d', { alpha: true, colorSpace: 'srgb' })
          if (!context) throw new Error('无法创建瓦片表面')
          // Worker-decoded bitmaps keep the main thread to a GPU blit; the
          // byte fallback covers workers without ImageBitmap decoding.
          if (tile.bitmap) context.drawImage(tile.bitmap, 0, 0)
          else
            context.putImageData(rgba8ImageData(tile.bytes, tile.width, tile.height), 0, 0)
        }
        if (alive) {
          if (tile.lod === true && !managed && publishLod)
            publishLod(tile.revision, tile.key, sdr.current!)
          setReady(managed ? 'hdr' : 'sdr')
          onReady(tile.key, tile.serial, managed)
        }
      } catch (error) {
        releasePresenter()
        if (alive) {
          if (color && error instanceof FloatDisplayError) onDisplayFailure(error)
          else onError(tile.key, tile.serial, color ? '精确浮点瓦片绘制失败' : String(error))
        }
      } finally {
        if (!alive) releasePresenter()
      }
    })()
    return () => {
      alive = false
      onGone(tile.key, tile.serial)
      releasePresenter()
    }
  }, [tile, color, owner, onReady, onGone, onError, onDisplayFailure, publishLod])
  const displayed = color ? 'hdr' : 'sdr'
  return (
    <>
      {underlay && (
        <canvas
          ref={under}
          className="kernel-tile kernel-tile-underlay"
          aria-hidden={ready !== null}
          data-tile-underlay={tile.key}
          style={{
            position: 'absolute',
            ...(placement ?? {
              // Completed exact placement. Pending camera reprojection uses
              // the explicit preview placement without changing raster input.
              left: frame ? ((tile.x - (tile.phaseX || 0)) * frameRatio + frame.view.x * frame.dpr) / frame.dpr : 0,
              top: frame ? ((tile.y - (tile.phaseY || 0)) * frameRatio + frame.view.y * frame.dpr) / frame.dpr : 0,
              width: frame ? (tile.width * frameRatio) / frame.dpr : 0,
              height: frame ? (tile.height * frameRatio) / frame.dpr : 0,
            }),
            zIndex: (layer ?? 1) - 0.5,
            pointerEvents: 'none',
            visibility: active && ready === null ? 'visible' : 'hidden',
          }}
        />
      )}
      <canvas
        key={displayed}
        ref={displayed === 'hdr' ? hdr : sdr}
        className="kernel-tile"
        aria-hidden={ready !== displayed}
        aria-label={displayed === 'hdr'
          ? (locale === 'en' ? 'Wide-gamut HDR tile' : '广色域 HDR 显示瓦片')
          : (locale === 'en' ? 'Vector renderer tile' : '自研矢量渲染瓦片')}
        data-tile-key={tile.key}
        data-tile-revision={tile.revision}
        data-tile-serial={tile.serial}
        data-tile-zoom={tile.zoom}
        data-tile-x={tile.x}
        data-tile-y={tile.y}
        data-tile-phase-x={tile.phaseX || 0}
        data-tile-phase-y={tile.phaseY || 0}
        data-renderer={tile.backend}
        data-hybrid-effects={tile.hybridEffects || 0}
        data-tile-ms={(tile.milliseconds || 0).toFixed(2)}
        data-tile-compile-ms={tile.compileMs?.toFixed(2)}
        data-tile-graph-ms={tile.graphMs?.toFixed(2)}
        data-tile-finish-ms={tile.finishMs?.toFixed(2)}
        data-tile-checkpoint-ms={tile.checkpointMs?.toFixed(2)}
        data-lod={tile.lod ? 'coarse' : 'exact'}
        data-frame-visible={String(active && ready === displayed)}
        style={{
          position: 'absolute',
          // Explicit placement can temporarily rescale completed pixels.
          // Final exact tiles retain the renderer's original camera input.
          ...(placement ?? {
            left: frame ? ((tile.x - (tile.phaseX || 0)) * frameRatio + frame.view.x * frame.dpr) / frame.dpr : 0,
            top: frame ? ((tile.y - (tile.phaseY || 0)) * frameRatio + frame.view.y * frame.dpr) / frame.dpr : 0,
            width: frame ? (tile.width * frameRatio) / frame.dpr : 0,
            height: frame ? (tile.height * frameRatio) / frame.dpr : 0,
          }),
          zIndex: layer ?? (tile.lod ? 0 : 1),
          pointerEvents: 'none',
          visibility: active && ready === displayed ? 'visible' : 'hidden',
        }}
      />
    </>
  )
}, (prev, next) => {
  // Value comparison: tile objects are stable residents (mutated only to drop
  // their CPU payload); placement/underlay are rebuilt per render, so their
  // geometry fields and source identity are compared instead of identity.
  if (
    prev.locale !== next.locale || prev.tile !== next.tile || prev.color !== next.color || prev.owner !== next.owner ||
    prev.onReady !== next.onReady || prev.onGone !== next.onGone ||
    prev.onError !== next.onError || prev.onDisplayFailure !== next.onDisplayFailure || prev.publishLod !== next.publishLod ||
    prev.active !== next.active || prev.layer !== next.layer
  )
    return false
  const f = prev.frame, g = next.frame
  const frameEqual =
    (f === g) || (!!f && !!g && f.view.x === g.view.x && f.view.y === g.view.y &&
      f.view.zoom === g.view.zoom && f.dpr === g.dpr &&
      f.ids.has(next.tile.key) === g.ids.has(next.tile.key))
  if (!frameEqual) return false
  const p = prev.placement, q = next.placement
  const placementEqual = (p === q) || (!!p && !!q && p.left === q.left && p.top === q.top &&
    p.width === q.width && p.height === q.height)
  if (!placementEqual) return false
  const u = prev.underlay, v = next.underlay
  return (u === v) || (!!u && !!v && u.canvas === v.canvas && u.sx === v.sx && u.sy === v.sy &&
    u.sw === v.sw && u.sh === v.sh)
})
