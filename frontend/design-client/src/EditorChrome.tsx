import { useInterfacePreferences } from './interface-preference'
import { canvasText } from './canvas-interface-messages'
import { figmaKernelStatusBottom, figmaStatusClearance, figmaViewCapsuleOffset } from './figma-toolbar-layout'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, FolderOpen, Layers, Shapes, SlidersHorizontal, Variable } from 'lucide-react'
import { clampAnchoredMenu } from './anchored-menu'
import { TooltipBubble } from './shared-tooltip'
import { modalOwnsKeyboard, releaseFocusToCanvas } from './modal-keyboard'

type F6Region = { root: HTMLElement; target: HTMLElement }
const F6_FOCUSABLE = 'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex]:not([tabindex="-1"])'
function f6Visible(element: HTMLElement) {
  if (element.closest('[hidden],[inert],[aria-hidden="true"],details:not([open])') || element.getAttribute('aria-disabled') === 'true') return false
  const visibility = window.getComputedStyle(element).visibility
  if (visibility === 'hidden' || visibility === 'collapse') return false
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    if (window.getComputedStyle(ancestor).display === 'none') return false
  }
  return true
}
function f6Focusable(element: HTMLElement) {
  return (element.dataset.testid === 'canvas' || element.matches(F6_FOCUSABLE)) && f6Visible(element)
}
function figmaF6Regions(toolbar: HTMLDivElement): F6Region[] {
  const shell = toolbar.closest<HTMLElement>('.editor-shell')
  if (!shell) return []
  const regions: F6Region[] = []
  const add = (root: HTMLElement | null, preferred?: string) => {
    if (!root || !f6Visible(root)) return
    const selected = preferred ? [...root.querySelectorAll<HTMLElement>(preferred)].find(f6Focusable) : undefined
    const target = selected ?? (f6Focusable(root) ? root : [...root.querySelectorAll<HTMLElement>(F6_FOCUSABLE)].find(f6Focusable))
    if (target) regions.push({ root, target })
  }
  const documentHeading = shell.querySelector<HTMLElement>('.figma-docked-document')
  add(documentHeading ?? shell.querySelector('.document-title .brand') ?? shell.querySelector('.sketch-workspace-switch'), documentHeading ? '.brand' : undefined)
  if (documentHeading) {
    const sidebar = documentHeading.closest<HTMLElement>('.adaptive-layers-shell')
    add(sidebar, sidebar?.querySelector('.layer-tabs')
      ? '.layer-tabs [aria-selected="true"]'
      : '.workspace-rail [aria-pressed="true"]')
  } else {
    const rail = shell.querySelector<HTMLElement>('.workspace-rail')
    if (rail && f6Visible(rail)) add(rail, '[aria-pressed="true"]')
    else {
      const sidebar = shell.querySelector<HTMLElement>('.adaptive-layers-shell')
      add(sidebar, '.layer-row[aria-selected="true"], .page.active, .pages-current, .sketch-documents-header button')
    }
  }
  add(shell.querySelector('.header-right'))
  add(shell.querySelector('.properties-workspace'), '[aria-selected="true"],[aria-pressed="true"]')
  add(toolbar, '[aria-pressed="true"]')
  add(shell.querySelector('[data-testid="figma-help-trigger"],[data-testid="sketch-help-trigger"]'))
  const tabs = shell.querySelector<HTMLElement>('nav[data-workspace-tabs]')
  if (tabs && !regions.some(region => region.root.contains(tabs))) add(tabs, '[role="tab"][aria-selected="true"]')
  add(shell.querySelector('[data-testid="canvas"]'))
  return regions
}

/** F6 moves through visible workspace regions; Shift+F6 reverses the cycle.
 * Text fields, open menus, modal dialogs and active gestures retain input ownership. */
