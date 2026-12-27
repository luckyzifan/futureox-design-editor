import { useSyncExternalStore } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import { availableSketchColor } from './sketch-find-color'
import { SketchSelect } from './SketchSelect'
import { ArrowLeftRight, ArrowUpDown, Blend, CircleHelp, Droplet, Plus } from 'lucide-react'
import { ColorSwatchPicker } from './ColorInput'
import { opaqueHexColor } from './color-field'
import { DraftInput } from './DraftInput'
import type { Editor } from './engine'
import { isSketchFrameFillIncludedInExport, setSketchFrameFillIncludedInExport } from './export-metadata'
import type { DesignDocument, DesignNode, Point } from './model'
import { interactivePath } from './selection-hierarchy'
import {
  canEditSketchOverlayFrame, effectiveSketchOverlay, overlayAlignment, sketchBackdrop, sketchBackdropSwatchId, sketchBackdropSwatchWire, sketchOverlay,
  writeSketchAlignment, writeSketchBackdrop, writeSketchOverlayInteraction,
  type BackgroundInteraction, type SketchOverlayAlignment, type SketchBackdropPatch,
} from './sketch-overlay'
import { sketchWireSources } from './sketch-prototype-actions'

function Origin({ align, english, set, disabled }: {
  align: SketchOverlayAlignment; english: boolean; disabled: boolean; set: (value: Partial<SketchOverlayAlignment>) => void
}) {
  // Layer mode adds an outside edge to each side of the three inside
  // anchors. The little white card and cross show both authored origins.
  const stops = align.layer ? [[0, 1], [0, 0], [.5, .5], [1, 1], [1, 0]] : [[0, 0], [.5, .5], [1, 1]]
  const xyNames = english ? [['Before', 'Left', 'Center', 'Right', 'After'], ['Above', 'Top', 'Middle', 'Bottom', 'Below']]
    : [['左侧', '左', '居中', '右', '右侧'], ['上方', '上', '中间', '下', '下方']]
  const point = (i: number, j: number, side: number) => ({ x: stops[i][side], y: stops[j][side] })
  const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
  const base = align.layer ? align.source : align.overlay
  const anchor = (n: number) => align.layer ? `${20 + n * 60}%`
    : 'calc(' + n * 100 + '% + ' + (0.5 - n) * 8 + 'px)'
  const x = anchor(base.x), y = anchor(base.y)
  return <div className="sketch-overlay-origin" data-layer={align.layer}
    role="radiogroup" aria-label={english ? 'Origin' : '原点'}>
    {align.layer && <span className="origin-layer" />}
    <span className="origin-card" style={{ left: x, top: y,
      transform: 'translate(-' + align.overlay.x * 100 + '%,-' + align.overlay.y * 100 + '%)' }} />
    <Plus size={12} className="origin-cross" style={{ left: x, top: y }} />
    {stops.map((_, j) => stops.map((_, i) => {
      const source = point(i, j, 0), overlay = point(i, j, 1), inset = align.layer ? 0 : 1
      const name = xyNames[1][j + inset] + ' ' + xyNames[0][i + inset]
      return <button type="button" role="radio" key={j + '-' + i} disabled={disabled}
        aria-checked={same(overlay, align.overlay) && (!align.layer || same(source, align.source))}
        title={name} aria-label={name} onClick={() => set({
          ...(align.layer ? { source } : {}), overlay, offset: { x: 0, y: 0 },
        })} />
    }))}
  </div>
}

