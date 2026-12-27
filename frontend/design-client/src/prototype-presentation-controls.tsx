/** Extracted presentation controls (sidebar with flow descriptions, background
 * color picker alongside the 5 presets, and keyboard modifier toggle chips). */
import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Play, RotateCcw } from 'lucide-react'
import { AppSelect } from './AppSelect'
import { ColorSwatchPicker } from './ColorInput'
import { desktopBridge } from './desktop'
import type { InterfaceLocale } from './interface-preference'
import { normalizeSafePrototypeUrl, type PrototypePendingLink } from './prototype'
import { PRESENTATION_BACKDROPS, type PresentationBackdropId } from './prototype-device'
import type { PrototypeFlow } from './prototype-flows'
import {
  KEY_MODIFIER_LABELS,
  PROTOTYPE_KEY_MODIFIERS,
  splitPrototypeKey,
  togglePrototypeKeyModifier,
  type PrototypeKeyModifier,
} from './prototype-key-bindings'
import { playerText } from './prototype-player-text'

const HEX6 = /^#?([0-9a-f]{6})$/i
const HEX3 = /^#?([0-9a-f]{3})$/i

export function normalizeHexBackdropColor(raw: string): string | null {
  const trimmed = raw.trim()
  const full = HEX6.exec(trimmed)
  if (full) return `#${full[1]}`.toLowerCase()
  const short = HEX3.exec(trimmed)
  if (short) {
    const [r, g, b] = short[1]
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return null
}

export function stageToneForBackdrop(
  preset: PresentationBackdropId,
  customColor: string | null,
): 'dark' | 'light' {
  const normalized = customColor ? normalizeHexBackdropColor(customColor) : null
  if (normalized) {
    const r = parseInt(normalized.slice(1, 3), 16)
    const g = parseInt(normalized.slice(3, 5), 16)
    const b = parseInt(normalized.slice(5, 7), 16)
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 >= 0.55 ? 'light' : 'dark'
  }
  return preset === 'light' || preset === 'white' ? 'light' : 'dark'
}

export function PrototypeStageBackgroundControl({
  locale,
  stageBackdrop,
  customStageColor,
  onSelectPreset,
  onChangeCustomColor,
}: {
  locale: InterfaceLocale
  stageBackdrop: PresentationBackdropId
  customStageColor: string | null
  onSelectPreset: (next: PresentationBackdropId) => void
  onChangeCustomColor: (hex: string | null) => void
}) {
  const presetColor = PRESENTATION_BACKDROPS.find(item => item.id === stageBackdrop)?.color || '#1e1e1e'
  const pickerValue = normalizeHexBackdropColor(customStageColor ?? '') ?? presetColor
  const [hexDraft, setHexDraft] = useState(customStageColor ?? pickerValue)
  useEffect(() => {
    setHexDraft(customStageColor ?? pickerValue)
  }, [customStageColor, pickerValue])
  const isEnglish = locale === 'en'
  return (
    <div className="prototype-option-field prototype-stage-bg-field">
      <label className="prototype-option-field">
        <span>{playerText.background[locale]}</span>
        <AppSelect
          ariaLabel={playerText.stageBackground[locale]}
          triggerTestId="prototype-stage-background"
          menuTestId="prototype-stage-background-menu"
          value={stageBackdrop}
          options={PRESENTATION_BACKDROPS.map(item => ({
            value: item.id,
            label: isEnglish ? item.en : item.zh,
          }))}
          onChange={next => {
            onChangeCustomColor(null)
            onSelectPreset(next)
          }}
        />
      </label>
      <label className="prototype-option-field prototype-custom-bg-picker">
        <span>{playerText.customBackgroundColor[locale]}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <ColorSwatchPicker
            testId="prototype-stage-custom-color"
            label={playerText.customBackgroundColor[locale]}
            value={pickerValue}
            onChange={color => {
              const normalized = normalizeHexBackdropColor(color)
              if (normalized) {
                setHexDraft(normalized)
                onChangeCustomColor(normalized)
              }
            }}
          />
          <input
            type="text"
            data-testid="prototype-stage-custom-color-hex"
            aria-label={`${playerText.customBackgroundColor[locale]} HEX`}
            value={hexDraft}
            style={{ width: 74, fontFamily: 'monospace', fontSize: 11 }}
            onChange={event => {
              const raw = event.currentTarget.value
              setHexDraft(raw)
              const normalized = normalizeHexBackdropColor(raw)
              if (normalized) onChangeCustomColor(normalized)
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                setHexDraft(customStageColor ?? pickerValue)
                event.currentTarget.blur()
              }
            }}
            onBlur={() => setHexDraft(customStageColor ?? pickerValue)}
          />
        </span>
      </label>
    </div>
  )
}

