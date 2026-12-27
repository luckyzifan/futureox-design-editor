import { isProtectedPage } from './fig-document'
import { utilityAction, runUtilityAction, ActionSource, CanvasAction, ActionReason, type UtilityAction } from './canvas-utility-action'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type {Editor} from './engine'
import { LAYOUT_GAP_LIMIT, defaultSizing, type AutoLayout, type Matrix, type Point, type Sizing } from './model'
import { layoutGapMinimum } from './interface-layout'
import type { UiMode } from './interface-preference'
import {apply,boxPoints,inverse,worldMatrix} from './geometry'
import type {CanvasCamera,CanvasSize} from './canvas-camera'
import {screenToWorld} from './canvas-camera'
import {adjustLayoutHandle,applyGridTrackEdit,cycleGridTrack,formatGridTrackPill,formatGridTrackReadout,gridChildSpanForDrag,gridLayoutOverlay,gridTrackIndexAt,layoutHandleForPair,mutateGridTrackCount,layoutHandles,resizeGridTrack,setGridChildSpan,updateGridChildSpan,type GridOverlay,type GridTrackDivider,type LayoutHandle} from './canvas-layout-handles'
import {NumberField} from './fields'
import {useProfessionalDialogText} from './professional-dialog-messages'
import { rotatedResizeCursor } from './rotated-cursor'
import { SKETCH_SELECTION } from './selection-blue'
import { SketchScrollViewportHandles } from './SketchScrollViewportHandles'
import { sketchScrollViewportSize } from './sketch-prototype-viewport'
import { useFigmaDevMode } from './figma-dev-mode'
import { useSketchPaddingState } from './sketch-padding-mode'
import { layoutHandleBindingPaths, unbindBindingsPatch } from './node-binding-unbind'

