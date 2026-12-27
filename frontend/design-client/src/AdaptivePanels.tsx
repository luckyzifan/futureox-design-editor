import { useLayoutEffect, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { AppSelect } from './AppSelect'
import { DEFAULT_LAYERS_WIDTHS, INTERFACE_SCALE_STEPS, interfacePreference, interfaceText, OFFICIAL_INSPECTOR_WIDTHS, panelMinWidth, panelWidth, useInterfacePreferences } from './interface-preference'
import { isCompositionKey } from './modal-keyboard'

import { useSketchAppearance } from './sketch-appearance'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import type { SketchAppearance } from './interface-preference'

export type ShellDensity = 'wide' | 'desk' | 'narrow'
/** Shared by the browser and Electron. 900 and 1180 match the CSS media queries. */
export const SHELL_NARROW_QUERY = '(max-width: 900px)'
export const SHELL_DESK_QUERY = '(max-width: 1180px)'
export const SHELL_WIDE_QUERY = '(min-width: 1181px)'
export function shellDensity(width: number): ShellDensity {
  if (width <= 900) return 'narrow'
  if (width <= 1180) return 'desk'
  return 'wide'
}
/** Prefer the viewport media queries so web and Electron follow the same CSS. */
export function shellDensityFromWindow(win: Pick<Window, 'innerWidth' | 'matchMedia'> | undefined): ShellDensity {
  const match = win && typeof win.matchMedia === 'function' ? win.matchMedia.bind(win) : undefined
  if (match) {
    const narrow = match(SHELL_NARROW_QUERY).matches
    const desk = match(SHELL_DESK_QUERY).matches
    const wide = match(SHELL_WIDE_QUERY).matches
    if (narrow || desk || wide) return narrow ? 'narrow' : desk ? 'desk' : 'wide'
  }
  return shellDensity(win?.innerWidth || 0)
}

function measurePanelViewport() {
  return { density: shellDensityFromWindow(window), canDockSketch: window.innerWidth >= 800, width: window.innerWidth }
}

const rootEffectOwners = new Map<string, number>()
const rootEffectPrevious = new Map<string, unknown>()
function acquireRootEffect<T>(key: string, capture: () => T) {
  const owners = (rootEffectOwners.get(key) ?? 0) + 1
  rootEffectOwners.set(key, owners)
  if (owners === 1) rootEffectPrevious.set(key, capture())
}
function releaseRootEffect<T>(key: string, restore: (previous: T) => void) {
  const owners = (rootEffectOwners.get(key) ?? 1) - 1
  if (owners > 0) {
    rootEffectOwners.set(key, owners)
    return
  }
  rootEffectOwners.delete(key)
  const previous = rootEffectPrevious.get(key)
  rootEffectPrevious.delete(key)
  restore(previous as T)
}
function restoreRootAttribute(root: HTMLElement, name: string, value: string | null) {
  if (value === null) root.removeAttribute(name)
  else root.setAttribute(name, value)
}

/** Document-independent shell preferences: never change editor history or input drafts. */
export function useAdaptivePanels(macDesktop = false) {
  const preferences = useInterfacePreferences()
  const { sketchDark, figmaDark } = useSketchAppearance()
  // The large-document workspace mounts a second App while the outer App stays
  // mounted. Root tokens belong to the document, so only the last mounted owner
  // may restore them; one App unmounting must not strip the other's theme/zoom.
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    acquireRootEffect('appearance', () => ({
      sketch: root.getAttribute('data-sketch-appearance'),
      figma: root.getAttribute('data-figma-appearance'),
    }))
    if (sketchDark) root.setAttribute('data-sketch-appearance', 'dark')
    else root.removeAttribute('data-sketch-appearance')
    if (figmaDark) root.setAttribute('data-figma-appearance', 'dark')
    else root.removeAttribute('data-figma-appearance')
    return () => releaseRootEffect<{ sketch: string | null; figma: string | null }>('appearance', previous => {
      if (typeof document === 'undefined') return
      restoreRootAttribute(document.documentElement, 'data-sketch-appearance', previous.sketch)
      restoreRootAttribute(document.documentElement, 'data-figma-appearance', previous.figma)
    })
  }, [sketchDark, figmaDark])
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    acquireRootEffect('interface-scale', () => ({
      attribute: root.getAttribute('data-interface-scale'),
      value: root.style.getPropertyValue('--workspace-ui-scale'),
    }))
    const scale = preferences.interfaceScale ?? 1
    if (scale !== 1) {
      root.style.setProperty('--workspace-ui-scale', String(scale))
      root.setAttribute('data-interface-scale', String(scale))
    } else {
      root.style.removeProperty('--workspace-ui-scale')
      root.removeAttribute('data-interface-scale')
    }
    return () => releaseRootEffect<{ attribute: string | null; value: string }>('interface-scale', previous => {
      if (typeof document === 'undefined') return
      const currentRoot = document.documentElement
      restoreRootAttribute(currentRoot, 'data-interface-scale', previous.attribute)
      if (previous.value) currentRoot.style.setProperty('--workspace-ui-scale', previous.value)
      else currentRoot.style.removeProperty('--workspace-ui-scale')
    })
  }, [preferences.interfaceScale])
  const [viewport, setViewport] = useState(measurePanelViewport)
  // Interface scale zooms the shell, so the effective layout width available
  // to the shell is innerWidth / scale. Ignoring it kept both panels open at
  // 1024px @125% and squeezed the Sketch canvas to ~408px (#4826).
  const interfaceScale = Math.max(0.5, Math.min(2, preferences.interfaceScale ?? 1))
  const width = viewport.width / interfaceScale
  const density = shellDensity(width)
  const canDockSketch = width >= 800
  const dockedSketch = density === 'narrow' && macDesktop && canDockSketch && preferences.uiMode === 'sketch'
  // Keep both side panels docked only when the effective (scale-aware) width
  // leaves a usable canvas between them. Below that, compact drawers preserve
  // the canvas instead of squeezing it under ~410px at 1024px @125% (#4826).
  const sidePanelsFit = width >= preferences.leftWidths[preferences.uiMode] + preferences.rightWidth + 360
  const dockedSidePanels = density === 'narrow' && !dockedSketch && sidePanelsFit
  const narrow = density === 'narrow' && !dockedSketch && !dockedSidePanels
  useEffect(() => {
    const apply = () => {
      const next = measurePanelViewport()
      setViewport(current => current.density === next.density && current.canDockSketch === next.canDockSketch &&
        current.width === next.width ? current : next)
    }
    apply()
    window.addEventListener('resize', apply)
    const queries = typeof window.matchMedia === 'function' ? [SHELL_NARROW_QUERY, SHELL_DESK_QUERY, SHELL_WIDE_QUERY].map(query => window.matchMedia(query)) : []
    for (const query of queries) query.addEventListener?.('change', apply)
    return () => {
      window.removeEventListener('resize', apply)
      for (const query of queries) query.removeEventListener?.('change', apply)
    }
  }, [])
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    acquireRootEffect('reduced-motion', () => root.getAttribute('data-reduced-motion'))
    root.setAttribute('data-reduced-motion', String(preferences.reducedMotion))
    return () => releaseRootEffect<string | null>('reduced-motion', previous => {
      if (typeof document === 'undefined') return
      restoreRootAttribute(document.documentElement, 'data-reduced-motion', previous)
    })
  }, [preferences.reducedMotion])
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    acquireRootEffect('lang', () => root.getAttribute('lang'))
    root.setAttribute('lang', preferences.locale)
    return () => releaseRootEffect<string | null>('lang', previous => {
      if (typeof document === 'undefined') return
      restoreRootAttribute(document.documentElement, 'lang', previous)
    })
  }, [preferences.locale])
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    acquireRootEffect('enhanced-contrast', () => root.getAttribute('data-enhanced-contrast'))
    if (preferences.figmaEnhancedContrast) root.setAttribute('data-enhanced-contrast', 'true')
    else root.removeAttribute('data-enhanced-contrast')
    return () => releaseRootEffect<string | null>('enhanced-contrast', previous => {
      if (typeof document === 'undefined') return
      restoreRootAttribute(document.documentElement, 'data-enhanced-contrast', previous)
    })
  }, [preferences.figmaEnhancedContrast])
  // Compact screens start with panels closed; opening one never hides the other's pending fields.
  const mode = preferences.uiMode
  const [compact, setCompact] = useState({ figma: { left: false, right: false }, sketch: { left: false, right: false } })
  const { left: compactLeft, right: compactRight } = compact[mode]
  const leftOpen = narrow ? compactLeft : preferences.leftOpen, rightOpen = narrow ? compactRight : preferences.rightOpen
  const setter = (side: 'left' | 'right', value: boolean | ((current: boolean) => boolean)) => {
    const current = side === 'left' ? leftOpen : rightOpen, next = typeof value === 'function' ? value(current) : value
    if (narrow) setCompact(old => ({ ...old, [mode]: { ...old[mode], [side]: next } }))
    else interfacePreference.set(side === 'left' ? { leftOpen: next } : { rightOpen: next })
  }
  return { preferences, density, dockedSketch, dockedSidePanels, leftOpen, rightOpen, setLeftOpen: (value: boolean | ((current: boolean) => boolean)) => setter('left', value), setRightOpen: (value: boolean | ((current: boolean) => boolean)) => setter('right', value),
    style: { '--workspace-layers-width': `min(${preferences.leftWidths[preferences.uiMode]}px, var(--workspace-panel-cap, max(260px, 26vw)))`, '--workspace-inspector-width': `min(${preferences.rightWidth}px, var(--workspace-panel-cap, max(260px, 26vw)))` } as CSSProperties }
}
function setShellWidthProperty(shell: HTMLElement | null | undefined, side: 'left' | 'right', value: number) {
  shell?.style.setProperty(side === 'left' ? '--workspace-layers-width' : '--workspace-inspector-width', `min(${value}px, var(--workspace-panel-cap, max(260px, 26vw)))`)
}
export function PanelResizeHandle({ side, blocked = false, canResize = () => true, onCollapse }: { side: 'left' | 'right'; blocked?: boolean; canResize?: () => boolean; onCollapse?: () => void }) {
  const preferences = useInterfacePreferences(), text = interfaceText[preferences.locale], width = side === 'left' ? preferences.leftWidth : preferences.rightWidth
  const interfaceScale = preferences.interfaceScale ?? 1
  const drag = useRef<{ id: number; x: number; width: number; visibleWidth: number; next: number; raw: number; scale: number } | null>(null)
  const defaultWidth = () => side === 'left' ? DEFAULT_LAYERS_WIDTHS[preferences.uiMode] : OFFICIAL_INSPECTOR_WIDTHS[preferences.uiMode]
  // Dragging past the collapse threshold toward the window edge closes the panel,
  // matching Figma UI3 instead of hard-stopping at the minimum width.
  const PANEL_COLLAPSE_AT = 168
  const handle = useRef<HTMLDivElement>(null)
  // Stored width is a large-screen preference, not necessarily the width under
  // the current CSS cap. A gesture must start at the edge the user can see.
  const visibleWidth = () => {
    const element = handle.current
    const panel = element?.closest<HTMLElement>(side === 'left' ? '.adaptive-layers-shell' : '.properties-workspace') || element?.parentElement
    const measured = panel?.getBoundingClientRect().width
    return measured && Number.isFinite(measured) && measured > 0 ? measured / interfaceScale : width
  }
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = handle.current
    const panel = element?.closest<HTMLElement>(side === 'left' ? '.adaptive-layers-shell' : '.properties-workspace') || element?.parentElement
    const update = () => {
      if (drag.current) return
      const next = visibleWidth()
      setMeasuredWidth(prev => (prev !== null && Math.abs(prev - next) < 0.5 ? prev : next))
    }
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : undefined
    if (panel) observer?.observe(panel)
    window.addEventListener('resize', update); update()
    return () => { observer?.disconnect(); window.removeEventListener('resize', update) }
  }, [side, width, interfaceScale])
  const releaseCapture = (element: HTMLElement, pointerId: number) => {
    try {
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture?.(pointerId)
    } catch (error) { void error }
  }
  const cancelResize = (element: HTMLElement, pointerId?: number) => {
    const start = drag.current
    if (!start || (pointerId !== undefined && start.id !== pointerId)) return
    drag.current = null
    setShellWidthProperty(element.closest<HTMLElement>('.editor-shell'), side, start.width)
    element.setAttribute('aria-valuenow', String(Math.round(start.visibleWidth)))
    setMeasuredWidth(start.visibleWidth)
    releaseCapture(element, start.id)
  }
  useEffect(() => {
    const element = handle.current
    const shell = element?.closest<HTMLElement>('.editor-shell')
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCompositionKey(event) || event.key !== 'Escape' || !drag.current || !element) return
      event.preventDefault()
      event.stopImmediatePropagation()
      cancelResize(element)
    }
    const onBlur = () => {
      if (drag.current && element) cancelResize(element)
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', onBlur)
      if (drag.current) setShellWidthProperty(shell, side, drag.current.width)
      drag.current = null
    }
  }, [side])
  const commit = (value: number) => interfacePreference.set(side === 'left' ? { leftWidth: value } : { rightWidth: value })
  return <div ref={handle} className={`panel-resize-handle panel-resize-${side}`} role="separator" tabIndex={blocked ? -1 : 0} aria-disabled={blocked || undefined}
    aria-label={`${text.resize}: ${text[side]}`} aria-orientation="vertical" aria-valuemin={panelMinWidth(side, preferences.uiMode)} aria-valuemax={480} aria-valuenow={Math.round(measuredWidth ?? width)}
    onPointerDown={event => {
      if (blocked || !canResize() || event.button !== 0 || event.isPrimary === false || drag.current) return
      event.preventDefault(); event.stopPropagation()
      try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch (error) { void error }
      drag.current = { id: event.pointerId, x: event.clientX, width, visibleWidth: visibleWidth(), next: width, raw: width, scale: interfaceScale }
    }}
    onPointerMove={event => { const start = drag.current; if (!start || start.id !== event.pointerId) return; start.raw = start.visibleWidth + (event.clientX - start.x) * (side === 'left' ? 1 : -1) / start.scale; start.next = panelWidth(start.raw, side); event.currentTarget.setAttribute('aria-valuenow', String(Math.round(start.raw < PANEL_COLLAPSE_AT && onCollapse ? 0 : start.next))); setShellWidthProperty(event.currentTarget.closest<HTMLElement>('.editor-shell'), side, start.next) }}
    onPointerUp={event => { const start = drag.current; if (!start || start.id !== event.pointerId) return; drag.current = null; releaseCapture(event.currentTarget, event.pointerId)
      const shell = event.currentTarget.closest<HTMLElement>('.editor-shell')
      if (onCollapse && start.raw < PANEL_COLLAPSE_AT) {
        // Restore the default width so reopening starts from the standard panel size.
        const restored = defaultWidth()
        commit(restored); setShellWidthProperty(shell, side, restored); onCollapse(); setMeasuredWidth(null); return
      }
      // Read the panel while the live preview is applied so the persisted width
      // reflects the CSS-capped visual width. Never remove the React-owned custom
      // property: doing so invalidates the Sketch toolbar grid, and React skips
      // restoring a style value that did not change on commit. Headless test
      // layouts report a zero box; fall back to the drag result there.
      const panel = event.currentTarget.closest<HTMLElement>(side === 'left' ? '.adaptive-layers-shell' : '.properties-workspace')
      const measured = panel?.getBoundingClientRect().width ?? 0
      const actual = measured > 0 ? panelWidth(Math.round(Math.min(start.next, measured / start.scale)), side) : start.next
      setMeasuredWidth(actual); commit(actual); setShellWidthProperty(shell, side, actual) }}
    onDoubleClick={() => { if (blocked || !canResize()) return; commit(defaultWidth()); setMeasuredWidth(null) }}
    onLostPointerCapture={event => cancelResize(event.currentTarget, event.pointerId)}
    onPointerCancel={event => cancelResize(event.currentTarget, event.pointerId)}
    onKeyDown={event => {
      if (blocked || !canResize() || event.defaultPrevented || isCompositionKey(event.nativeEvent) ||
          event.altKey || event.metaKey || event.ctrlKey ||
          !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault(); event.stopPropagation()
      commit(event.key === 'Home' ? panelMinWidth(side, preferences.uiMode) : event.key === 'End' ? 480 : panelWidth(visibleWidth() + (event.key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1) * (event.shiftKey ? 32 : 8), side))
    }} />
}
export function InterfaceSettings() {
  const preferences = useInterfacePreferences(), text = interfaceText[preferences.locale]
  const persisted = useSyncExternalStore(interfacePreference.subscribe, interfacePreference.getPersistenceSnapshot)
  return <div className="interface-settings settings-card"><h3>{text.interface}</h3>
    <label>{text.language}
      <AppSelect
        value={preferences.locale}
        ariaLabel={text.language}
        triggerTestId="interface-language"
        menuTestId="interface-language-menu"
        options={[
          { value: 'zh-CN', label: '简体中文' },
          { value: 'en', label: 'English' },
        ]}
        onChange={value => interfacePreference.set({ locale: value === 'en' ? 'en' : 'zh-CN' })}
      />
    </label>
    <p className="settings-help">{text.languageHelp}</p>
    {/* Appearance lives once in Settings' primary tab; Canvas remains here for Sketch surfaces. */}
    {(preferences.uiMode === 'sketch' ? ['sketchCanvas'] as const : []).map(setting => {
      const en = preferences.locale === 'en'
      const name = en ? 'Canvas' : '画布'
      return <label key={setting}>{name}
        <AppSelect<SketchAppearance>
          value={preferences[setting]}
          ariaLabel={name}
          triggerTestId={setting}
          menuTestId={`${setting}-menu`}
          options={[
            { value: 'system', label: en ? 'Sketch Default' : 'Sketch 默认' },
            { value: 'light', label: en ? 'Light' : '浅色' },
            { value: 'dark', label: en ? 'Dark' : '深色' },
          ]}
          onChange={value => interfacePreference.set({ [setting]: value })}
        />
      </label>
    })}
    <label>
      {preferences.locale === 'en' ? 'Interface scale' : '界面缩放'}
      <AppSelect
        value={String(preferences.interfaceScale ?? 1)}
        ariaLabel={preferences.locale === 'en' ? 'Interface scale' : '界面缩放'}
        triggerTestId="interface-scale-select"
        menuTestId="interface-scale-menu"
        options={(() => {
          const current = preferences.interfaceScale ?? 1
          const scales = INTERFACE_SCALE_STEPS.includes(current)
            ? INTERFACE_SCALE_STEPS
            : [...INTERFACE_SCALE_STEPS, current].sort((a, b) => a - b)
          return scales.map(scale => ({ value: String(scale), label: `${Math.round(scale * 100)}%` }))
        })()}
        onChange={value => interfacePreference.set({ interfaceScale: Number(value) })}
      />
    </label>
    {preferences.uiMode === 'figma' && <p className="settings-help" data-testid="interface-scale-shortcuts">
      {(() => {
        const platform = shortcutPlatform(), chord = (key: string) => formatShortcutCombo(`${platform === 'mac' ? 'Alt+Shift+Mod' : 'Mod+Shift+Alt'}+${key}`, platform)
        return preferences.locale === 'en'
          ? `Larger ${chord('=')} · Smaller ${chord('-')} · Reset ${chord('0')}`
          : `放大界面 ${chord('=')} · 缩小界面 ${chord('-')} · 重置缩放 ${chord('0')}`
      })()}
    </p>}
    <label className="settings-toggle"><input type="checkbox" checked={preferences.reducedMotion} onChange={event => interfacePreference.set({ reducedMotion: event.target.checked })} /><span>{text.motion}</span></label>
    <p className="settings-help">{text.motionHelp}</p>
    <label className="settings-toggle"><input type="checkbox" checked={preferences.rememberViewport} onChange={event => interfacePreference.set({ rememberViewport: event.target.checked })} /><span>{text.rememberViewport}</span></label>
    <p className="settings-help">{preferences.uiMode === 'sketch' ? text.rememberViewportHelpSketch : text.rememberViewportHelp}</p>
    <div className="settings-btn-row"><button type="button" onClick={() => interfacePreference.set({ leftWidths: DEFAULT_LAYERS_WIDTHS, inspectorWidths: OFFICIAL_INSPECTOR_WIDTHS, leftOpen: true, rightOpen: true })}>{text.reset}</button></div>
    {!persisted && <p role="status">{text.temporary}</p>}
  </div>
}
