import { ArrowLeftRight, Plus, RotateCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { NumberField } from './fields'
import type { DesignDocument, DesignNode, SketchFade } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { usePropertyText } from './property-interface-messages'

type Update = (edit: (node: DesignNode, doc: DesignDocument) => void, label?: string) => void

/** Inspector availability mirrors the bounded Rust mask projection. */
export function canUseSketchFade(n: DesignNode) {
  return !n.mask && !n.booleanOperation && !n.component && !n.instance && !n.spatial &&
    !n.repeat && !n.vectorBrush && n.blend === 'normal' && !n.effects.some(e => e.visible) &&
    !n.strokes.some(s => s.visible && s.paint.visible && s.align !== 'inside') &&
    (n.kind === 'frame' && n.clip || !n.children.length && ['rectangle', 'ellipse', 'polygon', 'star'].includes(n.kind))
}

export const defaultSketchFade = (): SketchFade => ({
  enabled: true, radial: false, from: [0.5, 0], to: [0.5, 1], ellipse: 0,
  stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
})

export function SketchFadeSection({ node, doc, update }: { node: DesignNode; doc: DesignDocument; update: Update }) {
  const { locale } = usePropertyText()
  const text = (zh: string, en: string) => locale === 'en' ? en : zh
  const [selected, select] = useState(0)
  const fade = node.sketchFade
  if (!fade && !readSketchNodeBinding(doc, node, 'sketchSourceFade')) return null
  const title = text('淡化', 'Fade')
  if (!fade || !canUseSketchFade(node)) return <section aria-label={title}>
    <h3>{title}</h3>
    <p className="muted" role="note">{text(
      'Sketch 文件会保留淡化效果。此图层暂不支持淡化编辑、预览和图像导出。',
      'Sketch files retain this Fade. Editing, preview and image exports cannot show Fade on this layer.')}</p>
  </section>
  const edit = (fn: (fade: SketchFade) => void) => update(target => {
    if (target.sketchFade) fn(target.sketchFade)
  }, '修改淡化')
  const at = Math.min(selected, fade.stops.length - 1)
  const button = (label: string, icon: React.ReactNode, click: () => void, disabled = false) =>
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={click}>{icon}</button>
  const add = () => {
    const before = Math.min(at, fade.stops.length - 2)
    edit(value => {
      const left = value.stops[before], right = value.stops[before + 1]
      value.stops.splice(before + 1, 0, {
        position: (left.position + right.position) / 2,
        alpha: (left.alpha + right.alpha) / 2,
      })
    })
    select(before + 1)
  }
  return <section data-property-section="fade" aria-label={title}>
    <h3>
      <label><input type="checkbox" checked={fade.enabled} aria-label={text('启用淡化','Enable Fade')}
        onChange={e => { const enabled = e.currentTarget.checked; edit(v => { v.enabled = enabled }) }} /> {title}</label>
      <span className="inspector-heading-actions">
        {button(text('反转淡化', 'Invert fade'), <ArrowLeftRight size={14}/>, () => {
          edit(v => { v.stops = v.stops.map(s => ({ ...s, position: 1 - s.position })).reverse() })
          select(fade.stops.length - 1 - at)
        })}
        {!fade.radial && button(text('旋转淡化', 'Rotate fade'), <RotateCw size={14}/>, () => edit(v => {
          for (const key of ['from', 'to'] as const) v[key] = [1 - v[key][1], v[key][0]]
        }))}
        {button(text('移除淡化','Remove Fade'), <Trash2 size={14}/>, () => update((target, document) => {
          delete target.sketchFade
          deleteSketchNodeBinding(document, target, 'sketchSourceFade')
        }, '移除淡化'))}
      </span>
    </h3>
    <select value={fade.radial ? 'radial' : 'linear'} aria-label={text('淡化类型','Fade type')}
      onChange={e => {
        const radial = e.currentTarget.value === 'radial'
        edit(v => { v.radial = radial; v.from = [radial ? .5 : 0, .5]; v.to = [1, .5]; v.ellipse = radial ? 1 : 0 })
      }}>
      <option value="linear">{text('线性','Linear')}</option>
      <option value="radial">{text('径向','Radial')}</option>
    </select>
    <div className="gradient-preview gradient-stop-bar" role="group" aria-label={text('淡化色标','Fade stops')}
      style={{background: `linear-gradient(90deg,${fade.stops.map(s => `rgba(0,0,0,${s.alpha}) ${100*s.position}%`).join(',')})`}}>
      {fade.stops.map((s,i) => <button key={i} type="button" className="gradient-stop-thumb"
        aria-label={text('淡化色标 ', 'Fade stop ') + (i+1)} aria-pressed={at === i}
        style={{left:`${s.position*100}%`,background:`rgba(0,0,0,${s.alpha})`}} onClick={() => select(i)} />)}
    </div>
    <div className="field-grid">
      <NumberField label={text('色标位置', 'Stop position')} unit="percent" value={100*fade.stops[at].position}
        min={(fade.stops[at-1]?.position ?? 0)*100} max={(fade.stops[at+1]?.position ?? 1)*100}
        onChange={value => edit(v => { v.stops[at].position = value/100 })}/>
      <NumberField label={text('色标不透明度','Stop opacity')} unit="percent" min={0} max={100}
        value={100*fade.stops[at].alpha} onChange={value => edit(v => { v.stops[at].alpha = value/100 })}/>
      {button(text('添加淡化色标','Add Fade stop'), <Plus size={14}/>, add, fade.stops.length >= 64)}
      {button(text('移除淡化色标','Remove Fade stop'), <Trash2 size={14}/>, () =>
        edit(v => { v.stops.splice(at,1) }), fade.stops.length <= 2)}
    </div>
    <details><summary>{text('位置','Position')}</summary><div className="field-grid">
      {(['from','to'] as const).flatMap(key => (['X','Y'] as const).map((axis,i) =>
        <NumberField key={key+axis} label={(key === 'from' ? text('起点','Start') : text('终点','End'))+' '+axis}
          unit="percent" min={-100000} max={100000} value={fade[key][i]*100}
          onChange={value => edit(v => { v[key][i] = value/100 })}/>))}
      {fade.radial && <NumberField label={text('轴比','Aspect ratio')} value={fade.ellipse || 1}
        min={.0001} max={10000} step={.1} onChange={value => edit(v => { v.ellipse = value })}/>}
    </div></details>
  </section>
}
