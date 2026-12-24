import { ArrowLeftRight, ChevronDown, ChevronRight, Minus, Plus, RotateCw, Trash2, X } from 'lucide-react'
import { useRef, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { insertFadeStop } from './sketch-fade-geometry'
import { commitPendingEdits } from './pending-edits'
import { NumberField } from './fields'
import type { DesignDocument, DesignNode, SketchFade } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { usePropertyText } from './property-interface-messages'
import { useInterfacePreferences } from './interface-preference'
import { menuOverlayOwnsEscape } from './modal-keyboard'
import { canUseSketchFade, defaultSketchFade } from './sketch-shared-fade'
import { bodyPortalScale } from './menu-placement-scale'
import { useFloatingPanelOffset } from './floating-panel-position'

export { canUseSketchFade, defaultSketchFade }

type Update = (edit: (node: DesignNode, doc: DesignDocument) => void, label?: string) => void

export function SketchFadeSection({ editor, node, doc, update }: { editor: Editor; node: DesignNode; doc: DesignDocument; update: Update }) {
  const { locale } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const text = (zh: string, en: string) => locale === 'en' ? en : zh
  const trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const [sectionOpen, setSectionOpen] = useState(true)
  const panelDrag = useFloatingPanelOffset('futureox.sketch.floating.fade-panel')
  const active = editor.state.sketchFadeEdit
  const fade = node.sketchFade
  const supported = canUseSketchFade(node)
  const open = active?.id === node.id && !!fade && supported
  const close = () => {
    if (!commitPendingEdits(editor)) return
    editor.set({ sketchFadeEdit: undefined })
    trigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open || !trigger.current || !popup.current) return
    const element = popup.current, button = trigger.current
    const anchor = button.closest('.properties-workspace') ?? button
    const place = () => {
      // The body portal scales the popup visually around its top-left corner;
      // offset sizes are layout pixels and convert to visual once (#4725).
      const scale = bodyPortalScale()
      const width = element.offsetWidth * scale, height = element.offsetHeight * scale
      const left = anchor.getBoundingClientRect().left - width - 10 + panelDrag.offset.x
      const top = button.getBoundingClientRect().top - 12 + panelDrag.offset.y
      element.style.left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) + 'px'
      element.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + 'px'
    }
    place()
    if (!element.contains(document.activeElement)) element.focus({ preventScroll: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(element)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    const outside = (event: PointerEvent) => {
      // Panels over Popovers: the floating fade editor stays open while the
      // user selects or inspects another layer, until Close/Escape.
      const target = event.target
      if (uiMode === 'sketch') return
      if (target instanceof Element && !element.contains(target) && !button.contains(target) &&
          !target.closest('[data-sketch-fade-handles]') && commitPendingEdits(editor)) editor.set({ sketchFadeEdit: undefined })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing) return
      if (document.querySelector('[aria-modal="true"]') || menuOverlayOwnsEscape()) return
      event.preventDefault()
      event.stopPropagation()
      if (commitPendingEdits(editor)) {
        editor.set({ sketchFadeEdit: undefined })
        button.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, editor, panelDrag.offset.x, panelDrag.offset.y])
  const title = text('渐隐', 'Fade')
  if (!supported) {
    if (!fade && !readSketchNodeBinding(doc, node, 'sketchSourceFade')) return null
    return <section data-property-section="fade" aria-label={title}>
      <h3>{title}</h3>
      <p className="muted" role="note">{node.instance || node.instanceOrigin
        ? text('此实例继承组件源的渐隐。请在组件源编辑。', 'Edit the inherited Fade on the component source.')
        : text('导回 .sketch 会保留渐隐。此图层暂不支持渐隐编辑、预览和图像导出。',
          'Sketch files retain this Fade. Editing, preview and image exports cannot show Fade on this layer.')}</p>
    </section>
  }
  const addFade = () => {
    setSectionOpen(true)
    update((target, document) => {
      target.sketchFade = defaultSketchFade()
      if (document.schemaVersion < 38) document.schemaVersion = 38
    }, '添加渐隐')
    editor.set({ sketchFadeEdit: { id: node.id, stop: 0 } })
  }
  const removeFade = () => {
    if (editor.state.sketchFadeEdit?.id === node.id) editor.set({ sketchFadeEdit: undefined })
    update((target, document) => {
      delete target.sketchFade
      deleteSketchNodeBinding(document, target, 'sketchSourceFade')
    }, '移除渐隐')
  }
  const edit = (fn: (fade: SketchFade) => void) => update((target, document) => {
    if (target.sketchFade) {
      fn(target.sketchFade)
      if (document.schemaVersion < 38) document.schemaVersion = 38
    }
  }, '修改渐隐')
  const select = (stop: number) => editor.set({ sketchFadeEdit: { id:node.id, stop } })
  const button = (label: string, icon: React.ReactNode, click: () => void, disabled = false) =>
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={click}>{icon}</button>
  const header = (
    <h3 className="sketch-style-section-heading">
      <input
        type="checkbox"
        role="switch"
        className="sketch-style-check"
        aria-label={text('启用渐隐', 'Enable Fade')}
        checked={!!fade?.enabled}
        onChange={e => {
          const enabled = e.currentTarget.checked
          if (!fade) {
            if (enabled) addFade()
            return
          }
          edit(v => { v.enabled = enabled })
        }}
      />
      <button type="button" className="sketch-style-disclosure" aria-expanded={sectionOpen} onClick={() => setSectionOpen(v => !v)}>
        {sectionOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
        <span>{title}</span>
      </button>
      <span className="sketch-style-section-actions">
        {fade
          ? button(text('移除渐隐', 'Remove Fade'), <Minus size={15} />, removeFade)
          : button(text('添加渐隐', 'Add Fade'), <Plus size={15} />, addFade)}
      </span>
    </h3>
  )
  if (!fade) {
    return <section data-property-section="fade" aria-label={title}>
      {header}
      {sectionOpen && <p className="muted">{text('无渐隐', 'No fade')}</p>}
    </section>
  }
  const at = Math.min(active?.stop ?? 0, fade.stops.length - 1)
  const add = (position: number) => {
    const value = structuredClone(fade), index = insertFadeStop(value, position)
    if (index < 0) return
    if (value.stops.length !== fade.stops.length) edit(f => { f.stops = value.stops })
    select(index)
  }
  const remove = () => {
    if (fade.stops.length <= 2) return
    edit(v => { v.stops.splice(at, 1) })
    select(Math.min(at, fade.stops.length - 2))
  }
  const midpoint = Math.min(at, fade.stops.length - 2)
  const color = (a: number) => `rgba(89,91,255,${a})`
  const bar = 'linear-gradient(90deg,' + fade.stops.map(s => color(s.alpha) + ' ' + 100*s.position + '%').join(',') + ')'
  return <section data-property-section="fade" aria-label={title}>
    {header}
    {sectionOpen && <div className="sketch-fade-row">
      <button type="button" ref={trigger} aria-expanded={!!open} aria-label={text('编辑渐隐','Edit Fade')}
        onClick={() => open ? close() : select(0)}><i style={{background:bar}}/>{fade.radial ? text('径向渐隐','Radial Fade') : text('线性渐隐','Linear Fade')}</button>
    </div>}
    {open && createPortal(<div ref={popup} className="sketch-fade-popup" data-ui-mode={uiMode} role="dialog" tabIndex={-1} aria-label={title}
      onKeyDown={event => {
        if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing) return
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
        else if ((event.key === 'Backspace' || event.key === 'Delete') && event.target instanceof HTMLButtonElement && event.target.classList.contains('gradient-stop-thumb')) {
          event.preventDefault(); event.stopPropagation(); remove()
        }
      }}>
      <header {...panelDrag.dragHandleProps}><strong>{title}</strong>{button(text('关闭','Close'),<X size={13}/>,close)}</header>
      <div className="sketch-fade-mode" aria-label={text('渐隐类型','Fade type')} role="group">
        {[false,true].map(radial => <button type="button" key={String(radial)} aria-pressed={fade.radial === radial}
          onClick={() => fade.radial !== radial && edit(v => {
            v.radial = radial; v.from = [radial ? .5 : 0, .5]; v.to = [1, .5]; v.ellipse = radial ? 1 : 0
          })}>{radial ? text('径向','Radial') : text('线性','Linear')}</button>)}
      </div>
      <div className="sketch-fade-strip">
        {button(text('反转渐隐','Invert fade'), <ArrowLeftRight size={14}/>, () => {
          edit(v => { v.stops = v.stops.map(s => ({ ...s, position: 1 - s.position })).reverse() })
          select(fade.stops.length - 1 - at)
        })}
        <div className="sketch-fade-track" role="group" aria-label={text('渐隐色标','Fade stops')}
          style={{backgroundImage: bar + ',repeating-conic-gradient(#ddd 0 25%, white 0 50%)'}}
          onClick={e => {
            if (e.target !== e.currentTarget) return
            const rect = e.currentTarget.getBoundingClientRect()
            add((e.clientX - rect.left)/rect.width)
          }}>
          {fade.stops.map((s,i) => <button key={i} type="button" className="gradient-stop-thumb"
            aria-label={text('渐隐色标 ', 'Fade stop ') + (i+1)} aria-pressed={at === i}
            style={{left:s.position*100+'%',background:color(s.alpha)}}
            onClick={() => select(i)}
            onPointerDown={e => {
              if (e.button !== 0 || !commitPendingEdits(editor)) return
              select(i)
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={e => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
              const rect = e.currentTarget.parentElement!.getBoundingClientRect()
              const next = Math.min(fade.stops[i+1]?.position ?? 1, Math.max(fade.stops[i-1]?.position ?? 0, (e.clientX-rect.left)/rect.width))
              e.currentTarget.style.left = next*100+'%'
            }}
            onPointerUp={e => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
              const position = parseFloat(e.currentTarget.style.left) / 100
              if (Math.abs(position-s.position) > 1e-7) edit(v => { v.stops[i].position = position })
            }}
            onPointerCancel={e => { e.currentTarget.style.left = s.position*100+'%' }}/>
          )}
        </div>
        {button(text('旋转渐隐','Rotate fade'), <RotateCw size={14}/>, () => edit(v => {
          for (const key of ['from','to'] as const) v[key] = [1 - v[key][1], v[key][0]]
        }))}
      </div>
      <NumberField label={text('色标不透明度','Stop opacity')} caption="◐" sliderLabel={text('不透明度','Opacity')} sliderResetValue={100}
        unit="percent" min={0} max={100} value={100*fade.stops[at].alpha}
        onChange={value => edit(v => { v.stops[at].alpha = value/100 })}/>
      <details><summary>{text('位置','Position')}</summary>
        <div className="sketch-fade-strip">
          <NumberField label={text('色标位置','Stop position')} unit="percent" value={100*fade.stops[at].position}
            min={(fade.stops[at-1]?.position ?? 0)*100} max={(fade.stops[at+1]?.position ?? 1)*100}
            onChange={value => edit(v => { v.stops[at].position = value/100 })}/>
          {button(text('添加渐隐色标','Add Fade stop'), <Plus size={14}/>,
            () => add((fade.stops[midpoint].position + fade.stops[midpoint+1].position)/2), fade.stops.length >= 64)}
          {button(text('移除渐隐色标','Remove Fade stop'), <Trash2 size={14}/>, remove, fade.stops.length <= 2)}
        </div>
        <div className="field-grid">
          {(['from','to'] as const).flatMap(key => (['X','Y'] as const).map((axis,i) =>
            <NumberField key={key+axis} label={(key === 'from' ? text('起点','Start') : text('终点','End'))+' '+axis}
              unit="percent" min={-100000} max={100000} value={fade[key][i]*100}
              onChange={value => edit(v => { v[key][i] = value/100 })}/>))}
          {fade.radial && <NumberField label={text('轴比','Aspect ratio')} value={fade.ellipse || 1}
            min={.0001} max={10000} step={.1} onChange={value => edit(v => { v.ellipse = value })}/>}
        </div>
      </details>
    </div>, document.body)}
  </section>
}
