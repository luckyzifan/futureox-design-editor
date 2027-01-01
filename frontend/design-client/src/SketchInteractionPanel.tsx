import { SketchSelect } from './SketchSelect'
import { useMemo, useState } from 'react'
import { ChevronRight, Layers, PanelsTopLeft } from 'lucide-react'
import { SKETCH_BACK_CURVES, sketchFlowOverlay, setSketchFlowOverlay, sketchOverlay, setSketchOverlay } from './sketch-overlay'
import { setSketchAnimation, setSketchTrigger, sketchPrototypeLabels } from './sketch-prototype-menu'
import { SketchScrollControls } from './SketchScrollControls'
import { autoLinkLabel, isSketchAutoLink } from './sketch-auto-link'
import { isSketchVisibility, sketchVisibility, setSketchVisibility, type SketchVisibility } from './sketch-visibility'
import { canConvertToHotspot, canSetPrototypeStart, convertSelectionToHotspot, ensureSketchOverlayTarget, isSketchStartFrame, setSketchStart, setSketchNavigation, sketchFrameTargets,
  sketchPrimaryInteraction as primaryInteraction, sketchNavigationIndex as navigationIndex, sketchWireSources } from './sketch-prototype-actions'
import { outerPrototypeFrame } from './prototype-flows'
import './sketch-prototyping.css'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, protectedPageIds } from './protected-node'
import { assignFixedToViewport, type Interaction, type PrototypeAction, type PrototypeEasing, type PrototypeOverflow, type PrototypeTransitionStyle } from './prototype'
import { isPointerDelayTrigger, prototypeRecordedKey } from './prototype-triggers'
import {
  clearPrototypeExtendedKeyAt,
  formatPrototypeKeyDisplay,
  resolvePrototypeInteractionKey,
  shiftPrototypeExtendedKeysAfterRemove,
  writePrototypeInteractionKey,
} from './prototype-key-bindings'
import { PrototypeKeyModifierChips } from './prototype-presentation-controls'
import { isSketchHotspot } from './sketch-hotspot'
import { usePropertyText } from './property-interface-messages'
import { DraftInput } from './DraftInput'

const automatic = '__automatic_frame__'
const previous = '__previous_frame__'
const mixed = '__mixed__'
const visibilityIndex = (event: Interaction | undefined) =>
  event?.actions.findIndex(action => action.kind === 'set-visibility') ?? -1

function navigationAction(event: Interaction | undefined): PrototypeAction | undefined {
  const index = navigationIndex(event)
  return index >= 0 ? event?.actions[index] : undefined
}

function validTiming(raw: string, limit: number) {
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 && value <= limit
}

const triggers: readonly { value: Interaction['trigger']; zh: string; en: string }[] = [
  { value: 'click', ...sketchPrototypeLabels('sketch-trigger-tap') },
  { value: 'drag', zh: '拖动时', en: 'On drag' },
  { value: 'mouse-down', ...sketchPrototypeLabels('sketch-trigger-press') },
  { value: 'mouse-up', zh: '鼠标松开', en: 'Mouse up' },
  { value: 'touch-down', zh: '触摸按下', en: 'Touch down' },
  { value: 'touch-up', zh: '触摸抬起', en: 'Touch up' },
  { value: 'hover', ...sketchPrototypeLabels('sketch-trigger-hover') },
  { value: 'leave', zh: '离开时', en: 'On leave' },
  { value: 'while-hovering', zh: '悬停期间', en: 'While hovering' },
  { value: 'while-pressing', zh: '按住期间', en: 'While pressing' },
  { value: 'key', zh: '键盘/手柄', en: 'Key/Gamepad' },
  { value: 'after-delay', zh: '延迟后', en: 'After delay' },
]

const animations: readonly { value: PrototypeTransitionStyle | 'smart'; zh: string; en: string }[] = [
  { value: 'none', ...sketchPrototypeLabels('sketch-animation-instant') },
  { value: 'smart', ...sketchPrototypeLabels('sketch-animation-smart') },
  { value: 'dissolve', ...sketchPrototypeLabels('sketch-animation-dissolve') },
  { value: 'slide-right', zh: '从右侧滑入', en: 'Slide from right' },
  { value: 'slide-left', zh: '从左侧滑入', en: 'Slide from left' },
  { value: 'slide-bottom', zh: '从底部滑入', en: 'Slide from bottom' },
  { value: 'slide-top', zh: '从顶部滑入', en: 'Slide from top' },
]

const easings: readonly { value: string; zh: string; en: string }[] = [
  { value: '', zh: '默认（缓出）', en: 'Default (Ease Out)' },
  { value: 'linear', zh: '线性', en: 'Linear' },
  { value: 'ease-in', zh: '缓入', en: 'Ease In' },
  { value: 'ease-out', zh: '缓出', en: 'Ease Out' },
  { value: 'ease-in-out', zh: '缓入缓出', en: 'Ease In Out' },
  { value: SKETCH_BACK_CURVES.in, zh: '缓入回弹', en: 'Ease In Back' },
  { value: SKETCH_BACK_CURVES.out, zh: '缓出回弹', en: 'Ease Out Back' },
  { value: SKETCH_BACK_CURVES.both, zh: '缓入缓出回弹', en: 'Ease In Out Back' },
  { value: 'spring', zh: '弹簧', en: 'Spring' },
]

function common<T>(values: readonly T[]): T | typeof mixed {
  return values.length > 0 && values.every(value => Object.is(value, values[0])) ? values[0] : mixed
}

