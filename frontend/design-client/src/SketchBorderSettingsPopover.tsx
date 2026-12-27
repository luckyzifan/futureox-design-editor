import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AnchoredMenu } from './anchored-menu'
import { AppSelect } from './AppSelect'
import { DraftInput } from './DraftInput'
import { SketchDashGapControls } from './SketchDashGapControls'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { UnitNumberField } from './UnitNumberField'
import type { Editor } from './engine'
import { isCompositionKey, menuOverlayOwnsEscape, modalPopoverOwnsNode } from './modal-keyboard'
import type { DesignNode, Stroke } from './model'
import { usePropertyText } from './property-interface-messages'

function CapIcon({ cap }: { cap: Stroke['cap'] }) {
  return (
    <svg viewBox="0 0 18 14" width="18" height="14" aria-hidden="true" focusable="false">
      <line
        x1="3"
        y1="7"
        x2="13"
        y2="7"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap={cap}
        strokeOpacity="0.28"
      />
      <line x1="3" y1="7" x2="13" y2="7" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="13" cy="7" r="1.6" fill="currentColor" />
    </svg>
  )
}

function JoinIcon({ join }: { join: Stroke['join'] }) {
  return (
    <svg viewBox="0 0 18 14" width="18" height="14" aria-hidden="true" focusable="false">
      <polyline
        points="4,11 4,4 14,4"
        fill="none"
        stroke="currentColor"
        strokeWidth="4.5"
        strokeLinejoin={join}
        strokeOpacity="0.28"
      />
      <polyline points="4,11 4,4 14,4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin={join} />
      <circle cx="4" cy="4" r="1.4" fill="currentColor" />
    </svg>
  )
}

const CAP_OPTIONS: readonly { value: Stroke['cap']; labelKey: string }[] = [
  { value: 'butt', labelKey: '平头' },
  { value: 'round', labelKey: '圆头' },
  { value: 'square', labelKey: '方头' },
]

const JOIN_OPTIONS: readonly { value: Stroke['join']; labelKey: string }[] = [
  { value: 'miter', labelKey: '尖角' },
  { value: 'round', labelKey: '圆角连接' },
  { value: 'bevel', labelKey: '斜角' },
]

const MARKER_OPTIONS = [
  ['none', '无'],
  ['arrow', '线条箭头'],
  ['triangle', '实心三角'],
  ['reversed-triangle', '反向三角'],
  ['circle', '实心圆'],
  ['open-circle', '空心圆'],
  ['diamond', '实心菱形'],
  ['square', '实心方形'],
  ['open-square', '空心方形'],
  ['bar', '垂线'],
] as const

