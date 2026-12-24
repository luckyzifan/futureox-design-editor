import { useMemo } from 'react'
import { ChevronRight, Layers, PanelsTopLeft } from 'lucide-react'
import { SKETCH_BACK_CURVES, sketchFlowOverlay, setSketchFlowOverlay, sketchOverlay, setSketchOverlay } from './sketch-overlay'
import { setSketchAnimation, setSketchTrigger, sketchPrototypeLabels } from './sketch-prototype-menu'
import { SketchScrollControls } from './SketchScrollControls'
import { autoLinkLabel, isSketchAutoLink } from './sketch-auto-link'
import { sketchVisibility, setSketchVisibility, type SketchVisibility } from './sketch-visibility'
import { canConvertToHotspot, canSetPrototypeStart, convertSelectionToHotspot, ensureSketchOverlayTarget, setSketchStart, setSketchNavigation, sketchFrameTargets,
  sketchPrimaryInteraction as primaryInteraction, sketchNavigationIndex as navigationIndex, sketchWireSources } from './sketch-prototype-actions'
import { outerPrototypeFrame } from './prototype-flows'
import './sketch-prototyping.css'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { assignFixedToViewport, type Interaction, type PrototypeAction, type PrototypeEasing, type PrototypeOverflow, type PrototypeTransitionStyle } from './prototype'
import { normalizePrototypeKey } from './prototype-triggers'
import { isSketchHotspot } from './sketch-hotspot'
import { usePropertyText } from './property-interface-messages'
import { DraftInput } from './DraftInput'