export function DesignToolbar({ children, disabled = false, className = '', context, dataToolbarLabels, dataToolbarDisplayMode }: { children: ReactNode; disabled?: boolean; className?: string; context?: string; dataToolbarLabels?: boolean; dataToolbarDisplayMode?: 'icon-only' | 'icon-and-text' | 'text-only' }) {
  const { locale } = useInterfacePreferences(), text = canvasText[locale]
  const host = useRef<HTMLDivElement>(null), tooltip = useRef<HTMLDivElement>(null), blocked = useRef(disabled)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), candidate = useRef<HTMLButtonElement | null>(null)
  const id = useId(), [hint, setHint] = useState<{ button: HTMLButtonElement; text: string } | null>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  blocked.current = disabled
  const hide = () => { clearTimeout(timer.current); candidate.current = null; setHint(null) }
  useLayoutEffect(() => {
    const toolbar = host.current, canvas = toolbar?.closest('.canvas-workspace')
    if (!toolbar || !canvas) return
    const shell = toolbar.closest<HTMLElement>('.editor-shell')
    if (!shell) return
    let capsule: HTMLElement | null = null
    let lastCapsuleSize = { width: 0, height: 0 }
    let pendingPlace = 0
    const place = () => {
      pendingPlace = 0
      // Batch all layout reads before any style writes so moving the toolbar
      // never triggers a second forced synchronous layout in the same frame.
      const canvasBox = canvas.getBoundingClientRect()
      const toolBox = toolbar.getBoundingClientRect()
      const figma = shell.dataset.uiMode === 'figma'
      const toolbarBottom = figma ? Number.parseFloat(window.getComputedStyle(toolbar).bottom) : 0
      const capsuleBox = figma && capsule ? capsule.getBoundingClientRect() : null
      if (capsuleBox) {
        lastCapsuleSize = { width: Math.round(capsuleBox.width), height: Math.round(capsuleBox.height) }
      }

      // In narrow viewports (<=900px), layers and properties panels overlay the
      // canvas workspace instead of occupying separate grid tracks. Measure any
      // overlaying drawer intersecting the bottom toolbar band and center the
      // toolbar and floating view capsule inside the unobstructed horizontal span.
      let safeLeft = 0
      let safeRight = canvasBox.width
      if (figma && canvasBox.width > 0 && toolBox.height > 0) {
        const layersEl = shell.querySelector<HTMLElement>('.adaptive-layers-shell')
        const propsEl = shell.querySelector<HTMLElement>('.properties-workspace')
        const bottomBandTop = toolBox.top - 56
        if (layersEl && !shell.classList.contains('chrome-hide-layers')) {
          const lb = layersEl.getBoundingClientRect()
          if (lb.width > 0 && lb.height > 0 && lb.right > canvasBox.left + 1 && lb.left < canvasBox.right - 1 && lb.bottom > bottomBandTop) {
            safeLeft = Math.max(safeLeft, Math.min(canvasBox.width, lb.right - canvasBox.left))
          }
        }
        if (propsEl && !shell.classList.contains('chrome-hide-inspector')) {
          const pb = propsEl.getBoundingClientRect()
          if (pb.width > 0 && pb.height > 0 && pb.left < canvasBox.right - 1 && pb.right > canvasBox.left + 1 && pb.bottom > bottomBandTop) {
            safeRight = Math.min(safeRight, Math.max(0, pb.left - canvasBox.left))
          }
        }
      }
      const hasOverlayInset = safeLeft > 0 || safeRight < canvasBox.width
      const availWidth = Math.max(0, safeRight - safeLeft)

      const half = toolBox.width / 2
      const preferredCenter = hasOverlayInset
        ? safeLeft + availWidth / 2
        : window.innerWidth / 2 - canvasBox.left
      const minCenter = hasOverlayInset && toolBox.width + 16 <= availWidth
        ? safeLeft + half + 8
        : half + 8
      const maxCenter = hasOverlayInset && toolBox.width + 16 <= availWidth
        ? safeRight - half - 8
        : canvasBox.width - half - 8
      const centerPx = maxCenter >= minCenter
        ? Math.max(minCenter, Math.min(preferredCenter, maxCenter))
        : Math.max(half + 8, Math.min(preferredCenter, canvasBox.width - half - 8))
      const left = `${centerPx}px`
      const clearance = figma ? figmaStatusClearance(toolbarBottom, toolBox.height) : 0
      const moved = toolbar.style.left !== left
      const effectiveToolBox = moved
        ? {
            left: canvasBox.left + centerPx - half,
            top: toolBox.top,
            right: canvasBox.left + centerPx + half,
            bottom: toolBox.bottom,
            width: toolBox.width,
            height: toolBox.height,
          }
        : toolBox
      const safeCanvasBox = hasOverlayInset && availWidth >= 64
        ? {
            left: canvasBox.left + safeLeft,
            top: canvasBox.top,
            right: canvasBox.left + safeRight,
            bottom: canvasBox.bottom,
            width: availWidth,
            height: canvasBox.height,
          }
        : canvasBox
      const helpBtn = figma && capsule ? canvas.querySelector<HTMLElement>(':scope > .figma-help-trigger') : null
      const helpBox = helpBtn?.getBoundingClientRect()
      const statusBadge = figma ? canvas.querySelector<HTMLElement>('.kernel-status') : null
      const statusBox = statusBadge?.getBoundingClientRect()
      const rightReserve = helpBox && helpBox.width > 0 && helpBox.right <= safeCanvasBox.right + 1
        ? Math.ceil(safeCanvasBox.right - helpBox.left + 8)
        : 0
      const offset = figma && capsule && capsuleBox
        ? figmaViewCapsuleOffset(safeCanvasBox, effectiveToolBox, capsuleBox, 16, 12, rightReserve,
            shell.classList.contains('design-agent-open') || toolbar.querySelector('.draw-pencil-tools, .draw-freehand-tools, .figma-vector-secondary-toolbar') ? 'corner' : 'above')
        : null
      const kernelObstacles: Array<{ left: number; right: number; top: number; bottom: number }> = []
      if (figma && capsuleBox && capsuleBox.width > 0 && capsuleBox.height > 0) {
        if (offset) {
          const effRight = effectiveToolBox.right - offset.right
          const effBottom = effectiveToolBox.bottom - offset.bottom
          kernelObstacles.push({
            left: effRight - capsuleBox.width,
            right: effRight,
            top: effBottom - capsuleBox.height,
            bottom: effBottom,
          })
        } else {
          kernelObstacles.push(capsuleBox)
        }
      }
      if (figma && helpBox && helpBox.width > 0 && helpBox.height > 0) {
        const liftedHelpTop = window.innerWidth >= 901 && window.innerWidth <= 1180 && clearance > 0
          ? Math.min(helpBox.top, canvasBox.bottom - clearance - helpBox.height)
          : helpBox.top
        kernelObstacles.push({ left: helpBox.left, right: helpBox.right, top: liftedHelpTop, bottom: helpBox.bottom })
      }
      const kernelStatusBottom = figma && kernelObstacles.length
        ? figmaKernelStatusBottom(canvasBox, statusBox?.width ?? 0, kernelObstacles)
        : 0

      // Write phase
      if (moved) toolbar.style.left = left
      if (figma && capsule) {
        const right = offset ? `${offset.right}px` : ''
        const bottom = offset ? `${offset.bottom}px` : ''
        if (capsule.style.right !== right) capsule.style.right = right
        if (capsule.style.bottom !== bottom) capsule.style.bottom = bottom
      }
      const clearanceProperty = '--floating-toolbar-status-clearance'
      const statusOffset = clearance > 0 ? `${clearance}px` : ''
      if (shell.style.getPropertyValue(clearanceProperty) !== statusOffset) {
        if (statusOffset) shell.style.setProperty(clearanceProperty, statusOffset)
        else shell.style.removeProperty(clearanceProperty)
      }
      const kernelBottomProperty = '--figma-kernel-status-bottom'
      const kernelBottomValue = kernelStatusBottom > 78 ? `${kernelStatusBottom}px` : ''
      if (shell.style.getPropertyValue(kernelBottomProperty) !== kernelBottomValue) {
        if (kernelBottomValue) shell.style.setProperty(kernelBottomProperty, kernelBottomValue)
        else shell.style.removeProperty(kernelBottomProperty)
      }
    }
    const schedulePlace = (entries?: ResizeObserverEntry[]) => {
      if (entries && entries.length === 1 && entries[0].target === capsule) {
        const box = entries[0].borderBoxSize?.[0]
        const w = Math.round(box ? box.inlineSize : entries[0].contentRect.width)
        const h = Math.round(box ? box.blockSize : entries[0].contentRect.height)
        if (Math.abs(w - lastCapsuleSize.width) < 2 && Math.abs(h - lastCapsuleSize.height) < 2) return
      }
      if (typeof requestAnimationFrame !== 'function') { place(); return }
      if (pendingPlace) return
      pendingPlace = requestAnimationFrame(place)
    }
    const observer = new ResizeObserver(schedulePlace)
    observer.observe(toolbar); observer.observe(canvas)
    const layersShell = shell.querySelector<HTMLElement>('.adaptive-layers-shell')
    const propsShell = shell.querySelector<HTMLElement>('.properties-workspace')
    if (layersShell) observer.observe(layersShell)
    if (propsShell) observer.observe(propsShell)
    const observeCapsule = () => {
      const next = toolbar.querySelector<HTMLElement>(':scope > .figma-view-tools')
      if (next === capsule) return
      if (capsule) observer.unobserve(capsule)
      capsule = next
      lastCapsuleSize = { width: 0, height: 0 }
      if (capsule) observer.observe(capsule)
    }
    observeCapsule()
    const mutations = typeof MutationObserver === 'function' ? new MutationObserver(observeCapsule) : null
    mutations?.observe(toolbar, { childList: true })
    const shellMutations = typeof MutationObserver === 'function' ? new MutationObserver(() => schedulePlace()) : null
    shellMutations?.observe(shell, { attributes: true, attributeFilter: ['class', 'data-ui-mode', 'style'] })
    window.addEventListener('resize', place)
    place()
    return () => {
      if (pendingPlace && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pendingPlace)
      observer.disconnect(); mutations?.disconnect(); shellMutations?.disconnect(); window.removeEventListener('resize', place)
      shell?.style.removeProperty('--floating-toolbar-status-clearance')
      shell?.style.removeProperty('--figma-kernel-status-bottom')
    }
  }, [])
  const buttons = () => [...(host.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])]
    .filter(button => !button.closest('.figma-view-zoom') &&
      (button.getClientRects().length || !button.closest('.sketch-secondary-tool')))
  const show = (button: HTMLButtonElement, immediate: boolean) => {
    if (!host.current?.contains(button) || button.disabled || !button.dataset.tooltip || button.getAttribute('aria-expanded') === 'true') return
    if (candidate.current === button && !immediate) return
    clearTimeout(timer.current); candidate.current = button
    // Warm handoff: while a tooltip is already visible, moving across adjacent
    // buttons swaps immediately instead of waiting another 450ms.
    if (!immediate && hint) immediate = true
    const present = () => { if (button.isConnected && !button.disabled && candidate.current === button) setHint({ button, text: button.dataset.tooltip! }) }
    if (immediate) present(); else { setHint(null); timer.current = setTimeout(present, 450) }
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'F6' || event.repeat || event.keyCode === 229 || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || blocked.current) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input,textarea,select,[contenteditable],[role="textbox"]') ||
          [...document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"],.file-menu,details[open].view-menu')].some(f6Visible)) return
      if (!host.current) return
      const regions = figmaF6Regions(host.current)
      if (!regions.length) return
      event.preventDefault(); event.stopPropagation(); hide()
      const active = document.activeElement as HTMLElement | null
      const at = regions.findIndex(region => region.root === active || region.root.contains(active))
      const next = at < 0 ? (event.shiftKey ? regions.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + regions.length) % regions.length
      regions[next].target.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', keydown, true)
    const dismiss = () => hide()
    window.addEventListener('blur', dismiss)
    return () => { clearTimeout(timer.current); window.removeEventListener('keydown', keydown, true); window.removeEventListener('blur', dismiss) }
  }, [])
  useLayoutEffect(() => {
    if (!hint) return
    const button = hint.button
    const described = new Set((button.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)); described.add(id)
    button.setAttribute('aria-describedby', [...described].join(' '))
    const place = () => {
      if (!tooltip.current || !button.isConnected) return
      const anchor = button.getBoundingClientRect(), box = tooltip.current.getBoundingClientRect()
      const left = Math.max(8, Math.min(anchor.left + (anchor.width - box.width) / 2, window.innerWidth - box.width - 8))
      const top = Math.max(8, Math.min(anchor.top - box.height - 8 >= 8 ? anchor.top - box.height - 8 : anchor.bottom + 8, window.innerHeight - box.height - 8))
      setPosition(old => old.left === left && old.top === top ? old : { left, top })
    }
    place(); window.addEventListener('resize', place)
    // A control disabled or unmounted mid-hover never receives pointerleave;
    // observe the toolbar subtree and tear the portal down immediately.
    const dismiss = () => { if (!button.isConnected || button.disabled) hide() }
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(dismiss) : null
    if (observer && host.current) observer.observe(host.current, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      const remaining = (button.getAttribute('aria-describedby') || '').split(/\s+/).filter(value => value && value !== id)
      if (remaining.length) button.setAttribute('aria-describedby', remaining.join(' ')); else button.removeAttribute('aria-describedby')
    }
  }, [hint, id])
  useLayoutEffect(() => {
    if (hint?.button.isConnected && hint.button.dataset.tooltip && hint.text !== hint.button.dataset.tooltip)
      setHint({ button: hint.button, text: hint.button.dataset.tooltip })
  }, [locale, hint])
  return <div ref={host} className={`toolbar floating-toolbar ${className}${context ? ` sketch-context-${context}` : ''}`} role="toolbar" aria-label={text.designTools}
    data-sketch-context={context}
    data-toolbar-labels={dataToolbarLabels ? 'true' : undefined}
    data-toolbar-display-mode={dataToolbarDisplayMode}
    onPointerOver={event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button[data-tooltip]')
      if (button) show(button, false)
    }}
    onPointerOut={event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button[data-tooltip]')
      if (button && event.relatedTarget instanceof Node && button.contains(event.relatedTarget)) return
      if (button === document.activeElement && button?.matches(':focus-visible')) return
      hide()
    }}
    onPointerDownCapture={hide}
    onFocusCapture={event => {
      const button = event.target
      if (button instanceof HTMLButtonElement && button.matches('button[data-tooltip]:focus-visible')) show(button, true)
    }}
    onBlurCapture={hide}
    onKeyDown={event => {
      event.stopPropagation()
      if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"]')) return
      if ((event.target as Element | null)?.closest?.('.figma-view-tools')) {
        if (event.key === 'Escape') {
          event.preventDefault()
          if (hint) hide(); else document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
        }
        return
      }
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.repeat && ['Enter', ' ', 'Escape'].includes(event.key)) { event.preventDefault(); return }
      const enabled = buttons()
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const at = enabled.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 :
          (Math.max(at, 0) + (event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length
        enabled[next]?.focus({ preventScroll: true })
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); hide(); (document.activeElement as HTMLButtonElement)?.click?.()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        if (hint) hide(); else document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
      } else if (['ArrowUp', 'ArrowDown', 'Delete', 'Backspace'].includes(event.key)) event.preventDefault()
    }}>
    {children}
    {hint && createPortal(<TooltipBubble id={id} text={hint.text} bubbleRef={tooltip} style={position} />, document.body)}
  </div>
}

