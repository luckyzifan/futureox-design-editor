import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Droplet, X } from 'lucide-react'
import type { Editor } from './engine'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { AppSelect } from './AppSelect'
import { ColorInput } from './ColorInput'
import { UnitNumberField } from './UnitNumberField'
import { EffectKindIcon } from './EffectsAddMenu'
import { PAINT_BLENDS as blends } from './PaintEditor'
import { clearNodeBindings } from './node-binding-cleanup'
import { hasCanvasColorPicker } from './canvas-color-picker'
import { commitPendingEdits } from './pending-edits'
import { floatingChromeTop, placeInspectorPopover } from './figma-toolbar-layout'
import { inspectorPopoverScale, shouldYieldInspectorPopoverEscape } from './inspector-popover-placement'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { blendModeLabel, usePropertyText } from './property-interface-messages'
import type { Blend, DesignNode, Effect } from './model'
import './figma-stroke-effect-popovers.css'

type ShadowKind = 'shadow' | 'inner-shadow'

function placeEffectPopover(trigger: HTMLElement, panel: HTMLElement) {
  const rect = trigger.getBoundingClientRect()
  const host = trigger.closest('.properties-workspace')?.getBoundingClientRect()
  const { scale, toCss, toSizeCss } = inspectorPopoverScale(panel)
  const anchorLeft = host && host.width > 0 ? Math.min(rect.left, host.left) : rect.left
  const chrome = [...document.querySelectorAll<HTMLElement>(
    '.canvas-workspace > .floating-toolbar, ' +
    '.canvas-workspace .canvas-controls, ' +
    '.canvas-workspace > .figma-help-trigger',
  )].map(el => el.getBoundingClientRect())
  const placement = placeInspectorPopover({
    trigger: { left: anchorLeft, top: rect.top },
    panel: {
      width: panel.offsetWidth * scale,
      height: Math.max(panel.scrollHeight, panel.offsetHeight) * scale,
    },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    chromeTop: floatingChromeTop(window.innerHeight, chrome),
  })
  panel.style.maxHeight = `${toSizeCss(placement.maxHeight)}px`
  panel.style.left = `${toCss(placement.left)}px`
  panel.style.top = `${toCss(placement.top)}px`
}

/** Figma 126 single-row shadow / inner-shadow item with a left-anchored
 * floating settings popover: Position (X / Y) -> Blur -> Spread -> Color
 * [swatch + hex + opacity %], plus header type dropdown & blend droplet. */
