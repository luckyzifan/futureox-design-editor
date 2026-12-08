import {
  effectivePrototypeInteractions,
  endPrototypeMaintainedTrigger,
  initialPrototype,
  normalizeSafePrototypeUrl,
  prototypeDocument,
  prototypeEase,
  prototypeEvent,
  prototypeFixedViews,
  prototypeFrameView,
  type Interaction,
  type PrototypeMediaRuntime, type SketchOverlayMotion,
} from './prototype'
import { Flag, ChevronLeft, CircleArrowRight, Ellipsis, RotateCcw, X } from 'lucide-react'
import { nestedPrototypeView, nestedPrototypeScroll, nestedPrototypeClip } from './prototype-nested-scroll'
import { layoutSketchOverlay, overlayAlignment, sketchBackdrop, sketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { isSketchFrameFillIncludedInExport } from './export-metadata'
import { TransparentOverlay } from './TransparentOverlay'
import { sketchViewport } from './sketch-prototype-viewport'
import { sketchPreviewFrames } from './sketch-prototype-actions'
import { animation_plan_sample_json } from './generated/design-kernel/design_kernel'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DOMAttributes, type PointerEvent } from 'react'
import { uid, type Bounds, type DesignDocument, type DesignNode } from './model'
import { KernelSurface } from './kernel/Surface'
import { KernelClient } from './kernel/client'
import { desktopBridge } from './desktop'
import {
  encodeDesktopFrames,
  MOTION_PREVIEW_FPS,
  motionPreviewTimes,
  useVideoEncodeAvailable,
} from './motion-video'
import { kernelLayout } from './kernel/picking'
import { allParents, scene } from './geometry'
import { createAnimationBakeSession, kernelBakeRevision, type KernelAnimationBakeSession } from './kernel/bake-session'
import { applyPrototypePointer, normalizePrototypeKey, type PrototypeGesture, type PrototypePointerEvent } from './prototype-triggers'
import { animatePrototypeScroll } from './prototype-scroll'
import { framesNeedLightweightMotion, lightenPrototypeMotion, reducedMotionRequested, startTransitionClock } from './prototype-motion'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { downloadAsset, prototypeTitle, useProfessionalDialogText } from './professional-dialog-messages'
import { prototypeFlowsOnPage } from './prototype-flows'
import {
  computeStickyScreenTop,
  DEVICE_FRAME_PRESETS,
  formatOverlayBackdropCss,
  PRESENTATION_BACKDROPS,
  prototypeStickyViews,
  readOverlayBackdropConfig,
  readPrototypeDevicePreset,
  resolveDeviceFrame,
  type DeviceFramePresetId,
  type PresentationBackdropId,
} from './prototype-presentation'

function buildChangeToBakeDocument(settled: DesignDocument, beforeDoc: DesignDocument, rootId: string): { document: DesignDocument; fromRootId: string } | undefined {
  if (!settled.nodes[rootId] || !beforeDoc.nodes[rootId]) return undefined
  const parents = allParents(settled)
  let pageId = rootId
  while (parents.has(pageId)) pageId = parents.get(pageId)!
  const pageIndex = settled.pages.findIndex(p => p.id === pageId)
  if (pageIndex === -1) return undefined
  const nodes: Record<string, DesignNode> = { ...settled.nodes }
  const cloneSubtree = (id: string): string => {
    const src = beforeDoc.nodes[id]
    const freshId = uid()
    const copy: DesignNode = {
      ...structuredClone(src),
      id: freshId,
      children: src.children.filter(child => !!beforeDoc.nodes[child]).map(cloneSubtree),
    }
    delete copy.instance
    delete copy.instanceOrigin
    delete copy.component
    delete copy.componentSet
    delete copy.componentKey
    delete copy.layout
    delete copy.devStatus
    nodes[freshId] = copy
    return freshId
  }
  const fromRootId = cloneSubtree(rootId)
  nodes[fromRootId] = { ...nodes[fromRootId], visible: false }
  const pages = settled.pages.map((p, idx) => idx === pageIndex ? { ...p, children: [...p.children, fromRootId] } : p)
  return { document: { ...settled, nodes, pages }, fromRootId }
}

