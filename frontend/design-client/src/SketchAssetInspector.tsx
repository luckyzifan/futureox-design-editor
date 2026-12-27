import { SketchSelect } from './SketchSelect'
import { AppSelect } from './AppSelect'
import { useState, type RefObject } from 'react'
import { Contrast, Copy, Grid2x2, Moon, Sun } from 'lucide-react'
import { notationChannels } from './color-field'
import { validColor } from './color'
import { desktopBridge } from './desktop'
import { ActionContextMenu } from './ActionContextMenu'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { SketchAssetPreview } from './SketchAssetPreview'
import { SketchAssetSpectrum } from './SketchAssetSpectrum'
import { ColorSwatchPicker } from './ColorInput'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { colorFields, editSwatches, leaf, swatchMode, type Asset } from './sketch-assets'
import { sketchAssetVariants, sketchVariantChoices, variantAxisOrder } from './sketch-variants'
import {
  makeSketchColorsAdaptive,
  setSketchColorModeValue,
} from './SketchSwatchActions'
import { isLocalSketchColorVariable, SKETCH_DARK_MODE, SKETCH_LIGHT_MODE } from './sketch-swatch'
import { colorCopyValueFormats, formatColorCopyValue, rememberColorCopyFormat, writeClipboardText } from './color-copy-value'

export function AssetField({
  field,
  label,
  value,
  placeholder,
  disabled,
  commit,
  finish,
  multiline,
}: {
  field?: RefObject<HTMLInputElement | null>
  label: string
  value: string
  placeholder?: string
  multiline?: boolean
  disabled?: boolean
  commit: (raw: string) => boolean
  finish?: () => void
}) {
  const [draft, setDraft] = useState<{ value: string; submit: typeof commit }>()
  const [invalid, setInvalid] = useState(false)
  function apply() {
    if (
      draft &&
      draft.value !== value &&
      ((!multiline && !draft.value.trim()) || !draft.submit(draft.value.trim()))
    ) {
      setInvalid(true)
      return false
    }
    return true
  }
  const props = {
    disabled,
    placeholder,
    'aria-label': label,
    'aria-invalid': invalid,
    spellCheck: false,
    value: draft?.value ?? value,
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => e.currentTarget.select(),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setInvalid(false)
      setDraft({ value: e.target.value, submit: draft?.submit ?? commit })
    },
    onBlur: () => {
      apply()
      setDraft(undefined)
      setInvalid(false)
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (
        e.nativeEvent.isComposing ||
        e.keyCode === 229 ||
        !['Escape', 'Enter'].includes(e.key) ||
        (multiline && e.shiftKey && e.key === 'Enter')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Enter' && !apply()) return
      setDraft(undefined)
      setInvalid(false)
      queueMicrotask(() => finish?.())
    },
  }
  return multiline ? <textarea {...props} /> : <input ref={field} {...props} />
}

function shared(values: (string | number)[]) {
  return values.length && values.every(v => v === values[0]) ? String(values[0]) : ''
}

export type AssetPreviewBackdrop = 'app' | 'light' | 'dark' | 'checker'

