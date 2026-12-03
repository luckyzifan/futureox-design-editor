import { ArrowLeftRight, Plus, RotateCw, Trash2, X } from 'lucide-react'
import { useRef, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { insertFadeStop } from './sketch-fade-geometry'
import { commitPendingEdits } from './pending-edits'
import { NumberField } from './fields'
import type { DesignDocument, DesignNode, SketchFade } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { usePropertyText } from './property-interface-messages'

type Update = (edit: (node: DesignNode, doc: DesignDocument) => void, label?: string) => void

/** Component sources own the effect. Instances render their inherited
 * Fade after resolution but do not expose editable stops in Sketch. */
export function canUseSketchFade(n: DesignNode) {
  return (!n.mask || n.maskType === 'alpha' || n.maskType === 'shape') && !n.instance && !n.instanceOrigin && !n.spatial && !n.repeat && !n.vectorBrush &&
    n.width > 0 && n.height > 0 &&
    ['rectangle', 'ellipse', 'polygon', 'star', 'text', 'vector', 'group', 'frame', 'line'].includes(n.kind)
}

export const defaultSketchFade = (): SketchFade => ({
  enabled: true, radial: false, from: [0.5, 0], to: [0.5, 1], ellipse: 0,
  stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
})

export function SketchFadeSection({ editor, node, doc, update }: { editor: Editor; node: DesignNode; doc: DesignDocument; update: Update }) {
  const { locale } = usePropertyText()
  const text = (zh: string, en: string) => locale === 'en' ? en : zh
  const trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const active = editor.state.sketchFadeEdit
  const fade = node.sketchFade
  const open = active?.id === node.id && !!fade && canUseSketchFade(node)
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
      const left = anchor.getBoundingClientRect().left - element.offsetWidth - 10
      const top = button.getBoundingClientRect().top - 12
      element.style.left = Math.max(8, Math.min(left, window.innerWidth - element.offsetWidth - 8)) + 'px'
      element.style.top = Math.max(8, Math.min(top, window.innerHeight - element.offsetHeight - 8)) + 'px'
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(element)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && !element.contains(target) && !button.contains(target) &&
          !target.closest('[data-sketch-fade-handles]') && commitPendingEdits(editor)) editor.set({ sketchFadeEdit: undefined })
    }
    document.addEventListener('pointerdown', outside, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside, true)
    }
  }, [open, editor])
  if (!fade && !readSketchNodeBinding(doc, node, 'sketchSourceFade')) return null
  const title = text('淡化', 'Fade')
  if (!fade || !canUseSketchFade(node)) return <section aria-label={title}>
    <h3>{title}</h3>
    <p className="muted" role="note">{node.instance || node.instanceOrigin
      ? text('此实例继承组件源的淡化。请在组件源编辑。', 'Edit the inherited Fade on the component source.')
      : text('导回 .sketch 会保留淡化。此图层暂不支持淡化编辑、预览和图像导出。',
        'Sketch files retain this Fade. Editing, preview and image exports cannot show Fade on this layer.')}</p>
  </section>
  const edit = (fn: (fade: SketchFade) => void) => update(target => {
    if (target.sketchFade) fn(target.sketchFade)
  }, '修改淡化')
  const select = (stop: number) => editor.set({ sketchFadeEdit: { id:node.id, stop } })
  const at = Math.min(active?.stop ?? 0, fade.stops.length - 1)
  const button = (label: string, icon: React.ReactNode, click: () => void, disabled = false) =>
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={click}>{icon}</button>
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
    <div className="sketch-fade-row">
      <label className="sketch-canvas-switch"><input type="checkbox" checked={fade.enabled} aria-label={text('启用淡化','Enable Fade')}
        onChange={e => { const enabled = e.currentTarget.checked; edit(v => { v.enabled = enabled }) }} /></label>
      <button type="button" ref={trigger} aria-expanded={!!open} aria-label={text('编辑淡化','Edit Fade')}
        onClick={() => open ? close() : select(0)}><i style={{background:bar}}/>{title}</button>
      {button(text('移除淡化','Remove Fade'), <Trash2 size={14}/>, () => update((target, document) => {
        delete target.sketchFade
        deleteSketchNodeBinding(document, target, 'sketchSourceFade')
      }, '移除淡化'))}
    </div>
    {open && createPortal(<div ref={popup} className="sketch-fade-popup" role="region" aria-label={title}
      onKeyDown={event => {
        if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing) return
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
        else if ((event.key === 'Backspace' || event.key === 'Delete') && event.target instanceof HTMLButtonElement) {
          event.preventDefault(); event.stopPropagation(); remove()
        }
      }}>
      <header><strong>{title}</strong>{button(text('关闭','Close'),<X size={13}/>,close)}</header>
      <div className="sketch-fade-mode" aria-label={text('淡化类型','Fade type')} role="group">
        {[false,true].map(radial => <button type="button" key={String(radial)} aria-pressed={fade.radial === radial}
          onClick={() => fade.radial !== radial && edit(v => {
            v.radial = radial; v.from = [radial ? .5 : 0, .5]; v.to = [1, .5]; v.ellipse = radial ? 1 : 0
          })}>{radial ? text('径向','Radial') : text('线性','Linear')}</button>)}
      </div>
      <div className="sketch-fade-strip">
        {button(text('反转淡化','Invert fade'), <ArrowLeftRight size={14}/>, () => {
          edit(v => { v.stops = v.stops.map(s => ({ ...s, position: 1 - s.position })).reverse() })
          select(fade.stops.length - 1 - at)
        })}
        <div className="sketch-fade-track" role="group" aria-label={text('淡化色标','Fade stops')}
          style={{backgroundImage: bar + ',repeating-conic-gradient(#ddd 0 25%, white 0 50%)'}}
          onClick={e => {
            if (e.target !== e.currentTarget) return
            const rect = e.currentTarget.getBoundingClientRect()
            add((e.clientX - rect.left)/rect.width)
          }}>
          {fade.stops.map((s,i) => <button key={i} type="button" className="gradient-stop-thumb"
            aria-label={text('淡化色标 ', 'Fade stop ') + (i+1)} aria-pressed={at === i}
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
        {button(text('旋转淡化','Rotate fade'), <RotateCw size={14}/>, () => edit(v => {
          for (const key of ['from','to'] as const) v[key] = [1 - v[key][1], v[key][0]]
        }), fade.radial)}
      </div>
      <NumberField label={text('色标不透明度','Stop opacity')} caption="◐" sliderLabel={text('不透明度','Opacity')}
        unit="percent" min={0} max={100} value={100*fade.stops[at].alpha}
        onChange={value => edit(v => { v.stops[at].alpha = value/100 })}/>
      <details><summary>{text('位置','Position')}</summary>
        <div className="sketch-fade-strip">
          <NumberField label={text('色标位置','Stop position')} unit="percent" value={100*fade.stops[at].position}
            min={(fade.stops[at-1]?.position ?? 0)*100} max={(fade.stops[at+1]?.position ?? 1)*100}
            onChange={value => edit(v => { v.stops[at].position = value/100 })}/>
          {button(text('添加淡化色标','Add Fade stop'), <Plus size={14}/>,
            () => add((fade.stops[midpoint].position + fade.stops[midpoint+1].position)/2), fade.stops.length >= 64)}
          {button(text('移除淡化色标','Remove Fade stop'), <Trash2 size={14}/>, remove, fade.stops.length <= 2)}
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