export function SketchOverlayOptions({ editor, frame: frameProp, frames, source, english }: {
  editor: Editor; frame?: DesignNode; frames?: readonly DesignNode[]; source?: DesignNode; english: boolean
}) {
  const readOnly = useEditorReadOnly(editor)
  const interactionBlocked = useSyncExternalStore(
    editor.subscribe,
    () => editor.state.busy || editor.interactionActive,
    () => editor.state.busy || editor.interactionActive,
  )
  const targets = frames ?? (frameProp ? [frameProp] : [])
  const frame = targets[0]
  if (!frame) return null
  const { doc } = editor.state
  const options = sketchOverlay(doc, frame)
  if (!options) return null
  const effective = effectiveSketchOverlay(doc, frame, source) ?? options
  const alignment = (document: DesignDocument, target = frame) => overlayAlignment(
    effectiveSketchOverlay(document, document.nodes[target.id], source ? document.nodes[source.id] : undefined)?.settings)
  const align = alignment(doc), backdrop = sketchBackdrop(effective.backdrop, doc, frame.id)
  const session = editor.sessionGeneration
  const parents = editor.parentMap()
  const canWrite = () => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive || editor.sessionGeneration !== session) return false
    const current = editor.state.doc
    const tree = editor.parentMap(current)
    if (!targets.every(target => canEditSketchOverlayFrame(current, current.nodes[target.id], tree))) return false
    const editable = sketchWireSources(editor)
    return source ? editable.includes(source.id) : targets.every(target => editable.includes(target.id))
  }
  const disabled = readOnly || interactionBlocked || !canWrite()
  const update = (write: (doc: DesignDocument, target: DesignNode) => void) =>
    canWrite() && editor.change(english ? 'Edit overlay options' : '修改覆盖层选项', draft => {
      const writable = source ? [draft.nodes[frame.id]] : targets.map(target => draft.nodes[target.id])
      for (const target of writable) {
        if (!target || !sketchOverlay(draft, target)) continue
        write(draft, target)
      }
    })
  const place = (change: Partial<SketchOverlayAlignment> | ((current: SketchOverlayAlignment) => Partial<SketchOverlayAlignment>)) =>
    update((doc, target) => {
      const current = alignment(doc, target)
      const patch = typeof change === 'function' ? change(current) : change
      if (!Object.keys(patch).length) return
      writeSketchAlignment(doc, target, source ? doc.nodes[source.id] : undefined, { ...current, ...patch })
    })
  const tint = (change: SketchBackdropPatch) =>
    update((doc, target) => writeSketchBackdrop(doc, target, change, source ? doc.nodes[source.id] : undefined))
  const field = (label: string, value: number, min: number, max: number,
    set: (value: number) => void, percent = false) => {
    const parse = (s: string) => {
      const body = percent ? s.trim().replace(/%$/, '').trim() : s.trim()
      return body ? Number(body) : NaN
    }
    return <DraftInput editor={editor} onFocus={e => e.target.select()}
      value={String(+value.toFixed(5)) + (percent ? '%' : '')}
      aria-label={label} title={label} inputMode="decimal" disabled={disabled}
      validate={s => {
        const value = parse(s)
        return Number.isFinite(value) && value >= min && value <= max
      }}
      onCommit={s => set(parse(s))} />
  }
  let page = frame.id
  while (parents.has(page)) page = parents.get(page) ?? page
  const frameDisabled = disabled || !canEditSketchOverlayFrame(doc, frame, parents) || !interactivePath(doc, page, frame.id, false, parents).length
  const fillHelp = english ? 'Include frame fills in instances, exports and prototypes' : '实例、导出和原型中将包含画框填充'
  const colors = Object.entries(doc.designSystem?.variables ?? {}).filter(([id]) => !!doc.designSystem && availableSketchColor(doc.designSystem,id))
  const colorVariable = backdrop.swatchID ? sketchBackdropSwatchId(doc, backdrop.swatchID) ?? '' : ''
  return <section className="sketch-interaction-panel sketch-overlay-options">
    <div className="sketch-overlay-inclusion">
      <label>{english ? 'Include fills as content' : '包含于导出项'}
        <input type="checkbox" checked={isSketchFrameFillIncludedInExport(doc, frame)} disabled={frameDisabled}
          onChange={e => {
            const enabled = e.target.checked
            update((doc, target) => setSketchFrameFillIncludedInExport(doc, target, enabled))
          }} />
      </label>
      <span title={fillHelp} aria-label={fillHelp}><CircleHelp size={15}/></span>
    </div>
    <div className="sketch-overlay-row"><span>{english ? 'Align to' : '对齐于'}</span>
      <div className="sketch-scroll-directions" role="radiogroup" aria-label={english ? 'Align to' : '对齐于'}>
        {[false, true].map(layer => <button type="button" disabled={disabled} key={String(layer)}
          role="radio" aria-checked={align.layer === layer} onClick={() => { place(current => current.layer === layer ? {} : { layer, offset: { x: 0, y: 0 } }) }}>
          {layer ? english ? 'Layer' : '图层' : english ? 'View' : '视图'}</button>)}
      </div>
    </div>
    <div className="sketch-overlay-row"><span>{english ? 'Origin' : '原点'}</span>
      <Origin align={align} english={english} set={place} disabled={disabled} />
    </div>
    <div className="sketch-overlay-row"><span>{english ? 'Offset' : '偏置'}</span>
      <div className="overlay-pair">
        {(['x', 'y'] as const).map(axis => <div key={axis}>
          {axis === 'x' ? <ArrowLeftRight size={12} /> : <ArrowUpDown size={12} />}
          {field(axis === 'x' ? english ? 'Horizontal' : '水平' : english ? 'Vertical' : '垂直',
            align.offset[axis], -1e6, 1e6, value =>
              place(current => ({ offset: { ...current.offset, [axis]: value } })))}
        </div>)}
      </div>
    </div>
    <h3>{english ? 'Backdrop' : '遮罩层'}</h3>
    <div className="sketch-overlay-row">
      <div className="overlay-switch">
        <label className="overlay-switch-hit">
          <input type="checkbox" role="switch" checked={backdrop.enabled} disabled={disabled} aria-label={english ? 'Backdrop color' : '遮罩层颜色'}
            onChange={e => tint({ enabled: e.currentTarget.checked })} />
        </label>
        <ColorSwatchPicker value={backdrop.color} disabled={disabled} label={english ? 'Color' : '颜色'}
          onChange={color => tint({
            color: doc.colorManagement?.documentSpace === 'display-p3' ? color : opaqueHexColor(color) ?? backdrop.color,
            swatchID: null, enabled: true,
          })} />
      </div>
      <div className="overlay-pair"><div><Blend size={12} />{field(english ? 'Opacity' : '不透明度',
        backdrop.opacity * 100, 0, 100, value => tint({ opacity: value / 100, enabled: true }), true)}</div></div>
    </div>
    <div className="sketch-overlay-row">
      <span>{english ? 'Color variable' : '颜色变量'}</span>
      <SketchSelect data-testid="sketch-overlay-color-variable" aria-label={english ? 'Backdrop color variable' : '遮罩层颜色变量'}
        disabled={disabled} value={colorVariable}
        onChange={event => {
          const id = event.currentTarget.value
          if (id && !colors.some(([key]) => key === id)) return
          tint(id ? { swatchID: sketchBackdropSwatchWire(doc, id), enabled: true } : { swatchID: null })
        }}>
        <option value="">{english ? 'None' : '无'}</option>
        {colors.map(([id, variable]) => <option key={id} value={id}>{variable.name}</option>)}
      </SketchSelect>
    </div>
    <div className="sketch-overlay-row">
      <div className="overlay-switch"><label className="overlay-switch-hit"><input type="checkbox" role="switch" disabled={disabled} checked={backdrop.blur}
        aria-label={english ? 'Backdrop blur' : '遮罩层模糊'} onChange={e => tint({ blur: e.target.checked })} /></label><Droplet size={17}/></div>
      <div className="overlay-pair">
        <div><Blend size={12} />{field(english ? 'Blur saturation' : '模糊饱和度', (backdrop.saturation - 1) * 100,
          -100, 100, value => tint({ saturation: 1 + value / 100, blur: true }), true)}</div>
        <div><Droplet size={12} />{field(english ? 'Blur radius' : '模糊半径', backdrop.radius, 0, 1000,
          radius => tint({ radius, blur: true }))}</div>
      </div>
    </div>
    <label>{english ? 'Interaction' : '交互行为'}
      <SketchSelect data-testid="sketch-overlay-background" disabled={disabled} value={effective.interaction}
        onChange={e => {
          const behavior = Number(e.currentTarget.value) as BackgroundInteraction
          update((doc, target) => writeSketchOverlayInteraction(doc, target, source ? doc.nodes[source.id] : undefined, behavior))
        }}>
        <option value="0">{english ? 'None' : '无'}</option>
        <option value="1">{english ? 'Close Overlay' : '关闭覆盖层'}</option>
        <option value="2">{english ? 'Allow All' : '允许所有'}</option>
      </SketchSelect>
    </label>
  </section>
}
