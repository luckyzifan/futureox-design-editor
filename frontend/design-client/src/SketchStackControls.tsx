import { SketchSelect } from './SketchSelect'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { AlignHorizontalJustifyStart, AlignVerticalJustifyStart, CornerDownLeft, Hexagon, MinusCircle, Square, SquareDashed, X } from 'lucide-react'
import { SketchIcon } from './SketchIcon'
import { UnitNumberField } from './UnitNumberField'
import { useEditorInteractionActive, useEditorReadOnly } from './editor-selectors'
import { isEffectivelyLocked } from './layer-lock'
import { stackOrder } from './layer-order'
import { safeAlignment } from './layout-properties'
import { isCompositionKey } from './modal-keyboard'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { LAYOUT_GAP_LIMIT, type AutoLayout, type StackingOrder } from './model'
import type { Editor } from './engine'
import { deriveSketchPaddingState, reconcileSketchPaddingState, setSketchPaddingState, useSketchPaddingState, type SketchPaddingState } from './sketch-padding-mode'
import './sketch-stack-controls.css'

type Alignment = NonNullable<AutoLayout['sketchWrapAlignment']>
type Props = {
  layout: AutoLayout
  units: { x: number; y: number }
  suggestions: ReactNode
  update: (patch: Partial<AutoLayout>, clearBindings?: readonly string[]) => void
  setOrder: (order: StackingOrder) => void
  remove: () => void
  editor?: Editor
  nodeId?: string
  disabled?: boolean
}

