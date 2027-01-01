import { AppSelect } from './AppSelect'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { isProtectedPage } from './protected-node'
import { SketchCanvasOverlay } from './SketchCanvasOverlay'
import { FigmaCanvasOverlay } from './FigmaCanvasOverlay'
import { sketchOverlay } from './sketch-overlay'
import { jumpToNode } from './canvas-navigation'
import { activeSketchFrameOrder, autoLinkLabel, isSketchAutoLink, nextSketchFrame } from './sketch-auto-link'
import { removeSketchNavigation, setSketchNavigation, sketchNavigationIndex, sketchPrimaryInteraction, sketchWireSources } from './sketch-prototype-actions'
import { ArrowRight, ArrowLeft, Play, Plus } from 'lucide-react'
import type { Editor } from './engine'
import { screenToWorld, worldToScreen, type CanvasCamera, type CanvasSize } from './canvas-camera'
import { apply, inverse, type SceneEntry } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, Matrix, Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { prototypeArrowPoints } from './canvas-navigation'
import { addPrototypeFlow, hasComponentSetAncestor, outerPrototypeFrame, prototypeFlowsOnPage } from './prototype-flows'
import { editablePrototypeWireInteractions, prototypeCanvasInteractions, removePrototypeCanvasAction } from './prototype'
import { useInterfacePreferences } from './interface-preference'