export function PrototypePlayer({
  document: liveDocument,
  inline = false,
  sketch = false,
  nativePreview,
  previewNotice,
  startNode,
  pageId: startPage,
  onClose,
  onTogglePresent,
  onOpenExternalLink,
}: {
  document: DesignDocument
  inline?: boolean
  sketch?: boolean
  previewNotice?: string
  nativePreview?: {
    follow: boolean; floating: boolean; page: string
    onFlag: (id: string, enabled: boolean) => void
    onFollow: (enabled: boolean) => void; onFloating: (enabled: boolean) => void
    onCurrent: (id: string) => void; onReveal: (id: string) => void
  }
  startNode?: string
  pageId?: string
  onClose: () => void
  onTogglePresent?: () => void
  onOpenExternalLink?: (link: { url: string; openInNewTab: boolean }) => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const [openingDocument] = useState(liveDocument)
  const [displayMode, setDisplayMode] = useState(() =>
    nativePreview ? sessionStorage.getItem('preview-size') || 'fit' : 'fit')
  const native = !!nativePreview
  const [hideHints, setHideHints] = useState(() => native && sessionStorage.getItem('hide-hints') === 'true')
  const [hideToolbar, setHideToolbar] = useState(false)
  useEffect(() => {
    if (!native) return
    // Removing the restore-toolbar button returns focus to document.body.
    // In an independent window display chords belong to the entire surface.
    const changeMode = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented ||
          (event.target as HTMLElement)?.matches?.('input:not([type=checkbox]),textarea,[contenteditable=true]')) return
      const mode = event.shiftKey && event.code === 'Digit0' ? 'fit'
        : event.shiftKey && event.code === 'Digit1' ? 'width' : !event.shiftKey && event.code === 'KeyZ' ? 'actual' : null
      if (mode) { event.preventDefault(); event.stopPropagation(); setDisplayMode(mode) }
    }
    window.addEventListener('keydown', changeMode, true)
    return () => window.removeEventListener('keydown', changeMode, true)
  }, [native])
  const [hint, setHint] = useState(0)
  const [deviceOverride, setDeviceOverride] = useState<DeviceFramePresetId | null>(null)
  const [stageBackdrop, setStageBackdrop] = useState<PresentationBackdropId>('dark')
  const [showHotspotHints, setShowHotspotHints] = useState(true)
  useEffect(() => {
    if (!hint) return
    const timer = window.setTimeout(() => setHint(0), 700)
    return () => window.clearTimeout(timer)
  }, [hint])
  useEffect(() => { if (native) sessionStorage.setItem('preview-size', displayMode) }, [native, displayMode])
  const [viewport, setViewport] = useState({ width: 900, height: 720 })
  useLayoutEffect(() => {
    if (!sketch) return
    const update = () => setViewport({
      width: Math.max(1, Math.min(native ? 4096 : 900, window.innerWidth - (native ? 0 : 64))),
      height: Math.max(1, Math.min(native ? 4096 : 720, window.innerHeight - (native ? (hideToolbar ? 0 : 44) : 132))),
    })
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [sketch, native, hideToolbar])
  const source = inline || sketch ? openingDocument : liveDocument
  const [state, setState] = useState(() => initialPrototype(source, startNode, startPage, sketch)),
    [error, setError] = useState(''),
    [exporting, setExporting] = useState(false),
    [videoAsset, setVideoAsset] = useState<{ url: string; name: string } | null>(null)
  useLayoutEffect(() => { nativePreview?.onCurrent(state.current) }, [state.current])
  const videoReady = useVideoEncodeAvailable()
  const scroll = useRef<HTMLDivElement>(null),
    snapshot = useRef(source),
    backdrop = useRef<HTMLDivElement>(null),
    closeButton = useRef<HTMLButtonElement>(null),
    exportingRef = useRef(false)
  const [scrollPosition, setScrollPosition] = useState({ left: 0, top: 0 })
  exportingRef.current = exporting
  useModalOwnership(backdrop, closeButton)
  useLayoutEffect(() => {
    if (!inline) return
    const opener = document.activeElement
    const close = closeButton.current
    const dialog = close?.closest('[role="dialog"]')
    close?.focus({ preventScroll: true })
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected &&
          (dialog?.contains(document.activeElement) || document.activeElement === document.body))
        opener.focus({ preventScroll: true })
    }
  }, [inline])
  snapshot.current = source
  // Preview deliberately owns an immutable design version and temporary values.
  const [progress, setProgress] = useState(1)
  const transition = state.transition
  const lightweight = !!state.transitionFallback || (!!transition && framesNeedLightweightMotion(snapshot.current, transition.from, transition.to))
  useLayoutEffect(() => {
    const crossfade = lightweight || state.transitionStyle === 'dissolve' || !!state.transitionStyle?.startsWith('slide-')
    if ((!transition && !crossfade) || !state.transitionMs || reducedMotionRequested()) { setProgress(1); return }
    setProgress(0)
    return startTransitionClock(state.transitionMs, setProgress)
  }, [lightweight, transition, state.transitionMs, state.transitionSerial, state.transitionStyle, state.transitionFallback])
  const valuesKey = JSON.stringify([state.values, state.modeValues, state.activeModes, state.instanceStates, state.layerVisibility])
  const settled = useMemo(() => kernelLayout(prototypeDocument(source, state)), [source, valuesKey])
  const beforeChangeDoc = useMemo(() => {
    if (!state.changeToTransition || !state.transitionMs) return undefined
    try {
      return kernelLayout(prototypeDocument(source, { ...state, instanceStates: state.changeToTransition.fromStates }))
    } catch {
      return undefined
    }
  }, [source, valuesKey, state.changeToTransition?.serial, state.transitionMs])
  const bakeTarget = useMemo(() => {
    if (!transition || !state.transitionMs || lightweight) return undefined
    if (state.changeToTransition && beforeChangeDoc) {
      const built = buildChangeToBakeDocument(settled, beforeChangeDoc, state.changeToTransition.root)
      if (built) return { document: built.document, from: built.fromRootId, to: state.changeToTransition.root }
    }
    return { document: settled, from: transition.from, to: transition.to }
  }, [settled, beforeChangeDoc, transition, state.changeToTransition, state.transitionMs, lightweight])
  // One bake per (document, from, to) transition through the kernel's stateful
  // bake session (plan cache + in-flight mutex); per-frame ticks only sample.
  // The stateless per-frame sampler below stays as the fallback when the
  // kernel module or the binding is unavailable.
  const [bake, setBake] = useState<{ document: DesignDocument; from: string; to: string; session: KernelAnimationBakeSession } | null>(null)
  // A render of the next transition must never sample the previous (possibly
  // already freed) WASM session before its effect installs the new owner.
  const bakeSession = bake && bakeTarget && bake.document === bakeTarget.document && bake.from === bakeTarget.from && bake.to === bakeTarget.to ? bake.session : null
  useEffect(() => {
    if (!bakeTarget) { setBake(null); return }
    const session = createAnimationBakeSession()
    if (!session) { setBake(null); return }
    try {
      const json = JSON.stringify(bakeTarget.document)
      session.bake(json, json, bakeTarget.from, bakeTarget.to, kernelBakeRevision(bakeTarget.document))
    } catch {
      session.free()
      setBake(null)
      return
    }
    setBake({ document: bakeTarget.document, from: bakeTarget.from, to: bakeTarget.to, session })
    // free() drops the session's guard, releasing the frame pair.
    return () => session.free()
  }, [bakeTarget])
  const sampled = useMemo(() => {
    try {
      if (!bakeTarget || progress >= 1) return { document: settled, error: '' }
      // Time remains [0,1]; eased position may overshoot. The kernel clamps
      // opacity and dimensions independently, preserving spring movement.
      const eased = prototypeEase(state.transitionEasing, progress)
      const parsed = JSON.parse(bakeSession
        ? bakeSession.sample_json(eased)
        : animation_plan_sample_json(JSON.stringify(bakeTarget.document), bakeTarget.from, bakeTarget.to, eased)) as DesignDocument
      // Open interval only. Endpoints stay on the authored document so glass
      // and blur settle at their saved values. The cap is a preview composite,
      // not a document edit and not a raster-budget change.
      const document = progress > 0 && progress < 1 ? lightenPrototypeMotion(parsed) : progress < 1 ? parsed : settled
      return { document, error: '' }
    }
    catch { return { document: settled, error: '' } }
  }, [settled, bakeTarget, progress, bakeSession, state.transitionEasing])
  const [nestedOffsets, setNestedOffsets] = useState<Record<string, { x: number; y: number }>>({})
  const nested = useMemo(() => nestedPrototypeView(sampled.document, state.current, nestedOffsets, sketch),
    [sampled.document, state.current, nestedOffsets, sketch])
  const doc = nested.doc
  const current = state.current,
    n = doc.nodes[current],
    parents = allParents(doc)
  const page =
    doc.pages.find((p) => {
      let id = current
      while (parents.has(id)) id = parents.get(id)!
      return p.id === id
    }) || doc.pages[0]
  const entries = scene(doc, page.id),
    entry = entries.find((e) => e.id === current)!
  // An active overlay may live on another page, or become invisible through
  // an interaction on the overlay or an ancestor.
  const editorPage = nativePreview?.page ?? startPage ?? page.id
  const picker = useMemo(() => sketch ? sketchPreviewFrames(source, editorPage) : undefined, [sketch, source, editorPage])
  const isStart = picker?.starts.some(frame => frame.id === current)
  const overlayScenes = new Map([[page.id, entries]])
  const visibleOverlays = state.overlays.flatMap((id, index) => {
    let pageId = id
    while (parents.has(pageId)) pageId = parents.get(pageId)!
    if (!doc.pages.some(p => p.id === pageId)) return []
    let layers = overlayScenes.get(pageId)
    if (!layers) {
      layers = scene(doc, pageId)
      overlayScenes.set(pageId, layers)
    }
    const layer = layers.find(e => e.id === id)
    return layer ? [{ id, index, pageId, layers, box: layer.bounds }] : []
  })
  const blockers = visibleOverlays.filter(({ id }) => sketchOverlay(doc, doc.nodes[id])?.interaction !== 2)
  const blocked = blockers.length > 0
  const blockedOwner = (id: string, index = -1) => blockers.some(layer => {
    if (layer.index <= index) return false
    const position = state.overlayPositions?.[layer.index]
    // Leave only the opening layer active for toggle, pointer leave or
    // release. A modal backdrop still disables unrelated links below it.
    return position?.sketchSource !== id || !(position.toggle || position.sketchHold)
  })
  const descendants = new Set<string>()
  const visit = (id: string) => {
    descendants.add(id)
    doc.nodes[id].children.forEach(visit)
  }
  visit(current)
  const frame = entry?.bounds || { x: 0, y: 0, width: n.width, height: n.height }
  const overflow = n.prototypeOverflow
  const scrollX = overflow === 'horizontal' || overflow === 'both'
  const scrollY = overflow === 'vertical' || overflow === 'both'
  const screen = sketch && (scrollX || scrollY) ? sketchViewport(doc, n) ?? frame : frame
  const fitWidth = viewport.width / Math.max(1, screen.width)
  const zoom = sketch
    ? displayMode === 'actual' ? 1 : displayMode === 'width' ? fitWidth
      : Math.min(1, fitWidth, viewport.height / Math.max(1, screen.height))
    : Math.min(1, 900 / Math.max(1, frame.width), overflow === undefined ? 1 : 720 / Math.max(1, frame.height))
  const width = Math.min(sketch ? viewport.width : Infinity, Math.ceil(screen.width * zoom))
  const height = Math.min(sketch ? viewport.height : 720, Math.ceil(screen.height * zoom))
  // Keep the renderer viewport-sized. Only the scroll spacer grows with
  // the visible descendants, and clipped nested frames constrain that growth.
  let contentRight = frame.x + frame.width
  let contentBottom = frame.y + frame.height
  if (scrollX || scrollY) {
    const bounds = new Map(entries.map(e => [e.id, e.bounds]))
    for (const layer of entries) {
      if (!layer.ancestors.includes(current)) continue
      let right = layer.bounds.x + layer.bounds.width
      let bottom = layer.bounds.y + layer.bounds.height
      for (const parent of layer.ancestors.slice(layer.ancestors.indexOf(current) + 1)) {
        const clip = bounds.get(parent)
        if (clip && doc.nodes[parent].clip) {
          right = Math.min(right, clip.x + clip.width)
          bottom = Math.min(bottom, clip.y + clip.height)
        }
      }
      contentRight = Math.max(contentRight, right)
      contentBottom = Math.max(contentBottom, bottom)
    }
  }
  const contentWidth = scrollX ? Math.max(width, Math.ceil((contentRight - frame.x) * zoom)) :
    sketch ? Math.ceil(screen.width * zoom) : width
  const contentHeight = scrollY ? Math.max(height, Math.ceil((contentBottom - frame.y) * zoom))
    : sketch || overflow === undefined ? Math.ceil(screen.height * zoom) : height
  const nestedEntries = nested.ranges.size ? new Map(entries.map(item => [item.id, item])) : undefined
  const touchPoint = useRef<{ id: number; x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    if (sketch && state.navigation && !state.navigation.preserveScroll) setNestedOffsets({})
    touchPoint.current = null
  }, [sketch, state.navigation?.serial])
  useLayoutEffect(() => {
    const host = scroll.current
    if (!host || !nested.ranges.size || blocked) return
    let offsets = nestedOffsets
    const pan = (x: number, y: number, dx: number, dy: number) => {
      const rect = host.getBoundingClientRect()
      const point = { x: frame.x + (x - rect.left + host.scrollLeft) / zoom,
        y: frame.y + (y - rect.top + host.scrollTop) / zoom }
      const move = nestedPrototypeScroll(nested, entries, point, { x: dx / zoom, y: dy / zoom }, offsets)
      if (!move) return false
      offsets = { ...offsets, [move.id]: { x: move.x, y: move.y } }
      setNestedOffsets(offsets)
      return true
    }
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.defaultPrevented) return
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1
      const horizontal = event.shiftKey && !event.deltaX
      if (pan(event.clientX, event.clientY, scale * (horizontal ? event.deltaY : event.deltaX),
          horizontal ? 0 : scale * event.deltaY)) event.preventDefault()
    }
    const touch = (event: TouchEvent) => {
      const contact = event.touches.length === 1 ? event.touches[0] : null
      const previous = touchPoint.current
      touchPoint.current = contact ? { id: contact.identifier, x: contact.clientX, y: contact.clientY } : null
      if (event.type === 'touchmove' && contact && previous?.id === contact.identifier &&
          pan(previous.x, previous.y, previous.x - contact.clientX, previous.y - contact.clientY)) event.preventDefault()
    }
    const touchTypes = ['touchstart', 'touchmove', 'touchcancel', 'touchend'] as const
    host.addEventListener('wheel', wheel, { passive: false })
    for (const name of touchTypes) host.addEventListener(name, touch, { passive: false })
    return () => {
      host.removeEventListener('wheel', wheel)
      for (const name of touchTypes) host.removeEventListener(name, touch)
    }
  }, [nested, nestedOffsets, entries, blocked, frame.x, frame.y, height, zoom])
  const slideProgress = prototypeEase(state.transitionEasing, progress)
  const slideOffset = state.transitionStyle?.startsWith('slide-') && progress < 1
    ? `${state.transitionStyle==='slide-left'?-(1-slideProgress)*100:state.transitionStyle==='slide-right'?(1-slideProgress)*100:0}%,${state.transitionStyle==='slide-top'?-(1-slideProgress)*100:state.transitionStyle==='slide-bottom'?(1-slideProgress)*100:0}%` : '0%,0%'
  const previous = useMemo(()=> {
    if (state.transitionFrom && settled.nodes[state.transitionFrom]) {
      const view = prototypeFrameView(settled, state.transitionFrom)
      return { key: state.transitionFrom, ...view, entry: scene(view.document, view.pageId).find(e => e.id === state.transitionFrom) }
    }
    if (state.changeToTransition && state.changeToTransition.root === current && beforeChangeDoc?.nodes[current]) {
      const view = prototypeFrameView(beforeChangeDoc, current, scrollX || scrollY)
      return { key: `change-${state.changeToTransition.serial}`, ...view, entry: scene(view.document, view.pageId).find(e => e.id === current) }
    }
    return undefined
  }, [settled, beforeChangeDoc, state.transitionFrom, state.changeToTransition, current, scrollX, scrollY])
  const previousScroll = useRef({ left: 0, top: 0 })
  const pointer = useRef<{ gesture: PrototypeGesture | null; suppressClick: boolean }>({ gesture: null, suppressClick: false })
  const publish = (reduce: (current: typeof state) => typeof state) => {
    try {
      const next = reduce(state)
      if (next === state) return
      previousScroll.current = { left: scroll.current?.scrollLeft ?? 0, top: scroll.current?.scrollTop ?? 0 }
      // Remember the rendered anchor when the opening link belongs to
      // an overlay which the same interaction removes.
      if (sketch) for (const position of next.overlayPositions ?? []) {
        if (position?.sketchSource && !position.sketchAnchor)
          position.sketchAnchor = overlayAnchor(position.sketchSource)
      }
      setState(next)
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }
  const runPointer = (event: PrototypePointerEvent) => {
    const next = applyPrototypePointer(pointer.current.gesture, pointer.current.suppressClick, event)
    pointer.current = { gesture: next.gesture, suppressClick: next.suppressClick }
    if (!next.cues.length) return
    publish(current => {
      for (const cue of next.cues) {
        if (cue.phase === 'end') {
          current = endPrototypeMaintainedTrigger(settled, current, cue.id, cue.trigger as 'while-hovering' | 'while-pressing')
        } else current = prototypeEvent(settled, current, cue.id, cue.trigger)
      }
      return current
    })
  }
  const playKey = (key: string) => {
    const canonical = normalizePrototypeKey(key)
    if (!canonical) return false
    const activeScope = new Set<string>()
    const topOverlay = visibleOverlays.at(-1)?.id
    if (topOverlay && doc.nodes[topOverlay]) {
      const walkOverlay = (id: string) => { activeScope.add(id); doc.nodes[id]?.children.forEach(walkOverlay) }
      walkOverlay(topOverlay)
    } else {
      for (const id of descendants) activeScope.add(id)
    }
    const matches: Array<{ id: string; interaction: Interaction }> = []
    for (const id of activeScope)
      for (const interaction of effectivePrototypeInteractions(settled, id))
        if (interaction.trigger === 'key' && normalizePrototypeKey(interaction.key) === canonical)
          matches.push({ id, interaction })
    if (!matches.length) return false
    publish(current => {
      for (const match of matches) current = prototypeEvent(settled, current, match.id, 'key', match.interaction)
      return current
    })
    return true
  }
  const playKeyRef = useRef(playKey)
  playKeyRef.current = playKey
  const watchesGamepad = Object.values(doc.prototype?.interactions || {}).some(events =>
    events.some(event => event.trigger === 'key' && event.key?.startsWith('Gamepad:')))
  useEffect(() => {
    if (!watchesGamepad || typeof navigator.getGamepads !== 'function') return
    let previous = new Set<string>()
    let frame = 0
    const tick = () => {
      const down = new Set<string>()
      for (const pad of navigator.getGamepads()) {
        pad?.buttons.forEach((button, index) => {
          if (button.pressed && index <= 16) down.add(`Gamepad:${index}`)
        })
      }
      for (const key of down) if (!previous.has(key)) playKeyRef.current(key)
      previous = down
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [watchesGamepad])
  const hotspotEvents = (id: string) => ({
    onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
      if (!event.currentTarget.disabled) runPointer({ type: 'enter', id })
    },
    onPointerLeave: () => runPointer({ type: 'leave', id }),
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.currentTarget.disabled) return
      event.currentTarget.setPointerCapture?.(event.pointerId)
      runPointer({ type: 'down', id, x: event.clientX, y: event.clientY })
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => runPointer({ type: 'move', id, x: event.clientX, y: event.clientY }),
    onPointerUp: () => runPointer({ type: 'up', id }),
    onPointerCancel: () => runPointer({ type: 'up', id }),
    onClick: () => runPointer({ type: 'click', id }),
  })
  const dispatch = (id: string, trigger: Interaction['trigger'], only?: Interaction) => {
    try {
      previousScroll.current = { left: scroll.current?.scrollLeft ?? 0, top: scroll.current?.scrollTop ?? 0 }
      setState(prototypeEvent(settled, state, id, trigger, only))
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }
  useLayoutEffect(() => {
    if (!state.navigation) return
    const point = state.navigation.preserveScroll ? previousScroll.current : { left: 0, top: 0 }
    const element = scroll.current
    if (!element) return
    element.scrollTo({ left: scrollX ? point.left : 0, top: scrollY || overflow === undefined ? point.top : 0, behavior: 'instant' })
    setScrollPosition({ left: element.scrollLeft, top: element.scrollTop })
  }, [state.navigation?.serial, overflow, scrollX, scrollY])
  useEffect(() => {
    const timers: number[] = []
    for (const id of descendants)
      for (const e of effectivePrototypeInteractions(doc, id))
        if (e.trigger === 'after-delay')
          timers.push(window.setTimeout(() => dispatch(id, e.trigger, e), e.delayMs || 0))
    return () => timers.forEach(clearTimeout)
  }, [current, valuesKey])
  useEffect(() => {
    if (state.scrollTarget) {
      const target = entries.find((e) => e.id === state.scrollTarget)
      const element=scroll.current
      if (target && element) {
        const cancel=animatePrototypeScroll(element,{
          left: scrollX ? (target.bounds.x - frame.x) * zoom : 0,
          top: scrollY || overflow === undefined ? (target.bounds.y - frame.y) * zoom : 0,
        },state.transitionMs,state.transitionEasing)
        const interrupt=()=>cancel()
        for(const event of ['wheel','touchstart','pointerdown'])element.addEventListener(event,interrupt,{passive:true})
        return ()=>{cancel();for(const event of ['wheel','touchstart','pointerdown'])element.removeEventListener(event,interrupt)}
      }
    }
  }, [state.scrollTarget, state.current, state.scrollRequest])
  // Hide unrelated roots/siblings while retaining definitions for component resolution.
  const scrolls = scrollX || scrollY || overflow === undefined
  const visibleDoc = useMemo(() => prototypeFrameView(doc, current, scrollX || scrollY).document, [doc, current, scrollX, scrollY])
  // A pinned layer is drawn on a second, unscrolled surface. Its copy in the
  // scrolling view is hidden so the scroll offset never moves it.
  const fixedViews = useMemo(
    () => scrolls ? prototypeFixedViews(doc, current, scrollX || scrollY, sketch) : null,
    [doc, current, scrollX, scrollY, scrolls, sketch],
  )
  const fixedIds = useMemo(() => new Set(fixedViews?.ids ?? []), [fixedViews])
  const stickyViews = useMemo(
    () => scrolls ? prototypeStickyViews(doc, fixedViews?.main ?? visibleDoc, current, scrollX || scrollY, sketch) : null,
    [doc, fixedViews, visibleDoc, current, scrollX, scrollY, scrolls, sketch],
  )
  const stickyIds = useMemo(() => stickyViews?.ids ?? new Set<string>(), [stickyViews])
  const authoredDevice = readPrototypeDevicePreset(doc, doc.nodes[current])
  const devicePresetId = deviceOverride ?? authoredDevice
  const resolvedDevice = useMemo(
    () => resolveDeviceFrame(devicePresetId, frame.width, frame.height),
    [devicePresetId, frame.width, frame.height],
  )
  const pageFlows = useMemo(() => (!sketch ? prototypeFlowsOnPage(source, page.id) : []), [sketch, source, page.id])
  const stageBackdropColor = PRESENTATION_BACKDROPS.find(b => b.id === stageBackdrop)?.color ?? '#141519'
  // Layout in design units. A trigger may live in the scrolling content, a
  // pinned subtree, or a previously positioned overlay on another page.
  const placed: { layer: typeof visibleOverlays[number]; x: number; y: number }[] = []
  const overlayAnchor = (id: string): Bounds | undefined => {
    for (let i = placed.length - 1; i >= 0; i--) {
      const { layer, x, y } = placed[i]
      const hit = layer.layers.find(item => item.id === id && (item.id === layer.id || item.ancestors.includes(layer.id)))
      if (hit) return { ...hit.bounds, x: x + hit.bounds.x - layer.box.x, y: y + hit.bounds.y - layer.box.y }
    }
    const bounds = descendants.has(id) && entries.find(e => e.id === id)?.bounds
    if (bounds) return { ...bounds,
      x: bounds.x - frame.x - (fixedIds.has(id) ? 0 : scrollPosition.left / zoom),
      y: bounds.y - frame.y - (fixedIds.has(id) ? 0 : scrollPosition.top / zoom) }
  }
  if (sketch) for (const layer of visibleOverlays) {
    const position = state.overlayPositions?.[layer.index]
    if (!position?.sketchSource) continue
    const anchor = overlayAnchor(position.sketchSource) ?? position.sketchAnchor
    const override = sketchFlowOverlay(doc, doc.nodes[position.sketchSource])
    const align = overlayAlignment(override?.settings ?? sketchOverlay(doc, doc.nodes[layer.id])?.settings)
    placed.push({ layer, ...layoutSketchOverlay(align, { width: width / zoom, height: height / zoom }, layer.box, anchor) })
  }
  const renderedDoc = stickyViews?.main ?? fixedViews?.main ?? visibleDoc
  useEffect(() => () => {
    if (videoAsset) URL.revokeObjectURL(videoAsset.url)
  }, [videoAsset])
  async function exportTransition(format: 'mp4' | 'webm') {
    const bridge = desktopBridge()?.videoEncode
    if (!bridge || !transition || !state.transitionMs) {
      setError('需要一次智能动画过渡。滑动仍是界面位移，不进入 FFmpeg。')
      return
    }
    const client = new KernelClient()
    setExporting(true)
    try {
      const times = motionPreviewTimes(state.transitionMs)
      const destination = prototypeFrameView(settled, transition.to)
      const box = scene(destination.document, destination.pageId).find(entry => entry.id === transition.to)?.bounds
        || { x: 0, y: 0, width: settled.nodes[transition.to]?.width || 1, height: settled.nodes[transition.to]?.height || 1 }
      const fitted = Math.min(960 / Math.max(1, box.width), 540 / Math.max(1, box.height), 1)
      const width = Math.max(2, Math.ceil(box.width * fitted))
      const height = Math.max(2, Math.ceil(box.height * fitted))
      const camera = { x: -box.x * fitted, y: -box.y * fitted, zoom: fitted }
      const settledJson = JSON.stringify(settled)
      const frames: Uint8Array[] = []
      for (const timeMs of times) {
        const progress = Math.min(1, timeMs / Math.max(1, state.transitionMs))
        const eased = prototypeEase(state.transitionEasing, progress)
        const sampled = JSON.parse(animation_plan_sample_json(settledJson, transition.from, transition.to, eased)) as DesignDocument
        const view = prototypeFrameView(sampled, transition.to)
        const rendered = await client.render(view.document, {
          pageId: view.pageId,
          width,
          height,
          view: camera,
          grid: false,
          transparent: false,
          rasterProfile: source.rasterProfile || 'analytic',
        }, true)
        frames.push(rendered.bytes)
      }
      const encoded = await encodeDesktopFrames(bridge, { format, fps: MOTION_PREVIEW_FPS, frames })
      setVideoAsset({
        url: URL.createObjectURL(new Blob([encoded.bytes], { type: encoded.mime })),
        name: `prototype-transition.${format}`,
      })
      setError('')
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : String(exportError))
    } finally {
      client.dispose()
      setExporting(false)
    }
  }
  const restartFrom = (id = startNode) => {
    setNestedOffsets({})
    setVideoAsset(null)
    setState(initialPrototype(snapshot.current, id, startPage, sketch))
    setError('')
    scroll.current?.scrollTo(0, 0)
    setScrollPosition({ left: 0, top: 0 })
  }
  return (
    <div ref={inline ? null : backdrop} className={native ? 'prototype-native' : inline ? 'prototype-inline' : 'feature-backdrop'} onKeyDown={event => {
      if (sketch && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey &&
          !event.nativeEvent.isComposing && !(event.target as HTMLElement).matches('input,select,textarea')) {
        const mode = event.shiftKey && event.code === 'Digit0' ? 'fit' :
          event.shiftKey && event.code === 'Digit1' ? 'width' : !event.shiftKey && event.code === 'KeyZ' ? 'actual' : null
        if (mode) {
          event.preventDefault(); event.stopPropagation()
          setDisplayMode(mode)
          return
        }
      }
      if (!event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing && playKey(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (!inline) {
        modalKeyDown(event, () => { if (!exportingRef.current) onClose() })
      } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.stopPropagation()
        event.preventDefault()
        if (!event.repeat && !exportingRef.current) onClose()
      }
    }}>
      <div className="prototype-player" data-sketch-preview={sketch || undefined} data-figma-hints={!sketch && showHotspotHints && !!hint ? 'true' : undefined} data-device-frame={resolvedDevice.id} data-transition-progress={progress} data-transition-ms={state.transitionMs} data-transition-easing={state.transitionEasing || 'linear'} data-transition-kind={transition ? 'smart' : lightweight ? 'fade' : state.transitionStyle === 'dissolve' ? 'dissolve' : state.transitionStyle?.startsWith('slide-') ? 'slide' : 'none'} data-animation-plan={lightweight ? 'opacity' : transition ? (bakeSession ? "kernel-baked" : "kernel") : "none"} role="dialog" aria-modal={inline ? undefined : true} aria-label={tr('交互原型预览')} tabIndex={-1} style={!inline && !native ? { background: stageBackdropColor } : undefined}>
        {hideToolbar && <button type="button" className="prototype-restore-toolbar" data-testid="prototype-restore-toolbar"
          aria-label={locale === 'en' ? 'Show Toolbar' : '显示工具栏'} onClick={() => setHideToolbar(false)}><Ellipsis size={17}/></button>}
        <header hidden={hideToolbar}>
          {nativePreview && <button type="button" aria-label={tr('返回')} title={tr('返回')}
            disabled={!state.history.length && !state.overlays.length}
            onClick={() => dispatch(current, 'click', { trigger:'click', actions:[{kind:'back',durationMs:state.transitionMs}] })}>
            <ChevronLeft size={17} /></button>}
          {nativePreview && <button type="button" data-testid="prototype-flag" aria-pressed={isStart}
            disabled={n.locked || page.id !== nativePreview.page || !!sketchOverlay(doc, n)}
            aria-label={locale === 'en' ? 'Use as Start Point' : '设为起点'}
            title={locale === 'en' ? 'Use as Start Point' : '设为起点'}
            onClick={() => nativePreview.onFlag(current, !isStart)}><Flag size={16} fill={isStart ? 'currentColor' : 'none'} /></button>}
          {picker ? <>
            <select aria-label={locale === 'en' ? 'Preview frame' : '预览画框'} value={current}
              onChange={event => restartFrom(event.currentTarget.value)}>
              {!!picker.starts.length && <optgroup label={locale === 'en' ? 'Start Points' : '起点'}>
                {picker.starts.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
              </optgroup>}
              {picker.pages.map(({ page, frames }) => <optgroup key={page.id} label={page.name}>
                {frames.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
              </optgroup>)}
            </select>
            {nativePreview && <button type="button" data-testid="prototype-reveal"
              aria-label={locale === 'en' ? 'View Frame in Canvas' : '在画布中显示画框'}
              title={locale === 'en' ? 'View Frame in Canvas' : '在画布中显示画框'}
              onClick={() => nativePreview.onReveal(current)}><CircleArrowRight size={16}/></button>}
            <select aria-label={locale === 'en' ? 'Display mode' : '显示模式'} value={displayMode}
              onChange={event => { setDisplayMode(event.currentTarget.value); closeButton.current?.focus() }}>
              <option value="fit">{locale === 'en' ? 'Fit' : '适应窗口'}　⇧0</option>
              <option value="width">{locale === 'en' ? 'Fill Width' : '填满宽度'}　⇧1</option>
              <option value="actual">{locale === 'en' ? 'Actual Size' : '实际大小'}　Z</option>
            </select>
          </> : <>
            <strong>{prototypeTitle(n.name, locale)}</strong>
            {pageFlows.length > 1 && (
              <select
                aria-label={locale === 'en' ? 'Switch flow' : '切换流程'}
                data-testid="prototype-flow-switcher"
                value={pageFlows.some(f => f.startNode === current) ? current : pageFlows[0].startNode}
                onChange={event => restartFrom(event.currentTarget.value)}
              >
                {pageFlows.map(flow => (
                  <option key={flow.id} value={flow.startNode}>{flow.name}</option>
                ))}
              </select>
            )}
          </>}
          {!native && (
            <select
              aria-label={locale === 'en' ? 'Device frame' : '设备外框'}
              data-testid="prototype-device-select"
              value={devicePresetId}
              onChange={event => setDeviceOverride(event.currentTarget.value as DeviceFramePresetId)}
            >
              <option value="none">{locale === 'en' ? 'No device' : '无外框'}</option>
              <option value="auto">{locale === 'en' ? 'Auto device' : '自动设备'}</option>
              {DEVICE_FRAME_PRESETS.filter(p => p.id !== 'none').map(preset => (
                <option key={preset.id} value={preset.id}>{locale === 'en' ? preset.en : preset.zh}</option>
              ))}
            </select>
          )}
          {!inline && !native && (
            <div className="prototype-backdrop-swatches" data-testid="prototype-backdrop-picker" role="group" aria-label={locale === 'en' ? 'Stage background' : '演示舞台背景'}>
              {PRESENTATION_BACKDROPS.map(item => (
                <button
                  key={item.id}
                  type="button"
                  aria-label={locale === 'en' ? item.en : item.zh}
                  title={locale === 'en' ? item.en : item.zh}
                  aria-pressed={stageBackdrop === item.id}
                  className="prototype-backdrop-dot"
                  style={{ background: item.color }}
                  onClick={() => setStageBackdrop(item.id)}
                />
              ))}
            </div>
          )}
          {!sketch && !native && (
            <button
              type="button"
              data-testid="prototype-hints-toggle"
              aria-pressed={showHotspotHints}
              title={locale === 'en' ? 'Flash interactive hotspots on click' : '点击空白处闪烁可交互热区'}
              onClick={() => setShowHotspotHints(prev => !prev)}
            >
              {locale === 'en' ? 'Hotspots' : '热区提示'}
            </button>
          )}
          {!sketch && !native && onTogglePresent && (
            <button
              type="button"
              data-testid="prototype-toggle-present"
              onClick={onTogglePresent}
            >
              {inline
                ? (locale === 'en' ? 'Present' : '独立演示')
                : (locale === 'en' ? 'Inline' : '迷你预览')}
            </button>
          )}
          {nativePreview && <details className="prototype-window-settings">
            <summary aria-label={locale === 'en' ? 'Preview Options' : '预览选项'}><Ellipsis size={17}/></summary>
            <div>
              <label><input type="checkbox" checked={nativePreview.follow} data-testid="prototype-follow"
                onChange={event => nativePreview.onFollow(event.target.checked)} />{locale === 'en' ? 'Follow Selection' : '跟随选择'}</label>
              <label><input type="checkbox" checked={hideHints} data-testid="prototype-hide-hints"
                onChange={event => {
                  sessionStorage.setItem('hide-hints', String(event.target.checked))
                  setHideHints(event.target.checked)
                }} />{locale === 'en' ? 'Hide Hotspot Hints' : '隐藏热区提示'}</label>
              <label><input type="checkbox" checked={hideToolbar} data-testid="prototype-hide-toolbar"
                onChange={event => {
                  event.currentTarget.closest('details')!.open = false
                  setHideToolbar(event.currentTarget.checked)
                  backdrop.current?.querySelector<HTMLElement>('.prototype-player')?.focus()
                }} />{locale === 'en' ? 'Hide Toolbar' : '隐藏工具栏'}</label>
              <label><input type="checkbox" checked={nativePreview.floating} data-testid="prototype-float"
                onChange={event => nativePreview.onFloating(event.target.checked)} />{locale === 'en' ? 'Float on Top' : '保持置顶'}</label>
            </div>
          </details>}
          <button type="button" title={tr('重新开始')} aria-label={tr('重新开始')} onClick={() => restartFrom()}>
            {native ? <RotateCcw size={15} /> : tr('重新开始')}
          </button>
          {!native && <button
            type="button"
            onClick={() =>
              dispatch(current, 'click', { trigger:'click', actions:[{kind:'back',durationMs:state.transitionMs}] })
            }
          >
            {tr('返回')}
          </button>}
          <button ref={closeButton} type="button" onClick={onClose} title={tr('关闭预览')} aria-label={tr('关闭预览')}>
            {native ? <X size={15} /> : tr('关闭预览')}
          </button>
          {!sketch && videoReady && (
            <>
              <button type="button" disabled={exporting || !transition} title={transition ? tr('用打包的 FFmpeg 编码这次智能动画') : tr('先触发一次智能动画过渡')} onClick={() => void exportTransition('mp4')}>
                {tr('导出过渡 MP4')}
              </button>
              <button type="button" disabled={exporting || !transition} title={transition ? tr('用打包的 FFmpeg 编码这次智能动画') : tr('先触发一次智能动画过渡')} onClick={() => void exportTransition('webm')}>
                {tr('导出过渡 WebM')}
              </button>
            </>
          )}
          {videoAsset && <a href={videoAsset.url} download={videoAsset.name}>{downloadAsset(videoAsset.name, locale)}</a>}
        </header>
        {previewNotice && <div role="note" className="prototype-local-notice">{previewNotice}</div>}
        {error && <p role="alert">{tr(error)}</p>}
        {state.pendingLink && (
          <div
            role="region"
            aria-label={tr('外部链接确认')}
            data-testid="prototype-open-link-prompt"
            className="prototype-link-confirm"
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#fefce8', borderBottom: '1px solid #fde047', fontSize: 13 }}
          >
            <span>{tr('即将打开外部链接：')}<code>{state.pendingLink.url}</code></span>
            <button
              type="button"
              onClick={() => {
                const pending = state.pendingLink
                setState(s => ({ ...s, pendingLink: undefined }))
                if (!pending) return
                const safe = normalizeSafePrototypeUrl(pending.url)
                if (!safe) { setError('外部链接仅支持 http、https 或 mailto 协议'); return }
                if (onOpenExternalLink) onOpenExternalLink({ url: safe, openInNewTab: pending.openInNewTab })
                else if (typeof window !== 'undefined' && typeof window.open === 'function')
                  window.open(safe, pending.openInNewTab ? '_blank' : '_self', 'noopener,noreferrer')
              }}
            >
              {tr('打开链接')}
            </button>
            <button
              type="button"
              onClick={() => setState(s => ({ ...s, pendingLink: undefined }))}
            >
              {tr('取消')}
            </button>
          </div>
        )}
        <div className="prototype-stage-wrap">
        <div
          className={`prototype-device-shell${resolvedDevice.id !== 'none' ? ` prototype-device-${resolvedDevice.category}` : ''}`}
          data-testid="prototype-device-shell"
          data-device-frame={resolvedDevice.id}
          style={resolvedDevice.id !== 'none' ? {
            padding: resolvedDevice.bezelPx,
            borderRadius: resolvedDevice.outerRadius,
          } : undefined}
        >
          {resolvedDevice.notch === 'browser' && (
            <div className="prototype-device-browser-bar" aria-hidden="true">
              <span /><span /><span />
            </div>
          )}
        <div data-sketch-hints={native && !hideHints && !!hint || undefined}
          style={{
            position: 'relative',
            marginTop: hideToolbar ? 'auto' : undefined,
            borderRadius: resolvedDevice.screenRadius || undefined,
            overflow: resolvedDevice.screenRadius ? 'hidden' : undefined,
          }}
          onClickCapture={sketch ? event => {
            const top = visibleOverlays.at(-1)
            if (!top || sketchOverlay(doc, doc.nodes[top.id])?.interaction !== 1) return
            const p = state.overlayPositions?.[top.index], hit = event.target as HTMLElement
            if (!p?.toggle || hit.closest<HTMLElement>('[data-prototype-owner]')?.dataset.prototypeOwner === p.sketchSource ||
                hit.closest<HTMLElement>('[data-prototype-overlay]')?.dataset.prototypeOverlay === top.id) return
            event.stopPropagation()
            dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'close-overlay' }] })
          } : undefined}
          onClick={native ? event => {
            if (!hideHints && !(event.target as HTMLElement).closest('.prototype-hotspot')) setHint(n => n + 1)
          } : !sketch ? event => {
            if (showHotspotHints && !(event.target as HTMLElement).closest('.prototype-hotspot')) setHint(n => n + 1)
          } : undefined}>
          {resolvedDevice.notch === 'island' && <div className="prototype-device-island" aria-hidden="true" />}
          {resolvedDevice.notch === 'camera' && <div className="prototype-device-camera" aria-hidden="true" />}
          <div
            ref={scroll}
            data-testid="prototype-scroll"
            data-overflow={overflow ?? 'legacy'}
            tabIndex={scrollX || scrollY ? 0 : undefined}
            onScroll={event => setScrollPosition({ left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop })}
            style={{
              overflowX: scrollX || sketch && contentWidth > width ? 'auto' : 'hidden',
              overflowY: scrollY || overflow === undefined || sketch && contentHeight > height ? 'auto' : 'hidden',
              width,
              height,
              position: 'relative',
              background: '#fff',
            }}
          >
            {previous?.entry && progress<1 && (lightweight || state.transitionStyle?.startsWith('slide-') || state.transitionStyle === 'dissolve') && <div key={previous.key} aria-hidden="true" style={{position:'absolute',inset:0,pointerEvents:'none',opacity:state.transitionStyle==='dissolve'?1-slideProgress:lightweight?1-progress:1}}>
              <StillFrame document={previous.document} pageId={previous.pageId} width={sketch ? width : Math.ceil(frame.width*zoom)} height={sketch ? height : Math.ceil(frame.height*zoom)} x={-previous.entry.bounds.x*zoom} y={-previous.entry.bounds.y*zoom} zoom={zoom}/>
            </div>}
            <div
              key={current}
              style={{
                position: 'relative',
                width: contentWidth,
                height: contentHeight,
                transform: `translate(${slideOffset})`,
                opacity: state.transitionStyle === 'dissolve' && progress < 1 ? slideProgress : lightweight && progress < 1 ? progress : 1,
                background: '#fff',
              }}
            >
              <div style={{ position: 'absolute', left: scrollPosition.left, top: scrollPosition.top, pointerEvents: 'none' }}>
                <StillFrame
                  document={renderedDoc}
                  pageId={page.id}
                  width={width}
                  height={height}
                  x={-frame.x * zoom - scrollPosition.left}
                  y={-frame.y * zoom - scrollPosition.top}
                  zoom={zoom}
                />
              </div>
              {entries
                .filter((e) => {
                  if (!descendants.has(e.id) || fixedIds.has(e.id)) return false
                  const node = doc.nodes[e.id]
                  return !!node?.visible && node.fills.some((f) => f.visible && typeof f.video === 'string' && f.video.length > 0)
                })
                .map((e) => {
                  const node = doc.nodes[e.id]
                  const fill = node.fills.find((f) => f.visible && typeof f.video === 'string' && f.video.length > 0)!
                  return (
                    <PrototypeVideoLayer
                      key={`video-${e.id}`}
                      nodeId={e.id}
                      src={fill.video!}
                      poster={fill.image}
                      fit={fill.fit}
                      left={(e.bounds.x - frame.x) * zoom}
                      top={(e.bounds.y - frame.y) * zoom}
                      width={Math.max(1, e.bounds.width * zoom)}
                      height={Math.max(1, e.bounds.height * zoom)}
                      radii={node.radii.map(r => r * zoom) as [number, number, number, number]}
                      runtime={state.mediaRuntime?.[e.id]}
                    />
                  )
                })}
              {entries
                .filter((e) => descendants.has(e.id) && !fixedIds.has(e.id) && !stickyIds.has(e.id) && doc.nodes[e.id]?.visible !== false && effectivePrototypeInteractions(doc, e.id).length > 0)
                .map((e) => {
                  return (
                    <button
                      type="button"
                      key={e.id}
                      aria-label={doc.nodes[e.id].name || tr('交互区域')}
                      className="prototype-hotspot"
                      data-prototype-owner={e.id} data-visible={state.layerVisibility?.[e.id]}
                      style={{
                        position: 'absolute',
                        left: (e.bounds.x - frame.x) * zoom,
                        top: (e.bounds.y - frame.y) * zoom,
                        width: Math.max(1, e.bounds.width * zoom),
                        height: Math.max(1, e.bounds.height * zoom),
                        zIndex: 2,
                        clipPath: nestedEntries && nestedPrototypeClip(nested, nestedEntries, e, zoom),
                      }}
                      disabled={blockedOwner(e.id) || (!!state.transitionFrom && progress < 1)}
                      {...hotspotEvents(e.id)}
                    />
                  )
                })}
            </div>
          </div>
          {stickyViews && stickyViews.layers.map(layer => {
            const screenTopWorld = computeStickyScreenTop(layer.naturalTop, layer.maxTop, scrollPosition.top / zoom)
            const stuck = scrollPosition.top / zoom >= layer.naturalTop
            const yOffset = (screenTopWorld - (frame.y + layer.naturalTop)) * zoom
            return (
              <div
                key={`sticky-${layer.id}`}
                data-testid="prototype-sticky-layer"
                data-sticky-node={layer.id}
                data-sticky-pinned={stuck ? 'true' : 'false'}
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 1, overflow: 'hidden' }}
              >
                <div aria-hidden="true" style={{ position: 'absolute', inset: 0 }}>
                  <StillFrame
                    document={layer.document}
                    pageId={layer.pageId}
                    width={width}
                    height={height}
                    x={-frame.x * zoom - scrollPosition.left}
                    y={yOffset}
                    zoom={zoom}
                  />
                </div>
                {entries
                  .filter(e => layer.descendantIds.has(e.id) && effectivePrototypeInteractions(doc, e.id).length > 0)
                  .map(e => (
                    <button
                      type="button"
                      key={`sticky-hotspot-${e.id}`}
                      data-prototype-owner={e.id}
                      aria-label={doc.nodes[e.id].name || tr('交互区域')}
                      className="prototype-hotspot"
                      style={{
                        position: 'absolute',
                        left: (e.bounds.x - frame.x) * zoom - scrollPosition.left,
                        top: (e.bounds.y - layer.bounds.y + screenTopWorld) * zoom,
                        width: Math.max(1, e.bounds.width * zoom),
                        height: Math.max(1, e.bounds.height * zoom),
                        pointerEvents: 'auto',
                        zIndex: 2,
                      }}
                      disabled={blockedOwner(e.id) || (!!state.transitionFrom && progress < 1)}
                      {...hotspotEvents(e.id)}
                    />
                  ))}
              </div>
            )
          })}
          {fixedViews && <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 1 }}>
            <div aria-hidden="true" style={{ position: 'absolute', inset: 0 }}>
              <StillFrame document={fixedViews.fixed} pageId={page.id} width={width} height={height}
                x={-frame.x * zoom} y={-frame.y * zoom} zoom={zoom} />
            </div>
            {entries
              .filter((e) => fixedIds.has(e.id) && effectivePrototypeInteractions(doc, e.id).length > 0)
              .map((e) => (
                <button
                  type="button"
                  key={`fixed-${e.id}`}
                  data-prototype-owner={e.id}
                  aria-label={doc.nodes[e.id].name || tr('交互区域')}
                  className="prototype-hotspot"
                  style={{
                    position: 'absolute',
                    left: (e.bounds.x - frame.x) * zoom,
                    top: (e.bounds.y - frame.y) * zoom,
                    width: Math.max(1, e.bounds.width * zoom),
                    height: Math.max(1, e.bounds.height * zoom),
                    pointerEvents: 'auto',
                    zIndex: 2,
                  }}
                  disabled={blockedOwner(e.id) || (!!state.transitionFrom && progress < 1)}
                  {...hotspotEvents(e.id)}
                />
              ))}
          </div>}
          {visibleOverlays.map(({ id, index, pageId, layers, box }, visibleIndex) => {
            const overlay = sketchOverlay(doc, doc.nodes[id])
            const position = state.overlayPositions?.[index]
            const origin = position?.origin || 'center', padding = (position?.padding || 0) * zoom
            const tint = sketchBackdrop(sketch ? overlay?.backdrop : undefined)
            const figmaBackdrop = !sketch ? readOverlayBackdropConfig(doc, doc.nodes[id]) : null
            const anchored = placed.find(p => p.layer.index === index)
            const left = anchored ? anchored.x * zoom : origin === 'manual' ? (position?.x || 0) * zoom : origin.endsWith('left') ? padding : origin.endsWith('right')
              ? frame.width * zoom - box.width * zoom - padding : (frame.width - box.width) * zoom / 2
            const top = anchored ? anchored.y * zoom : origin === 'manual' ? (position?.y || 0) * zoom : origin.startsWith('top') ? padding : origin.startsWith('bottom')
              ? height - box.height * zoom - padding : (height - box.height * zoom) / 2
            const closeOnOutside = sketch ? overlay?.interaction === 1 : !!figmaBackdrop?.closeOnOutsideClick
            return (
            <div
              key={`${id}-${index}`}
              data-prototype-overlay={id}
              data-overlay-close-outside={closeOnOutside ? 'true' : 'false'}
              onClick={closeOnOutside ? event => {
                if (event.target === event.currentTarget && visibleIndex === visibleOverlays.length - 1)
                  dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'close-overlay' }] })
              } : undefined}
              style={{
                position: 'absolute',
                inset: 0,
                overflow: sketch ? 'hidden' : undefined,
                background: tint.enabled
                  ? tint.color + Math.round(tint.opacity * 255).toString(16).padStart(2, '0')
                  : position?.background === false
                    ? 'transparent'
                    : figmaBackdrop
                      ? formatOverlayBackdropCss(figmaBackdrop.color, figmaBackdrop.opacity)
                      : '#0005',
                backdropFilter: tint.blur ? `blur(${tint.radius * zoom}px) saturate(${tint.saturation})` : undefined,
                pointerEvents: overlay?.interaction === 2 || position?.toggle || position?.sketchHold ? 'none' : 'auto',
                zIndex: index + (sketch ? 4 : 1),
              }}
            >
              <div style={{ position: 'absolute', left, top, pointerEvents: position?.sketchHold ? 'none' : 'auto' }}>
                <Overlay sketch={sketch} motion={position?.motion} doc={doc} id={id} pageId={pageId}
                  entries={layers} box={box} zoom={zoom} valuesKey={valuesKey}
                  inactive={blockers.some(layer => layer.index > index)} blocked={owner => blockedOwner(owner, index)}
                  dispatch={dispatch} hotspotEvents={hotspotEvents} />
              </div>
            </div>
          )})}
        </div>
        {resolvedDevice.hasChin && <div className="prototype-device-chin" aria-hidden="true" />}
        </div>
        </div>
      </div>
    </div>
  )
}