function CanvasLayoutHandlesImpl({editor,view,size,visible,uiMode='figma',dropTargetCell=null,stackDrop=null}:{editor:Editor;view:CanvasCamera;size:CanvasSize;visible:boolean;uiMode?:UiMode;dropTargetCell?:{columnStart:number;rowStart:number}|null;stackDrop?:import('./stack-drag-preview').StackDropIndicator|null}){
  const {tr}=useProfessionalDialogText()
  const devMode = useFigmaDevMode()
  const devInspect = uiMode === 'figma' && devMode
  const readOnly = useEditorReadOnly(editor)
  const panel = useEditorPanelSlice(
    editor,
    state => ({
      doc: state.doc,
      page: state.page,
      selection: state.selection,
      tool: state.tool,
      rulers: !!state.rulers,
      readOnly: editor.readOnly,
      session: editor.sessionGeneration,
    }),
  )
  const accent=uiMode==='sketch'?SKETCH_SELECTION:'#f24eaa'
  const host=useRef<HTMLDivElement>(null),inputPopover=useRef<HTMLDivElement>(null),[input,setInput]=useState<{handle:LayoutHandle;alt:boolean;shift:boolean}|null>(null),[feedback,setFeedback]=useState<string|null>(null),[hoverKey,setHoverKey]=useState<string|null>(null),[hoverDividerKey,setHoverDividerKey]=useState<string|null>(null),[gridReadout,setGridReadout]=useState<{text:string;point:Point}|null>(null),[hoverEmptyCell,setHoverEmptyCell]=useState<{col:number;row:number}|null>(null)
  const active=useRef<{action:UtilityAction;pointer:number;session:number;page:string;id:string;handle:LayoutHandle;layout:AutoLayout;bindings?:Record<string,string>;inverse:Matrix;view:CanvasCamera;start:Point;moved:boolean}|null>(null)
  const activeGridDrag=useRef<{pointer:number;session:number;page:string;id:string;divider:GridTrackDivider;layout:AutoLayout;sizes:number[];inverse:Matrix;view:CanvasCamera;start:Point}|null>(null)
  const activeGridSpanDrag=useRef<{pointer:number;session:number;page:string;id:string;axis:'col'|'row';inverseParent:Matrix;parentOverlay:GridOverlay;view:CanvasCamera;startIndex:number;maxSpan:number;originalSizing:Sizing|undefined;moved:boolean}|null>(null)
  const suppressSpanClickRef=useRef(-Infinity)
  const ids=editor.topSelection(),id=ids.length===1?ids[0]:null,n=id?panel.doc.nodes[id]:undefined
  const parentMap = id ? editor.parentMap(panel.doc) : undefined
  const parentId = id && parentMap ? parentMap.get(id) : undefined
  const gridParent = parentId ? panel.doc.nodes[parentId] : undefined
  const selectedGridChild = !!(id && n && !n.sizing?.absolute && gridParent?.layout?.mode === 'grid' && !gridParent.instanceOrigin && !gridParent.instance)
  const cancel=()=>{const a=active.current;const gd=activeGridDrag.current;const sd=activeGridSpanDrag.current;active.current=null;activeGridDrag.current=null;activeGridSpanDrag.current=null;setFeedback(null);setGridReadout(null);if((a&&a.session===editor.sessionGeneration&&a.page===editor.state.page)||(gd&&gd.session===editor.sessionGeneration&&gd.page===editor.state.page)||(sd&&sd.session===editor.sessionGeneration&&sd.page===editor.state.page))editor.cancel();a?.action.cancel()}
  useEffect(()=>{cancel();setInput(null);setHoverKey(null);setHoverDividerKey(null);setHoverEmptyCell(null)},[editor.sessionGeneration,panel.page,id,panel.tool,uiMode,devInspect,readOnly,panel.readOnly])
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(!e.defaultPrevented&&!e.isComposing&&e.keyCode!==229&&e.key==='Escape'&&(active.current||activeGridDrag.current||activeGridSpanDrag.current||input)){e.preventDefault();e.stopImmediatePropagation();cancel();setInput(null)}};const blur=()=>{cancel();setInput(null);setHoverKey(null);setHoverDividerKey(null);setHoverEmptyCell(null)};window.addEventListener('keydown',key,true);window.addEventListener('blur',blur);return()=>{window.removeEventListener('keydown',key,true);window.removeEventListener('blur',blur)}},[editor,input])
  useEffect(()=>{
    if(!input)return
    const outside=(e:PointerEvent)=>{
      const target=e.target as Node|null
      if(inputPopover.current?.contains(target))return
      setInput(null)
    }
    document.addEventListener('pointerdown',outside,true)
    return()=>document.removeEventListener('pointerdown',outside,true)
  },[input])
  const layoutGeometry = useMemo(() => {
    if (!id || !n?.layout || n.layout.mode === 'none' || n.instanceOrigin || n.instance) return null
    return { matrix: worldMatrix(panel.doc, id, parentMap), handles: layoutHandles(panel.doc, id), grid: gridLayoutOverlay(panel.doc, id) }
  }, [panel.doc, id, n, parentMap])
  const childGridGeometry = useMemo(() => {
    if (!selectedGridChild || !id || !parentId || !gridParent) return null
    return {
      childMatrix: worldMatrix(panel.doc, id, parentMap),
      parentMatrix: worldMatrix(panel.doc, parentId, parentMap),
      parentOverlay: gridLayoutOverlay(panel.doc, parentId, { excludeChildId: id }),
    }
  }, [panel.doc, id, parentId, gridParent, selectedGridChild, parentMap])
  const sketchPadding = useSketchPaddingState(uiMode === 'sketch' ? editor : undefined, uiMode === 'sketch' ? id ?? undefined : undefined, n?.layout)
  const paddingMode = uiMode !== 'sketch' ? undefined : sketchPadding.link ? 'paired' : sketchPadding.individual ? 'individual' : 'unpaired'
  if (panel.tool !== 'select') return null
  if (readOnly || panel.readOnly || editor.readOnly || isProtectedPage(panel.doc,panel.page) || devInspect) return null
  if (!id || !n) return null
  if (n.locked) return null
  if (parentMap) {
    for (let parent = parentMap.get(id); parent; parent = parentMap.get(parent)) {
      if (panel.doc.nodes[parent]?.locked) return null
    }
  }
  const scrollArea = uiMode === 'sketch' && n.kind === 'frame' && !n.instanceOrigin && !!n.prototypeOverflow && n.prototypeOverflow !== 'none' &&
    !!sketchScrollViewportSize(panel.doc, n)
  if (!layoutGeometry && (!selectedGridChild || !childGridGeometry?.parentOverlay) && !scrollArea && !stackDrop) return null
  const renderChildGridEmptyCells = () => {
    if (!selectedGridChild || !childGridGeometry?.parentOverlay) return null
    const colSpan = n.sizing?.columnSpan ?? 1
    const rowSpan = n.sizing?.rowSpan ?? 1
    const parentScreen = (p: Point) => {
      const w = apply(childGridGeometry.parentMatrix, p)
      return { x: w.x * view.zoom + view.x, y: w.y * view.zoom + view.y }
    }
    const emptyCells = childGridGeometry.parentOverlay.cells.filter(c => !c.occupied)
    return emptyCells.map(cell => {
      const points = boxPoints(cell).map(parentScreen).map(p => `${p.x},${p.y}`).join(' ')
      const activeTarget = (dropTargetCell?.columnStart === cell.col + 1 && dropTargetCell?.rowStart === cell.row + 1)
        || (hoverEmptyCell?.col === cell.col && hoverEmptyCell?.row === cell.row)
      return (
        <polygon
          key={`child-grid-empty-${cell.row}-${cell.col}`}
          data-testid="grid-empty-cell"
          data-col={cell.col + 1}
          data-row={cell.row + 1}
          data-drop-target={activeTarget ? 'true' : undefined}
          points={points}
          fill={activeTarget ? 'rgba(12, 140, 233, 0.2)' : 'rgba(12, 140, 233, 0.06)'}
          stroke={activeTarget ? '#0c8ce9' : 'rgba(12, 140, 233, 0.45)'}
          strokeDasharray={activeTarget ? undefined : '4 3'}
          strokeWidth={activeTarget ? 1.75 : 1}
          pointerEvents="all"
          style={{ cursor: 'pointer' }}
          onPointerEnter={() => setHoverEmptyCell({ col: cell.col, row: cell.row })}
          onPointerLeave={() => setHoverEmptyCell(cur => cur?.col === cell.col && cur?.row === cell.row ? null : cur)}
          onPointerDown={e => {
            if (e.button !== 0 || e.isPrimary === false || editor.readOnly || editor.interactionActive || editor.state.busy) return
            e.stopPropagation()
            const snapped: Sizing = {
              ...defaultSizing(),
              ...n.sizing,
              width: n.sizing?.width ?? 'fixed',
              height: n.sizing?.height ?? 'fixed',
              minWidth: n.sizing?.minWidth ?? 0.01,
              minHeight: n.sizing?.minHeight ?? 0.01,
              maxWidth: n.sizing?.maxWidth ?? 1e7,
              maxHeight: n.sizing?.maxHeight ?? 1e7,
              absolute: false,
              columnSpan: colSpan,
              rowSpan,
              columnStart: cell.col + 1,
              rowStart: cell.row + 1,
            }
            if (snapped.alignSelf == null) delete (snapped as unknown as Record<string, unknown>).alignSelf
            if (snapped.justifySelf == null) delete (snapped as unknown as Record<string, unknown>).justifySelf
            editor.update([id], { sizing: snapped }, '吸附到网格单元格')
          }}
        />
      )
    })
  }
  const adjustChildGridSpan = (axis: 'col' | 'row', delta: 1 | -1) => {
    if (!id || !childGridGeometry?.parentOverlay || editor.readOnly || editor.interactionActive || editor.state.busy) return
    const current = editor.state.doc.nodes[id]?.sizing
    const overlay = childGridGeometry.parentOverlay
    const maxSpan = axis === 'col' ? overlay.columns : Math.max(overlay.rows, 8)
    editor.update([id], { sizing: updateGridChildSpan(current, axis, delta, maxSpan) }, axis === 'col' ? '调整网格跨列' : '调整网格跨行')
  }
  const startGridSpanDrag = (e: React.PointerEvent, axis: 'col' | 'row') => {
    if (!selectedGridChild || !childGridGeometry?.parentOverlay || !id || !n || !visible || n.locked || editor.readOnly || e.button !== 0 || e.isPrimary === false || editor.interactionActive || editor.state.busy) return
    let inverseParent: Matrix
    try {
      inverseParent = inverse(childGridGeometry.parentMatrix)
    } catch {
      return
    }
    e.stopPropagation()
    e.preventDefault()
    if (!editor.begin(axis === 'col' ? '调整网格跨列' : '调整网格跨行')) return
    ;(e.currentTarget as Element & { setPointerCapture?: (id: number) => void }).setPointerCapture?.(e.pointerId)
    const overlay = childGridGeometry.parentOverlay
    const originParent = apply(inverseParent, apply(childGridGeometry.childMatrix, { x: 0, y: 0 }))
    const count = axis === 'col' ? overlay.columns : overlay.rows
    const explicitStart = axis === 'col' ? n.sizing?.columnStart : n.sizing?.rowStart
    const startIndex = explicitStart !== undefined
      ? Math.max(0, Math.min(count - 1, explicitStart - 1))
      : gridTrackIndexAt(overlay, axis, axis === 'col' ? originParent.x : originParent.y)
    activeGridSpanDrag.current = {
      pointer: e.pointerId,
      session: editor.sessionGeneration,
      page: editor.state.page,
      id,
      axis,
      inverseParent,
      parentOverlay: overlay,
      view: { ...view },
      startIndex,
      maxSpan: Math.max(1, count - startIndex),
      originalSizing: n.sizing ? { ...n.sizing } : undefined,
      moved: false,
    }
  }
  const moveGridSpanDrag = (e: React.PointerEvent) => {
    const sd = activeGridSpanDrag.current
    if (!sd || sd.pointer !== e.pointerId) return false
    e.stopPropagation()
    if (sd.session !== editor.sessionGeneration || sd.page !== editor.state.page) return true
    const rect = host.current?.getBoundingClientRect()
    const world = screenToWorld(sd.view, { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) })
    const local = apply(sd.inverseParent, world)
    const desired = Math.min(sd.maxSpan, gridChildSpanForDrag(sd.parentOverlay, sd.axis, sd.startIndex, sd.axis === 'col' ? local.x : local.y))
    const current = editor.state.doc.nodes[sd.id]?.sizing
    const currentSpan = sd.axis === 'col' ? (current?.columnSpan ?? 1) : (current?.rowSpan ?? 1)
    if (desired !== currentSpan || sd.moved) {
      sd.moved = true
      editor.preview({ [sd.id]: { sizing: setGridChildSpan(sd.originalSizing, sd.axis, desired) } })
    }
    return true
  }
  const endGridSpanDrag = (e: React.PointerEvent) => {
    const sd = activeGridSpanDrag.current
    if (!sd || sd.pointer !== e.pointerId) return false
    activeGridSpanDrag.current = null
    if (sd.session === editor.sessionGeneration && sd.page === editor.state.page) editor.commit()
    else editor.cancel()
    if (sd.moved && typeof performance !== 'undefined') suppressSpanClickRef.current = performance.now()
    return true
  }
  const renderChildGridSpanControls = () => {
    if (!selectedGridChild || !childGridGeometry?.parentOverlay || !visible) return null
    const childScreen = (p: Point) => {
      const w = apply(childGridGeometry.childMatrix, p)
      return { x: w.x * view.zoom + view.x, y: w.y * view.zoom + view.y }
    }
    const leftMid = childScreen({ x: 0, y: n.height / 2 })
    const rightMid = childScreen({ x: n.width, y: n.height / 2 })
    const topMid = childScreen({ x: n.width / 2, y: 0 })
    const bottomMid = childScreen({ x: n.width / 2, y: n.height })
    const maxCols = childGridGeometry.parentOverlay.columns
    const maxRows = Math.max(childGridGeometry.parentOverlay.rows, 8)
    const colSpan = n.sizing?.columnSpan ?? 1
    const rowSpan = n.sizing?.rowSpan ?? 1
    const edgeStyle = (point: Point) => ({
      position: 'absolute' as const,
      left: 0,
      top: 0,
      transform: `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, -50%)`,
    })
    const shouldSuppressClick = () => typeof performance !== 'undefined' && performance.now() - suppressSpanClickRef.current < 250
    return (
      <>
        <div
          className="grid-span-control grid-span-anchor"
          data-testid="grid-span-col-controls"
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'transparent', border: 0, boxShadow: 'none', padding: 0 }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="grid-span-edge-handle"
            data-testid="grid-span-col-dec"
            data-axis="col"
            data-edge="start"
            data-span={colSpan}
            title={`${tr('跨列')} ${colSpan}`}
            aria-label={tr('减少列跨度')}
            disabled={colSpan <= 1}
            style={edgeStyle(leftMid)}
            onClick={() => adjustChildGridSpan('col', -1)}
          />
          <button
            type="button"
            className="grid-span-edge-handle"
            data-testid="grid-span-col-inc"
            data-axis="col"
            data-edge="end"
            data-span={colSpan}
            title={`${tr('跨列')} ${colSpan}`}
            aria-label={tr(colSpan >= maxCols ? '跨列' : '增加列跨度')}
            style={edgeStyle(rightMid)}
            onPointerDown={(e) => startGridSpanDrag(e, 'col')}
            onClick={() => { if (colSpan < maxCols && !shouldSuppressClick()) adjustChildGridSpan('col', 1) }}
            onKeyDown={(e) => {
              if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return
              if (e.key === 'ArrowLeft') { e.preventDefault(); adjustChildGridSpan('col', -1) }
              else if (e.key === 'ArrowRight') { e.preventDefault(); if (colSpan < maxCols) adjustChildGridSpan('col', 1) }
            }}
          />
        </div>
        <div
          className="grid-span-control grid-span-anchor"
          data-testid="grid-span-row-controls"
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'transparent', border: 0, boxShadow: 'none', padding: 0 }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="grid-span-edge-handle"
            data-testid="grid-span-row-dec"
            data-axis="row"
            data-edge="start"
            data-span={rowSpan}
            title={`${tr('跨行')} ${rowSpan}`}
            aria-label={tr('减少行跨度')}
            disabled={rowSpan <= 1}
            style={edgeStyle(topMid)}
            onClick={() => adjustChildGridSpan('row', -1)}
          />
          <button
            type="button"
            className="grid-span-edge-handle"
            data-testid="grid-span-row-inc"
            data-axis="row"
            data-edge="end"
            data-span={rowSpan}
            title={`${tr('跨行')} ${rowSpan}`}
            aria-label={tr(rowSpan >= maxRows ? '跨行' : '增加行跨度')}
            style={edgeStyle(bottomMid)}
            onPointerDown={(e) => startGridSpanDrag(e, 'row')}
            onClick={() => { if (rowSpan < maxRows && !shouldSuppressClick()) adjustChildGridSpan('row', 1) }}
            onKeyDown={(e) => {
              if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return
              if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); adjustChildGridSpan('row', -1) }
              else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); adjustChildGridSpan('row', 1) }
            }}
          />
        </div>
      </>
    )
  }
  const stackDropMarkup = (() => {
    if (!stackDrop || !visible || !panel.doc.nodes[stackDrop.frameId]) return null
    const wm = worldMatrix(panel.doc, stackDrop.frameId, parentMap ?? editor.parentMap(panel.doc))
    const toScreen = (x: number, y: number) => { const w = apply(wm, { x, y }); return { x: w.x * view.zoom + view.x, y: w.y * view.zoom + view.y } }
    const a = toScreen(stackDrop.x1, stackDrop.y1), b = toScreen(stackDrop.x2, stackDrop.y2)
    return <g data-testid="stack-insertion-indicator" data-frame-id={stackDrop.frameId} data-axis={stackDrop.axis} pointerEvents="none">
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={accent} strokeWidth={2.5} strokeLinecap="round"/>
      <circle cx={a.x} cy={a.y} r={3} fill={accent}/><circle cx={b.x} cy={b.y} r={3} fill={accent}/>
    </g>
  })()
  if (!n.layout || !layoutGeometry) {
    return (
      <div ref={host} className="canvas-layout-handles canvas-grid-child-handles" data-ui-mode={uiMode}
        style={{ visibility: visible ? 'visible' : 'hidden' }}
        onPointerMove={e => { moveGridSpanDrag(e) }}
        onPointerUp={e => { endGridSpanDrag(e) }}
        onPointerCancel={cancel}
        onLostPointerCaptureCapture={e => { if ((active.current ?? activeGridDrag.current ?? activeGridSpanDrag.current)?.pointer === e.pointerId) cancel() }}>
        <svg width={size.width} height={size.height} style={{ visibility: visible ? 'visible' : 'hidden' }}>
          {renderChildGridEmptyCells()}
          {stackDropMarkup}
        </svg>
        {renderChildGridSpanControls()}
        <SketchScrollViewportHandles editor={editor} view={view} size={size} visible={visible} uiMode={uiMode}/>
      </div>
    )
  }
  const nodeId = id, nodeLayout = n.layout
  const matrix=layoutGeometry.matrix
  // When the layers overlap, the geometric gap can disappear during preview.
  // Track the captured child pair and evaluate it from the live document so
  // deep negative gaps never freeze the handle at its pointer-down position.
  const drag = active.current
  let handles = layoutGeometry.handles
  if (drag?.id === nodeId) {
    const pair = drag.handle.pair
    if (pair) {
      const samePair = (handle: LayoutHandle) => handle.pair?.[0] === pair[0] && handle.pair?.[1] === pair[1]
      const live = layoutGeometry.handles.find(samePair)
      if (live) {
        if (live.key !== drag.handle.key) {
          const rebound: LayoutHandle = { ...live, key: drag.handle.key }
          Object.defineProperty(rebound, 'pair', { value: live.pair, enumerable: false })
          handles = layoutGeometry.handles.map(handle => handle === live ? rebound : handle)
        }
      } else {
        const next = layoutHandleForPair(panel.doc, nodeId, pair, drag.handle.axis, drag.handle.key)
        if (next) handles = [...layoutGeometry.handles, next]
      }
    } else if (!layoutGeometry.handles.some(handle => handle.key === drag.handle.key)) {
      handles = [...layoutGeometry.handles, drag.handle]
    }
  }
  const inputProperty = input?.handle.property
  const inputMin = inputProperty ? layoutGapMinimum(nodeLayout.mode, inputProperty, uiMode) : 0
  const point=(e:{clientX:number;clientY:number},camera=view)=>{const b=host.current!.getBoundingClientRect();return screenToWorld(camera,{x:e.clientX-b.left,y:e.clientY-b.top})}
  const start=(e:React.PointerEvent,h:LayoutHandle)=>{
    if(e.button!==0||e.isPrimary===false)return
    const action=utilityAction(editor,CanvasAction.layoutHandle);if(!visible||n.locked||editor.readOnly||editor.interactionActive||editor.state.busy){action.block(ActionReason.busy);return}
    let inv: Matrix
    let startPoint: Point
    try {
      inv = inverse(matrix)
      startPoint = apply(inv, point(e))
      if (!Number.isFinite(startPoint.x) || !Number.isFinite(startPoint.y)) {
        action.block(ActionReason.validation)
        return
      }
    } catch {
      action.block(ActionReason.validation)
      return
    }
    e.stopPropagation();e.preventDefault();setInput(null);if(!editor.begin(h.padding===undefined?'调整自动布局间距':'调整内边距')){action.block(ActionReason.locked);return};e.currentTarget.setPointerCapture(e.pointerId)
    active.current={action,pointer:e.pointerId,session:editor.sessionGeneration,page:editor.state.page,id:nodeId,handle:h,layout:structuredClone(nodeLayout),bindings:n.bindings,inverse:inv,view:{...view},start:startPoint,moved:false}
  }
  const startGridDivider = (e: React.PointerEvent, divider: GridTrackDivider) => {
    if (!layoutGeometry.grid || editor.readOnly || e.button !== 0 || e.isPrimary === false || editor.interactionActive || editor.state.busy) return
    let inv: Matrix
    let startPoint: Point
    try {
      inv = inverse(matrix)
      startPoint = apply(inv, point(e))
      if (!Number.isFinite(startPoint.x) || !Number.isFinite(startPoint.y)) return
    } catch {
      return
    }
    e.stopPropagation()
    e.preventDefault()
    if (!editor.begin('调整网格轨道')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const sizes = divider.axis === 'col' ? [...layoutGeometry.grid.colSizes] : [...layoutGeometry.grid.rowSizes]
    const tracks = divider.axis === 'col' ? nodeLayout.gridColumns : nodeLayout.gridRows
    const nextIdx = divider.index + 1
    const initialText = nextIdx < sizes.length
      ? `${formatGridTrackReadout(tracks?.[divider.index], sizes[divider.index])} | ${formatGridTrackReadout(tracks?.[nextIdx], sizes[nextIdx])}`
      : formatGridTrackReadout(tracks?.[divider.index], sizes[divider.index])
    const anchorLocal: Point = divider.axis === 'col'
      ? { x: divider.position, y: (divider.start + divider.end) / 2 }
      : { x: (divider.start + divider.end) / 2, y: divider.position }
    setGridReadout({ text: initialText, point: anchorLocal })
    activeGridDrag.current = {
      pointer: e.pointerId,
      session: editor.sessionGeneration,
      page: editor.state.page,
      id: nodeId,
      divider,
      layout: structuredClone(nodeLayout),
      sizes,
      inverse: inv,
      view: { ...view },
      start: startPoint,
    }
  }
  const resetGridDividerPair = (divider: GridTrackDivider) => {
    const grid = layoutGeometry.grid
    if (!grid || editor.readOnly || editor.interactionActive || editor.state.busy) return
    const tracksKey = divider.axis === 'col' ? 'gridColumns' : 'gridRows'
    const count = divider.axis === 'col' ? grid.columns : grid.rows
    const existing = nodeLayout[tracksKey]
    const defaultFlex = divider.axis === 'col' || nodeLayout.fillRows === true
    const defaultTrack = () => (defaultFlex ? { mode: 'flex' as const, value: 1 } : { mode: 'hug' as const })
    const updated = Array.from({ length: count }, (_, i) => existing?.[i] ? { ...existing[i] } : defaultTrack())
    const pairAlreadyFlex = updated[divider.index]?.mode === 'flex' &&
      (divider.index + 1 >= count || updated[divider.index + 1]?.mode === 'flex')
    const resetTrack = () => (defaultFlex || pairAlreadyFlex ? { mode: 'flex' as const, value: 1 } : { mode: 'hug' as const })
    updated[divider.index] = resetTrack()
    if (divider.index + 1 < count) updated[divider.index + 1] = resetTrack()
    editor.update([nodeId], { layout: { ...nodeLayout, [tracksKey]: updated } }, '重置网格轨道比例')
  }
  const move=(e:React.PointerEvent)=>{
    if (moveGridSpanDrag(e)) return
    const gd = activeGridDrag.current
    if (gd && gd.pointer === e.pointerId) {
      e.stopPropagation()
      if (gd.session !== editor.sessionGeneration || gd.page !== editor.state.page) return
      const local = apply(gd.inverse, point(e, gd.view))
      const delta = gd.divider.axis === 'col' ? local.x - gd.start.x : local.y - gd.start.y
      const nextLayout = resizeGridTrack(gd.layout, gd.divider.axis, gd.divider.index, delta, gd.sizes, {
        preserveFr: !e.altKey,
        stepPx: e.ctrlKey ? 0 : e.shiftKey ? 10 : 1,
      })
      editor.preview({ [gd.id]: { layout: nextLayout } })
      const tracks = gd.divider.axis === 'col' ? nextLayout.gridColumns : nextLayout.gridRows
      const idx = gd.divider.index
      const nextIdx = idx + 1
      const totalPair = (gd.sizes[idx] ?? 0) + (gd.sizes[nextIdx] ?? 0)
      const t0 = tracks?.[idx], t1 = tracks?.[nextIdx]
      let s0 = t0?.mode === 'fixed' ? t0.value : Math.max(16, Math.round((gd.sizes[idx] ?? 0) + delta))
      let s1 = t1?.mode === 'fixed' ? t1.value : Math.max(16, Math.round(totalPair - s0))
      if (t0?.mode === 'flex' && t1?.mode === 'flex') {
        const sumFr = t0.value + t1.value
        s0 = Math.round(totalPair * (t0.value / sumFr))
        s1 = Math.round(totalPair - s0)
      }
      const readoutText = nextIdx < gd.sizes.length
        ? `${formatGridTrackReadout(t0, s0)} | ${formatGridTrackReadout(t1, s1)}`
        : formatGridTrackReadout(t0, s0)
      const anchorLocal: Point = gd.divider.axis === 'col'
        ? { x: gd.divider.position + delta, y: (gd.divider.start + gd.divider.end) / 2 }
        : { x: (gd.divider.start + gd.divider.end) / 2, y: gd.divider.position + delta }
      setGridReadout({ text: readoutText, point: anchorLocal })
      return
    }
    e.stopPropagation();const a=active.current;if(!a||a.pointer!==e.pointerId||a.session!==editor.sessionGeneration||a.page!==editor.state.page)return
    a.action.sample({snapEnabled:!e.ctrlKey})
    const local=apply(a.inverse,point(e,a.view)),delta=local[a.handle.axis]-a.start[a.handle.axis]
    a.moved ||= Math.abs(delta)*a.view.zoom>2;if(!a.moved)return
    const gapMin = a.handle.property ? layoutGapMinimum(a.layout.mode, a.handle.property, uiMode) : 0
    const layout=adjustLayoutHandle(a.layout,a.handle,delta,{alt:e.altKey,shift:e.shiftKey,ctrl:e.ctrlKey,gapMin,paddingMode})
    const unbound=unbindBindingsPatch({bindings:a.bindings},layoutHandleBindingPaths(a.handle,{alt:e.altKey,shift:e.shiftKey,paddingMode}))
    editor.preview({[a.id]:{layout,...unbound}})
    setFeedback(String(a.handle.padding===undefined?layout[a.handle.property!]:layout.padding[a.handle.padding]))
  }
  const end=(e:React.PointerEvent)=>{
    if (endGridSpanDrag(e)) return
    const gd = activeGridDrag.current
    if (gd && gd.pointer === e.pointerId) {
      activeGridDrag.current = null
      setGridReadout(null)
      if (gd.session === editor.sessionGeneration && gd.page === editor.state.page) editor.commit()
      return
    }
    const a=active.current;if(!a||a.pointer!==e.pointerId)return;move(e);active.current=null;setFeedback(null);if(a.session!==editor.sessionGeneration||a.page!==editor.state.page){a.action.cancel(ActionReason.staleSession);return};const resolved=JSON.stringify(editor.state.doc.nodes[a.id]?.layout);editor.commit();a.action.finish(false,{motionObserved:a.moved,resolvedCommittedComparison:resolved===JSON.stringify(editor.state.doc.nodes[a.id]?.layout)?1:2});if(!a.moved)setInput({handle:a.handle,alt:e.altKey,shift:e.shiftKey})}
  const screen=(p:Point)=>{const w=apply(matrix,p);return{x:w.x*view.zoom+view.x,y:w.y*view.zoom+view.y}}
  // Inset zero/tiny padding handles strictly inside the frame border so their
  // 12x12 hit box never covers the outer 8px frame resize edge midpoint (#5023).
  const handleScreenPoint = (h: LayoutHandle): Point | null => {
    const p = screen(h.point)
    if (h.padding === undefined) return p
    const ax = (h.axis === 'x' ? matrix[0] : matrix[2]) * view.zoom * h.sign
    const ay = (h.axis === 'x' ? matrix[1] : matrix[3]) * view.zoom * h.sign
    const axisScale = Math.hypot(ax, ay)
    if (!(axisScale > 1e-6)) return p
    const distFromEdge = h.value * axisScale
    const minClearance = 11
    if (distFromEdge >= minClearance) return p
    const extentPx = (h.axis === 'x' ? n.width : n.height) * axisScale
    if (extentPx < minClearance * 2 + 2) return null
    const inset = minClearance - distFromEdge
    return { x: p.x + (ax / axisScale) * inset, y: p.y + (ay / axisScale) * inset }
  }
  const readout=(value:number)=>String(Math.round(value*100)/100)
  const activeKey=drag?.id===nodeId?drag.handle.key:null
  const capsuleHandle=handles.find(handle=>handle.key===(activeKey??hoverKey))
  const capsuleText=activeKey&&feedback?feedback:capsuleHandle?readout(capsuleHandle.value):null
  const capsulePoint=capsuleHandle?handleScreenPoint(capsuleHandle):null
  const cursorFor=(axis:'x'|'y',m:Matrix)=>rotatedResizeCursor(axis==='x'?1:0,axis==='x'?0:1,m)
  const bandOf=(band:LayoutHandle['band'])=>{
    if(band.width<=0.01||band.height<=0.01)return null
    return [band,{x:band.x+band.width,y:band.y},{x:band.x+band.width,y:band.y+band.height},{x:band.x,y:band.y+band.height}]
      .map(corner=>{const p=screen(corner);return `${p.x},${p.y}`}).join(' ')
  }
  return <div ref={host} className={selectedGridChild ? 'canvas-layout-handles canvas-grid-child-handles' : 'canvas-layout-handles'} data-ui-mode={uiMode} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCaptureCapture={e=>{if((active.current??activeGridDrag.current??activeGridSpanDrag.current)?.pointer===e.pointerId)cancel()}}>
    <svg width={size.width} height={size.height} style={{visibility:visible?'visible':'hidden'}}>
      <defs><pattern id="layout-band-hatch" width="8" height="8" patternUnits="userSpaceOnUse">
        <rect width="8" height="8" fill={uiMode==='sketch'?'rgba(89,91,255,0.14)':'rgba(242,78,170,0.14)'}/>
        <path d="M-2,2 l4,-4 M0,8 l8,-8 M6,10 l4,-4" stroke={accent} strokeWidth="1.5"/>
      </pattern></defs>
      {renderChildGridEmptyCells()}
      {handles.map(h=>{
        const points=h.key===(activeKey??hoverKey)?bandOf(h.band):null
        return points&&<polygon key={`band-${h.key}`} data-testid={`layout-highlight-${h.key}`} points={points} pointerEvents="none"
          fill={uiMode==='sketch'?'url(#layout-band-hatch)':'rgba(242,78,170,0.28)'}/>
      })}
      {layoutGeometry.grid && layoutGeometry.grid.cells.map((cell) => {
        const points = boxPoints(cell).map(screen).map(p => `${p.x},${p.y}`).join(' ')
        const isEmpty = !cell.occupied
        const isDropTarget = isEmpty && dropTargetCell?.columnStart === cell.col + 1 && dropTargetCell?.rowStart === cell.row + 1
        return (
          <g key={`grid-cell-${cell.row}-${cell.col}`}>
            <polygon
              data-testid="grid-cell-outline"
              points={points}
              fill={isDropTarget ? 'rgba(12, 140, 233, 0.2)' : isEmpty ? 'rgba(12, 140, 233, 0.05)' : 'none'}
              stroke={isDropTarget ? '#0c8ce9' : 'rgba(12, 140, 233, 0.45)'}
              strokeDasharray={isDropTarget ? undefined : '3 2'}
              strokeWidth={isDropTarget ? 1.75 : 1}
              pointerEvents="none"
            />
            {isEmpty && (
              <polygon
                data-testid="grid-empty-cell"
                data-col={cell.col + 1}
                data-row={cell.row + 1}
                data-drop-target={isDropTarget ? 'true' : undefined}
                points={points}
                fill="transparent"
                pointerEvents="none"
              />
            )}
          </g>
        )
      })}
      {layoutGeometry.grid && layoutGeometry.grid.columnDividers.map((d) => {
        const p1 = screen({ x: d.position, y: d.start })
        const p2 = screen({ x: d.position, y: d.end })
        const key = `col-${d.index}`
        const highlighted = hoverDividerKey === key || (activeGridDrag.current?.divider.axis === 'col' && activeGridDrag.current.divider.index === d.index)
        return (
          <g
            key={`grid-col-div-${d.index}`}
            data-testid={`grid-col-divider-${d.index}`}
            pointerEvents="all"
            style={{ cursor: cursorFor('x', matrix) }}
            onPointerEnter={() => setHoverDividerKey(key)}
            onPointerLeave={() => setHoverDividerKey(cur => cur === key ? null : cur)}
            onPointerDown={(e) => startGridDivider(e, d)}
            onDoubleClick={(e) => { e.stopPropagation(); resetGridDividerPair(d) }}
          >
            <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="transparent" strokeWidth={10} />
            <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#0c8ce9" strokeWidth={highlighted ? 2.5 : 1.5} />
          </g>
        )
      })}
      {layoutGeometry.grid && layoutGeometry.grid.rowDividers.map((d) => {
        const p1 = screen({ x: d.start, y: d.position })
        const p2 = screen({ x: d.end, y: d.position })
        const key = `row-${d.index}`
        const highlighted = hoverDividerKey === key || (activeGridDrag.current?.divider.axis === 'row' && activeGridDrag.current.divider.index === d.index)
        return (
          <g
            key={`grid-row-div-${d.index}`}
            data-testid={`grid-row-divider-${d.index}`}
            pointerEvents="all"
            style={{ cursor: cursorFor('y', matrix) }}
            onPointerEnter={() => setHoverDividerKey(key)}
            onPointerLeave={() => setHoverDividerKey(cur => cur === key ? null : cur)}
            onPointerDown={(e) => startGridDivider(e, d)}
            onDoubleClick={(e) => { e.stopPropagation(); resetGridDividerPair(d) }}
          >
            <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="transparent" strokeWidth={10} />
            <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#0c8ce9" strokeWidth={highlighted ? 2.5 : 1.5} />
          </g>
        )
      })}
      {stackDropMarkup}
      {handles.map(h=>{const p=handleScreenPoint(h);if(!p)return null;return <g key={h.key} data-testid={`layout-handle-${h.key}`} pointerEvents="all" onPointerDown={e=>start(e,h)} onPointerEnter={()=>setHoverKey(h.key)} onPointerLeave={()=>setHoverKey(key=>key===h.key?null:key)} style={{cursor:cursorFor(h.axis,matrix)}}>
      <rect x={p.x-6} y={p.y-6} width={12} height={12} fill="transparent"/>
      <line x1={p.x-(h.axis==='y'?5:0)} y1={p.y-(h.axis==='x'?5:0)} x2={p.x+(h.axis==='y'?5:0)} y2={p.y+(h.axis==='x'?5:0)} stroke={accent} strokeWidth={2.5}/>
    </g>})}
    </svg>
    {renderChildGridSpanControls()}
    {layoutGeometry.grid && visible && (() => {
      const topRight = screen({ x: n.width, y: 0 })
      const bottomLeft = screen({ x: 0, y: n.height })
      const grid = layoutGeometry.grid
      const colHeaderOffset = 24
      const colAnchor = { x: topRight.x + 6, y: topRight.y - 34 }
      const rowAnchor = { x: bottomLeft.x + 4, y: bottomLeft.y + 8 }
      const defaultCol = { mode: 'flex' as const, value: 1 }
      const defaultRow = nodeLayout.fillRows ? { mode: 'flex' as const, value: 1 } : { mode: 'hug' as const }
      const updateGrid = (layout: AutoLayout, label: string) => {
        if (editor.readOnly || editor.interactionActive || editor.state.busy) return
        editor.update([nodeId], { layout }, label)
      }
      const editGridTrack = (axis: 'col' | 'row', op: 'insert' | 'remove', index: number, label: string) => {
        if (editor.readOnly || editor.interactionActive || editor.state.busy) return
        editor.change(label, draft => { applyGridTrackEdit(draft, nodeId, axis, op, index, grid.rows) })
      }
      return (
        <>
          <div
            className="grid-track-header-controls grid-track-header-anchor"
            data-testid="grid-col-header-controls"
            style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${colAnchor.x}px, ${colAnchor.y}px, 0)`, pointerEvents: 'none', background: 'transparent', border: 0, boxShadow: 'none', padding: 0 }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {Array.from({ length: grid.columns }, (_, col) => {
              const track = nodeLayout.gridColumns?.[col] ?? defaultCol
              const center = screen({ x: grid.colPositions[col] + grid.colSizes[col] / 2, y: 0 })
              const label = formatGridTrackPill(track)
              return (
                <div
                  key={`grid-col-track-${col}`}
                  className="grid-track-pill-group"
                  data-testid={`grid-col-track-${col}`}
                  style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${center.x - colAnchor.x}px, ${center.y - colHeaderOffset - colAnchor.y}px, 0) translate(-50%, -100%)`, pointerEvents: 'auto' }}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="grid-track-pill"
                    data-testid={`grid-col-track-pill-${col}`}
                    data-track-mode={track.mode}
                    aria-label={`${tr('列轨道')} ${col + 1}: ${label}`}
                    title={label}
                    onClick={() => updateGrid(cycleGridTrack(nodeLayout, 'col', col, grid.rows, grid.colSizes), '切换网格轨道尺寸')}
                  >{label}</button>
                  <button
                    type="button"
                    className="grid-track-action"
                    data-testid={`grid-insert-col-${col}`}
                    aria-label={tr('在此列前插入列')}
                    disabled={grid.columns >= 64}
                    onClick={() => editGridTrack('col', 'insert', col, '插入网格列')}
                  >＋</button>
                  <button
                    type="button"
                    className="grid-track-action"
                    data-testid={`grid-remove-col-${col}`}
                    aria-label={tr('删除此列')}
                    disabled={grid.columns <= 1}
                    onClick={() => editGridTrack('col', 'remove', col, '移除网格列')}
                  >−</button>
                </div>
              )
            })}
            <div
              className="grid-track-pill-group grid-track-append-group"
              data-testid="grid-col-append-controls"
              style={{ position: 'absolute', left: 0, top: 0, transform: 'translate3d(0, 0, 0) translate(0, -50%)', pointerEvents: 'auto' }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="grid-track-action"
                data-testid="grid-add-col"
                aria-label={tr('添加网格列')}
                disabled={grid.columns >= 64}
                onClick={() => editGridTrack('col', 'insert', grid.columns, '增加网格列')}
              >＋</button>
            </div>
          </div>
          <div
            className="grid-track-header-controls grid-track-header-anchor"
            data-testid="grid-row-header-controls"
            style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${rowAnchor.x}px, ${rowAnchor.y}px, 0)`, pointerEvents: 'none', background: 'transparent', border: 0, boxShadow: 'none', padding: 0 }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {Array.from({ length: grid.rows }, (_, row) => {
              const track = nodeLayout.gridRows?.[row] ?? defaultRow
              const center = screen({ x: 0, y: grid.rowPositions[row] + grid.rowSizes[row] / 2 })
              const label = formatGridTrackPill(track)
              return (
                <div
                  key={`grid-row-track-${row}`}
                  className="grid-track-pill-group"
                  data-testid={`grid-row-track-${row}`}
                  style={{ position: 'absolute', left: 0, top: 0, transform: `translate3d(${center.x - 4 - rowAnchor.x}px, ${center.y - rowAnchor.y}px, 0) translate(-100%, -50%)`, pointerEvents: 'auto' }}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="grid-track-pill"
                    data-testid={`grid-row-track-pill-${row}`}
                    data-track-mode={track.mode}
                    aria-label={`${tr('行轨道')} ${row + 1}: ${label}`}
                    title={label}
                    onClick={() => updateGrid(cycleGridTrack(nodeLayout, 'row', row, grid.rows, grid.rowSizes), '切换网格轨道尺寸')}
                  >{label}</button>
                  <button
                    type="button"
                    className="grid-track-action"
                    data-testid={`grid-insert-row-${row}`}
                    aria-label={tr('在此行前插入行')}
                    disabled={grid.rows >= 64}
                    onClick={() => editGridTrack('row', 'insert', row, '插入网格行')}
                  >＋</button>
                  <button
                    type="button"
                    className="grid-track-action"
                    data-testid={`grid-remove-row-${row}`}
                    aria-label={tr('删除此行')}
                    disabled={grid.rows <= 1}
                    onClick={() => editGridTrack('row', 'remove', row, '移除网格行')}
                  >−</button>
                </div>
              )
            })}
            <div
              className="grid-track-pill-group grid-track-append-group"
              data-testid="grid-row-append-controls"
              style={{ position: 'absolute', left: 0, top: 0, transform: 'translate3d(0, 0, 0) translate(0, -50%)', pointerEvents: 'auto' }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="grid-track-action"
                data-testid="grid-add-row"
                aria-label={tr('添加网格行')}
                disabled={grid.rows >= 64}
                onClick={() => editGridTrack('row', 'insert', grid.rows, '增加网格行')}
              >＋</button>
            </div>
          </div>
        </>
      )
    })()}
    {visible&&gridReadout&&(()=>{
      const p=screen(gridReadout.point)
      return <div className="layout-handle-capsule" data-testid="grid-divider-readout" style={{left:0,top:0,transform:`translate3d(${Math.max(8,Math.min(p.x+10,Math.max(8,size.width-160)))}px, ${Math.max((uiMode==='sketch'?60:8)+(panel.rulers?20:0)+28,Math.min(p.y-28,Math.max(36,size.height-28-8-(uiMode==='figma'?64:0))))}px, 0) translate(10px, -28px)`}}>{gridReadout.text}</div>
    })()}
    {visible&&capsuleText&&capsulePoint&&<div className="layout-handle-capsule" data-testid="layout-value-capsule" style={{left:0,top:0,transform:`translate3d(${Math.max(8,Math.min(capsulePoint.x+10,Math.max(8,size.width-64)))}px, ${Math.max((uiMode==='sketch'?60:8)+(panel.rulers?20:0)+28,Math.min(capsulePoint.y-28,Math.max(36,size.height-28-8-(uiMode==='figma'?64:0))))}px, 0) translate(10px, -28px)`}}>{capsuleText}</div>}
    {visible&&input&&(()=>{
      const anchor=handleScreenPoint(input.handle)??screen(input.handle.point)
      const rulerInset=panel.rulers?20:0
      const minLeft=8+rulerInset
      const minTop=(uiMode==='sketch'?60:8)+rulerInset
      const popW=210,popH=46
      const left=Math.max(minLeft,Math.min(anchor.x+12,Math.max(minLeft,size.width-popW-8)))
      const top=Math.max(minTop,Math.min(anchor.y+12,Math.max(minTop,size.height-popH-8-(uiMode==='figma'?64:0))))
      return <div ref={inputPopover} className="layout-handle-input" style={{left:0,top:0,transform:`translate3d(${left}px, ${top}px, 0)`}} onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}>
        <NumberField autoFocus label={inputProperty?'间距':'内边距'}
          value={inputProperty?nodeLayout[inputProperty]:nodeLayout.padding[input.handle.padding!]}
          min={inputMin} max={LAYOUT_GAP_LIMIT}
          clampMinimum={!!inputProperty && inputMin===0}
          onChange={value=>{
            const layout = adjustLayoutHandle(nodeLayout, {...input.handle,value}, 0, {
              alt:input.alt, shift:input.shift, ctrl:true, gapMin:inputMin, paddingMode,
            })
            const unbound = unbindBindingsPatch(n, layoutHandleBindingPaths(input.handle, { alt: input.alt, shift: input.shift, paddingMode }))
            runUtilityAction(editor,CanvasAction.layoutHandle,ActionSource.properties,()=>editor.update([nodeId],{layout,...unbound},'设置自动布局'))
          }}
          onSubmit={()=>setInput(null)}
          onCancel={()=>setInput(null)}/>
        <button type="button" onClick={()=>setInput(null)}>{tr('完成')}</button>
      </div>
    })()}
    <SketchScrollViewportHandles editor={editor} view={view} size={size} visible={visible} uiMode={uiMode}/>
  </div>
}
export const CanvasLayoutHandles = memo(CanvasLayoutHandlesImpl, (prev, next) =>
  prev.editor === next.editor &&
  prev.visible === next.visible &&
  prev.uiMode === next.uiMode &&
  prev.view.x === next.view.x &&
  prev.view.y === next.view.y &&
  prev.view.zoom === next.view.zoom &&
  prev.size.width === next.size.width &&
  prev.size.height === next.size.height &&
  prev.dropTargetCell?.columnStart === next.dropTargetCell?.columnStart &&
  prev.dropTargetCell?.rowStart === next.dropTargetCell?.rowStart &&
  prev.stackDrop === next.stackDrop
)