export const PrototypeFlowBadges = memo(function PrototypeFlowBadges({ document, page, entries, entryById, view, size, locale, onPreview, sketch = false }: {
  document: DesignDocument; page: string; entries: readonly SceneEntry[]; entryById?: ReadonlyMap<string, SceneEntry>; view: CanvasCamera
  size: CanvasSize; locale: string; onPreview: (startNode: string) => void; sketch?: boolean
}) {
  const flows = useMemo(() => prototypeFlowsOnPage(document, page), [document, page])
  const byId = useMemo(() => entryById ?? new Map(entries.map(entry => [entry.id, entry])), [entryById, entries])
  if (!flows.length) return null
  return <div className="prototype-wire-layer">
    {flows.map(flow => {
      const entry = byId.get(flow.startNode)
      if (!entry || entry.hidden) return null
      const point = worldToScreen(view, entry.bounds)
      const end = point.x + entry.bounds.width * view.zoom
      const bottom = point.y + entry.bounds.height * view.zoom
      if (end < 0 || point.x > size.width || bottom < 0 || point.y > size.height) return null
      const left = Math.max(4, Math.min(point.x, Math.max(4, size.width - 145)))
      const top = point.y < 36
        ? Math.max(8, Math.min(bottom - 28, Math.max(8, point.y + 18)))
        : Math.min(point.y - 35, Math.max(8, size.height - 32))
      const label = locale === 'en' ? `Preview ${flow.name}` : `预览 ${flow.name}`
      return <button key={flow.id} type="button" className={sketch ? 'prototype-flow-badge sketch-flow-capsule' : 'prototype-flow-badge'}
        data-testid="prototype-flow-badge" aria-label={label} title={label} style={{ left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)` }} onClick={() => onPreview(flow.startNode)}>
        <Play size={11} aria-hidden="true" /><span>{flow.name}</span>
      </button>
    })}
  </div>
})

type WireEdge = 'right' | 'bottom' | 'left' | 'top'
const WIRE_EDGES: readonly WireEdge[] = ['right', 'bottom', 'left', 'top']

function edgeAnchorScreen(view: CanvasCamera, bounds: { x: number; y: number; width: number; height: number }, edge: WireEdge): Point {
  if (edge === 'top') return worldToScreen(view, { x: bounds.x + bounds.width / 2, y: bounds.y })
  if (edge === 'bottom') return worldToScreen(view, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height })
  if (edge === 'left') return worldToScreen(view, { x: bounds.x, y: bounds.y + bounds.height / 2 })
  return worldToScreen(view, { x: bounds.x + bounds.width, y: bounds.y + bounds.height / 2 })
}

function wireCurveControls(edge: WireEdge, from: Point, to: Point): { c1: Point; c2: Point } {
  const dist = Math.max(18, Math.hypot(to.x - from.x, to.y - from.y) * 0.42)
  if (edge === 'top') return { c1: { x: from.x, y: from.y - dist }, c2: { x: to.x, y: to.y + dist * 0.5 } }
  if (edge === 'bottom') return { c1: { x: from.x, y: from.y + dist }, c2: { x: to.x, y: to.y - dist * 0.5 } }
  if (edge === 'left') return { c1: { x: from.x - dist, y: from.y }, c2: { x: to.x + dist, y: to.y } }
  return { c1: { x: from.x + dist, y: from.y }, c2: { x: to.x - dist, y: to.y } }
}

type WirePress = {
  pointer: number; origin: Point; session: number; revision: number; moved: boolean
  sourceId: string; edge: WireEdge; head: boolean; target?: HTMLElement
  eventIndex?: number; actionIndex?: number
}

/** The handle owns pointer input until release. The wire and target outline
 * are transient canvas chrome and never enter the rendering document. */
export const PrototypeWire = memo(function PrototypeWire({ editor, entries, entryById, view, locale, sketch = false, overlayPreview = false, designWireOnly = false, hoverId = null, selection: selectionProp, sketchWire: sketchWireProp, selectedLinkId, onWireLinked }: {
  selectedLinkId?: string | null
  overlayPreview?: boolean; sketch?: boolean; designWireOnly?: boolean; editor: Editor; entries: readonly SceneEntry[]; entryById?: ReadonlyMap<string, SceneEntry>
  view: CanvasCamera; locale: string; hoverId?: string | null; selection?: readonly string[]; sketchWire?: boolean
  onWireLinked?: (sourceId: string, eventIndex: number, actionIndex: number) => void
}) {
  const { sketchPrototypeColor } = useInterfacePreferences()
  const { doc, page } = editor.state
  const readOnly = editor.readOnly || isProtectedPage(doc, page)
  const selection = selectionProp ?? editor.state.selection
  const armed = !readOnly && sketch && (sketchWireProp ?? !!editor.state.sketchWire)
  const byId = useMemo(() => entryById ?? new Map(entries.map(entry => [entry.id, entry])), [entryById, entries])
  const isUsableEntry = (id: string | null | undefined): SceneEntry | undefined => {
    if (!id) return undefined
    const entry = byId.get(id)
    if (!entry || entry.hidden || entry.locked) return undefined
    const n = doc.nodes[entry.id]
    if (!n || (sketch && n.kind === 'section') || n.kind === 'slice') return undefined
    return entry
  }
  const layer = useRef<HTMLDivElement>(null)
  const choiceWrap = useRef<HTMLDivElement>(null)
  const choiceSelect = useRef<HTMLButtonElement>(null)
  const press = useRef<WirePress | null>(null)
  const ignoreMouseClick = useRef(false)
  const [preview, setPreview] = useState<{ point: Point; target?: SceneEntry; edge: WireEdge } | null>(null)
  const [choosing, setChoosing] = useState<{ sourceId: string; edge: WireEdge } | null>(null)
  const [pinnedHoverId, setPinnedHoverId] = useState<string | null>(null)
  const selectedId = selection.length === 1 || armed ? selection[0] : undefined
  const activeSourceId = press.current?.sourceId
    ?? (armed ? selection[0] : undefined)
    ?? choosing?.sourceId
    ?? (designWireOnly ? selectedId
      : (pinnedHoverId && isUsableEntry(pinnedHoverId) ? pinnedHoverId : undefined)
        ?? (hoverId && isUsableEntry(hoverId) ? hoverId : undefined)
        ?? selectedId)
  const source = isUsableEntry(activeSourceId)
  useEffect(() => {
    if (!choosing) return
    choiceSelect.current?.focus({ preventScroll: true })
    const outside = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null
      if (choiceWrap.current?.contains(target)) return
      if (target instanceof Element && target.closest('.app-select-menu')) return
      setChoosing(null)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [choosing])
  const targets = useMemo(() => {
    if (!source) return []
    const parents = editor.parentMap(doc)
    const variantOwnerOf = (nodeId: string): { variantId: string; setId: string } | null => {
      for (let at: string | undefined = nodeId; at; at = parents.get(at)) {
        const cur = doc.nodes[at]
        const parentId = parents.get(at)
        if (cur?.component && parentId && doc.nodes[parentId]?.componentSet) return { variantId: at, setId: parentId }
      }
      return null
    }
    const srcVariant = variantOwnerOf(source.id)
    return entries.filter(entry => {
      if (entry.id === source.id || entry.hidden) return false
      const node = doc.nodes[entry.id]
      if (!node || node.instanceOrigin || node.kind === 'slice' || node.componentSet) return false
      if (node.kind === 'section') return !sketch
      const dstVariant = variantOwnerOf(entry.id)
      if (dstVariant) {
        return !sketch && !!node.component && !!srcVariant &&
          srcVariant.setId === dstVariant.setId && srcVariant.variantId !== dstVariant.variantId
      }
      const outer = outerPrototypeFrame(doc, entry.id, parents)
      if (node.kind === 'frame') return outer === entry.id
      return sketch && !outer
    })
  }, [doc, editor, entries, sketch, source?.id])
  const clear = useCallback(() => {
    const active = press.current
    press.current = null
    if (active?.target) {
      try {
        if (active.target.hasPointerCapture?.(active.pointer)) active.target.releasePointerCapture(active.pointer)
      } catch (error) {
        void error
      }
    }
    setPreview(null)
  }, [])
  useEffect(() => {
    clear()
    setChoosing(null)
    setPinnedHoverId(null)
  }, [clear, editor, editor.sessionGeneration, editor.state.version, page, selectedId, armed, sketch, readOnly])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape' || (!press.current && !choosing)) return
      event.preventDefault()
      event.stopPropagation()
      ignoreMouseClick.current = !!press.current
      clear()
      setChoosing(null)
    }
    const onBlur = () => {
      if (!press.current) return
      ignoreMouseClick.current = true
      clear()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [choosing, clear])
  if (readOnly || !source) return null
  const outer = sketch ? outerPrototypeFrame(doc, source.id, editor.parentMap(doc)) : undefined
  const frame = outer ? byId.get(outer) : undefined
  const rtl = sketch && activeSketchFrameOrder() === 'rtl'
  const shortcuts = frame ? (['back', 'automatic'] as const).map(mode => {
    const right = (mode === 'automatic') !== rtl
    const corner = worldToScreen(view, { x: frame.bounds.x + (right ? frame.bounds.width : 0), y: frame.bounds.y })
    return { mode, right, point: { x: corner.x + (right ? 10 : -10), y: corner.y - 11 } }
  }) : []
  const shortcutAt = (point: Point) => shortcuts.find(({ point: button }) =>
    Math.hypot(button.x - point.x, button.y - point.y) <= 12)
  let figmaLink: { eventIndex: number; actionIndex: number; targetId: string } | undefined
  if (!sketch) {
    const events = prototypeCanvasInteractions(doc, source.id, true) ?? []
    for (let eventIndex = 0; eventIndex < events.length && !figmaLink; eventIndex++) {
      const event = events[eventIndex]
      for (let actionIndex = 0; actionIndex < event.actions.length; actionIndex++) {
        const candidate = event.actions[actionIndex]
        if (candidate.target && ['navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'scroll-to'].includes(candidate.kind) && doc.nodes[candidate.target]) {
          figmaLink = { eventIndex, actionIndex, targetId: candidate.target }
          break
        }
      }
    }
  }
  const existing = sketch ? sketchPrimaryInteraction(doc.prototype?.interactions[source.id], source.id) : undefined
  const action = existing?.actions[sketchNavigationIndex(existing)]
  const targetId = sketch
    ? (isSketchAutoLink(action, source.id) ? nextSketchFrame(doc, source.id) : action?.target)
    : figmaLink?.targetId
  const endEntry = targetId && !armed ? (sketch ? targets.find(entry => entry.id === targetId) : byId.get(targetId)) : undefined
  const end = endEntry && !endEntry.hidden ? endEntry : undefined
  const left = rtl && isSketchAutoLink(action, source.id)
  const primaryEdge: WireEdge = left ? 'left' : 'right'
  const head = end && worldToScreen(view, { x: end.bounds.x + (left ? end.bounds.width : 0), y: end.bounds.y + end.bounds.height / 2 })
  const activeEdge: WireEdge = preview?.edge ?? press.current?.edge ?? choosing?.edge ?? primaryEdge
  const from = edgeAnchorScreen(view, source.bounds, activeEdge)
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
      let inv: Matrix
      try {
        inv = inverse(entry.matrix)
      } catch {
        return false
      }
      const local = apply(inv, world)
      const targetFrame = doc.nodes[entry.id]
      return local.x >= 0 && local.y >= 0 && local.x <= targetFrame.width && local.y <= targetFrame.height
    })
  }
  const generation = editor.sessionGeneration
  const link = (target: string, expected?: WirePress, relative?: 'back' | 'automatic') => {
    if (readOnly) return
    const linkSourceId = expected?.sourceId ?? source.id
    if (editor.state.doc !== doc || editor.state.page !== page ||
        (sketch && editor.state.selection[0] !== linkSourceId) ||
        editor.interactionActive || editor.state.busy || !relative && !targets.some(entry => entry.id === target) ||
        expected && (editor.sessionGeneration !== expected.session || editor.state.version !== expected.revision) ||
        !commitPendingEdits(editor)) return
    if (editor.state.doc !== doc || editor.sessionGeneration !== generation || editor.state.page !== page ||
        (sketch && editor.state.selection !== selection)) return
    if (!doc.nodes[linkSourceId] || isEffectivelyLocked(doc, linkSourceId, editor.parentMap(doc))) return
    if (sketch) {
      const ids = sketchWireSources(editor)
      if (!ids.length || ids.includes(target)) return
      editor.change('连接原型画框', draft => setSketchNavigation(draft, ids, relative ? null : target, relative === 'automatic'))
      editor.set({ sketchWire: false })
      return
    }
    let linkedAt: { eventIndex: number; actionIndex: number } | undefined
    const result = editor.change('连接原型画框', draft => {
      const draftParents = editor.parentMap(draft)
      const variantOwner = (nodeId: string, followInstance: boolean): { variantId: string; setId: string } | null => {
        let at: string | undefined = nodeId
        for (let depth = 0; depth < 128 && at; depth++) {
          const cur: DesignDocument['nodes'][string] | undefined = draft.nodes[at]
          if (!cur) return null
          const parentId = draftParents.get(at)
          const parent = parentId ? draft.nodes[parentId] : undefined
          if (cur.component && parentId && parent?.componentSet) return { variantId: at, setId: parentId }
          at = (followInstance ? cur.instance?.componentId : undefined) || parentId
        }
        return null
      }
      const srcVariant = variantOwner(linkSourceId, true)
      const dstVariant = variantOwner(target, false)
      const sameComponentSet = !!srcVariant && !!dstVariant &&
        srcVariant.setId === dstVariant.setId && srcVariant.variantId !== dstVariant.variantId
      if (expected?.head && expected.eventIndex !== undefined && expected.actionIndex !== undefined) {
        const list = editablePrototypeWireInteractions(draft, linkSourceId)
        const event = list[expected.eventIndex]
        const headAction = event?.actions[expected.actionIndex]
        if (!event || !headAction || headAction.target === target) return
        if (headAction.kind === 'change-to' && (!draft.nodes[target]?.component || (srcVariant && !sameComponentSet))) {
          headAction.kind = 'navigate'
        } else if (headAction.kind !== 'change-to' && sameComponentSet) {
          headAction.kind = 'change-to'
          delete headAction.overlayPosition
          delete headAction.scrollOffset
          delete headAction.alignX
          delete headAction.alignY
          if (headAction.transitionStyle && headAction.transitionStyle !== 'none' && headAction.transitionStyle !== 'dissolve') {
            delete headAction.transitionStyle
          }
        }
        headAction.target = target
        linkedAt = { eventIndex: expected.eventIndex, actionIndex: expected.actionIndex }
        return
      }
      const desiredKind = sameComponentSet ? 'change-to' : 'navigate'
      const existingList = editablePrototypeWireInteractions(draft, linkSourceId)
      const clickIndex = existingList.findIndex(event => event.trigger === 'click' && !event.condition &&
        event.actions.some(act => act.kind === desiredKind))
      const click = clickIndex >= 0 ? existingList[clickIndex] : undefined
      const actionIndex = click?.actions.findIndex(act => act.kind === desiredKind) ?? -1
      const existingAction = actionIndex >= 0 ? click?.actions[actionIndex] : undefined
      if (existingAction) {
        if (existingAction.target === target) return
        existingAction.target = target
        linkedAt = { eventIndex: clickIndex, actionIndex }
        return
      }
      if (!sameComponentSet) {
        const start = outerPrototypeFrame(draft, linkSourceId, draftParents)
        const inComponentSet = !!start && (!!draft.nodes[start]?.componentSet || hasComponentSetAncestor(draft, start, draftParents))
        if (start && !isEffectivelyLocked(draft, start, draftParents) && !inComponentSet && prototypeFlowsOnPage(draft, page).length === 0)
          addPrototypeFlow(draft, page, start)
      }
      existingList.push({ trigger: 'click', actions: [{ kind: desiredKind, target, transitionStyle: 'none' }] })
      linkedAt = { eventIndex: existingList.length - 1, actionIndex: 0 }
    })
    if (result.status === 'committed' && linkedAt && onWireLinked)
      onWireLinked(linkSourceId, linkedAt.eventIndex, linkedAt.actionIndex)
  }
  const drop = (point: Point, expected?: WirePress) => {
    const shortcut = shortcutAt(point)
    if (shortcut) { link('', expected, shortcut.mode); return }
    const target = match(point)
    if (target) link(target.id, expected)
    else if (expected?.head) {
      if (editor.state.doc !== doc || editor.state.page !== page || editor.interactionActive || editor.state.busy ||
          !commitPendingEdits(editor) || editor.state.doc !== doc || editor.sessionGeneration !== generation ||
          editor.state.page !== page || (sketch && editor.state.selection !== selection) || source.locked) return
      if (sketch) {
        const ids = sketchWireSources(editor)
        if (!ids.length) return
        const sources = ids.includes(source.id) ? ids : [source.id]
        editor.change('断开原型连接', draft => { removeSketchNavigation(draft, sources) })
        editor.set({ sketchWire: false })
      } else {
        const eventIndex = expected.eventIndex
        const actionIndex = expected.actionIndex
        if (eventIndex === undefined || actionIndex === undefined) return
        editor.change('断开原型连接', draft => {
          removePrototypeCanvasAction(draft, expected.sourceId, eventIndex, actionIndex, true)
        })
        editor.set({ sketchWire: false })
      }
    } else if (armed) editor.set({ sketchWire: false })
  }
  const quick = preview && shortcutAt(preview.point)
  const to = quick?.point ?? (preview?.target ? worldToScreen(view, {
    x: preview.target.bounds.x, y: preview.target.bounds.y + preview.target.bounds.height / 2,
  }) : preview?.point)
  const curve = to ? wireCurveControls(activeEdge, from, to) : null
  const outline = quick ? undefined : preview?.target?.bounds
  const en = locale === 'en'
  const label = en ? 'Connect prototype' : '连接原型'
  const isHovered = !!(
    (pinnedHoverId && pinnedHoverId === source.id) ||
    (hoverId && hoverId === source.id) ||
    press.current?.sourceId === source.id ||
    choosing?.sourceId === source.id
  )
  // Figma 126 (#8090): avoid permanently plastering 4 large '+' handles around
  // small resting selections (where the bottom handle crowds the dimension pill).
  // Reveal all 4 edges on hover/active drag/chooser; keep only the primary
  // connection edge when resting without hover.
  const visibleEdges: readonly WireEdge[] = designWireOnly
    ? []
    : sketch
      ? (armed ? [primaryEdge] : WIRE_EDGES)
      : (isHovered ? WIRE_EDGES : [primaryEdge])
  const edgeHandles: { key: string; testId: string; edge: WireEdge; point: Point; isHead: boolean }[] = visibleEdges.map(edge => ({
    key: `edge-${edge}`,
    testId: edge === primaryEdge ? 'prototype-wire-handle' : `prototype-wire-handle-${edge}`,
    edge,
    point: edgeAnchorScreen(view, source.bounds, edge),
    isHead: false,
  }))
  if (head) {
    edgeHandles.push({
      key: sketch ? 'sketch-head' : 'figma-head',
      testId: sketch ? 'sketch-wire-head' : 'prototype-wire-head',
      edge: primaryEdge,
      point: head,
      isHead: true,
    })
  }
  const choiceOrigin = choosing ? edgeAnchorScreen(view, source.bounds, choosing.edge) : from
  const overlaySource = !sketch && !designWireOnly && !preview && !choosing && isUsableEntry(selectedId)
  return <div ref={layer} className="prototype-wire-layer" data-wire-source={source.id}>
    {overlaySource && <FigmaCanvasOverlay editor={editor} source={overlaySource} byId={byId}
      selectedLinkId={selectedLinkId} view={view} locale={locale} />}
    {sketch && overlayPreview && !armed && !preview && frame && targetId &&
      sketchOverlay(doc, doc.nodes[targetId]) && <SketchCanvasOverlay key={source.id + targetId} editor={editor}
        source={source} frame={frame} target={targetId} view={view} locale={locale} />}
    {armed && <div data-testid="sketch-wire-target" className="sketch-wire-target"
      onPointerMove={event => {
        const point = position(event)
        setPreview({ point, target: match(point), edge: primaryEdge })
      }}
      onPointerDown={event => { event.preventDefault(); event.stopPropagation() }}
      onPointerUp={event => {
        event.stopPropagation()
        if (event.button !== 0 || !editor.state.sketchWire) return
        drop(position(event))
      }} onDoubleClick={event => event.stopPropagation()} />}
    {to && curve && <svg className="prototype-wire-preview" aria-hidden="true" style={sketch ? { stroke: sketchPrototypeColor } : undefined}>
      <path d={`M${from.x} ${from.y} C${curve.c1.x} ${curve.c1.y} ${curve.c2.x} ${curve.c2.y} ${to.x} ${to.y}`} />
      <polygon data-testid="prototype-wire-arrow" style={sketch ? { fill: sketchPrototypeColor } : undefined} points={prototypeArrowPoints(to, curve.c2, 1).map(point => `${point.x},${point.y}`).join(' ')} />
      {outline && <rect x={outline.x * view.zoom + view.x} y={outline.y * view.zoom + view.y}
        width={outline.width * view.zoom} height={outline.height * view.zoom} />}
    </svg>}
    {(armed || press.current?.moved) && shortcuts.map(({ mode, right, point }) => {
      const title = mode === 'back' ? (en ? 'Previous Frame' : '上一个画框')
        : autoLinkLabel(locale)
      return <button key={mode} type="button" className="prototype-wire-handle sketch-wire-shortcut"
        aria-label={title} title={title} data-testid={`sketch-wire-${mode}`} data-active={quick?.mode === mode}
        style={{ left: 0, top: 0, transform: `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, -50%)` }} onPointerDown={event => event.stopPropagation()}
        onClick={() => link('', undefined, mode)}>
        {right ? <ArrowRight size={13} /> : <ArrowLeft size={13} />}
      </button>
    })}
    {edgeHandles.map(({ key, testId, edge, point: anchor, isHead }) => <button type="button" key={key}
      data-testid={testId} data-wire-edge={edge} data-node-id={source.id}
      data-wire-idle={!sketch && !isHead && !isHovered ? 'true' : undefined}
      className="prototype-wire-handle"
      aria-label={isHead ? (en ? 'Edit prototype destination' : '修改原型目标') : label}
      title={isHead ? (en ? 'Drag to change target' : '拖动以修改目标') : label}
      style={{ left: 0, top: 0, transform: `translate3d(${anchor.x}px, ${anchor.y}px, 0) translate(-50%, -50%)` }}
      onPointerEnter={() => setPinnedHoverId(source.id)}
      onPointerLeave={() => setPinnedHoverId(current => current === source.id ? null : current)}
      onPointerDown={event => {
        event.stopPropagation()
        if (event.button !== 0 || editor.interactionActive || editor.state.busy || !commitPendingEdits(editor) || editor.state.doc !== doc) return
        event.preventDefault()
        ignoreMouseClick.current = false
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        const headLink = isHead && !sketch ? figmaLink : undefined
        press.current = { pointer: event.pointerId, origin: position(event), session: editor.sessionGeneration,
          revision: editor.state.version, moved: false, sourceId: source.id, edge, head: isHead, target: event.currentTarget,
          ...(headLink ? { eventIndex: headLink.eventIndex, actionIndex: headLink.actionIndex } : {}) }
      }}
      onPointerMove={event => {
        if (press.current?.pointer !== event.pointerId) return
        event.stopPropagation()
        const point = position(event)
        if (!press.current.moved && Math.hypot(point.x - press.current.origin.x, point.y - press.current.origin.y) < 3) return
        press.current.moved = true
        setPreview({ point, target: match(point), edge: press.current.edge })
      }}
      onPointerUp={event => {
        event.stopPropagation()
        const active = press.current
        if (active?.pointer !== event.pointerId) return
        const point = position(event)
        const moved = active.moved || Math.hypot(point.x - active.origin.x, point.y - active.origin.y) >= 3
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
        if (isHead && end && layer.current) {
          const { width, height } = layer.current.getBoundingClientRect()
          jumpToNode(editor, end.id, { width, height })
        } else if (sketch) {
          if (editor.state.selection[0] !== source.id) editor.select([source.id])
          editor.set({ sketchWire: true })
        } else {
          setChoosing(value => value?.sourceId === source.id && value.edge === edge ? null : { sourceId: source.id, edge })
        }
      }}>{isHead ? <ArrowRight size={13} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}</button>)}
    {choosing && (() => {
      const box = layer.current?.getBoundingClientRect()
      const maxW = box?.width || 800, maxH = box?.height || 600
      const selectW = 160, selectH = 30
      const choiceLeft = Math.max(8, Math.min(choiceOrigin.x + 14, Math.max(8, maxW - selectW - 8)))
      const choiceTop = Math.max(8, Math.min(choiceOrigin.y, Math.max(8, maxH - selectH - 8)))
      return <div
        ref={choiceWrap}
        className="prototype-wire-choice"
        style={{ left: 0, top: 0, transform: `translate3d(${choiceLeft}px, ${choiceTop}px, 0)` }}
        onPointerDown={event => event.stopPropagation()}
      >
        <AppSelect
          triggerRef={choiceSelect}
          ariaLabel={en ? 'Prototype destination' : '原型目标'}
          value=""
          placeholder={en ? 'Choose action or frame' : '选择画框或动作'}
          options={[
            { value: '', label: en ? 'Choose action or frame' : '选择画框或动作', disabled: true },
            ...targets.map(entry => ({ value: entry.id, label: doc.nodes[entry.id].name })),
            { value: '__back__', label: en ? 'Back' : '返回上一页' },
            { value: '__url__', label: en ? 'Open URL' : '打开链接' },
          ]}
          triggerProps={{
            onBlur: event => {
              if (event.relatedTarget instanceof Element && (choiceWrap.current?.contains(event.relatedTarget) || event.relatedTarget.closest('.app-select-menu'))) return
              setChoosing(null)
            },
          }}
          onChange={val => {
            if (readOnly) { setChoosing(null); return }
            if (val === '__back__' || val === '__url__') {
              if (editor.state.doc === doc && editor.state.page === page && !editor.interactionActive && !editor.state.busy &&
                  commitPendingEdits(editor) && editor.state.doc === doc && editor.sessionGeneration === generation &&
                  editor.state.page === page && doc.nodes[source.id] && !doc.nodes[source.id].locked) {
                let linkedAt: { eventIndex: number; actionIndex: number } | undefined
                const result = editor.change('添加原型交互', draft => {
                  const existingList = editablePrototypeWireInteractions(draft, source.id)
                  existingList.push({
                    trigger: 'click',
                    actions: [val === '__back__' ? { kind: 'back', transitionStyle: 'none' } : { kind: 'open-link', url: 'https://example.com', openInNewTab: true }],
                  })
                  linkedAt = { eventIndex: existingList.length - 1, actionIndex: 0 }
                })
                if (result.status === 'committed' && linkedAt && onWireLinked)
                  onWireLinked(source.id, linkedAt.eventIndex, linkedAt.actionIndex)
              }
            } else {
              link(val)
            }
            setChoosing(null)
          }}
        />
      </div>
    })()}
  </div>
})
