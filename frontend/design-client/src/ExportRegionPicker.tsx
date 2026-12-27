import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { screenToWorld, type CanvasCamera } from './canvas-camera'
import { useInterfacePreferences } from './interface-preference'
import { isCompositionKey, useModalOwnership, wrapModalTabFocus } from './modal-keyboard'
import type { Bounds, Point } from './model'
import type { Editor } from './engine'

type Drag = { pointerId: number; camera: CanvasCamera; start: Point; last: Point }

export function ExportRegionPicker({ editor, canvas, english, onPick, onCancel }: {
  editor: Editor
  canvas: HTMLElement
  english: boolean
  onPick: (box: Bounds) => void
  onCancel: () => void
}) {
  const { uiMode } = useInterfacePreferences()
  const overlay = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  const [rect, setRect] = useState<Bounds>()
  const [liveRegion, setLiveRegion] = useState<Bounds>()
  useModalOwnership(overlay, overlay)
  const cancelDrag = useCallback((pointerId?: number) => {
    const current = drag.current
    if (!current || (pointerId !== undefined && current.pointerId !== pointerId)) return
    drag.current = null
    const root = overlay.current
    if (root?.hasPointerCapture?.(current.pointerId)) {
      root.releasePointerCapture?.(current.pointerId)
    }
    setRect(undefined)
    setLiveRegion(undefined)
  }, [])
  useEffect(() => {
    const startPage = editor.state.page
    const startSession = editor.sessionGeneration
    let cancelled = false
    return editor.subscribe(() => {
      if (cancelled) return
      if (editor.state.page !== startPage || editor.sessionGeneration !== startSession) {
        cancelled = true
        cancelDrag()
        onCancelRef.current()
      }
    })
  }, [editor, cancelDrag])
  useEffect(() => {
    const onBlur = () => cancelDrag()
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('blur', onBlur)
      drag.current = null
    }
  }, [cancelDrag])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || isCompositionKey(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (drag.current) {
        cancelDrag()
        return
      }
      onCancelRef.current()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [cancelDrag])
  function point(event: React.PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: Math.max(0, Math.min(box.width, event.clientX - box.left)), y: Math.max(0, Math.min(box.height, event.clientY - box.top)) }
  }
  function bounds(a: Point,b: Point) {
    return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)}
  }
  function worldRegion(camera: CanvasCamera, a: Point, b: Point) {
    const pixelPoint = (p: Point) => {
      const v = screenToWorld(camera, p)
      return { x: Math.round(v.x), y: Math.round(v.y) }
    }
    return bounds(pixelPoint(a), pixelPoint(b))
  }
  const sizeLabel = liveRegion && (liveRegion.width > 0 || liveRegion.height > 0)
    ? `${liveRegion.width} × ${liveRegion.height} px`
    : ''
  return createPortal(<div ref={overlay} tabIndex={-1} role="dialog" aria-modal="true" aria-label={english?'Draw export region':'框选导出区域'} className="export-region-picker" data-ui-mode={uiMode}
    onKeyDown={event => {
      if (event.key === 'Tab') {
        event.stopPropagation()
        wrapModalTabFocus(event.nativeEvent, overlay.current)
      }
    }}
    onWheel={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}
    onPointerDown={event=>{
      event.stopPropagation()
      if(!event.isPrimary || event.button!==0 || drag.current)return
      event.preventDefault()
      const start=point(event)
      const camera={...editor.flushPendingView()}
      drag.current={pointerId:event.pointerId,camera,start,last:start}
      event.currentTarget.setPointerCapture?.(event.pointerId)
      setRect(bounds(start,start))
      setLiveRegion(worldRegion(camera,start,start))
    }}
    onPointerMove={event=>{
      event.stopPropagation()
      const current=drag.current
      if(!current || current.pointerId!==event.pointerId)return
      current.last=point(event)
      setRect(bounds(current.start,current.last))
      setLiveRegion(worldRegion(current.camera,current.start,current.last))
    }}
    onPointerCancel={event=>{event.stopPropagation();cancelDrag(event.pointerId)}}
    onLostPointerCapture={event=>{event.stopPropagation();cancelDrag(event.pointerId)}}
    onPointerUp={event=>{
      event.stopPropagation()
      const current=drag.current
      if(!current || current.pointerId!==event.pointerId)return
      drag.current=null
      if(event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId)
      const end=point(event)
      if(Math.abs(end.x-current.start.x)<2 || Math.abs(end.y-current.start.y)<2){setRect(undefined);setLiveRegion(undefined);return}
      const region=worldRegion(current.camera,current.start,end)
      if(region.width && region.height)onPick(region)
      else { setRect(undefined); setLiveRegion(undefined) }
    }}>
    <div className="export-region-prompt" onPointerDown={e=>e.stopPropagation()} onPointerUp={e=>e.stopPropagation()}>
      <span>{sizeLabel ? (english ? `Export area: ${sizeLabel}` : `导出区域：${sizeLabel}`) : (uiMode === 'sketch' ? (english ? 'Drag to choose slice export area' : '拖动框选切片导出区域') : (english ? 'Drag to choose the export area' : '拖动框选要导出的区域'))}</span>
      <button type="button" onClick={onCancel}>{english?'Cancel':'取消'}</button>
    </div>
    {rect&&<div className="export-region-outline" style={{left:rect.x,top:rect.y,width:rect.width,height:rect.height}}>
      {sizeLabel && <span className="export-region-size" data-testid="export-region-size">{sizeLabel}</span>}
    </div>}
  </div>,canvas)
}
