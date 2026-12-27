import type { KeyboardEvent, PointerEvent } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { apply, tryInverse } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import type { DesignNode, Matrix, Point } from './model'
import { fadeGeometry, insertFadeStop, type FadeHandle } from './sketch-fade-geometry'

export function SketchFadeHandles({ editor, node, matrix, zoom, selected, world, begin, origin }: {
  editor: Editor; node: DesignNode; matrix: Matrix; zoom: number; selected: number
  world: (e: PointerEvent) => Point
  begin: (e: PointerEvent, handle: FadeHandle, index: number) => void
  origin?: Point
}) {
  useEditorReadOnly(editor)
  const fade = node.sketchFade
  if (!fade) return null
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const geometry = fadeGeometry(fade, node)
  const point = (t: number) => {
    const p = apply(matrix, geometry.point(t))
    return ox || oy ? { x: p.x - ox, y: p.y - oy } : p
  }
  const a = point(0), b = point(1)
  const rawC = apply(matrix, geometry.normal(fade.ellipse || 1))
  const c = ox || oy ? { x: rawC.x - ox, y: rawC.y - oy } : rawC
  const angle = Math.atan2(b.y - a.y, b.x - a.x)
  const activate = (stop: number) => editor.set({ sketchFadeEdit: { id: node.id, stop } })
  const canEditFade = () => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
    const doc = editor.state.doc
    if (doc.nodes[node.id] !== node) return false
    if (isProtectedPage(doc, editor.state.page)) return false
    const parents = editor.parentMap(doc)
    if (protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents)) !== null) return false
    return !isEffectivelyLocked(doc, node.id, parents)
  }
  const isPrimaryPointer = (e: PointerEvent) => e.button === 0 && e.isPrimary !== false
  const handle = (key: FadeHandle, p: Point) =>
    <circle data-testid={key} cx={p.x} cy={p.y} r={5.5 / zoom} fill="#fff" stroke="#24252b"
      strokeWidth={1.25 / zoom} cursor="move" onPointerDown={e => {
        if (!isPrimaryPointer(e)) return
        if (!canEditFade()) { e.stopPropagation(); return }
        begin(e, key, 0)
      }}/>
  const handleStopKeyDown = (event: KeyboardEvent<SVGGElement>, index: number) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    if (!canEditFade() || !commitPendingEdits(editor) || !canEditFade()) return
    const delta = (event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1) * (event.shiftKey ? 0.1 : 0.01)
    const next = structuredClone(fade)
    const targetStop = next.stops[index]
    if (!targetStop) return
    const min = index > 0 ? next.stops[index - 1].position : 0
    const max = index + 1 < next.stops.length ? next.stops[index + 1].position : 1
    const updated = Math.max(min, Math.min(max, Number((targetStop.position + delta).toFixed(4))))
    if (updated === targetStop.position) return
    targetStop.position = updated
    editor.updateProperties([node.id], target => { target.sketchFade = next }, '调整渐隐色标')
    activate(index)
  }
  return <g data-sketch-fade-handles={node.id}>
    {fade.radial && <>
      <circle cx={0} cy={0} r={1} fill="none" stroke="#595bff" strokeWidth={1}
        vectorEffect="non-scaling-stroke" pointerEvents="none"
        transform={`matrix(${b.x - a.x} ${b.y - a.y} ${c.x - a.x} ${c.y - a.y} ${a.x} ${a.y})`} />
      {handle('fade-aspect', c)}
    </>}
    {['#fff', '#30303a', 'transparent'].map((color, i) => <line key={color} x1={a.x} x2={b.x} y1={a.y} y2={b.y}
      stroke={color} strokeWidth={[3, 1, 10][i] / zoom} pointerEvents={i === 2 ? 'stroke' : 'none'}
      cursor="copy" data-testid={i === 2 ? 'fade-line' : undefined}
      onPointerDown={event => {
        if (!isPrimaryPointer(event)) return
        event.stopPropagation()
        if (!canEditFade() || !commitPendingEdits(editor) || !canEditFade()) return
        const inv = tryInverse(matrix)
        if (!inv) return
        const local = apply(inv, world(event))
        if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return
        const t = geometry.project(local.x - geometry.start.x, local.y - geometry.start.y)
        if (!Number.isFinite(t)) return
        const next = structuredClone(fade)
        const index = insertFadeStop(next, t)
        if (index < 0) return
        if (next.stops.length !== fade.stops.length)
          editor.updateProperties([node.id], target => { target.sketchFade = next }, '添加渐隐色标')
        activate(index)
      }}/>)}
    {handle('fade-from', a)}{handle('fade-to', b)}
    {fade.stops.map((stop, index) => {
      const p = point(stop.position)
      const x = p.x + Math.sin(angle) * 14 / zoom, y = p.y - Math.cos(angle) * 14 / zoom
      return <g key={index} cursor="grab" tabIndex={0} role="slider"
        aria-label={`Fade stop ${index + 1}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(stop.position * 100)}
        onFocus={() => activate(index)}
        onKeyDown={event => handleStopKeyDown(event, index)}
        onPointerDown={event => {
          if (!isPrimaryPointer(event)) return
          if (!canEditFade()) { event.stopPropagation(); return }
          activate(index)
          begin(event, 'fade-stop', index)
        }}>
        <line x1={x} y1={y} x2={p.x} y2={p.y} stroke="#474752" strokeWidth={1 / zoom} pointerEvents="none"/>
        <circle data-testid={`fade-stop-${index}`} cx={x} cy={y} r={6 / zoom}
          fill="#fff" stroke={selected === index ? '#595bff' : '#454550'} strokeWidth={(selected === index ? 2 : 1) / zoom}/>
        <circle cx={x} cy={y} r={4 / zoom} fill="#595bff" fillOpacity={stop.alpha} pointerEvents="none"/>
      </g>
    })}
  </g>
}
