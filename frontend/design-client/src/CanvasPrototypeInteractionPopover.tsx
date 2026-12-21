import { worldToScreen, type CanvasCamera } from './canvas-camera'
import type { PrototypeLink } from './canvas-navigation'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import {
  PROTOTYPE_TRANSITION_STYLES,
  type Interaction,
  type OverlayPosition,
  type PrototypeAction,
  type PrototypeEasing,
  type PrototypeTransitionStyle,
} from './prototype'

const TRIGGER_LABELS_EN: Record<Interaction['trigger'], string> = {
  click: 'On click',
  drag: 'On drag',
  hover: 'On hover',
  leave: 'On leave',
  'mouse-down': 'On mouse down',
  'mouse-up': 'On mouse up',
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

const WIRE_ACTION_OPTIONS: readonly PrototypeAction['kind'][] = [
  'navigate',
  'swap-with',
  'overlay',
  'swap-overlay',
  'change-to',
  'scroll-to',
  'back',
  'close-overlay',
  'open-link',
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

export function CanvasPrototypeInteractionPopover({
  editor,
  link,
  interaction,
  action,
  sourceId,
  eventIdx,
  actionIdx,
  document,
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
  document: DesignDocument
  displayView: CanvasCamera
  size: { width: number; height: number }
  uiMode: 'figma' | 'sketch'
  rulers: boolean
  locale: string
  onClose: () => void
}) {
  const en = locale === 'en'
  const midWorld = { x: (link.from.x + link.to.x) / 2, y: (link.from.y + link.to.y) / 2 }
  const midScreen = worldToScreen(displayView, midWorld)
  const popW = 264, popH = 300
  const minTop = (uiMode === 'sketch' ? 52 : 8) + (rulers ? 20 : 0)
  const safeBottom = uiMode === 'figma' ? 64 : 16
  const left = Math.max(8, Math.min(midScreen.x - popW / 2, Math.max(8, size.width - popW - 8)))
  const top = Math.max(minTop, Math.min(midScreen.y + 12, Math.max(minTop, size.height - popH - safeBottom)))
  const triggerLabels = en ? TRIGGER_LABELS_EN : TRIGGER_LABELS_ZH
  const actionLabels = en ? ACTION_LABELS_EN : ACTION_LABELS_ZH
  const actionOptions = WIRE_ACTION_OPTIONS.includes(action.kind)
    ? WIRE_ACTION_OPTIONS
    : [...WIRE_ACTION_OPTIONS, action.kind]
  const page = document.pages.find(p => p.id === editor.state.page) ?? document.pages[0]
  const destinationIds: string[] = []
  for (const childId of page?.children ?? []) {
    const candidate = document.nodes[childId]
    if (candidate?.kind === 'frame') destinationIds.push(childId)
  }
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
  const easingOptions = EASING_OPTIONS.some(item => item.value === currentEasing)
    ? EASING_OPTIONS
    : [...EASING_OPTIONS, { value: currentEasing, en: currentEasing, zh: currentEasing }]
  const labels = en ? TRANSITION_LABELS_EN : TRANSITION_LABELS_ZH
  const updateInteraction = (label: string, fn: (ev: Interaction, act: PrototypeAction) => void) => {
    editor.change(label, draft => {
      const ev = draft.prototype?.interactions[sourceId]?.[eventIdx]
      const act = ev?.actions[actionIdx]
      if (!ev || !act) return
      fn(ev, act)
    })
  }
  return <div
    className="prototype-interaction-popover"
    data-testid="prototype-interaction-popover"
    role="group"
    aria-label={en ? 'Interaction details' : '交互详情'}
    style={{ left, top }}
    onPointerDown={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
    }}
  >
    <header>
      <strong>{en ? 'Interaction Details' : '交互详情'}</strong>
      <button type="button" aria-label={en ? 'Close' : '关闭'} onClick={onClose}>×</button>
    </header>
    <div className="prototype-interaction-fields">
      <label>
        <span>{en ? 'Trigger' : '触发'}</span>
        <select
          aria-label={en ? 'Trigger' : '触发'}
          value={interaction.trigger}
          onChange={event => {
            const nextTrigger = event.currentTarget.value as Interaction['trigger']
            updateInteraction(en ? 'Change prototype trigger' : '修改原型触发方式', ev => {
              ev.trigger = nextTrigger
            })
          }}
        >
          {TRIGGER_OPTIONS.map(trigger => <option key={trigger} value={trigger}>{triggerLabels[trigger]}</option>)}
        </select>
      </label>
      <label>
        <span>{en ? 'Action' : '动作'}</span>
        <select
          aria-label={en ? 'Action' : '动作'}
          value={action.kind}
          onChange={event => {
            const nextKind = event.currentTarget.value as PrototypeAction['kind']
            updateInteraction(en ? 'Change prototype action' : '修改原型动作', (_, targetAction) => {
              targetAction.kind = nextKind
              if (nextKind === 'overlay' || nextKind === 'swap-overlay') {
                targetAction.overlayPosition ??= { origin: 'center', padding: 24, background: true }
              } else {
                delete targetAction.overlayPosition
              }
              if (nextKind === 'back' || nextKind === 'close-overlay' || nextKind === 'open-link') {
                delete targetAction.target
              } else if (DESTINATION_ACTION_KINDS.has(nextKind) && !targetAction.target) {
                const fallbackTarget = destinationIds.find(id => id !== sourceId) ?? destinationIds[0]
                if (fallbackTarget) targetAction.target = fallbackTarget
              }
            })
          }}
        >
          {actionOptions.map(kind => <option key={kind} value={kind}>{actionLabels[kind]}</option>)}
        </select>
      </label>
      {showDestination && <label>
        <span>{en ? 'Destination' : '目标'}</span>
        <select
          aria-label={en ? 'Destination' : '目标'}
          value={action.target ?? ''}
          onChange={event => {
            const nextTarget = event.currentTarget.value || undefined
            updateInteraction(en ? 'Change prototype destination' : '修改原型目标', (_, targetAction) => {
              if (nextTarget) targetAction.target = nextTarget
              else delete targetAction.target
            })
          }}
        >
          {!action.target && <option value="">{en ? 'None' : '无'}</option>}
          {destinationIds.map(id => <option key={id} value={id}>{document.nodes[id]?.name || id}</option>)}
        </select>
      </label>}
      {showOverlay && <label>
        <span>{en ? 'Position' : '浮层位置'}</span>
        <select
          aria-label={en ? 'Overlay position' : '浮层位置'}
          value={action.overlayPosition?.origin ?? 'center'}
          onChange={event => {
            const origin = event.currentTarget.value as OverlayPosition['origin']
            updateInteraction(en ? 'Change overlay position' : '修改浮层位置', (_, targetAction) => {
              const previous = targetAction.overlayPosition
              targetAction.overlayPosition = {
                ...previous,
                origin,
                x: origin === 'manual' ? (previous?.x ?? 0) : undefined,
                y: origin === 'manual' ? (previous?.y ?? 0) : undefined,
                padding: previous?.padding ?? 24,
                background: previous?.background ?? true,
              }
            })
          }}
        >
          {OVERLAY_ORIGINS.map(item => <option key={item.value} value={item.value}>{en ? item.en : item.zh}</option>)}
        </select>
      </label>}
      {showTransition && <label>
        <span>{en ? 'Animation' : '过渡动画'}</span>
        <select aria-label={en ? 'Transition' : '过渡动画'} value={transitionValue} onChange={event => {
          const nextStyle = event.currentTarget.value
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
        }}>
          <option value="">{en ? 'Smart Animate' : '智能动画'}</option>
          {styles.map(style => <option key={style} value={style}>{labels[style]}</option>)}
        </select>
      </label>}
      {showMotionDetails && <>
        <label>
          <span>{en ? 'Easing' : '缓动'}</span>
          <select
            aria-label={en ? 'Easing' : '缓动'}
            value={currentEasing}
            onChange={event => {
              const nextEasing = event.currentTarget.value as PrototypeEasing
              updateInteraction(en ? 'Change prototype easing' : '修改原型缓动', (_, targetAction) => {
                targetAction.easingCurve = nextEasing
              })
            }}
          >
            {easingOptions.map(item => <option key={item.value} value={item.value}>{en ? item.en : item.zh}</option>)}
          </select>
        </label>
        <label>
          <span>{en ? 'Duration (ms)' : '时长 (ms)'}</span>
          <input
            type="number"
            aria-label={en ? 'Duration (ms)' : '时长 (ms)'}
            min={0}
            max={10000}
            step={50}
            value={action.durationMs ?? 300}
            onChange={event => {
              const raw = Number(event.currentTarget.value)
              if (!Number.isFinite(raw)) return
              const durationMs = Math.max(0, Math.min(10000, Math.round(raw)))
              updateInteraction(en ? 'Change prototype duration' : '修改原型时长', (_, targetAction) => {
                targetAction.durationMs = durationMs
              })
            }}
          />
        </label>
      </>}
    </div>
    <div className="prototype-interaction-actions">
      <button type="button" data-testid="prototype-interaction-delete" onClick={() => {
        editor.change(en ? 'Remove prototype link' : '删除原型连线', draft => {
          const list = draft.prototype?.interactions[sourceId]
          const ev = list?.[eventIdx]
          if (!ev) return
          ev.actions.splice(actionIdx, 1)
          if (!ev.actions.length) list.splice(eventIdx, 1)
          if (!list.length) delete draft.prototype?.interactions[sourceId]
        })
        onClose()
      }}>{en ? 'Remove interaction' : '删除交互'}</button>
    </div>
  </div>
}
