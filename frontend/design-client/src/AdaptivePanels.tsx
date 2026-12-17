import { useLayoutEffect, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { AppSelect } from './AppSelect'
import { DEFAULT_LAYERS_WIDTHS, interfacePreference, interfaceText, OFFICIAL_INSPECTOR_WIDTHS, panelWidth, RIGHT_PANEL_MIN, useInterfacePreferences } from './interface-preference'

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

/** Document-independent shell preferences: never change editor history or input drafts. */
export function useAdaptivePanels(macDesktop = false) {
  const preferences = useInterfacePreferences()
  const { sketchDark, figmaDark } = useSketchAppearance()
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    if (sketchDark) root.setAttribute('data-sketch-appearance', 'dark')
    else root.removeAttribute('data-sketch-appearance')
    if (figmaDark) root.setAttribute('data-figma-appearance', 'dark')
    else root.removeAttribute('data-figma-appearance')
    return () => {
      root.removeAttribute('data-sketch-appearance')
      root.removeAttribute('data-figma-appearance')
    }
  }, [sketchDark, figmaDark])
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    const scale = preferences.interfaceScale ?? 1
    if (scale !== 1) {
      root.style.setProperty('--workspace-ui-scale', String(scale))
      root.setAttribute('data-interface-scale', String(scale))
    } else {
      root.style.removeProperty('--workspace-ui-scale')
      root.removeAttribute('data-interface-scale')
    }
    return () => {
      root.style.removeProperty('--workspace-ui-scale')
      root.removeAttribute('data-interface-scale')
    }
  }, [preferences.interfaceScale])
  const [viewport, setViewport] = useState(measurePanelViewport)
  const { density, canDockSketch, width } = viewport
  const dockedSketch = density === 'narrow' && macDesktop && canDockSketch && preferences.uiMode === 'sketch'
  // Figma keeps both side panels docked at 900px when they still leave a
  // usable canvas between them. Only fall back to compact drawers below that.
  const sidePanelsFit = width >= preferences.leftWidths[preferences.uiMode] + preferences.rightWidth + 320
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
  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement, previous = root.getAttribute('data-reduced-motion')
    root.setAttribute('data-reduced-motion', String(preferences.reducedMotion))
    return () => { if (previous === null) root.removeAttribute('data-reduced-motion'); else root.setAttribute('data-reduced-motion', previous) }
  }, [preferences.reducedMotion])
  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement, previous = root.getAttribute('lang')
    root.setAttribute('lang', preferences.locale)
    return () => { if (previous === null) root.removeAttribute('lang'); else root.setAttribute('lang', previous) }
  }, [preferences.locale])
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
export function PanelResizeHandle({ side, blocked = false, canResize = () => true, onCollapse }: { side: 'left' | 'right'; blocked?: boolean; canResize?: () => boolean; onCollapse?: () => void }) {
  const preferences = useInterfacePreferences(), text = interfaceText[preferences.locale], width = side === 'left' ? preferences.leftWidth : preferences.rightWidth
  const interfaceScale = preferences.interfaceScale ?? 1
  const drag = useRef<{ id: number; x: number; width: number; visibleWidth: number; next: number; raw: number; scale: number } | null>(null)
  const defaultWidth = () => side === 'left' ? DEFAULT_LAYERS_WIDTHS[preferences.uiMode] : OFFICIAL_INSPECTOR_WIDTHS[preferences.uiMode]
  // Dragging past the collapse threshold toward the window edge closes the panel,
  // matching Figma UI3 instead of hard-stopping at the minimum width.
  const PANEL_COLLAPSE_AT = 168
  const [preview, setPreview] = useState<number | null>(null)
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
  useEffect(() => { const shell = handle.current?.closest<HTMLElement>('.editor-shell'); return () => { if (drag.current) shell?.style.setProperty(side === 'left' ? '--workspace-layers-width' : '--workspace-inspector-width', `min(${drag.current.width}px, var(--workspace-panel-cap, max(260px, 26vw)))`); drag.current = null } }, [side])
  const commit = (value: number) => interfacePreference.set(side === 'left' ? { leftWidth: value } : { rightWidth: value })
  return <div ref={handle} className={`panel-resize-handle panel-resize-${side}`} role="separator" tabIndex={blocked ? -1 : 0} aria-disabled={blocked || undefined}
    aria-label={`${text.resize}: ${text[side]}`} aria-orientation="vertical" aria-valuemin={side === 'left' ? 208 : RIGHT_PANEL_MIN} aria-valuemax={480} aria-valuenow={Math.round(preview ?? measuredWidth ?? width)}
    onPointerDown={event => { if (blocked || !canResize() || event.button !== 0) return; event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture?.(event.pointerId); drag.current = { id: event.pointerId, x: event.clientX, width, visibleWidth: visibleWidth(), next: width, raw: width, scale: interfaceScale } }}
    onPointerMove={event => { const start = drag.current; if (!start || start.id !== event.pointerId) return; start.raw = start.visibleWidth + (event.clientX - start.x) * (side === 'left' ? 1 : -1) / start.scale; start.next = panelWidth(start.raw, side); event.currentTarget.setAttribute('aria-valuenow', String(Math.round(start.raw < PANEL_COLLAPSE_AT && onCollapse ? 0 : start.next))); const shell = event.currentTarget.closest<HTMLElement>('.editor-shell'); shell?.style.setProperty(side === 'left' ? '--workspace-layers-width' : '--workspace-inspector-width', `min(${start.next}px, var(--workspace-panel-cap, max(260px, 26vw)))`) }}
    onPointerUp={event => { const start = drag.current; if (!start || start.id !== event.pointerId) return; drag.current = null; setPreview(null); event.currentTarget.releasePointerCapture?.(event.pointerId)
      if (onCollapse && start.raw < PANEL_COLLAPSE_AT) {
        // Restore the default width so reopening starts from the standard panel size.
        commit(defaultWidth()); onCollapse(); setMeasuredWidth(null); return
      }
      // Persist what the viewport cap actually allowed, not the raw pointer
      // delta. Removing the live min() lets the CSS cap resolve, and the
      // layout read below clamps the stored preference to it. Headless test
      // layouts report a zero box; fall back to the drag result there.
      const shell = event.currentTarget.closest<HTMLElement>('.editor-shell')
      shell?.style.removeProperty(side === 'left' ? '--workspace-layers-width' : '--workspace-inspector-width')
      const panel = event.currentTarget.closest<HTMLElement>(side === 'left' ? '.adaptive-layers-shell' : '.properties-workspace')
      const measured = panel?.getBoundingClientRect().width ?? 0
      const actual = measured > 0 ? panelWidth(Math.round(Math.min(start.next, measured / start.scale)), side) : start.next
      setMeasuredWidth(actual); commit(actual) }}
    onDoubleClick={() => { if (blocked || !canResize()) return; commit(defaultWidth()); setPreview(null); setMeasuredWidth(null) }}
    onLostPointerCapture={event => { if (!drag.current) return; drag.current = null; setPreview(null); event.currentTarget.closest<HTMLElement>('.editor-shell')?.style.setProperty(side === 'left' ? '--workspace-layers-width' : '--workspace-inspector-width', `min(${width}px, var(--workspace-panel-cap, max(260px, 26vw)))`) }}
    onPointerCancel={event => { drag.current = null; setPreview(null); event.currentTarget.closest<HTMLElement>('.editor-shell')?.style.setProperty(side === 'left' ? '--workspace-layers-width' : '--workspace-inspector-width', `min(${width}px, var(--workspace-panel-cap, max(260px, 26vw)))`) }}
    onKeyDown={event => { if (blocked || !canResize() || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); event.stopPropagation(); commit(event.key === 'Home' ? (side === 'left' ? 208 : RIGHT_PANEL_MIN) : event.key === 'End' ? 480 : panelWidth(visibleWidth() + (event.key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1) * (event.shiftKey ? 32 : 8), side)) }} />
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
    {(['sketchAppearance', ...(preferences.uiMode === 'sketch' ? ['sketchCanvas'] as const : [])] as const).map(setting => {
      const ui = setting === 'sketchAppearance', en = preferences.locale === 'en'
      const name = ui ? (en ? 'Appearance' : '外观') : (en ? 'Canvas' : '画布')
      return <label key={setting}>{name}
        <AppSelect<SketchAppearance>
          value={preferences[setting]}
          ariaLabel={name}
          triggerTestId={setting}
          menuTestId={`${setting}-menu`}
          options={[
            { value: 'system', label: ui ? (en ? 'System Default' : '系统默认') : (en ? 'Sketch Default' : 'Sketch 默认') },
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
        options={[0.75, 0.9, 1, 1.1, 1.25, 1.5].map(scale => ({ value: String(scale), label: `${Math.round(scale * 100)}%` }))}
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
    <p className="settings-help">{text.rememberViewportHelp}</p>
    <div className="settings-btn-row"><button type="button" onClick={() => interfacePreference.set({ leftWidths: DEFAULT_LAYERS_WIDTHS, inspectorWidths: OFFICIAL_INSPECTOR_WIDTHS, leftOpen: true, rightOpen: true })}>{text.reset}</button></div>
    {!persisted && <p role="status">{text.temporary}</p>}
  </div>
}
