import { useEditorInteractionActive, useEditorReadOnly } from './editor-selectors'
import { createPortal } from 'react-dom'
import { isProtectedPage } from './fig-document'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { isEffectivelyLocked } from './layer-lock'
import { DraftSlider } from './NumericDraftControl'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  clearSelectionRgba,
  closeBitmapEdit,
  combineSelectionMasks,
  commitEditedBitmapToLayer,
  createRectSelectionMask,
  cropRgbaToSelection,
  decodeImageToRgba,
  encodeRgbaToPngDataUrl,
  fillSelectionRgba,
  invertSelectionMask,
  magicWandSelect,
  parseHexRgba,
  selectionMaskBounds,
  type PixelBuffer,
  type PixelRect,
  type SelectionCombineMode,
} from './bitmap-pixel-edit'
import { trimRgbaTransparency } from './png-rgba'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { ColorSwatchPicker } from './ColorInput'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { DesignNode } from './model'
import { useBodyOverlayPresence } from './workspace-body-state'

export type BitmapEditTool = 'marquee' | 'magic-wand'

type BitmapProps = {
  editor: Editor
  node: DesignNode
  paintId: string
  imageUri: string
  initialBuffer?: PixelBuffer
  onClose?: () => void
}

function blockedTarget(editor: Editor, nodeId: string) {
  const { doc, page, busy } = editor.state
  if (editor.readOnly || busy || editor.interactionActive || !doc.nodes[nodeId] || isProtectedPage(doc, page)) return true
  const parents = editor.parentMap(doc)
  return isEffectivelyLocked(doc, nodeId, parents) || isNodeOnProtectedPage(doc, nodeId, parents)
}

export function BitmapEditOverlay(props: BitmapProps) {
  const { editor, node } = props
  useEditorReadOnly(editor)
  useEditorInteractionActive(editor)
  const blocked = useSyncExternalStore(editor.subscribe, () => blockedTarget(editor, node.id))
  return blocked ? null : <BitmapEditor key={JSON.stringify([editor.sessionGeneration, editor.state.page, node.id, props.paintId])} {...props} />
}

type BitmapStep = {
  buffer: PixelBuffer
  crop: PixelRect | null
  mask: Uint8Array | null
  dirty: boolean
  bytes: number
}

