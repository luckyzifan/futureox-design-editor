import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import { PrototypeScrollAlignment } from './PrototypeScrollAlignment'
import { translateProfessional } from './professional-dialog-messages'
import { PrototypeOpenLinkEditor } from './PrototypeOpenLinkEditor'
import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { validatePrototype } from './automation/interactions'
import { hasLogic } from './prototype-logic'
import { hasExtendedPrototypeTriggers, type DesignDocument } from './model'
import { isPointerDelayTrigger, normalizePrototypeKey, setTriggerAndDelay } from './prototype-triggers'
import {
  clearPrototypeExtendedKeyAt,
  formatPrototypeKeyDisplay,
  resolvePrototypeInteractionKey,
  writePrototypeInteractionKey,
} from './prototype-key-bindings'
import { PrototypeKeyModifierChips } from './prototype-presentation-controls'
import { parseBezierEasing, prototypeNeedsSchema12, prototypeNeedsSchema39, SPRING_PRESETS } from './prototype'
import { prototypeNeedsSchema38 } from './schema-features'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import { useInterfacePreferences } from './interface-preference'
import { SKETCH_RULER_SIZE, sketchToolbarBottom } from './sketch-layout-metrics'
import type { PrototypeLink } from './canvas-navigation'
import type { Editor } from './engine'
import {
  PROTOTYPE_TRANSITION_STYLES, isPrototypeVariableModeAction, prototypeActionVariableTarget, prototypeCanvasInteractions, removePrototypeCanvasAction,
  type Interaction,
  type OverlayPosition,
  type PrototypeAction,
  type PrototypeEasing,
  type PrototypeTransitionStyle,
} from './prototype'
import { resolveFigOverlayPosition } from './fig-overlay-settings'
import { useEditorReadOnly } from './editor-selectors'
import { editableOwnsKeyboard } from './modal-keyboard'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { protectedPrototypeSource, prototypeVariableChoices } from './prototype-editing-policy'
import { outerPrototypeFrame } from './prototype-flows'

const TRIGGER_LABELS_EN: Record<Interaction['trigger'], string> = {
  click: 'On click',
  drag: 'On drag',
  hover: 'On hover',
  leave: 'On leave',
  'mouse-down': 'On mouse down',
  'mouse-up': 'On mouse up',
  'touch-down': 'Touch down',
  'touch-up': 'Touch up',
  'while-hovering': 'While hovering',
  'while-pressing': 'While pressing',
  'after-delay': 'After delay',
  key: 'On key',
  'on-media-hit': 'On media time',
  'on-media-end': 'On media end',
}

const TRIGGER_LABELS_ZH: Record<Interaction['trigger'], string> = {
  click: '单击',
  drag: '拖拽',
  hover: '悬停',
  leave: '移出',
  'mouse-down': '鼠标按下',
  'mouse-up': '鼠标松开',
  'touch-down': '触摸按下',
  'touch-up': '触摸抬起',
  'while-hovering': '悬停期间',
  'while-pressing': '按住期间',
  'after-delay': '延迟后',
  key: '按键',
  'on-media-hit': '媒体到达时间点',
  'on-media-end': '媒体播放结束',
}

const TRIGGER_OPTIONS: readonly Interaction['trigger'][] = [
  'click',
  'drag',
  'hover',
  'leave',
  'mouse-down',
  'mouse-up',
  'touch-down',
  'touch-up',
  'while-hovering',
  'while-pressing',
  'after-delay',
  'key',
  'on-media-hit',
  'on-media-end',
]

const ACTION_LABELS_EN: Record<PrototypeAction['kind'], string> = {
  navigate: 'Navigate',
  'swap-with': 'Swap with',
  overlay: 'Open overlay',
  'swap-overlay': 'Swap overlay',
  'change-to': 'Change to',
  'open-link': 'Open link',
  media: 'Media',
  'set-visibility': 'Set visibility',
  'play-animation': 'Play animation',
  'pause-animation': 'Pause animation',
  'stop-animation': 'Stop animation',
  back: 'Back',
  'close-overlay': 'Close overlay',
  'scroll-to': 'Scroll to',
  'set-variable': 'Set variable',
  if: 'Condition',
}

const SET_VARIABLE_MODE_OPTION = 'set-variable-mode' as const
type ActionKindOption = PrototypeAction['kind'] | typeof SET_VARIABLE_MODE_OPTION
const isVariableModeAction = isPrototypeVariableModeAction

const ACTION_LABELS_ZH: Record<PrototypeAction['kind'], string> = {
  navigate: '跳转',
  'swap-with': '原地替换',
  overlay: '打开浮层',
  'swap-overlay': '切换浮层',
  'change-to': '切换至',
  'open-link': '打开链接',
  media: '媒体',
  'set-visibility': '设置可见性',
  'play-animation': '播放动画',
  'pause-animation': '暂停动画',
  'stop-animation': '停止动画',
  back: '返回',
  'close-overlay': '关闭浮层',
  'scroll-to': '滚动至',
  'set-variable': '设置变量',
  if: '条件',
}

const WIRE_ACTION_OPTIONS: readonly ActionKindOption[] = [
  'navigate',
  'swap-with',
  'overlay',
  'swap-overlay',
  'change-to',
  'open-link',
  'back',
  'close-overlay',
  'scroll-to',
  'set-visibility',
  'media',
  'set-variable',
  SET_VARIABLE_MODE_OPTION,
  'if',
]

const DESTINATION_ACTION_KINDS = new Set<PrototypeAction['kind']>([
  'navigate',
  'swap-with',
  'overlay',
  'swap-overlay',
  'scroll-to',
  'change-to',
])

const EASING_OPTIONS: readonly { value: PrototypeEasing; en: string; zh: string }[] = [
  { value: 'ease-out', en: 'Ease out', zh: '缓出' },
  { value: 'ease-in', en: 'Ease in', zh: '缓入' },
  { value: 'ease-in-out', en: 'Ease in and out', zh: '缓入缓出' },
  { value: 'linear', en: 'Linear', zh: '线性' },
  { value: 'gentle-spring', en: 'Gentle spring', zh: '柔和弹簧' },
  { value: 'quick-spring', en: 'Quick spring', zh: '快速弹簧' },
  { value: 'bouncy-spring', en: 'Bouncy spring', zh: '弹性弹簧' },
  { value: 'slow-spring', en: 'Slow spring', zh: '缓慢弹簧' },
  { value: 'spring', en: 'Spring', zh: '弹簧' },
  { value: 'custom-spring', en: 'Custom spring', zh: '自定义弹簧' },
]

const OVERLAY_ORIGINS: readonly { value: OverlayPosition['origin']; en: string; zh: string }[] = [
  { value: 'center', en: 'Centered', zh: '居中' },
  { value: 'top-left', en: 'Top left', zh: '左上' },
  { value: 'top-center', en: 'Top center', zh: '上中' },
  { value: 'top-right', en: 'Top right', zh: '右上' },
  { value: 'middle-left', en: 'Middle left', zh: '左中' },
  { value: 'middle-right', en: 'Middle right', zh: '右中' },
  { value: 'bottom-left', en: 'Bottom left', zh: '左下' },
  { value: 'bottom-center', en: 'Bottom center', zh: '下中' },
  { value: 'bottom-right', en: 'Bottom right', zh: '右下' },
  { value: 'manual', en: 'Manual', zh: '手动' },
]

