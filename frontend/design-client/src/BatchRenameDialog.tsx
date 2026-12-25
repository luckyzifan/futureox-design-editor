import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { AppSelect } from './AppSelect'
import { applyBatchRename, planBatchRename, type BatchRenameOptions } from './batch-rename'
import { batchRenameIsCurrent, batchRenameSnapshot, closeBatchRename, recordBatchRenameFormat, subscribeBatchRename, type BatchRenameSession } from './batch-rename-session'
import { modalKeyDown, modalPopoverOwnsNode } from './modal-keyboard'
import { useInterfacePreferences } from './interface-preference'
import { batchRenameHelp, batchRenameOverflow, batchRenameStatus, useProfessionalDialogText } from './professional-dialog-messages'
import './batch-rename-dialog.css'

/** Mount once in the Forma editor. The shared rename command opens this host. */
export function BatchRenameDialog({ editor }: { editor: Editor }) {
  const subscribe = useMemo(() => (listener: () => void) => subscribeBatchRename(editor, listener), [editor])
  const snapshot = useMemo(() => () => batchRenameSnapshot(editor), [editor])
  const session = useSyncExternalStore(subscribe, snapshot)
  const mounted = useRef(0)
  useEffect(() => {
    const token = ++mounted.current
    return () => { queueMicrotask(() => { if (mounted.current === token) closeBatchRename(editor) }) }
  }, [editor])
  return session ? <RenamePreview key={session.id} editor={editor} session={session} /> : null
}
function RenamePreview({ editor, session }: { editor: Editor; session: BatchRenameSession }) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const id = useId(), dialog = useRef<HTMLElement>(null), backdrop = useRef<HTMLDivElement>(null), first = useRef<HTMLInputElement>(null)
  const [renameTo, setRenameTo] = useState(''), [prefix, setPrefix] = useState(''), [suffix, setSuffix] = useState(''), [find, setFind] = useState(''), [replace, setReplace] = useState('')
  const [activeField, setActiveField] = useState<'renameTo' | 'prefix' | 'suffix' | 'find' | 'replace'>('renameTo')
  const [matchCase, setMatchCase] = useState(true), [useRegex, setUseRegex] = useState(false)
  const [numbered, setNumbered] = useState(false), [start, setStart] = useState('1'), [step, setStep] = useState('1'), [padding, setPadding] = useState('2')
  const [position, setPosition] = useState<'prefix' | 'suffix'>('suffix'), [separator, setSeparator] = useState(' '), [failure, setFailure] = useState('')
  const closing = useRef(false)
  const close = () => { if (!closing.current) { closing.current = true; closeBatchRename(editor) } }
  const figmaNumberToken = uiMode === 'figma' && [renameTo, prefix, suffix, replace].some(value => /\$(?:n+|N+)/.test(value))
  const options = useMemo((): BatchRenameOptions => {
    const value: BatchRenameOptions = { renameTo, prefix, suffix, find, replace, matchCase, useRegex }
    if (numbered || figmaNumberToken) value.numbering = {
      start: start.trim() ? Number(start) : NaN,
      step: numbered ? (step.trim() ? Number(step) : NaN) : 1,
      padding: numbered ? (padding.trim() ? Number(padding) : NaN) : 0,
      position: numbered ? position : 'suffix',
      separator: numbered ? separator : ' ',
    }
    return value
  }, [renameTo, prefix, suffix, find, replace, matchCase, useRegex, numbered, figmaNumberToken, start, step, padding, position, separator])
  const preview = useMemo(() => {
    try {
      const plan = planBatchRename(session.document, session.pageId, session.selection, options)
      return { plan, error: '', changed: plan.entries.filter(entry => entry.from !== entry.to).length }
    } catch (error) { return { plan: null, error: error instanceof Error ? error.message : String(error), changed: 0 } }
  }, [session.document, session.pageId, session.selection, options])
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    const background = [...document.body.children].filter(element => element !== backdrop.current).map(element => ({ element, inert: element.getAttribute('inert') }))
    background.forEach(({ element }) => element.setAttribute('inert', ''))
    document.body.style.overflow = 'hidden'; first.current?.focus()
    const retainFocus = (event: FocusEvent) => {
      if (!(event.target instanceof Node)) return
      if (dialog.current?.contains(event.target) || modalPopoverOwnsNode(event.target)) return
      ;(first.current?.matches(':disabled') ? dialog.current : first.current)?.focus()
    }
    document.addEventListener('focusin', retainFocus)
    return () => {
      document.removeEventListener('focusin', retainFocus)
      background.forEach(({ element, inert }) => { if (inert === null) element.removeAttribute('inert'); else element.setAttribute('inert', inert) })
      document.body.style.overflow = overflow
      const target = previous?.isConnected && !previous.closest('[inert],[role="menu"],[role="dialog"]') && previous !== document.body ? previous : document.querySelector<HTMLElement>('[data-testid="canvas"]')
      target?.focus({ preventScroll: true })
    }
  }, [])
  const stale = session.stale || !batchRenameIsCurrent(editor, session)
  const error = stale ? '设计、页面或选区已变化。请关闭后重新打开批量重命名。' : preview.error || failure
  const shownError = error ? tr(error) : ''
  return createPortal(<div ref={backdrop} className="batch-rename-backdrop" onPointerDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }}
    onPointerUp={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <section ref={dialog} className="batch-rename-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-help`} tabIndex={-1}
      onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.stopPropagation(); return }; modalKeyDown(event, close) }}>
      <form onSubmit={event => {
        event.preventDefault()
        if (closing.current || !preview.plan || !preview.changed) return
        if (!batchRenameIsCurrent(editor, session)) { setFailure('重命名预览已过期，请重新打开'); return }
        const result = editor.change('批量重命名', draft => applyBatchRename(draft, preview.plan!), undefined, preview.plan.entries.map(entry => entry.id))
        if (result.status === 'committed' || result.status === 'unchanged') { recordBatchRenameFormat(editor, options); close() }
        else setFailure(result.status === 'rejected' ? result.message : '请先结束当前编辑再重命名')
      }}>
        <header><div><h2 id={`${id}-title`}>{tr('批量重命名')}</h2><p id={`${id}-help`}>{batchRenameHelp(session.selection.length, locale)}</p></div>
          <button type="button" aria-label={tr('关闭批量重命名')} onClick={close}>×</button></header>
        <div className="batch-rename-content">
          <fieldset disabled={stale}><legend>{tr('名称规则')}</legend><div className="batch-rename-fields">
            <label className="batch-rename-field-wide">{tr('重命名为')}<input ref={first} value={renameTo} maxLength={200}
              placeholder={tr(uiMode === 'sketch' ? '留空保留原名（例如 %* %nn）' : '留空保留原名（例如 $& $nn）')}
              onFocus={() => setActiveField('renameTo')} onChange={event => { setRenameTo(event.target.value); setFailure('') }} /></label>
            <label>{tr('前缀')}<input value={prefix} maxLength={200} onFocus={() => setActiveField('prefix')} onChange={event => { setPrefix(event.target.value); setFailure('') }} /></label>
            <label>{tr('后缀')}<input value={suffix} maxLength={200} onFocus={() => setActiveField('suffix')} onChange={event => { setSuffix(event.target.value); setFailure('') }} /></label>
            <label>{tr('查找文字')}<input value={find} maxLength={200} onFocus={() => setActiveField('find')} onChange={event => { setFind(event.target.value); setFailure('') }} /></label>
            <label>{tr('替换为')}<input value={replace} maxLength={200} onFocus={() => setActiveField('replace')} onChange={event => { setReplace(event.target.value); setFailure('') }} /></label>
          </div>
          <div className="batch-rename-tokens" role="toolbar" aria-label={tr('插入名称格式')}>
            {(uiMode === 'sketch'
              ? [['%*', locale === 'en' ? 'Current name' : '当前名称'], ['%n', locale === 'en' ? 'Number ↑' : '升序编号 ↑'], ['%N', locale === 'en' ? 'Number ↓' : '降序编号 ↓'],
                 ['%w', locale === 'en' ? 'Width' : '宽度'], ['%h', locale === 'en' ? 'Height' : '高度'], ['%p', locale === 'en' ? 'Parent name' : '父级名称']] as const
              : [['$&', locale === 'en' ? 'Current name' : '当前名称'], ['$n', locale === 'en' ? 'Number ↑' : '升序编号 ↑'], ['$N', locale === 'en' ? 'Number ↓' : '降序编号 ↓'],
                 ['$W', locale === 'en' ? 'Width' : '宽度'], ['$H', locale === 'en' ? 'Height' : '高度']] as const)
              .map(([token, label]) => <button type="button" key={token} aria-label={`${label} ${token}`} title={label}
                disabled={activeField === 'find'}
                onClick={() => {
                  if (activeField === 'find') return
                  const append = (previous: string) => (previous + token).slice(0, 200)
                  if ((token === '%*' || token === '$&') && (activeField === 'prefix' || activeField === 'suffix')) {
                    setActiveField('renameTo')
                    setRenameTo(previous => previous.includes('%*') || previous.includes('$&') ? previous : append(previous))
                  } else if (activeField === 'prefix') setPrefix(append)
                  else if (activeField === 'suffix') setSuffix(append)
                  else if (activeField === 'replace') setReplace(append)
                  else setRenameTo(append)
                  setFailure('')
                }}>{label}</button>)}
          </div>
          {figmaNumberToken && <div className="batch-rename-inline-start" data-testid="batch-rename-inline-start">
            <label>{tr('起始编号')}<input type="number" min={0} step={1} value={start}
              onChange={event => { setStart(event.target.value); setFailure('') }}
              onInput={event => { setStart(event.currentTarget.value); setFailure('') }} /></label>
            <p>{tr('应用于模板中的 $n / $N。')}</p>
          </div>}
          <p data-batch-rename-syntax-help>{tr(uiMode === 'sketch'
            ? '重命名模板、前缀、后缀与替换栏支持 Sketch 占位符（%* 当前名称、%n 升序、%N 降序、%w/%h 尺寸、%p 父级）。查找和替换可区分大小写或使用正则表达式（$1 引用捕获组）。'
            : '重命名模板、前缀、后缀与替换栏支持 Figma 占位符（$& 当前名称、$n 升序、$N 降序、$W 宽度、$H 高度）。查找和替换可区分大小写或使用正则表达式（$1 引用捕获组）。')}</p>
          <div className="batch-rename-options">
            <label className="batch-rename-toggle"><input type="checkbox" checked={matchCase} onChange={event => { setMatchCase(event.target.checked); setFailure('') }} />{tr('区分大小写')}</label>
            <label className="batch-rename-toggle"><input type="checkbox" checked={useRegex} onChange={event => { setUseRegex(event.target.checked); setFailure('') }} />{tr('正则表达式')}</label>
          </div>
          <label className="batch-rename-toggle"><input type="checkbox" checked={numbered} onChange={event => { setNumbered(event.target.checked); setFailure('') }} />{tr('添加连续编号')}</label>
          {numbered && <div className="batch-rename-fields">
            {!figmaNumberToken && <label>{tr('起始编号')}<input type="number" min={0} step={1} value={start} onChange={event => setStart(event.target.value)} /></label>}
            <label>{tr('编号步长')}<input type="number" step={1} value={step} onChange={event => setStep(event.target.value)} /></label>
            <label>{tr('最少位数')}<input type="number" min={0} max={12} step={1} value={padding} onChange={event => setPadding(event.target.value)} /></label>
            <label>{tr('编号位置')}<AppSelect<'prefix' | 'suffix'>
              ariaLabel={tr('编号位置')}
              disabled={stale}
              value={position}
              options={[
                { value: 'suffix', label: tr('名称之后') },
                { value: 'prefix', label: tr('名称之前') },
              ]}
              onChange={next => setPosition(next)}
            /></label>
            <label>{tr('编号分隔符')}<input value={separator} maxLength={200} onChange={event => setSeparator(event.target.value)} /></label>
          </div>}</fieldset>
          <h3>{tr('预览')}</h3>
          {preview.plan && <div className="batch-rename-preview"><table><thead><tr><th scope="col">{tr('原名称')}</th><th scope="col">{tr('新名称')}</th></tr></thead>
            <tbody>{preview.plan.entries.slice(0, 200).map(entry => <tr key={entry.id} data-node-id={entry.id} className={entry.from !== entry.to ? 'is-changed' : undefined}><td>{entry.from}</td><td>{entry.to}</td></tr>)}</tbody></table>
            {preview.plan.entries.length > 200 && <p>{batchRenameOverflow(preview.plan.entries.length, locale)}</p>}</div>}
        </div>
        <footer><p role={error ? 'alert' : 'status'} aria-live="polite">{shownError || batchRenameStatus(preview.changed, locale)}</p>
          <div><button type="button" onClick={close}>{tr('取消')}</button><button type="submit" disabled={stale || !!preview.error || !preview.changed}>{tr('应用重命名')}</button></div></footer>
      </form>
    </section>
  </div>, document.body)
}
