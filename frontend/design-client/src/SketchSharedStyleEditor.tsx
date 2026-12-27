import { SketchSelect } from './SketchSelect'
import { ChevronDown, ChevronUp, Minus, Plus, AlignCenter, AlignLeft, AlignRight, AlignJustify } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { ImportOwner, importStep } from './import-ownership'
import { isBundledCjkTypeface, isBundledTypeface, loadBundledCjkTypeface, loadBundledTypeface } from './bundled-import-fonts'
import { withFontResource } from './font-management'
import { commitPendingEdits } from './pending-edits'
import { SketchCornerControls } from './SketchCornerControls'
import { SketchBorderControls, setSketchBorderWidth } from './SketchBorderControls'
import { cloneValue } from './draft'
import { applySharedCorners, captureSharedCorners, defaultSharedCorners } from './sketch-shared-corners'
import { defaultSketchFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { createGlassEffect, glassDepthForDisplay, glassDepthForModel, sketchDepthMax } from './glass-effect-helpers'
import { ColorInput } from './ColorInput'
import { FontFaceOptions } from './FontFaceOptions'
import { DraftInput } from './DraftInput'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { blendModes, effect, node, paint, stroke, type Blend, type DesignDocument, type DesignNode, type Effect, type Paint, type SketchFade, type Stroke } from './model'
import { blendModeLabel } from './property-interface-messages'
import { changedColor, colorFields } from './sketch-assets'
import { type LayerStyle } from './sketch-layer-style'
import { DEFAULT_SHARED_STYLE_CONTEXT, readSharedStyleContext, writeSharedStyleContext, type SharedStyleContext } from './sketch-shared-context'
import { editAssetStyles, sourceFace, type Typography } from './sketch-shared-style'
import { gradientInterpolationMode, gradientInterpolationValue, type GradientInterpolationMode } from './gradient-paint-editing'
import { rememberGradientInterpolation } from './gradient-presets'
import './sketch-shared-style.css'

type Part = Paint | Stroke | Effect
type EditableEffectKind = 'shadow' | 'inner-shadow' | 'gaussian-blur' | 'motion-blur' | 'zoom-blur' | 'background-blur' | 'glass'

function makeSharedEffect(kind: EditableEffectKind, id?: string, visible = true): Effect {
  const created = kind === 'glass' ? createGlassEffect('sketch') : effect(kind)
  if (id) created.id = id
  created.visible = visible
  if (kind === 'gaussian-blur' || kind === 'motion-blur' || kind === 'background-blur') created.radius = 10
  if (kind === 'background-blur') created.sketchBackdrop = true
  if (kind === 'shadow') {
    created.shadowKnockout = true
    created.sketchShadowOffset = true
  }
  if (kind === 'motion-blur') created.motionAngle = 0
  if (kind === 'zoom-blur') {
    created.radius = 0
    created.zoomBlur = { amount: 10, center: [0.5, 0.5] }
  }
  return created
}

function sharedStrokeHost(value: Stroke): DesignNode {
  const host = node('frame', 0, 0, 80, 80)
  host.id = value.id ? `shared-border-${value.id}` : 'shared-border'
  host.strokes = [value]
  return host
}

function replaceSharedEffectKind(current: Effect, nextKind: EditableEffectKind) {
  const fresh = makeSharedEffect(nextKind, current.id, current.visible)
  for (const key of Object.keys(current)) delete (current as Record<string, unknown>)[key]
  Object.assign(current, fresh)
}

export function SketchSharedStyleEditor({ doc, id, editor, en, disabled }: {
  doc: DesignDocument; id: string; editor?: Editor; en: boolean; disabled: boolean
}) {
  const t = (zh: string, english: string) => en ? english : zh
  const style = doc.designSystem!.styles[id]
  const readOnly = useEditorReadOnly(editor)
  const effectiveDisabled = disabled || readOnly
  const [fontImports] = useState(() => new ImportOwner())
  useEffect(() => { fontImports.activate(); return () => fontImports.dispose() }, [fontImports, editor, id])
  useEffect(() => { if (effectiveDisabled) fontImports.invalidate() }, [effectiveDisabled, fontImports])
  const update = (patch: (s: LayerStyle, draft: DesignDocument) => void) => {
    if (!editor || effectiveDisabled || editor.readOnly || editor.state.busy || editor.interactionActive) return
    editAssetStyles(editor, doc, [id], (s, draft) => patch(s, draft))
  }
  const field = (name: string, value: number, min: number, max: number, write: (value: number) => void, percent = false, className?: string) =>
    <label className={className}><span>{name}</span><DraftInput aria-label={name} editor={editor} inputMode="decimal"
      value={String(+value.toFixed(5)) + (percent ? '%' : '')} onFocus={e => e.target.select()}
      normalize={raw => percent ? raw.trim().replace(/%$/, '').trim() + '%' : raw.trim()}
      validate={raw => {
        const trimmed = (percent ? raw.trim().replace(/%$/, '') : raw).trim()
        if (trimmed === '') return false
        const parsed = Number(trimmed)
        return Number.isFinite(parsed) && parsed >= min && parsed <= max
      }}
      onCommit={raw => {
        const trimmed = (percent ? raw.trim().replace(/%$/, '') : raw).trim()
        if (trimmed === '') return
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed) && parsed >= min && parsed <= max) write(parsed)
      }} /></label>
  const opacity = (value: number, change: (n: number) => void) =>
    field(t('不透明度', 'Opacity'), 100 * value, 0, 100, n => change(n / 100), true)
  const color = (name: string, value: string, write: (s: string) => void) =>
    <ColorInput label={name} value={value} editableHex disabled={effectiveDisabled} editor={editor} onChange={write} />

  if (style.kind === 'text') {
    const attr = style.value as Typography, size = attr.fontSize ?? 16
    const height = attr.lineHeightPixels ?? size * (attr.lineHeight ?? 1.35)
    const automatic = attr.lineHeightAuto ?? (attr.lineHeightPixels == null && (attr.lineHeight ?? 1.35) === 1.35)
    const patch = (edit: Partial<Typography>) => update(s => Object.assign(s.value as Typography, edit))
    const selectFont = async (fontId: string) => {
      fontImports.invalidate()
      if (!editor || effectiveDisabled || editor.readOnly || editor.state.busy || editor.interactionActive) return
      if ((!isBundledTypeface(fontId) && !isBundledCjkTypeface(fontId)) || Object.hasOwn(doc.fonts ?? {}, fontId)) {
        patch({ fontId })
        return
      }
      if (editor.authoredDocument !== doc || !commitPendingEdits(editor)) return
      const snapshot = editor.authoredDocument
      const request = fontImports.begin(editor)
      try {
        const resource = await importStep(request, () => isBundledCjkTypeface(fontId)
          ? loadBundledCjkTypeface(fontId, request.signal) : loadBundledTypeface(fontId, request.signal))
        if (editor.authoredDocument !== snapshot) return
        editAssetStyles(editor, snapshot, [id], (s, draft) => {
          draft.fonts = withFontResource(draft.fonts, fontId, resource)
          Object.assign(s.value as Typography, { fontId })
        })
      } catch (error) {
        if (request.isCurrent()) editor.notify(String(error), { key: 'operationFailedCanvasRetained', error: String(error) })
      } finally { request.finish() }
    }
    const setHeight = (px: number) => update(s => {
      const value = s.value as Typography
      const currentSize = value.fontSize ?? 16
      value.lineHeightAuto = !px
      value.lineHeight = px ? Math.max(.1, Math.min(10, px / currentSize)) : 1.35
      if (px) value.lineHeightPixels = px
      else delete value.lineHeightPixels
    })
    const auto = t('自动', 'Auto'), ink = attr.color ?? '#000000', space = doc.colorManagement?.documentSpace ?? 'srgb'
    const format = colorFields(ink, space)
    return <fieldset disabled={effectiveDisabled} className="asset-style">
      <h3>{t('字符', 'Text')}</h3>
      <label className="asset-face">
        <span>{t('字体', 'Font')}</span>
        <SketchSelect
          aria-label={t('字体', 'Font')}
          value={attr.fontId ?? 'default'}
          onChange={event => void selectFont(event.currentTarget.value)}
        >
          {attr.fontId && attr.fontId !== 'default' && !isBundledTypeface(attr.fontId) && !doc.fonts?.[attr.fontId] && (
            <option value={attr.fontId}>{sourceFace(doc, id) ?? attr.fontId}</option>
          )}
          <FontFaceOptions fonts={doc.fonts} />
        </SketchSelect>
      </label>
      <div className="asset-style-pair">
        {field(t('字号', 'Font size'), size, 1, 4096, fontSize => update(s => {
          const value = s.value as Typography
          value.fontSize = fontSize
          if (!value.lineHeightAuto && typeof value.lineHeightPixels === 'number' && Number.isFinite(value.lineHeightPixels) && value.lineHeightPixels > 0) {
            value.lineHeight = Math.max(.1, Math.min(10, value.lineHeightPixels / fontSize))
          }
        }))}
        {field(t('字重', 'Weight'), attr.weight ?? 400, 1, 1000, weight => patch({ weight }))}
        {field(t('字距', 'Tracking'), attr.letterSpacing ?? 0, -1000, 1000, letterSpacing => patch({ letterSpacing }))}
        <label><span>{t('行距', 'Line height')}</span>
          <DraftInput editor={editor} aria-label={t('行距', 'Line height')} onFocus={e => e.target.select()}
            value={automatic ? auto : String(+height.toFixed(5))}
            normalize={raw => raw.trim()}
            validate={raw => {
              const trimmed = raw.trim()
              if (trimmed === auto) return true
              if (trimmed === '') return false
              const parsed = Number(trimmed)
              return Number.isFinite(parsed) && (parsed === 0 || (parsed >= .1 && parsed <= 40960))
            }}
            onCommit={raw => {
              const trimmed = raw.trim()
              if (trimmed === auto) { setHeight(0); return }
              if (trimmed === '') return
              const parsed = Number(trimmed)
              if (Number.isFinite(parsed) && (parsed === 0 || (parsed >= .1 && parsed <= 40960))) setHeight(parsed)
            }} />
        </label>
        {field(t('段距', 'Paragraph spacing'), attr.paragraphSpacing ?? 0, 0, 10000, paragraphSpacing => patch({ paragraphSpacing }), false, 'asset-style-wide')}
        {field(t('缩进', 'Indent'), attr.paragraphIndent ?? 0, -10000, 10000, paragraphIndent => patch({ paragraphIndent }), false, 'asset-style-wide')}
      </div>
      <label className="shared-corner-switch">
        <input type="checkbox" checked={attr.includeColor !== false} onChange={e => {
          const include = e.currentTarget.checked
          update(s => {
            const val = s.value as Typography
            if (include) delete val.includeColor
            else val.includeColor = false
          })
        }} />
        {t('在样式中包含颜色', 'Include Color in Style')}
      </label>
      <label className="shared-corner-switch">
        <input type="checkbox" checked={attr.includeAlignment !== false} onChange={e => {
          const include = e.currentTarget.checked
          update(s => {
            const val = s.value as Typography
            if (include) delete val.includeAlignment
            else val.includeAlignment = false
          })
        }} />
        {t('在样式中包含对齐', 'Include Alignment in Style')}
      </label>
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

  const cornerLayer = () => {
    // Shared profiles have four numeric radii, but just one corner type.
    const layer = node('frame', 0, 0, 80, 80)
    applySharedCorners(layer, style.sketchCorners)
    return layer
  }
  const rawCorners = (doc.designSystem?.sketchContainers?.sharedStyleFidelity as
    Record<string, { nativeCornerSettings?: { corners?: unknown } }> | undefined)?.[id]?.nativeCornerSettings
  const retained = !style.sketchCorners && rawCorners?.corners !== undefined
  const sharedFade = style.kind === 'paint' ? readSharedStyleFade(doc, id) : undefined
  const sharedContext = style.kind === 'paint'
    ? readSharedStyleContext(doc, id) ?? DEFAULT_SHARED_STYLE_CONTEXT
    : undefined
  const updateContext = (fn: (ctx: SharedStyleContext) => SharedStyleContext) => {
    update((_s, draft) => {
      const current = readSharedStyleContext(draft, id) ?? DEFAULT_SHARED_STYLE_CONTEXT
      writeSharedStyleContext(draft, id, fn(cloneValue(current)))
    })
  }
  const updateFade = (fn: (fade: SketchFade | undefined) => SketchFade | undefined) => {
    update((_s, draft) => {
      const current = readSharedStyleFade(draft, id)
      const next = fn(current ? cloneValue(current) : undefined)
      writeSharedStyleFade(draft, id, next)
    })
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
      p.kind === 'image' || p.kind === 'mesh' ? <span>{p.kind === 'image' ? t('图像', 'Image') : t('网格渐变', 'Mesh')}</span> : <>
      {['linear', 'radial', 'angular', 'diamond'].includes(p.kind) && <label>
        <span>{t('插值方法', 'Interpolation')}</span>
        <SketchSelect aria-label={t('渐变插值', 'Gradient interpolation')} value={gradientInterpolationMode(p)} onChange={e => {
          const mode = e.currentTarget.value as GradientInterpolationMode
          rememberGradientInterpolation(mode)
          set(item => {
            const next = gradientInterpolationValue(item.stops, mode, true)
            if (next) item.colorInterpolation = next
            else delete item.colorInterpolation
          })
        }}>
          <option value="classic">{t('经典', 'Classic')}</option>
          <option value="oklab">{t('感知', 'Perceptual')}</option>
          <option value="oklch">{t('鲜艳', 'Vibrant')}</option>
        </SketchSelect>
      </label>}
      {p.stops.map((stop, i) => <div key={i}>
        {color(t('色标 ', 'Color stop ') + (i + 1), stop.color, value => set(item => { item.stops[i].color = value }))}
        {field(t('位置', 'Offset'), stop.offset * 100, (p.stops[i - 1]?.offset ?? 0) * 100,
          (p.stops[i + 1]?.offset ?? 1) * 100, value => set(item => { item.stops[i].offset = value / 100 }), true)}
      </div>)}
    </>}
    {opacity(p.opacity, value => set(item => { item.opacity = value }))}
  </>
  const contextBlends: readonly Blend[] = [
    'normal', 'darken', 'multiply', 'color-burn', 'lighten', 'screen', 'color-dodge',
    'overlay', 'soft-light', 'hard-light', 'difference', 'exclusion', 'hue', 'saturation',
    'color', 'luminosity', 'plus-darker', 'plus-lighter',
  ]
  const activeContextBlend = sharedContext?.blend ?? 'normal'
  const blendChoices = contextBlends.includes(activeContextBlend)
    ? contextBlends
    : [...contextBlends, activeContextBlend]
  const labelLocale = en ? 'en' : 'zh-CN'
  return <fieldset disabled={effectiveDisabled} className="asset-style">
    <h3>{t('样式', 'Style')}</h3>
    {style.kind === 'paint' && <>
      {sharedContext && <section aria-label={t('图层不透明度与混合模式', 'Opacity and blend mode')} data-shared-style-section="context">
        {opacity(sharedContext.opacity, value => updateContext(ctx => ({ ...ctx, opacity: value })))}
        <label>
          <span>{t('混合模式', 'Blend mode')}</span>
          <SketchSelect
            aria-label={t('混合模式', 'Blend mode')}
            value={activeContextBlend}
            onChange={e => {
              const next = e.currentTarget.value as Blend
              if (blendModes.includes(next)) updateContext(ctx => ({ ...ctx, blend: next }))
            }}
          >
            {blendChoices.map(mode => (
              <option key={mode} value={mode}>{blendModeLabel(mode, labelLocale)}</option>
            ))}
          </SketchSelect>
        </label>
      </section>}
      <label className="shared-corner-switch">
        <input type="checkbox" disabled={retained} checked={style.sketchCorners?.enabled ?? false} onChange={e => {
          const enabled = e.target.checked
          update(s => { (s.sketchCorners ??= defaultSharedCorners()).enabled = enabled })
        }} />
        {t('在样式中包含角', 'Include corners in style')}
      </label>
      {retained && <small>{t('保留了无法编辑的角设置', 'Unrecognized corner settings are preserved')}</small>}
      {style.sketchCorners?.enabled && <SketchCornerControls node={cornerLayer()} unitScale={1} update={edit => {
        const layer = cornerLayer()
        edit(layer)
        update(s => { s.sketchCorners = captureSharedCorners(layer, s.sketchCorners) })
      }} />}
      {stack(t('填充', 'Fill'), s => s.value as Paint[], () => paint('#d8d8d8'),
        (p, set) => paintControls(p, set, t('填充颜色', 'Fill color')))}
      {stack(t('边框', 'Border'), s => s.strokes ?? [], () => stroke(), (s, set) => {
        const editStroke = (change: (stroke: Stroke) => void) => set(change)
        const editHost = (change: (host: DesignNode) => void) => editStroke(item => {
          const host = sharedStrokeHost(item)
          change(host)
          const next = host.strokes[0]
          if (!next) return
          item.width = next.width
          if (next.sideWeights === undefined) delete item.sideWeights
          else item.sideWeights = next.sideWeights
          if (next.strokeSide === undefined) delete item.strokeSide
          else item.strokeSide = next.strokeSide
        })
        return <>
          {paintControls(s.paint, change => set(item => change(item.paint)), t('边框颜色', 'Border color'))}
          <SketchBorderControls key={s.id} nodes={[sharedStrokeHost(s)]} index={0}
            update={change => editHost(change)} scale={() => 1}
            widthField={field(t('宽度', 'Width'), s.width, 0, 10000,
              value => editHost(host => setSketchBorderWidth(host, 0, value)))}
            positionField={<SketchSelect value={s.align} aria-label={t('边框位置', 'Border position')} onChange={e => {
              const align = e.target.value as Stroke['align']; editStroke(item => { item.align = align })
            }}>
              <option value="inside">{t('内部', 'Inside')}</option>
              <option value="center">{t('居中', 'Center')}</option>
              <option value="outside">{t('外部', 'Outside')}</option>
            </SketchSelect>} />
        </>
      })}
      <section aria-label={t('渐隐', 'Fade')} data-shared-style-section="fade">
        <header>
          <strong>{t('渐隐', 'Fade')}</strong>
          {sharedFade
            ? action(<Minus size={14}/>, t('移除渐隐', 'Remove Fade'), () => updateFade(() => undefined))
            : action(<Plus size={14}/>, t('添加渐隐', 'Add Fade'), () => updateFade(() => defaultSketchFade()))}
        </header>
        {sharedFade && (
          <div className="asset-style-part">
            <header>
              <label>
                <input
                  type="checkbox"
                  aria-label={t('启用渐隐', 'Enable Fade')}
                  checked={sharedFade.enabled}
                  onChange={e => {
                    const enabled = e.target.checked
                    updateFade(f => f ? { ...f, enabled } : undefined)
                  }}
                />
                {t('启用渐隐', 'Enable Fade')}
              </label>
            </header>
            <SketchSelect
              aria-label={t('渐隐类型', 'Fade type')}
              value={sharedFade.radial ? 'radial' : 'linear'}
              onChange={e => {
                const radial = e.target.value === 'radial'
                updateFade(f => f ? {
                  ...f,
                  radial,
                  from: [radial ? 0.5 : 0.5, radial ? 0.5 : 0],
                  to: [radial ? 1 : 0.5, radial ? 0.5 : 1],
                  ellipse: radial ? 1 : 0,
                } : undefined)
              }}
            >
              <option value="linear">{t('线性', 'Linear')}</option>
              <option value="radial">{t('径向', 'Radial')}</option>
            </SketchSelect>
            {sharedFade.stops.map((stop, idx) => (
              <div key={idx} className="asset-style-pair">
                {field(t(`色标 ${idx + 1} 不透明度`, `Stop ${idx + 1} opacity`), stop.alpha * 100, 0, 100,
                  value => updateFade(f => { if (f?.stops[idx]) f.stops[idx].alpha = value / 100; return f }), true)}
                {field(t(`色标 ${idx + 1} 位置`, `Stop ${idx + 1} position`), stop.position * 100,
                  (sharedFade.stops[idx - 1]?.position ?? 0) * 100,
                  (sharedFade.stops[idx + 1]?.position ?? 1) * 100,
                  value => updateFade(f => { if (f?.stops[idx]) f.stops[idx].position = value / 100; return f }), true)}
              </div>
            ))}
          </div>
        )}
      </section>
    </>}
    {stack(t('效果', 'Effect'), s => s.kind === 'effect' ? s.value as Effect[] : s.effects ?? [],
      () => makeSharedEffect('shadow'), (item, set) => {
        const kinds: Record<EditableEffectKind, string> = {
          shadow: t('阴影', 'Shadow'),
          'inner-shadow': t('内阴影', 'Inner shadow'),
          'gaussian-blur': t('图层模糊', 'Layer blur'),
          'motion-blur': t('动感模糊', 'Motion blur'),
          'zoom-blur': t('缩放模糊', 'Zoom blur'),
          'background-blur': t('背景模糊', 'Background blur'),
          glass: t('玻璃', 'Glass'),
        }
        const normalizedKind = item.kind === 'blur' ? 'gaussian-blur' : item.kind
        const shadow = item.kind === 'shadow' || item.kind === 'inner-shadow'
        const motion = item.kind === 'motion-blur'
        const zoom = item.kind === 'zoom-blur'
        const glass = item.kind === 'glass'
        return <>
          <SketchSelect value={normalizedKind} aria-label={t('效果类型', 'Effect type')} onChange={e => {
            const kind = e.target.value as EditableEffectKind
            set(current => replaceSharedEffectKind(current, kind))
          }} disabled={!(normalizedKind in kinds)}>
            {!(normalizedKind in kinds) && <option value={item.kind}>{item.kind}</option>}
            {Object.entries(kinds).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
          </SketchSelect>
          {shadow && color(t('阴影颜色', 'Shadow color'), item.color, v => set(e => { e.color = v }))}
          <div className="asset-style-pair">
            {shadow && (['x','y'] as const).map(k => <div key={k}>{field(k.toUpperCase(), item[k], -10000, 10000, v => set(e => { e[k] = v }))}</div>)}
            {(shadow || item.kind === 'blur' || item.kind === 'gaussian-blur' || item.kind === 'background-blur' || motion) &&
              field(t('半径', 'Radius'), item.radius, 0, 1000, v => set(e => { e.radius = v }))}
            {shadow && field(t('扩展', 'Spread'), item.spread, -10000, 10000, v => set(e => { e.spread = v }))}
            {motion && field(t('角度', 'Angle'), item.motionAngle ?? 0, -180, 180, v => set(e => { e.motionAngle = v }))}
            {zoom && <>
              {field(t('半径', 'Radius'), item.zoomBlur?.amount ?? 10, 0, 1000, v => set(e => {
                e.zoomBlur = { amount: v, center: e.zoomBlur?.center ?? [0.5, 0.5] }
              }))}
              {field(t('原点 X', 'Origin X'), (item.zoomBlur?.center[0] ?? 0.5) * 100, -1000, 1000, v => set(e => {
                const center: [number, number] = [...(e.zoomBlur?.center ?? [0.5, 0.5])] as [number, number]
                center[0] = v / 100
                e.zoomBlur = { amount: e.zoomBlur?.amount ?? 10, center }
              }), true)}
              {field(t('原点 Y', 'Origin Y'), (item.zoomBlur?.center[1] ?? 0.5) * 100, -1000, 1000, v => set(e => {
                const center: [number, number] = [...(e.zoomBlur?.center ?? [0.5, 0.5])] as [number, number]
                center[1] = v / 100
                e.zoomBlur = { amount: e.zoomBlur?.amount ?? 10, center }
              }), true)}
            </>}
            {glass && <>
              {field(t('模糊', 'Blur'), item.radius, 0, 1000, v => set(e => { e.radius = v }))}
              {field(t('折射', 'Refraction'), (item.glass?.refraction ?? 0.5) * 100, 0, 100, v => set(e => {
                e.glass = { ...(e.glass ?? createGlassEffect('sketch').glass!), refraction: v / 100 }
              }), true)}
              {field(t('深度', 'Depth'), glassDepthForDisplay('sketch', item.glass?.depth ?? 8), 0, sketchDepthMax, v => set(e => {
                e.glass = { ...(e.glass ?? createGlassEffect('sketch').glass!), depth: glassDepthForModel('sketch', v) }
              }))}
              {field(t('色差', 'Dispersion'), (item.glass?.dispersion ?? 0) * 100, 0, 100, v => set(e => {
                e.glass = { ...(e.glass ?? createGlassEffect('sketch').glass!), dispersion: v / 100 }
              }), true)}
            </>}
          </div>
          {glass && (
            <label>
              <input
                type="checkbox"
                aria-label={t('镜面高光', 'Specular highlights')}
                checked={(item.glass?.lightIntensity ?? 0) !== 0}
                onChange={e => {
                  const on = e.target.checked
                  set(fx => {
                    fx.glass = { ...(fx.glass ?? createGlassEffect('sketch').glass!), lightIntensity: on ? 0.5 : 0 }
                  })
                }}
              />
              {t('镜面高光', 'Specular highlights')}
            </label>
          )}
          {shadow && opacity(item.opacity, v => set(e => { e.opacity = v }))}
        </>
      })}
  </fieldset>
}
