import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { FlipHorizontal2, SlidersHorizontal, X } from 'lucide-react'
import type { Editor } from './engine'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { AppSelect } from './AppSelect'
import { SketchSelect } from './SketchSelect'
import { DraftInput } from './DraftInput'
import { NumberField } from './fields'
import { UnitNumberField } from './UnitNumberField'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { SketchDashGapControls } from './SketchDashGapControls'
import { VectorBrushPanel } from './VectorBrushPanel'
import { supportsIndividualStrokes, type DesignNode, type Stroke, type WidthPoint } from './model'
import {
  individualStrokeWeights,
  profilePreset,
  profilePresetName,
  profileTopology,
  syncProfileSeamAt,
} from './stroke-profile'
import {
  INDIVIDUAL_STROKE_SIDE_LABELS,
  clearIndividualStrokeBindings,
  clearZeroedIndividualStrokeBindings,
  individualStrokePresetWeights,
  individualStrokeSideOf,
  syncExplicitStrokeSide,
  syncExplicitStrokeSideFromWeights,
  type IndividualStrokeSide,
} from './StrokeProfilePanel'
import { usePropertyText } from './property-interface-messages'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { floatingChromeTop, placeInspectorPopover } from './figma-toolbar-layout'
import { inspectorPopoverScale, shouldYieldInspectorPopoverEscape } from './inspector-popover-placement'
import { commitPendingEdits } from './pending-edits'
import { dashInUnits } from './property-units'
import { unbindNodeProperties } from './node-bindings'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import './figma-stroke-effect-popovers.css'

type StrokeTab = 'basic' | 'dynamic' | 'brush'
type StrokeStyleKind = 'solid' | 'dash' | 'custom'

const STROKE_TABS: readonly StrokeTab[] = ['basic', 'dynamic', 'brush']
const JOIN_OPTIONS: readonly Stroke['join'][] = ['miter', 'bevel', 'round']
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

/** Convert SVG miterLimit (>= 1) to Figma Miter angle in degrees (default 4 -> 28.96°). */
export function miterLimitToAngleDeg(limit: number): number {
  const safeLimit = Number.isFinite(limit) && limit >= 1 ? Math.min(1000, limit) : 4
  const deg = 2 * Math.asin(Math.min(1, 1 / safeLimit)) * (180 / Math.PI)
  return Number(deg.toFixed(2))
}

/** Convert Figma Miter angle in degrees (0.12°..180°) to SVG miterLimit; returns undefined for default 4 (~28.96°). */
export function angleDegToMiterLimit(angleDeg: number): number | undefined {
  if (!Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg > 180) return undefined
  const sinHalf = Math.sin((angleDeg * Math.PI) / 360)
  if (sinHalf <= 0) return undefined
  const limit = Math.min(1000, Math.max(1, 1 / sinHalf))
  if (Math.abs(limit - 4) < 0.005) return undefined
  return Number(limit.toFixed(4))
}

/** Flip stroke width profile along path length (0..1 -> 1..0). */
export function flipWidthProfile(points: readonly WidthPoint[]): WidthPoint[] {
  if (!points.length) return []
  const flipped = points.map(point => ({
    position: Number(Math.max(0, Math.min(1, 1 - point.position)).toFixed(6)),
    left: point.left,
    right: point.right,
  }))
  flipped.sort((a, b) => a.position - b.position)
  return flipped
}

function dashTokenList(dash: string): number[] {
  const tokens = dash.trim() ? dash.trim().split(/[\s,]+/).filter(Boolean) : []
  return tokens.map(Number).filter(Number.isFinite)
}

function inferStrokeStyle(dash: string): StrokeStyleKind {
  const values = dashTokenList(dash)
  if (values.length === 0 || values.every(v => v <= 0)) return 'solid'
  if (values.length <= 2) return 'dash'
  return 'custom'
}

function parseCustomDashPattern(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const parts = trimmed.split(/[\s,]+/).filter(Boolean)
  const nums: number[] = []
  for (const part of parts) {
    const num = Number(part)
    if (!Number.isFinite(num) || num < 0 || num > 1e7) return null
    nums.push(Number(num.toFixed(6)))
  }
  return nums.some(v => v > 0) ? nums.join(' ') : ''
}

