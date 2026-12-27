import { memo, useLayoutEffect, useRef, useMemo, useState, type RefObject } from 'react'
import { captureBoardFrame, retainedBoardPlan, retainedBoardOffset, retainedBoardTransformOffset } from './retained-board-preview'
import type { DesignDocument, Matrix } from './model'
import type { CanvasCamera, CanvasSize } from './canvas-camera'
import { Scene } from './Renderer'
import { movePreviewPlan, movePreviewOffset, retainedSvgMove, type EditPreviewSupport } from './edit-preview'
import { matrixString } from './geometry'
import { useDevicePixelRatio, type ExactPresentation } from './kernel/presentation'
import { retainedCaptureMatches, retainedFrameMatches, retainedPixelOffset } from './edit-preview-pixels'
import { authoredPageDocument } from './sketch-appearance'
import { moveCanvasFeedback, restoreCanvasFeedbackTransforms } from './canvas-move-feedback'
import { screenWarp } from './gesture-follow'
import type { InteractionPoseFeedback } from './kernel/interaction-layers'
import type { CanvasSceneBorrow } from './canvas-scene-snapshots'
const EditScene = memo(Scene)
const PREVIEW_WARM_QUIET_MS = 150
export type RetainedMoveControl = { apply(document: DesignDocument, id: string, transform: Matrix, worldDelta?: Matrix): boolean; covers(document: DesignDocument, selection: string[], view: CanvasCamera): boolean; restore(): void }

/** Warm immutable paths before the first gesture, then update the browser's
 * composited vector scene at input cadence while the exact worker catches up.
 * This is explicitly transient and never used for export or exact readiness. */