export function SketchBorderSettingsPopover({
  anchor,
  editor,
  node,
  strokeIndex,
  onSelectIndex,
  styleScale,
  styleDescription,
  disabled,
  update,
  onClose,
}: {
  anchor: HTMLElement | null
  editor: Editor
  node: DesignNode
  strokeIndex: number
  onSelectIndex: (index: number) => void
  styleScale: number
  styleDescription?: string
  disabled: boolean
  update: (fn: Parameters<Editor['updateProperties']>[1], label?: string) => void
  onClose: () => void
}) {
  const { tr } = usePropertyText()
  const popoverRef = useRef<HTMLDivElement>(null)
  const index = Math.min(Math.max(0, strokeIndex), Math.max(0, node.strokes.length - 1))
  const st = node.strokes[index]

  useEffect(() => {
    if (!st) onClose()
  }, [st, onClose])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (anchor?.contains(target) || popoverRef.current?.contains(target) || modalPopoverOwnsNode(target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      if (menuOverlayOwnsEscape()) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      anchor?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [anchor, onClose])

  if (!anchor || !st || typeof document === 'undefined') return null

  const rawMiter = st.miterLimit ?? 4

  return createPortal(
    <AnchoredMenu
      anchor={anchor}
      menuRef={popoverRef}
      className="sketch-border-settings-popover"
      prefer="below"
      role="dialog"
      label={tr('边框设置')}
    >
      <div className="sketch-border-settings-body" data-testid="sketch-border-settings-popover" data-ui-mode="sketch">
        <div className="sketch-border-settings-header">
          <h4>{tr('边框设置')}</h4>
          {node.strokes.length > 1 && (
            <div className="sketch-border-settings-tabs" role="tablist" aria-label={tr('边框')}>
              {node.strokes.map((entry, idx) => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === index}
                  onClick={() => onSelectIndex(idx)}
                >
                  {idx + 1}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="sketch-border-settings-row">
          <span className="sketch-border-settings-label">{tr('端点')}</span>
          <div
            className="sketch-border-segmented"
            role="radiogroup"
            aria-label={tr('端点')}
            data-testid="sketch-border-cap-segmented"
          >
            {CAP_OPTIONS.map(option => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={st.cap === option.value}
                aria-label={tr(option.labelKey)}
                title={tr(option.labelKey)}
                disabled={disabled}
                data-value={option.value}
                onClick={() => update(target => {
                  if (target.strokes[index]) target.strokes[index].cap = option.value
                }, '修改边框端点')}
              >
                <CapIcon cap={option.value} />
              </button>
            ))}
          </div>
        </div>

        <div className="sketch-border-settings-row">
          <span className="sketch-border-settings-label">{tr('节点')}</span>
          <div
            className="sketch-border-segmented"
            role="radiogroup"
            aria-label={tr('节点')}
            data-testid="sketch-border-join-segmented"
          >
            {JOIN_OPTIONS.map(option => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={st.join === option.value}
                aria-label={tr(option.labelKey)}
                title={tr(option.labelKey)}
                disabled={disabled}
                data-value={option.value}
                onClick={() => update(target => {
                  if (target.strokes[index]) target.strokes[index].join = option.value
                }, '修改边框连接')}
              >
                <JoinIcon join={option.value} />
              </button>
            ))}
          </div>
        </div>

        {st.join === 'miter' && (
          <div className="sketch-border-settings-miter">
            <label className="number-field">
              <span className="number-scrub static" aria-hidden="true">{tr('尖角')}</span>
              <DraftInput
                aria-label={tr('尖角限制')}
                placeholder={tr('尖角限制')}
                inputMode="decimal"
                disabled={disabled}
                value={String(rawMiter)}
                validate={raw => {
                  const trimmed = raw.trim()
                  const num = Number(trimmed)
                  return trimmed !== '' && Number.isFinite(num) && num >= 1 && num <= 1000
                }}
                onCommit={raw => update(target => {
                  const num = Number(raw.trim())
                  if (target.strokes[index] && Number.isFinite(num) && num >= 1 && num <= 1000) {
                    if (num === 4) delete target.strokes[index].miterLimit
                    else target.strokes[index].miterLimit = num
                  }
                }, '修改尖角限制')}
              />
            </label>
          </div>
        )}

        <div className="sketch-border-settings-section">
          {styleDescription && <small title={tr(styleDescription)}>{tr('虚线：最大缩放系数换算')}</small>}
          <SketchDashGapControls
            disabled={disabled}
            dash={st.dash}
            unitScale={styleScale}
            description={styleDescription}
            onChange={value => {
              if (!disabled) update(target => { if (target.strokes[index]) target.strokes[index].dash = value }, '修改虚线')
            }}
          />
          <label className="check-row sketch-stack-switch">
            <input
              type="checkbox"
              role="switch"
              aria-label={tr('在拐角居中')}
              disabled={disabled}
              checked={!!st.centerDashes}
              onChange={event => update(target => {
                if (target.strokes[index]) target.strokes[index].centerDashes = event.target.checked
              }, '在拐角居中')}
            />
            {tr('在拐角居中')}
          </label>
          <UnitNumberField
            unitDescription={styleDescription}
            historyLabel="虚线偏移"
            diagnosticFamily={2}
            unit="length"
            unitScale={styleScale}
            label={tr('虚线偏移')}
            disabled={disabled}
            value={st.dashOffset || 0}
            min={-1e7}
            max={1e7}
            onChange={value => update(target => {
              if (target.strokes[index]) target.strokes[index].dashOffset = value
            })}
          />
        </div>

        {['line', 'vector'].includes(node.kind) && (
          <div className="field-grid stroke-marker-fields sketch-border-settings-markers">
            {(['startMarker', 'endMarker'] as const).map(field => (
              <label key={field}>
                {field === 'startMarker' ? tr('起点') : tr('终点')}
                <AppSelect<NonNullable<Stroke[typeof field]>>
                  ariaLabel={tr(field === 'startMarker' ? '起点箭头' : '终点箭头')}
                  disabled={disabled}
                  value={st[field] ?? 'none'}
                  options={MARKER_OPTIONS.map(([val, labelKey]) => ({ value: val, label: tr(labelKey) }))}
                  onChange={marker => update(target => { if (target.strokes[index]) target.strokes[index][field] = marker })}
                />
              </label>
            ))}
            <button
              type="button"
              className="stroke-marker-swap"
              disabled={disabled}
              aria-label={tr('交换起点终点箭头')}
              title={tr('交换起点终点箭头')}
              onClick={() => update(target => {
                if (!target.strokes[index]) return
                const start = target.strokes[index].startMarker
                const end = target.strokes[index].endMarker
                if (end && end !== 'none') target.strokes[index].startMarker = end
                else delete target.strokes[index].startMarker
                if (start && start !== 'none') target.strokes[index].endMarker = start
                else delete target.strokes[index].endMarker
              }, '交换起点终点箭头')}
            >
              ⇄
            </button>
          </div>
        )}

        <div className="sketch-border-settings-profile">
          <StrokeProfilePanel n={node} index={index} editor={editor} update={update} />
        </div>
      </div>
    </AnchoredMenu>,
    document.body,
  )
}
