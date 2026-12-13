import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { SketchCanvasOverlay } from './SketchCanvasOverlay'
import { sketchOverlay } from './sketch-overlay'
import { jumpToNode } from './canvas-navigation'
import { activeSketchFrameOrder, autoLinkLabel, isSketchAutoLink, nextSketchFrame } from './sketch-auto-link'
import { setSketchNavigation, sketchNavigationIndex, sketchPrimaryInteraction, sketchWireSources } from './sketch-prototype-actions'
import { ArrowRight, ArrowLeft, Play, Plus } from 'lucide-react'
import type { Editor } from './engine'
import { screenToWorld, worldToScreen, type CanvasCamera, type CanvasSize } from './canvas-camera'
import { apply, inverse, type SceneEntry } from './geometry'
import type { DesignDocument, Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { prototypeArrowPoints } from './canvas-navigation'
import { addPrototypeFlow, outerPrototypeFrame, prototypeFlowsOnPage } from './prototype-flows'

export function PrototypeFlowBadges({ document, page, entries, view, size, locale, onPreview }: {
  document: DesignDocument; page: string; entries: readonly SceneEntry[]; view: CanvasCamera
  size: CanvasSize; locale: string; onPreview: (startNode: string) => void
}) {
  const flows = useMemo(() => prototypeFlowsOnPage(document, page), [document, page])
  if (!flows.length) return null
  return <div className="prototype-wire-layer">
    {flows.map(flow => {
      const entry = entries.find(entry => entry.id === flow.startNode && !entry.hidden)
      if (!entry) return null
      const point = worldToScreen(view, entry.bounds)
      const end = point.x + entry.bounds.width * view.zoom
      const bottom = point.y + entry.bounds.height * view.zoom
      if (end < 0 || point.x > size.width || bottom < 0 || point.y > size.height) return null
      const left = Math.max(4, Math.min(point.x, Math.max(4, size.width - 145)))
      const top = point.y < 36
        ? Math.max(8, Math.min(bottom - 28, Math.max(8, point.y + 18)))
        : Math.min(point.y - 35, Math.max(8, size.height - 32))
      const label = locale === 'en' ? `Preview ${flow.name}` : `预览 ${flow.name}`
      return <button key={flow.id} type="button" className="prototype-flow-badge" data-testid="prototype-flow-badge"
        aria-label={label} title={label} style={{ left, top }} onClick={() => onPreview(flow.startNode)}>
        <Play size={11} aria-hidden="true" /><span>{flow.name}</span>
      </button>
    })}
  </div>
}

type WirePress = { pointer: number; origin: Point; session: number; revision: number; moved: boolean }

/** The handle owns pointer input until release. The wire and target outline
 * are transient canvas chrome and never enter the rendering document. */
export function PrototypeWire({ editor, entries, view, locale, sketch = false, overlayPreview = false }: {
  overlayPreview?: boolean; sketch?: boolean; editor: Editor; entries: readonly SceneEntry[]; view: CanvasCamera; locale: string
}) {
  const { doc, page, selection } = editor.state
  const armed = sketch && !!editor.state.sketchWire
  const selected = selection.length === 1 || armed ? selection[0] : undefined
  const source = selected ? entries.find(entry => entry.id === selected && !entry.hidden && !entry.locked) : undefined
  const node = source && doc.nodes[source.id]
  const usable = node && (!sketch || node.kind !== 'section') && node.kind !== 'slice' && !node.instanceOrigin
  const layer = useRef<HTMLDivElement>(null)
  const choiceSelect = useRef<HTMLSelectElement>(null)
  const press = useRef<WirePress | null>(null)
  const ignoreMouseClick = useRef(false)
  const [preview, setPreview] = useState<{ point: Point; target?: SceneEntry } | null>(null)
  const [choosing, setChoosing] = useState(false)
  useEffect(() => {
    if (!choosing) return
    const outside = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null
      if (choiceSelect.current?.contains(target)) return
      setChoosing(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [choosing])
  const targets = useMemo(() => {
    if (!source) return []
    const parents = editor.parentMap(doc)
    return entries.filter(entry => entry.id !== selected && !entry.hidden &&
      doc.nodes[entry.id]?.kind === 'frame' && !doc.nodes[entry.id].instanceOrigin &&
      outerPrototypeFrame(doc, entry.id, parents) === entry.id)
  }, [doc, editor, entries, selected, !!source])
  const clear = () => { press.current = null; setPreview(null) }
  useEffect(() => {
    clear()
    setChoosing(false)
  }, [editor, editor.sessionGeneration, editor.state.version, page, selected, armed, sketch])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (!press.current && !choosing)) return
      event.preventDefault()
      event.stopPropagation()
      ignoreMouseClick.current = !!press.current
      clear()
      setChoosing(false)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [choosing])
  if (!source || !usable) return null
  const outer = sketch ? outerPrototypeFrame(doc, source.id, editor.parentMap(doc)) : undefined
  const frame = outer && entries.find(entry => entry.id === outer)
  const rtl=sketch && activeSketchFrameOrder()==='rtl'
  const shortcuts = frame ? (['back', 'automatic'] as const).map(mode => {
    const right = (mode === 'automatic') !== rtl
    const corner = worldToScreen(view, { x: frame.bounds.x + (right ? frame.bounds.width : 0), y: frame.bounds.y })
    return { mode, right, point: { x: corner.x + (right ? 10 : -10), y: corner.y - 11 } }
  }) : []
  const shortcutAt = (point: Point) => shortcuts.find(({ point: button }) =>
    Math.hypot(button.x - point.x, button.y - point.y) <= 12)
  const existing = sketch ? sketchPrimaryInteraction(doc.prototype?.interactions[source.id], source.id) : undefined
  const action = existing?.actions[sketchNavigationIndex(existing)]
  const targetId = isSketchAutoLink(action, source.id) ? nextSketchFrame(doc, source.id) : action?.target
  const end = targetId && !armed ? targets.find(entry => entry.id === targetId) : undefined
  const left = rtl && isSketchAutoLink(action,source.id)
  const head = end && worldToScreen(view, { x: end.bounds.x + (left ? end.bounds.width : 0), y: end.bounds.y + end.bounds.height / 2 })
  const from = worldToScreen(view, { x: source.bounds.x + (left ? 0 : source.bounds.width), y: source.bounds.y + source.bounds.height / 2 })
  const position = (event: PointerEvent) => {
    const box = layer.current!.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  const frontToBack = [...targets].reverse()
  const match = (point: Point) => {
    const world = screenToWorld(view, point)
    return frontToBack.find(entry => {
      if (world.x < entry.bounds.x || world.y < entry.bounds.y ||
          world.x > entry.bounds.x + entry.bounds.width || world.y > entry.bounds.y + entry.bounds.height) return false
      const local = apply(inverse(entry.matrix), world)
      const frame = doc.nodes[entry.id]
      return local.x >= 0 && local.y >= 0 && local.x <= frame.width && local.y <= frame.height
    })
  }
  const generation = editor.sessionGeneration
  const link = (target: string, expected?: WirePress, relative?: 'back' | 'automatic') => {
    if (editor.state.doc !== doc || editor.state.page !== page || editor.state.selection[0] !== source.id ||
        editor.interactionActive || editor.state.busy || !relative && !targets.some(entry => entry.id === target) ||
        expected && (editor.sessionGeneration !== expected.session || editor.state.version !== expected.revision) ||
        !commitPendingEdits(editor)) return
    if (editor.state.doc !== doc || editor.sessionGeneration !== generation || editor.state.page !== page ||
        editor.state.selection !== selection) return
    if (sketch) {
      const ids = sketchWireSources(editor)
      if (!ids.length || ids.includes(target)) return
      editor.change('连接原型画框', draft => setSketchNavigation(draft, ids, relative ? null : target, relative === 'automatic'))
      editor.set({ sketchWire: false })
      return
    }
    editor.change('连接原型画框', draft => {
      const prototype = draft.prototype ??= { interactions: {} }
      const existing = prototype.interactions[source.id] ??= []
      if (existing.some(event => event.trigger === 'click' && !event.condition &&
        event.actions.some(action => action.kind === 'navigate' && action.target === target))) return
      const start = outerPrototypeFrame(draft, source.id)
      if (start && !draft.nodes[start].locked && prototypeFlowsOnPage(draft, page).length === 0)
        addPrototypeFlow(draft, page, start)
      existing.push({ trigger: 'click', actions: [{ kind: 'navigate', target, transitionStyle: 'none' }] })
    })
  }
  const drop = (point: Point, expected?: WirePress) => {
    const shortcut = shortcutAt(point)
    if (shortcut) { link('', expected, shortcut.mode); return }
    const target = match(point)
    if (target) link(target.id, expected)
    else if (armed) editor.set({ sketchWire: false })
  }
  const quick = preview && shortcutAt(preview.point)
  const to = quick?.point ?? (preview?.target ? worldToScreen(view, {
    x: preview.target.bounds.x, y: preview.target.bounds.y + preview.target.bounds.height / 2,
  }) : preview?.point)
  const bend = to ? (left ? -1 : 1) * Math.max(18, Math.abs(from.x - to.x) * 0.45) : 0
  const outline = quick ? undefined : preview?.target?.bounds
  const en = locale === 'en'
  const label = en ? 'Connect prototype' : '连接原型'
  return <div ref={layer} className="prototype-wire-layer">
    {sketch && overlayPreview && !armed && !preview && frame && targetId &&
      sketchOverlay(doc, doc.nodes[targetId]) && <SketchCanvasOverlay key={source.id + targetId} editor={editor}
        source={source} frame={frame} target={targetId} view={view} locale={locale} />}
    {armed && <div data-testid="sketch-wire-target" className="sketch-wire-target"
      onPointerMove={event => {
        const point = position(event)
        setPreview({ point, target: match(point) })
      }}
      onPointerDown={event => { event.preventDefault(); event.stopPropagation() }}
      onPointerUp={event => {
        event.stopPropagation()
        if (event.button !== 0 || !editor.state.sketchWire) return
        drop(position(event))
      }} onDoubleClick={event => event.stopPropagation()} />}
    {to && <svg className="prototype-wire-preview" aria-hidden="true">
      <path d={`M${from.x} ${from.y} C${from.x+bend} ${from.y} ${to.x-bend} ${to.y} ${to.x} ${to.y}`} />
      <polygon data-testid="prototype-wire-arrow" points={prototypeArrowPoints(to, { x: from.x + bend, y: from.y }, 1).map(point => `${point.x},${point.y}`).join(' ')} />
      {outline && <rect x={outline.x*view.zoom+view.x} y={outline.y*view.zoom+view.y}
        width={outline.width*view.zoom} height={outline.height*view.zoom} />}
    </svg>}
    {(armed || press.current?.moved) && shortcuts.map(({ mode, right, point }) => {
      const title = mode === 'back' ? (en ? 'Previous Frame' : '上一个画框')
        : autoLinkLabel(locale)
      return <button key={mode} type="button" className="prototype-wire-handle sketch-wire-shortcut"
        aria-label={title} title={title} data-testid={`sketch-wire-${mode}`} data-active={quick?.mode === mode}
        style={{ left: point.x, top: point.y }} onPointerDown={event => event.stopPropagation()}
        onClick={() => link('', undefined, mode)}>
        {right ? <ArrowRight size={13} /> : <ArrowLeft size={13} />}
      </button>
    })}
    {(head ? [from, head] : [from]).map((anchor, i) => <button type="button" key={i}
      data-testid={i ? 'sketch-wire-head' : 'prototype-wire-handle'} className="prototype-wire-handle"
      aria-label={i ? (en ? 'Edit prototype destination' : '修改原型目标') : label}
      title={i ? (en ? 'Drag to change target' : '拖动以修改目标') : label}
      style={{ left: anchor.x, top: anchor.y }}
      onPointerDown={event => {
        event.stopPropagation()
        if (event.button !== 0 || editor.interactionActive || editor.state.busy || !commitPendingEdits(editor) || editor.state.doc !== doc) return
        event.preventDefault()
        ignoreMouseClick.current = false
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        press.current = { pointer: event.pointerId, origin: position(event), session: editor.sessionGeneration,
          revision: editor.state.version, moved: false }
      }}
      onPointerMove={event => {
        if (press.current?.pointer !== event.pointerId) return
        event.stopPropagation()
        const point = position(event)
        if (!press.current.moved && Math.hypot(point.x-press.current.origin.x, point.y-press.current.origin.y) < 3) return
        press.current.moved = true
        setPreview({ point, target: match(point) })
      }}
      onPointerUp={event => {
        event.stopPropagation()
        const active = press.current
        if (active?.pointer !== event.pointerId) return
        const point = position(event)
        const moved = active.moved || Math.hypot(point.x-active.origin.x, point.y-active.origin.y) >= 3
        ignoreMouseClick.current = moved
        clear()
        if (moved) drop(point, active)
      }}
      onPointerCancel={event => { event.stopPropagation(); clear() }}
      onLostPointerCapture={event => { event.stopPropagation(); clear() }}
      onDoubleClick={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation()
        if (ignoreMouseClick.current && event.detail !== 0) return
        if (i && end && layer.current) {
          const { width, height } = layer.current.getBoundingClientRect()
          jumpToNode(editor, end.id, { width, height })
        } else if (sketch) editor.set({ sketchWire: true })
        else setChoosing(value => !value)
      }}>{i ? <ArrowRight size={13} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}</button>)}
    {choosing && (() => {
      const box = layer.current?.getBoundingClientRect()
      const maxW = box?.width || 800, maxH = box?.height || 600
      const selectW = 160, selectH = 30
      const choiceLeft = Math.max(8, Math.min(from.x + 14, Math.max(8, maxW - selectW - 8)))
      const choiceTop = Math.max(8, Math.min(from.y, Math.max(8, maxH - selectH - 8)))
      return <select ref={choiceSelect} autoFocus className="prototype-wire-choice" style={{ left: choiceLeft, top: choiceTop }}
        aria-label={en ? 'Prototype destination' : '原型目标'} value=""
        onPointerDown={event => event.stopPropagation()}
        onBlur={() => setChoosing(false)}
        onChange={event => {
          const val = event.currentTarget.value
          if (val === '__back__' || val === '__url__') {
            if (editor.state.doc === doc && editor.state.page === page && !editor.interactionActive && !editor.state.busy && commitPendingEdits(editor)) {
              editor.change('添加原型交互', draft => {
                const prototype = draft.prototype ??= { interactions: {} }
                const existing = prototype.interactions[source.id] ??= []
                existing.push({
                  trigger: 'click',
                  actions: [val === '__back__' ? { kind: 'back', transitionStyle: 'none' } : { kind: 'open-link', url: 'https://example.com', openInNewTab: true }],
                })
              })
            }
          } else {
            link(val)
          }
          setChoosing(false)
        }}>
        <option value="" disabled>{en ? 'Choose action or frame' : '选择画框或动作'}</option>
        {targets.map(entry => <option key={entry.id} value={entry.id}>{doc.nodes[entry.id].name}</option>)}
        <option value="__back__">{en ? 'Back' : '返回上一页'}</option>
        <option value="__url__">{en ? 'Open URL' : '打开链接'}</option>
      </select>
    })()}
  </div>
}
