import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bounds, DesignDocument } from './model'
import { useProfessionalDialogText } from './professional-dialog-messages'
import {
  getSharedOverlayClient,
  invalidateSharedOverlayClient,
  retainSharedOverlayClient,
} from './transparent-overlay-client'

type RenderRequest = {
  doc: DesignDocument
  pageId: string
  id: string
  box: Bounds
  zoom: number
}

/** The live editor surface composites against an opaque page. For overlays
 * with transparent regions use the existing transparent frame export in the
 * kernel, so the underlying screen shows through holes and rounded corners.
 * Reuse one warm shared worker across overlay mounts/swaps and coalesce to the
 * latest request so enter animations never starve behind a cold worker boot. */
export function TransparentOverlay({ doc, pageId, id, box, zoom, onReadyStateChange }: {
  doc: DesignDocument
  pageId: string
  id: string
  box: Bounds
  zoom: number
  onReadyStateChange?: (ready: boolean) => void
}) {
  const [rendered, setRendered] = useState<{ id: string; url: string } | null>(null)
  const [error, setError] = useState('')
  const { tr } = useProfessionalDialogText()
  const mountedRef = useRef(true)
  const latestRef = useRef<RenderRequest | null>(null)
  const generationRef = useRef(0)
  const runningRef = useRef(false)
  const urlRef = useRef<string | undefined>(undefined)
  const readyCallbackRef = useRef(onReadyStateChange)
  readyCallbackRef.current = onReadyStateChange

  const image = rendered && rendered.id === id ? rendered.url : undefined
  const ready = !!error || !!image

  useLayoutEffect(() => {
    readyCallbackRef.current?.(ready)
  }, [ready, id])

  const pump = async () => {
    if (runningRef.current) return
    runningRef.current = true
    try {
      while (mountedRef.current && latestRef.current) {
        const request = latestRef.current
        latestRef.current = null
        const generation = generationRef.current
        const client = getSharedOverlayClient()
        const safeDpr = typeof devicePixelRatio === 'number' && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
        const safeZoom = Number.isFinite(request.zoom) && request.zoom > 0 ? request.zoom : 1
        const safeBox: Bounds = {
          x: Number.isFinite(request.box.x) ? request.box.x : 0,
          y: Number.isFinite(request.box.y) ? request.box.y : 0,
          width: Number.isFinite(request.box.width) && request.box.width > 0 ? request.box.width : 1,
          height: Number.isFinite(request.box.height) && request.box.height > 0 ? request.box.height : 1,
        }
        const maxScale = 4096 / Math.max(1, safeBox.width, safeBox.height)
        const rawScale = Math.min(safeZoom * safeDpr, maxScale)
        const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : Math.min(1, maxScale)
        const width = Math.max(1, Math.ceil(safeBox.width * scale))
        const height = Math.max(1, Math.ceil(safeBox.height * scale))
        const colorOutput = request.doc.colorManagement
          ? { space: request.doc.colorManagement.documentSpace === 'display-p3' ? 'display-p3' as const : 'srgb' as const, toneMap: 'clip' as const }
          : undefined
        try {
          const { bytes } = await client.render(request.doc, {
            pageId: request.pageId,
            width,
            height,
            view: { x: -safeBox.x * scale, y: -safeBox.y * scale, zoom: scale },
            transparent: true,
            grid: false,
            exportRegion: { bounds: safeBox, scale, nodeIds: [request.id] },
            rasterProfile: request.doc.rasterProfile,
            ...(colorOutput ? { colorOutput } : {}),
          }, true)
          if (!mountedRef.current || generation !== generationRef.current) continue
          const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'image/png' }))
          if (urlRef.current) URL.revokeObjectURL(urlRef.current)
          urlRef.current = url
          setRendered({ id: request.id, url })
          setError('')
        } catch (reason) {
          if (client.fatalError || String(reason).includes('渲染器已关闭')) {
            invalidateSharedOverlayClient(client)
          }
          if (mountedRef.current && generation === generationRef.current) {
            if (urlRef.current) URL.revokeObjectURL(urlRef.current)
            urlRef.current = undefined
            setRendered(null)
            setError('无法渲染透明覆盖层，请重试。')
          }
        }
      }
    } finally {
      runningRef.current = false
    }
  }

  useEffect(() => {
    mountedRef.current = true
    generationRef.current += 1
    setError('')
    latestRef.current = { doc, pageId, id, box, zoom }
    void pump()
  }, [doc, pageId, id, box.x, box.y, box.width, box.height, zoom])

  useEffect(() => {
    mountedRef.current = true
    const release = retainSharedOverlayClient()
    return () => {
      mountedRef.current = false
      generationRef.current += 1
      latestRef.current = null
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
      urlRef.current = undefined
      release()
    }
  }, [])

  return error ? <span role="alert">{tr(error)}</span> : image ?
    <img alt="" draggable={false} src={image} style={{ width: '100%', height: '100%' }} /> : null
}