export function SketchAssetInspector({
  items,
  doc,
  editor,
  en,
  title,
  nameRef,
  rename,
  describe,
  editable,
  finish,
  reveal,
  variantPreviewId,
  onVariantPreview,
  previewBackdrop,
  onPreviewBackdrop,
  children,
}: {
  children?: React.ReactNode
  items: Asset[]
  doc: DesignDocument
  editor?: Editor
  en: boolean
  title: string
  nameRef: RefObject<HTMLInputElement | null>
  rename: (name: string) => boolean
  describe: (text: string) => boolean
  editable: boolean
  finish: () => void
  reveal?: () => void
  variantPreviewId?: string
  onVariantPreview?: (variantId: string | undefined) => void
  previewBackdrop?: AssetPreviewBackdrop
  onPreviewBackdrop?: (backdrop: AssetPreviewBackdrop) => void
}) {
  const t = (zh: string, english: string) => (en ? english : zh)
  const mixed = t('混合', 'Mixed')
  const none = t('无选择', 'No selection')
  const [localBackdrop, setLocalBackdrop] = useState<AssetPreviewBackdrop>('app')
  const activeBackdrop = previewBackdrop ?? localBackdrop
  const setBackdrop = (next: AssetPreviewBackdrop) => {
    setLocalBackdrop(next)
    onPreviewBackdrop?.(next)
  }
  const [mode, setMode] = useState<'RGB' | 'HSL' | 'HSB'>('RGB')
  const [copy, setCopy] = useState<{ x: number; y: number }>()
  const [variantChoice, setVariantChoice] = useState<{ assetId: string; variantId: string }>()
  const singleItem = items.length === 1 ? items[0] : undefined
  const variantInfo = singleItem ? sketchAssetVariants(doc, singleItem.id) : undefined
  const variantMembers = variantInfo?.members ?? []
  const defaultVariantId = variantInfo?.defaultId
  const previewOverride = variantPreviewId && variantMembers.includes(variantPreviewId) ? variantPreviewId : undefined
  const storedVariant = variantChoice && variantChoice.assetId === singleItem?.id && variantMembers.includes(variantChoice.variantId)
    ? variantChoice.variantId
    : undefined
  const itemVariantId = singleItem && variantMembers.includes(singleItem.id) ? singleItem.id : undefined
  const activeVariantId = previewOverride ?? storedVariant ?? itemVariantId ?? defaultVariantId
  const chooseVariant = (next: string | undefined) => {
    if (!singleItem) return
    setVariantChoice(next ? { assetId: singleItem.id, variantId: next } : undefined)
    onVariantPreview?.(next)
  }
  const activeNode = activeVariantId ? doc.nodes[activeVariantId] : undefined
  const activeVariants = activeNode?.component?.variants ?? {}
  const defaultVariants = defaultVariantId ? doc.nodes[defaultVariantId]?.component?.variants ?? {} : {}
  const variantAxes = variantInfo ? variantAxisOrder(doc, variantInfo.set, defaultVariants) : []
  if (variantInfo) {
    for (const memberId of variantInfo.members) {
      for (const axis of Object.keys(doc.nodes[memberId]?.component?.variants ?? {})) {
        if (!variantAxes.includes(axis)) variantAxes.push(axis)
      }
    }
  }
  const variantChoices = (axis: string) => {
    if (!variantInfo) return []
    const live = [...new Set(variantInfo.members.flatMap(memberId => {
      const value = doc.nodes[memberId]?.component?.variants?.[axis]
      return typeof value === 'string' && value ? [value] : []
    }))]
    return sketchVariantChoices(doc, variantInfo.set, axis, live).filter(value => live.includes(value))
  }
  const chooseVariantAxis = (axis: string, value: string) => {
    if (!variantInfo || !activeVariantId) return
    const current = activeVariants
    let best: { id: string; score: number } | undefined
    for (const memberId of variantInfo.members) {
      const candidate = doc.nodes[memberId]?.component?.variants ?? {}
      if (candidate[axis] !== value) continue
      const keys = new Set([...Object.keys(current), ...Object.keys(candidate)])
      let score = 0
      for (const key of keys) {
        if (key !== axis && current[key] === candidate[key]) score += 1
      }
      if (!best || score > best.score) best = { id: memberId, score }
    }
    if (best) chooseVariant(best.id)
  }
  const effectiveEditable = editable && !editor?.readOnly
  const fields = items.map(v => v.color && colorFields(v.color, doc.colorManagement?.documentSpace))
  const colors = fields.flatMap(c => (c ? [[...(mode === 'RGB' ? c.bytes : notationChannels('#' + c.hex, mode)), c.hex, c.percent + '%']] : []))
  const color = fields[0]
  const canEdit = effectiveEditable && items.every(v => swatchMode(doc, v.id) !== undefined)
  const patch = (field: number, value: string) => canEdit && !!editor && editSwatches(editor, doc, items, field, value, mode)
  const hints = items.map(a => a.keywords ?? '')
  const localColorVariable = items.length === 1 &&
    isLocalSketchColorVariable(items[0].id, doc.designSystem?.variables[items[0].id])
    ? doc.designSystem?.variables[items[0].id]
    : undefined
  const localColorCollection = localColorVariable
    ? doc.designSystem?.collections[localColorVariable.collection]
    : undefined
  const adaptive = !!localColorCollection?.modes.includes(SKETCH_LIGHT_MODE) &&
    localColorCollection.modes.includes(SKETCH_DARK_MODE)
  return (
    <aside className="sketch-asset-inspector"
      onContextMenu={event => {
        if (!color || items.length !== 1) return
        if ((event.target as Element | null)?.closest?.('input,textarea,select,[contenteditable="true"]')) return
        event.preventDefault(); event.stopPropagation()
        setCopy({ x: event.clientX, y: event.clientY })
      }}
      onKeyDown={event => {
      // DraftInput blurs on a successful Enter. Restore the Assets command
      // scope, just as AssetField does, without stealing an invalid draft.
      const input = event.target
      if (!(input instanceof HTMLInputElement) || !input.closest('.asset-style') ||
          event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape' || event.key === 'Enter' && input !== document.activeElement) {
        event.stopPropagation()
        queueMicrotask(finish)
      }
    }}>
      <h3>{title}</h3>
      <label className="asset-field-label">
        <span>{t('资源名称', 'Asset name')}</span>
        <AssetField
          field={nameRef}
          label={t('资源名称', 'Asset name')}
          value={items.length ? shared(items.map(a => leaf(a.name))) : ''}
          placeholder={items.length ? mixed : none}
          disabled={!items.length || !effectiveEditable}
          commit={rename}
          finish={finish}
        />
      </label>
      <label className="asset-field-label">
        <span>{t('资源关键词', 'Asset keywords')}</span>
        <AssetField
          multiline
          label={t('资源关键词', 'Asset keywords')}
          value={items.length ? shared(hints) : ''}
          placeholder={
            !items.length
              ? none
              : hints.some(Boolean)
                ? mixed
                : t(
                    '添加可用于搜索此资源的其他名称或关键词',
                    'Add alternate names or keywords to search for this asset',
                  )
          }
          disabled={!items.length || !effectiveEditable}
          commit={describe}
          finish={finish}
        />
      </label>
      {!!items.length && !effectiveEditable && <p>{t('只读资源', 'Read-only asset')}</p>}
      {variantInfo && activeVariantId && singleItem && (
        <section className="asset-variants" data-testid="asset-variant-inspector" data-variant-id={activeVariantId} aria-label={t('变体', 'Variants')}>
          <h3>{t('变体', 'Variants')}</h3>
          <div className="asset-variant-inspector-preview">
            <SketchAssetPreview
              doc={doc}
              item={{ id: activeVariantId, name: singleItem.name }}
              category="symbols"
              icon={<span aria-hidden="true">◇</span>}
              variantId={activeVariantId}
            />
          </div>
          {variantAxes.map(axis => (
            <label key={axis} className="asset-variant-axis">
              <span>{axis}</span>
              <AppSelect
                ariaLabel={en ? `Variant ${axis}` : `变体 ${axis}`}
                triggerTestId={`asset-variant-axis-${axis}`}
                minMenuWidth={140}
                value={typeof activeVariants[axis] === 'string' ? activeVariants[axis] : ''}
                options={variantChoices(axis).map(value => ({ value, label: value }))}
                onChange={value => chooseVariantAxis(axis, value)}
              />
            </label>
          ))}
          <button
            type="button"
            data-testid="asset-variant-reset"
            disabled={activeVariantId === defaultVariantId}
            onClick={() => chooseVariant(defaultVariantId)}
          >
            {t('重置为默认变体', 'Reset to default variant')}
          </button>
        </section>
      )}
      {children}
      {items.length === 1 && reveal && (
        <button type="button" onClick={reveal}>
          {t('编辑来源', 'Edit Source')}
        </button>
      )}
      {items.length === 1 && !items[0].color && doc.designSystem?.styles[items[0].id] &&
        <SketchSharedStyleEditor key={items[0].id} editor={editor} doc={doc} en={en}
          id={items[0].id} disabled={!editor || !effectiveEditable} />}
      {color && colors.length === items.length && (
        <>
          {localColorVariable && editor && (
            <section className="asset-adaptive-colors" data-testid="sketch-adaptive-color-editor"
              aria-label={t('自适应颜色变量', 'Adaptive color variable')}>
              {adaptive ? (
                <>
                  <h3>{t('浅色与深色', 'Light and Dark')}</h3>
                  {([SKETCH_LIGHT_MODE, SKETCH_DARK_MODE] as const).map(mode => {
                    const raw = localColorVariable.values[mode]
                    const current = typeof raw === 'string' && validColor(raw, true) ? raw : '#000000'
                    return (
                      <label key={mode} className="asset-adaptive-mode">
                        <span>{mode === SKETCH_LIGHT_MODE ? t('浅色', 'Light') : t('深色', 'Dark')}</span>
                        <ColorSwatchPicker
                          label={mode === SKETCH_LIGHT_MODE ? t('浅色值', 'Light value') : t('深色值', 'Dark value')}
                          value={current}
                          disabled={!effectiveEditable || !canEdit}
                          onChange={next => {
                            if (editor && effectiveEditable && canEdit) setSketchColorModeValue(editor, doc, items[0].id, mode, next)
                          }}
                        />
                        <AssetField
                          label={mode === SKETCH_LIGHT_MODE ? t('浅色颜色值', 'Light color value') : t('深色颜色值', 'Dark color value')}
                          value={typeof raw === 'string' ? raw : ''}
                          disabled={!effectiveEditable || !canEdit}
                          finish={finish}
                          commit={value => !!editor && effectiveEditable && canEdit && setSketchColorModeValue(editor, doc, items[0].id, mode, value.trim())}
                        />
                      </label>
                    )
                  })}
                </>
              ) : (
                <button
                  type="button"
                  data-testid="sketch-make-adaptive-color"
                  disabled={!effectiveEditable}
                  onClick={() => {
                    if (editor && effectiveEditable) makeSketchColorsAdaptive(editor, doc, items[0].id)
                  }}
                >
                  {t('设为自适应颜色（浅色 / 深色）', 'Make Adaptive (Light / Dark)')}
                </button>
              )}
            </section>
          )}
          <h3>{t('编辑', 'Edit')}</h3>
          <SketchAssetSpectrum color={color} disabled={!canEdit} en={en} commit={patch} />
          <div className="asset-color-model">
            <SketchSelect
              aria-label={t('颜色模式', 'Color model')}
              value={mode}
              onChange={e => setMode(e.target.value as typeof mode)}
            >
              <option value="RGB">RGBA</option>
              <option value="HSL">HSLA</option>
              <option value="HSB">HSBA</option>
            </SketchSelect>
            <button
              type="button"
              aria-label={t('拷贝值', 'Copy value')}
              disabled={items.length !== 1}
              onClick={e => {
                const r = e.currentTarget.getBoundingClientRect()
                setCopy({ x: r.x, y: r.bottom })
              }}
            >
              <Copy size={13} />
            </button>
            {copy && (
              <ActionContextMenu label={t('拷贝值', 'Copy value')} point={copy} onClose={() => setCopy(undefined)}>
                {copyValues(color).map(([label, text]) => (
                  <button
                    key={label}
                    type="button"
                    role="menuitem"
                    data-menu-command={`copy-value-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                    onClick={async () => {
                      setCopy(undefined)
                      try {
                        const clipboard = desktopBridge()?.clipboard
                        if (clipboard) {
                          const result = await clipboard.write({ text })
                          if (result.status === 'cancelled') {
                            editor?.notify(t('已取消复制', 'Copy cancelled'))
                            return
                          }
                          if (result.status !== 'ok') throw new Error(result.message)
                        } else if (navigator.clipboard?.writeText) {
                          await navigator.clipboard.writeText(text)
                        } else {
                          throw new Error('Clipboard unavailable')
                        }
                        editor?.notify(t(`已复制 ${label}`, `Copied ${label}`))
                      } catch {
                        editor?.notify(t('无法拷贝颜色', 'Could not copy color'))
                      }
                    }}
                  >
                    {label}
                  </button>
                ))}
              </ActionContextMenu>
            )}
          </div>
          <div className="asset-rgba">
            {[...mode, 'HEX', t('不透明度', 'Opacity')].map((channel, index) => (
              <label key={channel}>
                <span>{index === 3 ? '#' : index === 4 ? 'A' : channel}</span>
                <AssetField
                  label={channel}
                  placeholder={mixed}
                  disabled={!canEdit}
                  finish={finish}
                  value={shared(colors.map(row => row[index]))}
                  commit={value => patch(index, value)}
                />
              </label>
            ))}
          </div>
        </>
      )}
      <div className="asset-inspector-backdrop" data-testid="asset-inspector-backdrop">
        <span className="asset-inspector-backdrop-label">{t('背景', 'Background')}</span>
        <AppSelect<AssetPreviewBackdrop>
          ariaLabel={t('背景', 'Background')}
          triggerTestId="asset-preview-backdrop"
          menuTestId="asset-preview-backdrop-menu"
          minMenuWidth={140}
          value={activeBackdrop}
          options={[
            {
              value: 'app',
              label: t('应用外观', 'App Appearance'),
              triggerLabel: (
                <span className="asset-backdrop-option">
                  <Contrast size={13} aria-hidden="true" />
                  <span>{t('应用外观', 'App Appearance')}</span>
                </span>
              ),
            },
            {
              value: 'light',
              label: t('浅色', 'Light'),
              triggerLabel: (
                <span className="asset-backdrop-option">
                  <Sun size={13} aria-hidden="true" />
                  <span>{t('浅色', 'Light')}</span>
                </span>
              ),
            },
            {
              value: 'dark',
              label: t('深色', 'Dark'),
              triggerLabel: (
                <span className="asset-backdrop-option">
                  <Moon size={13} aria-hidden="true" />
                  <span>{t('深色', 'Dark')}</span>
                </span>
              ),
            },
            {
              value: 'checker',
              label: t('透明棋盘格', 'Checkerboard'),
              triggerLabel: (
                <span className="asset-backdrop-option">
                  <Grid2x2 size={13} aria-hidden="true" />
                  <span>{t('透明棋盘格', 'Checkerboard')}</span>
                </span>
              ),
            },
          ]}
          onChange={setBackdrop}
        />
      </div>
    </aside>
  )
}

function copyValues(color: NonNullable<ReturnType<typeof colorFields>>) {
  const { hex, alpha, bytes, channels, space } = color
  const [h, s, l] = notationChannels('#' + hex, 'HSL')
  const [r, g, b] = channels.map(n => +n.toFixed(6))
  const swatch =
    '#' +
    hex +
    (alpha === 1
      ? ''
      : Math.round(alpha * 255)
          .toString(16)
          .toUpperCase()
          .padStart(2, '0'))
  const p3 = space === 'display-p3'
  const components = 'green: ' + g + ', blue: ' + b + ', alpha: ' + alpha
  return [
    ['Hex', swatch],
    [
      'RGB',
      p3
        ? 'color(display-p3 ' + channels.join(' ') + ' / ' + alpha + ')'
        : 'rgba(' + [...bytes, alpha].join(', ') + ')',
    ],
    ['HSL', 'hsla(' + h + ', ' + s + '%, ' + l + '%, ' + alpha + ')'],
    [
      'SwiftUI',
      'Color(.' +
        (p3 ? 'displayP3' : 'sRGB') +
        ', red: ' +
        r +
        ', green: ' +
        g +
        ', blue: ' +
        b +
        ', opacity: ' +
        alpha +
        ')',
    ],
    ...['UIColor', 'NSColor'].flatMap(api => {
      const prefix = p3 ? 'displayP3Red' : api === 'UIColor' ? 'red' : 'srgbRed'
      const selector = p3 ? 'DisplayP3Red' : api === 'UIColor' ? 'Red' : 'SRGBRed'
      return [
        [
          api + ' · Objective-C',
          '[' + api + ' colorWith' + selector + ':' + r + ' green:' + g + ' blue:' + b + ' alpha:' + alpha + ']',
        ],
        [api + ' · Swift', api + '(' + prefix + ': ' + r + ', ' + components + ')'],
      ]
    }),
  ]
}
