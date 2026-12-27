import { usePropertyText } from './property-interface-messages'
import { useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { DraftInput } from './DraftInput'
import { AppSelect } from './AppSelect'
import { scaleInputFactor, selectionScaleFrame } from './selection-scale'
import { useInterfacePreferences } from './interface-preference'
import { hasVertexScaleSelection, scaleSelectedVectorVertices, selectedVectorScaleFrame } from './vector-vertex-scale'
import { lockedSelectionIds } from './canvas-menu-model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

const anchors = ['左上', '上中', '右上', '左中', '中心', '右中', '左下', '下中', '右下']
const anchorHints = [
  '从左上角扩展', '从顶部扩展', '从右上角扩展',
  '从左侧扩展', '从中心扩展', '从右侧扩展',
  '从左下角扩展', '从底部扩展', '从右下角扩展',
] as const
const presets = [.5, .75, 1, 1.5, 2, 3, 4]
/** Two clean decimals: no IEEE-754 tails in the scale panel. */
const format = (value: number) => Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '0'
const formatScaleFactor = (multiplier: number, sketch: boolean) =>
  sketch ? `${format(multiplier * 100)}%` : `${format(multiplier)}x`

/** Vector anchor glyph: a 3×3 outline with the chosen control position filled. */
function ScaleAnchorIcon({ index, active }: { index: number; active: boolean }) {
  const column = index % 3, row = Math.floor(index / 3)
  const cx = 2.5 + column * 3.5, cy = 2.5 + row * 3.5
  return <svg className="scale-anchor-icon" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" focusable="false">
    <rect x="1" y="1" width="10" height="10" rx="1.5" fill="none" stroke="currentColor" strokeOpacity={active ? 0.8 : 0.35} strokeWidth="1" />
    {active
      ? <rect x={cx - 1.4} y={cy - 1.4} width="2.8" height="2.8" rx="0.5" fill="currentColor" />
      : <circle cx={cx} cy={cy} r="0.8" fill="currentColor" fillOpacity="0.55" />}
  </svg>
}

export function ScaleInspector({ editor, embedded = false }: { editor: Editor; embedded?: boolean }) {
  const { tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const [anchor, setAnchor] = useState(4), [revision, setRevision] = useState(0), s = editor.state, ids = editor.topSelection()
  const live = useSyncExternalStore(editor.subscribeLiveGeometry, () => editor.liveGeometry)
  const accepted = useRef(true)
  const sketch = uiMode === 'sketch'
  const vertexFrame = s.tool === 'scale' && s.vectorEditLatched
    ? selectedVectorScaleFrame(s.doc, s.selection, s.editingVertices, s.editingVertex, sketch, editor.parentMap(s.doc))
    : null
  const frame = vertexFrame ?? selectionScaleFrame(s.doc, s.page, ids)
  // During a K drag the canvas previews through a matrix; read the sampled
  // factor-scaled box so width/height/multiplier stay live.
  const livePatch = live && editor.interactionActive && live.session === editor.sessionGeneration &&
    live.page === s.page && live.documentId === s.doc.id && ids.length === 1 ? live.patches[ids[0]] : undefined
  const liveFactor = live && editor.interactionActive && live.session === editor.sessionGeneration &&
    live.page === s.page && live.documentId === s.doc.id && live.factor !== undefined ? live.factor : undefined
  const width = liveFactor !== undefined ? frame.width * liveFactor : (vertexFrame ? frame.width : livePatch?.width ?? frame.width)
  const height = liveFactor !== undefined ? frame.height * liveFactor : (vertexFrame ? frame.height : livePatch?.height ?? frame.height)
  const multiplier = liveFactor ?? (frame.width > 0 ? width / frame.width : 1)
  const parents = editor.parentMap(s.doc)
  const protectedScope = createProtectedNodeScope(s.doc, parents)
  const protectedTarget = isProtectedPage(s.doc, s.page) ||
    ids.some(id => protectedNodeReason(s.doc, id, protectedScope) !== null)
  const disabled = editor.readOnly || protectedTarget ||
    (hasVertexScaleSelection(s) && !vertexFrame) || s.busy || !!lockedSelectionIds(editor).length || !ids.length
  const exit = () => {
    editor.set({ tool: vertexFrame ? 'vector' : 'select' })
    document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
  }
  const valid = (value: string, original?: number) => {
    try { scaleInputFactor(value, original); return true } catch { return false }
  }
  const commit = (q: number) => {
    if (disabled) return false
    accepted.current = vertexFrame
      ? scaleSelectedVectorVertices(editor, q, anchor, sketch)
      : editor.scaleSelection(q, anchor)
    // A rejected command leaves no authored edit; remount the draft so the
    // stale dirty input cannot block later canvas edits.
    if (!accepted.current) setRevision(value => value + 1)
    return accepted.current
  }
  const factorField = (
    <div className="scale-factor-field">
      <span>{tr("倍率")}</span>
      <div className="scale-factor-combo" data-testid="scale-factor-combo">
        <DraftInput
          key={`${revision}-x-${sketch ? 'pct' : 'mul'}`}
          onFocus={e => e.currentTarget.select()}
          aria-label={tr("缩放倍率")}
          disabled={disabled}
          value={formatScaleFactor(multiplier, sketch)}
          validate={v => valid(v)}
          onCommit={v => { commit(scaleInputFactor(v)) }}
        />
        <AppSelect
          className="scale-factor-preset"
          ariaLabel={tr("倍率预设")}
          disabled={disabled}
          value=""
          options={[
            { value: '', label: tr("预设") },
            ...presets.map(factor => ({ value: String(factor), label: formatScaleFactor(factor, sketch) })),
          ]}
          onChange={value => {
            const factor = Number(value)
            if (factor) commit(factor)
          }}
        />
      </div>
    </div>
  )
  const anchorPad = (
    <div className="scale-anchor" role="radiogroup" aria-label={tr("缩放锚点")} onKeyDown={e => {
      const offset = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 } as Record<string, number>)[e.key]
      if (offset === undefined) return
      e.preventDefault(); e.stopPropagation()
      const next = (anchor + offset + 9) % 9; setAnchor(next)
      e.currentTarget.querySelectorAll<HTMLButtonElement>('button')[next]?.focus()
    }}>{anchors.map((name, index) => <button type="button" role="radio" tabIndex={anchor === index ? 0 : -1} aria-label={tr(name)} aria-checked={anchor === index} disabled={disabled} key={index} onClick={() => setAnchor(index)}><ScaleAnchorIcon index={index} active={anchor === index} /></button>)}</div>
  )
  const content = <div className="scale-inspector-body" onInputCapture={() => { accepted.current = true }} onKeyDown={e => {
    // Enter belongs to DraftInput (commit in place). Only Escape leaves the
    // scale tool, so presets and the anchor can be adjusted repeatedly.
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') { e.stopPropagation(); exit() }
  }}>
    <h3>
      {tr(sketch && embedded ? "布局 · 缩放" : "缩放")}
      <button type="button" aria-label={tr("关闭缩放工具")} onClick={exit}>×</button>
    </h3>
    {!ids.length ? <p>{tr("选择要缩放的图层")}</p> : sketch ? <>
      <div className="field-grid scale-inspector-sketch-fields">
        <label>{tr("宽度")}<DraftInput key={`${revision}-w`} aria-label={tr("缩放宽度")} disabled={disabled || frame.width === 0} value={format(width)} validate={v => valid(v, frame.width)} onCommit={v => { commit(scaleInputFactor(v, frame.width)) }} /></label>
        <label>{tr("高度")}<DraftInput key={`${revision}-h`} aria-label={tr("缩放高度")} disabled={disabled || frame.height === 0} value={format(height)} validate={v => valid(v, frame.height)} onCommit={v => { commit(scaleInputFactor(v, frame.height)) }} /></label>
        {factorField}
      </div>
      <div className="scale-sketch-footer">
        <div className="scale-anchor-summary">
          {anchorPad}
          <span className="scale-anchor-hint" data-testid="scale-anchor-hint">{tr(anchorHints[anchor])}</span>
        </div>
        <button type="button" className="primary scale-done-button" data-testid="scale-done-button" onClick={exit}>
          {tr("完成")}
        </button>
      </div>
    </> : <>
      <div className="field-grid">
        <label>{tr("宽度")}<DraftInput key={`${revision}-w`} aria-label={tr("缩放宽度")} disabled={disabled || frame.width === 0} value={format(width)} validate={v => valid(v, frame.width)} onCommit={v => { commit(scaleInputFactor(v, frame.width)) }} /></label>
        <label>{tr("高度")}<DraftInput key={`${revision}-h`} aria-label={tr("缩放高度")} disabled={disabled || frame.height === 0} value={format(height)} validate={v => valid(v, frame.height)} onCommit={v => { commit(scaleInputFactor(v, frame.height)) }} /></label>
        {factorField}
        {anchorPad}
      </div>
    </>}
  </div>
  if (embedded) {
    return <section className="scale-inspector scale-inspector-embedded" data-property-section="scale" data-scale-tool="embedded" data-ui-mode={uiMode} aria-label={tr("等比缩放属性")}>
      {content}
    </section>
  }
  return <aside className="inspector scale-inspector" data-scale-tool="standalone" data-ui-mode={uiMode} aria-label={tr("等比缩放属性")}>
    {content}
  </aside>
}
