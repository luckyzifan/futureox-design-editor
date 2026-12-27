import { useCallback, useEffect, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import type { SketchDisplaySnapshot } from '../../design-desktop/src/sketch-display-contract.mjs'
import type { DesignDocument, Bounds } from './model'
import { sketchDisplayDocument } from './sketch-display'
import { KernelSurface } from './kernel/Surface'
import { fitBounds, zoomAt, type CanvasCamera } from './canvas-camera'
import { apply, boxPoints, bounds, unionBounds } from './geometry'
import { importWarningText } from './ImportNotice'
import { platformModifierText } from './interface-messages'
import { fontReplacementSummary, useProfessionalDialogText } from './professional-dialog-messages'
import { shortcutPlatform } from './shortcut-profiles'

const approxEqual = (a: number, b: number) => Math.abs(a - b) <= 1e-4

export function SketchDisplayPreview({ snapshot }: { snapshot: SketchDisplaySnapshot }) {
  const { locale, tr } = useProfessionalDialogText()
  const host = useRef<HTMLDivElement>(null), [root, setRoot] = useState(snapshot.artboards[0] || ''), [document, setDocument] = useState<DesignDocument | null>(null), [error, setError] = useState(''), [ready, setReady] = useState(false)
  const [size, setSize] = useState({ width: 900, height: 520 }), [view, setView] = useState<CanvasCamera>({ x: 0, y: 0, zoom: 1 })
  const navigated = useRef(false)
  const drag = useRef<{ pointer: number; x: number; y: number; view: CanvasCamera } | null>(null), extent = useRef<Bounds>({ x: 0, y: 0, width: 1, height: 1 })
  const cancelDrag = useCallback(() => {
    const active = drag.current
    if (!active) return
    drag.current = null
    const target = host.current
    if (!target) return
    try {
      if (target.hasPointerCapture?.(active.pointer)) target.releasePointerCapture(active.pointer)
    } catch (failure) {
      void failure
    }
  }, [])
  useEffect(() => { const target = host.current; if (!target || typeof ResizeObserver !== 'function') return; const observer = new ResizeObserver(() => setSize({ width: Math.max(1, target.clientWidth), height: Math.max(1, target.clientHeight) })); observer.observe(target); return () => observer.disconnect() }, [])
  useEffect(() => { setRoot(snapshot.artboards[0] || '') }, [snapshot.owner.document_id, snapshot.pageId])
  useEffect(() => {
    let current = true; navigated.current = false; setDocument(null); setReady(false); setError(''); cancelDrag()
    void sketchDisplayDocument(snapshot, root).then(doc => {
      if (!current) return
      const page = doc.pages[0]
      const boxes = (page?.children ?? []).flatMap(id => {
        const n = doc.nodes[id]
        if (!n) return []
        return [bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(p => apply(n.transform, p)))]
      })
      extent.current = boxes.length ? unionBounds(boxes) : { x: 0, y: 0, width: 1, height: 1 }
      setDocument(doc); setView(fitBounds(extent.current, size, { padding: 24, maxZoom: 1 }))
    }, e => { if (current) setError(e instanceof Error ? e.message : String(e)) })
    return () => { current = false }
  }, [snapshot, root, cancelDrag])
  useEffect(() => { if (document && !navigated.current) setView(fitBounds(extent.current, size, { padding: 24, maxZoom: 1 })) }, [size.width, size.height, document])
  useEffect(() => setReady(false), [view.x, view.y, view.zoom, document, size.width, size.height])
  useEffect(() => {
    const onBlur = () => cancelDrag()
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.key !== 'Escape' || !drag.current) return
      e.preventDefault()
      e.stopPropagation()
      cancelDrag()
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onWindowKeyDown, true)
      cancelDrag()
    }
  }, [cancelDrag])
  const fit = () => { navigated.current = false; setView(fitBounds(extent.current, size, { padding: 24, maxZoom: 1 })) }
  const zoom = (scale: number) => { navigated.current = true; setView(v => zoomAt(v, scale, { x: size.width / 2, y: size.height / 2 })) }
  useEffect(() => {
    const target = host.current; if (!target) return
    const wheel = (e: WheelEvent) => {
      navigated.current = true; e.preventDefault(); e.stopPropagation()
      const b = target.getBoundingClientRect()
      const dx = Number.isFinite(e.deltaX) ? e.deltaX : 0
      const dy = Number.isFinite(e.deltaY) ? e.deltaY : 0
      const clampedZoomDelta = Math.max(-240, Math.min(240, dy))
      setView(v => e.ctrlKey || e.metaKey
        ? zoomAt(v, v.zoom * Math.exp(-clampedZoomDelta * 0.01), { x: e.clientX - b.left, y: e.clientY - b.top })
        : { ...v, x: v.x - dx, y: v.y - dy })
    }
    target.addEventListener('wheel', wheel, { passive: false }); return () => target.removeEventListener('wheel', wheel)
  }, [])
  return <div className="sketch-display-preview" data-testid="sketch-display-preview" data-ready={ready}>
    <div className="sketch-preview-controls">
      <label>{tr('画板')}<AppSelect
        ariaLabel={tr('Sketch 预览画板')}
        value={root}
        options={snapshot.artboards.length
          ? snapshot.artboards.map(id => ({ value: id, label: snapshot.document.nodes[id]?.name || id }))
          : [{ value: '', label: tr('当前页面') }]}
        onChange={setRoot}
      /></label>
      <button type="button" onClick={fit}>{tr('适合画板')}</button><button type="button" onClick={() => zoom(1)}>100%</button><button type="button" aria-label={tr('缩小')} onClick={() => zoom(view.zoom / 1.25)}>−</button><span>{Number((view.zoom * 100).toFixed(1))}%</span><button type="button" aria-label={tr('放大')} onClick={() => zoom(view.zoom * 1.25)}>＋</button>
    </div>
    <p role="status">{error ? tr(importWarningText(error, locale)) : (!document ? tr('正在准备原生图层…') : ready ? platformModifierText(tr('原生图层已完成绘制；拖动平移，滚轮导航，Ctrl / ⌘＋滚轮缩放'), shortcutPlatform()) : tr('正在按文档精度绘制…'))}</p>
    {snapshot.warnings.map((warning, i) => <p className="muted" key={i}>{tr(importWarningText(warning, locale))}</p>)}
    <div ref={host} className="sketch-native-canvas" role="application" aria-label={tr('Sketch 原生只读画布')} data-camera-x={view.x} data-camera-y={view.y} data-camera-zoom={view.zoom} data-testid="sketch-native-canvas" tabIndex={-1}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if (e.key === 'Escape') {
          if (drag.current) { e.preventDefault(); e.stopPropagation(); cancelDrag() }
          return
        }
        if (e.key === 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return
        if (e.key === '0') { e.preventDefault(); e.stopPropagation(); zoom(1); return }
        if (e.key === '1') { e.preventDefault(); e.stopPropagation(); fit(); return }
      }}
      onPointerDown={e => {
        if (e.isPrimary === false || (e.button !== 0 && e.button !== 1)) return
        e.stopPropagation(); e.preventDefault(); e.currentTarget.focus()
        try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch (failure) { void failure }
        navigated.current = true; drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, view }
      }}
      onPointerMove={e => { e.stopPropagation(); const a = drag.current; if (a?.pointer === e.pointerId) setView({ ...a.view, x: a.view.x + e.clientX - a.x, y: a.view.y + e.clientY - a.y }) }}
      onPointerUp={e => { e.stopPropagation(); const a = drag.current; if (a?.pointer === e.pointerId) { setView({ ...a.view, x: a.view.x + e.clientX - a.x, y: a.view.y + e.clientY - a.y }); cancelDrag() } }}
      onPointerCancel={() => cancelDrag()} onLostPointerCapture={() => cancelDrag()}>
      {document && <KernelSurface key={`${snapshot.owner.document_id}:${snapshot.revision}:${root}`} document={document} pageId={snapshot.pageId} view={view} width={size.width} height={size.height} grid={false} suppressLoadingPlaceholder onPresentation={frame => setReady(!!frame && frame.document === document && approxEqual(frame.view.x, view.x) && approxEqual(frame.view.y, view.y) && approxEqual(frame.view.zoom, view.zoom) && frame.width === size.width && frame.height === size.height)} onRenderFailure={() => setReady(false)} />}
    </div>
    <details><summary>{fontReplacementSummary(snapshot.sourceFonts.length, locale)}</summary><p>{snapshot.sourceFonts.join(locale === 'en' ? ', ' : '、')}</p></details>
  </div>
}