export function PrototypeFlowsSidebar({
  locale,
  pageFlows,
  steppableFrames,
  current,
  onSelectFrame,
}: {
  locale: InterfaceLocale
  pageFlows: readonly PrototypeFlow[]
  steppableFrames: ReadonlyArray<{ id: string; name?: string }>
  current: string
  onSelectFrame: (id: string) => void
}) {
  return (
    <aside className="prototype-flows-sidebar" data-testid="prototype-flows-sidebar" aria-label={playerText.flowsAndFrames[locale]}>
      {pageFlows.length > 0 && (
        <section>
          <h4>{playerText.flows[locale]}</h4>
          {pageFlows.map(flow => (
            <div key={flow.id || flow.startNode} className="prototype-flow-entry">
              <button
                type="button"
                className={current === flow.startNode ? 'active' : undefined}
                onClick={() => onSelectFrame(flow.startNode)}
              >
                <Play size={12} />
                <span>{flow.name}</span>
              </button>
              {flow.description?.trim() && (
                <p
                  className="prototype-flow-description"
                  data-testid="prototype-flow-description"
                  data-flow-id={flow.id || flow.startNode}
                  style={{ margin: '2px 8px 6px 24px', fontSize: 11, opacity: 0.78, lineHeight: 1.4, whiteSpace: 'pre-wrap' }}
                >
                  {flow.description.trim()}
                </p>
              )}
            </div>
          ))}
        </section>
      )}
      <section>
        <h4>{playerText.frames[locale]} ({steppableFrames.length})</h4>
        {steppableFrames.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            className={current === item.id ? 'active' : undefined}
            onClick={() => onSelectFrame(item.id)}
          >
            <span className="prototype-frame-index">{idx + 1}</span>
            <span>{item.name || `${playerText.frame[locale]} ${idx + 1}`}</span>
          </button>
        ))}
      </section>
    </aside>
  )
}

export function PrototypeKeyModifierChips({
  currentKey,
  disabled,
  onChange,
}: {
  currentKey: string | undefined
  disabled: boolean
  onChange: (nextKey: string) => void
}) {
  const effectiveKey = currentKey?.trim() ? currentKey : 'Enter'
  const isGamepad = effectiveKey.startsWith('Gamepad:')
  const split = isGamepad ? undefined : splitPrototypeKey(effectiveKey)
  const active = new Set<PrototypeKeyModifier>(split?.modifiers ?? [])
  return (
    <div
      className="prototype-key-modifiers"
      data-testid="prototype-key-modifiers"
      style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}
    >
      {PROTOTYPE_KEY_MODIFIERS.map(mod => {
        const pressed = active.has(mod)
        return (
          <button
            key={mod}
            type="button"
            data-testid={`prototype-key-mod-${mod.toLowerCase()}`}
            aria-pressed={pressed}
            aria-label={mod}
            disabled={disabled || isGamepad}
            style={{
              padding: '1px 5px',
              fontSize: 11,
              borderRadius: 4,
              border: '1px solid currentColor',
              opacity: isGamepad ? 0.35 : pressed ? 1 : 0.55,
              fontWeight: pressed ? 600 : 400,
            }}
            onClick={() => {
              const next = togglePrototypeKeyModifier(effectiveKey, mod)
              if (next) onChange(next)
            }}
          >
            {KEY_MODIFIER_LABELS[mod]}
          </button>
        )
      })}
    </div>
  )
}