const TRANSITION_LABELS_EN: Record<PrototypeTransitionStyle, string> = {
  none: 'Instant',
  dissolve: 'Dissolve',
  'slide-left': 'Slide left',
  'slide-right': 'Slide right',
  'slide-top': 'Slide up',
  'slide-bottom': 'Slide down',
  'slide-out-left': 'Slide out left',
  'slide-out-right': 'Slide out right',
  'slide-out-top': 'Slide out top',
  'slide-out-bottom': 'Slide out bottom',
  'move-in-left': 'Move in left',
  'move-in-right': 'Move in right',
  'move-in-top': 'Move in top',
  'move-in-bottom': 'Move in bottom',
  'move-out-left': 'Move out left',
  'move-out-right': 'Move out right',
  'move-out-top': 'Move out top',
  'move-out-bottom': 'Move out bottom',
  'push-left': 'Push left',
  'push-right': 'Push right',
  'push-top': 'Push top',
  'push-bottom': 'Push bottom',
}

const TRANSITION_LABELS_ZH: Record<PrototypeTransitionStyle, string> = {
  none: '即时',
  dissolve: '溶解',
  'slide-left': '向左滑动',
  'slide-right': '向右滑动',
  'slide-top': '向上滑动',
  'slide-bottom': '向下滑动',
  'slide-out-left': '向左滑出',
  'slide-out-right': '向右滑出',
  'slide-out-top': '向上滑出',
  'slide-out-bottom': '向下滑出',
  'move-in-left': '向左移入',
  'move-in-right': '向右移入',
  'move-in-top': '向上移入',
  'move-in-bottom': '向下移入',
  'move-out-left': '向左移出',
  'move-out-right': '向右移出',
  'move-out-top': '向上移出',
  'move-out-bottom': '向下移出',
  'push-left': '向左推入',
  'push-right': '向右推入',
  'push-top': '向上推入',
  'push-bottom': '向下推入',
}

const TRANSITION_KINDS = new Set<PrototypeAction['kind']>(['navigate', 'swap-with', 'back', 'swap-overlay', 'change-to', 'overlay'])
const WRITABLE_TRANSITION_KINDS = new Set<PrototypeAction['kind']>(['navigate', 'swap-with', 'back', 'overlay', 'swap-overlay', 'change-to'])

function DraftNumberInput({ label, value, min, max, integer = false, disabled = false, onCommit }: {
  label: string; value: number; min: number; max: number; integer?: boolean; disabled?: boolean; onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(value))
  const committed = useRef(value)
  useEffect(() => {
    committed.current = value
    setDraft(String(value))
  }, [value])
  const commit = (raw: string) => {
    if (disabled) { setDraft(String(committed.current)); return }
    const trimmed = raw.trim()
    const parsed = trimmed === '' ? NaN : Number(trimmed)
    if (!Number.isFinite(parsed)) { setDraft(String(committed.current)); return }
    const clamped = Math.max(min, Math.min(max, integer ? Math.round(parsed) : parsed))
    setDraft(String(clamped))
    if (clamped === committed.current) return
    committed.current = clamped
    onCommit(clamped)
  }
  return <input
    type="number"
    aria-label={label}
    disabled={disabled}
    min={min}
    max={max}
    step={integer ? 1 : 0.5}
    value={draft}
    onChange={event => setDraft(event.currentTarget.value)}
    onBlur={event => commit(event.currentTarget.value)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        commit(event.currentTarget.value)
        event.currentTarget.blur()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDraft(String(committed.current))
        event.currentTarget.blur()
      }
    }}
  />
}

function DraftTextInput({ label, value, normalize, disabled = false, onCommit }: {
  label: string; value: string; normalize?: (value: string) => string | undefined; disabled?: boolean; onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = (raw: string) => {
    if (disabled) { setDraft(value); return }
    const trimmed = raw.trim()
    const next = normalize ? normalize(trimmed) : trimmed || undefined
    if (next === undefined) { setDraft(value); return }
    setDraft(next)
    if (next !== value) onCommit(next)
  }
  return <input
    type="text"
    aria-label={label}
    disabled={disabled}
    value={draft}
    onChange={event => setDraft(event.currentTarget.value)}
    onBlur={event => commit(event.currentTarget.value)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        commit(event.currentTarget.value)
        event.currentTarget.blur()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDraft(value)
        event.currentTarget.blur()
      }
    }}
  />
}

function VariableValueInput({ kind, value, label, en, disabled = false, onCommit }: {
  kind: string; value: string | number | boolean | undefined; label: string; en: boolean; disabled?: boolean; onCommit: (value: string | number | boolean) => void
}) {
  if (kind === 'boolean') {
    return <AppSelect
      ariaLabel={label}
      disabled={disabled}
      value={value === true ? 'true' : 'false'}
      minMenuWidth={140}
      options={[{ value: 'true', label: en ? 'True' : '真' }, { value: 'false', label: en ? 'False' : '假' }]}
      onChange={next => onCommit(next === 'true')}
    />
  }
  if (kind === 'number' || kind === 'timing') {
    return <DraftNumberInput label={label} disabled={disabled} value={typeof value === 'number' && Number.isFinite(value) ? value : 0}
      min={kind === 'timing' ? 0 : -1e6} max={1e6} onCommit={next => onCommit(next)} />
  }
  return <DraftTextInput label={label} disabled={disabled} value={typeof value === 'string' ? value : ''} onCommit={next => onCommit(next)} />
}