export function FigmaEffectSettingsPopover({
  editor,
  node,
  effect,
  index,
  unitScale,
  styleDescription,
  disabled = false,
  openOnCreate,
  onOpened,
  actions,
  bindEffect,
  update,
}: {
  editor: Editor
  node: DesignNode
  effect: Effect
  index: number
  unitScale: number
  styleDescription?: string
  disabled?: boolean
  openOnCreate: boolean
  onOpened: () => void
  actions: ReactNode
  bindEffect: (nodeId: string, path: string, label: string, child: ReactNode) => ReactNode
  update: (fn: (n: DesignNode) => void, label?: string) => void
}) {
  const { tr, locale } = usePropertyText()
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const panelState = useEditorPanelSlice(editor, state => ({ doc: state.doc, page: state.page, busy: state.busy }))
  const ownInteractionRef = useRef(false)
  if (!interactionActive && !editor.interactionActive) ownInteractionRef.current = false

  const parents = editor.parentMap(panelState.doc)
  const baseBlocked = disabled
    || editorReadOnly
    || editor.readOnly
    || panelState.busy
    || editor.state.busy
    || isProtectedPage(panelState.doc, panelState.page)
    || protectedNodeReason(panelState.doc, node.id, createProtectedNodeScope(panelState.doc, parents)) !== null
  const externalInteraction = (interactionActive || editor.interactionActive) && !ownInteractionRef.current
  const controlsDisabled = baseBlocked || externalInteraction

  const popoverId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(openOnCreate)

  useEffect(() => {
    if (openOnCreate) {
      setOpen(true)
      onOpened()
    }
  }, [openOnCreate, onOpened])

  const close = useCallback((restoreFocus: boolean) => {
    if (!commitPendingEdits(editor)) return
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [editor])

  useLayoutEffect(() => {
    const panel = popoverRef.current
    const trigger = triggerRef.current
    if (!open || !panel || !trigger) return
    if (typeof panel.showPopover === 'function') {
      try {
        panel.showPopover()
      } catch (err) {
        void err
      }
    }
    const position = () => placeEffectPopover(trigger, panel)
    position()
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position)
    resize?.observe(panel)
    const inspector = trigger.closest('.properties-workspace')
    if (inspector) resize?.observe(inspector)
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (panel.contains(target) || trigger.contains(target)) return
      if (target.closest('.property-color-popover, .property-variable-popover, .app-select-menu, .menu-select-menu, .editable-context-menu, .canvas-context-menu')) return
      if (hasCanvasColorPicker(editor) && target.closest('[data-testid="canvas"]')) return
      if (commitPendingEdits(editor)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (shouldYieldInspectorPopoverEscape(event, { editor, panel })) return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    const onBlur = () => close(false)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      resize?.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      if (typeof panel.hidePopover === 'function') {
        try {
          if (typeof panel.matches === 'function' && panel.matches(':popover-open')) panel.hidePopover()
        } catch (err) {
          void err
        }
      }
    }
  }, [open, editor, close])

  const shadowKind: ShadowKind = effect.kind === 'inner-shadow' ? 'inner-shadow' : 'shadow'
  const effectTitle = tr(shadowKind === 'shadow' ? '投影' : '内阴影')
  const settingsLabel = tr(shadowKind === 'shadow' ? '投影设置' : '内阴影设置')
  const currentBlend = (effect.blend ?? 'normal') as Blend
  const nonNormalBlend = currentBlend !== 'normal'
  // Closed popovers keep no DOM/subscriptions alive in interactive runtimes.
  // Static SSR keeps the markup so non-interactive snapshots can inspect style units.
  const mounted = open || typeof window === 'undefined'

  return (
    <div className="figma-effect-row" data-testid="figma-shadow-effect-row" data-effect-kind={shadowKind}>
      <button
        ref={triggerRef}
        type="button"
        className="figma-effect-settings-trigger"
        data-testid="figma-effect-settings-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={settingsLabel}
        title={settingsLabel}
        onClick={() => {
          if (open) close(true)
          else if (commitPendingEdits(editor)) setOpen(true)
        }}
      >
        <EffectKindIcon kind={shadowKind} />
        <span className="figma-effect-row-label">{effectTitle}</span>
      </button>
      <div className="figma-effect-row-actions">{actions}</div>

      {mounted && (
        <div
          ref={popoverRef}
          id={popoverId}
          popover="manual"
          role="dialog"
          tabIndex={-1}
          aria-label={settingsLabel}
          className="figma-effect-settings-popover"
          data-testid="figma-effect-settings-popover"
          data-effect-kind={shadowKind}
          hidden={!open}
          onPointerDownCapture={event => {
            if (event.button !== 0 || event.isPrimary === false || baseBlocked || editor.interactionActive) return
            const el = event.target instanceof Element ? event.target : null
            if (!el?.closest('input[type="range"], .number-scrub, [role="slider"]')) return
            ownInteractionRef.current = true
            queueMicrotask(() => {
              if (!editor.interactionActive) ownInteractionRef.current = false
            })
          }}
        >
          <div className="figma-popover-header">
            <AppSelect<ShadowKind>
              className="figma-effect-type-select"
              ariaLabel={tr('效果类型')}
              triggerTestId="figma-effect-type-select"
              value={shadowKind}
              disabled={controlsDisabled}
              options={[
                { value: 'shadow', label: tr('投影') },
                { value: 'inner-shadow', label: tr('内阴影') },
              ]}
              onChange={nextKind => {
                if (controlsDisabled || nextKind === shadowKind) return
                update(target => {
                  const current = target.effects[index]
                  if (!current) return
                  current.kind = nextKind
                  if (nextKind === 'inner-shadow') {
                    delete current.shadowKnockout
                    delete current.sketchShadowOffset
                  } else if (current.showShadowBehindNode === undefined) {
                    current.showShadowBehindNode = false
                  }
                }, nextKind === 'inner-shadow' ? '转换为内阴影' : '转换为投影')
              }}
            />
            <div className="figma-popover-header-actions">
              <AppSelect<Blend>
                className="figma-effect-blend-select"
                ariaLabel={tr('效果混合模式')}
                triggerTestId="effect-blend-select"
                value={currentBlend}
                disabled={controlsDisabled}
                triggerProps={{
                  title: `${tr('效果混合模式')}: ${blendModeLabel(currentBlend, locale)}`,
                  'data-non-normal': nonNormalBlend ? 'true' : undefined,
                }}
                options={blends.map(mode => ({
                  value: mode,
                  label: blendModeLabel(mode, locale),
                  triggerLabel: <Droplet size={14} aria-hidden="true" />,
                }))}
                onChange={blend => {
                  if (controlsDisabled) return
                  update(target => {
                    if (target.effects[index]) target.effects[index].blend = blend
                  }, '修改效果混合模式')
                }}
              />
              <button type="button" className="figma-popover-close" aria-label={tr('关闭')} onClick={() => close(true)}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <fieldset className="figma-effect-popover-body" disabled={controlsDisabled}>
            <div className="figma-effect-popover-grid effect-fields">
              <div className="figma-effect-prop-row" data-effect-row="position">
                <span className="figma-effect-prop-label">{tr('位置')}</span>
                <div className="figma-effect-position-pair">
                  {bindEffect(
                    node.id,
                    `effects.${index}.x`,
                    tr('偏移 X'),
                    <UnitNumberField
                      unitDescription={styleDescription}
                      historyLabel="偏移 X"
                      unit="length"
                      diagnosticFamily={2}
                      unitScale={unitScale}
                      label={tr('偏移 X')}
                      caption="X"
                      value={effect.x}
                      min={-1000}
                      max={1000}
                      disabled={controlsDisabled}
                      onChange={v => update(target => { if (target.effects[index]) target.effects[index].x = v })}
                    />,
                  )}
                  {bindEffect(
                    node.id,
                    `effects.${index}.y`,
                    tr('偏移 Y'),
                    <UnitNumberField
                      unitDescription={styleDescription}
                      historyLabel="偏移 Y"
                      unit="length"
                      diagnosticFamily={2}
                      unitScale={unitScale}
                      label={tr('偏移 Y')}
                      caption="Y"
                      value={effect.y}
                      min={-1000}
                      max={1000}
                      disabled={controlsDisabled}
                      onChange={v => update(target => { if (target.effects[index]) target.effects[index].y = v })}
                    />,
                  )}
                </div>
              </div>

              <div className="figma-effect-prop-row figma-effect-single-field" data-effect-row="blur">
                <span className="figma-effect-prop-label">{tr('模糊')}</span>
                {bindEffect(
                  node.id,
                  `effects.${index}.radius`,
                  tr('模糊'),
                  <UnitNumberField
                    unitDescription={styleDescription}
                    historyLabel="模糊"
                    unit="length"
                    diagnosticFamily={2}
                    unitScale={unitScale}
                    label={tr('模糊')}
                    caption={tr('模糊')}
                    value={effect.radius}
                    min={0}
                    max={1000}
                    disabled={controlsDisabled}
                    onChange={v => update(target => { if (target.effects[index]) target.effects[index].radius = v })}
                  />,
                )}
              </div>

              <div className="figma-effect-prop-row figma-effect-single-field" data-effect-row="spread">
                <span className="figma-effect-prop-label">{tr('扩展')}</span>
                {bindEffect(
                  node.id,
                  `effects.${index}.spread`,
                  tr('扩展'),
                  <UnitNumberField
                    unitDescription={styleDescription}
                    historyLabel="扩展"
                    unit="length"
                    diagnosticFamily={2}
                    unitScale={unitScale}
                    label={tr('扩展')}
                    caption={tr('扩展')}
                    value={effect.spread}
                    min={-1000}
                    max={1000}
                    disabled={controlsDisabled}
                    onChange={v => update(target => { if (target.effects[index]) target.effects[index].spread = v })}
                  />,
                )}
              </div>

              <div className="figma-effect-prop-row" data-effect-row="color">
                <span className="figma-effect-prop-label">{tr('颜色')}</span>
                <div className="figma-effect-color-combo">
                  <ColorInput
                    editor={editor}
                    nodeId={node.id}
                    variablePath={`effects.${index}.color`}
                    label={tr('阴影颜色')}
                    value={effect.color}
                    opacity={effect.opacity}
                    editableHex
                    disabled={controlsDisabled}
                    onChange={(color, nextOpacity) =>
                      update(target => {
                        const current = target.effects[index]
                        if (!current) return
                        if (color !== current.color) clearNodeBindings(target, [`effects.${index}.color`])
                        current.color = color
                        if (nextOpacity !== undefined && Number.isFinite(nextOpacity)) {
                          current.opacity = Math.max(0, Math.min(1, nextOpacity))
                        }
                      })
                    }
                  />
                  <div className="figma-effect-color-opacity">
                    {bindEffect(
                      node.id,
                      `effects.${index}.opacity`,
                      tr('不透明度 %'),
                      <UnitNumberField
                        historyLabel="不透明度 %"
                        unit="percent"
                        diagnosticFamily={2}
                        unitScale={1}
                        label={tr('不透明度 %')}
                        caption="◐"
                        value={effect.opacity * 100}
                        min={0}
                        max={100}
                        disabled={controlsDisabled}
                        onChange={v => update(target => { if (target.effects[index]) target.effects[index].opacity = v / 100 })}
                      />,
                    )}
                  </div>
                </div>
              </div>
            </div>

            {shadowKind === 'shadow' && (
              <label className="check-row figma-effect-behind-check" data-testid="shadow-behind-node-toggle">
                <input
                  type="checkbox"
                  aria-label={tr('透明区域后显示')}
                  checked={!effect.shadowKnockout && effect.showShadowBehindNode !== false}
                  disabled={controlsDisabled}
                  onChange={e => {
                    const showBehind = e.target.checked
                    update(target => {
                      const current = target.effects[index]
                      if (!current) return
                      current.showShadowBehindNode = showBehind
                      delete current.shadowKnockout
                    }, '修改阴影透背')
                  }}
                />
                {tr('透明区域后显示')}
              </label>
            )}
          </fieldset>
        </div>
      )}
    </div>
  )
}