export function PrototypeLinkConfirmBanner({
  pendingLink,
  tr,
  onClear,
  onError,
  onOpenExternalLink,
}: {
  pendingLink: PrototypePendingLink
  tr: (zh: string) => string
  onClear: () => void
  onError: (message: string) => void
  onOpenExternalLink?: (link: { url: string; openInNewTab: boolean }) => void
}) {
  return (
    <div
      role="region"
      aria-label={tr('外部链接确认')}
      data-testid="prototype-open-link-prompt"
      className="prototype-link-confirm"
      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#fefce8', color: '#20202b', borderBottom: '1px solid #fde047', fontSize: 13 }}
    >
      <span>{tr('即将打开外部链接：')}<code>{pendingLink.url}</code></span>
      <button
        type="button"
        onClick={() => {
          onClear()
          const safe = normalizeSafePrototypeUrl(pendingLink.url)
          if (!safe) { onError(tr('外部链接仅支持 http、https 或 mailto 协议')); return }
          const bridgeOpen = desktopBridge()?.openExternalLink
          if (onOpenExternalLink) {
            onOpenExternalLink({ url: safe, openInNewTab: pendingLink.openInNewTab })
          } else if (bridgeOpen) {
            void bridgeOpen({ url: safe }).then(res => {
              if (res.status !== 'ok' && res.status !== 'cancelled') onError(tr(res.message) || tr('无法打开外部链接'))
            }).catch(() => onError(tr('无法打开外部链接')))
          } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(safe, pendingLink.openInNewTab ? '_blank' : '_self', 'noopener,noreferrer')
          }
        }}
      >
        {tr('打开链接')}
      </button>
      <button type="button" onClick={onClear}>
        {tr('取消')}
      </button>
    </div>
  )
}

export function PrototypePresentFooter({
  locale,
  tr,
  canStepPrev,
  canStepNext,
  currentFrameIndex,
  totalFrames,
  onStep,
  onRestart,
}: {
  locale: InterfaceLocale
  tr: (zh: string) => string
  canStepPrev: boolean
  canStepNext: boolean
  currentFrameIndex: number
  totalFrames: number
  onStep: (delta: -1 | 1) => void
  onRestart: () => void
}) {
  return (
    <footer className="prototype-present-footer">
      <div className="prototype-footer-pill">
        <button
          type="button"
          className="prototype-icon-btn"
          data-testid="prototype-prev-frame"
          disabled={!canStepPrev}
          aria-label={playerText.previousFrame[locale]}
          title={`${playerText.previousFrame[locale]} (←)`}
          onClick={() => onStep(-1)}
        >
          <ChevronLeft size={16} />
        </button>
        <span className="prototype-frame-counter" data-testid="prototype-frame-counter">
          {currentFrameIndex >= 0 ? currentFrameIndex + 1 : 1} / {Math.max(1, totalFrames)}
        </span>
        <button
          type="button"
          className="prototype-icon-btn"
          data-testid="prototype-next-frame"
          disabled={!canStepNext}
          aria-label={playerText.nextFrame[locale]}
          title={`${playerText.nextFrame[locale]} (→)`}
          onClick={() => onStep(1)}
        >
          <ChevronRight size={16} />
        </button>
        <span className="prototype-footer-divider" aria-hidden="true" />
        <button
          type="button"
          className="prototype-footer-restart"
          onClick={onRestart}
          title={`${tr('重新开始')} (R)`}
        >
          <RotateCcw size={13} />
          <span>{playerText.restart[locale]}</span>
        </button>
      </div>
    </footer>
  )
}