export type WorkspaceSection = 'layers' | 'assets'
export function WorkspaceRail({ section, onSection, onFiles, onTools, onVariables, toolsOpen, variablesOpen, variablesTrigger, toolsTrigger, agents, dockedSections = false, vertical = false }: {
  section: WorkspaceSection
  onSection: (section: WorkspaceSection) => void
  dockedSections?: boolean
  vertical?: boolean
  /** Omitted when this control would repeat the header library entry. */
  onFiles?: () => void
  onTools: () => void
  onVariables: () => void
  toolsOpen: boolean
  toolsTrigger?: Ref<HTMLButtonElement>
  agents?: ReactNode
  variablesOpen?: boolean
  variablesTrigger?: Ref<HTMLButtonElement>
}) {
  const { locale, figmaPropertyLabels } = useInterfacePreferences(), text = canvasText[locale]
  const labels = vertical || figmaPropertyLabels
  const layersLabel = vertical ? ({ en: 'File', 'zh-CN': '文件' }[locale]) : text.layers
  return <nav className="workspace-rail" data-vertical={vertical || undefined} data-property-labels={labels ? 'true' : undefined} aria-label={text.workspaceNavigation} onKeyDown={event => {
    event.stopPropagation()
    if (!vertical || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }}>
    {onFiles && <>
      <button type="button" onClick={onFiles} title={text.localDesignFiles} aria-label={text.files}><FolderOpen size={20} aria-hidden="true" />{labels && <span>{text.files}</span>}</button>
      <div className="workspace-rail-divider" role="separator" />
    </>}
    {!dockedSections && <>
    <button type="button" title={text.pagesAndLayers} aria-label={layersLabel} aria-pressed={!variablesOpen && !toolsOpen && section === 'layers'} onClick={() => onSection('layers')}><Layers size={20} aria-hidden="true" />{labels && <span>{layersLabel}</span>}</button>
    {vertical && agents}
    <button type="button" title={text.componentsAndAssets} aria-label={text.assets} aria-pressed={!variablesOpen && !toolsOpen && section === 'assets'} onClick={() => onSection('assets')}><Shapes size={20} aria-hidden="true" />{labels && <span>{text.assets}</span>}</button>
    </>}
    {dockedSections && <>
    <button type="button" className="rail-slot-hidden" tabIndex={-1} aria-hidden="true"><Layers size={20} aria-hidden="true" /></button>
    <button type="button" className="rail-slot-hidden" tabIndex={-1} aria-hidden="true"><Shapes size={20} aria-hidden="true" /></button>
    </>}
    <button type="button" ref={toolsTrigger} title={text.designTools} aria-label={text.tools} aria-pressed={toolsOpen} onClick={onTools}><SlidersHorizontal size={20} aria-hidden="true" />{labels && <span>{text.tools}</span>}</button>
    <button type="button" ref={variablesTrigger} title={text.localDesignVariables} aria-label={text.variables} aria-pressed={!!variablesOpen}
      aria-controls={variablesOpen ? 'variables-workspace' : undefined} onClick={onVariables}><Variable size={20} aria-hidden="true" />{labels && <span>{text.variables}</span>}</button>
    {!vertical && agents}
  </nav>
}

/** First paint uses the trigger box so the menu is not parked at 0,0 while it measures.
 * useLayoutEffect then clamps to the real menu size before the browser paints. */
function menuStyle(position: { left: number; top: number } | null, host: HTMLElement | null): { left: number; top: number; visibility: 'visible' | 'hidden' } {
  if (position) return { ...position, visibility: 'visible' }
  const anchor = host?.getBoundingClientRect()
  if (!anchor || typeof window === 'undefined') return { left: 0, top: 0, visibility: 'hidden' }
  const width = 238, height = 280, margin = 8
  const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin))
  const above = anchor.top - height - margin
  const top = Math.max(margin, Math.min(above >= margin ? above : anchor.bottom + margin, window.innerHeight - 48))
  return { left, top, visibility: 'visible' }
}