export const CanvasEditPreview = memo(function CanvasEditPreview({ document, baseDocument, selection, pageId, view, requestedView, size, visible, inputAt, sourceHost, canCapture, control, vectorSupported, vectorSupport, captureFrame, epoch, scene }:
  { document: DesignDocument; baseDocument: DesignDocument; selection: string[]; pageId: string; view: CanvasCamera; requestedView: CanvasCamera; size: CanvasSize; visible: boolean; inputAt: number; sourceHost: RefObject<HTMLDivElement|null>; canCapture: boolean; control: RefObject<RetainedMoveControl|null>; vectorSupported: boolean;
    vectorSupport?: EditPreviewSupport; captureFrame: ExactPresentation | null; epoch: number; scene?: CanvasSceneBorrow }) {
  const host = useRef<HTMLDivElement>(null)
  const samples = useRef<number[]>([])
  const directSamples = useRef<number[]>([])
  const pixelRatio = useDevicePixelRatio()
  const [retained, setRetained] = useState<{ plan: NonNullable<ReturnType<typeof retainedBoardPlan>>; pixels: NonNullable<ReturnType<typeof captureBoardFrame>>; view: CanvasCamera; size: CanvasSize; frame: ExactPresentation } | null>(null)
  const retainedHost = useRef<HTMLDivElement>(null)
  const movedOverlays = useRef(new Map<SVGElement, string>())
  const movedDefinitions = useRef(new Map<SVGElement, string>())
  const directMoveActive = useRef(false)
  const directFeedback = useRef<{ id: string; offset: InteractionPoseFeedback } | null>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const vectorHost = useRef<SVGSVGElement>(null)
  const selectionKey = JSON.stringify(selection)
  // The support receipt is only a cache-miss hint. New current-document
  // receipts during a drag do not invalidate this immutable base plan.
  const svgPlan = useMemo(() => vectorSupported ? retainedSvgMove(baseDocument, pageId, selection, vectorSupport) : null,
    [baseDocument, pageId, selectionKey, vectorSupported])
  const viewport = useMemo(() => ({ x: -view.x / view.zoom, y: -view.y / view.zoom,
    width: size.width / view.zoom, height: size.height / view.zoom }), [view.x, view.y, view.zoom, size.width, size.height])
  const [warmedSvg, setWarmedSvg] = useState<{ plan: NonNullable<typeof svgPlan>; epoch: number; box: typeof viewport } | null>(null)
  const warmedBox = warmedSvg && warmedSvg.plan === svgPlan && warmedSvg.epoch === epoch ? warmedSvg.box : null
  const warmedCoversViewport = !!warmedBox && viewport.x >= warmedBox.x && viewport.y >= warmedBox.y &&
    viewport.x + viewport.width <= warmedBox.x + warmedBox.width &&
    viewport.y + viewport.height <= warmedBox.y + warmedBox.height
  const retainedSvgReady = warmedCoversViewport && document === baseDocument
  const exactRequestedFrame = retainedFrameMatches(captureFrame, authoredPageDocument(document), pageId, epoch, requestedView, size, pixelRatio)
  useLayoutEffect(() => {
    if (warmedSvg && !warmedBox) setWarmedSvg(null)
    // The GPU move layer can release its capture while the camera is changing.
    // Mounting a hidden fallback scene at that point competes with the first
    // visible frame and may rebuild thousands of SVG definitions.
    if (!svgPlan || visible || document !== baseDocument || warmedCoversViewport || !exactRequestedFrame) return
    const timer = setTimeout(() => {
      // Keep the padded window across nearby camera moves.
      setWarmedSvg({ plan: svgPlan, epoch, box: { x: viewport.x - viewport.width * .25,
        y: viewport.y - viewport.height * .25, width: viewport.width * 1.5, height: viewport.height * 1.5 } })
    }, PREVIEW_WARM_QUIET_MS)
    return () => clearTimeout(timer)
  }, [svgPlan, visible, document, baseDocument, epoch, warmedSvg, warmedBox, warmedCoversViewport, exactRequestedFrame, viewport])
  const boardPlanCache = useRef<{ document: DesignDocument; pageId: string; selection: string; epoch: number; scene?: CanvasSceneBorrow; plan: ReturnType<typeof retainedBoardPlan> } | null>(null)
  useLayoutEffect(() => {
    if (visible || svgPlan || !canCapture || !sourceHost.current || document.colorManagement ||
        !retainedFrameMatches(captureFrame, authoredPageDocument(document), pageId, epoch, view, size, pixelRatio)) return
    // The 2D snapshot is sRGB8; it cannot retain managed/HDR presentation.
    // Copy only after this exact presentation/camera has stayed quiet. Each new
    // publication cancels the timer; SVG and GPU paths do not warm a bitmap.
    const timer = setTimeout(() => {
      if (!sourceHost.current) return
      const cached = boardPlanCache.current
      const plan = cached?.document === document && cached.pageId === pageId && cached.selection === selectionKey &&
        cached.epoch === epoch && cached.scene === scene ? cached.plan : retainedBoardPlan(document, pageId, selection, { scene, epoch })
      boardPlanCache.current = { document, pageId, selection: selectionKey, epoch, scene, plan }
      if (host.current) host.current.dataset.retainPlan = plan ? JSON.stringify(plan.box) : 'ineligible'
      const pixels = plan && captureBoardFrame(sourceHost.current, plan.box, view)
      setRetained(plan && pixels ? { plan, pixels, view, size, frame: captureFrame! } : null)
    }, PREVIEW_WARM_QUIET_MS)
    return () => clearTimeout(timer)
  }, [document, pageId, selectionKey, view.x, view.y, view.zoom, size.width, size.height, pixelRatio, visible, canCapture, svgPlan, captureFrame, epoch, scene, sourceHost])
  const retainedCurrent = retained && retained.frame === captureFrame && retained.frame.epoch === epoch && retained.frame.pageId === pageId &&
    !document.colorManagement && retainedCaptureMatches(retained, view, size, pixelRatio) ? retained : null
  const retainedDocumentOffset = useMemo(() => retainedCurrent ? retainedBoardOffset(retainedCurrent.plan, document) : null, [retainedCurrent, document])
  const retainedOffset = retainedCurrent && selection.length === 1 && retainedCurrent.plan.id === selection[0]
    ? retainedPixelOffset(retainedDocumentOffset, view.zoom, pixelRatio) : null
  const hasContent = !!retainedOffset || vectorSupported
  // Layout cleanup runs after child DOM mutations. Read the current visibility
  // instead of restoring the previous render's value over the new exact frame.
  const currentVisibility = useRef(false)
  currentVisibility.current = visible && hasContent
  useLayoutEffect(() => {
    let validatedDocument = document, validatedOffset = retainedDocumentOffset
    const offsetFor = (current: DesignDocument) => {
      if (current !== validatedDocument) {
        validatedDocument = current
        validatedOffset = retained ? retainedBoardOffset(retained.plan, current) : null
      }
      return validatedOffset
    }
    const restore = () => {
      for (const [element, transform] of movedDefinitions.current) element.setAttribute('transform', transform)
      movedDefinitions.current.clear()
      restoreCanvasFeedbackTransforms(movedOverlays.current)
      directMoveActive.current = false
      directFeedback.current = null
      if (host.current) { host.current.style.visibility = currentVisibility.current ? 'visible' : 'hidden'; host.current.dataset.directMove = 'false' }
    }
    control.current = {
      restore,
      covers(current, selected, camera) {
        return !!retainedCurrent && !current.colorManagement && selected.length === 1 && selected[0] === retainedCurrent.plan.id &&
          retainedCaptureMatches(retainedCurrent, camera, size, pixelRatio) &&
          retainedPixelOffset(offsetFor(current), camera.zoom, pixelRatio) !== null
      },
      apply(current, id, transform, worldDelta) {
        const started = import.meta.env.DEV ? performance.now() : 0
        if (!host.current) return false
        let feedbackOffset: InteractionPoseFeedback | null = null
        if (!worldDelta && retainedCurrent && retainedOffset && id === retainedCurrent.plan.id && retainedHost.current && offsetFor(current)) {
          const offset = retainedPixelOffset(retainedBoardTransformOffset(retainedCurrent.plan, transform), view.zoom, pixelRatio)
          if (offset) {
            retainedCurrent.pixels.foreground.style.transform = `translate(${offset.x * view.zoom}px,${offset.y * view.zoom}px)`
            feedbackOffset = { x: offset.x, y: offset.y }
            host.current.dataset.directMoveKind = 'board'
          }
        }
        if (!feedbackOffset && retainedSvgReady && svgPlan?.id === id &&
          (current === svgPlan.source || current === authoredPageDocument(svgPlan.source)) && vectorHost.current) {
          const node = current.nodes[id]
          const pureTranslation = !worldDelta && !!node && transform.slice(0, 4).every((value, i) => value === node.transform[i])
          const directRotate = !!worldDelta && svgPlan.rotatable &&
            transform.length === 6 && transform.every(Number.isFinite) &&
            worldDelta.length === 6 && worldDelta.every(Number.isFinite)
          if (pureTranslation || directRotate) {
            const definition = vectorHost.current.querySelector<SVGElement>(`[data-edit-node="${CSS.escape(id)}"]`)
            if (!definition) return false
            if (!movedDefinitions.current.has(definition)) movedDefinitions.current.set(definition, definition.getAttribute('transform') || '')
            definition.setAttribute('transform', matrixString(transform))
            if (directRotate) {
              const camera = viewRef.current
              const screenMatrix = camera.zoom > 16 ? screenWarp(camera, worldDelta) ?? undefined : undefined
              feedbackOffset = {
                x: 0,
                y: 0,
                matrix: worldDelta,
                rotationFromStart: worldDelta,
                ...(screenMatrix ? { screenMatrix } : {}),
              }
            } else {
              const old = node.transform, parent = svgPlan.parentMatrix
              const dx = transform[4] - old[4], dy = transform[5] - old[5]
              feedbackOffset = { x: parent[0] * dx + parent[2] * dy, y: parent[1] * dx + parent[3] * dy }
            }
            host.current.dataset.directMoveKind = 'svg'
          }
        }
        if (!feedbackOffset) return false
        directMoveActive.current = true
        directFeedback.current = { id, offset: feedbackOffset }
        host.current.style.visibility = 'visible'; host.current.dataset.directMove = 'true'
        if (sourceHost.current) moveCanvasFeedback(sourceHost.current, [id], feedbackOffset, movedOverlays.current)
        if (import.meta.env.DEV) {
          directSamples.current.push(performance.now() - started)
          if (directSamples.current.length > 60) directSamples.current.splice(0, directSamples.current.length - 60)
          host.current.dataset.directMoveSamples = JSON.stringify(directSamples.current)
        }
        return true
      },
    }
    return () => { restore(); control.current = null }
  }, [retained, retainedCurrent, document, retainedDocumentOffset, retainedOffset?.x, retainedOffset?.y, visible, view.zoom, size.width, size.height, pixelRatio, control, sourceHost, svgPlan, retainedSvgReady])
  useLayoutEffect(() => {
    if (!directMoveActive.current || !directFeedback.current || !sourceHost.current) return
    if (host.current) host.current.style.visibility = 'visible'
    moveCanvasFeedback(sourceHost.current, [directFeedback.current.id], directFeedback.current.offset, movedOverlays.current)
  })
  useLayoutEffect(() => {
    if (!retained || !retainedHost.current || !retainedOffset) return
    const { background, foreground, crop, width, height } = retained.pixels
    background.style.cssText = `position:absolute;inset:0;width:${width}px;height:${height}px`
    foreground.style.cssText = `position:absolute;left:${crop.x}px;top:${crop.y}px;width:${crop.width}px;height:${crop.height}px;will-change:transform;transform:translate(${retainedOffset.x * view.zoom}px,${retainedOffset.y * view.zoom}px)`
    if (background.parentElement !== retainedHost.current) retainedHost.current.replaceChildren(background, foreground)
  }, [retained, retainedOffset?.x, retainedOffset?.y, view.zoom])
  // Split SVG documents are a fallback for an actual visible edit. The direct
  // retained definition or bitmap already handles the preferred path.
  const needsSplitPlan = vectorSupported && visible && !retainedOffset && !retainedSvgReady
  const plan = useMemo(() => needsSplitPlan ? movePreviewPlan(baseDocument, pageId, selection) : null,
    [baseDocument, pageId, selectionKey, needsSplitPlan])
  const offset = useMemo(() => plan && movePreviewOffset(plan, document), [plan, document])
  useLayoutEffect(() => {
    if (!visible || !host.current || !import.meta.env.DEV) return
    const elapsed = inputAt ? performance.now() - inputAt : 0
    host.current.dataset.domReadyMs = elapsed.toFixed(2)
    if (inputAt && elapsed < 5000) {
      samples.current.push(elapsed)
      if (samples.current.length > 60) samples.current.splice(0, samples.current.length - 60)
    }
    host.current.dataset.domSamples = JSON.stringify(samples.current)
    const frame = requestAnimationFrame(() => {
      if (host.current) host.current.dataset.frameReadyMs = inputAt ? (performance.now() - inputAt).toFixed(2) : '0'
    })
    return () => cancelAnimationFrame(frame)
  }, [document, visible, inputAt])
  const layer = (doc: DesignDocument, foreground = false) => {
    // Keep the drag offset inside the SVG scene instead of promoting the
    // outer <svg> to a CSS-composited layer: the frame fill and its clipped
    // descendants must share one transform chain on software Electron (#5302).
    const dx = foreground && offset ? offset.x * view.zoom : 0
    const dy = foreground && offset ? offset.y * view.zoom : 0
    return <svg width={size.width} height={size.height} style={{ position:'absolute', inset:0, overflow:'visible' }}>
      <g transform={`translate(${view.x + dx} ${view.y + dy}) scale(${view.zoom})`}><EditScene doc={doc} pageId={pageId} viewport={foreground ? undefined : viewport} exporting editPreview/></g>
    </svg>
  }
  return <div ref={host} data-testid="canvas-edit-preview" data-active={String(visible && hasContent)} data-can-capture={String(canCapture)} data-layered={String(!!offset)} data-retained-board={String(!!retainedOffset)} aria-hidden="true"
    style={{ position: 'absolute', inset: 0, overflow:'hidden', pointerEvents: 'none', visibility: (visible || directMoveActive.current) && hasContent ? 'visible' : 'hidden',
      background: document.pages.find(p => p.id === pageId)?.background || '#ffffff' }}>
    {retainedOffset ? <div ref={retainedHost}/> : svgPlan && warmedBox && document === baseDocument && (retainedSvgReady || !visible) ?
      <svg ref={vectorHost} width={size.width} height={size.height} style={{position:'absolute',inset:0,overflow:'visible'}}>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}><EditScene doc={baseDocument} pageId={pageId} viewport={warmedBox} retainedNodeId={svgPlan.id} exporting editPreview/></g>
      </svg> : vectorSupported && visible &&
      (offset ? <>{layer(plan!.background)}{layer(plan!.foreground, true)}</> : layer(document))}
  </div>
})