function StrokeStyleIcon({ kind }: { kind: StrokeStyleKind }) {
  if (kind === 'solid') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  if (kind === 'dash') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <line x1="2" y1="8" x2="5.5" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="8" y1="8" x2="11.5" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="13.5" y1="8" x2="14.5" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <line x1="2" y1="8" x2="6.5" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="9" y1="8" x2="10.2" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="12.5" y1="8" x2="14.2" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

function StrokeJoinIcon({ join }: { join: Stroke['join'] }) {
  if (join === 'miter') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3 13V4H12" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="miter" strokeLinecap="square" />
        <circle cx="9.5" cy="9.5" r="1.4" fill="currentColor" opacity="0.65" />
      </svg>
    )
  }
  if (join === 'bevel') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3 13V7.2L7.2 3H12" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="bevel" strokeLinecap="square" />
        <circle cx="9.5" cy="9.5" r="1.4" fill="currentColor" opacity="0.65" />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 13V8.2C3 5.3 5.3 3 8.2 3H12" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx="9.5" cy="9.5" r="1.4" fill="currentColor" opacity="0.65" />
    </svg>
  )
}

function placeLeftOfInspector(trigger: HTMLElement, panel: HTMLElement) {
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

export function FigmaStrokeSettingsPopover({
  editor,
  node,
  stroke,
  index,
  unitScale,
  styleDescription,
  disabled = false,
  hasAdvancedStroke,
  update,
}: {
  editor: Editor
  node: DesignNode
  stroke: Stroke
  index: number
  unitScale: number
  styleDescription?: string
  disabled?: boolean
  hasAdvancedStroke: boolean
  update: (fn: (n: DesignNode) => void, label?: string) => void
}) {
  const { tr, locale } = usePropertyText()
  const { tr: trPro } = useProfessionalDialogText()
  const en = locale.toLowerCase().startsWith('en')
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
  const editBlocked = baseBlocked || externalInteraction
  const toolBlocked = baseBlocked || interactionActive || editor.interactionActive

  const popoverId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<StrokeTab>('basic')
  const [customStyleOverride, setCustomStyleOverride] = useState(false)

  useEffect(() => {
    setOpen(false)
    setActiveTab('basic')
    setCustomStyleOverride(false)
  }, [node.id, stroke.id])

  const inferredStyle = inferStrokeStyle(stroke.dash)
  useEffect(() => {
    if (inferredStyle === 'solid') setCustomStyleOverride(false)
  }, [inferredStyle])
  const styleMode: StrokeStyleKind = customStyleOverride && inferredStyle !== 'solid' ? 'custom' : inferredStyle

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
    const position = () => placeLeftOfInspector(trigger, panel)
    position()
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position)
    resize?.observe(panel)
    const inspector = trigger.closest('.properties-workspace')
    if (inspector) resize?.observe(inspector)
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (panel.contains(target) || trigger.contains(target)) return
      if (target.closest('.app-select-menu, .menu-select-menu, .property-color-popover, .property-variable-popover, .editable-context-menu, .canvas-context-menu')) return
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

  const ps = stroke.widthProfile || []
  const topology = profileTopology(node)
  const replaceProfile = (points?: WidthPoint[]) => {
    if (editBlocked) return
    update(target => {
      const current = target.strokes[index]
      if (!current) return
      const { closed, branched } = profileTopology(target)
      if (points?.length && (branched || target.kind === 'text')) return
      const copy = structuredClone(points)
      if (closed && copy?.length && copy[0].position === 0 && copy.at(-1)?.position === 1) {
        copy[copy.length - 1] = { ...copy[0], position: 1 }
      }
      current.widthProfile = copy
    }, '调整描边宽度轮廓')
  }
  const changeProfilePoint = (ptIndex: number, patch: Partial<WidthPoint>) => {
    if (editBlocked) return
    const next = structuredClone(ps)
    next[ptIndex] = { ...next[ptIndex], ...patch }
    if (topology.closed) syncProfileSeamAt(next, ptIndex)
    replaceProfile(next)
  }
  const addProfilePoint = () => {
    if (editBlocked) return
    const next = structuredClone(ps)
    const gaps = [0, ...ps.map(p => p.position), 1]
    let a = 0
    let b = 0
    for (let k = 1; k < gaps.length; k++) {
      if (gaps[k] - gaps[k - 1] > b - a) [a, b] = [gaps[k - 1], gaps[k]]
    }
    if (b - a < 0.000002) return
    const left = ps.find(p => p.position === a)
    const right = ps.find(p => p.position === b)
    next.push({
      position: (a + b) / 2,
      left: ((left?.left ?? right?.left ?? 1) + (right?.left ?? left?.left ?? 1)) / 2,
      right: ((left?.right ?? right?.right ?? 1) + (right?.right ?? left?.right ?? 1)) / 2,
    })
    replaceProfile(next.sort((p1, p2) => p1.position - p2.position))
  }

  const handleStyleChange = (nextStyle: StrokeStyleKind) => {
    if (editBlocked) return
    if (nextStyle === 'solid') {
      setCustomStyleOverride(false)
      update(target => {
        const current = target.strokes[index]
        if (!current) return
        current.dash = ''
        delete current.dashOffset
        delete current.centerDashes
      }, '修改描边样式')
      return
    }
    if (nextStyle === 'dash') {
      setCustomStyleOverride(false)
      const tokens = dashTokenList(stroke.dash)
      const first = tokens[0] && tokens[0] > 0 ? tokens[0] : 4
      const second = tokens[1] !== undefined && tokens[1] >= 0 ? tokens[1] : first
      update(target => {
        const current = target.strokes[index]
        if (!current) return
        current.dash = `${first} ${second}`
      }, '修改描边样式')
      return
    }
    setCustomStyleOverride(true)
    if (!stroke.dash.trim()) {
      update(target => {
        const current = target.strokes[index]
        if (!current) return
        current.dash = '4 4'
      }, '修改描边样式')
    }
  }

  const settingsTitle = tr('描边设置')
  const dynamicSupported = !['text', 'slice'].includes(node.kind) && !node.booleanOperation
  const miterAngleDeg = miterLimitToAngleDeg(stroke.miterLimit ?? 4)
  const joinLabelMap: Record<Stroke['join'], string> = {
    miter: tr('尖角'),
    bevel: tr('斜角'),
    round: tr('圆角连接'),
  }
  // Closed popovers keep no DOM/subscriptions alive in interactive runtimes.
  // Static SSR keeps the markup so non-interactive snapshots can inspect style units.
  const mounted = open || typeof window === 'undefined'

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="figma-stroke-advanced-toggle"
        data-testid="figma-stroke-advanced-toggle"
        data-has-advanced={hasAdvancedStroke ? 'true' : undefined}
        aria-label={tr('高级描边选项')}
        title={settingsTitle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => {
          if (open) close(true)
          else if (commitPendingEdits(editor)) setOpen(true)
        }}
      >
        <SlidersHorizontal size={13} aria-hidden="true" />
      </button>
      {mounted && (
        <div
          ref={popoverRef}
          id={popoverId}
          popover="manual"
          role="dialog"
          tabIndex={-1}
          aria-label={settingsTitle}
          className="figma-stroke-settings-popover"
          data-testid="figma-stroke-settings-popover"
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
            <strong>{settingsTitle}</strong>
            <button type="button" className="figma-popover-close" aria-label={tr('关闭')} onClick={() => close(true)}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div
            className="figma-stroke-tabs"
            role="tablist"
            aria-label={settingsTitle}
            data-testid="figma-stroke-tabs"
            onKeyDown={event => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              const pos = STROKE_TABS.indexOf(activeTab)
              const delta = event.key === 'ArrowRight' ? 1 : -1
              setActiveTab(STROKE_TABS[(pos + delta + STROKE_TABS.length) % STROKE_TABS.length])
            }}
          >
            {STROKE_TABS.map(tab => {
              const tabLabel = tab === 'basic' ? tr('基础') : tab === 'dynamic' ? tr('动态') : tr('画笔')
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab}
                  data-stroke-tab={tab}
                  onClick={() => setActiveTab(tab)}
                >
                  {tabLabel}
                </button>
              )
            })}
          </div>
          <fieldset
            className="figma-stroke-settings-body"
            role="tabpanel"
            data-stroke-tabpanel={activeTab}
            disabled={editBlocked}
          >
            {activeTab === 'basic' && (
              <>
                <div className="figma-stroke-setting-row">
                  <span className="figma-stroke-setting-label">{tr('描边样式')}</span>
                  <div className="figma-stroke-setting-control">
                    <AppSelect<StrokeStyleKind>
                      ariaLabel={tr('描边样式')}
                      triggerTestId="figma-stroke-style-select"
                      value={styleMode}
                      disabled={editBlocked}
                      options={[
                        {
                          value: 'solid',
                          label: <span className="figma-stroke-style-option"><StrokeStyleIcon kind="solid" /><span>{tr('实线')}</span></span>,
                        },
                        {
                          value: 'dash',
                          label: <span className="figma-stroke-style-option"><StrokeStyleIcon kind="dash" /><span>{tr('虚线样式')}</span></span>,
                        },
                        {
                          value: 'custom',
                          label: <span className="figma-stroke-style-option"><StrokeStyleIcon kind="custom" /><span>{tr('自定义')}</span></span>,
                        },
                      ]}
                      onChange={handleStyleChange}
                    />
                  </div>
                </div>

                {styleMode === 'dash' && (
                  <div className="figma-stroke-dash-group" data-testid="figma-stroke-dash-controls">
                    {styleDescription && <small title={tr(styleDescription)}>{tr('虚线：最大缩放系数换算')}</small>}
                    <SketchDashGapControls
                      disabled={editBlocked}
                      dash={stroke.dash}
                      unitScale={unitScale}
                      description={styleDescription}
                      onChange={value => {
                        if (!editBlocked) update(target => { if (target.strokes[index]) target.strokes[index].dash = value }, '修改虚线')
                      }}
                    />
                    <label className="check-row">
                      <input
                        type="checkbox"
                        aria-label={tr('在拐角居中')}
                        checked={!!stroke.centerDashes}
                        disabled={editBlocked}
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
                      unitScale={unitScale}
                      label={tr('虚线偏移')}
                      caption={tr('偏移')}
                      value={stroke.dashOffset || 0}
                      min={-1e7}
                      max={1e7}
                      disabled={editBlocked}
                      onChange={value => update(target => { if (target.strokes[index]) target.strokes[index].dashOffset = value })}
                    />
                  </div>
                )}

                {styleMode === 'custom' && (
                  <div className="figma-stroke-dash-group" data-testid="figma-stroke-custom-dash-controls">
                    <label className="figma-stroke-setting-row">
                      <span className="figma-stroke-setting-label">{tr('虚线')}</span>
                      <DraftInput
                        className="figma-stroke-custom-dash-input"
                        aria-label={tr('虚线')}
                        aria-description={styleDescription ? tr(styleDescription) : undefined}
                        placeholder={tr('虚线，如 8 4')}
                        value={unitScale === 1 ? stroke.dash : dashInUnits(stroke.dash, unitScale)}
                        disabled={editBlocked}
                        validate={raw => parseCustomDashPattern(raw) !== null}
                        onCommit={raw => {
                          const parsed = parseCustomDashPattern(raw)
                          if (parsed !== null) {
                            const stored = unitScale === 1 ? parsed : dashInUnits(parsed, 1 / unitScale)
                            update(target => { if (target.strokes[index]) target.strokes[index].dash = stored }, '修改虚线')
                          }
                        }}
                      />
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        aria-label={tr('在拐角居中')}
                        checked={!!stroke.centerDashes}
                        disabled={editBlocked}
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
                      unitScale={unitScale}
                      label={tr('虚线偏移')}
                      caption={tr('偏移')}
                      value={stroke.dashOffset || 0}
                      min={-1e7}
                      max={1e7}
                      disabled={editBlocked}
                      onChange={value => update(target => { if (target.strokes[index]) target.strokes[index].dashOffset = value })}
                    />
                  </div>
                )}

                <div className="figma-stroke-setting-row">
                  <span className="figma-stroke-setting-label">{trPro('宽度轮廓')}</span>
                  <div className="figma-stroke-setting-control">
                    <AppSelect<string>
                      ariaLabel={trPro('宽度轮廓')}
                      value={profilePresetName(ps, topology.closed)}
                      disabled={editBlocked || topology.branched || node.kind === 'text'}
                      options={[
                        { value: 'uniform', label: trPro('等宽') },
                        { value: 'spindle', label: trPro('两端收尖') },
                        ...(!topology.closed ? [
                          { value: 'taper', label: trPro('末端收尖') },
                          { value: 'grow', label: trPro('起点收尖') },
                        ] : []),
                        { value: 'wave', label: trPro('起伏') },
                        { value: 'one-side', label: trPro('单侧收尖') },
                        { value: 'custom', label: trPro('自定义控制点') },
                      ]}
                      onChange={preset => replaceProfile(profilePreset(preset, topology.closed))}
                    />
                    <button
                      type="button"
                      className="figma-stroke-profile-flip"
                      data-testid="figma-stroke-profile-flip"
                      aria-label={tr('翻转宽度轮廓')}
                      title={tr('翻转宽度轮廓')}
                      disabled={editBlocked || ps.length === 0 || topology.branched || node.kind === 'text'}
                      onClick={() => replaceProfile(flipWidthProfile(ps))}
                    >
                      <FlipHorizontal2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {topology.branched && <small>{trPro('分叉路径需先拆分为独立路径')}</small>}
                {!!ps.length && (
                  <div className="figma-stroke-profile-points">
                    <button
                      type="button"
                      disabled={toolBlocked}
                      onClick={() => {
                        if (!toolBlocked && !editor.interactionActive && !editor.state.busy) {
                          editor.set({ tool: 'width', widthStroke: index })
                        }
                      }}
                    >
                      {trPro('在画布调整宽度')}
                    </button>
                    {ps.map((point, ptIndex) => (
                      <div className="profile-point" key={`${node.id}-${index}-${ps.length}-${ptIndex}`}>
                        <div className="field-grid">
                          <NumberField
                            label={en ? `Position ${ptIndex + 1} (%)` : `位置 ${ptIndex + 1} (%)`}
                            caption={en ? `Pos ${ptIndex + 1} (%)` : undefined}
                            hideUnitSuffix={en}
                            value={point.position * 100}
                            min={ptIndex ? ps[ptIndex - 1].position * 100 + 0.001 : 0}
                            max={ptIndex + 1 < ps.length ? ps[ptIndex + 1].position * 100 - 0.001 : 100}
                            step={0.1}
                            disabled={editBlocked}
                            onChange={v => changeProfilePoint(ptIndex, { position: v / 100 })}
                          />
                          <NumberField
                            label={en ? `Left width ${ptIndex + 1}` : `左宽 ${ptIndex + 1}`}
                            caption={en ? `Left ${ptIndex + 1}` : undefined}
                            value={point.left}
                            min={0}
                            max={4}
                            step={0.1}
                            disabled={editBlocked}
                            onChange={v => changeProfilePoint(ptIndex, { left: v })}
                          />
                          <NumberField
                            label={en ? `Right width ${ptIndex + 1}` : `右宽 ${ptIndex + 1}`}
                            caption={en ? `Right ${ptIndex + 1}` : undefined}
                            value={point.right}
                            min={0}
                            max={4}
                            step={0.1}
                            disabled={editBlocked}
                            onChange={v => changeProfilePoint(ptIndex, { right: v })}
                          />
                          <button
                            type="button"
                            disabled={editBlocked}
                            aria-label={trPro(`删除宽度点 ${ptIndex + 1}`)}
                            onClick={() => replaceProfile(ps.filter((_, at) => at !== ptIndex))}
                          >
                            {trPro('删除点')}
                          </button>
                        </div>
                      </div>
                    ))}
                    <button type="button" disabled={editBlocked || ps.length >= 512} onClick={addProfilePoint}>
                      {trPro('＋ 添加宽度点')}
                    </button>
                  </div>
                )}

                <div className="figma-stroke-setting-row">
                  <span className="figma-stroke-setting-label">{tr('端点')}</span>
                  <div className="figma-stroke-setting-control">
                    <AppSelect<Stroke['cap']>
                      ariaLabel={tr('端点')}
                      value={stroke.cap}
                      disabled={editBlocked}
                      options={[
                        { value: 'butt', label: tr('平头') },
                        { value: 'round', label: tr('圆头') },
                        { value: 'square', label: tr('方头') },
                      ]}
                      onChange={cap => update(target => { if (target.strokes[index]) target.strokes[index].cap = cap })}
                    />
                  </div>
                </div>

                {['line', 'vector'].includes(node.kind) && (
                  <div className="figma-stroke-marker-row">
                    {(['startMarker', 'endMarker'] as const).map(field => (
                      <label key={field}>
                        <span>{field === 'startMarker' ? tr('起点') : tr('终点')}</span>
                        <AppSelect<NonNullable<Stroke[typeof field]>>
                          ariaLabel={tr(field === 'startMarker' ? '起点箭头' : '终点箭头')}
                          value={stroke[field] ?? 'none'}
                          disabled={editBlocked}
                          options={MARKER_OPTIONS.map(([value, label]) => ({ value, label: tr(label) }))}
                          onChange={marker => update(target => { if (target.strokes[index]) target.strokes[index][field] = marker })}
                        />
                      </label>
                    ))}
                    <button
                      type="button"
                      className="stroke-marker-swap"
                      aria-label={tr('交换起点终点箭头')}
                      title={tr('交换起点终点箭头')}
                      disabled={editBlocked}
                      onClick={() => update(target => {
                        const current = target.strokes[index]
                        if (!current) return
                        const start = current.startMarker
                        const end = current.endMarker
                        if (end && end !== 'none') current.startMarker = end
                        else delete current.startMarker
                        if (start && start !== 'none') current.endMarker = start
                        else delete current.endMarker
                      }, '交换起点终点箭头')}
                    >
                      ⇄
                    </button>
                  </div>
                )}

                <div className="figma-stroke-setting-row">
                  <span className="figma-stroke-setting-label">{tr('连接')}</span>
                  <div
                    className="figma-stroke-join-segmented"
                    role="group"
                    aria-label={tr('连接')}
                    data-testid="figma-stroke-join-segmented"
                  >
                    {JOIN_OPTIONS.map(join => (
                      <button
                        key={join}
                        type="button"
                        data-join={join}
                        aria-label={joinLabelMap[join]}
                        title={joinLabelMap[join]}
                        aria-pressed={stroke.join === join}
                        disabled={editBlocked}
                        onClick={() => update(target => { if (target.strokes[index]) target.strokes[index].join = join })}
                      >
                        <StrokeJoinIcon join={join} />
                      </button>
                    ))}
                  </div>
                </div>

                {stroke.join === 'miter' && (
                  <div className="figma-stroke-setting-row" data-testid="figma-miter-angle-row">
                    <span className="figma-stroke-setting-label">{tr('尖角角度')}</span>
                    <div className="figma-miter-angle-field">
                      <DraftInput
                        data-testid="figma-miter-angle-input"
                        aria-label={tr('尖角角度')}
                        placeholder="28.96"
                        inputMode="decimal"
                        disabled={editBlocked}
                        value={String(miterAngleDeg)}
                        normalize={raw => raw.trim().replace(/°$/, '').trim()}
                        validate={raw => {
                          const trimmed = raw.trim()
                          const num = Number(trimmed)
                          return trimmed !== '' && Number.isFinite(num) && num >= 0.12 && num <= 180
                        }}
                        onCommit={raw => update(target => {
                          const current = target.strokes[index]
                          const num = Number(raw.trim())
                          if (!current || !Number.isFinite(num) || num < 0.12 || num > 180) return
                          const nextLimit = angleDegToMiterLimit(num)
                          if (nextLimit === undefined) delete current.miterLimit
                          else current.miterLimit = nextLimit
                        }, '修改尖角角度')}
                      />
                      <span className="figma-miter-angle-unit" aria-hidden="true">°</span>
                    </div>
                  </div>
                )}
              </>
            )}

            {activeTab === 'dynamic' && (
              <div className="figma-stroke-dynamic-panel" data-testid="dynamic-stroke">
                <label className="check-row">
                  <input
                    type="checkbox"
                    aria-label={tr('启用动态描边')}
                    checked={!!node.dynamicStroke}
                    disabled={editBlocked || !dynamicSupported}
                    onChange={event => {
                      if (editBlocked || !dynamicSupported) return
                      const checked = event.target.checked
                      update(target => {
                        if (['text', 'slice'].includes(target.kind) || target.booleanOperation) return
                        if (checked) target.dynamicStroke = { frequency: 4, wiggle: 2, smoothen: 0.5 }
                        else delete target.dynamicStroke
                      }, '动态描边')
                    }}
                  />
                  {tr('启用动态描边')}
                </label>
                {node.dynamicStroke && (
                  <div className="figma-stroke-dynamic-fields">
                    <NumberField
                      label={tr('频率')}
                      value={node.dynamicStroke.frequency}
                      min={0}
                      max={100}
                      step={1}
                      disabled={editBlocked}
                      onChange={value => { if (!editBlocked) update(target => { if (target.dynamicStroke) target.dynamicStroke.frequency = value }, '动态描边频率') }}
                    />
                    <NumberField
                      label={tr('波动')}
                      value={node.dynamicStroke.wiggle}
                      min={0}
                      max={100}
                      step={1}
                      disabled={editBlocked}
                      onChange={value => { if (!editBlocked) update(target => { if (target.dynamicStroke) target.dynamicStroke.wiggle = value }, '动态描边波动') }}
                    />
                    <NumberField
                      label={tr('平滑')}
                      value={node.dynamicStroke.smoothen}
                      min={0}
                      max={1}
                      step={0.05}
                      disabled={editBlocked}
                      onChange={value => { if (!editBlocked) update(target => { if (target.dynamicStroke) target.dynamicStroke.smoothen = value }, '动态描边平滑') }}
                    />
                  </div>
                )}
              </div>
            )}

            {activeTab === 'brush' && (
              <div className="figma-stroke-brush-panel" data-testid="figma-stroke-brush-panel">
                {node.kind === 'vector' && node.network ? (
                  <VectorBrushPanel editor={editor} node={node} />
                ) : (
                  <p className="muted figma-stroke-brush-hint">{tr('矢量图层支持矢量画笔')}</p>
                )}
              </div>
            )}
          </fieldset>
        </div>
      )}
    </>
  )
}

