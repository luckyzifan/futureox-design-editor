import { ArrowUpDown, ChevronDown, Settings } from 'lucide-react'
import { NumericDraftControl } from './NumericDraftControl'
import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { AppSelect } from './AppSelect'
import { renameUsesNumbers, applyBatchRename, planBatchRename, type BatchRenameCase, type BatchRenameOptions } from './batch-rename'
import { batchRenameIsCurrent, batchRenameSnapshot, closeBatchRename, recordBatchRenameFormat, subscribeBatchRename, type BatchRenameSession } from './batch-rename-session'
import { primaryBackdropPress, modalKeyDown, modalPopoverOwnsNode } from './modal-keyboard'
import { useInterfacePreferences } from './interface-preference'
import { batchRenameHelp, batchRenameOverflow, batchRenameStatus, useProfessionalDialogText } from './professional-dialog-messages'
import './batch-rename-dialog.css'

type RenameField = 'renameTo' | 'prefix' | 'suffix' | 'replace'
type Caret = { start: number; end: number }
type SketchTokenGroup = 'name' | 'sequence' | 'size'

function reorderPreviewIds(ids: readonly string[], source: string, target: string) {
  const from = ids.indexOf(source), to = ids.indexOf(target)
  if (from < 0 || to < 0 || from === to) return [...ids]
  const next = [...ids]
  next.splice(from, 1)
  next.splice(to, 0, source)
  return next
}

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
  const en = locale === 'en'
  const tx = (zh: string, enText: string) => (en ? enText : zh)
  const isFigma = uiMode === 'figma'
  const isSketch = uiMode === 'sketch'
  const id = useId(), dialog = useRef<HTMLElement>(null), backdrop = useRef<HTMLDivElement>(null), first = useRef<HTMLInputElement>(null)
  const prefixRef = useRef<HTMLInputElement>(null), suffixRef = useRef<HTMLInputElement>(null), replaceRef = useRef<HTMLInputElement>(null)
  const caret = useRef<Record<RenameField, Caret | null>>({ renameTo: null, prefix: null, suffix: null, replace: null })
  const draggedId = useRef<string | null>(null)
  const [renameTo, setRenameTo] = useState(''), [prefix, setPrefix] = useState(''), [suffix, setSuffix] = useState(''), [find, setFind] = useState(''), [replace, setReplace] = useState('')
  const [filter, setFilter] = useState(''), [caseTransform, setCaseTransform] = useState<BatchRenameCase>('original')
  const [activeField, setActiveField] = useState<RenameField | 'find'>('renameTo')
  const [matchCase, setMatchCase] = useState(true), [useRegex, setUseRegex] = useState(false)
  const [numbered, setNumbered] = useState(false), [letterSequence, setLetterSequence] = useState(false), [letterDirection, setLetterDirection] = useState<'asc' | 'desc'>('asc')
  const [start, setStart] = useState('1'), [step, setStep] = useState('1'), [padding, setPadding] = useState('2')
  const [position, setPosition] = useState<'prefix' | 'suffix'>('suffix'), [separator, setSeparator] = useState(' '), [failure, setFailure] = useState('')
  const [order, setOrder] = useState<string[] | null>(null)
  const [showMoreOptions, setShowMoreOptions] = useState(false)
  const [matchOptionsOpen, setMatchOptionsOpen] = useState(false)
  const [openTokenGroup, setOpenTokenGroup] = useState<SketchTokenGroup | null>(null)
  const closing = useRef(false)
  const close = () => { if (!closing.current) { closing.current = true; closeBatchRename(editor) } }
  const readOnly = useEditorReadOnly(editor)
  const pageScope = session.scope === 'page'
  // In compact mode (More options collapsed), Match + Rename to maps directly to find + replace
  // when Replace is empty, matching native Figma 126 and Sketch 2026 two-field semantics.
  const renameActsAsReplace = !showMoreOptions && find.length > 0 && replace.length === 0 && renameTo.length > 0
  const effectiveRenameTo = renameActsAsReplace ? '' : renameTo
  const effectiveReplace = renameActsAsReplace ? renameTo : replace
  const hasNumberToken = renameUsesNumbers(uiMode, [effectiveRenameTo, prefix, suffix], find ? effectiveReplace : '', useRegex)
  const options = useMemo((): BatchRenameOptions => {
    const value: BatchRenameOptions = {
      renameTo: effectiveRenameTo,
      prefix,
      suffix,
      find,
      replace: effectiveReplace,
      matchCase,
      useRegex,
      tokenSyntax: uiMode,
    }
    if (filter) value.filter = filter
    if (caseTransform !== 'original') value.caseTransform = caseTransform
    if (numbered || hasNumberToken) value.numbering = {
      start: start.trim() ? Number(start) : NaN,
      step: numbered ? (step.trim() ? Number(step) : NaN) : 1,
      padding: numbered ? (padding.trim() ? Number(padding) : NaN) : 0,
      position: numbered ? position : 'suffix',
      separator: numbered ? separator : ' ',
    }
    if (letterSequence) value.alphabetical = { direction: letterDirection, uppercase: true, position, separator }
    return value
  }, [effectiveRenameTo, prefix, suffix, find, effectiveReplace, matchCase, useRegex, uiMode, numbered, hasNumberToken, start, step, padding, position, separator, filter, caseTransform, letterSequence, letterDirection])
  const basePreview = useMemo(() => {
    try {
      const plan = planBatchRename(session.document, session.pageId, session.selection, options)
      return { plan, error: '', changed: plan.entries.filter(entry => entry.from !== entry.to).length }
    } catch (error) { return { plan: null, error: error instanceof Error ? error.message : String(error), changed: 0 } }
  }, [session.document, session.pageId, session.selection, options])
  const baseIds = useMemo(() => basePreview.plan ? basePreview.plan.entries.map(entry => entry.id) : [], [basePreview])
  const displayedIds = useMemo(() => {
    if (!basePreview.plan) return []
    if (!order) return baseIds
    const available = new Set(baseIds)
    const kept = order.filter(nodeId => available.has(nodeId))
    const seen = new Set(kept)
    return [...kept, ...baseIds.filter(nodeId => !seen.has(nodeId))]
  }, [basePreview.plan, baseIds, order])
  const preview = useMemo(() => {
    if (!basePreview.plan) return basePreview
    try {
      const plan = planBatchRename(session.document, session.pageId, session.selection, { ...options, order: displayedIds })
      return { plan, error: '', changed: plan.entries.filter(entry => entry.from !== entry.to).length }
    } catch (error) { return { plan: null, error: error instanceof Error ? error.message : String(error), changed: 0 } }
  }, [basePreview, session.document, session.pageId, session.selection, options, displayedIds])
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
  useEffect(() => {
    setOpenTokenGroup(null)
    setMatchOptionsOpen(false)
  }, [uiMode])
  const stale = session.stale || !batchRenameIsCurrent(editor, session)
  const disabled = readOnly || stale
  const error = readOnly
    ? '当前文档为只读，无法执行批量重命名。'
    : stale
      ? '设计、页面或选区已变化。请关闭后重新打开批量重命名。'
      : preview.error || failure
  const shownError = error ? tr(error) : ''
  const rememberCaret = (field: RenameField) => (event: { currentTarget: HTMLInputElement }) => {
    const input = event.currentTarget
    caret.current[field] = { start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length }
  }
  const insertToken = (token: string) => {
    if (activeField === 'find') return
    if ((token === '%*' || token === '$&') && (activeField === 'prefix' || activeField === 'suffix')) {
      setActiveField('renameTo')
      setRenameTo(previous => previous.includes('%*') || previous.includes('$&') ? previous : (previous + token).slice(0, 200))
      setFailure('')
      return
    }
    const field = activeField
    const current = { renameTo, prefix, suffix, replace }[field]
    const input = { renameTo: first.current, prefix: prefixRef.current, suffix: suffixRef.current, replace: replaceRef.current }[field]
    const live = input && typeof document !== 'undefined' && document.activeElement === input && input.selectionStart !== null
      ? { start: input.selectionStart, end: input.selectionEnd ?? input.selectionStart } : caret.current[field]
    const startAt = live ? Math.max(0, Math.min(current.length, live.start)) : current.length
    const endAt = live ? Math.max(startAt, Math.min(current.length, live.end)) : current.length
    const next = (current.slice(0, startAt) + token + current.slice(endAt)).slice(0, 200)
    caret.current[field] = { start: Math.min(200, startAt + token.length), end: Math.min(200, startAt + token.length) }
    if (field === 'renameTo') setRenameTo(next)
    else if (field === 'prefix') setPrefix(next)
    else if (field === 'suffix') setSuffix(next)
    else setReplace(next)
    setOpenTokenGroup(null)
    setFailure('')
  }
  const reverseOrder = () => {
    if (displayedIds.length < 2) return
    setOrder([...displayedIds].reverse())
    setFailure('')
  }
  const movePreviewRow = (source: string, target: string) => {
    if (source === target) return
    setOrder(reorderPreviewIds(displayedIds, source, target))
    setFailure('')
  }
  const figmaPrimaryTokens = [
    ['$&', tx('当前名称', 'Current name')],
    ['$nn', tx('升序编号 ↑', 'Number ↑')],
    ['$NN', tx('降序编号 ↓', 'Number ↓')],
  ] as const
  const figmaExtraTokens = [
    ['$W', tx('宽度', 'Width')],
    ['$H', tx('高度', 'Height')],
  ] as const
  const sketchTokenGroups: readonly {
    id: SketchTokenGroup
    label: string
    items: readonly (readonly [string, string])[]
  }[] = [
    {
      id: 'name',
      label: tx('名称', 'Name'),
      items: [
        ['%*', tx('当前名称', 'Current name')],
        ['%*u%', tr('大写名称')],
        ['%*l%', tr('小写名称')],
        ['%p', tx('父级名称', 'Parent name')],
      ],
    },
    {
      id: 'sequence',
      label: tx('顺序', 'Sequence'),
      items: [
        ['%n', tx('升序编号 ↑', 'Number ↑')],
        ['%N', tx('降序编号 ↓', 'Number ↓')],
        ['%A', tr('字母 A–Z')],
        ['%Z', tr('字母 Z–A')],
      ],
    },
    {
      id: 'size',
      label: tx('尺寸', 'Dimensions'),
      items: [
        ['%w', tx('宽度', 'Width')],
        ['%h', tx('高度', 'Height')],
      ],
    },
  ]

  const renderPreviewTable = () => (
    preview.plan && (
      <div className="batch-rename-preview">
        <table>
          <thead>
            <tr>
              {isSketch ? (
                <>
                  <th scope="col">
                    <button
                      type="button"
                      className="batch-rename-sort-header"
                      data-testid="batch-rename-reverse"
                      aria-label={tr('反转顺序')}
                      title={tr('反转顺序')}
                      disabled={disabled || displayedIds.length < 2}
                      onClick={reverseOrder}
                    >
                      <span>{tx('之前', 'Before')}</span>
                      <ArrowUpDown size={12} aria-hidden="true" />
                    </button>
                  </th>
                  <th scope="col">{tx('之后', 'After')}</th>
                </>
              ) : (
                <>
                  <th scope="col">{tr('原名称')}</th>
                  <th scope="col">{tr('新名称')}</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {preview.plan.entries.slice(0, 200).map(entry => (
              <tr
                key={entry.id}
                data-node-id={entry.id}
                draggable={!disabled}
                className={entry.from !== entry.to ? 'is-changed' : undefined}
                title={tr('拖动以调整顺序')}
                onDragStart={event => {
                  draggedId.current = entry.id
                  if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', entry.id) }
                }}
                onDragOver={event => {
                  if (!draggedId.current) return
                  event.preventDefault()
                  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
                }}
                onDrop={event => {
                  event.preventDefault()
                  const source = draggedId.current || event.dataTransfer?.getData('text/plain')
                  draggedId.current = null
                  if (source) movePreviewRow(source, entry.id)
                }}
                onDragEnd={() => { draggedId.current = null }}
              >
                <td>{entry.from}</td>
                <td>{entry.to}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {preview.plan.entries.length > 200 && <p>{batchRenameOverflow(preview.plan.entries.length, locale)}</p>}
      </div>
    )
  )

  const renderMoreOptionsSection = () => (
    <div className="batch-rename-more">
      <button
        type="button"
        className="batch-rename-more-toggle"
        data-testid="batch-rename-more-toggle"
        aria-expanded={showMoreOptions}
        onClick={() => setShowMoreOptions(open => !open)}
      >
        <span>{showMoreOptions ? tx('收起更多选项', 'Hide more options') : tx('更多选项', 'More options')}</span>
        <ChevronDown size={12} className={showMoreOptions ? 'is-open' : undefined} aria-hidden="true" />
      </button>
      {showMoreOptions && (
        <div className="batch-rename-more-body" data-testid="batch-rename-more-body">
          <div className="batch-rename-fields">
            {isFigma && pageScope && (
              <label className="batch-rename-field-wide">
                {tr('过滤')}
                <input value={filter} maxLength={200} placeholder={tr('按现有名称筛选图层')}
                  onChange={event => { setFilter(event.target.value); setFailure('') }} />
              </label>
            )}
            <label>{tr('前缀')}<input ref={prefixRef} value={prefix} maxLength={200} onFocus={event => { setActiveField('prefix'); rememberCaret('prefix')(event) }} onBlur={rememberCaret('prefix')} onSelect={rememberCaret('prefix')}
              onChange={event => { setPrefix(event.target.value); rememberCaret('prefix')(event); setFailure('') }} /></label>
            <label>{tr('后缀')}<input ref={suffixRef} value={suffix} maxLength={200} onFocus={event => { setActiveField('suffix'); rememberCaret('suffix')(event) }} onBlur={rememberCaret('suffix')} onSelect={rememberCaret('suffix')}
              onChange={event => { setSuffix(event.target.value); rememberCaret('suffix')(event); setFailure('') }} /></label>
            <label className="batch-rename-field-wide">{tr('替换为')}<input ref={replaceRef} value={replace} maxLength={200} onFocus={event => { setActiveField('replace'); rememberCaret('replace')(event) }} onBlur={rememberCaret('replace')} onSelect={rememberCaret('replace')}
              onChange={event => { setReplace(event.target.value); rememberCaret('replace')(event); setFailure('') }} /></label>
          </div>
          {isFigma && (
            <div className="batch-rename-extra-tokens" role="group" aria-label={tx('更多占位符', 'More tokens')}>
              {figmaExtraTokens.map(([token, label]) => (
                <button type="button" key={token} aria-label={`${label} ${token}`} title={label}
                  disabled={activeField === 'find'} onClick={() => insertToken(token)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <p data-batch-rename-syntax-help>{tr(isSketch
            ? '重命名模板、前缀、后缀与替换栏支持 Sketch 占位符（%* 当前名称、%*u% 大写、%*l% 小写、%n 升序、%N 降序、%A/%Z 字母序列、%w/%h 尺寸、%p 父级）。查找和替换可区分大小写或使用正则表达式（$1 引用捕获组）。'
            : '重命名模板、前缀、后缀与替换栏支持 Figma 占位符（$& 当前名称、$n 升序、$N 降序、$W 宽度、$H 高度）。查找和替换可区分大小写或使用正则表达式（$1 引用捕获组）。')}</p>
          <div className="batch-rename-options">
            {isFigma && (
              <>
                <label className="batch-rename-toggle"><input type="checkbox" checked={matchCase} onChange={event => { setMatchCase(event.target.checked); setFailure('') }} />{tr('区分大小写')}</label>
                <label className="batch-rename-toggle"><input type="checkbox" checked={useRegex} onChange={event => { setUseRegex(event.target.checked); setFailure('') }} />{tr('正则表达式')}</label>
              </>
            )}
            <label className="batch-rename-toggle">{tr('大小写转换')}<AppSelect<BatchRenameCase> ariaLabel={tr('大小写转换')} disabled={disabled} value={caseTransform}
              options={[
                { value: 'original', label: tr('保持原样') },
                { value: 'uppercase', label: tr('大写') },
                { value: 'lowercase', label: tr('小写') },
                { value: 'titlecase', label: tr('首字母大写') },
              ]} onChange={next => { setCaseTransform(next); setFailure('') }} /></label>
          </div>
          <div className="batch-rename-options batch-rename-sequence-options">
            <label className="batch-rename-toggle"><input type="checkbox" checked={numbered} onChange={event => { setNumbered(event.target.checked); setFailure('') }} />{tr('添加连续编号')}</label>
            <label className="batch-rename-toggle"><input type="checkbox" aria-label={tr('添加字母序列')} checked={letterSequence} onChange={event => { setLetterSequence(event.target.checked); setFailure('') }} />{tr('字母序列')}</label>
          </div>
          {numbered && <div className="batch-rename-fields">
            {!isFigma && !hasNumberToken && <label>{tr('起始编号')}<NumericDraftControl min={0} max={Number.MAX_SAFE_INTEGER} value={start} onValue={value => { setStart(value); setFailure('') }} /></label>}
            <label>{tr('编号步长')}<NumericDraftControl min={Number.MIN_SAFE_INTEGER} max={Number.MAX_SAFE_INTEGER} value={step} onValue={value => { setStep(value); setFailure('') }} /></label>
            <label>{tr('最少位数')}<NumericDraftControl min={0} max={12} value={padding} onValue={value => { setPadding(value); setFailure('') }} /></label>
          </div>}
          {letterSequence && <div className="batch-rename-fields">
            <label>{tr('字母方向')}<AppSelect<'asc' | 'desc'> ariaLabel={tr('字母方向')} disabled={disabled} value={letterDirection}
              options={[{ value: 'asc', label: 'A–Z' }, { value: 'desc', label: 'Z–A' }]} onChange={next => { setLetterDirection(next); setFailure('') }} /></label>
          </div>}
          {(numbered || letterSequence) && <div className="batch-rename-fields">
            <label>{tr('编号位置')}<AppSelect<'prefix' | 'suffix'>
              ariaLabel={tr('编号位置')}
              disabled={disabled}
              value={position}
              options={[
                { value: 'suffix', label: tr('名称之后') },
                { value: 'prefix', label: tr('名称之前') },
              ]}
              onChange={next => setPosition(next)}
            /></label>
            <label>{tr('编号分隔符')}<input value={separator} maxLength={200} onChange={event => setSeparator(event.target.value)} /></label>
          </div>}
        </div>
      )}
    </div>
  )

  return createPortal(<div ref={backdrop} className="batch-rename-backdrop" onPointerDown={event => primaryBackdropPress(event, close)}
    onPointerUp={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <section
      ref={dialog}
      className={isFigma ? 'batch-rename-dialog batch-rename-figma' : 'batch-rename-dialog batch-rename-sketch'}
      data-ui-mode={uiMode}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-help`}
      tabIndex={-1}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          if (event.key === 'Enter') event.preventDefault()
          event.stopPropagation()
          return
        }
        if (event.key === 'Escape' && openTokenGroup !== null) {
          event.preventDefault()
          event.stopPropagation()
          setOpenTokenGroup(null)
          return
        }
        modalKeyDown(event, close)
      }}
    >
      <form onSubmit={event => {
        event.preventDefault()
        const plan = preview.plan
        if (editor.readOnly || closing.current || !plan || !preview.changed) return
        if (!batchRenameIsCurrent(editor, session)) { setFailure('重命名预览已过期，请重新打开'); return }
        const changedIds = plan.entries.filter(entry => entry.from !== entry.to).map(entry => entry.id)
        const result = editor.change('批量重命名', draft => applyBatchRename(draft, plan), undefined, changedIds)
        if (result.status === 'committed' || result.status === 'unchanged') { recordBatchRenameFormat(editor, options); close() }
        else setFailure(result.status === 'rejected' ? result.message : '请先结束当前编辑再重命名')
      }}>
        <header>
          <div>
            <h2 id={`${id}-title`}>{tr('批量重命名')}</h2>
            <p id={`${id}-help`}>{batchRenameHelp(session.selection.length, locale, pageScope)}</p>
          </div>
          <button type="button" aria-label={tr('关闭批量重命名')} onClick={close}>×</button>
        </header>

        {isFigma ? (
          <div className="batch-rename-content batch-rename-split-figma" data-testid="batch-rename-figma-split">
            <div className="batch-rename-preview-pane">
              <div className="batch-rename-preview-head">
                <h3>{tr('预览')}</h3>
                {preview.plan && (
                  <button
                    type="button"
                    className="batch-rename-reverse"
                    data-testid="batch-rename-reverse"
                    aria-label={tr('反转顺序')}
                    title={tr('反转顺序')}
                    disabled={disabled || displayedIds.length < 2}
                    onClick={reverseOrder}
                  >
                    {tr('反转顺序')}
                  </button>
                )}
              </div>
              {renderPreviewTable()}
            </div>
            <div className="batch-rename-controls-pane">
              <fieldset disabled={disabled}>
                <legend className="sr-only">{tr('名称规则')}</legend>
                <div className="batch-rename-fields batch-rename-figma-fields">
                  <label>
                    {tx('匹配（可选）', 'Match (optional)')}
                    <input
                      value={find}
                      maxLength={200}
                      placeholder={tx('匹配图层中的文字', 'Text to match')}
                      onFocus={() => setActiveField('find')}
                      onChange={event => { setFind(event.target.value); setFailure('') }}
                    />
                  </label>
                  <label className="batch-rename-field-wide">
                    {tr('重命名为')}
                    <input
                      ref={first}
                      value={renameTo}
                      maxLength={200}
                      placeholder={tr('留空保留原名（例如 $& $nn）')}
                      onFocus={event => { setActiveField('renameTo'); rememberCaret('renameTo')(event) }}
                      onBlur={rememberCaret('renameTo')}
                      onSelect={rememberCaret('renameTo')}
                      onChange={event => { setRenameTo(event.target.value); rememberCaret('renameTo')(event); setFailure('') }}
                    />
                  </label>
                </div>
                <div className="batch-rename-tokens" role="toolbar" aria-label={tr('插入名称格式')}>
                  {figmaPrimaryTokens.map(([token, label]) => (
                    <button
                      type="button"
                      key={token}
                      aria-label={`${label} ${token}`}
                      title={label}
                      disabled={activeField === 'find'}
                      onClick={() => insertToken(token)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="batch-rename-inline-start" data-testid="batch-rename-inline-start">
                  <label>
                    {tr('起始编号')}
                    <NumericDraftControl
                      min={0}
                      max={Number.MAX_SAFE_INTEGER}
                      value={start}
                      onValue={value => { setStart(value); setFailure('') }}
                    />
                  </label>
                </div>
                {renderMoreOptionsSection()}
              </fieldset>
            </div>
          </div>
        ) : (
          <div className="batch-rename-content batch-rename-sketch-body" data-testid="batch-rename-sketch-form">
            <fieldset disabled={disabled}>
              <legend className="sr-only">{tr('名称规则')}</legend>
              <div className="batch-rename-sketch-rows">
                <label className="batch-rename-sketch-row">
                  {tx('筛选', 'Filter')}
                  <input
                    value={filter}
                    maxLength={200}
                    placeholder={tr('按现有名称筛选图层')}
                    onChange={event => { setFilter(event.target.value); setFailure('') }}
                  />
                </label>
                <div className="batch-rename-sketch-match-wrap">
                  <label className="batch-rename-sketch-row">
                    {tx('匹配', 'Match')}
                    <input
                      value={find}
                      maxLength={200}
                      placeholder={tx('可选', 'Optional')}
                      onFocus={() => setActiveField('find')}
                      onChange={event => { setFind(event.target.value); setFailure('') }}
                    />
                  </label>
                  <button
                    type="button"
                    className={matchOptionsOpen || !matchCase || useRegex ? 'batch-rename-gear-btn is-active' : 'batch-rename-gear-btn'}
                    data-testid="batch-rename-match-options-toggle"
                    aria-expanded={matchOptionsOpen}
                    aria-label={tx('匹配选项', 'Match options')}
                    title={tx('区分大小写与正则表达式', 'Match case & regex')}
                    onClick={() => setMatchOptionsOpen(open => !open)}
                  >
                    <Settings size={13} aria-hidden="true" />
                  </button>
                </div>
                {matchOptionsOpen && (
                  <div className="batch-rename-match-popover" data-testid="batch-rename-match-options">
                    <label className="batch-rename-toggle">
                      <input type="checkbox" checked={matchCase} onChange={event => { setMatchCase(event.target.checked); setFailure('') }} />
                      {tr('区分大小写')}
                    </label>
                    <label className="batch-rename-toggle">
                      <input type="checkbox" checked={useRegex} onChange={event => { setUseRegex(event.target.checked); setFailure('') }} />
                      {tr('正则表达式')}
                    </label>
                  </div>
                )}
                <label className="batch-rename-sketch-row batch-rename-field-wide">
                  {tx('重命名', 'Rename')}
                  <input
                    ref={first}
                    value={renameTo}
                    maxLength={200}
                    placeholder={tr('留空保留原名（例如 %* %nn）')}
                    onFocus={event => { setActiveField('renameTo'); rememberCaret('renameTo')(event) }}
                    onBlur={rememberCaret('renameTo')}
                    onSelect={rememberCaret('renameTo')}
                    onChange={event => { setRenameTo(event.target.value); rememberCaret('renameTo')(event); setFailure('') }}
                  />
                </label>
              </div>
              <div className="batch-rename-tokens batch-rename-sketch-chips" role="toolbar" aria-label={tr('插入名称格式')}>
                {sketchTokenGroups.map(group => {
                  const isOpen = openTokenGroup === group.id
                  return (
                    <div className="batch-rename-token-group" key={group.id}>
                      <button
                        type="button"
                        className={isOpen ? 'batch-rename-token-chip is-open' : 'batch-rename-token-chip'}
                        data-testid={`batch-rename-chip-${group.id}`}
                        aria-haspopup="menu"
                        aria-expanded={isOpen}
                        disabled={activeField === 'find'}
                        onClick={() => setOpenTokenGroup(current => current === group.id ? null : group.id)}
                      >
                        <span>{group.label}</span>
                        <ChevronDown size={11} aria-hidden="true" />
                      </button>
                      {isOpen && (
                        <div className="batch-rename-token-menu" role="menu" aria-label={group.label}>
                          {group.items.map(([token, label]) => (
                            <button
                              type="button"
                              role="menuitem"
                              key={token}
                              aria-label={`${label} ${token}`}
                              onClick={() => insertToken(token)}
                            >
                              <span>{label}</span>
                              <code>{token}</code>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              {hasNumberToken && (
                <div className="batch-rename-inline-start" data-testid="batch-rename-inline-start">
                  <label>
                    {tr('起始编号')}
                    <NumericDraftControl min={0} max={Number.MAX_SAFE_INTEGER} value={start} onValue={value => { setStart(value); setFailure('') }} />
                  </label>
                  <p>{tr('应用于模板中的 $n / $N。').replaceAll('$', '%')}</p>
                </div>
              )}
              {renderMoreOptionsSection()}
            </fieldset>
            {renderPreviewTable()}
          </div>
        )}

        <footer>
          <p role={error ? 'alert' : 'status'} aria-live="polite">{shownError || batchRenameStatus(preview.changed, locale)}</p>
          <div>
            <button type="button" onClick={close}>{tr('取消')}</button>
            <button type="submit" disabled={disabled || !!preview.error || !preview.changed}>{tr('应用重命名')}</button>
          </div>
        </footer>
      </form>
    </section>
  </div>, document.body)
}