const StillFrame = memo(function StillFrame({ document, pageId, width, height, x, y, zoom }: {
  document: DesignDocument
  pageId: string
  width: number
  height: number
  x: number
  y: number
  zoom: number
}) {
  return <KernelSurface document={document} pageId={pageId} width={width} height={height} view={{ x, y, zoom }} grid={false} />
})

function PrototypeVideoLayer({
  nodeId,
  src,
  poster,
  fit,
  left,
  top,
  width,
  height,
  radii,
  runtime,
}: {
  nodeId: string
  src: string
  poster?: string
  fit?: string
  left: number
  top: number
  width: number
  height: number
  radii: [number, number, number, number]
  runtime?: PrototypeMediaRuntime
}) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current!
    video.src = src
    return () => {
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [src])

  useEffect(() => {
    const video = ref.current!
    const seek = () => {
      const time = runtime?.currentTime ?? 0
      if (Math.abs(video.currentTime - time) > 0.05) video.currentTime = time
    }
    if (video.readyState >= video.HAVE_METADATA) seek()
    // Some media engines apply a pre-metadata seek only once metadata is ready.
    video.addEventListener('loadedmetadata', seek)
    return () => video.removeEventListener('loadedmetadata', seek)
  }, [src, runtime?.currentTime, runtime?.seekSerial])

  useEffect(() => {
    const video = ref.current!
    if (runtime?.playing) {
      void video.play()?.catch(() => { /* Playback may require a user gesture. */ })
    } else {
      video.pause()
    }
  }, [src, runtime?.playing])

  const objectFit = fit === 'contain' ? 'contain' : fit === 'stretch' ? 'fill' : 'cover'
  return (
    <video
      ref={ref}
      data-testid={`prototype-video-${nodeId}`}
      data-playing={String(!!runtime?.playing)}
      data-current-time={String(runtime?.currentTime ?? 0)}
      data-muted={String(!!runtime?.muted)}
      poster={poster}
      muted={runtime?.muted ?? false}
      playsInline
      style={{
        position: 'absolute',
        left,
        top,
        width,
        height,
        objectFit,
        borderRadius: `${radii[0]}px ${radii[1]}px ${radii[2]}px ${radii[3]}px`,
        pointerEvents: 'none',
        zIndex: 1,
      }}
    />
  )
}