function BitmapEditor({ editor, node, paintId, imageUri, initialBuffer, onClose }: BitmapProps) {
  const { locale } = useInterfacePreferences()
  useBodyOverlayPresence('bitmapEditOpen')
  const tx = (zh: string, en: string) => (locale === 'en' ? en : zh)

  const [buffer, setBuffer] = useState<PixelBuffer | null>(initialBuffer ?? null)
  const [originalSize, setOriginalSize] = useState<{ width: number; height: number } | null>(
    initialBuffer ? { width: initialBuffer.width, height: initialBuffer.height } : null,
  )
  const [cropAccum, setCropAccum] = useState<PixelRect | null>(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [tool, setTool] = useState<BitmapEditTool>('marquee')
  const [tolerance, setTolerance] = useState(32)
  const [contiguous, setContiguous] = useState(true)
  const [fillColor, setFillColor] = useState('#3b82f6')
  const [fillPickerCloseSignal, setFillPickerCloseSignal] = useState(0)
  const fillPickerOpenRef = useRef(false)
  const [mask, setMask] = useState<Uint8Array | null>(null)
  const maskRef = useRef<Uint8Array | null>(null)
  const [dragRect, setDragRect] = useState<PixelRect | null>(null)
  const dragRectRef = useRef<PixelRect | null>(null)
  const dragStart = useRef<{ x: number; y: number } | null>(null)
  const dragMode = useRef<SelectionCombineMode>('replace')
  const dragBaseMask = useRef<Uint8Array | null>(null)
  const [discardPrompt, setDiscardPrompt] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const undo = useRef<BitmapStep[]>([])
  const [canUndo, setCanUndo] = useState(false)
  const pointer = useRef<{id:number; tolerance:number} | null>(null)
  const escapeRef = useRef<() => void>(() => {})
  const stageCanvas = useRef<HTMLCanvasElement>(null)
  const overlayCanvas = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)
  useModalOwnership(overlayRef, doneRef)

  const dismiss = () => {
    closeBitmapEdit()
    onClose?.()
  }
  const setSelectionMask = (next: Uint8Array | null) => {
    maskRef.current = next
    setMask(next)
  }

  useEffect(() => {
    undo.current = []
    setCanUndo(false)
    setSaveFailed(false)
    setDiscardPrompt(false)
    if (initialBuffer) {
      setBuffer({ width: initialBuffer.width, height: initialBuffer.height, data: new Uint8ClampedArray(initialBuffer.data) })
      setOriginalSize({ width: initialBuffer.width, height: initialBuffer.height })
      setCropAccum(null)
      setSelectionMask(null)
      setDirty(false)
      setError('')
      return
    }
    let cancelled = false
    setError('')
    decodeImageToRgba(imageUri).then(
      decoded => {
        if (cancelled) return
        setBuffer(decoded)
        setOriginalSize({ width: decoded.width, height: decoded.height })
        setCropAccum(null)
        setSelectionMask(null)
        setDirty(false)
      },
      err => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      },
    )
    return () => { cancelled = true }
  }, [imageUri, initialBuffer])

  const selectionBox = useMemo(
    () => (buffer && mask ? selectionMaskBounds(mask, buffer.width, buffer.height) : null),
    [buffer, mask],
  )

  // Paint working pixel buffer to stage canvas
  useEffect(() => {
    const canvas = stageCanvas.current
    if (!canvas || !buffer) return
    canvas.width = buffer.width
    canvas.height = buffer.height
    const ctx = canvas.getContext('2d')
    if (!ctx || typeof ImageData === 'undefined') return
    const img = ctx.createImageData(buffer.width, buffer.height)
    img.data.set(buffer.data)
    ctx.putImageData(img, 0, 0)
  }, [buffer])

  // Paint translucent selection overlay on top of stage canvas
  useEffect(() => {
    const canvas = overlayCanvas.current
    if (!canvas || !buffer) return
    canvas.width = buffer.width
    canvas.height = buffer.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, buffer.width, buffer.height)
    if (mask && typeof ImageData !== 'undefined') {
      const overlay = ctx.createImageData(buffer.width, buffer.height)
      const out = overlay.data
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue
        const o = i * 4
        out[o] = 13
        out[o + 1] = 153
        out[o + 2] = 255
        out[o + 3] = 88
      }
      ctx.putImageData(overlay, 0, 0)
    }
    if (dragRect) {
      ctx.strokeStyle = '#0d99ff'
      ctx.lineWidth = Math.max(1, Math.min(buffer.width, buffer.height) / 160)
      ctx.setLineDash([4, 3])
      ctx.strokeRect(dragRect.x, dragRect.y, dragRect.width, dragRect.height)
    }
  }, [buffer, mask, dragRect])

  const releaseDrag = (cancel: boolean, id?: number) => {
    const owner = pointer.current
    if (!owner || (id !== undefined && owner.id !== id)) return
    pointer.current = null
    dragStart.current = null
    if (cancel) {
      setSelectionMask(dragBaseMask.current)
      setTolerance(owner.tolerance)
    }
    dragBaseMask.current = null
    dragRectRef.current = null
    setDragRect(null)
    const canvas = overlayCanvas.current
    if (canvas?.hasPointerCapture?.(owner.id)) canvas.releasePointerCapture(owner.id)
  }
  const cancelEdit = () => {
    if (pointer.current) { releaseDrag(true); return }
    if (dirty) setDiscardPrompt(true)
    else dismiss()
  }
  escapeRef.current = () => {
    if (fillPickerOpenRef.current || document.querySelector('.property-color-popover')) {
      fillPickerOpenRef.current = false
      setFillPickerCloseSignal(value => value + 1)
    } else if (discardPrompt) setDiscardPrompt(false)
    else cancelEdit()
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
          event.keyCode === 229 || event.repeat || overlayRef.current?.closest('[inert]')) return
      if ((event.target as Element | null)?.closest?.('.property-color-popover,input,select,textarea')) return
      event.preventDefault()
      event.stopPropagation()
      escapeRef.current()
    }
    const blur = () => releaseDrag(true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', blur)
    }
  }, [])

  // Pixel operations return fresh arrays. Retain only references to earlier
  // immutable buffers and bound total retained pixel and mask storage.
  const remember = (pixels: PixelBuffer) => {
    const bytes = pixels.data.byteLength + (mask?.byteLength ?? 0)
    const steps = undo.current
    const limit = 32 * 1024 * 1024
    let held = steps.reduce((sum, item) => sum + item.bytes, 0)
    while (steps.length && (steps.length >= 12 || held + bytes > limit)) {
      held -= steps[0].bytes
      steps.shift()
    }
    if (bytes <= limit) steps.push({buffer:pixels, mask, crop:cropAccum, dirty, bytes})
    setCanUndo(steps.length > 0)
    setSaveFailed(false)
  }
  const undoStep = () => {
    if (pointer.current) { releaseDrag(true); return }
    const previous = undo.current.pop()
    if (!previous) return
    setBuffer(previous.buffer)
    setSelectionMask(previous.mask)
    setCropAccum(previous.crop)
    setDirty(previous.dirty)
    setCanUndo(undo.current.length > 0)
    setSaveFailed(false)
  }

  const canvasPixelPoint = (event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null => {
    if (!buffer) return null
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const x = Math.max(0, Math.min(buffer.width - 1, Math.floor(((event.clientX - rect.left) / rect.width) * buffer.width)))
    const y = Math.max(0, Math.min(buffer.height - 1, Math.floor(((event.clientY - rect.top) / rect.height) * buffer.height)))
    return { x, y }
  }

  const selectionModeFor = (event: React.PointerEvent<HTMLCanvasElement>): SelectionCombineMode =>
    event.altKey ? 'subtract' : event.shiftKey ? 'add' : 'replace'

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointer.current || event.button !== 0 || event.isPrimary === false || !buffer || blockedTarget(editor, node.id)) return
    event.preventDefault()
    event.stopPropagation()
    const pt = canvasPixelPoint(event)
    if (!pt) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    pointer.current = {id:event.pointerId, tolerance}
    dragStart.current = pt
    const mode = selectionModeFor(event)
    dragMode.current = mode
    dragBaseMask.current = maskRef.current
    if (tool === 'magic-wand') {
      const wandMask = magicWandSelect(buffer.data, buffer.width, buffer.height, pt.x, pt.y, tolerance, contiguous)
      setSelectionMask(combineSelectionMasks(maskRef.current, wandMask, mode))
      dragRectRef.current = null
      setDragRect(null)
    } else {
      const nextRect = { x: pt.x, y: pt.y, width: 1, height: 1 }
      dragRectRef.current = nextRect
      setDragRect(nextRect)
    }
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStart.current || !buffer || pointer.current?.id !== event.pointerId) return
    event.stopPropagation()
    const pt = canvasPixelPoint(event)
    if (!pt) return
    if (tool === 'marquee') {
      const x = Math.min(dragStart.current.x, pt.x)
      const y = Math.min(dragStart.current.y, pt.y)
      const width = Math.max(1, Math.abs(pt.x - dragStart.current.x) + 1)
      const height = Math.max(1, Math.abs(pt.y - dragStart.current.y) + 1)
      const nextRect = { x, y, width, height }
      dragRectRef.current = nextRect
      setDragRect(nextRect)
    } else {
      const dist = Math.hypot(pt.x - dragStart.current.x, pt.y - dragStart.current.y)
      const dynamicTolerance = Math.max(0, Math.min(255, Math.round(dist * 2)))
      setTolerance(dynamicTolerance)
      const fresh = magicWandSelect(
        buffer.data,
        buffer.width,
        buffer.height,
        dragStart.current.x,
        dragStart.current.y,
        dynamicTolerance,
        contiguous,
      )
      setSelectionMask(combineSelectionMasks(dragBaseMask.current, fresh, dragMode.current))
    }
  }

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStart.current || !buffer || pointer.current?.id !== event.pointerId) return
    event.stopPropagation()
    if (tool === 'marquee') {
      const pt = canvasPixelPoint(event)
      const finalRect = pt
        ? {
            x: Math.min(dragStart.current.x, pt.x),
            y: Math.min(dragStart.current.y, pt.y),
            width: Math.max(1, Math.abs(pt.x - dragStart.current.x) + 1),
            height: Math.max(1, Math.abs(pt.y - dragStart.current.y) + 1),
          }
        : dragRectRef.current
      if (finalRect) {
        const fresh = createRectSelectionMask(buffer.width, buffer.height, finalRect)
        setSelectionMask(combineSelectionMasks(dragBaseMask.current, fresh, dragMode.current))
      }
      dragRectRef.current = null
      setDragRect(null)
    }
    releaseDrag(false,event.pointerId)
  }

  const handleInvert = () => {
    if (!buffer) return
    const base = maskRef.current ?? new Uint8Array(buffer.width * buffer.height)
    setSelectionMask(invertSelectionMask(base))
  }

  const handleFill = () => {
    if (!buffer || !mask || !selectionBox) return
    const nextData = fillSelectionRgba(buffer.data, mask, parseHexRgba(fillColor))
    remember(buffer)
    setBuffer({ ...buffer, data: nextData })
    setDirty(true)
  }

  const handleClear = () => {
    if (!buffer || !mask || !selectionBox) return
    const nextData = clearSelectionRgba(buffer.data, mask)
    remember(buffer)
    setBuffer({ ...buffer, data: nextData })
    setDirty(true)
  }

  const handleCrop = () => {
    if (!buffer || !mask) return
    const cropped = cropRgbaToSelection(buffer.data, buffer.width, buffer.height, mask)
    if (!cropped) return
    remember(buffer)
    const prevOffsetX = cropAccum?.x ?? 0
    const prevOffsetY = cropAccum?.y ?? 0
    setCropAccum({
      x: prevOffsetX + cropped.bounds.x,
      y: prevOffsetY + cropped.bounds.y,
      width: cropped.bounds.width,
      height: cropped.bounds.height,
    })
    setBuffer({ width: cropped.width, height: cropped.height, data: cropped.data })
    setSelectionMask(null)
    setDirty(true)
  }

  const handleDone = () => {
    if (blockedTarget(editor,node.id) || pointer.current) return
    if (buffer && dirty) {
      let finalBuffer: PixelBuffer = buffer
      let cropPayload =
        cropAccum && originalSize
          ? { sourceWidth: originalSize.width, sourceHeight: originalSize.height, rect: cropAccum }
          : undefined
      const pixels = new Uint8Array(buffer.data.buffer, buffer.data.byteOffset, buffer.data.byteLength)
      const trimmed = trimRgbaTransparency(buffer.width, buffer.height, pixels)
      if (trimmed.status === 'trimmed') {
        finalBuffer = { width: trimmed.width, height: trimmed.height, data: new Uint8ClampedArray(trimmed.rgba) }
        const originX = cropAccum?.x ?? 0
        const originY = cropAccum?.y ?? 0
        cropPayload = {
          sourceWidth: originalSize?.width ?? buffer.width,
          sourceHeight: originalSize?.height ?? buffer.height,
          rect: {
            x: originX + trimmed.x,
            y: originY + trimmed.y,
            width: trimmed.width,
            height: trimmed.height,
          },
        }
      }
      try {
        const pngUrl = encodeRgbaToPngDataUrl(finalBuffer.data, finalBuffer.width, finalBuffer.height)
        if (!commitEditedBitmapToLayer(editor, { nodeId: node.id, paintId }, pngUrl, cropPayload)) {
          setSaveFailed(true)
          return
        }
      } catch {
        setSaveFailed(true)
        return
      }
    }
    dismiss()
  }

  return createPortal(
    <div
      ref={overlayRef}
      className="bitmap-edit-overlay"
      data-testid="bitmap-edit-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={tx('位图编辑模式', 'Bitmap Edit Mode')}
      tabIndex={-1}
      onKeyDown={event => {
        const target = event.target as Element | null
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (target?.closest?.('.property-color-popover,input,select,textarea')) return
        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'z') {
          event.preventDefault()
          event.stopPropagation()
          if (!event.shiftKey && !event.repeat && !discardPrompt) undoStep()
          return
        }
        if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !target?.closest?.('button,a,[role="button"],[role="slider"]')) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat && !discardPrompt) handleDone()
          return
        }
        if (event.key !== 'Escape') modalKeyDown(event, cancelEdit)
      }}
      onPointerDown={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
    >
      <div className="bitmap-edit-toolbar">
        <strong className="bitmap-edit-title">{tx('编辑位图', 'Edit Bitmap')} · {node.name}</strong>
        <div role="group" aria-label={tx('像素选区工具', 'Pixel selection tools')} className="bitmap-edit-group">
          <button
            type="button"
            aria-pressed={tool === 'marquee'}
            onClick={() => setTool('marquee')}
          >
            {tx('矩形选框', 'Marquee')}
          </button>
          <button
            type="button"
            aria-pressed={tool === 'magic-wand'}
            onClick={() => setTool('magic-wand')}
          >
            {tx('魔棒', 'Magic Wand')}
          </button>
        </div>

        {tool === 'magic-wand' && (
          <div className="bitmap-edit-group">
            <label className="bitmap-edit-tolerance">
              <span>{tx('容差', 'Tolerance')}: {tolerance}</span>
              <DraftSlider
                label={tx('魔棒容差', 'Magic wand tolerance')}
                step={1}
                min={0}
                max={255}
                value={tolerance}
                onValue={value => setTolerance(Number(value))}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
              <input
                type="checkbox"
                checked={contiguous}
                onChange={e => setContiguous(e.target.checked)}
              />
              {tx('连续', 'Contiguous')}
            </label>
          </div>
        )}

        <div className="bitmap-edit-group">
          <button type="button" disabled={!buffer} onClick={handleInvert}>
            {tx('反向选区', 'Invert Selection')}
          </button>
          <ColorSwatchPicker
            label={tx('填充选区颜色', 'Fill selection color')}
            value={fillColor}
            onChange={setFillColor}
            closeSignal={fillPickerCloseSignal}
            onOpenChange={open => { fillPickerOpenRef.current = open }}
          />
          <button type="button" disabled={!selectionBox} onClick={handleFill}>
            {tx('填充选区', 'Fill Selection')}
          </button>
          <button type="button" disabled={!selectionBox} onClick={handleClear}>
            {tx('清除选区', 'Clear Selection')}
          </button>
          <button type="button" disabled={!selectionBox} onClick={handleCrop}>
            {tx('裁剪到选区', 'Crop to Selection')}
          </button>
        </div>

        <div className="bitmap-edit-group bitmap-edit-actions">
          <button type="button" disabled={!canUndo} onClick={undoStep}>{tx('撤销一步','Undo edit')}</button>
          <button type="button" onClick={cancelEdit}>
            {tx('取消', 'Cancel')}
          </button>
          <button ref={doneRef} type="button" className="primary" onClick={handleDone}>
            {tx('完成', 'Done')}
          </button>
        </div>
      </div>

      {saveFailed && <p role="alert">{tx('无法保存位图，已保留编辑。','Could not save the bitmap. Your edits are still open.')}</p>}
      {discardPrompt && <DiscardPixels tx={tx} onKeep={()=>setDiscardPrompt(false)}
        onDiscard={dismiss} onSave={()=>{setDiscardPrompt(false);handleDone()}} />}
      <div className="bitmap-edit-stage">
        {error ? (
          <p role="alert" className="bitmap-edit-error">{error}</p>
        ) : !buffer ? (
          <p role="status">{tx('正在加载位图像素…', 'Loading bitmap pixels…')}</p>
        ) : (
          <div className="bitmap-edit-canvas-wrap">
            <canvas ref={stageCanvas} className="bitmap-edit-pixels" />
            <canvas
              ref={overlayCanvas}
              data-testid="bitmap-edit-interaction"
              className="bitmap-edit-selection"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={event=>releaseDrag(true,event.pointerId)}
              onLostPointerCapture={event=>releaseDrag(true,event.pointerId)}
            />
          </div>
        )}
      </div>

      <div className="bitmap-edit-statusbar" role="status">
        {buffer && (
          <span>
            {tx(`图像: ${buffer.width} × ${buffer.height} px`, `Image: ${buffer.width} × ${buffer.height} px`)}
          </span>
        )}
        <span>
          {selectionBox
            ? tx(
                `选区: ${selectionBox.width} × ${selectionBox.height} px（${selectionBox.count} 像素）`,
                `Selection: ${selectionBox.width} × ${selectionBox.height} px (${selectionBox.count} px)`,
              )
            : tx(
                tool === 'marquee'
                  ? '在图像上点击并拖动以绘制矩形选框'
                  : '在图像上点击或拖动以选择相似颜色',
                tool === 'marquee'
                  ? 'Click and drag on the image to draw a rectangular selection.'
                  : 'Click or drag on the image to select similar colors.',
              )}
        </span>
      </div>
    </div>, document.body,
  )
}

function DiscardPixels({tx,onKeep,onDiscard,onSave}: {
  tx:(zh:string,en:string)=>string; onKeep:()=>void; onDiscard:()=>void; onSave:()=>void
}) {
  const root=useRef<HTMLDivElement>(null)
  const keep=useRef<HTMLButtonElement>(null)
  useModalOwnership(root,keep)
  const label=tx('保存位图修改？','Save bitmap edits?')
  return <div ref={root} className="bitmap-confirm-backdrop" role="alertdialog" aria-modal="true"
    aria-label={label} onKeyDown={event=>modalKeyDown(event,onKeep)}>
    <div className="bitmap-edit-toolbar">
      <strong>{label}</strong>
      <button ref={keep} type="button" onClick={onKeep}>{tx('继续编辑','Keep editing')}</button>
      <button type="button" data-testid="bitmap-discard" onClick={onDiscard}>{tx('放弃修改','Discard edits')}</button>
      <button type="button" data-testid="bitmap-save" onClick={onSave}>{tx('保存修改','Save edits')}</button>
    </div>
  </div>
}
