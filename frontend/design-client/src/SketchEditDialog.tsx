import { NumericDraftControl } from './NumericDraftControl'
import { AppSelect } from './AppSelect'
import { SketchLegacyResizeEditor } from './SketchLegacyResizeEditor'
import { SketchFrameEditor } from './SketchFrameEditor'
import { SketchTextOverrideEditor } from './SketchTextOverrideEditor'
import { SketchSessionPreview } from './SketchSessionPreview'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { SketchSessionBridge } from './desktop'
import { SketchEditSession } from './sketch-edit-session'
import { modalKeyDown, useModalEscape, primaryBackdropPress, useModalOwnership } from './modal-keyboard'
import { sketchLayerOption, sketchPageOption, sketchSessionLine, useProfessionalDialogText } from './professional-dialog-messages'

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

export function SketchEditDialog({ bridge, onClose }: { bridge: SketchSessionBridge; onClose: () => void }) {
  const { locale, tr } = useProfessionalDialogText()
  const [controller] = useState(() => new SketchEditSession(bridge))
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [selected, setSelected] = useState(''), [name, setName] = useState(''), [pageId, setPageId] = useState('')
  useEffect(() => { controller.activate(); return () => controller.dispose() }, [controller])
  const close = async () => { if (await controller.close()) onClose() }
  useModalEscape(true, () => { if (!state.pending) void close() })
  const s = state.session, blocked = state.pending || state.uncertain
  const selectedValid = !!(s && selected && s.layers.some(layer => layer.id === selected))
  const effectiveSelected = selectedValid ? selected : ''
  const pageIdValid = !!(s && pageId && s.layers.some(layer => layer.depth === 0 && layer.id === pageId))
  const effectivePageId = pageIdValid ? pageId : ''
  useEffect(() => {
    if (selected && !selectedValid) {
      setSelected('')
      setName('')
    }
  }, [selected, selectedValid])
  useEffect(() => {
    if (pageId && !pageIdValid) {
      setPageId('')
    }
  }, [pageId, pageIdValid])
  const offset = s?.layerOffset ?? 0
  const total = s?.layerCount ?? 0
  const [layerDraft, setLayerDraft] = useState<string>()
  const dialog = useRef<HTMLElement>(null)
  const openButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, openButton)
  useEffect(() => setLayerDraft(undefined), [offset, total])
  const layer = layerDraft ?? String(offset + 1)
  const validNumber = /^\d+$/.test(layer.trim()) && Number.isSafeInteger(Number(layer)) && Number(layer) > 0 && Number(layer) <= total
  const jump = (start: number) => {
    setSelected('')
    setName('')
    setPageId('')
    void controller.refresh(start)
  }
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const normalizedLocale = en ? 'en' : locale
  const invalidName = !name.trim() || name.length > 200 || /[\u0000-\u001f\u007f-\u009f]/u.test(name) || hasLoneSurrogate(name)
  return <div className="modal-backdrop" data-desktop-dialog="true" onPointerDown={event => primaryBackdropPress(event, () => { if (!state.pending) void close() })}>
    <section ref={dialog} className="remote-modal dialog-structured sketch-preview-dialog sketch-edit-workspace" role="dialog" aria-modal="true" aria-labelledby="sketch-edit-title" tabIndex={-1}
      onKeyDown={event => modalKeyDown(event, () => { if (!state.pending) void close() })}>
      <header className="dialog-header">
        <div className="dialog-header-title">
          <h2 id="sketch-edit-title">{tr('独立 Sketch 编辑会话（有限支持）')}</h2>
          {s && <span className={`dialog-badge ${s.dirty ? 'is-active' : ''}`}>{state.displayName}</span>}
        </div>
        {s && <div className="dialog-toolbar">
          <button type="button" className="dialog-btn" disabled={blocked || s.undoCount === 0} onClick={() => void controller.undo()}>{tr('撤销')}</button>
          <button type="button" className="dialog-btn" disabled={blocked || s.redoCount === 0} onClick={() => void controller.redo()}>{tr('重做')}</button>
          <button type="button" className="dialog-btn" disabled={state.pending} onClick={() => void controller.refresh()}>{tr('核对会话状态')}</button>
          <button type="button" className="dialog-btn primary" disabled={blocked} onClick={() => void controller.saveAs()}>{tr('另存为新 Sketch 文件…')}</button>
        </div>}
      </header>
      <div className="dialog-body">
        {state.pending && <p className="dialog-status-note" role="status">{tr('操作处理中，请勿重复提交。')}</p>}
        {state.error && <p role="alert">{tr(state.error)}</p>}
        {!s ? (
          <div className="library-empty">
            <strong>{tr('独立 Sketch 编辑会话（有限支持）')}</strong>
            <p>{tr('原生页/图层名称、受支持叶层位置/尺寸及实例文本覆盖编辑；不转换为 Figma 文档。修改先保存在内存；可另存到全新 .sketch 文件，绝不覆盖已有文件。退出进程会丢失未保存修改。')}</p>
            <button type="button" className="dialog-btn primary" ref={openButton} disabled={state.pending} onClick={() => void controller.open()}>{tr('选择或恢复 Sketch 原生会话…')}</button>
          </div>
        ) : (
          <div className="sketch-edit-split">
            <div className="sketch-edit-sidebar">
              <div className="dialog-card">
                <label className="dialog-field">
                  <span>{tr('原生页 / 图层')}</span>
                  <AppSelect
                    ariaLabel={tr('原生页 / 图层')}
                    value={effectiveSelected}
                    disabled={blocked}
                    options={[
                      { value: '', label: tr('请选择') },
                      ...s.layers.map(layer => ({
                        value: layer.id,
                        label: sketchLayerOption(layer.depth, layer.name, layer.id, normalizedLocale),
                      })),
                    ]}
                    onChange={next => { setSelected(next); setName('') }}
                  />
                </label>
                {s.layersTruncated && total > 0 && (
                  <div className="dialog-row" style={{ flexWrap: 'wrap' }}>
                    <button type="button" className="dialog-btn" disabled={blocked || !offset}
                      onClick={() => jump(Math.max(0, offset - 512))}>{en ? 'Previous' : '上一组'}</button>
                    <span role="status">{offset + 1}–{offset + s.layers.length} / {total}</span>
                    <button type="button" className="dialog-btn" disabled={blocked || offset + s.layers.length >= total}
                      onClick={() => jump(offset + s.layers.length)}>{en ? 'Next' : '下一组'}</button>
                    <form className="dialog-row" onSubmit={event => {
                      event.preventDefault()
                      if (!blocked && validNumber) jump(Number(layer) - 1)
                    }}>
                      <label className="dialog-field">
                        <span>{en ? 'Layer number' : '图层序号'}</span>
                        <NumericDraftControl name="layer" min={1} max={total} disabled={blocked}
                          aria-invalid={!validNumber} value={layer} onValue={setLayerDraft} />
                        {!validNumber && <small role="alert">{tr('请输入范围内的图层序号。')}</small>}
                      </label>
                      <button type="submit" disabled={blocked || !validNumber} className="dialog-btn">{en ? 'Go' : '跳转'}</button>
                    </form>
                  </div>
                )}
                <div className="dialog-row">
                  <label className="dialog-field" style={{ flex: 1 }}>
                    <span>{tr('新名称')}</span>
                    <input value={name} disabled={blocked || !effectiveSelected} maxLength={200} placeholder={tr('输入新名称，不会自动截断原名')} onChange={e => setName(e.target.value)} />
                    <small className="dialog-status-note">{en ? 'Up to 200 UTF-16 code units; no control characters.' : '最多 200 个 UTF-16 单元；不支持控制字符。'}</small>
                  </label>
                  <button type="button" className="dialog-btn" style={{ alignSelf: 'flex-end' }} disabled={blocked || !effectiveSelected || invalidName} onClick={() => { if (!blocked && effectiveSelected && !invalidName) void controller.rename(effectiveSelected, name) }}>{tr('重命名')}</button>
                </div>
              </div>
              {!s.sourceBacked && <>
              <SketchFrameEditor bridge={bridge} session={s} controller={controller} selected={effectiveSelected} blocked={blocked} />
              <SketchLegacyResizeEditor key={`legacy:${JSON.stringify([s.owner, s.revision, effectiveSelected])}`} controller={controller} selected={effectiveSelected} blocked={blocked} />
              <SketchTextOverrideEditor bridge={bridge} session={s} key={`text:${JSON.stringify([s.owner, s.revision, effectiveSelected])}`} controller={controller} selected={effectiveSelected} blocked={blocked} />
              </>}
            </div>
            <div className="sketch-edit-stage">
              {s.sourceBacked ? <p className="dialog-status-note">
                {en ? 'This archive uses a local disk index. Browse and rename layers, undo changes or save a new Sketch file here. Use Open large JSON / Sketch for canvas editing.'
                  : '本机已建立磁盘索引。可在这里浏览全部图层、重命名、撤销和另存为新 Sketch 文件。要编辑画布，请使用「打开大型 JSON / Sketch」。'}
              </p> : (
              <div className="dialog-card">
                <div className="dialog-row">
                  <label className="dialog-field" style={{ flex: 1 }}>
                    <span>{tr('会话预览页面')}</span>
                    <AppSelect
                      ariaLabel={tr('会话预览页面')}
                      value={effectivePageId}
                      disabled={blocked}
                      options={[
                        { value: '', label: tr('选择页面') },
                        ...s.layers.filter(layer => layer.depth === 0).map(page => ({
                          value: page.id,
                          label: sketchPageOption(page.name, page.id, normalizedLocale),
                        })),
                      ]}
                      onChange={setPageId}
                    />
                  </label>
                </div>
                <SketchSessionPreview bridge={bridge} session={s} pageId={effectivePageId} />
              </div>
              )}
            </div>
          </div>
        )}
        <details className="dialog-details">
          <summary>{tr('会话与限制说明')}</summary>
          <div className="dialog-details-body">
            {s && <>
              <p>{sketchSessionLine(state.displayName, s.revision, s.dirty ? '有未保存或待核实修改' : s.persistence === 'native-file-saved' ? '已另存为原生文件' : '源文件尚未修改', s.undoCount, s.redoCount, normalizedLocale)}</p>
              <p>{tr('内核')} {s.owner.kernel_id} / {s.owner.document_schema} · {en ? 'epoch' : '会话轮次'} {s.owner.session_epoch}</p>
              <p>{tr('只读快照来自当前未保存会话，按修订更新；不支持的原生内容明确拒绝预览。')}</p>
            </>}
            <p>{tr('现有 Futureox Design 画布及保存目标保持不变。')}</p>
          </div>
        </details>
      </div>
      <footer className="dialog-footer">
        <span className="dialog-status-note">{s ? sketchSessionLine(state.displayName, s.revision, s.dirty ? '有未保存或待核实修改' : s.persistence === 'native-file-saved' ? '已另存为原生文件' : '源文件尚未修改', s.undoCount, s.redoCount, normalizedLocale) : tr('现有 Futureox Design 画布及保存目标保持不变。')}</span>
        <div className="dialog-footer-end">
          <button type="button" disabled={state.pending} onClick={() => void close()}>{tr('关闭 Sketch 会话（有修改时确认放弃）')}</button>
        </div>
      </footer>
    </section>
  </div>
}