export function SketchInteractionPanel({ editor, doc, selection, armed, inline = false, floating = false, showOverlay }: {
  showOverlay?: (frame: string, source?: string) => void
  floating?: boolean
  editor: Editor
  doc: DesignDocument
  selection: readonly string[]
  armed: boolean
  inline?: boolean
}) {
  const { locale } = usePropertyText()
  const english = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const [activeEvent, setActiveEvent] = useState<{ id: string; index: number } | null>(null)
  const currentPageId = editor.state.page
  const parents = editor.parentMap(doc)
  const wireSources = sketchWireSources(editor)
  const selectedIds = selection.filter(id => !!doc.nodes[id])
  const batch = selectedIds.length > 1
  const nodeIds = batch && wireSources.length === selectedIds.length ? wireSources : selectedIds
  const layers = nodeIds.map(id => doc.nodes[id]).filter((node): node is DesignNode => !!node)
  const only = layers.length === 1 ? layers[0] : undefined
  const documentOptions = useMemo(() => {
    const denseParents = editor.parentMap(doc)
    const protectedPages = protectedPageIds(doc)
    const protectedScope = createProtectedNodeScope(doc, denseParents)
    const frames: DesignNode[] = []
    const toggleableLayers: DesignNode[] = []
    const visitedFrames = new Set<string>()
    const collectFrames = (ids: readonly string[]) => {
      for (const id of ids) {
        if (visitedFrames.has(id)) continue
        visitedFrames.add(id)
        const node = doc.nodes[id]
        if (!node) continue
        if (protectedNodeReason(doc, node.id, protectedScope) !== null) continue
        if (node.kind === 'frame') frames.push(node)
        if (node.children.length) collectFrames(node.children)
      }
    }
    for (const page of doc.pages) {
      if (protectedPages.has(page.id)) continue
      collectFrames(page.children)
    }
    if (!protectedPages.has(currentPageId)) {
      const currentPage = doc.pages.find(page => page.id === currentPageId)
      const visitedToggleable = new Set<string>()
      const collectToggleable = (ids: readonly string[]) => {
        for (const id of ids) {
          if (visitedToggleable.has(id)) continue
          visitedToggleable.add(id)
          const node = doc.nodes[id]
          if (!node) continue
          if (protectedNodeReason(doc, node.id, protectedScope) !== null) continue
          if (node.kind !== 'slice') toggleableLayers.push(node)
          if (node.children.length) collectToggleable(node.children)
        }
      }
      if (currentPage) collectToggleable(currentPage.children)
    }
    return { frames, toggleableLayers, frameTargets: sketchFrameTargets(doc), parents: denseParents }
  }, [doc, editor, currentPageId])
  if (floating && (!layers.length || (!!only && (only.kind === 'section' || only.kind === 'slice')))) {
    if (editor.state.sketchWire) return <section className="sketch-interaction-panel">
      <h3>{english ? 'Navigation' : '导航'}</h3>
      <SketchSelect aria-label={english ? 'Target' : '目标'} disabled={readOnly || isProtectedPage(doc, currentPageId)} value="" onChange={event => {
        if (readOnly || editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) return
        const target = event.currentTarget.value, ids = sketchWireSources(editor)
        if (target && ids.length) editor.change('连接原型画框', draft =>
          setSketchNavigation(draft, ids, target === previous || target === automatic ? null : target, target === automatic))
      }}>
        <option value="">{english ? 'None' : '无'}</option>
        <option value={previous}>{english ? 'Previous Frame' : '上一个画框'}</option>
        <option value={automatic}>{autoLinkLabel(locale)}</option>
        {documentOptions.frameTargets.map(({page, frames}) => <optgroup key={page.id} label={page.name}>
          {frames.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
        </optgroup>)}
      </SketchSelect>
    </section>
    return <section className="sketch-interaction-panel"><h3>{english ? 'Create Interaction' : '创建交互'}</h3>
      <p>{english ? 'Click a layer to link it, or drag on the canvas to draw a hotspot.' : <>点击图层创建交互，<wbr />或在画布上拖动以绘制热区。</>}</p></section>
  }
  if (!batch && only?.kind === 'section') return null
  if (!layers.length) {
    if (!armed) return null
    return <section className="sketch-interaction-panel" aria-label={english ? 'Interaction' : '交互'}>
      <h3>{english ? 'Interaction' : '交互'}</h3>
      <p>{english ? 'Drag on the canvas to draw a hotspot.' : '在画布上拖动以绘制热区。'}</p>
    </section>
  }
  const denseParents = documentOptions.parents
  const lockedFor = (id: string) => {
    for (let at: string | undefined = id; at; at = denseParents.get(at)) if (doc.nodes[at]?.locked) return true
    return false
  }
  const anyLocked = nodeIds.some(lockedFor)
  const allEditable = nodeIds.every(id => wireSources.includes(id))
  const layerLocked = readOnly || isProtectedPage(doc, currentPageId) || anyLocked || !allEditable
  const hotspot = only && isSketchHotspot(doc, only) ? only : undefined
  const allFrames = layers.length > 0 && layers.every(node => node.kind === 'frame')
  const frameIds = allFrames ? nodeIds : []
  const singleId = !batch && only ? only.id : undefined
  const singleEvents = singleId ? doc.prototype?.interactions[singleId] ?? [] : []
  const singlePrimary = singleId ? primaryInteraction(singleEvents, singleId) : undefined
  const singlePrimaryIndex = singlePrimary ? singleEvents.indexOf(singlePrimary) : -1
  const singleActiveIndex = singleId && activeEvent?.id === singleId &&
    activeEvent.index >= 0 && activeEvent.index < singleEvents.length &&
    !isSketchVisibility(singleId, singleEvents[activeEvent.index])
    ? activeEvent.index : singlePrimaryIndex
  const singleEditableIndices = singleId
    ? singleEvents.flatMap((event, index) => isSketchVisibility(singleId, event) ? [] : [index])
    : []
  const eventAt = (id: string) => {
    if (singleId && id === singleId) {
      return singleActiveIndex >= 0 ? doc.prototype?.interactions[singleId]?.[singleActiveIndex] : undefined
    }
    return primaryInteraction(doc.prototype?.interactions[id], id)
  }
  const actionAt = (id: string) => navigationAction(eventAt(id))
  const events = nodeIds.map(eventAt)
  const actions = nodeIds.map(actionAt)
  const allHaveEvent = events.every(Boolean)
  const anyEvent = events.some(Boolean)
  const allHaveAction = actions.every(Boolean)
  const allNavigate = actions.length > 0 && actions.every(action => action?.kind === 'navigate')
  const title = floating ? (english ? 'Navigation' : '导航') : english ? 'Interaction' : '交互'
  const targetLabel = english ? 'Link to' : '链接到'
  const openAsLabel = english ? 'Open as' : '打开方式'
  const frameTitle = english ? 'Frame settings' : '画框设置'
  const startLabel = english ? 'Start point' : '起点'
  const scrollLabel = english ? 'Scrolling' : '滚动方向'
  const triggerLabel = english ? 'Trigger On' : '触发方式'
  const animationLabel = english ? 'Animation Type' : '动画类型'
  const durationUnit = 1
  const durationLabel = english ? 'Duration (ms)' : '时长（毫秒）'
  const easingLabel = english ? 'Easing' : '缓动'
  const delayLabel = english ? 'Delay (ms)' : '延迟（毫秒）'
  const maintainScrollLabel = english ? 'Maintain scroll position after click' : '点击后保持滚动位置'
  const fixedLabel = english ? 'Fix position when scrolling' : '滚动时保持固定'
  const addLabel = english ? 'Add interaction' : '新增交互'
  const removeLabel = english ? 'Remove interaction' : '移除交互'
  const update = (label: string, change: (draft: DesignDocument, event: Interaction | undefined, id: string) => void) =>
    editor.change(label, draft => {
      const draftParents = editor.parentMap(draft)
      const sources = sketchWireSources(editor)
      for (const id of nodeIds) {
        const targetNode = draft.nodes[id]
        if (!targetNode) continue
        let draftLocked = false
        for (let at: string | undefined = id; at; at = draftParents.get(at)) {
          if (draft.nodes[at]?.locked) { draftLocked = true; break }
        }
        if (draftLocked) return
        if (floating && !sources.includes(id)) return
        const active = singleId && id === singleId && singleActiveIndex >= 0
          ? draft.prototype?.interactions[id]?.[singleActiveIndex]
          : undefined
        const event = active && !isSketchVisibility(id, active)
          ? active
          : primaryInteraction(draft.prototype?.interactions[id], id)
        change(draft, event, id)
      }
    })
  const setVisibility = (rule?: SketchVisibility) =>
    update('修改图层可见性', (draft, _event, id) => setSketchVisibility(draft, id, rule))
  const addVisibility = () => update('添加图层可见性', (draft, _event, id) => {
    if (!sketchVisibility(draft, id)) setSketchVisibility(draft, id, { mode: 'show', trigger: 'hover' })
  })
  const removeVisibility = () => update('移除图层可见性', (draft, _event, id) => setSketchVisibility(draft, id, undefined))
  const addVisibilityTarget = (selected: string) => {
    if (!selected) return
    const added: { value?: { id: string; index: number } } = {}
    update('添加图层显隐动作', (draft, event, id) => {
      if (!draft.nodes[selected]) return
      const draftParents = editor.parentMap(draft)
      if (protectedNodeReason(draft, selected, createProtectedNodeScope(draft, draftParents)) !== null) return
      const interactions = (draft.prototype ??= { interactions: {} }).interactions
      const list = interactions[id] ??= []
      let current = event
      if (!current) {
        current = { trigger: 'click', actions: [] }
        list.push(current)
        added.value = { id, index: list.length - 1 }
      }
      if (!current.actions.some(action => action.kind === 'set-visibility' && action.target === selected)) {
        current.actions.push({ kind: 'set-visibility', target: selected, value: 'toggle' })
      }
    })
    if (added.value && !batch) setActiveEvent(added.value)
  }
  const removeVisibilityTarget = (index: number) => update('修改图层显隐动作', (draft, event, id) => {
    if (!event) return
    const at = event.actions.findIndex((item, position) => position === index && item.kind === 'set-visibility')
    if (at < 0) return
    event.actions.splice(at, 1)
    if (!event.actions.length && !event.endActions?.length) {
      const interactions = draft.prototype?.interactions
      const list = interactions?.[id]
      if (list) {
        const eventAtList = list.indexOf(event)
        if (eventAtList >= 0) list.splice(eventAtList, 1)
        if (!list.length) delete interactions[id]
      }
      if (draft.prototype && !Object.keys(draft.prototype.interactions).length && !draft.prototype.startNode && !draft.prototype.flows?.length)
        delete draft.prototype
    }
  })
  const setVisibilityTarget = (index: number, selected: string) => {
    if (!selected) { removeVisibilityTarget(index); return }
    update('修改图层显隐动作', (draft, event) => {
      if (!event || !draft.nodes[selected]) return
      const draftParents = editor.parentMap(draft)
      if (protectedNodeReason(draft, selected, createProtectedNodeScope(draft, draftParents)) !== null) return
      const action = event.actions.find((item, position) => position === index && item.kind === 'set-visibility')
      if (action) action.target = selected
    })
  }
  const setVisibilityTargetMode = (index: number, mode: 'toggle' | 'show' | 'hide') =>
    update('修改显隐方式', (_draft, event) => {
      if (!event) return
      const action = event.actions.find((item, position) => position === index && item.kind === 'set-visibility')
      if (action) action.value = mode
    })
  const visList = nodeIds.map(id => sketchVisibility(doc, id))
  const visCommon = visList.length > 0 && visList[0] &&
    visList.every(rule => !!rule && rule.mode === visList[0]?.mode && rule.trigger === visList[0]?.trigger)
    ? visList[0] : undefined
  const allVisibility = visList.every(Boolean)
  const visActions = nodeIds.map(id => {
    const current = eventAt(id)
    const at = visibilityIndex(current)
    return current && at >= 0 ? current.actions[at] : undefined
  })
  const singleVisibilityActions = singleId
    ? (eventAt(singleId)?.actions ?? []).flatMap((action, index) =>
        action.kind === 'set-visibility' ? [{ action, index }] : [])
    : []
  const singleHasEvent = !!singleId && !!eventAt(singleId)
  const visibility = visCommon
  const targetsFor = nodeIds.map(id => {
    const action = actionAt(id)
    return isSketchAutoLink(action, id) ? automatic : action?.kind === 'back' ? previous : action?.target ?? ''
  })
  const commonTarget = common(targetsFor)
  const target = commonTarget === mixed ? mixed : commonTarget
  const targetTitle = target === previous ? (english ? 'Previous frame' : '上一画框')
    : target === automatic ? autoLinkLabel(locale)
    : target === mixed ? (english ? 'Mixed' : '混合')
    : target ? doc.nodes[target]?.name ?? target
    : (english ? 'None' : '无')
  const destination = target && target !== previous && target !== automatic && target !== mixed
    ? sketchOverlay(doc, doc.nodes[target]) : undefined
  const linkOptions = layers.map(node => sketchFlowOverlay(doc, node))
  const firstLinkOptions = linkOptions[0]
  const closeExisting = linkOptions.length > 0 && linkOptions.every(options => options?.closeExisting === true)
  const overlayValues = allFrames ? layers.map(node => sketchOverlay(doc, node)) : []
  const overlayAll = overlayValues.length > 0 && overlayValues.every(Boolean)
  const overlayAny = overlayValues.some(Boolean)
  const overlay = overlayAll ? overlayValues[0] : undefined
  const overflowValues = allFrames ? layers.map(node => node.prototypeOverflow ?? 'none') : []
  const commonOverflow = common(overflowValues)
  const triggerValues = events.map(event => event?.trigger ?? 'click')
  const commonTrigger = common(triggerValues)
  const trigger = commonTrigger === mixed ? 'click' : commonTrigger
  const animationValues = actions.map(action => {
    if (!action) return 'none'
    if (action.kind === 'overlay') return action.transitionStyle ?? 'dissolve'
    return action.transitionStyle ?? 'smart'
  })
  const commonAnimation = common(animationValues)
  const animation = commonAnimation === mixed ? 'none' : commonAnimation
  const animationSelectValue = commonAnimation === mixed ? mixed : animation
  const durationValues = actions.map(action => action?.durationMs)
  const commonDuration = common(durationValues)
  const easingValues = actions.map(action => action?.easingCurve ?? '')
  const commonEasing = common(easingValues)
  const easingValue = commonEasing === mixed ? mixed : commonEasing
  const durationDisabled = layerLocked || !allHaveAction || animation === 'none'
  const endValues = events.map(event => event?.endActions?.[0]?.kind ?? '')
  const commonEnd = common(endValues)
  const endValue = commonEnd === mixed ? '' : commonEnd
  const delayValues = events.map(event => event?.delayMs ?? 0)
  const commonDelay = common(delayValues)
  const delayValue = commonDelay === mixed ? 0 : commonDelay
  const resolvedKeyValues = nodeIds.map((id, idx) => {
    const ev = events[idx]
    if (!ev) return 'Enter'
    const list = doc.prototype?.interactions[id] ?? []
    const evIdx = list.indexOf(ev)
    return resolvePrototypeInteractionKey(doc, id, ev, evIdx >= 0 ? evIdx : 0) ?? ev.key ?? 'Enter'
  })
  const keyValues = resolvedKeyValues.map(key => key.startsWith('Gamepad:') ? '' : formatPrototypeKeyDisplay(key))
  const commonKey = common(keyValues)
  const keyValue = commonKey === mixed ? '' : commonKey
  const commonRawKey = common(resolvedKeyValues)
  const rawKeyValue = commonRawKey === mixed ? 'Enter' : commonRawKey
  const gamepadValues = resolvedKeyValues.map(key => key.startsWith('Gamepad:') ? key.slice('Gamepad:'.length) : '')
  const commonGamepad = common(gamepadValues)
  const gamepadValue = commonGamepad === mixed ? '' : commonGamepad
  const toggleTargets = visActions.map(action => action?.target ?? '')
  const commonToggleTarget = common(toggleTargets)
  const toggleTarget = commonToggleTarget === mixed ? '' : commonToggleTarget
  const visModeValues = visActions.map(action =>
    action?.value === true || action?.value === 'show' ? 'show'
    : action?.value === false || action?.value === 'hide' ? 'hide'
    : 'toggle')
  const commonVisMode = common(visModeValues)
  const visMode = visModeValues.length === 0 ? 'toggle' : commonVisMode === mixed ? mixed : commonVisMode
  const actionKindValues = actions.map(action => action?.kind === 'overlay' ? 'overlay' : 'navigate')
  const commonActionKind = common(actionKindValues)
  const openAsValue = commonActionKind === 'overlay' ? 'overlay' : 'navigate'
  const topLevel = (node: DesignNode) => node.kind === 'frame' && outerPrototypeFrame(doc, node.id, denseParents) === node.id
  const fixedNodes = layers.filter(node => !topLevel(node))
  const fixedChecked = fixedNodes.length > 0 && fixedNodes.every(node => node.fixedToViewport === true)
  const startBlocked = nodeIds.some(id => {
    const node = doc.nodes[id]
    return !!node && node.kind === 'frame' && !node.locked && !sketchOverlay(doc, node) &&
      outerPrototypeFrame(doc, id, denseParents) === id && wireSources.includes(id)
  }) && (nodeIds.length === 1 ? canSetPrototypeStart(editor) : true)
  const visibilityStartBlocked = nodeIds.length === 1 ? canSetPrototypeStart(editor) : startBlocked
  const expanded = !inline || anyEvent || !!hotspot || floating && !!editor.state.sketchWire
  const showVisibilityActions = singleId
    ? (floating ? singleHasEvent || singleVisibilityActions.length > 0 : expanded)
    : (floating ? visActions.some(Boolean) : expanded)
  const { frames, toggleableLayers } = documentOptions
  const overlayButton = (id: string, source: string | undefined, settings?: Record<string, unknown>) => {
    const relative = settings?.overlayType === 1
    return <button type="button" data-testid={source ? 'overlay-link-options' : 'overlay-frame-options'}
      disabled={layerLocked}
      className="sketch-overlay-button" onClick={() => showOverlay?.(id, source)}>
      {relative ? <Layers size={15}/> : <PanelsTopLeft size={15}/>}
      {relative ? (english ? 'Aligned to Layer' : '对齐于图层') : (english ? 'Aligned to View' : '对齐于视图')}
      <ChevronRight size={13}/>
    </button>
  }
  const addInteraction = () => {
    const added: { value?: { id: string; index: number } } = {}
    update('新增交互', (draft, existing, id) => {
      const node = draft.nodes[id]
      if (!node || node.locked) return
      const interactions = (draft.prototype ??= { interactions: {} }).interactions
      const list = interactions[id] ??= []
      const editable = list.filter(item => !isSketchVisibility(id, item))
      if (floating && !existing && !editable.length) {
        setSketchNavigation(draft, [id], '')
        const created = list.find(item => !isSketchVisibility(id, item) && item.trigger === 'click') ??
          list.find(item => !isSketchVisibility(id, item)) ?? list.at(-1)
        if (created) added.value = { id, index: list.indexOf(created) }
        return
      }
      // A layer may combine several triggers (for example Hover opens an
      // overlay while Click navigates). Pick the next unused trigger.
      const usedTriggers = new Set(editable.map(item => item.trigger))
      const triggerOrder: Interaction['trigger'][] = ['click', 'hover', 'mouse-down', 'while-hovering', 'while-pressing', 'after-delay', 'key', 'drag', 'mouse-up', 'leave', 'touch-down', 'touch-up']
      const trigger = triggerOrder.find(candidate => !usedTriggers.has(candidate)) ?? 'click'
      const draftParents = editor.parentMap(draft)
      let containingFrame: string | undefined = id
      while (containingFrame && draft.nodes[containingFrame]) {
        if (draft.nodes[containingFrame].kind === 'frame') break
        containingFrame = draftParents.get(containingFrame)
      }
      const draftProtectedPages = protectedPageIds(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      const isValidFrameTarget = (item: DesignNode | undefined): item is DesignNode =>
        !!item && item.kind === 'frame' && !item.instanceOrigin &&
        protectedNodeReason(draft, item.id, draftScope) === null
      const pageFrames = draftProtectedPages.has(editor.state.page)
        ? []
        : (draft.pages.find(item => item.id === editor.state.page)?.children ?? [])
            .map(child => draft.nodes[child])
            .filter(isValidFrameTarget)
      const userFramesList: DesignNode[] = []
      const seenFrames = new Set<string>()
      const collectUserFrames = (childIds: readonly string[]) => {
        for (const childId of childIds) {
          if (seenFrames.has(childId)) continue
          seenFrames.add(childId)
          const child = draft.nodes[childId]
          if (!child) continue
          if (isValidFrameTarget(child)) userFramesList.push(child)
          if (child.children.length) collectUserFrames(child.children)
        }
      }
      for (const p of draft.pages) {
        if (draftProtectedPages.has(p.id)) continue
        collectUserFrames(p.children)
      }
      const candidate = pageFrames.find(item => item.id !== id && item.id !== containingFrame)
        ?? userFramesList.find(item => item.id !== id && item.id !== containingFrame)
        ?? userFramesList.find(item => item.id !== id)
      list.push({
        trigger,
        actions: candidate ? [{ kind: 'navigate', target: candidate.id, transitionStyle: 'none' }] : [],
      })
      added.value = { id, index: list.length - 1 }
    })
    if (added.value && !batch) setActiveEvent(added.value)
  }
  const removeInteraction = () => {
    update('移除链接', (draft, existing, id) => {
      const node = draft.nodes[id]
      if (!node || node.locked || !existing || !draft.prototype) return
      const interactions = draft.prototype.interactions
      const list = interactions[id]
      if (!list) return
      const at = list.indexOf(existing)
      if (at >= 0) {
        list.splice(at, 1)
        shiftPrototypeExtendedKeysAfterRemove(draft, id, at)
      }
      if (navigationAction(existing)) setSketchFlowOverlay(draft, node)
      if (!list.length) delete interactions[id]
      if (!Object.keys(interactions).length && !draft.prototype.startNode && !draft.prototype.flows?.length)
        delete draft.prototype
    })
    if (singleId) setActiveEvent(null)
  }
  const addButtonsDisabled = layerLocked
  const addH3Class = !allHaveEvent && !layerLocked ? 'sketch-section-add' : undefined
  const visibilityAddLabel = allVisibility ? (english ? 'Remove Visibility' : '移除可见性') : (english ? 'Add Visibility' : '添加可见性')
  const visibilityDisabled = layerLocked || visibilityStartBlocked
  const visibilityHeaderAdd = () => {
    if (visibilityDisabled) return
    if (allVisibility) removeVisibility()
    else addVisibility()
  }
  const targetSelectValue = target
  const destinationValid = target && target !== previous && target !== automatic && target !== mixed ? target : ''
  const destinationOverlay = destinationValid ? sketchOverlay(doc, doc.nodes[destinationValid]) : undefined
  const overlayLinkSettings = firstLinkOptions?.settings ?? destinationOverlay?.settings
  const springActions = actions.filter((action): action is PrototypeAction => !!action &&
    (action.kind === 'navigate' || action.kind === 'back' || action.kind === 'overlay') &&
    (action.easingCurve === 'spring' || !!action.easingCurve?.endsWith('-spring')))
  return <>
    {allFrames && <section className="sketch-interaction-panel sketch-prototype-frame" aria-label={frameTitle}>
      {!floating && <h3>{frameTitle}</h3>}
      <label>{floating ? (english ? 'Use as Start Point' : '设为起点') : startLabel}<input type="checkbox" role="switch" aria-label={startLabel} disabled={nodeIds.length !== 1 || !canSetPrototypeStart(editor)}
        checked={nodeIds.every(id => isSketchStartFrame(doc, id))} onChange={event => {
          const enabled = event.currentTarget.checked
          update('设置原型起点', (draft, _event, id) => {
            const targetNode = draft.nodes[id]
            if (!targetNode || targetNode.locked) return
            setSketchStart(draft, editor.state.page, id, enabled)
          })
        }} /></label>
      {(batch || canSetPrototypeStart(editor) || overlayAny) && <>
        <label>{english ? 'Use as Overlay' : '设置为覆盖层'}
          <input type="checkbox" role="switch" data-testid="sketch-overlay" disabled={layerLocked} checked={overlayAll}
            aria-checked={overlayAny && !overlayAll ? 'mixed' : overlayAll}
            onChange={e => {
              const enabled = e.target.checked
              update('设置画框覆盖层', (draft, _event, id) => {
                if (enabled) setSketchStart(draft, editor.state.page, id, false)
                setSketchOverlay(draft, id, enabled ? 0 : undefined)
              })
            }} />
        </label>
        {overlay && showOverlay && only && overlayButton(only.id, undefined, overlay.settings)}
      </>}
      {floating || inline ? <SketchScrollControls editor={editor} layers={layers} english={english} /> : <label>{scrollLabel}<SketchSelect aria-label={scrollLabel} value={commonOverflow === mixed ? mixed : commonOverflow} disabled={layerLocked}
        onChange={event => {
          const raw = event.currentTarget.value
          if (raw === mixed) return
          const overflow = raw as PrototypeOverflow
          editor.updateProperties(frameIds, frame => { frame.prototypeOverflow = overflow; if (overflow !== 'none') frame.clip = true }, '设置原型溢出滚动')
        }}>
        {commonOverflow === mixed && <option value={mixed} disabled>{english ? 'Mixed' : '混合'}</option>}
        <option value="none">{english ? 'None' : '无'}</option>
        <option value="vertical">{english ? 'Vertical' : '垂直'}</option>
        <option value="horizontal">{english ? 'Horizontal' : '水平'}</option>
        <option value="both">{english ? 'Both axes' : '双向'}</option>
      </SketchSelect></label>}
    </section>}
    <section className="sketch-interaction-panel" aria-label={title} data-hotspot={hotspot ? 'true' : undefined} data-inline={inline ? 'true' : undefined}>
    <header className="sketch-interaction-header">
      <h3 className={addH3Class} title={!layerLocked ? (english ? 'Add interaction' : '新增交互') : undefined}
        onClick={() => { if (!layerLocked) addInteraction() }}>{title}</h3>
      {floating && actions[0] && canConvertToHotspot(editor) &&
        <button type="button" title={english ? 'Convert to Hotspot' : '转换为热区'}
          onClick={() => convertSelectionToHotspot(editor)}>↝</button>}
      <button type="button" className="sketch-interaction-action" aria-label={addLabel}
        title={english ? 'Add new interaction to layer.' : '新增交互至图层。'} disabled={addButtonsDisabled}
        onClick={addInteraction}>+</button>
      {anyEvent && <button type="button" className="sketch-interaction-action" aria-label={removeLabel}
        title={english ? 'Remove link from layer.' : '从图层上移除链接。'} disabled={layerLocked}
        onClick={removeInteraction}>−</button>}
    </header>
    {singleId && singleEditableIndices.length > 1 && <div className="sketch-interaction-events" data-testid="sketch-interaction-events">
      {singleEditableIndices.map(index => {
        const item = singleEvents[index], match = triggers.find(entry => entry.value === item.trigger)
        return <button type="button" key={index} aria-pressed={index === singleActiveIndex}
          onClick={() => setActiveEvent({ id: singleId, index })}>
          {match ? (english ? match.en : match.zh) : item.trigger}
        </button>
      })}
    </div>}
    {expanded && <>
    <label className="sketch-prototype-target">{floating ? (english ? 'Target' : '目标') : targetLabel}<SketchSelect aria-label={targetLabel} title={targetTitle}
      disabled={layerLocked} value={targetSelectValue}
      onChange={change => {
        const selected = change.currentTarget.value
        if (selected === mixed) return
        update('修改交互', (draft, event, id) => {
          setSketchNavigation(draft, [id], selected === previous || selected === automatic ? null : selected, selected === automatic, event)
          if (!floating && !selected && event && !event.actions.length) {
            const interactions = draft.prototype?.interactions
            const list = interactions?.[id]
            if (!interactions || !list) return
            const at = list.indexOf(event)
            if (at >= 0) list.splice(at, 1)
            if (!list.length) delete interactions[id]
          }
        })
      }}>
      {target === mixed && <option value={mixed} disabled>{english ? 'Mixed' : '混合'}</option>}
      <option value="">{english ? 'None' : '无'}</option>
      <option value={previous}>{english ? 'Previous frame' : '上一画框'}</option>
      <option value={automatic}>{autoLinkLabel(locale)}</option>
      {firstActionTarget(actions, target, automatic, doc) && <option value={firstActionTarget(actions, target, automatic, doc)}>{doc.nodes[firstActionTarget(actions, target, automatic, doc) ?? '']?.name ?? firstActionTarget(actions, target, automatic, doc)}</option>}
      {floating ? documentOptions.frameTargets.map(({page, frames: pageFrames}) => <optgroup key={page.id} label={page.name}>
        {pageFrames.map(frame => <option key={frame.id} value={frame.id}>{frame.name}</option>)}
      </optgroup>) : frames.map(frame => <option key={frame.id} value={frame.id}>{frame.name}</option>)}
    </SketchSelect></label>
    <label hidden={target === automatic || floating && (!actions[0]?.target || !!destination)}>{openAsLabel}<SketchSelect aria-label={openAsLabel} value={openAsValue}
      disabled={layerLocked || !actions.some(action => !!action?.target)} onChange={change => {
        const kind = change.currentTarget.value as 'navigate' | 'overlay'
        update('修改交互打开方式', (draft, event) => {
          const action = navigationAction(event)
          if (!action?.target || action.kind === 'back' || kind === action.kind) return
          action.kind = kind
          if (kind === 'overlay') {
            delete action.transitionStyle
            delete action.transitionShouldSmartAnimate
            ensureSketchOverlayTarget(draft, action)
          } else {
            delete action.overlayPosition
            action.transitionStyle = 'none'
          }
        })
      }}>
      <option value="navigate">{english ? 'Screen' : '屏幕'}</option>
      <option value="overlay">{english ? 'Overlay' : '覆盖层'}</option>
    </SketchSelect></label>
    <label>{triggerLabel}<SketchSelect aria-label={triggerLabel} disabled={layerLocked || (!allHaveAction && !visActions.some(Boolean))}
      value={destination && commonTrigger === 'click' && firstLinkOptions?.toggle ? 'toggle-on-tap' : commonTrigger === mixed ? mixed : trigger}
      onChange={change => {
        const raw = change.currentTarget.value
        if (raw === mixed) return
        const toggle = raw === 'toggle-on-tap'
        const next = toggle ? 'click' : raw as Interaction['trigger']
        update('修改交互触发', (draft, event, id) => {
          if (!event) return
          const link = draft.nodes[id]
          if (toggle || sketchFlowOverlay(draft, link)?.toggle)
            setSketchFlowOverlay(draft, link, { ...sketchFlowOverlay(draft, link), toggle })
          setSketchTrigger(event, next)
          if (next !== 'key') {
            const list = draft.prototype?.interactions[id]
            const idx = list ? list.indexOf(event) : -1
            if (idx >= 0) clearPrototypeExtendedKeyAt(draft, id, idx)
          }
        })
      }}>
      {commonTrigger === mixed && <option value={mixed} disabled>{english ? 'Mixed' : '混合'}</option>}
      {triggers.map(item =>
        <option key={item.value} value={item.value}>{english ? item.en : item.zh}</option>)}
      {destination && <option value="toggle-on-tap">{english ? 'Toggle on Tap' : '点按切换'}</option>}
    </SketchSelect></label>
    {trigger === 'key' && <>
      <label>{english ? 'Key' : '按键'}<input aria-label={english ? 'Key' : '按键'} disabled={layerLocked} data-prototype-key-recorder readOnly value={keyValue}
        onKeyDown={change => {
          if (change.nativeEvent.isComposing) return
          if (change.key === 'Escape' && !change.metaKey && !change.ctrlKey && !change.altKey) { change.preventDefault(); change.stopPropagation(); change.currentTarget.blur(); return }
          const key = prototypeRecordedKey(change.nativeEvent)
          if (!key) return
          change.preventDefault(); change.stopPropagation()
          update('修改交互触发', (draft, current, id) => {
            if (!current) return
            const idx = draft.prototype?.interactions[id]?.indexOf(current) ?? 0
            writePrototypeInteractionKey(draft, id, Math.max(0, idx), key, current)
          })
        }} /></label>
      <PrototypeKeyModifierChips
        currentKey={rawKeyValue}
        disabled={layerLocked}
        onChange={nextKey => update('修改交互触发', (draft, current, id) => {
          if (!current) return
          const idx = draft.prototype?.interactions[id]?.indexOf(current) ?? 0
          writePrototypeInteractionKey(draft, id, Math.max(0, idx), nextKey, current)
        })}
      />
      <label>{english ? 'Gamepad button' : '手柄按钮'}<DraftInput
        key={`${nodeIds.join(',')}-gamepad`}
        editor={editor}
        forwardHistoryKeys
        revertOnInvalid
        disabled={layerLocked}
        data-testid="sketch-gamepad-button"
        aria-label={english ? 'Gamepad button' : '手柄按钮'}
        type="number"
        min={0}
        max={16}
        step={1}
        value={gamepadValue}
        normalize={raw => raw.trim() === '' ? '' : String(Number(raw))}
        validate={raw => raw === '' || /^(?:[0-9]|1[0-6])$/.test(raw)}
        onCommit={value => update('修改交互触发', (draft, current, id) => {
          if (!current) return
          const idx = draft.prototype?.interactions[id]?.indexOf(current) ?? 0
          writePrototypeInteractionKey(draft, id, Math.max(0, idx), value === '' ? 'Enter' : `Gamepad:${value}`, current)
        })}
      /></label>
    </>}
    {(trigger === 'while-hovering' || trigger === 'while-pressing') && <label>{english ? 'When it ends' : '结束时'}<SketchSelect
      aria-label={english ? 'When it ends' : '结束时'}
      disabled={layerLocked}
      value={endValue}
      onChange={change => {
        const kind = change.currentTarget.value
        update('修改交互触发', (_draft, current) => {
          if (!current) return
          if (!kind) delete current.endActions
          else current.endActions = [{ kind: kind as 'back' | 'close-overlay' }]
        })
      }}>
      <option value="">{english ? 'No extra action' : '无额外动作'}</option>
      <option value="back">{english ? 'Go back' : '返回'}</option>
      <option value="close-overlay">{english ? 'Close overlay' : '关闭浮层'}</option>
    </SketchSelect></label>}
    {(trigger === 'after-delay' || isPointerDelayTrigger(trigger)) && <label>{delayLabel}<DraftInput key={nodeIds.join(',')} editor={editor}
      type="number" aria-label={delayLabel} min={0} max={600000} step={100}
      disabled={layerLocked || !allHaveAction} value={String(delayValue)}
      normalize={raw => raw === '' ? '0' : raw} validate={raw => validTiming(raw, 600000)}
      onCommit={raw => {
        update('修改交互触发', (_draft, event) => { if (event) event.delayMs = Math.round(Number(raw)) })
      }} /></label>}
    {floating && <h3>{english ? 'Animation' : '动画'}</h3>}
    <label>{floating ? (english ? 'Type' : '类型') : animationLabel}<SketchSelect aria-label={animationLabel} disabled={layerLocked || !allHaveAction}
      value={animationSelectValue}
      onChange={change => {
        const next = change.currentTarget.value as PrototypeTransitionStyle | 'smart'
        update('修改交互动画', (_draft, event) => {
          const action = navigationAction(event)
          if (!action || (action.kind === 'overlay' && next === 'smart')) return
          setSketchAnimation(action, next, floating)
        })
      }}>
      {commonAnimation === mixed && <option value={mixed} disabled>{english ? 'Mixed' : '混合'}</option>}
      {animations
        .filter(item => item.value !== 'smart' || !actions.some(action => action?.kind === 'overlay'))
        .map(item => <option key={item.value} value={item.value}>{english ? item.en : item.zh}</option>)}
    </SketchSelect></label>
    <label hidden={floating && durationDisabled}>{floating ? (english ? 'Duration' : '持续时间') : durationLabel}<DraftInput key={nodeIds.join(',')} editor={editor}
      type="number" aria-label={durationLabel} min={0} max={10000 / durationUnit} step={50 / durationUnit}
      disabled={durationDisabled} placeholder={String(300 / durationUnit)}
      value={commonDuration === mixed || commonDuration === undefined ? '' : String(commonDuration / durationUnit)}
      validate={raw => validTiming(raw, 10000 / durationUnit)}
      onCommit={raw => {
        update('修改交互动画', (_draft, event) => {
          const action = navigationAction(event)
          if (!action) return
          if (raw === '') { delete action.durationMs; return }
          action.durationMs = Math.round(Number(raw) * durationUnit)
        })
      }} /></label>
    <label hidden={floating && durationDisabled}>{easingLabel}<SketchSelect aria-label={easingLabel} disabled={durationDisabled}
      value={easingValue}
      onChange={change => {
        const next = change.currentTarget.value
        update('修改交互动画', (_draft, event) => {
          const action = navigationAction(event)
          if (!action) return
          if (!next) {
            delete action.easingCurve
            delete action.springPreset
            delete action.springParams
          } else {
            action.easingCurve = next as PrototypeEasing
            if (next === 'spring' || next.endsWith('-spring')) {
              action.springPreset = 'custom'
              action.springParams ??= { mass: 1, stiffness: 170, damping: 18 }
            } else {
              delete action.springPreset
              delete action.springParams
            }
          }
        })
      }}>
      {commonEasing === mixed && <option value={mixed} disabled>{english ? 'Mixed' : '混合'}</option>}
      {easings.map(item => <option key={item.value || 'default'} value={item.value}>{english ? item.en : item.zh}</option>)}
    </SketchSelect></label>
    {springActions.length > 0 &&
      <div className="sketch-spring-editor" data-testid="sketch-spring-editor">
        {(['mass', 'stiffness', 'damping'] as const).map(field => {
          const defaults = { mass: 1, stiffness: 170, damping: 18 }
          const params = springActions[0].springParams ?? defaults
          const bounds = field === 'mass' ? { min: 0.01, max: 100, step: 0.1 }
            : field === 'stiffness' ? { min: 1, max: 10000, step: 10 } : { min: 0.1, max: 1000, step: 1 }
          const label = field === 'mass' ? (english ? 'Mass' : '质量')
            : field === 'stiffness' ? (english ? 'Stiffness' : '刚度') : (english ? 'Damping' : '阻尼')
          return <label key={field}>{label}<DraftInput key={`${nodeIds.join(',')}-${field}`} editor={editor} type="number" aria-label={label}
            disabled={layerLocked} min={bounds.min} max={bounds.max} step={bounds.step} value={String(params[field])}
            validate={raw => { const value = Number(raw); return raw.trim() !== '' && Number.isFinite(value) && value >= bounds.min && value <= bounds.max }}
            onCommit={raw => {
              const value = Number(raw)
              if (!Number.isFinite(value) || value < bounds.min || value > bounds.max) return
              update('修改交互动画', (_draft, event) => {
                const current = navigationAction(event)
                if (!current) return
                current.springPreset = 'custom'
                current.springParams = { ...(current.springParams ?? defaults), [field]: value }
              })
            }} /></label>
        })}
      </div>}
    </>}
    <header className="sketch-interaction-header">
      <h3 className={!allVisibility && !visibilityDisabled ? 'sketch-section-add' : undefined}
        title={!allVisibility && !visibilityDisabled ? (english ? 'Add Visibility' : '添加可见性') : undefined}
        onClick={() => { if (!allVisibility) visibilityHeaderAdd() }}>{english ? 'Visibility' : '可见性'}</h3>
      <button type="button" disabled={visibilityDisabled}
        aria-label={visibilityAddLabel}
        onClick={visibilityHeaderAdd}>
        {allVisibility ? '−' : '+'}
      </button>
    </header>
    {visibility && <>
      <label>{english ? 'Action' : '操作'}
        <SketchSelect aria-label={english ? 'Visibility action' : '可见性操作'} disabled={layerLocked} value={visibility.mode}
          onChange={e => setVisibility({ ...visibility, mode: e.currentTarget.value as SketchVisibility['mode'] })}>
          <option value="show">{english ? 'Show' : '显示'}</option>
          <option value="hide">{english ? 'Hide' : '隐藏'}</option>
          <option value="toggle">{english ? 'Toggle' : '切换可见性'}</option>
        </SketchSelect>
      </label>
      <label>{english ? 'Trigger' : '触发方式'}
        <SketchSelect aria-label={english ? 'Visibility trigger' : '可见性触发方式'}
          value={visibility.mode === 'toggle' ? 'tap' : visibility.trigger} disabled={layerLocked || visibility.mode === 'toggle'}
          onChange={e => setVisibility({ ...visibility, trigger: e.currentTarget.value as SketchVisibility['trigger'] })}>
          {visibility.mode === 'toggle' ? <option value="tap">{english ? 'Tap' : '轻触'}</option> : <>
            <option value="hover">{english ? 'Hover' : '悬停'}</option>
            <option value="press">{english ? 'Press' : '按下'}</option>
            <option value="both">{english ? 'Hover and press' : '悬停和按下'}</option>
          </>}
        </SketchSelect>
      </label>
    </>}
    {showVisibilityActions && <>
    {singleId ? <>
      {singleVisibilityActions.map(({ action: currentAction, index }) => (
        <div key={`${currentAction.target ?? ''}-${index}`} className="sketch-visibility-row" data-testid="sketch-visibility-row">
          <label>{english ? 'Toggle layer visibility' : '图层显隐动作'}<SketchSelect aria-label={english ? 'Toggle layer visibility' : '图层显隐动作'}
            disabled={layerLocked} value={currentAction.target ?? ''}
            onChange={change => setVisibilityTarget(index, change.currentTarget.value)}>
            <option value="">{english ? 'None' : '无'}</option>
            {toggleableLayers.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
          </SketchSelect></label>
          <label>{english ? 'Visibility mode' : '显隐方式'}<SketchSelect aria-label={english ? 'Visibility mode' : '显隐方式'}
            disabled={layerLocked}
            value={currentAction.value === 'show' || currentAction.value === true ? 'show'
              : currentAction.value === 'hide' || currentAction.value === false ? 'hide' : 'toggle'}
            onChange={change => setVisibilityTargetMode(index, change.currentTarget.value as 'toggle' | 'show' | 'hide')}>
            <option value="toggle">{english ? 'Toggle' : '切换显隐'}</option>
            <option value="show">{english ? 'Show' : '显示'}</option>
            <option value="hide">{english ? 'Hide' : '隐藏'}</option>
          </SketchSelect></label>
        </div>
      ))}
      <label>{english ? 'Add visibility target' : '添加显隐目标'}<SketchSelect aria-label={english ? 'Add visibility target' : '添加显隐目标'}
        disabled={layerLocked} value="" onChange={change => addVisibilityTarget(change.currentTarget.value)}>
        <option value="">{english ? 'Add…' : '添加…'}</option>
        {toggleableLayers.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
      </SketchSelect></label>
    </> : <>
    <label>{english ? 'Toggle layer visibility' : '图层显隐动作'}<SketchSelect aria-label={english ? 'Toggle layer visibility' : '图层显隐动作'}
      disabled={layerLocked} value={toggleTarget}
      onChange={change => {
        const selected = change.currentTarget.value
        update('修改图层显隐动作', (draft, event, id) => {
          const interactions = (draft.prototype ??= { interactions: {} }).interactions
          const list = interactions[id] ??= []
          let current = event
          if (!selected) {
            if (!current) return
            const idx = visibilityIndex(current)
            if (idx >= 0) current.actions.splice(idx, 1)
            if (!current.actions.length) {
              const at = list.indexOf(current)
              if (at >= 0) list.splice(at, 1)
              if (!list.length) delete interactions[id]
            }
            return
          }
          if (!draft.nodes[selected]) return
          const draftParents = editor.parentMap(draft)
          if (protectedNodeReason(draft, selected, createProtectedNodeScope(draft, draftParents)) !== null) return
          if (!current) {
            current = { trigger: 'click', actions: [] }
            list.push(current)
          }
          const existingIdx = visibilityIndex(current)
          const dupIdx = current.actions.findIndex((action, idx) =>
            idx !== existingIdx && action.kind === 'set-visibility' && action.target === selected)
          if (existingIdx >= 0) {
            current.actions[existingIdx].target = selected
            if (dupIdx >= 0) current.actions.splice(dupIdx, 1)
          } else if (dupIdx < 0) {
            current.actions.push({ kind: 'set-visibility', target: selected, value: 'toggle' })
          }
        })
      }}>
      {commonToggleTarget === mixed && <option value="" disabled>{english ? 'Mixed' : '混合'}</option>}
      <option value="">{english ? 'None' : '无'}</option>
      {toggleableLayers.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
    </SketchSelect></label>
    {visActions.some(Boolean) && <label>{english ? 'Visibility mode' : '显隐方式'}<SketchSelect aria-label={english ? 'Visibility mode' : '显隐方式'}
      disabled={layerLocked} value={visMode}
      onChange={change => {
        const raw = change.currentTarget.value
        if (raw === mixed) return
        const mode = raw as 'toggle' | 'show' | 'hide'
        update('修改显隐方式', (_draft, event) => {
          const idx = visibilityIndex(event)
          if (idx >= 0 && event) event.actions[idx].value = mode
        })
      }}>
      {visMode === mixed && <option value={mixed} disabled>{english ? 'Mixed' : '混合'}</option>}
      <option value="toggle">{english ? 'Toggle' : '切换显隐'}</option>
      <option value="show">{english ? 'Show' : '显示'}</option>
      <option value="hide">{english ? 'Hide' : '隐藏'}</option>
    </SketchSelect></label>}
    </>}
    </>}
    {floating && (fixedNodes.length > 0 || (expanded && actions.some(action => action?.kind === 'navigate'))) && <h3>{english ? 'Scroll behavior' : '滚动行为'}</h3>}
    {expanded && (!floating || actions.some(action => action?.kind === 'navigate')) && <>
    <label>{maintainScrollLabel}<input type="checkbox" role="switch" aria-label={maintainScrollLabel}
      disabled={layerLocked || !allNavigate || floating && !!destination}
      checked={actions.length > 0 && actions.every(action => action?.transitionPreserveScroll === true)}
      onChange={change => {
        const enabled = change.currentTarget.checked
        update('修改交互动画', (_draft, event) => {
          const action = navigationAction(event)
          if (!action || action.kind !== 'navigate') return
          if (enabled) {
            action.transitionPreserveScroll = true
            delete action.transitionResetScrollPosition
          } else delete action.transitionPreserveScroll
        })
      }} /></label>
    <label>{english ? 'Reset video state' : '重置视频状态'}<input type="checkbox" role="switch" aria-label={english ? 'Reset video state' : '重置视频状态'}
      disabled={layerLocked || !allNavigate || floating && !!destination}
      checked={allNavigate && actions.every(action => action?.transitionResetVideoPosition === true)}
      onChange={change => {
        const enabled = change.currentTarget.checked
        update('修改视频重置', (_draft, event) => {
          const action = navigationAction(event)
          if (!action || action.kind !== 'navigate') return
          if (enabled) action.transitionResetVideoPosition = true
          else delete action.transitionResetVideoPosition
        })
      }} /></label>
    </>}
    {fixedNodes.length > 0 && <label>{fixedLabel}<input type="checkbox" role="switch" aria-label={fixedLabel} disabled={layerLocked}
      checked={fixedChecked} onChange={change => {
        const pinned = change.currentTarget.checked
        update('设置滚动固定', (draft, _event, id) => {
          const node = draft.nodes[id]
          if (!node || node.locked || topLevel(node)) return
          assignFixedToViewport(node, pinned, draft)
        })
      }} /></label>}
    {destination && <>
      <h3>{english ? 'Target Overlay' : '目标覆盖层'}</h3>
      {showOverlay && destinationValid && overlayButton(destinationValid, only?.id, overlayLinkSettings)}
      <label>{english ? 'Close Existing Overlays' : '关闭现有的覆盖层'}
        <input type="checkbox" role="switch" checked={closeExisting} disabled={layerLocked}
          onChange={change => {
            const closeExisting = change.currentTarget.checked
            update('设置覆盖层关闭方式', (draft, _event, id) => {
              const link = draft.nodes[id]
              if (!link) return
              setSketchFlowOverlay(draft, link, { ...sketchFlowOverlay(draft, link), closeExisting })
            })
          }} />
      </label>
    </>}
    </section>
  </>
}

function firstActionTarget(actions: (PrototypeAction | undefined)[], target: string, automatic: string, doc: DesignDocument) {
  const actionTarget = actions[0]?.target
  if (!actionTarget || target === automatic || doc.nodes[actionTarget]?.kind === 'frame') return undefined
  return actionTarget
}
