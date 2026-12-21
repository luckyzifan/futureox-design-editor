import { worldToScreen, type CanvasCamera } from './canvas-camera'
import type { PrototypeLink } from './canvas-navigation'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import {
  PROTOTYPE_TRANSITION_STYLES,
  type Interaction,
  type PrototypeAction,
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

const TRANSITION_KINDS = new Set(['navigate', 'swap-with', 'back', 'swap-overlay', 'change-to', 'overlay'])
const WRITABLE_TRANSITION_KINDS = new Set(['navigate', 'back', 'swap-overlay', 'change-to'])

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
  const popW = 228, popH = 172
  const minTop = (uiMode === 'sketch' ? 52 : 8) + (rulers ? 20 : 0)
  const safeBottom = uiMode === 'figma' ? 64 : 16
  const left = Math.max(8, Math.min(midScreen.x - popW / 2, Math.max(8, size.width - popW - 8)))
  const top = Math.max(minTop, Math.min(midScreen.y + 12, Math.max(minTop, size.height - popH - safeBottom)))
  const targetName = action.target ? (document.nodes[action.target]?.name ?? action.target) : ''
  const triggerLabel = (en ? TRIGGER_LABELS_EN : TRIGGER_LABELS_ZH)[interaction.trigger] ?? interaction.trigger
  const actionLabel = (en ? ACTION_LABELS_EN : ACTION_LABELS_ZH)[action.kind] ?? action.kind
  const showTransition = TRANSITION_KINDS.has(action.kind)
  const writableTransition = WRITABLE_TRANSITION_KINDS.has(action.kind)
  const changeTo = action.kind === 'change-to'
  const styles: readonly PrototypeTransitionStyle[] = changeTo
    ? ['none', 'dissolve']
    : PROTOTYPE_TRANSITION_STYLES
  const transitionValue = action.transitionStyle ?? (action.kind === 'overlay' && action.durationMs === 0 ? 'none' : '')
  const labels = en ? TRANSITION_LABELS_EN : TRANSITION_LABELS_ZH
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
      <label><span>{en ? 'Trigger' : '触发'}</span><span>{triggerLabel}</span></label>
      <label><span>{en ? 'Action' : '动作'}</span><span>{actionLabel}{targetName ? ` → ${targetName}` : ''}</span></label>
      {showTransition && <label>
        <span>{en ? 'Animation' : '过渡动画'}</span>
        <select aria-label={en ? 'Transition' : '过渡动画'} value={transitionValue} onChange={event => {
          const nextStyle = event.currentTarget.value
          editor.change(en ? 'Change prototype transition' : '修改原型过渡动画', draft => {
            const targetAction = draft.prototype?.interactions[sourceId]?.[eventIdx]?.actions[actionIdx]
            if (!targetAction) return
            if (!writableTransition) {
              delete targetAction.transitionStyle
              targetAction.durationMs = nextStyle === 'none' ? 0 : 300
              return
            }
            if (nextStyle === '') delete targetAction.transitionStyle
            else targetAction.transitionStyle = nextStyle as PrototypeTransitionStyle
          })
        }}>
          <option value="">{en ? 'Smart Animate' : '智能动画'}</option>
          {styles.map(style => <option key={style} value={style}>{labels[style]}</option>)}
        </select>
      </label>}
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