export function SketchStackControls({layout,units,suggestions,update,setOrder,remove,editor,nodeId,disabled = false}: Props) {
  const { locale, tr } = usePropertyText()
  const t = (zh: string, en: string) => locale === 'en' ? en : zh
  const readOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const subscribeEditor = useCallback(
    (listener: () => void) => (editor && typeof editor.subscribe === 'function' ? editor.subscribe(listener) : () => {}),
    [editor],
  )
  const editorDoc = useSyncExternalStore(subscribeEditor, () => editor?.state.doc, () => editor?.state.doc)
  const editorPage = useSyncExternalStore(subscribeEditor, () => editor?.state.page, () => editor?.state.page)
  const editorBusy = useSyncExternalStore(subscribeEditor, () => !!editor?.state.busy, () => !!editor?.state.busy)
  const blocked = (() => {
    if (disabled) return true
    if (!editor) return false
    if (readOnly || editorBusy || interactionActive) return true
    if (!editorDoc || !editorPage) return false
    if (isProtectedPage(editorDoc, editorPage)) return true
    if (!nodeId) return false
    const parents = editor.parentMap(editorDoc)
    return isEffectivelyLocked(editorDoc, nodeId, parents) ||
      protectedNodeReason(editorDoc, nodeId, createProtectedNodeScope(editorDoc, parents)) !== null
  })()
  const safeUpdate = (patch: Partial<AutoLayout>, clearBindings?: readonly string[]) => {
    if (blocked) return
    update(patch, clearBindings)
  }
  const safeSetOrder = (order: StackingOrder) => {
    if (blocked) return
    setOrder(order)
  }
  const safeRemove = () => {
    if (blocked) return
    remove()
  }
  const vertical = layout.mode === 'vertical'
  const options = (vertical: boolean, distribute: boolean) => <>
    <option value="start">{vertical ? t('顶部','Top') : t('左','Left')}</option>
    <option value="center">{tr('居中')}</option>
    <option value="end">{vertical ? t('底部','Bottom') : t('右','Right')}</option>
    {distribute && <>
      <option value="space-between">{tr('两端对齐')}</option>
      <option value="space-around">{t('分散对齐','Space Around')}</option>
      <option value="space-evenly">{t('均匀对齐','Space Evenly')}</option>
    </>}
  </>
  const itemAlign = safeAlignment(layout.align)
  const Axis = vertical ? AlignVerticalJustifyStart : AlignHorizontalJustifyStart
  const Cross = vertical ? AlignHorizontalJustifyStart : AlignVerticalJustifyStart
  const id = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const triggerBtn = useRef<HTMLButtonElement>(null)
  const [opened, setOpened] = useState(false)
  const close = (restoreFocus = false) => {
    setOpened(false)
    if (restoreFocus) triggerBtn.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (blocked && opened) setOpened(false)
  }, [blocked, opened])
  useLayoutEffect(() => {
    const el = dialog.current, trigger = triggerBtn.current
    if (!opened || !el || !trigger) return
    const place = () => {
      const box = trigger.getBoundingClientRect()
      const panel = trigger.closest('.inspector')?.getBoundingClientRect()
      const width = Math.min(256, window.innerWidth - 16)
      const height = Math.min(226, window.innerHeight - 16)
      el.style.width = `${width}px`
      el.style.maxHeight = `${height}px`
      el.style.overflowY = 'auto'
      el.style.left = Math.max(8, Math.min((panel?.left ?? box.left) - width, window.innerWidth - width - 8)) + 'px'
      el.style.top = Math.max(8, Math.min(box.top - 8, window.innerHeight - height - 8)) + 'px'
    }
    el.showPopover?.()
    place()
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (el.contains(target) || trigger.contains(target) || target.closest('.property-color-popover, .editable-context-menu, .canvas-context-menu')) return
      setOpened(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      // A foreground modal (⌘K, dialogs) owns Escape; never close behind it.
      if (document.querySelector('[aria-modal="true"]')) return
      if (document.querySelector('.property-color-popover, .editable-context-menu, .canvas-context-menu')) return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      try { if (el.hidePopover && el.matches(':popover-open')) el.hidePopover() } catch { /* jsdom has no :popover-open */ }
    }
  }, [opened])
  const sharedPadding = useSketchPaddingState(editor, nodeId, layout)
  const [localPadding, setLocalPadding] = useState<SketchPaddingState>(() => deriveSketchPaddingState(layout))
  const paddingState = editor && nodeId ? sharedPadding : reconcileSketchPaddingState(localPadding, layout)
  const setPaddingState = (next: SketchPaddingState) => {
    if (editor && nodeId) setSketchPaddingState(editor, nodeId, next)
    else setLocalPadding(next)
  }
  const { individual, link } = paddingState
  const [top,right,bottom,left] = layout.padding
  const separated = individual || (!link && (top !== bottom || left !== right))
  const changePadding = (i: number, value: number) => {
    if (blocked) return
    const padding = [...layout.padding] as AutoLayout['padding']
    if (link) {
      if (i % 2 === 1) {
        // Horizontal is the linked primary value; editing it keeps all four paired.
        padding.fill(value)
        safeUpdate({padding}, ['layout.padding.0', 'layout.padding.1', 'layout.padding.2', 'layout.padding.3'])
        return
      } else {
        // Editing the paired vertical placeholder unpairs vertical from horizontal.
        padding[0] = value
        padding[2] = value
        safeUpdate({padding}, ['layout.padding.0', 'layout.padding.2'])
        setPaddingState({ individual: false, link: false })
        return
      }
    } else {
      padding[i] = value
      const cleared = [`layout.padding.${i}`]
      if (!separated) {
        const opposite = (i + 2) % 4
        padding[opposite] = value
        cleared.push(`layout.padding.${opposite}`)
      }
      safeUpdate({padding}, cleared)
      return
    }
  }
  const justify = safeAlignment(layout.justify)
  const block = layout.alignContent ?? layout.sketchWrapAlignment ?? 'start'
  const gapAuto = justify.startsWith('space-')
  const lineGapAuto = block.startsWith('space-')
  const settings = t('层叠设置','Stack Settings')
  const wrap = t('在堆栈中换行项目','Wrap items in stack')
  const paddingMode = t('切换单独填充','Toggle individual padding')
  const paddingLink = t('成对填充值','Link padding values')
  return <div className="sketch-stack-controls" data-testid="sketch-stack-controls">
    <h4>{t('层叠','Stack')}
      <button ref={triggerBtn} type="button" title={settings} aria-label={settings} aria-haspopup="dialog" aria-expanded={opened} aria-controls={id}
        disabled={blocked} onClick={() => { if (!blocked) setOpened(v => !v) }}><Hexagon size={15}/></button>
      <button type="button" disabled={blocked} onClick={safeRemove} aria-label={t('移除层叠','Remove Stack')} title={`${t('移除层叠','Remove Stack')} · ${formatShortcutCombo('Mod+Alt+L', shortcutPlatform())}`}><MinusCircle size={15}/></button>
    </h4>
    <div popover="manual" id={id} ref={dialog} className="sketch-stack-settings" data-ui-mode="sketch" role={opened ? 'dialog' : undefined}
      aria-label={opened ? settings : undefined} hidden={!opened}>
      <h4>{settings}<button type="button" aria-label={t('关闭','Close')} onClick={() => close(true)}><X size={13}/></button></h4>
      <label className="sketch-stack-borders">
        <span>{tr('边框计入布局')}</span>
        <input type="checkbox" role="switch" className="sketch-style-check" disabled={blocked} checked={!!layout.bordersAffectLayout} onChange={e=>safeUpdate({bordersAffectLayout:e.currentTarget.checked || undefined})}/>
      </label>
      <label>{t('叠放方式','Stacking')}<SketchSelect aria-label={tr('重叠顺序')} disabled={blocked} value={stackOrder(layout)}
        onChange={e=>safeSetOrder(e.currentTarget.value as StackingOrder)}>
        <option value="first-on-top">{tr('首项在上')}</option>
        <option value="last-on-top">{tr('末项在上')}</option>
      </SketchSelect></label>
      {suggestions}
    </div>
    <div className="sketch-stack-grid">
      <div className="sketch-stack-direction" role="radiogroup" aria-label={tr('布局方向')}>
        {(['vertical','horizontal'] as const).map(mode=>{
          const label = mode === 'vertical' ? tr('纵向布局') : tr('横向布局')
          return <button type="button" key={mode} role="radio" aria-checked={layout.mode===mode} aria-label={label} title={label}
            disabled={blocked} onClick={()=>safeUpdate({mode})}><SketchIcon name={mode} size={15}/></button>
        })}
      </div>
      <button type="button" title={wrap} aria-label={wrap} aria-pressed={layout.wrap} disabled={blocked} onClick={()=>safeUpdate(layout.wrap
          ? {wrap:false,alignContent:undefined,sketchWrapAlignment:undefined}
          : {wrap:true,sketchWrapAlignment:block,align:layout.align==='stretch'?'start':layout.align})}>
        <CornerDownLeft size={15} style={vertical ? {transform:'rotate(-90deg)'} : undefined}/>
      </button>
      <label><Axis size={13}/><SketchSelect aria-label={tr('主轴分布')} disabled={blocked} value={safeAlignment(layout.justify)}
        onChange={e=>safeUpdate({justify:e.currentTarget.value as Alignment})}>{options(vertical,true)}</SketchSelect></label>
      <UnitNumberField label={tr('项目间距')} historyLabel={tr('项目间距')} unit="length" diagnosticFamily={2}
        unitScale={vertical?units.y:units.x} caption={vertical?'↕':'↔'} value={layout.gap}
        displayText={gapAuto ? 'Auto' : undefined} disabled={blocked || gapAuto}
        min={-LAYOUT_GAP_LIMIT} max={LAYOUT_GAP_LIMIT} onChange={gap=>safeUpdate({gap}, ['layout.gap'])}/>
      <label><Cross size={13}/><SketchSelect aria-label={tr('交叉轴对齐')} disabled={blocked} value={itemAlign} onChange={e=>safeUpdate({
        align:e.currentTarget.value as AutoLayout['align'], ...(layout.wrap && !layout.alignContent ? {sketchWrapAlignment:block} : {}),
      })}>{options(!vertical,false)}
        {(!layout.wrap || itemAlign === 'stretch') && <option value="stretch">{tr('拉伸')}</option>}
        {itemAlign==='baseline' && <option value="baseline">{t('文字基线','Text baseline')}</option>}
      </SketchSelect></label>
      {layout.wrap && <>
        <label><CornerDownLeft size={13}/><SketchSelect aria-label={t('换行对齐','Wrap alignment')} disabled={blocked} value={block}
          onChange={e=>safeUpdate({alignContent:undefined,sketchWrapAlignment:e.currentTarget.value as Alignment})}>{options(!vertical,true)}</SketchSelect></label>
        <UnitNumberField label={tr('换行间距')} historyLabel={tr('换行间距')} unit="length" diagnosticFamily={2}
          unitScale={vertical?units.x:units.y} caption={vertical?'↔':'↕'} value={layout.lineGap}
          displayText={lineGapAuto ? 'Auto' : undefined} disabled={blocked || lineGapAuto}
          min={-LAYOUT_GAP_LIMIT} max={LAYOUT_GAP_LIMIT} onChange={lineGap=>safeUpdate({lineGap}, ['layout.lineGap'])}/>
      </>}
    </div>
    <div className="sketch-stack-padding">
      {(separated ? [3,0,1,2] : [3,0]).map(i=>{
        const label = separated ? ['上内边距','右内边距','下内边距','左内边距'][i] : i ? '水平内边距' : '垂直内边距'
        return <UnitNumberField label={tr(label)} key={i} historyLabel={tr(label)} unit="length" diagnosticFamily={2}
          unitScale={i%2 ? units.x:units.y} caption={separated ? ['↑','→','↓','←'][i] : i ? '⇥' : '↧'}
          placeholder={!separated && link && i === 0 ? String(layout.padding[3]) : undefined}
          disabled={blocked} value={layout.padding[i]} min={0} max={1e5} onChange={value=>changePadding(i,value)}/>
      })}
      <button type="button" title={paddingMode} aria-label={paddingMode} aria-pressed={separated} disabled={blocked} onClick={()=>{
        if (blocked) return
        const next = !separated
        if (separated && !next && (top !== bottom || left !== right)) safeUpdate({padding:[top,left,top,left]}, ['layout.padding.1', 'layout.padding.2'])
        setPaddingState({individual: next, link: next ? false : link})
      }}><SquareDashed size={14}/></button>
      <button type="button" title={paddingLink} aria-label={paddingLink} aria-pressed={link} disabled={blocked} onClick={()=>{
        if (blocked) return
        if (link) { setPaddingState({individual, link:false}); return }
        if (top !== left || right !== left || bottom !== left) safeUpdate({padding:[left,left,left,left]}, ['layout.padding.0', 'layout.padding.1', 'layout.padding.2', 'layout.padding.3'])
        setPaddingState({individual:false, link:true})
      }}><Square size={14}/></button>
    </div>
  </div>
}