/** Compact inline Individual Strokes control for Figma mode, revealed only when
 * `[⊞]` is toggled on or individual stroke weights are authored. */
export function FigmaIndividualStrokesRow({
  editor,
  node,
  index,
  unitScale,
  styleDescription,
  disabled = false,
  update,
}: {
  editor: Editor
  node: DesignNode
  index: number
  unitScale: number
  styleDescription?: string
  disabled?: boolean
  update: (fn: (n: DesignNode) => void, label?: string) => void
}) {
  const { tr, locale } = usePropertyText()
  const en = locale.toLowerCase().startsWith('en')
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const panelState = useEditorPanelSlice(editor, state => ({ doc: state.doc, page: state.page, busy: state.busy }))
  const [customExpandedId, setCustomExpandedId] = useState<string | null>(null)
  const [sideSelection, setSideSelection] = useState<IndividualStrokeSide | null>(null)
  const stroke = node.strokes[index]
  const effectiveWeights = stroke ? individualStrokeWeights(node, stroke) : undefined
  const detectedSide = stroke ? individualStrokeSideOf(effectiveWeights, stroke.strokeSide) : 'all'
  const hasSideBindings = Object.keys(node.bindings || {}).some(k => k.startsWith('strokeWeights.'))
  const customOpen = customExpandedId === node.id || detectedSide === 'custom' || (hasSideBindings && effectiveWeights !== undefined)
  const documentSide: IndividualStrokeSide = customOpen && effectiveWeights !== undefined ? 'custom' : detectedSide
  const activeSide: IndividualStrokeSide = sideSelection === documentSide ? sideSelection : documentSide
  useEffect(() => { setSideSelection(null); setCustomExpandedId(null) }, [node.id])
  useEffect(() => { setSideSelection(null) }, [effectiveWeights === undefined])

  if (!stroke || index !== 0 || !supportsIndividualStrokes(node)) return null

  const parents = editor.parentMap(panelState.doc)
  const editBlocked = disabled
    || editorReadOnly
    || editor.readOnly
    || panelState.busy
    || editor.state.busy
    || isProtectedPage(panelState.doc, panelState.page)
    || protectedNodeReason(panelState.doc, node.id, createProtectedNodeScope(panelState.doc, parents)) !== null
  const toolBlocked = editBlocked || interactionActive || editor.interactionActive

  const selectSide = (nextSide: IndividualStrokeSide) => {
    if (toolBlocked) return
    const prevOutcome = editor.lastChangeOutcome
    editor.lastChangeOutcome = 'idle'
    let applied = false
    update(target => {
      if (!supportsIndividualStrokes(target)) return
      const targetStroke = target.strokes[index]
      if (!targetStroke) return
      applied = true
      const currentWeights = individualStrokeWeights(target, targetStroke)
      const prevMax = currentWeights ? Math.max(0, ...currentWeights) : 0
      const baseW = prevMax > 0 ? prevMax : (targetStroke.width ?? 1) || 1
      if (nextSide === 'all') {
        if (targetStroke.width === 0 && prevMax > 0) targetStroke.width = prevMax
        delete target.strokeWeights
        delete targetStroke.sideWeights
        syncExplicitStrokeSide(targetStroke, 'all')
        clearIndividualStrokeBindings(target)
      } else {
        const next = individualStrokePresetWeights(nextSide, baseW, currentWeights)
        if (targetStroke.sideWeights !== undefined) targetStroke.sideWeights = next
        else target.strokeWeights = next
        syncExplicitStrokeSide(targetStroke, nextSide)
        if (nextSide !== 'custom') {
          clearZeroedIndividualStrokeBindings(target, next)
          targetStroke.width = baseW
        }
      }
    }, '修改四边描边')
    const readOutcome = (): Editor['lastChangeOutcome'] => editor.lastChangeOutcome
    const outcome = readOutcome()
    if (outcome === 'idle') editor.lastChangeOutcome = prevOutcome
    if (outcome === 'rejected' || (!applied && outcome !== 'committed' && outcome !== 'unchanged')) return
    setSideSelection(nextSide)
    if (nextSide === 'custom') setCustomExpandedId(node.id)
    else setCustomExpandedId(null)
  }

  const changeSideWeight = (sideIdx: 0 | 1 | 2 | 3, value: number) => {
    if (editBlocked) return
    update(target => {
      if (!supportsIndividualStrokes(target)) return
      const targetStroke = target.strokes[index]
      if (!targetStroke) return
      const fallback = targetStroke.width ?? 1
      const current = individualStrokeWeights(target, targetStroke)
      const next: [number, number, number, number] = current
        ? [...current] as [number, number, number, number]
        : [fallback, fallback, fallback, fallback]
      next[sideIdx] = value
      if (targetStroke.sideWeights !== undefined) targetStroke.sideWeights = next
      else target.strokeWeights = next
      syncExplicitStrokeSideFromWeights(targetStroke, next)
      unbindNodeProperties(target, [`strokeWeights.${sideIdx}`])
    }, INDIVIDUAL_STROKE_SIDE_LABELS[sideIdx])
  }

  return (
    <div className="figma-individual-strokes-row individual-strokes" data-testid="figma-individual-strokes-row">
      <label className="labeled-select">
        {tr('四边描边')}
        <SketchSelect
          aria-label={tr('四边描边')}
          value={activeSide}
          disabled={editBlocked}
          onChange={e => selectSide(e.target.value as IndividualStrokeSide)}
        >
          <option value="all">{tr('全部')}</option>
          <option value="top">{tr('上')}</option>
          <option value="bottom">{tr('下')}</option>
          <option value="left">{tr('左')}</option>
          <option value="right">{tr('右')}</option>
          <option value="custom">{tr('自定义')}</option>
        </SketchSelect>
      </label>
      {activeSide === 'custom' && effectiveWeights && (
        <div className="field-grid figma-individual-strokes-grid">
          {([0, 1, 2, 3] as const).map(sideIdx => {
            const labelKey = INDIVIDUAL_STROKE_SIDE_LABELS[sideIdx]
            const field = (
              <UnitNumberField
                key={labelKey}
                unitDescription={styleDescription}
                historyLabel={labelKey}
                diagnosticFamily={2}
                unit="length"
                unitScale={unitScale}
                label={tr(labelKey)}
                caption={(['T', 'R', 'B', 'L'] as const)[sideIdx]}
                value={effectiveWeights[sideIdx]}
                min={0}
                max={10000}
                disabled={editBlocked}
                onChange={v => changeSideWeight(sideIdx, v)}
              />
            )
            return (
              <PropertyVariableSlot
                key={labelKey}
                editor={editor}
                nodeId={node.id}
                path={`strokeWeights.${sideIdx}`}
                kinds={['number']}
                preserveField
                applyLabel={en ? `Apply ${tr(labelKey)} variable` : `应用${labelKey}变量`}
                boundPrefix={{ zh: `${labelKey}变量`, en: `${tr(labelKey)} variable` }}
                unbindLabel={en ? `Detach ${tr(labelKey)} variable` : `解除${labelKey}变量`}
                searchLabel="搜索描边变量"
                filterLabel="描边变量集合"
                listLabel="描边变量"
                emptyLabel="没有匹配的描边变量"
              >
                {field}
              </PropertyVariableSlot>
            )
          })}
        </div>
      )}
    </div>
  )
}