const automatic = '__automatic_frame__'
const previous = '__previous_frame__'
function navigationAction(event: Interaction | undefined): PrototypeAction | undefined {
  const index = navigationIndex(event)
  return index >= 0 ? event!.actions[index] : undefined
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
  const layer = selection.length === 1 ? doc.nodes[selection[0]] : undefined
  const documentOptions = useMemo(() => {
    const frames: DesignNode[] = []
    const toggleableLayers: DesignNode[] = []
    for (const node of Object.values(doc.nodes)) {
      if (node.kind === 'frame') frames.push(node)
      if (node.kind !== 'slice') toggleableLayers.push(node)
    }
    return { frames, toggleableLayers, frameTargets: sketchFrameTargets(doc) }
  }, [doc])
  if (floating && (!layer || layer.kind === 'section' || layer.kind === 'slice')) {
    if (editor.state.sketchWire) return <section className="sketch-interaction-panel">
      <h3>{english ? 'Navigation' : '导航'}</h3>
      <select aria-label={english ? 'Target' : '目标'} value="" onChange={event => {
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
      </select>
    </section>
    return <section className="sketch-interaction-panel"><h3>{english ? 'Create Interaction' : '创建交互'}</h3>
      <p>{english ? 'Click a layer to link it, or drag on the canvas to draw a hotspot.' : <>点击图层创建交互，<wbr />或在画布上拖动以绘制热区。</>}</p></section>
  }
  if (layer?.kind === 'section') return null
  const hotspot = layer && isSketchHotspot(doc, layer) ? layer : undefined
  if (!layer) {
    if (!armed) return null
    return <section className="sketch-interaction-panel" aria-label={english ? 'Interaction' : '交互'}>
      <h3>{english ? 'Interaction' : '交互'}</h3>
      <p>{english ? 'Drag on the canvas to draw a hotspot.' : '在画布上拖动以绘制热区。'}</p>
    </section>
  }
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
  const parents = editor.parentMap(doc)
  const layerLocked = (() => {
    for (let at: string | undefined = layer.id; at; at = parents.get(at)) {
      if (doc.nodes[at]?.locked) return true
    }
    return false
  })()
  const topLevelFrame = layer.kind === 'frame' && outerPrototypeFrame(doc, layer.id, parents) === layer.id
  const addLabel = english ? 'Add interaction' : '新增交互'
  const removeLabel = english ? 'Remove interaction' : '移除交互'
  const event = primaryInteraction(doc.prototype?.interactions[layer.id], layer.id)
  const action = navigationAction(event)
  const overlay = sketchOverlay(doc, layer)
  const visibility = sketchVisibility(doc, layer.id)
  const setVisibility = (rule?: SketchVisibility) =>
    update('修改图层可见性', draft => setSketchVisibility(draft, layer.id, rule))
  const visibilityActions = event
    ? event.actions.flatMap((action, index) => action.kind === 'set-visibility' ? [{ action, index }] : [])
    : []
  const visAction = visibilityActions[0]?.action
  const target = isSketchAutoLink(action, layer.id) ? automatic : action?.kind === 'back' ? previous : action?.target ?? ''
  const targetTitle = target === previous ? (english ? 'Previous frame' : '上一画框')
    : target === automatic ? autoLinkLabel(locale)
    : target ? doc.nodes[target]?.name ?? target
    : (english ? 'None' : '无')
  const destination = target && target !== previous && target !== automatic ? sketchOverlay(doc, doc.nodes[target]) : undefined
  const linkOptions = sketchFlowOverlay(doc, layer)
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
  const trigger = event?.trigger ?? 'click'
  const animation = action && action.kind !== 'overlay' ? action.transitionStyle ?? 'smart' : 'none'
  const durationDisabled = layerLocked || !action || animation === 'none'
  const expanded = !inline && !floating || !!event || !!hotspot || floating && !!editor.state.sketchWire
  const { frames, toggleableLayers } = documentOptions
  const update = (label: string, change: (draft: DesignDocument, event: Interaction | undefined) => void) =>
    editor.change(label, draft => {
      if (!draft.nodes[layer.id]) return
      const draftParents = editor.parentMap(draft)
      for (let at: string | undefined = layer.id; at; at = draftParents.get(at)) {
        if (draft.nodes[at]?.locked) return
      }
      if (floating && !sketchWireSources(editor).includes(layer.id)) return
      change(draft, primaryInteraction(draft.prototype?.interactions[layer.id], layer.id))
    })

  return <>
    {layer.kind === 'frame' && <section className="sketch-interaction-panel sketch-prototype-frame" aria-label={frameTitle}>
      {!floating && <h3>{frameTitle}</h3>}
      <label>{floating ? (english ? 'Use as Start Point' : '设为起点') : startLabel}<input type="checkbox" role="switch" aria-label={startLabel} disabled={!canSetPrototypeStart(editor)}
        checked={doc.prototype?.startNode === layer.id || !!doc.prototype?.flows?.some(flow => flow.startNode === layer.id)} onChange={event => {
          const enabled = event.currentTarget.checked
          update('设置原型起点', draft => {
            if (draft.nodes[layer.id].locked) return
            setSketchStart(draft, editor.state.page, layer.id, enabled)
          })
        }} /></label>
      {(canSetPrototypeStart(editor) || overlay) && <>
        <label>{english ? 'Use as Overlay' : '设置为覆盖层'}
          <input type="checkbox" role="switch" data-testid="sketch-overlay" disabled={layerLocked} checked={!!overlay}
            onChange={e => {
              const enabled = e.target.checked
              update('设置画框覆盖层', draft => {
                if (enabled) setSketchStart(draft, editor.state.page, layer.id, false)
                setSketchOverlay(draft, layer.id, enabled ? 0 : undefined)
              })
            }} />
        </label>
        {overlay && showOverlay && overlayButton(layer.id, undefined, overlay.settings)}
      </>}
      {floating || inline ? <SketchScrollControls editor={editor} layer={layer} english={english} /> : <label>{scrollLabel}<select aria-label={scrollLabel} value={layer.prototypeOverflow ?? 'none'} disabled={layerLocked}
        onChange={event => {
          const overflow = event.currentTarget.value as PrototypeOverflow
          editor.updateProperties([layer.id], frame => { frame.prototypeOverflow = overflow }, '设置原型溢出滚动')
        }}>
        <option value="none">{english ? 'None' : '无'}</option>
        <option value="vertical">{english ? 'Vertical' : '垂直'}</option>
        <option value="horizontal">{english ? 'Horizontal' : '水平'}</option>
        <option value="both">{english ? 'Both axes' : '双向'}</option>
      </select></label>}
    </section>}
    <section className="sketch-interaction-panel" aria-label={title} data-hotspot={hotspot ? 'true' : undefined} data-inline={inline ? 'true' : undefined}>
    <header className="sketch-interaction-header">
      <h3>{title}</h3>
      {floating && action && canConvertToHotspot(editor) &&
        <button type="button" title={english ? 'Convert to Hotspot' : '转换为热区'}
          onClick={() => convertSelectionToHotspot(editor)}>↝</button>}
      <button type="button" className="sketch-interaction-action" aria-label={addLabel}
        title={english ? 'Add new interaction to layer.' : '新增交互至图层。'} disabled={layerLocked}
        onClick={() => update('新增交互', (draft, existing) => {
          if (draft.nodes[layer.id]?.locked) return
          if (floating && !existing) { setSketchNavigation(draft, [layer.id], ''); return }
          const interactions = (draft.prototype ??= { interactions: {} }).interactions
          const list = interactions[layer.id] ??= []
          const usedTriggers = new Set(list.filter(item => item !== existing).map(item => item.trigger))
          const triggerOrder: Interaction['trigger'][] = ['click', 'hover', 'mouse-down', 'while-hovering', 'while-pressing', 'after-delay', 'key', 'drag', 'mouse-up', 'leave']
          const trigger = triggerOrder.find(candidate => !usedTriggers.has(candidate)) ?? 'click'
          const parents = editor.parentMap(draft)
          let containingFrame: string | undefined = layer.id
          while (containingFrame && draft.nodes[containingFrame]) {
            if (draft.nodes[containingFrame].kind === 'frame') break
            containingFrame = parents.get(containingFrame)
          }
          const pageFrames = (draft.pages.find(item => item.id === editor.state.page)?.children ?? [])
            .map(id => draft.nodes[id])
            .filter((item): item is NonNullable<typeof item> => !!item && item.kind === 'frame')
          const allFrames = Object.values(draft.nodes).filter(item => item.kind === 'frame')
          const candidate = pageFrames.find(item => item.id !== layer.id && item.id !== containingFrame)
            ?? allFrames.find(item => item.id !== layer.id && item.id !== containingFrame)
            ?? allFrames.find(item => item.id !== layer.id)
          list.push({
            trigger,
            actions: candidate ? [{ kind: 'navigate', target: candidate.id, transitionStyle: 'none' }] : [],
          })
        })}>+</button>
      {event && <button type="button" className="sketch-interaction-action" aria-label={removeLabel}
        title={english ? 'Remove link from layer.' : '从图层上移除链接。'} disabled={layerLocked}
        onClick={() => update('移除链接', (draft, existing) => {
          if (draft.nodes[layer.id]?.locked || !existing || !draft.prototype) return
          const interactions = draft.prototype.interactions
          const list = interactions[layer.id]
          if (!list) return
          const at = list.indexOf(existing)
          if (at >= 0) list.splice(at, 1)
          if (navigationAction(existing)) setSketchFlowOverlay(draft, draft.nodes[layer.id])
          if (!list.length) delete interactions[layer.id]
          if (!Object.keys(interactions).length && !draft.prototype.startNode && !draft.prototype.flows?.length)
            delete draft.prototype
        })}>−</button>}
    </header>
    {expanded && <>
    <label className="sketch-prototype-target">{floating ? (english ? 'Target' : '目标') : targetLabel}<select aria-label={targetLabel} title={targetTitle}
      disabled={layerLocked} value={target}
      onChange={change => {
        const selected = change.currentTarget.value
        update('修改交互', (draft, event) => {
          setSketchNavigation(draft, [layer.id], selected === previous || selected === automatic ? null : selected, selected === automatic)
          if (!floating && !selected && event && !event.actions.length) {
            const interactions = draft.prototype!.interactions
            const list = interactions[layer.id]
            list.splice(list.indexOf(event), 1)
            if (!list.length) delete interactions[layer.id]
          }
        })
      }}>
      <option value="">{english ? 'None' : '无'}</option>
      <option value={previous}>{english ? 'Previous frame' : '上一画框'}</option>
      <option value={automatic}>{autoLinkLabel(locale)}</option>
      {action?.target && target !== automatic && doc.nodes[action.target]?.kind !== 'frame' &&
        <option value={action.target}>{doc.nodes[action.target]?.name ?? action.target}</option>}
      {floating ? documentOptions.frameTargets.map(({page, frames}) => <optgroup key={page.id} label={page.name}>
        {frames.map(frame => <option key={frame.id} value={frame.id}>{frame.name}</option>)}
      </optgroup>) : frames.map(frame => <option key={frame.id} value={frame.id}>{frame.name}</option>)}
    </select></label>
    <label hidden={target === automatic || floating && (!action?.target || !!destination)}>{openAsLabel}<select aria-label={openAsLabel} value={action?.kind === 'overlay' ? 'overlay' : 'navigate'}
      disabled={layerLocked || !action?.target} onChange={change => {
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
    </select></label>
    <label>{triggerLabel}<select aria-label={triggerLabel} disabled={layerLocked || (!action && !visAction)}
      value={destination && trigger === 'click' && linkOptions?.toggle ? 'toggle-on-tap' : trigger}
      onChange={change => {
        const toggle = change.currentTarget.value === 'toggle-on-tap'
        const next = toggle ? 'click' : change.currentTarget.value as Interaction['trigger']
        update('修改交互触发', (draft, event) => {
          if (!event) return
          const link = draft.nodes[layer.id]
          if (toggle || sketchFlowOverlay(draft, link)?.toggle)
            setSketchFlowOverlay(draft, link, { ...sketchFlowOverlay(draft, link), toggle })
          setSketchTrigger(event, next)
        })
      }}>
      {triggers.map(item =>
        <option key={item.value} value={item.value}>{english ? item.en : item.zh}</option>)}
      {destination && <option value="toggle-on-tap">{english ? 'Toggle on Tap' : '点按切换'}</option>}
    </select></label>
    {trigger === 'key' && <label>{english ? 'Key' : '按键'}<input aria-label={english ? 'Key' : '按键'} disabled={layerLocked} readOnly value={event?.key?.startsWith('Gamepad:') ? '' : (event?.key || 'Enter')}
      onKeyDown={change => {
        change.preventDefault()
        const key = normalizePrototypeKey(change.key)
        if (!key || key.startsWith('Gamepad:')) return
        update('修改交互触发', (_draft, current) => { if (current) current.key = key })
      }} /></label>}
    {(trigger === 'while-hovering' || trigger === 'while-pressing') && <label>{english ? 'When it ends' : '结束时'}<select
      aria-label={english ? 'When it ends' : '结束时'}
      disabled={layerLocked}
      value={event?.endActions?.[0]?.kind ?? ''}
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
    </select></label>}
    {trigger === 'after-delay' && <label>{delayLabel}<DraftInput key={layer.id} editor={editor}
      type="number" aria-label={delayLabel} min={0} max={600000} step={100}
      disabled={layerLocked || !action} value={String(event?.delayMs ?? 0)}
      normalize={raw => raw === '' ? '0' : raw} validate={raw => validTiming(raw, 600000)}
      onCommit={raw => {
        update('修改交互触发', (_draft, event) => { if (event) event.delayMs = Math.round(Number(raw)) })
      }} /></label>}
    {floating && <h3>{english ? 'Animation' : '动画'}</h3>}
    <label>{floating ? (english ? 'Type' : '类型') : animationLabel}<select aria-label={animationLabel} disabled={layerLocked || !action || action.kind === 'overlay'}
      value={animation}
      onChange={change => {
        const next = change.currentTarget.value as PrototypeTransitionStyle | 'smart'
        update('修改交互动画', (_draft, event) => {
          const action = navigationAction(event)
          if (!action || action.kind === 'overlay') return
          setSketchAnimation(action, next, floating)
        })
      }}>
      {animations.map(item => <option key={item.value} value={item.value}>{english ? item.en : item.zh}</option>)}
    </select></label>
    <label hidden={floating && durationDisabled}>{floating ? (english ? 'Duration' : '持续时间') : durationLabel}<DraftInput key={layer.id} editor={editor}
      type="number" aria-label={durationLabel} min={0} max={10000 / durationUnit} step={50 / durationUnit}
      disabled={durationDisabled} placeholder={String(300 / durationUnit)}
      value={action?.durationMs === undefined ? '' : String(action.durationMs / durationUnit)}
      validate={raw => validTiming(raw, 10000 / durationUnit)}
      onCommit={raw => {
        update('修改交互动画', (_draft, event) => {
          const action = navigationAction(event)
          if (!action) return
          if (raw === '') { delete action.durationMs; return }
          action.durationMs = Math.round(Number(raw) * durationUnit)
        })
      }} /></label>
    <label hidden={floating && durationDisabled}>{easingLabel}<select aria-label={easingLabel} disabled={durationDisabled}
      value={action?.easingCurve ?? ''}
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
      {easings.map(item => <option key={item.value || 'default'} value={item.value}>{english ? item.en : item.zh}</option>)}
    </select></label>
    {action && (action.kind === 'navigate' || action.kind === 'back') && (action.easingCurve === 'spring' || action.easingCurve?.endsWith('-spring')) &&
      <div className="sketch-spring-editor" data-testid="sketch-spring-editor">
        {(['mass', 'stiffness', 'damping'] as const).map(field => {
          const defaults = { mass: 1, stiffness: 170, damping: 18 }
          const params = action.springParams ?? defaults
          const bounds = field === 'mass' ? { min: 0.01, max: 100, step: 0.1 }
            : field === 'stiffness' ? { min: 1, max: 10000, step: 10 } : { min: 0.1, max: 1000, step: 1 }
          const label = field === 'mass' ? (english ? 'Mass' : '质量')
            : field === 'stiffness' ? (english ? 'Stiffness' : '刚度') : (english ? 'Damping' : '阻尼')
          return <label key={field}>{label}<DraftInput key={`${layer.id}-${field}`} editor={editor} type="number" aria-label={label}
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
      <h3>{english ? 'Visibility' : '可见性'}</h3>
      <button type="button" disabled={layerLocked || canSetPrototypeStart(editor)}
        aria-label={visibility ? (english ? 'Remove Visibility' : '移除可见性') : (english ? 'Add Visibility' : '添加可见性')}
        onClick={() => setVisibility(visibility ? undefined : { mode: 'show', trigger: 'hover' })}>
        {visibility ? '−' : '+'}
      </button>
    </header>
    {visibility && <>
      <label>{english ? 'Action' : '操作'}
        <select aria-label={english ? 'Visibility action' : '可见性操作'} disabled={layerLocked} value={visibility.mode}
          onChange={e => setVisibility({ ...visibility, mode: e.currentTarget.value as SketchVisibility['mode'] })}>
          <option value="show">{english ? 'Show' : '显示'}</option>
          <option value="hide">{english ? 'Hide' : '隐藏'}</option>
          <option value="toggle">{english ? 'Toggle' : '切换可见性'}</option>
        </select>
      </label>
      <label>{english ? 'Trigger' : '触发方式'}
        <select aria-label={english ? 'Visibility trigger' : '可见性触发方式'}
          value={visibility.mode === 'toggle' ? 'tap' : visibility.trigger} disabled={layerLocked || visibility.mode === 'toggle'}
          onChange={e => setVisibility({ ...visibility, trigger: e.currentTarget.value as SketchVisibility['trigger'] })}>
          {visibility.mode === 'toggle' ? <option value="tap">{english ? 'Tap' : '轻触'}</option> : <>
            <option value="hover">{english ? 'Hover' : '悬停'}</option>
            <option value="press">{english ? 'Press' : '按下'}</option>
            <option value="both">{english ? 'Hover and press' : '悬停和按下'}</option>
          </>}
        </select>
      </label>
    </>}
    {(floating ? (!!event || visibilityActions.length > 0) : expanded) && <>
    {visibilityActions.map(({ action: currentAction, index }) => (
      <div key={`${currentAction.target ?? ''}-${index}`} className="sketch-visibility-row" data-testid="sketch-visibility-row">
        <label>{english ? 'Toggle layer visibility' : '图层显隐动作'}<select aria-label={english ? 'Toggle layer visibility' : '图层显隐动作'}
          disabled={layerLocked} value={currentAction.target ?? ''}
          onChange={change => {
            const selected = change.currentTarget.value
            update('修改图层显隐动作', (draft, event) => {
              if (!event) return
              const idx = event.actions.findIndex((item, at) => at === index && item.kind === 'set-visibility')
              if (idx < 0) return
              if (!selected) {
                event.actions.splice(idx, 1)
                const interactions = draft.prototype?.interactions
                const list = interactions?.[layer.id]
                if (!event.actions.length && list) {
                  list.splice(list.indexOf(event), 1)
                  if (!list.length) delete interactions[layer.id]
                }
                return
              }
              if (!draft.nodes[selected]) return
              event.actions[idx].target = selected
            })
          }}>
          <option value="">{english ? 'None' : '无'}</option>
          {toggleableLayers.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
        </select></label>
        <label>{english ? 'Visibility mode' : '显隐方式'}<select aria-label={english ? 'Visibility mode' : '显隐方式'}
          disabled={layerLocked} value={currentAction.value === 'show' || currentAction.value === true ? 'show' : currentAction.value === 'hide' || currentAction.value === false ? 'hide' : 'toggle'}
          onChange={change => {
            const mode = change.currentTarget.value as 'toggle' | 'show' | 'hide'
            update('修改显隐方式', (_draft, event) => {
              if (!event) return
              const idx = event.actions.findIndex((item, at) => at === index && item.kind === 'set-visibility')
              if (idx >= 0) event.actions[idx].value = mode
            })
          }}>
          <option value="toggle">{english ? 'Toggle' : '切换显隐'}</option>
          <option value="show">{english ? 'Show' : '显示'}</option>
          <option value="hide">{english ? 'Hide' : '隐藏'}</option>
        </select></label>
      </div>
    ))}
    <label>{english ? 'Add visibility target' : '添加显隐目标'}<select aria-label={english ? 'Add visibility target' : '添加显隐目标'}
      disabled={layerLocked} value=""
      onChange={change => {
        const selected = change.currentTarget.value
        if (!selected) return
        update('添加图层显隐动作', (draft, event) => {
          const interactions = (draft.prototype ??= { interactions: {} }).interactions
          const list = interactions[layer.id] ??= []
          let current = event
          if (!current) {
            current = { trigger: 'click', actions: [] }
            list.push(current)
          }
          if (!draft.nodes[selected]) return
          if (!current.actions.some(action => action.kind === 'set-visibility' && action.target === selected)) {
            current.actions.push({ kind: 'set-visibility', target: selected, value: 'toggle' })
          }
        })
      }}>
      <option value="">{english ? 'Add…' : '添加…'}</option>
      {toggleableLayers.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
    </select></label>
    </>}
    {floating && <h3>{english ? 'Scroll behavior' : '滚动行为'}</h3>}
    {expanded && (!floating || action?.kind === 'navigate') && <>
    <label>{maintainScrollLabel}<input type="checkbox" role="switch" aria-label={maintainScrollLabel}
      disabled={layerLocked || action?.kind !== 'navigate' || floating && !!destination}
      checked={!!action?.transitionPreserveScroll}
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
    </>}
    {!topLevelFrame && <label>{fixedLabel}<input type="checkbox" role="switch" aria-label={fixedLabel} disabled={layerLocked}
      checked={layer.fixedToViewport === true} onChange={change => {
        const pinned = change.currentTarget.checked
        update('设置滚动固定', draft => {
          const node = draft.nodes[layer.id]
          if (!node || node.locked) return
          assignFixedToViewport(node, pinned, draft)
        })
      }} /></label>}
    {destination && <>
      <h3>{english ? 'Target Overlay' : '目标覆盖层'}</h3>
      {showOverlay && overlayButton(target, layer.id, linkOptions?.settings ?? destination.settings)}
      <label>{english ? 'Close Existing Overlays' : '关闭现有的覆盖层'}
        <input type="checkbox" role="switch" checked={linkOptions?.closeExisting === true} disabled={layerLocked}
          onChange={change => {
            const closeExisting = change.currentTarget.checked
            update('设置覆盖层关闭方式', draft => {
              const link = draft.nodes[layer.id]
              setSketchFlowOverlay(draft, link, { ...sketchFlowOverlay(draft, link), closeExisting })
            })
          }} />
      </label>
    </>}
    </section>
  </>
}