/** A menu owns keyboard input while open. Portaling avoids the canvas clip;
 * only Escape/Tab restore the trigger, so outside inputs retain normal focus. */
export function ToolPopover({ label, children, open, onOpenChange, icon, primary, disabled = false, className, showLabel = false, hideIcon = false }: {
  label: string
  children: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  icon: ReactNode
  disabled?: boolean
  className?: string
  showLabel?: boolean
  hideIcon?: boolean
  primary?: { label: string; title?: string; active: boolean; onClick: () => void }
}) {
  const host = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null)
  const { uiMode } = useInterfacePreferences()
  const id = useId(), change = useRef(onOpenChange), firstFocus = useRef<'first' | 'last'>('first')
  const focusPending = useRef(false)
  const released = useRef(false)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  change.current = onOpenChange
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled),[role="menuitemradio"]:not(:disabled)') || [])]
  const dismiss = (restore = false) => {
    released.current = true
    change.current(false)
    if (restore) {
      if (trigger.current && modalOwnsKeyboard(trigger.current)) trigger.current.focus({ preventScroll: true })
      else releaseFocusToCanvas(trigger.current)
    }
  }
  useEffect(() => { if (open) released.current = false }, [open])
  useLayoutEffect(() => {
    if (!open) { setPosition(null); return }
    focusPending.current = true
    const place = () => {
      if (!host.current || !menu.current) return
      const anchor = host.current.getBoundingClientRect(), bounds = menu.current.getBoundingClientRect()
      const next = clampAnchoredMenu(anchor, bounds)
      setPosition(old => old?.left === next.left && old.top === next.top ? old : next)
    }
    place()
    const observer = new ResizeObserver(place)
    if (host.current) observer.observe(host.current)
    if (menu.current) observer.observe(menu.current)
    const workspace = host.current?.closest('.canvas-workspace')
    if (workspace) observer.observe(workspace)
    window.addEventListener('resize', place)
    return () => { observer.disconnect(); window.removeEventListener('resize', place) }
  }, [open])
  useLayoutEffect(() => {
    if (!open || !position || !focusPending.current) return
    focusPending.current = false
    const enabled = items(), checked = enabled.find(item => item.getAttribute('aria-checked') === 'true')
    const currentTool = enabled.find(item => item.getAttribute('aria-label') === primary?.label)
    ;(firstFocus.current === 'last' ? enabled.at(-1) : checked || currentTool || enabled[0])?.focus({ preventScroll: true })
    firstFocus.current = 'first'
  }, [open, position])
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !host.current?.contains(event.target) && !menu.current?.contains(event.target) &&
          !(event.target instanceof Element && event.target.closest('.tool-popover-submenu'))) change.current(false)
    }
    const blur = () => change.current(false)
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', blur)
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('blur', blur) }
  }, [open])
  return <div ref={host} className="tool-popover" onKeyDown={(event) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.repeat && ['Enter', ' ', 'Escape'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); return }
    if (event.target === trigger.current && !open && released.current && !modalOwnsKeyboard(trigger.current)) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); releaseFocusToCanvas(trigger.current); return }
      if (['ArrowDown', 'ArrowUp', ' '].includes(event.key)) return
    }
    if (event.target === trigger.current && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault(); event.stopPropagation()
      firstFocus.current = event.key === 'ArrowUp' ? 'last' : 'first'
      change.current(['Enter', ' '].includes(event.key) ? !open : true)
    } else if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); dismiss(true) }
  }}>
    {primary && <button type="button" aria-label={primary.label} data-tooltip={primary.title || primary.label} aria-pressed={primary.active} className={primary.active ? 'active' : ''} onClick={() => { dismiss(); primary.onClick() }}>{icon}</button>}
    <button ref={trigger} type="button" className={[primary ? 'tool-picker-arrow' : undefined, className].filter(Boolean).join(' ') || undefined} data-tooltip={label} aria-label={label}
      disabled={disabled} aria-haspopup="menu" aria-controls={open ? id : undefined} aria-expanded={open} onClick={() => change.current(!open)}>{primary ? <ChevronDown size={12} /> : (!hideIcon || !showLabel) ? icon : null}{!primary && showLabel && <span className="tool-popover-label">{label}</span>}</button>
    {open && createPortal(<div ref={menu} id={id} className="tool-popover-content" data-ui-mode={uiMode} role="menu" aria-label={label} tabIndex={-1}
      style={menuStyle(position, host.current)}
      onPointerDown={event => event.stopPropagation()} onPointerMove={event => {
        event.stopPropagation()
        const button = (event.target as Element).closest<HTMLButtonElement>('[role="menuitem"],[role="menuitemradio"]')
        if (button && !button.disabled) button.focus({ preventScroll: true })
      }}
      onPointerUp={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.repeat && ['Enter', ' ', 'Escape'].includes(event.key)) { event.preventDefault(); return }
        if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); dismiss(true); return }
        const enabled = items()
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault()
          const at = enabled.indexOf(document.activeElement as HTMLButtonElement)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 :
            (Math.max(at, 0) + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length
          enabled[next]?.focus({ preventScroll: true }); enabled[next]?.scrollIntoView({ block: 'nearest' })
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          const selected = document.activeElement as HTMLButtonElement
          if (enabled.includes(selected)) selected.click()
        } else if (event.key === 'ArrowRight') {
          const selected = document.activeElement as HTMLButtonElement | null
          if (selected && enabled.includes(selected) && selected.getAttribute('aria-haspopup') === 'menu') {
            event.preventDefault()
            selected.click()
          } else {
            event.preventDefault()
          }
        } else if (['ArrowLeft', 'Delete', 'Backspace'].includes(event.key)) event.preventDefault()
      }}
      onClickCapture={event => {
        const button = (event.target as Element).closest<HTMLButtonElement>('[role="menuitem"],[role="menuitemradio"]')
        // Explicit menu actions enter the shared command dispatcher with canvas
        // ownership. Unhandled native commands while a menu is open stay blocked.
        if (button && !button.disabled) document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
      }}
      onClick={event => {
        event.stopPropagation()
        const button = (event.target as Element).closest<HTMLButtonElement>('[role="menuitem"],[role="menuitemradio"]')
        if (!button || button.disabled || event.defaultPrevented) return
        dismiss()
        queueMicrotask(() => {
          if (!document.querySelector('[role="dialog"],[role="alertdialog"],[aria-modal="true"]')) {
            const target = document.querySelector<HTMLElement>('[data-tool-autofocus]:not(:disabled)') || document.querySelector<HTMLElement>('[data-testid="canvas"]')
            target?.focus({ preventScroll: true })
            if (target instanceof HTMLInputElement) target.select()
          }
        })
      }}>{children}</div>, document.body)}
  </div>
}
