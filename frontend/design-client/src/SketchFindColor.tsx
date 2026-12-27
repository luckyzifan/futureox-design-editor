import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { displayColorHex } from './color'
import { ColorSwatchPicker } from './ColorInput'
import { variableValue } from './design-system'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { isPlainKey, modalKeyDown, primaryBackdropPress, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'
import { availableSketchColor, colorPlan, documentColorChoices, replaceDocumentColors, type ColorChoice } from './sketch-find-color'
import { selectionColors, type SelectionColor } from './selection-colors'
import './sketch-variants.css'

type Draft = { value: string; percent: string; variable: string }
type RowKey = 'find' | 'replace'

function initialColorPercent(doc: DesignDocument, color?: SelectionColor): string {
  const first = color?.uses[0]
  if (!first) return '100'
  const node = doc.nodes[first.id]
  if (!node) return '100'
  const parts = first.path.split('.')
  parts.pop()
  let at: unknown = node
  for (const key of parts) at = at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined
  const opacity = at && typeof at === 'object' && typeof (at as { opacity?: unknown }).opacity === 'number'
    ? (at as { opacity: number }).opacity : undefined
  if (opacity === undefined || !Number.isFinite(opacity)) return '100'
  return String(Number((100 * Math.max(0, Math.min(1, opacity))).toFixed(2)))
}

function EmptyColorSlash() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" style={{ display: 'block' }}>
      <circle cx="11" cy="11" r="9.5" fill="var(--workspace-field, #f3f5f8)" stroke="var(--workspace-border, #c8ccd4)" strokeWidth="1.25" />
      <line x1="4.5" y1="17.5" x2="17.5" y2="4.5" stroke="#d94848" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

export function SketchFindColor({ editor, doc, close }: { editor: Editor; doc: DesignDocument; close: () => void }) {
  const readOnly = useEditorReadOnly(editor)
  const busy = useSyncExternalStore(
    editor.subscribe,
    () => editor.state.busy || editor.interactionActive,
    () => false,
  )
  const blocked = readOnly || busy
  const en = useInterfacePreferences().locale === 'en'
  const label = (zh: string, english: string) => en ? english : zh
  const title = label('查找并替换颜色', 'Find and Replace Color')
  const dialog = useRef<HTMLElement>(null)
  const findTriggerRef = useRef<HTMLButtonElement>(null)
  const replaceTriggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  useModalOwnership(dialog, findTriggerRef)

  const [find, setFind] = useState<Draft>(() => {
    const color = selectionColors(doc, editor.state.selection, true)[0]
    return {
      value: color?.color ?? '#000000',
      percent: initialColorPercent(doc, color),
      variable: color?.variable && doc.designSystem && availableSketchColor(doc.designSystem, color.variable) ? color.variable : '',
    }
  })
  // Match Sketch 2026: "Replace with" starts unset (empty slashed swatch)
  // rather than prefilling the Find color and showing 0 matches immediately.
  const [replace, setReplace] = useState<Draft>(() => ({ value: '', percent: '100', variable: '' }))
  const [all, setAll] = useState(false)
  const [preserve, setPreserve] = useState(false)
  const [openRow, setOpenRow] = useState<RowKey | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!openRow) return
    const onPointerDown = (event: Event) => {
      const target = event.target as Element | null
      if (!target) return
      if (popoverRef.current?.contains(target)) return
      if (findTriggerRef.current?.contains(target) || replaceTriggerRef.current?.contains(target)) return
      if (target.closest('.property-color-popover')) return
      setOpenRow(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [openRow])

  const system = doc.designSystem
  const vars = useMemo(
    () => Object.entries(system?.variables ?? {}).filter(([id]) => !!system && availableSketchColor(system, id)),
    [system],
  )
  const palette = useMemo(() => documentColorChoices(doc), [doc])
  const docColors = useMemo(() => palette.filter(item => !item.variable), [palette])

  const replaceUnset = !replace.value.trim() && !replace.variable
  const options = useMemo(() => {
    function choice({ value, percent, variable }: Draft, ignoreOpacity: boolean): ColorChoice {
      let resolvedColor = /^[0-9a-f]{6}$/i.test(value) ? '#' + value : value
      let resolvedVariable: string | undefined
      if (variable && system && availableSketchColor(system, variable)) {
        try {
          resolvedColor = String(variableValue(system, variable))
          resolvedVariable = variable
        } catch (err) {
          void err
        }
      }
      return {
        color: resolvedColor,
        opacity: ignoreOpacity ? 1 : /^\d+(\.\d+)?$/.test(percent) ? Number(percent) / 100 : NaN,
        variable: resolvedVariable,
      }
    }
    return { find: choice(find, all), replace: choice(replace, preserve), allOpacities: all, preserveOpacity: preserve }
  }, [system, find, replace, all, preserve])

  const { changes, skipped } = useMemo(
    () => (replaceUnset ? { changes: [], skipped: 0 } : colorPlan(doc, options)),
    [doc, options, replaceUnset],
  )
  // colorPlan treats an unparseable or out-of-range opacity as "nothing to
  // change", so surface the reason inline instead of a silent 0/0 status (#4731).
  const percentValid = (percent: string) => {
    const value = Number(percent)
    return /^\d+(\.\d+)?$/.test(percent) && value >= 0 && value <= 100
  }
  const findPercentValid = all || percentValid(find.percent)
  const replacePercentValid = preserve || percentValid(replace.percent)
  const percentInvalid = !findPercentValid || !replacePercentValid

  const apply = () => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive || replaceUnset || percentInvalid || !changes.length) return
    if (replaceDocumentColors(editor, doc, options)) close()
    else setError(true)
  }

  function swatchFill(colorValue: string, percent: string, ignoreOpacity: boolean): string {
    const display = displayColorHex(colorValue) || (/^#[0-9a-f]{6,8}$/i.test(colorValue) || /^color\(/i.test(colorValue.trim()) ? colorValue : '#000000')
    if (ignoreOpacity || !percentValid(percent)) return display
    const alpha = Math.max(0, Math.min(100, Number(percent)))
    if (alpha >= 100) return display
    return `color-mix(in srgb, ${display} ${alpha}%, transparent)`
  }

  function renderRow(rowKey: RowKey) {
    const search = rowKey === 'find'
    const caption = search ? label('查找', 'Find') : label('替换为', 'Replace with')
    const draft = search ? find : replace
    const set = search ? setFind : setReplace
    const patch = (data: Partial<Draft>) => {
      setError(false)
      set(v => ({ ...v, ...data }))
    }
    const resolvedColor = (search ? options.find : options.replace).color
    const isEmpty = !search && replaceUnset
    const isOpen = openRow === rowKey
    const triggerRef = search ? findTriggerRef : replaceTriggerRef
    const toggleLabel = search
      ? label('包括所有该颜色的不透明度', 'Include all opacities of this color')
      : label('保持原来的不透明度', 'Preserve original opacity')
    const displayHex = isEmpty ? '' : (displayColorHex(resolvedColor)?.toLowerCase() || resolvedColor)
    const activeDocKey = draft.variable
      ? `var:${draft.variable}`
      : `color:${/^#?[0-9a-f]{6}$/i.test(draft.value) ? '#' + draft.value.replace(/^#/, '').toLowerCase() : draft.value}`
    const pickerValue = displayColorHex(resolvedColor)
      || (/^#[0-9a-f]{6,8}$/i.test(resolvedColor) || /^color\(/i.test(resolvedColor.trim()) ? resolvedColor : '#000000')
    const opacityValid = search ? findPercentValid : replacePercentValid
    const ignoreOpacity = search ? all : preserve

    return (
      <div
        key={rowKey}
        className="sketch-find-row"
        data-row={rowKey}
        style={{
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: en ? '84px auto minmax(0, 1fr)' : '56px auto minmax(0, 1fr)',
          alignItems: 'center',
          gap: '10px',
          minHeight: '30px',
        }}
      >
        <span
          className="sketch-find-row-label"
          style={{ textAlign: 'right', fontSize: '12px', fontWeight: 500, color: 'var(--workspace-text)', whiteSpace: 'nowrap' }}
        >
          {caption}{en ? ':' : '：'}
        </span>
        <button
          ref={triggerRef}
          type="button"
          className="sketch-find-swatch-trigger"
          data-testid={search ? 'sketch-find-color-trigger' : 'sketch-replace-color-trigger'}
          data-empty-swatch={isEmpty ? 'true' : undefined}
          data-color={displayHex}
          aria-label={isEmpty
            ? label(`${caption}颜色（未设置）`, `${caption} color (not set)`)
            : label(`${caption}颜色 ${displayHex}`, `${caption} color ${displayHex}`)}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          title={isEmpty ? label('选择替换颜色', 'Choose replacement color') : displayHex}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            height: '28px',
            padding: '2px 7px 2px 3px',
            borderRadius: '14px',
            border: '1px solid var(--workspace-border, #d0d5dd)',
            background: 'var(--workspace-field, #f3f5f8)',
            color: 'var(--workspace-text)',
            cursor: 'pointer',
            flex: 'none',
          }}
          onClick={() => setOpenRow(current => (current === rowKey ? null : rowKey))}
        >
          {isEmpty ? (
            <EmptyColorSlash />
          ) : (
            <span
              aria-hidden="true"
              style={{
                width: '22px',
                height: '22px',
                borderRadius: '999px',
                background: swatchFill(resolvedColor, draft.percent, ignoreOpacity),
                boxShadow: 'inset 0 0 0 1px rgba(0, 0, 0, 0.16)',
                flex: 'none',
              }}
            />
          )}
          <span aria-hidden="true" style={{ fontSize: '9px', opacity: 0.65, lineHeight: 1 }}>▾</span>
        </button>
        <label
          className="sketch-find-toggle-row"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '7px',
            minHeight: '24px',
            margin: 0,
            fontSize: '12px',
            cursor: 'pointer',
            userSelect: 'none',
            minWidth: 0,
          }}
        >
          <input
            type="checkbox"
            role="switch"
            checked={ignoreOpacity}
            style={{ width: 24, minWidth: 24 }}
            onChange={e => (search ? setAll : setPreserve)(e.target.checked)}
          />
          <span>{toggleLabel}</span>
        </label>
        {isOpen && (
          <div
            ref={popoverRef}
            className="sketch-find-popover"
            role="dialog"
            aria-label={caption + label('颜色选择器', ' color picker')}
            data-testid={search ? 'sketch-find-color-popover' : 'sketch-replace-color-popover'}
            style={{
              position: 'absolute',
              top: 'calc(100% + 6px)',
              left: en ? '84px' : '56px',
              zIndex: 30,
              width: '272px',
              maxWidth: 'calc(100vw - 48px)',
              maxHeight: '270px',
              overflow: 'auto',
              padding: '10px',
              display: 'grid',
              gap: '8px',
              borderRadius: '10px',
              border: '1px solid var(--workspace-border, #d0d5dd)',
              background: 'var(--workspace-panel, #ffffff)',
              boxShadow: 'var(--workspace-shadow, 0 10px 28px rgba(0,0,0,0.18))',
              boxSizing: 'border-box',
            }}
          >
            <div
              className="sketch-find-popover-custom"
              style={{
                display: 'grid',
                gridTemplateColumns: '28px minmax(0, 1fr) 54px auto',
                gap: '5px',
                alignItems: 'center',
              }}
            >
              <ColorSwatchPicker
                label={caption + label('色板', ' swatch')}
                value={pickerValue}
                onChange={next => patch({ value: next, variable: '' })}
              />
              <input
                autoFocus
                aria-label={caption + label('颜色', ' color')}
                value={draft.variable ? resolvedColor : draft.value}
                placeholder={label('输入颜色值', 'Enter color')}
                spellCheck={false}
                style={{ minWidth: 0, height: '27px', padding: '0 6px', fontVariantNumeric: 'tabular-nums' }}
                onChange={e => patch({ value: e.target.value.trim(), variable: '' })}
              />
              <input
                aria-label={caption + label('不透明度', ' opacity')}
                value={draft.percent}
                inputMode="decimal"
                aria-invalid={!opacityValid || undefined}
                disabled={ignoreOpacity}
                style={{
                  minWidth: 0,
                  height: '27px',
                  padding: '0 6px',
                  fontVariantNumeric: 'tabular-nums',
                  ...(opacityValid ? {} : { border: '1px solid #b23b53' }),
                }}
                onChange={e => patch({ percent: e.target.value.trim().replace(/\s*%$/, '') })}
              />
              <span style={{ fontSize: '11.5px', color: 'var(--workspace-muted)' }}>%</span>
            </div>
            {!!vars.length && (
              <div style={{ display: 'grid', gap: '4px' }}>
                <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--workspace-muted)' }}>
                  {label('颜色变量', 'Color Variables')}
                </span>
                <div
                  role="listbox"
                  aria-label={caption + label('变量', ' variable')}
                  data-testid={search ? 'sketch-find-variable-menu' : 'sketch-replace-variable-menu'}
                  style={{ display: 'grid', gap: '2px', maxHeight: '108px', overflow: 'auto' }}
                >
                  <button
                    type="button"
                    role="option"
                    data-value=""
                    aria-selected={!draft.variable}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '7px',
                      width: '100%',
                      padding: '4px 6px',
                      border: 0,
                      borderRadius: '6px',
                      textAlign: 'left',
                      fontSize: '12px',
                      background: !draft.variable ? 'var(--workspace-selected, #ececfe)' : 'transparent',
                      color: 'inherit',
                      cursor: 'pointer',
                    }}
                    onClick={() => {
                      patch({ variable: '', value: resolvedColor })
                      setOpenRow(null)
                    }}
                  >
                    {label('自定义颜色', 'Custom Color')}
                  </button>
                  {vars.map(([id, v]) => {
                    let varColor = ''
                    try { if (system) varColor = String(variableValue(system, id)) } catch (err) { void err }
                    const varLabel = `${system?.collections[v.collection]?.name ?? ''} / ${v.name}`
                    const selected = draft.variable === id
                    return (
                      <button
                        key={id}
                        type="button"
                        role="option"
                        data-value={id}
                        aria-selected={selected}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '7px',
                          width: '100%',
                          padding: '4px 6px',
                          border: 0,
                          borderRadius: '6px',
                          textAlign: 'left',
                          fontSize: '12px',
                          background: selected ? 'var(--workspace-selected, #ececfe)' : 'transparent',
                          color: 'inherit',
                          cursor: 'pointer',
                        }}
                        onClick={() => {
                          patch({ variable: id, value: varColor })
                          setOpenRow(null)
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: '14px',
                            height: '14px',
                            borderRadius: '999px',
                            background: displayColorHex(varColor) || varColor || '#000000',
                            boxShadow: 'inset 0 0 0 1px rgba(0, 0, 0, 0.16)',
                            flex: 'none',
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{varLabel}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            {!!docColors.length && (
              <div style={{ display: 'grid', gap: '4px' }}>
                <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--workspace-muted)' }}>
                  {label('文档颜色', 'Document Colors')}
                </span>
                <div
                  role="listbox"
                  aria-label={caption + label('文档颜色', ' document color')}
                  data-testid={search ? 'sketch-find-document-color-menu' : 'sketch-replace-document-color-menu'}
                  style={{ display: 'grid', gap: '2px', maxHeight: '120px', overflow: 'auto' }}
                >
                  {docColors.map(item => {
                    const selected = activeDocKey === item.key
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="option"
                        data-value={item.key}
                        aria-selected={selected}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '7px',
                          width: '100%',
                          padding: '4px 6px',
                          border: 0,
                          borderRadius: '6px',
                          textAlign: 'left',
                          fontSize: '12px',
                          background: selected ? 'var(--workspace-selected, #ececfe)' : 'transparent',
                          color: 'inherit',
                          cursor: 'pointer',
                        }}
                        onClick={() => {
                          patch({ value: item.color, variable: item.variable ?? '' })
                          setOpenRow(null)
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: '14px',
                            height: '14px',
                            borderRadius: '4px',
                            background: displayColorHex(item.color) || item.color,
                            boxShadow: 'inset 0 0 0 1px rgba(0, 0, 0, 0.16)',
                            flex: 'none',
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return createPortal(
    <div className="modal-backdrop sketch-library-backdrop" onPointerDown={e => primaryBackdropPress(e, close)}>
      <section
        role="dialog"
        aria-label={title}
        aria-modal="true"
        tabIndex={-1}
        ref={dialog}
        className="remote-modal sketch-library-preview sketch-find-color"
        style={{
          width: 'min(392px, calc(100vw - 32px))',
          padding: '16px 18px',
          display: 'grid',
          gap: '10px',
          overflow: 'visible',
        }}
        onKeyDown={event => {
          if (openRow && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault()
            event.stopPropagation()
            const restore = openRow === 'find' ? findTriggerRef.current : replaceTriggerRef.current
            setOpenRow(null)
            restore?.focus({ preventScroll: true })
            return
          }
          modalKeyDown(event, close)
          if (!isPlainKey(event) || event.key !== 'Enter' || event.repeat) return
          const target = event.target as HTMLElement | null
          if (target?.closest?.('button,textarea,[role="listbox"]')) return
          event.preventDefault()
          apply()
        }}
      >
        <h2 style={{ margin: '0 0 2px', fontSize: '13.5px', fontWeight: 650 }}>{title}</h2>
        <div className="sketch-find-rows" style={{ display: 'grid', gap: '8px' }}>
          {renderRow('find')}
          {renderRow('replace')}
        </div>
        {percentInvalid && (
          <p className="sketch-find-percent-error" role="alert" style={{ margin: 0, fontSize: '11.5px' }}>
            {label('不透明度需为 0 到 100 的数字。', 'Opacity must be a number from 0 to 100.')}
          </p>
        )}
        <p role="status" style={{ margin: 0, fontSize: '11.5px', color: 'var(--workspace-muted)' }}>
          {replaceUnset
            ? label('请选择替换颜色。', 'Choose a replacement color.')
            : label(`将更改 ${changes.length} 处，跳过 ${skipped} 处。`, `Change ${changes.length} matches and skip ${skipped}.`)}
        </p>
        {error && (
          <p role="alert" style={{ margin: 0, fontSize: '11.5px' }}>
            {label('文档已变化或无法应用替换，请重试。', 'The document changed or could not be updated. Try again.')}
          </p>
        )}
        <div className="remote-actions" style={{ marginTop: '4px' }}>
          <button type="button" onClick={close}>{label('取消', 'Cancel')}</button>
          <button
            type="button"
            className="primary"
            disabled={blocked || replaceUnset || percentInvalid || !changes.length}
            onClick={apply}
          >
            {label('替换', 'Replace')}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
