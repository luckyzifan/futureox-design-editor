import { ChevronDown, ChevronUp, Minus, Plus, AlignCenter, AlignLeft, AlignRight, AlignJustify } from 'lucide-react'
import type { ReactNode } from 'react'
import { ColorInput } from './ColorInput'
import { DraftInput } from './DraftInput'
import type { Editor } from './engine'
import { effect, paint, stroke, type DesignDocument, type Effect, type Paint, type Stroke } from './model'
import { changedColor, colorFields } from './sketch-assets'
import { type LayerStyle } from './sketch-layer-style'
import type { StyleCorners } from './design-system'
import type { CornerStyle } from './model'
import { editAssetStyles, sourceFace, type Typography } from './sketch-shared-style'
import './sketch-shared-style.css'

type Part = Paint | Stroke | Effect
export function SketchSharedStyleEditor({ doc, id, editor, en, disabled }: {
  doc: DesignDocument; id: string; editor?: Editor; en: boolean; disabled: boolean
}) {
  const t = (zh: string, english: string) => en ? english : zh
  const style = doc.designSystem!.styles[id]
  const update = (patch: (s: LayerStyle) => void) => {
    if (editor && !disabled) editAssetStyles(editor, doc, [id], patch)
  }
  const field = (name: string, value: number, min: number, max: number, write: (value: number) => void, percent = false) =>
    <label><span>{name}</span><DraftInput aria-label={name} editor={editor} inputMode="decimal"
      value={String(+value.toFixed(5)) + (percent ? '%' : '')} onFocus={e => e.target.select()}
      normalize={raw => percent ? raw.trim().replace(/%$/, '') + '%' : raw.trim()}
      validate={raw => {
        const value = percent ? raw.slice(0, -1) : raw
        return value !== '' && Number(value) >= min && Number(value) <= max
      }}
      onCommit={raw => write(Number(percent ? raw.slice(0, -1) : raw))} /></label>
  const opacity = (value: number, change: (n: number) => void) =>
    field(t('不透明度', 'Opacity'), 100 * value, 0, 100, n => change(n / 100), true)
  const color = (name: string, value: string, write: (s: string) => void) =>
    <ColorInput label={name} value={value} editableHex onChange={write} />

  if (style.kind === 'text') {
    const attr = style.value as Typography, size = attr.fontSize ?? 16
    const height = attr.lineHeightPixels ?? size * (attr.lineHeight ?? 1.35)
    const automatic = attr.lineHeightAuto ?? (attr.lineHeightPixels == null && (attr.lineHeight ?? 1.35) === 1.35)
    const patch = (edit: Partial<Typography>) => update(s => Object.assign(s.value as Typography, edit))
    const setHeight = (px: number) => update(s => {
      const value = s.value as Typography
      value.lineHeightAuto = !px
      value.lineHeight = px ? Math.max(.1, Math.min(10, px / size)) : 1.35
      if (px) value.lineHeightPixels = px
      else delete value.lineHeightPixels
    })
    const auto = t('自动', 'Auto'), ink = attr.color ?? '#000000', space = doc.colorManagement?.documentSpace ?? 'srgb'
    const format = colorFields(ink, space)
    return <fieldset disabled={disabled} className="asset-style">
      <h3>{t('字符', 'Text')}</h3>
      <span className="asset-face">{doc.fonts?.[attr.fontId ?? '']?.family ?? sourceFace(doc, id) ??
        t('默认字体', 'Default font')}</span>
      <div className="asset-style-pair">
        {field(t('字号', 'Font size'), size, 1, 4096, fontSize => patch({ fontSize }))}
        {field(t('字重', 'Weight'), attr.weight ?? 400, 1, 1000, weight => patch({ weight }))}
        {field(t('字距', 'Tracking'), attr.letterSpacing ?? 0, -1000, 1000, letterSpacing => patch({ letterSpacing }))}
        <label><span>{t('行距', 'Line height')}</span>
          <DraftInput editor={editor} aria-label={t('行距', 'Line height')} onFocus={e => e.target.select()}
            value={automatic ? auto : String(+height.toFixed(5))}
            validate={raw => raw === auto || Number(raw) === 0 || Number(raw) >= .1 && Number(raw) <= 40960}
            onCommit={raw => setHeight(raw === auto ? 0 : Number(raw))} />
        </label>
        {field(t('段距', 'Paragraph spacing'), attr.paragraphSpacing ?? 0, 0, 10000, paragraphSpacing => patch({ paragraphSpacing }))}
        {field(t('缩进', 'Indent'), attr.paragraphIndent ?? 0, -10000, 10000, paragraphIndent => patch({ paragraphIndent }))}
      </div>
      <div className="asset-style-align" role="radiogroup" aria-label={t('对齐', 'Alignment')}>
        {([['start', AlignLeft, '左对齐', 'Left'], ['center', AlignCenter, '居中', 'Center'],
          ['end', AlignRight, '右对齐', 'Right'], ['justify', AlignJustify, '两端对齐', 'Justify']] as const)
          .map(([align, Icon, zh, english]) => <button type="button" role="radio" aria-label={t(zh, english)}
            title={t(zh, english)} key={align} aria-checked={(attr.align ?? 'start') === align}
            onClick={() => patch({ align })}><Icon size={15} /></button>)}
      </div>
      {color(t('文字颜色', 'Text color'), ink, next => patch({ color: changedColor(ink, space, 3, next) ?? next }))}
      {format && opacity(format.alpha, value => {
        const next = changedColor(ink, space, 4, String(value * 100))
        if (next) patch({ color: next })
      })}
    </fieldset>
  }

  const action = (icon: ReactNode, title: string, use: () => void, inactive = false) =>
    <button aria-label={title} title={title} type="button" disabled={inactive} onClick={use}>{icon}</button>
  const stack = <T extends Part,>(name: string, get: (s: LayerStyle) => T[], add: () => T,
    render: (value: T, set: (change: (part: T) => void) => void) => ReactNode) => {
    const list = get(style)
    const patch = (edit: (all: T[]) => void) => update(draft => {
      if (draft.kind === 'paint') { draft.strokes ??= []; draft.effects ??= [] }
      edit(get(draft))
    })
    return <section aria-label={name}>
      <header><strong>{name}</strong>{action(<Plus size={14}/>, t('添加', 'Add ') + name, () => patch(v => v.push(add())), list.length >= 16)}</header>
      {list.map((item, i) => {
        const set = (change: (part: T) => void) => patch(v => change(v[i]))
        const move = (step: number) => patch(v => { v.splice(i + step, 0, v.splice(i, 1)[0]) })
        return <div className="asset-style-part" key={item.id}>
          <header>
            <input type="checkbox" aria-label={t('显示', 'Show ') + name} checked={item.visible}
              onChange={e => { const visible = e.target.checked; set(p => { p.visible = visible }) }} />
            {action(<ChevronUp size={14}/>, t('上移', 'Move up'), () => move(-1), !i)}
            {action(<ChevronDown size={14}/>, t('下移', 'Move down'), () => move(1), i + 1 === list.length)}
            {action(<Minus size={14}/>, t('移除', 'Remove ') + name, () => patch(v => v.splice(i, 1)))}
          </header>
          {render(item, set)}
        </div>
      })}
    </section>
  }
  const paintControls = (p: Paint, set: (change: (item: Paint) => void) => void, name: string) => <>
    {p.kind === 'solid' ? color(name, p.color, value => set(item => { item.color = value })) :
      p.kind === 'image' || p.kind === 'mesh' ? <span>{p.kind === 'image' ? t('图像', 'Image') : t('网格渐变', 'Mesh')}</span> :
      p.stops.map((stop, i) => <div key={i}>
        {color(t('色标 ', 'Color stop ') + (i + 1), stop.color, value => set(item => { item.stops[i].color = value }))}
        {field(t('位置', 'Offset'), stop.offset * 100, (p.stops[i - 1]?.offset ?? 0) * 100,
          (p.stops[i + 1]?.offset ?? 1) * 100, value => set(item => { item.stops[i].offset = value / 100 }), true)}
      </div>)}
    {opacity(p.opacity, value => set(item => { item.opacity = value }))}
  </>
  return <fieldset disabled={disabled} className="asset-style">
    <h3>{t('样式', 'Style')}</h3>
    {style.kind === 'paint' && <>
      {stack(t('填充', 'Fill'), s => s.value as Paint[], () => paint('#d8d8d8'),
        (p, set) => paintControls(p, set, t('填充颜色', 'Fill color')))}
      {stack(t('边框', 'Border'), s => s.strokes ?? [], () => stroke(), (s, set) => <>
        {paintControls(s.paint, change => set(item => change(item.paint)), t('边框颜色', 'Border color'))}
        {field(t('宽度', 'Width'), s.width, 0, 10000, value => set(item => { item.width = value; delete item.sideWeights }))}
        <select value={s.align} aria-label={t('边框位置', 'Border position')} onChange={e => {
          const align = e.target.value as Stroke['align']; set(item => { item.align = align })
        }}>
          <option value="inside">{t('内部', 'Inside')}</option>
          <option value="center">{t('居中', 'Center')}</option>
          <option value="outside">{t('外部', 'Outside')}</option>
        </select>
      </>)}
      {(() => {
        const stored = style.corners
        const radii = stored?.radii ?? [0, 0, 0, 0]
        const shape = stored?.cornerStyle ?? ((stored?.smoothing ?? 0) > 0 ? 'smooth' : 'rounded')
        const write = (edit: (corners: StyleCorners) => void) => update(draft => {
          edit(draft.corners ??= { radii: [0, 0, 0, 0] })
        })
        return <section className="asset-style-corners" aria-label={t('角', 'Corners')}>
          <header><strong>{t('角', 'Corners')}</strong></header>
          <label className="asset-style-include">
            <input type="checkbox" aria-label={t('在样式中包含角', 'Include corners in style')}
              checked={!style.skipCorners} onChange={event => {
                const include = event.target.checked
                update(draft => { if (include) delete draft.skipCorners; else draft.skipCorners = true })
              }} />
            <span>{t('在样式中包含角', 'Include corners in style')}</span>
          </label>
          <select aria-label={t('圆角样式', 'Corner style')} value={shape} onChange={event => {
            const next = event.target.value as 'rounded' | 'smooth' | CornerStyle
            write(corners => {
              if (next === 'rounded' || next === 'smooth') delete corners.cornerStyle
              else corners.cornerStyle = next
              corners.smoothing = next === 'smooth' ? corners.smoothing || 0.6 : 0
              if (next !== 'smooth') delete corners.autoCorners
            })
          }}>
            <option value="rounded">{t('圆角', 'Rounded')}</option>
            <option value="smooth">{t('平滑', 'Smooth')}</option>
            <option value="angled">{t('成角度的', 'Angled')}</option>
            <option value="inside-square">{t('内直角', 'Inside Square')}</option>
            <option value="inside-arc">{t('内弧', 'Inside Arc')}</option>
          </select>
          <div className="asset-style-pair">
            {([[0, '左上', 'Top left'], [1, '右上', 'Top right'], [3, '左下', 'Bottom left'], [2, '右下', 'Bottom right']] as const)
              .map(([index, zh, english]) => <div key={index}>{field(t(zh, english), radii[index], 0, 1e7, value => write(corners => { corners.radii[index] = value }))}</div>)}
          </div>
          {shape === 'smooth' && field(t('光滑度', 'Smoothness'), (stored?.smoothing ?? 0.6) * 100, 0, 100, value => write(corners => {
            corners.smoothing = value / 100
            delete corners.cornerStyle
          }), true)}
        </section>
      })()}
    </>}
    {stack(t('效果', 'Effect'), s => s.kind === 'effect' ? s.value as Effect[] : s.effects ?? [],
      () => effect('shadow'), (item, set) => {
        const kinds = { shadow: t('阴影', 'Shadow'), 'inner-shadow': t('内阴影', 'Inner shadow'),
          'gaussian-blur': t('图层模糊', 'Layer blur'), 'background-blur': t('背景模糊', 'Background blur') }
        const shadow = item.kind === 'shadow' || item.kind === 'inner-shadow'
        return <>
          <select value={item.kind} aria-label={t('效果类型', 'Effect type')} onChange={e => {
            const kind = e.target.value as Effect['kind']
            set(current => Object.assign(current, effect(kind), { id: current.id, visible: current.visible }))
          }} disabled={!(item.kind in kinds)}>
            {!(item.kind in kinds) && <option value={item.kind}>{item.kind}</option>}
            {Object.entries(kinds).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
          </select>
          {shadow && color(t('阴影颜色', 'Shadow color'), item.color, v => set(e => { e.color = v }))}
          <div className="asset-style-pair">
            {shadow && (['x','y'] as const).map(k => <div key={k}>{field(k.toUpperCase(), item[k], -10000, 10000, v => set(e => { e[k] = v }))}</div>)}
            {(shadow || item.kind.endsWith('blur')) && field(t('半径', 'Radius'), item.radius, 0, 1000, v => set(e => { e.radius = v }))}
            {shadow && field(t('扩展', 'Spread'), item.spread, -10000, 10000, v => set(e => { e.spread = v }))}
          </div>
          {shadow && opacity(item.opacity, v => set(e => { e.opacity = v }))}
        </>
      })}
  </fieldset>
}
