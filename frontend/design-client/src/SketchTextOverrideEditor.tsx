import { useEffect, useState, useSyncExternalStore } from 'react'
import { AppSelect } from './AppSelect'
import type { SketchEditSession } from './sketch-edit-session'
import type { SketchSessionBridge, SketchSessionStatus } from './desktop'
import { SketchTextQuery } from './sketch-text-query'
import { parseSketchTextOverrideDraft, type SketchTextOverrideDraft } from './sketch-text-override-draft'
import { explicitOverrideLine, utf16Count, useProfessionalDialogText } from './professional-dialog-messages'
export function SketchTextOverrideEditor({ bridge, session, controller, selected, blocked }: { bridge: SketchSessionBridge; session: SketchSessionStatus; controller: SketchEditSession; selected: string; blocked: boolean }) {
  const { locale, tr } = useProfessionalDialogText()
  const [query] = useState(() => new SketchTextQuery(bridge))
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot)
  const [draft, setDraft] = useState<SketchTextOverrideDraft>({ targetPath: '', text: '', clearText: false })
  const [composing, setComposing] = useState(false)
  const key = JSON.stringify([session.owner, session.revision, selected])
  useEffect(() => { if (selected) void query.load(session.owner, session.revision, selected); return () => query.stop() }, [query, key])
  useEffect(() => { setDraft({ targetPath: state.path, text: state.value?.explicitText ?? '', clearText: false }) }, [state.path, state.value])
  const replacement = parseSketchTextOverrideDraft(selected, draft)
  const ready = !!state.value && state.value.targetPath === draft.targetPath
  if (!selected) return null
  return <fieldset className="dialog-card" disabled={blocked}>
    <legend>{tr('原生 Symbol 实例文本覆盖')}</legend>
    {state.targets === null ? <p className="dialog-status-note" role="status">{state.pending ? tr('正在查询本地原生文本目标…') : tr(state.error || '')}</p> : <>
      <label className="dialog-field"><span>{tr('原生文本目标')}</span><AppSelect
        ariaLabel={tr('原生文本目标')}
        value={state.path}
        options={[
          { value: '', label: tr('请选择目标') },
          ...state.targets.map(target => ({ value: target.targetPath, label: target.targetPath })),
        ]}
        onChange={value => { void query.selectPath(value) }}
      /></label>
      {!state.targets.length && <p className="dialog-status-note">{tr('当前本地主组件没有可枚举的文本目标。')}</p>}
      {state.pending && <p className="dialog-status-note" role="status">{tr('正在核对所选目标的原生记录…')}</p>}
      {state.error && <p role="alert">{tr(state.error)}</p>}
    </>}
    {state.value && <div className="dialog-status-note">
      <div>{explicitOverrideLine('本实例显式覆盖', state.value.explicitText, locale)}</div>
      <div>{explicitOverrideLine('主组件源文本', state.value.masterText, locale)}</div>
    </div>}
    <label className="dialog-field"><span>{tr('替换文本')}</span><textarea rows={2} disabled={!ready || state.pending} value={draft.text} maxLength={100000}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      onChange={event => setDraft(previous => ({ ...previous, text: event.target.value, clearText: false }))} /></label>
    {draft.text === '' && <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><input type="checkbox" disabled={!ready} checked={draft.clearText} onChange={event => setDraft(previous => ({ ...previous, clearText: event.target.checked }))} />{tr('明确将目标文本覆盖为空字符串')}</label>}
    <button type="button" className="dialog-btn" disabled={blocked || state.pending || !ready || composing || !replacement} onClick={() => { if (ready && replacement && !composing) void controller.setTextOverride(replacement.instanceId, replacement.targetPath, replacement.text) }}>
      {draft.text === '' ? tr('应用空文本覆盖') : tr('应用文本覆盖')}
    </button>
    <details className="dialog-details">
      <summary>{tr('文本覆盖说明')}</summary>
      <div className="dialog-details-body">
        <p>{tr('仅替换实例的 stringValue，不编辑主组件或富文本样式。目标由独立 Sketch 内核枚举，不接受文件路径。')}</p>
        {state.value && <p>{tr('这两项不是最终渲染继承值；嵌套实例的覆盖优先级尚未计算。输入框只载入本实例显式覆盖，未设置时保持空白。')}</p>}
        <p>{utf16Count(draft.text.length, locale)}</p>
        <p>{tr('查询失败不截断结果。切换图层或 revision 清空输入；同一 revision 写入失败保留输入。成功可撤销/重做。当前预览尚不绘制文本或 Symbol。')}</p>
      </div>
    </details>
  </fieldset>
}
