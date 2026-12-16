import { usePropertyText } from './property-interface-messages'
import { useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { DraftInput } from './DraftInput'
import { AppSelect } from './AppSelect'
import { scaleInputFactor, selectionScaleFrame } from './selection-scale'
import { lockedSelectionIds } from './canvas-menu-model'

const anchors = ['左上', '上中', '右上', '左中', '中心', '右中', '左下', '下中', '右下']
const presets = [.5, .75, 1, 1.5, 2, 3, 4]
/** Two clean decimals: no IEEE-754 tails in the scale panel. */
const format = (value: number) => Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '0'
export function ScaleInspector({ editor }: { editor: Editor }) {
  const { tr } = usePropertyText()
  const [anchor, setAnchor] = useState(4), [revision, setRevision] = useState(0), s = editor.state, ids = editor.topSelection()
  const live = useSyncExternalStore(editor.subscribeLiveGeometry, () => editor.liveGeometry)
  const accepted = useRef(true)
  const frame = selectionScaleFrame(s.doc, s.page, ids)
  // During a K drag the canvas previews through a matrix; read the sampled
  // factor-scaled box so width/height/multiplier stay live.
  const livePatch = live && editor.interactionActive && live.session === editor.sessionGeneration &&
    live.page === s.page && live.documentId === s.doc.id && ids.length === 1 ? live.patches[ids[0]] : undefined
  const liveFactor = live && editor.interactionActive && live.session === editor.sessionGeneration &&
    live.page === s.page && live.documentId === s.doc.id && live.factor !== undefined ? live.factor : undefined
  const width = liveFactor !== undefined ? frame.width * liveFactor : livePatch?.width ?? frame.width
  const height = liveFactor !== undefined ? frame.height * liveFactor : livePatch?.height ?? frame.height
  const multiplier = liveFactor ?? (frame.width > 0 ? width / frame.width : 1)
  const disabled = s.busy || !!lockedSelectionIds(editor).length || !ids.length
  const exit = () => { editor.set({ tool: 'select' }); document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true }) }
  const valid = (value: string, original?: number) => {
    try { scaleInputFactor(value, original); return true } catch { return false }
  }
  const commit = (q: number) => {
    if (disabled) return false
    accepted.current = editor.scaleSelection(q, anchor)
    // A rejected command leaves no authored edit; remount the draft so the
    // stale dirty input cannot block later canvas edits.
    if (!accepted.current) setRevision(value => value + 1)
    return accepted.current
  }
  return <aside className="inspector scale-inspector" aria-label={tr("等比缩放属性")}>
    <section onInputCapture={() => { accepted.current = true }} onKeyDown={e => {
      // Enter belongs to DraftInput (commit in place). Only Escape leaves the
      // scale tool, so presets and the anchor can be adjusted repeatedly.
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') { e.stopPropagation(); exit() }
    }}>
      <h3>{tr("缩放")}<button type="button" aria-label={tr("关闭缩放工具")} onClick={exit}>×</button></h3>
      {!ids.length ? <p>{tr("选择要缩放的图层")}</p> : <>
        <div className="field-grid">
          <label>{tr("宽度")}<DraftInput key={`${revision}-w`} aria-label={tr("缩放宽度")} disabled={disabled || frame.width === 0} value={format(width)} validate={v => valid(v, frame.width)} onCommit={v => { commit(scaleInputFactor(v, frame.width)) }} /></label>
          <label>{tr("高度")}<DraftInput key={`${revision}-h`} aria-label={tr("缩放高度")} disabled={disabled || frame.height === 0} value={format(height)} validate={v => valid(v, frame.height)} onCommit={v => { commit(scaleInputFactor(v, frame.height)) }} /></label>
          <label>{tr("倍率")}<DraftInput key={`${revision}-x`} onFocus={e => e.currentTarget.select()} aria-label={tr("缩放倍率")} disabled={disabled} value={`${format(multiplier)}x`} validate={v => valid(v)} onCommit={v => { commit(scaleInputFactor(v)) }} /></label>
          <label>{tr("倍率预设")}<AppSelect
            ariaLabel={tr("倍率预设")}
            disabled={disabled}
            value=""
            options={[
              { value: '', label: tr("预设") },
              ...presets.map(factor => ({ value: String(factor), label: `${format(factor)}x` })),
            ]}
            onChange={value => {
              const factor = Number(value)
              if (factor) commit(factor)
            }}
          /></label>
          <div className="scale-anchor" role="radiogroup" aria-label={tr("缩放锚点")} onKeyDown={e => {
            const offset = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 } as Record<string, number>)[e.key]
            if (offset === undefined) return
            e.preventDefault(); e.stopPropagation()
            const next = (anchor + offset + 9) % 9; setAnchor(next)
            e.currentTarget.querySelectorAll<HTMLButtonElement>('button')[next]?.focus()
          }}>{anchors.map((name, index) => <button type="button" role="radio" tabIndex={anchor === index ? 0 : -1} aria-label={tr(name)} aria-checked={anchor === index} disabled={disabled} key={index} onClick={() => setAnchor(index)}>{anchor === index ? '■' : '·'}</button>)}</div>
        </div>
      </>}
    </section>
  </aside>
}