function Overlay({
  sketch,
  motion,
  doc,
  id,
  pageId,
  entries,
  box,
  zoom,
  valuesKey,
  inactive = false,
  blocked,
  dispatch,
  hotspotEvents,
}: {
  sketch: boolean
  motion?: SketchOverlayMotion
  doc: DesignDocument
  id: string
  pageId: string
  entries: ReturnType<typeof scene>
  box: ReturnType<typeof scene>[number]['bounds']
  zoom: number
  valuesKey: string
  inactive?: boolean
  blocked: (id: string) => boolean
  dispatch: (id: string, trigger: Interaction['trigger'], only?: Interaction) => void
  hotspotEvents: (id: string) => DOMAttributes<HTMLButtonElement>
}) {
  const { tr } = useProfessionalDialogText()
  const parents = allParents(doc)
  const nodes = { ...doc.nodes },
    children = new Set<string>()
  const visit = (id: string) => {
    children.add(id)
    doc.nodes[id].children.forEach(visit)
  }
  visit(id)
  const omit = sketch && !isSketchFrameFillIncludedInExport(doc, nodes[id])
  const transparent = sketch && (omit || nodes[id].opacity !== 1 || nodes[id].radii.some(v => v > 0) ||
    !nodes[id].fills.some(fill => fill.kind === 'solid' && fill.visible && fill.opacity === 1 && fill.color.length === 7))
  const element = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = element.current, host = el?.closest<HTMLElement>('[data-prototype-overlay]')
    if (!el?.animate || !host || !motion?.duration || motion.style === 'none' || reducedMotionRequested()) return
    const { style, duration, easing } = motion
    const own = el.getBoundingClientRect(), view = host.getBoundingClientRect()
    const x = style === 'slide-left' ? view.left - own.right : style === 'slide-right' ? view.right - own.left : 0
    const y = style === 'slide-top' ? view.top - own.bottom : style === 'slide-bottom' ? view.bottom - own.top : 0
    const frames = Array.from({ length: 61 }, (_, i) => {
      const progress = prototypeEase(easing, i / 60)
      return style === 'dissolve' ? { opacity: Math.max(0, Math.min(1, progress)) }
        : { transform: `translate(${x * (1 - progress)}px, ${y * (1 - progress)}px)` }
    })
    const animation = el.animate(frames, { duration })
    return () => animation.cancel()
  }, [id, motion?.serial])
  let at = id
  while (parents.has(at)) {
    const parent = parents.get(at)!,
      siblings = nodes[parent]?.children || doc.pages.find((p) => p.id === parent)!.children
    for (const sibling of siblings)
      if (sibling !== at) nodes[sibling] = { ...nodes[sibling], visible: false }
    at = parent
  }
  useEffect(() => {
    if (inactive) return
    const timers: number[] = []
    for (const target of children)
      for (const e of effectivePrototypeInteractions(doc, target))
        if (e.trigger === 'after-delay')
          timers.push(window.setTimeout(() => dispatch(target, e.trigger, e), e.delayMs || 0))
    return () => timers.forEach(clearTimeout)
  }, [id, valuesKey, inactive])
  return (
    <div
      className="prototype-overlay"
      ref={element}
      style={{
        position: 'relative',
        width: box.width * zoom,
        height: box.height * zoom,
        background: sketch ? 'transparent' : 'white',
        boxShadow: sketch ? undefined : '0 8px 40px #0005',
      }}
    >
      {transparent ? <TransparentOverlay doc={doc} id={id} pageId={pageId} box={box} zoom={zoom} /> :
      <KernelSurface
        document={{ ...doc, nodes }}
        pageId={pageId}
        width={Math.ceil(box.width * zoom)}
        height={Math.ceil(box.height * zoom)}
        view={{ x: -box.x * zoom, y: -box.y * zoom, zoom }}
        grid={false}
      />}
      {entries
        .filter((e) => children.has(e.id) && effectivePrototypeInteractions(doc, e.id).length > 0)
        .map((e) => {
          const m = e.matrix
          return (
            <button
              type="button"
              key={e.id}
              className="prototype-hotspot"
              aria-label={doc.nodes[e.id].name || tr('弹层交互')}
              data-prototype-owner={e.id}
              disabled={blocked(e.id)}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: doc.nodes[e.id].width,
                height: doc.nodes[e.id].height,
                transformOrigin: '0 0',
                transform: `matrix(${m[0] * zoom},${m[1] * zoom},${m[2] * zoom},${m[3] * zoom},${(m[4] - box.x) * zoom},${(m[5] - box.y) * zoom})`,
              }}
              {...hotspotEvents(e.id)}
            />
          )
        })}
    </div>
  )
}