export function CanvasPrototypeInteractionPopover({
  editor,
  link,
  interaction: interactionProp,
  action: actionProp,
  sourceId,
  eventIdx,
  actionIdx,
  onSelectAction,
  document: documentProp,
  displayView,
  size,
  uiMode,
  rulers,
  locale,
  onClose,
}: {
  editor: Editor
  link: PrototypeLink
  interaction: Interaction
  action: PrototypeAction
  sourceId: string
  eventIdx: number
  actionIdx: number
  onSelectAction?: (linkId: string) => void
  document: DesignDocument
  displayView: CanvasCamera
  size: { width: number; height: number }
  uiMode: 'figma' | 'sketch'
  rulers: boolean
  locale: string
  onClose: () => void
}) {
  const en = locale === 'en'
  const { interfaceScale } = useInterfacePreferences()
  const [, bumpRevision] = useState(0)
  const document = editor.state.doc ?? documentProp
  const liveInteractions = prototypeCanvasInteractions(document, sourceId, uiMode === 'figma')
  const interaction = liveInteractions?.[eventIdx] ?? interactionProp
  const [activeIdx, setActiveIdx] = useState(actionIdx)
  const selectAction = (index: number) => {
    setActiveIdx(index)
    onSelectAction?.(`${sourceId}:${eventIdx}:${index}`)
  }
  useEffect(() => { setActiveIdx(actionIdx) }, [sourceId, eventIdx, actionIdx])
  useEffect(() => {
    if (activeIdx >= interaction.actions.length) setActiveIdx(Math.max(0, Math.min(actionIdx, interaction.actions.length - 1)))
  }, [activeIdx, actionIdx, interaction.actions.length])
  const action = interaction.actions[activeIdx] ?? interaction.actions[actionIdx] ?? actionProp
  const popoverRef = useRef<HTMLDivElement>(null)
  const [measuredHeight, setMeasuredHeight] = useState(300)
  const midWorld = { x: (link.from.x + link.to.x) / 2, y: (link.from.y + link.to.y) / 2 }
  const midScreen = worldToScreen(displayView, midWorld)
  const popW = 264
  const minTop = (uiMode === 'sketch' ? sketchToolbarBottom(interfaceScale) : 8) + (rulers ? SKETCH_RULER_SIZE : 0)
  const safeBottom = uiMode === 'figma' ? 64 : 16
  const availableHeight = Math.max(120, size.height - minTop - safeBottom)
  const popH = Math.max(120, Math.min(measuredHeight, availableHeight))
  const left = Math.max(8, Math.min(midScreen.x - popW / 2, Math.max(8, size.width - popW - 8)))
  const maxTop = Math.max(minTop, size.height - popH - safeBottom)
  const top = Math.max(minTop, Math.min(midScreen.y + 12, maxTop))
  const triggerLabels = en ? TRIGGER_LABELS_EN : TRIGGER_LABELS_ZH
  const actionLabels = en ? ACTION_LABELS_EN : ACTION_LABELS_ZH
  const actionLabel = (kind: ActionKindOption) => kind === SET_VARIABLE_MODE_OPTION
    ? (en ? 'Set variable mode' : '设置变量模式')
    : actionLabels[kind]
  const actionSelectValue: ActionKindOption = isVariableModeAction(action) ? SET_VARIABLE_MODE_OPTION : action.kind
  const actionOptions = WIRE_ACTION_OPTIONS.includes(actionSelectValue)
    ? WIRE_ACTION_OPTIONS
    : [...WIRE_ACTION_OPTIONS, actionSelectValue]
  const system = document.designSystem
  const variables = prototypeVariableChoices(system)
  const page = document.pages.find(p => p.id === editor.state.page) ?? document.pages[0]
  const parents = editor.parentMap(document)
  const readOnly = useEditorReadOnly(editor)
  const sourceLocked = readOnly || editor.readOnly || protectedPrototypeSource(document, sourceId, parents)
  const findSourceVariant = (nodeId: string): { variantId: string; setId: string } | undefined => {
    let at: string | undefined = nodeId
    for (let depth = 0; depth < 128 && at; depth++) {
      const cur: DesignDocument['nodes'][string] | undefined = document.nodes[at]
      if (!cur) return undefined
      const parentId = parents.get(at)
      if (cur.component && parentId && document.nodes[parentId]?.componentSet) return { variantId: at, setId: parentId }
      at = cur.instance?.componentId || parentId
    }
    return undefined
  }
  const findVariantSet = (nodeId: string): string | undefined => findSourceVariant(nodeId)?.setId
  const collectFrameDestinations = (): string[] => {
    const ids: string[] = []
    const walk = (list: readonly string[]) => {
      for (const childId of list) {
        const candidate = document.nodes[childId]
        if (!candidate) continue
        if (candidate.kind === 'section' && !candidate.componentSet) walk(candidate.children)
        else if (candidate.kind === 'frame' && !candidate.componentSet) ids.push(childId)
      }
    }
    walk(page?.children ?? [])
    return ids
  }
  const collectScrollDestinations = (): string[] => {
    const ids: string[] = []
    let rootFrame: string | undefined = sourceId
    for (let at: string | undefined = sourceId; at; at = parents.get(at)) {
      const cur = document.nodes[at]
      const parentId = parents.get(at)
      const parent = parentId ? document.nodes[parentId] : undefined
      if (cur?.kind === 'frame' && (!parent || parent.kind === 'section')) rootFrame = at
    }
    const walk = (id: string) => {
      const cur = document.nodes[id]
      if (!cur) return
      for (const childId of cur.children) {
        if (document.nodes[childId]) {
          ids.push(childId)
          walk(childId)
        }
      }
    }
    if (rootFrame) walk(rootFrame)
    return ids
  }
  const collectVariantDestinations = (): string[] => {
    const setId = findVariantSet(sourceId)
    if (!setId) return []
    const setNode = document.nodes[setId]
    return (setNode?.children ?? []).filter(id => !!document.nodes[id]?.component)
  }
  const destinationsForKind = (kind: PrototypeAction['kind']): string[] => {
    if (kind === 'change-to') return collectVariantDestinations()
    if (kind === 'scroll-to') return collectScrollDestinations()
    return collectFrameDestinations()
  }
  const destinationIds: string[] = destinationsForKind(action.kind)
  if (action.target && document.nodes[action.target] && !destinationIds.includes(action.target)) {
    destinationIds.unshift(action.target)
  }
  const showDestination = DESTINATION_ACTION_KINDS.has(action.kind)
  const showOverlay = action.kind === 'overlay' || action.kind === 'swap-overlay'
  const showTransition = TRANSITION_KINDS.has(action.kind)
  const writableTransition = WRITABLE_TRANSITION_KINDS.has(action.kind)
  const changeTo = action.kind === 'change-to'
  const styles: readonly PrototypeTransitionStyle[] = changeTo
    ? ['none', 'dissolve']
    : PROTOTYPE_TRANSITION_STYLES
  const transitionValue = action.transitionStyle ?? (action.kind === 'overlay' && action.durationMs === 0 ? 'none' : '')
  const showMotionDetails = showTransition && transitionValue !== 'none'
  const currentEasing = action.easingCurve ?? 'ease-out'
  const easingSelectValue = parseBezierEasing(currentEasing) ? 'custom-bezier' : currentEasing
  const easingOptions = EASING_OPTIONS.some(item => item.value === currentEasing)
    ? EASING_OPTIONS
    : [...EASING_OPTIONS, { value: currentEasing, en: currentEasing, zh: currentEasing }]
  const labels = en ? TRANSITION_LABELS_EN : TRANSITION_LABELS_ZH
  const ensurePrototypeSchema = (draft: DesignDocument) => {
    if (draft.prototype) validatePrototype(draft, draft.prototype)
    if (prototypeNeedsSchema38(draft)) draft.schemaVersion = Math.max(draft.schemaVersion, 38) as DesignDocument['schemaVersion']
    if (hasExtendedPrototypeTriggers(draft)) draft.schemaVersion = Math.max(draft.schemaVersion, 37) as DesignDocument['schemaVersion']
    if (Object.values(draft.prototype?.interactions ?? {}).some(events =>
      events.some(event => hasLogic(event.actions) || (event.endActions ? hasLogic(event.endActions) : false))))
      draft.schemaVersion = Math.max(draft.schemaVersion, 15) as DesignDocument['schemaVersion']
    if (prototypeNeedsSchema12(draft)) draft.schemaVersion = Math.max(draft.schemaVersion, 12) as DesignDocument['schemaVersion']
    if (prototypeNeedsSchema39(draft)) draft.schemaVersion = Math.max(draft.schemaVersion, 39) as DesignDocument['schemaVersion']
  }
  const updateInteraction = (label: string, fn: (ev: Interaction, act: PrototypeAction, draft: DesignDocument) => void) => {
    const result = editor.change(label, draft => {
      if (editor.readOnly || protectedPrototypeSource(draft, sourceId)) throw new Error('图层只读或已锁定，无法编辑原型交互')
      const ev = prototypeCanvasInteractions(draft, sourceId, uiMode === 'figma')?.[eventIdx]
      const act = ev?.actions[activeIdx]
      if (!ev || !act) throw new Error('Interaction not found')
      fn(ev, act, draft)
      ensurePrototypeSchema(draft)
    })
    if (result.status === 'committed') bumpRevision(value => value + 1)
    return result
  }
  const addAction = () => {
    if (sourceLocked) return
    const result = editor.change(en ? 'Add prototype action' : '添加原型动作', draft => {
      if (editor.readOnly || protectedPrototypeSource(draft, sourceId)) throw new Error('图层只读或已锁定，无法编辑原型交互')
      const ev = prototypeCanvasInteractions(draft, sourceId, uiMode === 'figma')?.[eventIdx]
      if (!ev) throw new Error('Interaction not found')
      if (ev.actions.length >= 32) throw new Error('Prototype action limit reached')
      ev.actions.push({ kind: 'back' })
      ensurePrototypeSchema(draft)
    })
    if (result.status === 'committed') {
      bumpRevision(value => value + 1)
      selectAction(interaction.actions.length)
    }
  }
  const replaceActions = (actions: PrototypeAction[]) => {
    const result = editor.change(en ? 'Edit prototype logic' : '编辑原型逻辑', draft => {
      if (editor.readOnly || protectedPrototypeSource(draft, sourceId)) throw new Error('图层只读或已锁定，无法编辑原型交互')
      const ev = prototypeCanvasInteractions(draft, sourceId, uiMode === 'figma')?.[eventIdx]
      if (!ev) throw new Error('Interaction not found')
      ev.actions = JSON.parse(JSON.stringify(actions)) as PrototypeAction[]
      ensurePrototypeSchema(draft)
    })
    if (result.status === 'committed') bumpRevision(value => value + 1)
    return result
  }
  const durationValueRef = useRef(action.durationMs ?? 300)
  const [durationDraft, setDurationDraft] = useState(() => String(action.durationMs ?? 300))
  useEffect(() => {
    const next = action.durationMs ?? 300
    durationValueRef.current = next
    setDurationDraft(String(next))
  }, [action.durationMs, sourceId, eventIdx, actionIdx])
  const commitDuration = (raw: string) => {
    const trimmed = raw.trim()
    const value = trimmed === '' ? NaN : Number(trimmed)
    if (!Number.isFinite(value)) {
      setDurationDraft(String(durationValueRef.current))
      return
    }
    const next = Math.max(0, Math.min(10000, Math.round(value)))
    if (next === durationValueRef.current) {
      setDurationDraft(String(next))
      return
    }
    durationValueRef.current = next
    setDurationDraft(String(next))
    updateInteraction(en ? 'Change prototype duration' : '修改原型时长', (_, targetAction) => {
      targetAction.durationMs = next
    })
  }
  const updateScrollOffset = (axis: 'x' | 'y', value: number) => {
    updateInteraction(en ? 'Change scroll offset' : '修改滚动偏移', (_, targetAction) => {
      const next = { x: targetAction.scrollOffset?.x ?? 0, y: targetAction.scrollOffset?.y ?? 0, [axis]: value }
      if (next.x === 0 && next.y === 0) delete targetAction.scrollOffset
      else targetAction.scrollOffset = next
    })
  }
  const updateSpringParam = (field: 'mass' | 'stiffness' | 'damping', value: number) => {
    const sp = action.springParams ?? (action.springPreset && action.springPreset !== 'custom'
      ? SPRING_PRESETS[action.springPreset] : { mass: 1, stiffness: 170, damping: 18 })
    updateInteraction(en ? 'Change spring physics' : '修改弹簧物理参数', (_, targetAction) => {
      targetAction.springPreset = 'custom'
      targetAction.springParams = { ...sp, [field]: value }
    })
  }
  useLayoutEffect(() => {
    const element = popoverRef.current
    if (!element) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      const height = rect.height > 0 ? rect.height : (element.offsetHeight || element.scrollHeight)
      if (height > 0) setMeasuredHeight(previous => Math.abs(previous - height) > 0.5 ? height : previous)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const root = popoverRef.current
    if (!root) return
    // Focus the popover container rather than a combobox so Backspace/Delete
    // immediately deletes the selected wire while Escape still dismisses.
    root.focus({ preventScroll: true })
  }, [sourceId, eventIdx, actionIdx])
  useEffect(() => {
    const onPointerDown = (event: Event) => {
      const root = popoverRef.current
      if (!root) return
      const target = event.target
      if (target instanceof Node && root.contains(target)) return
      if (target instanceof Element && target.closest('.app-select-menu')) return
      if (uiMode === 'figma' && target instanceof Element && target.closest('.prototype-overlay-preview')) return
      onClose()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [onClose, uiMode])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) onClose()
    }
    const onBlur = () => onClose()
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [onClose])
  const triggerOptions = TRIGGER_OPTIONS.map(trigger => ({ value: trigger, label: triggerLabels[trigger] }))
  const hasCollections = Object.values(system?.collections ?? {}).some(col => col.modes.length > 0)
  const hasVariables = variables.length > 0
  const actionSelectOptions = actionOptions.map(kind => ({
    value: kind,
    label: actionLabel(kind),
    ...((kind === SET_VARIABLE_MODE_OPTION && !hasCollections && actionSelectValue !== SET_VARIABLE_MODE_OPTION) ||
      (kind === 'set-variable' && !hasVariables && actionSelectValue !== 'set-variable')
      ? { disabled: true } : {}),
  }))
  const destinationOptions = [
    ...(!action.target ? [{ value: '', label: en ? 'None' : '无' }] : []),
    ...destinationIds.map(id => ({ value: id, label: document.nodes[id]?.name || id })),
  ]
  const originOptions = [
    ...(action.kind === 'swap-overlay' ? [{ value: '' as const, label: en ? 'Inherit current overlay' : '继承当前浮层' }] : []),
    ...OVERLAY_ORIGINS.map(item => ({ value: item.value, label: en ? item.en : item.zh })),
  ]
  const transitionOptions = [
    { value: '', label: en ? 'Smart Animate' : '智能动画' },
    ...styles.map(style => ({ value: style, label: labels[style] })),
  ]
  const easingSelectOptions = [
    ...easingOptions.map(item => ({ value: item.value as string, label: en ? item.en : item.zh })),
    { value: 'custom-bezier', label: en ? 'Custom cubic-bezier' : '自定义贝塞尔' },
  ]
  return <div
    ref={popoverRef}
    className="prototype-interaction-popover"
    data-testid="prototype-interaction-popover"
    role="group"
    aria-label={en ? 'Interaction details' : '交互详情'}
    tabIndex={-1}
    style={{ left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)`, maxHeight: availableHeight, overflowY: 'auto' }}
    onPointerDown={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        event.preventDefault()
        if (!event.repeat) onClose()
        return
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') &&
          !event.nativeEvent.isComposing && event.keyCode !== 229 &&
          !editableOwnsKeyboard(event.target)) {
        return
      }
      event.stopPropagation()
    }}
  >
    <header>
      <strong>{en ? 'Interaction Details' : '交互详情'}</strong>
      <button type="button" aria-label={en ? 'Close' : '关闭'} onClick={onClose}>×</button>
    </header>
    {interaction.actions.length > 1 && <div className="prototype-action-list" role="tablist" aria-label={en ? 'Actions' : '动作列表'}>
      {interaction.actions.map((entry, index) => <button
        key={index}
        type="button"
        role="tab"
        aria-selected={index === activeIdx}
        aria-label={`${en ? 'Action' : '动作'} ${index + 1}: ${actionLabels[entry.kind]}`}
        onClick={() => selectAction(index)}
      >{`${index + 1}. ${actionLabels[entry.kind]}`}</button>)}
    </div>}
    <div className="prototype-interaction-fields">
      <label>
        <span>{en ? 'Trigger' : '触发'}</span>
        <AppSelect
          ariaLabel={en ? 'Trigger' : '触发'}
          disabled={sourceLocked}
          value={interaction.trigger}
          minMenuWidth={160}
          options={triggerOptions}
          onChange={nextTrigger => {
            updateInteraction(en ? 'Change prototype trigger' : '修改原型触发方式', (ev, _act, draft) => {
              setTriggerAndDelay(ev, nextTrigger, 300)
              if (nextTrigger === 'key') ev.key = ev.key || 'Enter'
              else {
                delete ev.key
                clearPrototypeExtendedKeyAt(draft, sourceId, eventIdx)
              }
              if (nextTrigger === 'on-media-hit') ev.mediaHitTimeMs = ev.mediaHitTimeMs ?? 0
              else delete ev.mediaHitTimeMs
              if (nextTrigger !== 'while-hovering' && nextTrigger !== 'while-pressing') {
                delete ev.endActions
              }
            })
          }}
        />
      </label>
      {(interaction.trigger === 'after-delay' || isPointerDelayTrigger(interaction.trigger)) && <label>
        <span>{en ? 'Delay (ms)' : '延迟 (ms)'}</span>
        <DraftNumberInput label={en ? 'Delay (ms)' : '延迟 (ms)'} disabled={sourceLocked} value={interaction.delayMs ?? (interaction.trigger === 'after-delay' ? 300 : 0)} min={0} max={1000000} integer
          onCommit={next => updateInteraction(en ? 'Change delay trigger' : '修改延迟触发', ev => { ev.delayMs = next })} />
      </label>}
      {interaction.trigger === 'key' && (() => {
        const effectiveKey = resolvePrototypeInteractionKey(document, sourceId, interaction, eventIdx) ?? 'Enter'
        return (
          <div className="prototype-key-field">
            <label>
              <span>{en ? 'Key' : '按键'}</span>
              <DraftTextInput
                label={en ? 'Key' : '按键'}
                disabled={sourceLocked}
                value={formatPrototypeKeyDisplay(effectiveKey)}
                normalize={normalizePrototypeKey}
                onCommit={next => updateInteraction(en ? 'Change key trigger' : '修改按键触发', (ev, _act, draft) => {
                  writePrototypeInteractionKey(draft, sourceId, eventIdx, next, ev)
                })}
              />
            </label>
            <PrototypeKeyModifierChips
              currentKey={effectiveKey}
              disabled={sourceLocked}
              onChange={nextKey => updateInteraction(en ? 'Change key trigger' : '修改按键触发', (ev, _act, draft) => {
                writePrototypeInteractionKey(draft, sourceId, eventIdx, nextKey, ev)
              })}
            />
          </div>
        )
      })()}
      {interaction.trigger === 'on-media-hit' && <label>
        <span>{en ? 'Media time (ms)' : '媒体时间点 (ms)'}</span>
        <DraftNumberInput label={en ? 'Media time (ms)' : '媒体时间点 (ms)'} disabled={sourceLocked} value={interaction.mediaHitTimeMs ?? 0} min={0} max={1000000} integer
          onCommit={next => updateInteraction(en ? 'Change media trigger time' : '修改媒体触发时间', ev => { ev.mediaHitTimeMs = next })} />
      </label>}
      <label>
        <span>{en ? 'Action' : '动作'}</span>
        <AppSelect
          ariaLabel={en ? 'Action' : '动作'}
          disabled={sourceLocked}
          value={actionSelectValue}
          minMenuWidth={160}
          options={actionSelectOptions}
          onChange={selected => {
            if (selected === SET_VARIABLE_MODE_OPTION && !hasCollections) return
            if (selected === 'set-variable' && !hasVariables) return
            updateInteraction(en ? 'Change prototype action' : '修改原型动作', (_, targetAction) => {
              const previousKind = targetAction.kind
              const previousTarget = targetAction.target
              const wasMode = isVariableModeAction(targetAction)
              const clearActionFields = () => {
                delete targetAction.target
                delete targetAction.value
                delete targetAction.expression
                delete targetAction.linkParam
                delete targetAction.targetNodeId
                delete targetAction.elseIf
                delete targetAction.thenActions
                delete targetAction.elseActions
                delete targetAction.targetVariable
                delete targetAction.targetVariableModeId
                delete targetAction.targetVariableSetId
                delete targetAction.targetVariableSetKey
                delete targetAction.targetVariableData
                delete targetAction.mediaAction
                delete targetAction.mediaSkipByAmount
                delete targetAction.mediaSkipToTime
                delete targetAction.clipId
                delete targetAction.scrollOffset
                if (previousKind === 'set-variable' || previousKind === 'if') delete targetAction.transitionStyle
              }
              const mode = selected === SET_VARIABLE_MODE_OPTION
              const collection = mode ? Object.entries(system?.collections ?? {}).find(([, col]) => col.modes.length > 0) : undefined
              if (mode && !collection) return
              // Mode changes use the same non-navigation cleanup as ordinary
              // variable actions, including directional and spring transitions.
              const nextKind = mode ? 'set-variable' : selected as PrototypeAction['kind']
              if (nextKind === 'set-variable' && !mode && !variables.length) return
              targetAction.kind = nextKind
              if (previousKind !== nextKind || wasMode !== mode) clearActionFields()
              if (nextKind === 'overlay') {
                targetAction.overlayPosition ??= { origin: 'center', padding: 0, background: true }
              } else if (nextKind !== 'swap-overlay') {
                delete targetAction.overlayPosition
              }
              if (!WRITABLE_TRANSITION_KINDS.has(nextKind)) {
                delete targetAction.transitionStyle
              } else if (nextKind === 'change-to' && targetAction.transitionStyle &&
                  targetAction.transitionStyle !== 'none' && targetAction.transitionStyle !== 'dissolve') {
                delete targetAction.transitionStyle
              }
              if (!TRANSITION_KINDS.has(nextKind)) {
                delete targetAction.durationMs
                delete targetAction.easingCurve
                delete targetAction.springPreset
                delete targetAction.springParams
                delete targetAction.transitionShouldSmartAnimate
                delete targetAction.transitionResetVideoPosition
                delete targetAction.transitionPreserveScroll
                delete targetAction.transitionResetScrollPosition
                delete targetAction.transitionResetInteractiveComponents
              }
              if (nextKind !== 'scroll-to') {
                delete targetAction.scrollOffset
                delete targetAction.alignX
                delete targetAction.alignY
              }
              if (nextKind === 'open-link') {
                targetAction.url = targetAction.url || 'https://example.com'
              } else {
                delete targetAction.url
                delete targetAction.openInNewTab
              }
              if (nextKind === 'media') {
                targetAction.mediaAction = targetAction.mediaAction || 'toggle'
              }
              if (collection) {
                targetAction.targetVariableSetId = collection[0]
                targetAction.targetVariableModeId = collection[1].modes[0]
                return
              }
              if (nextKind === 'set-variable') {
                const first = variables[0]
                if (first) {
                  const [variableId, variable] = first
                  targetAction.target = variableId
                  targetAction.value = variable.kind === 'boolean' ? true : variable.kind === 'number' || variable.kind === 'timing' ? 0 : variable.kind === 'color' ? '#000000' : ''
                }
              }
              if (nextKind === 'if') {
                targetAction.expression = { kind: 'literal', value: true }
                targetAction.thenActions = []
                targetAction.elseActions = []
              }
              if (nextKind === 'back' || nextKind === 'close-overlay' || nextKind === 'open-link' || nextKind === 'if') {
                delete targetAction.target
              } else if (DESTINATION_ACTION_KINDS.has(nextKind)) {
                const candidates = destinationsForKind(nextKind)
                const previousDestinationKind = previousKind === 'navigate' || previousKind === 'overlay' ||
                  previousKind === 'swap-with' || previousKind === 'swap-overlay'
                const retained = previousDestinationKind && previousTarget && document.nodes[previousTarget] &&
                  candidates.includes(previousTarget)
                  ? previousTarget
                  : undefined
                if (retained) targetAction.target = retained
                else {
                  const sourceOuter = outerPrototypeFrame(document, sourceId, parents)
                  const sourceVariantId = nextKind === 'change-to' ? findSourceVariant(sourceId)?.variantId : undefined
                  const fallbackTarget = candidates.find(id => id !== sourceId && id !== sourceOuter && id !== sourceVariantId)
                    ?? (nextKind === 'change-to' ? candidates[0] : undefined)
                  if (fallbackTarget) targetAction.target = fallbackTarget
                  else delete targetAction.target
                }
              } else if (nextKind === 'set-visibility' || nextKind === 'media') {
                const candidate = sourceId
                if (document.nodes[candidate]) targetAction.target = candidate
              }
            })
          }}
        />
      </label>
      {action.kind === 'open-link' && <div className="prototype-interaction-url">
        <PrototypeOpenLinkEditor
          editor={editor}
          resetKey={`${sourceId}:${eventIdx}:${actionIdx}`}
          url={action.url}
          openInNewTab={action.openInNewTab}
          urlLabel={en ? 'URL' : '链接'}
          newTabLabel={en ? 'Open in new tab' : '在新标签页打开'}
          disabled={sourceLocked}
          tr={source => translateProfessional(source, en ? 'en' : 'zh-CN')}
          onCommit={nextUrl => {
            const result = updateInteraction(en ? 'Change prototype link URL' : '修改原型链接', (_, targetAction) => {
              targetAction.url = nextUrl
            })
            return result.status === 'rejected' ? result.message : undefined
          }}
          onOpenInNewTabChange={checked => {
            updateInteraction(en ? 'Change open link target' : '修改链接打开方式', (_, targetAction) => {
              targetAction.openInNewTab = checked
            })
          }}
        />
      </div>}
      {showDestination && <label>
        <span>{en ? 'Destination' : '目标'}</span>
        <AppSelect
          ariaLabel={en ? 'Destination' : '目标'}
          disabled={sourceLocked}
          value={action.target ?? ''}
          minMenuWidth={160}
          options={destinationOptions}
          onChange={nextTarget => {
            updateInteraction(en ? 'Change prototype destination' : '修改原型目标', (_, targetAction) => {
              if (nextTarget) targetAction.target = nextTarget
              else delete targetAction.target
            })
          }}
        />
      </label>}
      {action.kind === 'scroll-to' && <>
        <PrototypeScrollAlignment action={action} en={en} disabled={sourceLocked}
          onChange={edit => updateInteraction(en ? 'Change scroll alignment' : '修改滚动对齐', (_, draft) => edit(draft))} />
        <label>
          <span>{en ? 'Offset X' : '偏移 X'}</span>
          <DraftNumberInput label={en ? 'Scroll offset X' : '滚动偏移 X'} disabled={sourceLocked} value={action.scrollOffset?.x ?? 0} min={-1e7} max={1e7}
            onCommit={value => updateScrollOffset('x', value)} />
        </label>
        <label>
          <span>{en ? 'Offset Y' : '偏移 Y'}</span>
          <DraftNumberInput label={en ? 'Scroll offset Y' : '滚动偏移 Y'} disabled={sourceLocked} value={action.scrollOffset?.y ?? 0} min={-1e7} max={1e7}
            onCommit={value => updateScrollOffset('y', value)} />
        </label>
      </>}
      {isVariableModeAction(action) && <>
        <label>
          <span>{en ? 'Collection' : '变量集合'}</span>
          <AppSelect
            ariaLabel={en ? 'Variable collection' : '变量集合'}
            disabled={sourceLocked}
            value={action.targetVariableSetId ?? ''}
            minMenuWidth={160}
            options={Object.entries(system?.collections ?? {}).map(([id, collection]) => ({ value: id, label: collection.name }))}
            onChange={nextCollection => {
              updateInteraction(en ? 'Change variable collection' : '修改变量集合', (_, targetAction) => {
                const col = system?.collections[nextCollection]
                if (!col) return
                targetAction.targetVariableSetId = nextCollection
                targetAction.targetVariableModeId = col.defaultMode ?? col.modes[0]
              })
            }}
          />
        </label>
        <label>
          <span>{en ? 'Mode' : '变量模式'}</span>
          <AppSelect
            ariaLabel={en ? 'Variable mode' : '变量模式'}
            disabled={sourceLocked}
            value={action.targetVariableModeId ?? ''}
            minMenuWidth={160}
            options={(system?.collections[action.targetVariableSetId ?? '']?.modes ?? []).map(mode => ({ value: mode, label: mode }))}
            onChange={nextMode => {
              updateInteraction(en ? 'Change variable mode' : '修改变量模式', (_, targetAction) => {
                targetAction.targetVariableModeId = nextMode
              })
            }}
          />
        </label>
      </>}
      {action.kind === 'set-variable' && !isVariableModeAction(action) && <>
        <label>
          <span>{en ? 'Variable' : '变量'}</span>
          <AppSelect
            ariaLabel={en ? 'Variable' : '变量'}
            disabled={sourceLocked}
            value={prototypeActionVariableTarget(action) ?? ''}
            minMenuWidth={160}
            options={variables.length ? variables.map(([id, variable]) => ({ value: id, label: variable.name }))
              : [{ value: '', label: en ? 'No variables' : '没有变量' }]}
            onChange={nextTarget => {
              updateInteraction(en ? 'Change variable target' : '修改变量目标', (_, targetAction) => {
                delete targetAction.targetVariable
                delete targetAction.targetVariableData
                targetAction.target = nextTarget || undefined
                delete targetAction.expression
                const kind = system?.variables[nextTarget]?.kind
                targetAction.value = kind === 'boolean' ? true : kind === 'number' || kind === 'timing' ? 0 : kind === 'color' ? '#000000' : ''
                const collection = system?.variables[nextTarget]?.collection
                if (targetAction.targetVariableModeId && !(system?.collections[collection ?? '']?.modes ?? []).includes(targetAction.targetVariableModeId))
                  delete targetAction.targetVariableModeId
              })
            }}
          />
        </label>
        {(() => {
          const variableTarget = prototypeActionVariableTarget(action)
          const variable = variableTarget ? system?.variables[variableTarget] : undefined
          return variable && <label>
          <span>{en ? 'Value' : '值'}</span>
          <VariableValueInput
            kind={variable.kind}
            value={action.value}
            label={en ? 'Variable value' : '变量值'}
            en={en}
            disabled={sourceLocked}
            onCommit={nextValue => updateInteraction(en ? 'Change variable value' : '修改变量值', (_, targetAction) => {
              targetAction.value = nextValue
              delete targetAction.expression
            })}
          />
        </label>
        })()}
      </>}
      {action.kind === 'media' && <>
        <label>
          <span>{en ? 'Media command' : '媒体命令'}</span>
          <AppSelect
            ariaLabel={en ? 'Media command' : '媒体命令'}
            disabled={sourceLocked}
            value={action.mediaAction ?? 'toggle'}
            minMenuWidth={160}
            options={[
              ['play', en ? 'Play' : '播放'], ['pause', en ? 'Pause' : '暂停'], ['toggle', en ? 'Play / pause' : '播放 / 暂停'],
              ['stop', en ? 'Stop' : '停止'], ['seek', en ? 'Seek' : '跳转到时间'], ['forward', en ? 'Fast forward' : '快进'],
              ['rewind', en ? 'Rewind' : '快退'], ['mute', en ? 'Mute' : '静音'], ['unmute', en ? 'Unmute' : '取消静音'],
              ['toggle-mute', en ? 'Toggle mute' : '切换静音'], ['previous', en ? 'Previous' : '上一个'], ['next', en ? 'Next' : '下一个'],
            ].map(([value, label]) => ({ value, label }))}
            onChange={nextAction => updateInteraction(en ? 'Change media command' : '修改媒体命令', (_, targetAction) => {
              targetAction.mediaAction = nextAction as NonNullable<PrototypeAction['mediaAction']>
            })}
          />
        </label>
        <label>
          <span>{en ? 'Media layer' : '媒体图层'}</span>
          <AppSelect
            ariaLabel={en ? 'Media layer' : '媒体图层'}
            disabled={sourceLocked}
            value={action.target ?? ''}
            minMenuWidth={160}
            options={[{ value: '', label: en ? 'None' : '无' }, ...Object.values(document.nodes).filter(node => !node.instanceOrigin && node.kind !== 'slice' && !isNodeOnProtectedPage(document, node.id, parents)).map(node => ({ value: node.id, label: node.name || node.id }))]}
            onChange={nextTarget => updateInteraction(en ? 'Change media target' : '修改媒体目标', (_, targetAction) => {
              if (nextTarget) targetAction.target = nextTarget
              else delete targetAction.target
            })}
          />
        </label>
      </>}
      {action.kind === 'set-visibility' && <>
        <label>
          <span>{en ? 'Layer' : '图层'}</span>
          <AppSelect
            ariaLabel={en ? 'Visibility layer' : '显隐图层'}
            disabled={sourceLocked}
            value={action.target ?? ''}
            minMenuWidth={160}
            options={Object.values(document.nodes).filter(node => !node.instanceOrigin && node.kind !== 'slice' && node.kind !== 'section' && !isNodeOnProtectedPage(document, node.id, parents)).map(node => ({ value: node.id, label: node.name || node.id }))}
            onChange={nextTarget => updateInteraction(en ? 'Change visibility target' : '修改显隐目标', (_, targetAction) => {
              targetAction.target = nextTarget
            })}
          />
        </label>
        <label>
          <span>{en ? 'Visibility' : '显隐'}</span>
          <AppSelect
            ariaLabel={en ? 'Visibility mode' : '显隐模式'}
            disabled={sourceLocked}
            value={action.value === true || action.value === 'show' ? 'show' : action.value === false || action.value === 'hide' ? 'hide' : 'toggle'}
            minMenuWidth={140}
            options={[
              { value: 'toggle', label: en ? 'Toggle' : '切换' },
              { value: 'show', label: en ? 'Show' : '显示' },
              { value: 'hide', label: en ? 'Hide' : '隐藏' },
            ]}
            onChange={nextValue => updateInteraction(en ? 'Change visibility mode' : '修改显隐模式', (_, targetAction) => {
              targetAction.value = nextValue
            })}
          />
        </label>
      </>}
      {action.kind === 'if' && <div className="prototype-interaction-condition">
        <PrototypeLogicBuilder
          doc={document}
          event={interaction}
          pageId={editor.state.page}
          ownerId={sourceId}
          disabled={sourceLocked}
          onChange={actions => { replaceActions(actions) }}
        />
      </div>}
      {showOverlay && (() => {
        const resolvedOverlay = action.kind === 'overlay' && action.target
          ? resolveFigOverlayPosition(document, action.target, action.overlayPosition)
          : action.overlayPosition
        const origin = resolvedOverlay?.origin ?? (action.kind === 'swap-overlay' ? '' : 'center')
        const updateOverlay = (fn: (position: NonNullable<PrototypeAction['overlayPosition']>) => void) =>
          updateInteraction(en ? 'Change overlay settings' : '修改浮层设置', (_, targetAction, draft) => {
            const base = targetAction.kind === 'overlay' && targetAction.target
              ? resolveFigOverlayPosition(draft, targetAction.target, targetAction.overlayPosition)
              : targetAction.overlayPosition
            targetAction.overlayPosition = base ? { ...base } : { origin: 'center', padding: 0, background: true }
            fn(targetAction.overlayPosition)
          })
        return <>
          <label>
            <span>{en ? 'Position' : '浮层位置'}</span>
            <AppSelect
              ariaLabel={en ? 'Overlay position' : '浮层位置'}
              disabled={sourceLocked}
              value={origin}
              minMenuWidth={160}
              options={originOptions}
              onChange={nextOrigin => {
                updateInteraction(en ? 'Change overlay position' : '修改浮层位置', (_, targetAction, draft) => {
                  if (nextOrigin === '') {
                    delete targetAction.overlayPosition
                    return
                  }
                  const previous = targetAction.kind === 'overlay' && targetAction.target
                    ? resolveFigOverlayPosition(draft, targetAction.target, targetAction.overlayPosition)
                    : targetAction.overlayPosition
                  targetAction.overlayPosition = {
                    ...previous,
                    origin: nextOrigin,
                    x: nextOrigin === 'manual' ? (previous?.x ?? 0) : undefined,
                    y: nextOrigin === 'manual' ? (previous?.y ?? 0) : undefined,
                    padding: previous?.padding ?? 0,
                    background: previous?.background ?? true,
                  }
                })
              }}
            />
          </label>
          {origin !== '' && <>
            {origin === 'manual' && <>
              <label>
                <span>{en ? 'Overlay X' : '浮层 X'}</span>
                <DraftNumberInput label={en ? 'Overlay X' : '浮层 X'} disabled={sourceLocked} value={resolvedOverlay?.x ?? 0} min={-100000} max={100000}
                  onCommit={x => updateOverlay(position => { position.x = x })} />
              </label>
              <label>
                <span>{en ? 'Overlay Y' : '浮层 Y'}</span>
                <DraftNumberInput label={en ? 'Overlay Y' : '浮层 Y'} disabled={sourceLocked} value={resolvedOverlay?.y ?? 0} min={-100000} max={100000}
                  onCommit={y => updateOverlay(position => { position.y = y })} />
              </label>
            </>}
            <label>
              <span>{en ? 'Background' : '背景遮罩'}</span>
              <input
                type="checkbox"
                aria-label={en ? 'Overlay background' : '覆盖层背景'}
                disabled={sourceLocked}
                checked={resolvedOverlay?.background ?? true}
                onChange={event => updateOverlay(position => { position.background = event.currentTarget.checked })}
              />
            </label>
            <label>
              <span>{en ? 'Close outside' : '点击外部关闭'}</span>
              <input
                type="checkbox"
                aria-label={en ? 'Close when clicking outside' : '点击外部关闭'}
                disabled={sourceLocked}
                checked={resolvedOverlay?.closeOnOutsideClick !== false}
                onChange={event => updateOverlay(position => { position.closeOnOutsideClick = event.currentTarget.checked })}
              />
            </label>
          </>}
        </>
      })()}
      {showTransition && <label>
        <span>{en ? 'Animation' : '过渡动画'}</span>
        <AppSelect
          ariaLabel={en ? 'Transition' : '过渡动画'}
          disabled={sourceLocked}
          value={transitionValue}
          minMenuWidth={180}
          options={transitionOptions}
          onChange={nextStyle => {
            updateInteraction(en ? 'Change prototype transition' : '修改原型过渡动画', (_, targetAction) => {
              if (!writableTransition) {
                delete targetAction.transitionStyle
                targetAction.durationMs = nextStyle === 'none' ? 0 : (targetAction.durationMs || 300)
                return
              }
              if (nextStyle === '') {
                delete targetAction.transitionStyle
                if (targetAction.durationMs === 0) targetAction.durationMs = 300
              } else {
                targetAction.transitionStyle = nextStyle as PrototypeTransitionStyle
                if (nextStyle === 'none') targetAction.durationMs = 0
                else if (targetAction.durationMs === 0) targetAction.durationMs = 300
              }
            })
          }}
        />
      </label>}
      {showMotionDetails && <>
        <label>
          <span>{en ? 'Easing' : '缓动'}</span>
          <AppSelect
            ariaLabel={en ? 'Easing' : '缓动'}
            disabled={sourceLocked}
            value={easingSelectValue}
            minMenuWidth={160}
            options={easingSelectOptions}
            onChange={nextEasing => {
              updateInteraction(en ? 'Change prototype easing' : '修改原型缓动', (_, targetAction) => {
                if (nextEasing === 'custom-bezier') {
                  targetAction.easingCurve = parseBezierEasing(targetAction.easingCurve || '')
                    ? targetAction.easingCurve!
                    : 'cubic-bezier(0.25, 0.1, 0.25, 1)'
                  delete targetAction.springPreset
                  delete targetAction.springParams
                  return
                }
                targetAction.easingCurve = nextEasing as PrototypeEasing
                if (nextEasing === 'gentle-spring' || nextEasing === 'quick-spring' || nextEasing === 'bouncy-spring' || nextEasing === 'slow-spring') {
                  const preset = nextEasing.replace('-spring', '') as keyof typeof SPRING_PRESETS
                  targetAction.springPreset = preset
                  targetAction.springParams = { ...SPRING_PRESETS[preset] }
                } else if (nextEasing === 'spring' || nextEasing === 'custom-spring') {
                  targetAction.springPreset = 'custom'
                  targetAction.springParams ??= { mass: 1, stiffness: 170, damping: 18 }
                } else {
                  delete targetAction.springPreset
                  delete targetAction.springParams
                }
              })
            }}
          />
        </label>
        <label>
          <span>{en ? 'Duration (ms)' : '时长 (ms)'}</span>
          <input
            type="number"
            aria-label={en ? 'Duration (ms)' : '时长 (ms)'}
            disabled={sourceLocked}
            min={0}
            max={10000}
            step={50}
            value={durationDraft}
            onChange={event => setDurationDraft(event.currentTarget.value)}
            onInput={event => setDurationDraft(event.currentTarget.value)}
            onBlur={event => commitDuration(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key !== 'Enter') return
              event.preventDefault()
              commitDuration(event.currentTarget.value)
            }}
          />
        </label>
        {currentEasing && (currentEasing === 'spring' || currentEasing.endsWith('-spring')) && (() => {
          const sp = action.springParams ?? (action.springPreset && action.springPreset !== 'custom'
            ? SPRING_PRESETS[action.springPreset] : { mass: 1, stiffness: 170, damping: 18 })
          return <div className="prototype-spring-editor" data-testid="prototype-spring-editor">
            {(['mass', 'stiffness', 'damping'] as const).map(field => {
              const bounds = field === 'mass' ? { min: 0.01, max: 100 } : field === 'stiffness' ? { min: 1, max: 10000 } : { min: 0.1, max: 1000 }
              return <label key={field}>
                <span>{field}</span>
                <DraftNumberInput label={field} disabled={sourceLocked} value={sp[field]} min={bounds.min} max={bounds.max}
                  onCommit={value => updateSpringParam(field, value)} />
              </label>
            })}
          </div>
        })()}
        {parseBezierEasing(currentEasing) && (() => {
          const pts = parseBezierEasing(currentEasing) ?? [0.25, 0.1, 0.25, 1]
          return <div className="prototype-bezier-editor" data-testid="prototype-bezier-editor">
            {(['x1', 'y1', 'x2', 'y2'] as const).map((coord, ci) => <label key={coord}>
              <span>{coord}</span>
              <DraftNumberInput label={coord} disabled={sourceLocked} value={pts[ci]} min={ci % 2 === 0 ? 0 : -10} max={ci % 2 === 0 ? 1 : 10}
                onCommit={value => updateInteraction(en ? 'Change cubic-bezier' : '修改贝塞尔曲线', (_, targetAction) => {
                  const nextPts = [...pts] as [number, number, number, number]
                  nextPts[ci] = value
                  targetAction.easingCurve = `cubic-bezier(${nextPts.join(', ')})`
                })} />
            </label>)}
          </div>
        })()}
      </>}
      {showTransition && <div className="prototype-interaction-checks" data-testid="prototype-transition-behaviors">
        {([
          ['transitionShouldSmartAnimate', 'Smart Animate matching layers', '智能动画匹配图层'],
          ['transitionPreserveScroll', 'Preserve scroll position', '保留滚动位置'],
          ['transitionResetScrollPosition', 'Reset scroll position', '重置滚动位置'],
          ['transitionResetInteractiveComponents', 'Reset component state', '重置组件状态'],
          ['transitionResetVideoPosition', 'Reset video state', '重置视频状态'],
        ] as const).map(([key, labelEn, labelZh]) => {
          if (key === 'transitionShouldSmartAnimate' && !showMotionDetails) return null
          const checked = key === 'transitionShouldSmartAnimate' ? action[key] ?? true
            : key === 'transitionPreserveScroll'
              ? action.transitionPreserveScroll === true && action.transitionResetScrollPosition !== true
              : action[key] === true
          return <label key={key}>
            <input
              type="checkbox"
              aria-label={en ? labelEn : labelZh}
              disabled={sourceLocked}
              checked={checked}
              onChange={event => {
                const nextChecked = event.currentTarget.checked
                updateInteraction(en ? `Change ${labelEn}` : `修改${labelZh}`, (_, targetAction) => {
                  if (key === 'transitionShouldSmartAnimate') targetAction[key] = nextChecked
                  else if (nextChecked) {
                    targetAction[key] = true
                    if (key === 'transitionPreserveScroll') delete targetAction.transitionResetScrollPosition
                    else if (key === 'transitionResetScrollPosition') delete targetAction.transitionPreserveScroll
                  } else delete targetAction[key]
                })
              }}
            />
            <span>{en ? labelEn : labelZh}</span>
          </label>
        })}
      </div>}
    </div>
    <div className="prototype-interaction-actions">
      <button type="button" data-testid="prototype-action-add" disabled={sourceLocked || interaction.actions.length >= 32} onClick={addAction}>
        {en ? 'Add action' : '添加动作'}
      </button>
      <button type="button" data-testid="prototype-interaction-delete" disabled={sourceLocked} onClick={() => {
        if (sourceLocked) return
        const result = editor.change(en ? 'Remove prototype link' : '删除原型连线', draft => {
          if (editor.readOnly || protectedPrototypeSource(draft, sourceId)) throw new Error('图层只读或已锁定，无法编辑原型交互')
          removePrototypeCanvasAction(draft, sourceId, eventIdx, activeIdx, uiMode === 'figma')
        })
        if (result.status === 'committed') onClose()
      }}>{en ? 'Remove interaction' : '删除交互'}</button>
    </div>
  </div>
}
