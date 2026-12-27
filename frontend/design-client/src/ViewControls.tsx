import { dispatchEditorCommand } from './editor-commands'
import { sketchLayoutShown } from './sketch-canvas-grids'
import { desktopBridge } from './desktop'
import { formatShortcutCombo, shortcutLabel, shortcutPlatform } from './shortcut-profiles'
import { platformModifierText } from './interface-messages'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { requestShortcutReference } from './shortcut-reference-session'
import { interfacePreference, useInterfacePreferences, useInterfaceText, type SketchAppearance } from './interface-preference'
import { guidesLockedPreference, resetRulerOrigin, useGuidesLocked, useRulerOrigin } from './guides-preferences'
import type { Editor } from './engine'
import { zoomAt, zoomStep, MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM } from './canvas-camera'
import { animateCanvasCamera } from './canvas-camera-animation'
import { NumberField } from './fields'
import { PendingEditContext } from './pending-edit-context'
import { Check, ChevronRight } from 'lucide-react'
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useEditorPanelSlice } from './editor-selectors'
import { AppSelect } from './AppSelect'
import { bodyPortalScale } from './menu-placement-scale'
import { wholeRowsMaxHeight } from './menu-rows'
import { isCompositionKey } from './modal-keyboard'

function hidePopoverSafe(panel: HTMLElement | null) {
  if (!panel || typeof panel.hidePopover !== 'function') return
  try {
    panel.hidePopover()
  } catch (error) {
    void error
  }
}

const noopSubscribe = () => () => {}

/** Isolated camera-subscribing summary so 60-120fps pinch/wheel zooming does not
 * re-render the full 400-line ViewControls menu tree on every camera frame. */
const ViewZoomSummary = memo(function ViewZoomSummary({
  editor,
  sketch,
  label,
}: {
  editor: Editor
  sketch: boolean
  label: string
}) {
  const liveZoom = useSyncExternalStore(
    editor.subscribeCamera,
    () => editor.effectiveView().zoom,
    () => editor.state.view.zoom,
  )
  const zoomPercentage = sketch ? Math.floor(liveZoom * 100 + 1e-9) : Number((liveZoom * 100).toFixed(1))
  return <summary aria-label={label} aria-haspopup="dialog" data-testid="zoom-readout">{zoomPercentage}%</summary>
})

const ViewZoomNumberField = memo(function ViewZoomNumberField({
  editor,
  sketch,
  active,
  label,
  onZoom,
  onCloseMenu,
}: {
  editor: Editor
  sketch: boolean
  active: boolean
  label: string
  onZoom: (value: number) => void
  onCloseMenu: (restoreFocus?: boolean) => void
}) {
  const liveZoom = useSyncExternalStore(
    active ? editor.subscribeCamera : noopSubscribe,
    () => editor.effectiveView().zoom,
    () => editor.state.view.zoom,
  )
  return (
    <PendingEditContext.Provider value={null}><NumberField
      label={label}
      unit={sketch ? 'number' : 'percent'}
      unitSuffix=""
      value={liveZoom * 100}
      min={MIN_CANVAS_ZOOM * 100}
      max={MAX_CANVAS_ZOOM * 100}
      clampMinimum
      clampMaximum
      rejectInvalidOnSubmit
      onChange={(v) => onZoom(v / 100)}
      onSubmit={() => {
        // Enter applies the zoom, dismisses the dropdown and hands the
        // keyboard back to the canvas (single-key tools keep working).
        onCloseMenu()
        const focusCanvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusCanvas)
        else setTimeout(focusCanvas, 0)
      }}
      onCancel={() => onCloseMenu(true)}
    /></PendingEditContext.Provider>
  )
})

