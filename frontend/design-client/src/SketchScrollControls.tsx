import { SketchSelect } from './SketchSelect'
import { Move, MoveHorizontal, MoveVertical } from 'lucide-react'
import { DraftInput } from './DraftInput'
import type { Editor } from './engine'
import { sketchFramePresets } from './frame-presets'
import type { DesignNode } from './model'
import type { PrototypeOverflow } from './prototype'
import { sketchWireSources } from './sketch-prototype-actions'
import { sketchPaging, writeSketchPaging, sketchViewport, validViewportDimension, writeSketchViewport, type SketchViewport } from './sketch-prototype-viewport'

export function SketchScrollControls({ editor, layer, layers, english }: { editor: Editor; layer?: DesignNode; layers?: readonly DesignNode[]; english: boolean }) {
  const nodes = layers ?? (layer ? [layer] : [])
  const first = nodes[0]
  if (!first) return null
  const custom = english ? 'Custom' : '自定义'
  const overflows = nodes.map(node => node.prototypeOverflow ?? 'none')
  const overflow = overflows.every(mode => mode === overflows[0]) ? overflows[0] : 'mixed'
  const active = overflows.some(mode => mode !== 'none')
  const viewport = nodes.length === 1 ? sketchViewport(editor.state.doc, first) : undefined
  const sources = sketchWireSources(editor)
  const editable = nodes.every(node => sources.includes(node.id) && !node.locked)
  const canConfigureViewport = nodes.length === 1 && first.kind === 'frame' && !first.componentSet && !first.instanceOrigin
  const pagingLabel = english ? 'Snap to pages' : '分页吸附'
  const label = active ? (english ? 'Remove scrolling' : '移除滚动') : (english ? 'Add scrolling' : '添加滚动')
  const setDirection = (mode: PrototypeOverflow) => editor.updateProperties(nodes.map(node => node.id),
    target => { target.prototypeOverflow = mode; if (mode !== 'none') target.clip = true }, '设置原型滚动方向')
  const addScrolling = () => { if (editable && !active) setDirection('vertical') }
  const setSize = (size?: SketchViewport) => editor.change('设置滚动视口', doc => writeSketchViewport(doc, first.id, size))
  const preset = viewport && sketchFramePresets.find(p => p.width === viewport.width &&
    p.height === viewport.height && p.name === viewport.name)
  return <>
    <header className="sketch-interaction-header">
      <h3 className={!active && editable ? 'sketch-section-add' : undefined} title={!active && editable ? label : undefined}
        onClick={addScrolling}>{english ? 'Scrolling' : '滚动'}</h3>
      <button type="button" aria-label={label} title={label} disabled={!editable}
        onClick={() => setDirection(active ? 'none' : 'vertical')}>{active ? '−' : '+'}</button>
    </header>
    {active && <>
      <div className="sketch-scroll-directions" role="radiogroup" aria-label={english ? 'Scroll direction' : '滚动方向'}>
        {([['vertical', '垂直', 'Vertical', MoveVertical], ['horizontal', '水平', 'Horizontal', MoveHorizontal],
          ['both', '两者都有', 'Both', Move]] as const).map(([mode, zh, en, Icon]) =>
          <button type="button" role="radio" key={mode} disabled={!editable} aria-checked={overflow === mode}
            aria-label={english ? en : zh} title={english ? en : zh} onClick={() => setDirection(mode)}><Icon size={16}/></button>)}
      </div>
      {canConfigureViewport && <>
        <label title={english ? 'Local prototype preview in this FD document' : '用于当前 FD 文档的本地原型预览'}>
          {pagingLabel}
          <input type="checkbox" role="switch" aria-label={pagingLabel} disabled={!editable}
            checked={sketchPaging(editor.state.doc, first)}
            onChange={event => {
              const checked = event.currentTarget.checked
              editor.change('设置原型分页吸附', doc => writeSketchPaging(doc, first.id, checked))
            }} />
        </label>
        <label>{english ? 'Viewport' : '视口'}
          <SketchSelect value={viewport ? 'custom' : 'frame'} aria-label={english ? 'Viewport' : '视口'} disabled={!editable}
            onChange={e => setSize(e.currentTarget.value === 'frame' ? undefined :
              { name: custom, width: first.width, height: first.height })}>
            <option value="frame">{english ? 'Frame' : '画框'}</option>
            <option value="custom">{custom}</option>
          </SketchSelect>
        </label>
        {viewport && <>
          <label>{english ? 'Template' : '模板'}
            <SketchSelect aria-label={english ? 'Viewport template' : '视口模板'} value={preset?.id ?? ''} disabled={!editable}
              onChange={e => {
                const selected = sketchFramePresets.find(item => item.id === e.currentTarget.value)
                setSize(selected ? { name: selected.name, width: selected.width, height: selected.height }
                  : { ...viewport, name: custom })
              }}>
              <option value="">{preset ? custom : viewport.name}</option>
              {sketchFramePresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SketchSelect>
          </label>
          <div className="sketch-viewport-size">
            <span>{english ? 'Size' : '尺寸'}</span>
            {(['width', 'height'] as const).map(axis => <label key={axis}>
              <span>{axis === 'width' ? 'W' : 'H'}</span>
              <DraftInput editor={editor} value={String(viewport[axis])} disabled={!editable} inputMode="decimal"
                aria-label={english ? 'Viewport ' + axis : axis === 'width' ? '视口宽度' : '视口高度'}
                validate={raw => validViewportDimension(Number(raw))}
                onCommit={raw => {
                  const size = sketchViewport(editor.state.doc, editor.state.doc.nodes[first.id])
                  if (size) setSize({ ...size, name: custom, [axis]: Number(raw) })
                }} />
            </label>)}
          </div>
        </>}
      </>}
    </>}
  </>
}
