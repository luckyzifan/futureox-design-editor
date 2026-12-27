import { useState, type ReactNode } from 'react'
import { Eye, EyeOff, SlidersHorizontal } from 'lucide-react'
import type { Editor } from './engine'
import { ColorInput } from './ColorInput'
import { DraftInput } from './DraftInput'
import { pageShowsBackgroundInExports, setPageShowsBackgroundInExports } from './export-metadata'
import { usePropertyText } from './property-interface-messages'

const DECIMAL_OPACITY = /^(?:\d+(?:\.\d*)?|\.\d+)$/

function isEnglishLocale(locale: string | undefined): boolean {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('en')
}

export function FigmaPageBackgroundSection({
  editor,
  pageId,
  background,
}: {
  editor: Editor
  pageId: string
  background: string
}) {
  const { locale, tr } = usePropertyText()
  const en = isEnglishLocale(locale)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const hiddenBg = background === 'transparent' || background === '#00000000'
  const hexMatch = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(background)
  const bgAlpha = hiddenBg ? 0 : hexMatch?.[2] ? Math.round((parseInt(hexMatch[2], 16) / 255) * 100) : 100
  const bgBase = hexMatch ? `#${hexMatch[1]}` : '#f5f5f5'
  const opacityLabel = en ? 'Background opacity %' : '页面背景不透明度 %'
  const toggleLabel = hiddenBg
    ? (en ? 'Show page background' : '显示画布背景')
    : (en ? 'Hide page background' : '隐藏画布背景')
  const exportLabel = en ? 'Show in exports' : '在导出中显示'
  const optionsLabel = en ? 'Page background options' : '页面背景选项'
  return (
    <section data-property-section="page">
      <h3>
        {tr('页面')}
        <button
          type="button"
          className="icon-btn figma-page-options-toggle"
          data-testid="page-bg-options-toggle"
          aria-label={optionsLabel}
          title={optionsLabel}
          aria-expanded={optionsOpen}
          onClick={() => setOptionsOpen(current => !current)}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
        </button>
      </h3>
      <div className="paint-row figma-page-bg-row" data-testid="figma-page-bg-row">
        <ColorInput
          label={tr('页面背景')}
          value={hiddenBg ? '#f5f5f5' : background}
          editableHex
          onChange={color =>
            editor.change('页面背景', d => {
              const targetPage = d.pages.find(p => p.id === pageId)
              if (targetPage) targetPage.background = color
            })
          }
        />
        <span className="paint-inline-alpha figma-page-bg-alpha">
          <DraftInput
            aria-label={opacityLabel}
            diagnosticFamily={10}
            value={String(bgAlpha)}
            inputMode="decimal"
            onFocus={event => event.currentTarget.select()}
            normalize={value => {
              const raw = value.trim().replace(/%$/, '').trim()
              return DECIMAL_OPACITY.test(raw) ? String(Number(raw)) : raw
            }}
            validate={value => DECIMAL_OPACITY.test(value) && Number(value) >= 0 && Number(value) <= 100}
            onCommit={value =>
              editor.change('页面背景', d => {
                const targetPage = d.pages.find(p => p.id === pageId)
                if (!targetPage) return
                const clamped = Math.max(0, Math.min(100, Math.round(Number(value))))
                targetPage.background = clamped >= 100
                  ? bgBase
                  : `${bgBase}${Math.round((clamped / 100) * 255).toString(16).padStart(2, '0')}`
              })
            }
          />
          <span aria-hidden="true">%</span>
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-pressed={hiddenBg}
          onClick={() =>
            editor.change('页面背景', d => {
              const targetPage = d.pages.find(p => p.id === pageId)
              if (targetPage) targetPage.background = hiddenBg ? '#f5f5f5' : '#00000000'
            })
          }
        >
          {hiddenBg ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
        </button>
      </div>
      {optionsOpen && (
        <label className="check-row figma-page-export-check" data-testid="page-show-in-exports">
          <input
            type="checkbox"
            checked={pageShowsBackgroundInExports(editor.state.doc, pageId)}
            aria-label={exportLabel}
            onChange={event => {
              const checked = event.currentTarget.checked
              editor.change('导出中显示页面背景', d => {
                setPageShowsBackgroundInExports(d, pageId, checked)
              })
            }}
          />
          <span>{exportLabel}</span>
        </label>
      )}
    </section>
  )
}

export function FigmaStrokeBlock({
  paintRow,
  alignSelect,
  weightField,
  individualToggle,
  hasAdvancedStroke,
  advancedStrokeBody,
}: {
  paintRow: ReactNode
  alignSelect: ReactNode
  weightField: ReactNode
  individualToggle?: ReactNode
  hasAdvancedStroke: boolean
  advancedStrokeBody: ReactNode
}) {
  const { locale } = usePropertyText()
  const en = isEnglishLocale(locale)
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  const open = manualOpen ?? hasAdvancedStroke
  const advancedLabel = en ? 'Advanced stroke' : '高级描边选项'
  return (
    <div className="property-card figma-stroke-block">
      {paintRow}
      <div className="field-grid figma-stroke-primary-grid">
        {alignSelect}
        {weightField}
        {individualToggle}
        <button
          type="button"
          className="figma-stroke-advanced-toggle"
          data-testid="figma-stroke-advanced-toggle"
          aria-label={advancedLabel}
          title={advancedLabel}
          aria-expanded={open}
          aria-pressed={open}
          onClick={() => setManualOpen(current => !(current ?? hasAdvancedStroke))}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="figma-stroke-advanced-body" data-testid="figma-stroke-advanced-body">
          {advancedStrokeBody}
        </div>
      )}
    </div>
  )
}
