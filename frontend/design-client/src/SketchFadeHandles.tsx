import type { PointerEvent } from 'react'
import type { Editor } from './engine'
import { apply, inverse } from './geometry'
import { commitPendingEdits } from './pending-edits'
import type { DesignNode, Matrix, Point } from './model'
import { fadeGeometry, insertFadeStop, type FadeHandle } from './sketch-fade-geometry'

export function SketchFadeHandles({ editor, node, matrix, zoom, selected, world, begin, origin }: {
  editor: Editor; node: DesignNode; matrix: Matrix; zoom: number; selected: number
  world: (e: PointerEvent) => Point
  begin: (e: PointerEvent, handle: FadeHandle, index: number) => void
  origin?: Point
}) {
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const fade = node.sketchFade!
  const geometry = fadeGeometry(fade, node)
  const point = (t: number) => {
    const p = apply(matrix, geometry.point(t))
    return ox || oy ? { x: p.x - ox, y: p.y - oy } : p
  }
  const a = point(0), b = point(1)
  const rawC = apply(matrix, geometry.normal(fade.ellipse || 1))
  const c = ox || oy ? { x: rawC.x - ox, y: rawC.y - oy } : rawC
  const angle = Math.atan2(b.y-a.y, b.x-a.x)
  const activate = (stop: number) => editor.set({sketchFadeEdit: {id:node.id, stop}})
  const handle = (key: FadeHandle, p: Point) =>
    <circle data-testid={key} cx={p.x} cy={p.y} r={5.5 / zoom} fill="#fff" stroke="#24252b"
      strokeWidth={1.25 / zoom} cursor="move" onPointerDown={e => begin(e,key,0)}/>
  return <g data-sketch-fade-handles={node.id}>
    {fade.radial && <>
      <circle cx={0} cy={0} r={1} fill="none" stroke="#595bff" strokeWidth={1}
        vectorEffect="non-scaling-stroke" pointerEvents="none"
        transform={`matrix(${b.x-a.x} ${b.y-a.y} ${c.x-a.x} ${c.y-a.y} ${a.x} ${a.y})`} />
      {handle('fade-aspect', c)}
    </>}
    {['#fff','#30303a','transparent'].map((color,i) => <line key={color} x1={a.x} x2={b.x} y1={a.y} y2={b.y}
      stroke={color} strokeWidth={[3,1,10][i] / zoom} pointerEvents={i === 2 ? 'stroke' : 'none'}
      cursor="copy" data-testid={i === 2 ? 'fade-line' : undefined}
      onPointerDown={event => {
        event.stopPropagation()
        if (event.button !== 0 || editor.interactionActive || !commitPendingEdits(editor) || editor.state.doc.nodes[node.id] !== node) return
        const local = apply(inverse(matrix), world(event))
        const t = geometry.project(local.x - geometry.start.x, local.y - geometry.start.y)
        const next = structuredClone(fade)
        const index = insertFadeStop(next, t)
        if (index < 0) return
        if (next.stops.length !== fade.stops.length)
          editor.updateProperties([node.id], target => { target.sketchFade = next }, '添加渐隐色标')
        activate(index)
      }}/>)}
    {handle('fade-from', a)}{handle('fade-to', b)}
    {fade.stops.map((stop,index) => {
      const p = point(stop.position)
      const x = p.x + Math.sin(angle)*14/zoom, y = p.y - Math.cos(angle)*14/zoom
      return <g key={index} cursor="grab" onPointerDown={event => {
        activate(index)
        begin(event,'fade-stop',index)
      }}>
        <line x1={x} y1={y} x2={p.x} y2={p.y} stroke="#474752" strokeWidth={1/zoom} pointerEvents="none"/>
        <circle data-testid={`fade-stop-${index}`} cx={x} cy={y} r={6/zoom}
          fill="#fff" stroke={selected === index ? '#595bff' : '#454550'} strokeWidth={(selected === index ? 2 : 1)/zoom}/>
        <circle cx={x} cy={y} r={4/zoom} fill="#595bff" fillOpacity={stop.alpha} pointerEvents="none"/>
      </g>
    })}
  </g>
}