const ViewZoomPresets = memo(function ViewZoomPresets({
  editor,
  sketch,
  active,
  locale,
  zoom50Key,
  zoom100Key,
  zoom200Key,
  onZoom,
  onCloseMenu,
}: {
  editor: Editor
  sketch: boolean
  active: boolean
  locale: 'zh-CN' | 'en'
  zoom50Key?: string
  zoom100Key?: string
  zoom200Key?: string
  onZoom: (value: number) => void
  onCloseMenu: (restoreFocus?: boolean) => void
}) {
  const liveZoom = useSyncExternalStore(
    active ? editor.subscribeCamera : noopSubscribe,
    () => editor.effectiveView().zoom,
    () => editor.state.view.zoom,
  )
  const shortcutFor = (p: number) => p === 50 ? zoom50Key : p === 100 ? zoom100Key : p === 200 ? zoom200Key : undefined
  const figmaPresetPrefix = { 'zh-CN': '缩放至 ', en: 'Zoom to ' }[locale]
  return (
    <div className={sketch ? "zoom-presets" : "zoom-presets figma-zoom-presets"}>
      {(sketch ? [25, 50, 100, 200, 400, 800] : [50, 100, 200]).map((p) => {
        const keyLabel = !sketch ? shortcutFor(p) : undefined
        return (
          <button type="button" key={p} aria-pressed={Math.abs(liveZoom * 100 - p) < .05}
            onClick={() => { onZoom(p / 100); onCloseMenu() }}>
            {sketch ? `${p}%` : `${figmaPresetPrefix}${p}%`}
            {keyLabel && <kbd>{keyLabel}</kbd>}
          </button>
        )
      })}
    </div>
  )
})
export function ViewControls({
  editor,
  size,
  fit,
  compact = false,
  outlineAvailable = true,
}: {
  editor: Editor
  compact?: boolean
  outlineAvailable?: boolean
  size: { width: number; height: number }
  fit: (selection?: boolean) => void
}) {
  const text = useInterfaceText()
  const preferences = useInterfacePreferences()
  const { locale, uiMode, figmaPropertyLabels } = preferences
  const sketch = uiMode === 'sketch'
  const viewState = useEditorPanelSlice(
    editor,
    panel => ({
      tool: panel.tool,
      hasSelection: panel.selection.length > 0,
      grid: panel.grid,
      checkerboard: panel.checkerboard,
      snap: panel.snap,
      snapPixels: panel.snapPixels,
      pixelGrid: panel.pixelGrid,
      rulers: !!panel.rulers,
      outlines: !!panel.outlines,
      outlineHiddenLayers: panel.outlineHiddenLayers !== false,
      outlineObjectBounds: !!panel.outlineObjectBounds,
      showOverview: !!panel.showOverview,
      showAuthoredLayout: panel.showAuthoredLayout !== false,
      pixelPreview: panel.pixelPreview,
      scrollWheelZoom: panel.scrollWheelZoom,
      interactionActive: editor.interactionActive,
      sketchLayoutVisible: sketch ? sketchLayoutShown(editor) : false,
    }),
    undefined,
    [sketch],
  )
  const profile = useShortcutProfile()
  const profileMode = useShortcutProfileMode()
  const shortcut = { profile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, profileExplicit: profileMode !== 'follow-layout' }
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const centerKey = shortcutLabel('center-selection', shortcut)
  const topFrameKey = shortcutLabel('zoom-top-level-frame', { ...shortcut, uiMode })
  const layoutGuidesKey = shortcutLabel('toggle-layout-guides', shortcut)
  const overviewKey = shortcutLabel('toggle-overview', shortcut)
  const pixelGridKey = shortcutLabel('toggle-pixel-grid', shortcut)
  const pixelPreviewKey = shortcutLabel('toggle-pixel-preview', shortcut)
  const pixelSnapKey = shortcutLabel('toggle-pixel-snapping', shortcut)
  const prototypingKey = shortcutLabel('sketch-show-prototyping', shortcut)
  const shortcutReferenceKey = shortcutLabel('open-shortcut-reference', shortcut)
  const zoom50Key = shortcutLabel('zoom-50', shortcut)
  const zoom100Key = shortcutLabel('zoom-100', shortcut)
  const zoom200Key = shortcutLabel('zoom-200', shortcut)
  const zoomToolKey = shortcutLabel('set-tool-zoom', shortcut)
  const zoomInKey = shortcutLabel('zoom-in', shortcut)
  const zoomOutKey = shortcutLabel('zoom-out', shortcut)
  const outlinesKey = shortcutLabel('toggle-outlines', shortcut)
  const rulersKey = shortcutLabel('toggle-rulers', shortcut)
  const commentsKey = shortcutLabel('figma-show-comments', shortcut) || formatShortcutCombo('Shift+C', shortcut.platform)
  const annotationsKey = shortcutLabel('set-tool-annotate', shortcut) || formatShortcutCombo('Shift+Y', shortcut.platform)
  const sketchToolbarZoom = sketch && compact
  const figmaCompactZoom = !sketch && compact
  const guidesLocked = useGuidesLocked()
  const rulerOrigin = useRulerOrigin(editor)
  const menu = useRef<HTMLDetailsElement>(null)
  const pixelId = useId()
  const pixelTrigger = useRef<HTMLButtonElement>(null)
  const pixelList = useRef<HTMLDivElement>(null)
  const outlineId = useId()
  const outlineTrigger = useRef<HTMLButtonElement>(null)
  const outlineList = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pixelOpen, setPixelOpen] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const menuBody = useRef<HTMLDivElement>(null)
  const [menuScroll, setMenuScroll] = useState({ top: false, bottom: false })
  const updateMenuScroll = () => {
    const body = menuBody.current
    if (!body) return
    const top = body.scrollTop > 1
    const bottom = body.scrollTop + body.clientHeight < body.scrollHeight - 1
    setMenuScroll(previous => previous.top === top && previous.bottom === bottom ? previous : { top, bottom })
  }
  const closeMenu = (restoreFocus = false) => {
    if (menu.current) menu.current.open = false
    setMenuOpen(false)
    setPixelOpen(false)
    setOutlineOpen(false)
    setMenuScroll({ top: false, bottom: false })
    if (restoreFocus) menu.current?.querySelector('summary')?.focus({ preventScroll: true })
  }
  useEffect(() => {
    const dismiss = (event: Event) => {
      const target = event.target as Node | null
      if (menu.current && !menu.current.contains(target) && !menuBody.current?.contains(target)) closeMenu()
    }
    const blur = () => closeMenu()
    document.addEventListener('pointerdown', dismiss, true); window.addEventListener('blur', blur)
    return () => { document.removeEventListener('pointerdown', dismiss, true); window.removeEventListener('blur', blur) }
  }, [])
  useEffect(() => {
    if (!menuOpen) return
    const update = () => updateMenuScroll()
    update()
    const body = menuBody.current
    body?.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(update) : undefined
    return () => {
      body?.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [menuOpen])
  useLayoutEffect(() => {
    const root = menu.current
    if (!root) return
    const fit = (event?: Event) => {
      if (event && event.type === 'toggle' && event.target !== root) return
      const body = menuBody.current ?? root.querySelector<HTMLElement>('.view-menu-body')
      if (!body) return
      if (!root.open) {
        body.style.position = ''
        body.style.top = ''
        body.style.left = ''
        body.style.right = ''
        body.style.bottom = ''
        body.style.zIndex = ''
        body.style.maxHeight = ''
        body.style.overflowY = ''
        return
      }
      if (sketchToolbarZoom || (sketch && root.closest('.sketch-window-zoom'))) {
        const summary = root.querySelector<HTMLElement>(':scope > summary')
        const anchor = summary?.getBoundingClientRect()
        const scale = sketchToolbarZoom ? bodyPortalScale() : 1
        const rawWidth = Math.max(body.offsetWidth, 238)
        const visualWidth = rawWidth * scale
        const top = anchor && anchor.height > 0 ? Math.max(8, Math.round(anchor.bottom + 6)) : 52
        const rawLeft = anchor && anchor.width > 0 ? Math.round(anchor.right - visualWidth) : window.innerWidth - visualWidth - 8
        const left = Math.max(8, Math.min(window.innerWidth - visualWidth - 8, rawLeft))
        body.style.position = 'fixed'
        body.style.zIndex = sketchToolbarZoom ? '940' : '820'
        body.style.top = `${top}px`
        body.style.left = `${left}px`
        body.style.right = 'auto'
        body.style.bottom = 'auto'
        body.style.maxHeight = ''
        const available = Math.max(180, Math.floor((window.innerHeight - top - 8) / scale))
        body.style.maxHeight = `${wholeRowsMaxHeight(body, available)}px`
        body.style.overflowY = 'auto'
        updateMenuScroll()
        return
      }
      if (sketch || !root.closest('.properties-zoom')) {
        body.style.maxHeight = ''
        return
      }
      const top = body.getBoundingClientRect().top
      const available = Math.max(180, Math.floor(window.innerHeight - top - 8))
      body.style.maxHeight = ''
      body.style.maxHeight = `${wholeRowsMaxHeight(body, available)}px`
      updateMenuScroll()
    }
    const onScroll = (event: Event) => {
      if (!root.open) return
      const body = menuBody.current ?? root.querySelector<HTMLElement>('.view-menu-body')
      if (body && event.target instanceof Node && body.contains(event.target)) return
      fit()
    }
    if (menuOpen) fit()
    root.addEventListener('toggle', fit)
    window.addEventListener('resize', fit)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      root.removeEventListener('toggle', fit)
      window.removeEventListener('resize', fit)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [sketch, sketchToolbarZoom, menuOpen])
  useLayoutEffect(() => {
    if (!pixelOpen && !outlineOpen) return
    // A canvas right-click must dismiss both levels of this menu and still
    // reach the canvas context-menu handler. Do not prevent the event.
    const dismiss = () => {
      setPixelOpen(false)
      setOutlineOpen(false)
      if (menu.current?.open) menu.current.open = false
    }
    document.addEventListener('contextmenu', dismiss, true)
    return () => document.removeEventListener('contextmenu', dismiss, true)
  }, [pixelOpen, outlineOpen])
  useLayoutEffect(() => {
    const panel = pixelList.current, trigger = pixelTrigger.current
    const body = menuBody.current ?? menu.current?.querySelector('.view-menu-body')
    if (!pixelOpen || !panel || !trigger || !body) return
    try { panel.showPopover?.() } catch (error) { void error }
    const place = () => {
      const anchor = trigger.getBoundingClientRect(), parent = body.getBoundingClientRect()
      const left = parent.left - panel.offsetWidth - 4
      panel.style.left = `${Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8, left >= 8 ? left : parent.right + 4))}px`
      panel.style.top = `${Math.max(8, Math.min(window.innerHeight - panel.offsetHeight - 8, anchor.top))}px`
    }
    place()
    panel.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    body.addEventListener('scroll', place)
    return () => {
      window.removeEventListener('resize', place)
      body.removeEventListener('scroll', place)
      hidePopoverSafe(panel)
    }
  }, [pixelOpen])
  useLayoutEffect(() => {
    const panel = outlineList.current, trigger = outlineTrigger.current
    const body = menuBody.current ?? menu.current?.querySelector('.view-menu-body')
    if (!outlineOpen || !panel || !trigger || !body) return
    try { panel.showPopover?.() } catch (error) { void error }
    const place = () => {
      const anchor = trigger.getBoundingClientRect(), parent = body.getBoundingClientRect()
      const width = panel.offsetWidth || 216
      const height = panel.offsetHeight || 104
      const left = parent.left - width - 4
      panel.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, left >= 8 ? left : parent.right + 4))}px`
      panel.style.top = `${Math.max(8, Math.min(window.innerHeight - height - 8, anchor.top))}px`
    }
    place()
    const first = panel.querySelector<HTMLButtonElement>('button:not(:disabled)')
    first?.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    body.addEventListener('scroll', place)
    return () => {
      window.removeEventListener('resize', place)
      body.removeEventListener('scroll', place)
      hidePopoverSafe(panel)
    }
  }, [outlineOpen])
  const zoom = (value: number) => {
    // Parked wheel cameras must land before button math: otherwise the next
    // rAF commit rolls the button's zoom back to the pre-click camera.
    const view = editor.flushPendingView()
    const target = zoomAt(view, value, { x: size.width / 2, y: size.height / 2 })
    if (sketch && preferences.sketchAnimateZoom && !preferences.reducedMotion && animateCanvasCamera(editor, target)) return
    editor.setViewFromCommand(target)
  }
  const stepZoom = (direction: 1 | -1) => {
    // Sketch zoom steps share the zoom-in/out command semantics so Animate
    // Zoom, Zoom In On Selection and Zoom Back apply from the toolbar too.
    if (sketch) { void dispatchEditorCommand(editor, direction === 1 ? 'zoom-in' : 'zoom-out'); return }
    zoom(zoomStep(editor.effectiveView().zoom, direction, uiMode))
  }
  const preview = (value: 0 | 1 | 2) =>
    editor.set({ pixelPreview: value, ...(value ? { lastPixelPreview: value } : {}) })
  const zoomSteps = compact && <div className="zoom-steps">
    {(sketch ? [-1, 1] : [1, -1]).map(direction => {
      const title = direction === 1 ? text.zoomIn : text.zoomOut
      const key = shortcutLabel(direction === 1 ? 'zoom-in' : 'zoom-out', shortcut)
      return <button type="button" key={direction} title={title}
        onClick={() => { stepZoom(direction === 1 ? 1 : -1); if (sketch) closeMenu(true) }}>
        {sketch ? direction === 1 ? '＋' : '−' : title}{!sketch && key && <kbd>{key}</kbd>}
      </button>
    })}
  </div>
  const fitAllKey = shortcutLabel('zoom-fit', shortcut)
  const fitSelectionKey = shortcutLabel('zoom-selection', shortcut)
  const fitButtons = <>
    <button type="button" onClick={() => { fit(); closeMenu() }}>{text.fitAll}{fitAllKey && <kbd>{fitAllKey}</kbd>}</button>
    {(sketch || viewState.hasSelection) && <button type="button" onClick={() => { fit(true); closeMenu() }}>
      {text.fitSelection}{fitSelectionKey && <kbd>{fitSelectionKey}</kbd>}
    </button>}
  </>
  const figmaPixelPreviewSubmenu = (
    <div className="pixel-preview-submenu" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPixelOpen(false)
    }}>
      <button type="button" ref={pixelTrigger} aria-haspopup="menu" aria-expanded={pixelOpen}
        aria-controls={pixelOpen ? pixelId : undefined} onClick={() => { setOutlineOpen(false); setPixelOpen(!pixelOpen) }}
        onKeyDown={event => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowDown') return
          event.preventDefault()
          setOutlineOpen(false)
          setPixelOpen(true)
        }}>{text.pixelPreview}{viewState.pixelPreview > 0 && <small className="pixel-preview-badge">{viewState.pixelPreview}×</small>}{pixelPreviewKey && <kbd>{pixelPreviewKey}</kbd>}<ChevronRight size={14} aria-hidden="true" /></button>
      {pixelOpen && <div ref={pixelList} id={pixelId} popover="manual" role="menu" aria-label={text.pixelPreview}
        onKeyDown={event => {
          if (isCompositionKey(event.nativeEvent)) return
          if (event.key === 'Escape' || event.key === 'ArrowLeft') {
            event.preventDefault(); event.stopPropagation()
            pixelTrigger.current?.focus({ preventScroll: true })
            setPixelOpen(false)
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const choices = Array.from(event.currentTarget.querySelectorAll('button'))
          const index = choices.findIndex(choice => choice === event.target)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? 2 :
            (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
          choices[next]?.focus()
        }}>
        {([0, 1, 2] as const).map(value => <button type="button" key={value} role="menuitemradio" tabIndex={-1}
          aria-checked={viewState.pixelPreview === value} onClick={() => { preview(value); closeMenu(true) }}>
          <span className="pixel-preview-check" aria-hidden="true">{viewState.pixelPreview === value && <Check size={13} />}</span>
          {value === 0 ? label('关闭', 'Disabled') : `${value}×`}
        </button>)}
      </div>}
    </div>
  )
  const figmaOutlineSubmenu = outlineAvailable && (
    <div className="view-outline-submenu" data-testid="view-outline-options" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOutlineOpen(false)
    }}>
      <button type="button" ref={outlineTrigger} data-testid="view-outline-trigger" aria-haspopup="menu" aria-expanded={outlineOpen}
        aria-controls={outlineOpen ? outlineId : undefined}
        onClick={() => { setPixelOpen(false); setOutlineOpen(!outlineOpen) }}
        onKeyDown={event => {
          if (event.key === 'ArrowRight') {
            event.preventDefault(); event.stopPropagation()
            setPixelOpen(false)
            setOutlineOpen(true)
          } else if (event.key === 'ArrowLeft' && outlineOpen) {
            event.preventDefault(); event.stopPropagation()
            setOutlineOpen(false)
          }
        }}>
        <span>{label('轮廓', 'Outlines')}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>
      {outlineOpen && <div ref={outlineList} id={outlineId} popover="manual" role="menu"
        data-testid="view-outline-submenu" aria-label={label('轮廓', 'Outlines')}
        onKeyDown={event => {
          if (isCompositionKey(event.nativeEvent)) return
          if (event.key === 'Escape' || event.key === 'ArrowLeft') {
            event.preventDefault(); event.stopPropagation()
            outlineTrigger.current?.focus({ preventScroll: true })
            setOutlineOpen(false)
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          event.preventDefault(); event.stopPropagation()
          const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
          if (!choices.length) return
          const index = choices.findIndex(choice => choice === event.target)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 :
            (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
          choices[next]?.focus({ preventScroll: true })
        }}>
        <button type="button" role="menuitemcheckbox" tabIndex={-1} data-testid="view-outline-show"
          aria-checked={viewState.outlines} disabled={viewState.interactionActive}
          onClick={() => editor.set({ outlines: !viewState.outlines })}>
          <span className="view-submenu-check" aria-hidden="true">{viewState.outlines && <Check size={13} />}</span>
          <span>{label('显示轮廓', 'Show outlines')}</span>
          {outlinesKey && <kbd>{outlinesKey}</kbd>}
        </button>
        <button type="button" role="menuitemcheckbox" tabIndex={-1} data-testid="view-outline-hidden"
          aria-checked={viewState.outlineHiddenLayers}
          onClick={() => editor.set({ outlineHiddenLayers: !viewState.outlineHiddenLayers })}>
          <span className="view-submenu-check" aria-hidden="true">{viewState.outlineHiddenLayers && <Check size={13} />}</span>
          <span>{label('包含隐藏图层', 'Include hidden layers')}</span>
        </button>
        <button type="button" role="menuitemcheckbox" tabIndex={-1} data-testid="view-outline-bounds"
          aria-checked={viewState.outlineObjectBounds}
          onClick={() => editor.set({ outlineObjectBounds: !viewState.outlineObjectBounds })}>
          <span className="view-submenu-check" aria-hidden="true">{viewState.outlineObjectBounds && <Check size={13} />}</span>
          <span>{label('包含对象边界', 'Include object bounds')}</span>
        </button>
      </div>}
    </div>
  )
  return (
    <div
      className={`canvas-controls ${compact ? 'compact-controls' : ''}`}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDownCapture={(e) => {
        if (!menu.current?.open || isCompositionKey(e.nativeEvent)) return
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
        const target = e.target as HTMLElement | null
        if (!target) return
        // Leave nested submenus, app-owned selects, and numeric spinbutton/text inputs alone.
        if (target.closest('.pixel-preview-submenu [role="menu"], .view-outline-submenu [role="menu"], .app-select, .app-select-menu') || target.tagName === 'SELECT') return
        if (target.tagName === 'TEXTAREA' || target.getAttribute('role') === 'spinbutton' ||
            (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox')) return
        const body = menuBody.current ?? menu.current.querySelector<HTMLElement>('.view-menu-body')
        if (!body) return
        const items = [...body.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
          .filter(el => !el.closest('.pixel-preview-submenu [role="menu"], .view-outline-submenu [role="menu"], .app-select-menu'))
        if (!items.length) return
        e.preventDefault()
        e.stopPropagation()
        const idx = items.indexOf(target)
        const next = e.key === 'Home' ? 0
          : e.key === 'End' ? items.length - 1
          : idx < 0
            ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
            : (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next]?.focus({ preventScroll: true })
        items[next]?.scrollIntoView?.({ block: 'nearest' })
      }}
      onKeyDown={(e) => {
        // Global ⌘K belongs to the command search even while this menu is
        // open. Close the view menu before letting ⌘K propagate so the two
        // overlays never overlap.
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
          if (menu.current?.open) closeMenu()
          return
        }
        if (!isCompositionKey(e.nativeEvent) && e.key === 'Escape' && menu.current?.open) {
          e.stopPropagation(); closeMenu(true); e.preventDefault(); return
        }
        const target = e.target as HTMLElement | null
        if (menu.current?.open || target?.closest('input, select, textarea, [contenteditable="true"]')) {
          e.stopPropagation()
        }
      }}
    >
      {!compact && <button type="button" title={text.zoomOut} onClick={() => stepZoom(-1)}>
        −
      </button>}
      <details ref={menu} className="view-menu" onToggle={event => {
        if (event.target !== event.currentTarget) return
        setMenuOpen(event.currentTarget.open)
        if (!event.currentTarget.open) {
          setPixelOpen(false)
          setOutlineOpen(false)
          setMenuScroll({ top: false, bottom: false })
        } else {
          document.dispatchEvent(new Event('shared-tooltip-dismiss'))
          if (!sketch) event.currentTarget.querySelector<HTMLInputElement>('input[role="spinbutton"]')?.focus()
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => updateMenuScroll())
        }
      }}>
        <ViewZoomSummary editor={editor} sketch={sketch} label={text.zoomView} />
        {sketchToolbarZoom ? (menuOpen && createPortal(
          <div ref={menuBody} className="view-menu-body" data-testid="view-menu-body" data-sketch-zoom-menu="true" data-ui-mode={uiMode}
            onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()} onScroll={updateMenuScroll}
            role="dialog" aria-label={label('视图菜单', 'View menu')}>
            <div className="menu-scroll-hint" data-direction="top" data-testid="view-menu-scroll-top" data-visible={menuScroll.top || undefined} aria-hidden="true" />
            <button type="button" data-testid="sketch-zoom-tool" aria-pressed={viewState.tool === 'zoom'}
              onClick={() => { editor.set({ tool: 'zoom' }); closeMenu() }}>
              <span className="view-submenu-check" aria-hidden="true">{viewState.tool === 'zoom' && <Check size={13} />}</span>
              {label('缩放', 'Zoom')}{zoomToolKey && <kbd>{zoomToolKey}</kbd>}
            </button>
            <button type="button" data-testid="sketch-zoom-in" title={text.zoomIn}
              onClick={() => { stepZoom(1) }}>
              {label('放大', 'Zoom In')}{zoomInKey && <kbd>{zoomInKey}</kbd>}
            </button>
            <button type="button" data-testid="sketch-zoom-out" title={text.zoomOut}
              onClick={() => { stepZoom(-1) }}>
              {label('缩小', 'Zoom Out')}{zoomOutKey && <kbd>{zoomOutKey}</kbd>}
            </button>
            <hr className="view-menu-divider" />
            <button type="button" data-testid="sketch-zoom-actual"
              onClick={() => { zoom(1); closeMenu(true) }}>
              {label('实际尺寸', 'Actual Size')}{zoom100Key && <kbd>{zoom100Key}</kbd>}
            </button>
            <button type="button" data-testid="sketch-zoom-canvas"
              onClick={() => { fit(); closeMenu(true) }}>
              {label('适应画布', 'Canvas')}{fitAllKey && <kbd>{fitAllKey}</kbd>}
            </button>
            {viewState.hasSelection && <>
              <hr className="view-menu-divider" />
              <button type="button" data-testid="sketch-zoom-selection"
                onClick={() => { fit(true); closeMenu(true) }}>
                {label('选中项', 'Selection')}{fitSelectionKey && <kbd>{fitSelectionKey}</kbd>}
              </button>
              <button type="button" data-testid="sketch-zoom-frame"
                onClick={() => {
                  closeMenu(true)
                  void dispatchEditorCommand(editor, 'zoom-top-level-frame')
                }}>
                {label('画框', 'Frame')}{topFrameKey && <kbd>{topFrameKey}</kbd>}
              </button>
              <button type="button" data-testid="sketch-zoom-center"
                onClick={() => {
                  closeMenu(true)
                  void dispatchEditorCommand(editor, 'center-selection')
                }}>
                {label('居中选中项', 'Center Selection')}{centerKey && <kbd>{centerKey}</kbd>}
              </button>
            </>}
            <div className="menu-scroll-hint" data-direction="bottom" data-testid="view-menu-scroll-bottom" data-visible={menuScroll.bottom || undefined} aria-hidden="true" />
          </div>,
          document.body,
        )) : figmaCompactZoom ? (
        <div ref={menuBody} className="view-menu-body" data-testid="view-menu-body" data-figma-zoom-menu="true" onScroll={updateMenuScroll} role={menuOpen ? 'dialog' : undefined} aria-label={menuOpen ? label('视图菜单', 'View menu') : undefined}>
          <div className="menu-scroll-hint" data-direction="top" data-testid="view-menu-scroll-top" data-visible={menuScroll.top || undefined} aria-hidden="true" />
          <ViewZoomNumberField editor={editor} sketch={false} active={menuOpen} label={text.zoomRatio} onZoom={zoom} onCloseMenu={closeMenu} />
          <button type="button" data-testid="figma-zoom-in" title={text.zoomIn} onClick={() => stepZoom(1)}>
            {text.zoomIn}{zoomInKey && <kbd>{zoomInKey}</kbd>}
          </button>
          <button type="button" data-testid="figma-zoom-out" title={text.zoomOut} onClick={() => stepZoom(-1)}>
            {text.zoomOut}{zoomOutKey && <kbd>{zoomOutKey}</kbd>}
          </button>
          {fitButtons}
          <ViewZoomPresets editor={editor} sketch={false} active={menuOpen} locale={locale} zoom50Key={zoom50Key} zoom100Key={zoom100Key} zoom200Key={zoom200Key} onZoom={zoom} onCloseMenu={closeMenu} />
          <hr className="view-menu-divider" />
          {figmaPixelPreviewSubmenu}
          <label>
            <input type="checkbox" checked={viewState.pixelGrid} onChange={(e) => editor.set({ pixelGrid: e.target.checked })} />
            {text.pixelGrid} <small>{text.pixelGridThreshold}</small>{pixelGridKey && <kbd>{pixelGridKey}</kbd>}
          </label>
          <label>
            <input type="checkbox" checked={viewState.snapPixels} onChange={(e) => editor.set({ snapPixels: e.target.checked })} />
            {text.snapPixels}{pixelSnapKey && <kbd>{pixelSnapKey}</kbd>}
          </label>
          <label>
            <input type="checkbox" checked={viewState.showAuthoredLayout} onChange={event => editor.set({ showAuthoredLayout: event.target.checked })} />
            {label('布局参考线', 'Layout guides')}{layoutGuidesKey && <kbd>{layoutGuidesKey}</kbd>}
          </label>
          <label>
            <input type="checkbox" checked={viewState.rulers} onChange={e => editor.set({ rulers: e.target.checked })} />
            {text.rulers}{rulersKey && <kbd>{rulersKey}</kbd>}
          </label>
          {viewState.rulers && (rulerOrigin.x !== 0 || rulerOrigin.y !== 0) && (
            <button type="button" onClick={() => { resetRulerOrigin(editor); closeMenu() }}>
              {label('重设标尺原点', 'Reset ruler origin')}
            </button>
          )}
          {figmaOutlineSubmenu}
          <label>
            <input type="checkbox" checked={figmaPropertyLabels} onChange={event => interfacePreference.set({ figmaPropertyLabels: event.target.checked })} />
            {label('属性标签', 'Property labels')}
          </label>
          <hr className="view-menu-divider" />
          <label>
            <input type="checkbox" checked={preferences.figmaComments} onChange={event => interfacePreference.set({ figmaComments: event.target.checked })} />
            {label('评论', 'Comments')}<kbd>{commentsKey}</kbd>
          </label>
          <label>
            <input type="checkbox" checked={preferences.figmaAnnotations} onChange={event => interfacePreference.set({ figmaAnnotations: event.target.checked })} />
            {label('标注', 'Annotations')}<kbd>{annotationsKey}</kbd>
          </label>
          <div className="menu-scroll-hint" data-direction="bottom" data-testid="view-menu-scroll-bottom" data-visible={menuScroll.bottom || undefined} aria-hidden="true" />
        </div>
        ) : (
        <div ref={menuBody} className="view-menu-body" data-testid="view-menu-body" onScroll={updateMenuScroll} role={menuOpen ? 'dialog' : undefined} aria-label={menuOpen ? label('视图菜单', 'View menu') : undefined}>
          <div className="menu-scroll-hint" data-direction="top" data-testid="view-menu-scroll-top" data-visible={menuScroll.top || undefined} aria-hidden="true" />
          {sketch && zoomSteps}
          <ViewZoomNumberField editor={editor} sketch={sketch} active={menuOpen} label={text.zoomRatio} onZoom={zoom} onCloseMenu={closeMenu} />
          {!sketch && zoomSteps}
          {!sketch && fitButtons}
          <ViewZoomPresets editor={editor} sketch={sketch} active={menuOpen} locale={locale} zoom50Key={zoom50Key} zoom100Key={zoom100Key} zoom200Key={zoom200Key} onZoom={zoom} onCloseMenu={closeMenu} />
          {sketch && fitButtons}
          {sketch && <button type="button" disabled={!viewState.hasSelection} onClick={() => {
            closeMenu(true)
            void dispatchEditorCommand(editor, 'zoom-top-level-frame')
          }}>{label('缩放到顶层画框', 'Zoom to fit top-level frame')}{topFrameKey && <kbd>{topFrameKey}</kbd>}</button>}
          {sketch && <button type="button" disabled={!viewState.hasSelection} onClick={() => {
            closeMenu(true)
            void dispatchEditorCommand(editor, 'center-selection')
          }}>{label('中心选择', 'Center selection')}{centerKey && <kbd>{centerKey}</kbd>}</button>}
          {sketch && <>
            <label><input type="checkbox" checked={viewState.grid}
              onChange={e => editor.set({ grid: e.target.checked })} />{label('显示网格', 'Show grid')}{shortcutLabel('toggle-grid', shortcut) && <kbd>{shortcutLabel('toggle-grid', shortcut)}</kbd>}</label>
            <button type="button" onClick={() => {
              closeMenu(true)
              void dispatchEditorCommand(editor, 'sketch-grid-settings')
            }}>{label('网格设置…', 'Grid settings…')}{shortcutLabel('sketch-grid-settings', shortcut) && <kbd>{shortcutLabel('sketch-grid-settings', shortcut)}</kbd>}</button>
            <label><input type="checkbox" checked={viewState.sketchLayoutVisible}
              onChange={e => editor.set({ showAuthoredLayout: e.target.checked })} />{label('显示布局', 'Show layout guides')}{shortcutLabel('toggle-layout-guides', shortcut) && <kbd>{shortcutLabel('toggle-layout-guides', shortcut)}</kbd>}</label>
            {([['sketchOutlines','显示图层选框','Show Layer Selection'],
              ['sketchHighlights','显示图层高亮','Show Layer Highlight'],
              ['sketchGuides','显示所有参考线','Show All Guides']] as const).map(([setting,zh,en]) =>
              <label key={setting}><input type="checkbox" checked={preferences[setting]}
                onChange={event => interfacePreference.set({ [setting]: event.target.checked })}/>{label(zh,en)}</label>)}
            <label><input type="checkbox" checked={preferences.sketchPrototyping}
              onChange={event => interfacePreference.set({ sketchPrototyping: event.target.checked })}/>{label('显示原型', 'Show Prototyping')}{prototypingKey && <kbd>{prototypingKey}</kbd>}</label>
            <label><input type="checkbox" checked={preferences.sketchComments}
              onChange={event => interfacePreference.set({ sketchComments: event.target.checked })}/>{label('显示评论', 'Show Comments')}</label>
            <label><input type="checkbox" checked={preferences.sketchResolved}
              onChange={event => interfacePreference.set({ sketchResolved: event.target.checked })}/>{label('包含已解决评论', 'Include Resolved')}</label>
            <button type="button"
              onClick={() => {
                closeMenu(true)
                void dispatchEditorCommand(editor, 'sketch-layout-settings')
              }}>{label('布局设置…', 'Layout settings…')}{shortcutLabel('sketch-layout-settings', shortcut) && <kbd>{shortcutLabel('sketch-layout-settings', shortcut)}</kbd>}</button>
          </>}
          <label><input type="checkbox" data-testid="view-toggle-minimap" checked={viewState.showOverview}
            onChange={e => editor.set({ showOverview: e.target.checked })} />{label('显示迷你地图', 'Show minimap')}{overviewKey && <kbd>{overviewKey}</kbd>}</label>
          <label><input type="checkbox" aria-label={text.wheelZoom} checked={viewState.scrollWheelZoom}
            onChange={e => editor.setScrollWheelZoom(e.target.checked)}/>{text.wheelZoom}</label>
          <small>{platformModifierText(text.viewNavigationHelp, shortcut.platform)}</small>
          {sketch ? <label>
            {text.pixelPreview}
            <AppSelect<'0' | '1' | '2'>
              ariaLabel={text.pixelPreview}
              value={String(viewState.pixelPreview) as '0' | '1' | '2'}
              options={[
                { value: '0', label: text.vectorPreview },
                { value: '1', label: '1×' },
                { value: '2', label: '2×' },
              ]}
              onChange={(next) => preview(Number(next) as 0 | 1 | 2)}
            />
            {pixelPreviewKey && <kbd>{pixelPreviewKey}</kbd>}
          </label> : figmaPixelPreviewSubmenu}
          <label><input type="checkbox" aria-label={text.checkerboard} checked={viewState.checkerboard} onChange={e => editor.set({ checkerboard: e.target.checked })}/>{text.checkerboard}</label>
          <label>
            <input
              type="checkbox"
              checked={viewState.pixelGrid}
              onChange={(e) => editor.set({ pixelGrid: e.target.checked })}
            />
            {text.pixelGrid} <small>{text.pixelGridThreshold}</small>{pixelGridKey && <kbd>{pixelGridKey}</kbd>}
          </label>
          <label>
            <input
              type="checkbox"
              checked={viewState.snapPixels}
              onChange={(e) => editor.set({ snapPixels: e.target.checked })}
            />
            {text.snapPixels}{pixelSnapKey && <kbd>{pixelSnapKey}</kbd>}
          </label>
          <label>
            {text.appearance}
            <AppSelect<SketchAppearance>
              ariaLabel={text.appearance}
              value={preferences.sketchAppearance}
              triggerTestId="view-menu-appearance"
              menuTestId="view-menu-appearance-menu"
              options={[
                { value: 'system', label: text.appearanceSystem },
                { value: 'light', label: text.appearanceLight },
                { value: 'dark', label: text.appearanceDark },
              ]}
              onChange={value => interfacePreference.set({ sketchAppearance: value })}
            />
          </label>
          <button type="button" onClick={() => {
            const trigger = menu.current?.querySelector('summary') ?? null
            closeMenu()
            requestShortcutReference(trigger)
          }}>{label('键盘快捷键', 'Keyboard shortcuts')}{shortcutReferenceKey && <kbd>{shortcutReferenceKey}</kbd>}</button>
          {!sketch && <>
            <label><input type="checkbox" checked={preferences.figmaComments}
              onChange={event => interfacePreference.set({ figmaComments: event.currentTarget.checked })} />
              {label('评论', 'Comments')}<kbd>{shortcutLabel('figma-show-comments', shortcut) || formatShortcutCombo('Shift+C', shortcut.platform)}</kbd>
            </label>
            <label><input type="checkbox" checked={preferences.figmaAnnotations}
              onChange={event => interfacePreference.set({ figmaAnnotations: event.currentTarget.checked })} />
              {label('标注', 'Annotations')}
            </label>
            <label><input type="checkbox" data-testid="view-toggle-mask-outlines" checked={preferences.figmaMaskOutlines}
              onChange={event => interfacePreference.set({ figmaMaskOutlines: event.currentTarget.checked })} />
              {label('蒙版轮廓', 'Mask outlines')}
            </label>
            <label><input type="checkbox" data-testid="view-toggle-frame-outlines" checked={preferences.figmaFrameOutlines}
              onChange={event => interfacePreference.set({ figmaFrameOutlines: event.currentTarget.checked })} />
              {label('画框轮廓', 'Frame outlines')}
            </label>
          </>}
          <label><input type="checkbox" data-testid="view-toggle-slices" checked={preferences.figmaShowSlices}
            onChange={event => interfacePreference.set({ figmaShowSlices: event.currentTarget.checked })} />
            {label('显示切片', 'Slices')}
          </label>
          {!sketch && <label><input type="checkbox" checked={figmaPropertyLabels}
            onChange={event => interfacePreference.set({ figmaPropertyLabels: event.currentTarget.checked })} />
            {label('属性标签', 'Property labels')}
          </label>}
          {!sketch && <label><input type="checkbox" checked={viewState.showAuthoredLayout}
            onChange={event => editor.set({ showAuthoredLayout: event.target.checked })} />
            {label('布局参考线', 'Layout guides')}{layoutGuidesKey && <kbd>{layoutGuidesKey}</kbd>}
          </label>}
          <label>
            <input
              type="checkbox"
              checked={viewState.snap}
              onChange={(e) => editor.set({ snap: e.target.checked })}
            />
            {sketch ? text.snap : label('吸附几何图形', 'Snap to geometry')}
          </label>
          <label><input type="checkbox" checked={viewState.rulers} onChange={e=>editor.set({rulers:e.target.checked})}/>{text.rulers}{shortcutLabel('toggle-rulers', shortcut) && <kbd>{shortcutLabel('toggle-rulers', shortcut)}</kbd>}</label>
          <label><input type="checkbox" checked={guidesLocked} onChange={e=>guidesLockedPreference.set(e.target.checked)}/>{label('锁定参考线', 'Lock guides')}</label>
          {viewState.rulers && (rulerOrigin.x !== 0 || rulerOrigin.y !== 0) && (
            <button type="button" onClick={() => { resetRulerOrigin(editor); closeMenu() }}>
              {label('重设标尺原点', 'Reset ruler origin')}
            </button>
          )}
          {outlineAvailable && (!sketch ? figmaOutlineSubmenu : (
            <details className="view-outline-options" data-testid="view-outline-options">
              <summary>{label('轮廓', 'Outlines')}</summary>
              <label><input type="checkbox" checked={viewState.outlines} disabled={viewState.interactionActive}
                onChange={e => editor.set({ outlines: e.target.checked })} />
                {label('显示轮廓', 'Show outlines')} <kbd>{outlinesKey}</kbd>
              </label>
              <label><input type="checkbox" checked={viewState.outlineHiddenLayers}
                onChange={e => editor.set({ outlineHiddenLayers: e.target.checked })} />
                {label('包含隐藏图层', 'Include hidden layers')}
              </label>
              <label><input type="checkbox" checked={viewState.outlineObjectBounds}
                onChange={e => editor.set({ outlineObjectBounds: e.target.checked })} />
                {label('包含对象边界', 'Include object bounds')}
              </label>
            </details>
          ))}
          <div className="menu-scroll-hint" data-direction="bottom" data-testid="view-menu-scroll-bottom" data-visible={menuScroll.bottom || undefined} aria-hidden="true" />
        </div>
        )}
      </details>
      {!compact && <><button type="button" title={text.zoomIn} onClick={() => stepZoom(1)}>
        ＋
      </button>
      <i />
      <button type="button" onClick={() => fit()} title={text.fitAll}>
        {text.fit}
      </button></>}
      {!!viewState.pixelPreview && <span className="pixel-preview-badge">{text.pixel} {viewState.pixelPreview}×</span>}
    </div>
  )
}
export const MemoizedViewControls = memo(ViewControls, (prev, next) =>
  prev.editor === next.editor &&
  prev.compact === next.compact &&
  prev.outlineAvailable === next.outlineAvailable &&
  prev.fit === next.fit &&
  prev.size.width === next.size.width &&
  prev.size.height === next.size.height
)
