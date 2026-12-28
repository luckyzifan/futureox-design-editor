import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AnchoredMenu } from './anchored-menu'
import { isCompositionKey, isPlainKey, modalTabStops, primaryBackdropPress, useModalOwnership } from './modal-keyboard'
import type { PropertiesTab } from './prototype-chrome'
import { useInterfacePreferences } from './interface-preference'

export type FileMenuSubmenuController = {
  openAndFocus: (sectionId: string) => void
  closeSubmenu: () => void
}

export type FileMenuLayerContextValue = {
  layer: HTMLDivElement | null
  controllerRef: MutableRefObject<FileMenuSubmenuController | null>
}

/** Provides the `.file-menu-layer` DOM host and keyboard submenu controller so
 * flyout submenus portal outside the root menu scroll box while staying inside
 * modal ownership without relying on cross-realm CustomEvent globals. */
export const FileMenuLayerContext = createContext<FileMenuLayerContextValue | null>(null)

type LeftPanel = { panelRef: Ref<HTMLDivElement>; rail: ReactNode; heading?: ReactNode; navigation: ReactNode; resize: ReactNode; children: ReactNode; inactive?: boolean }

/** One stable host for both layouts. Switching `uiMode` changes attributes
 * and the rail slot, never the React component type, so the Layers tree keeps
 * its scroll, disclosure and inline editing state. */
export function LayersWorkspace({ panelRef, rail, heading, navigation, resize, children, inactive }: LeftPanel) {
  const { uiMode } = useInterfacePreferences()
  return <div ref={panelRef} className="adaptive-layers-shell" data-workspace-host={uiMode === 'figma' ? 'figma-layers' : 'sketch-layers'}
    inert={uiMode === 'figma' ? inactive : undefined}>
    {uiMode === 'figma' && <>{heading}{rail}</>}{navigation}{children}{resize}
  </div>
}

type RightPanel = {
  panelRef: Ref<HTMLDivElement>
  label: string
  resize: ReactNode
  children: ReactNode
  agent: ReactNode
}
type InspectorTabs = {
  tab: PropertiesTab
  onTab: (tab: PropertiesTab) => void | boolean
  titles: Record<PropertiesTab, string>
}

function PropertyTabs({ label, tab, onTab, titles }: InspectorTabs & { label: string }) {
  return <div className="properties-tab-buttons" role="tablist" aria-label={label} onKeyDown={event => {
    if (!isPlainKey(event) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const next = event.key === 'Home' ? 'design' : event.key === 'End' ? 'prototype' : tab === 'design' ? 'prototype' : 'design'
    if (onTab(next) !== false) document.getElementById(`${next}-properties-tab`)?.focus()
  }}>
    {(['design', 'prototype'] as const).map(value =>
      <button key={value} type="button" role="tab" id={`${value}-properties-tab`} tabIndex={tab === value ? 0 : -1}
        aria-selected={tab === value} aria-controls={`${value}-properties`} onClick={() => onTab(value)}>{titles[value]}</button>)}
  </div>
}

function PropertyTabContent({ tab, children }: { tab: PropertiesTab; children: ReactNode }) {
  return <div className="properties-content" id={`${tab}-properties`} role="tabpanel" aria-labelledby={`${tab}-properties-tab`}>
    {children}
  </div>
}

export function SketchPropertiesWorkspace({ panelRef, label, resize, children, agent, titles, documentView, tab = 'design', onTab, prototype }:
  RightPanel & Pick<InspectorTabs, 'titles'> & { documentView: boolean; tab?: PropertiesTab; onTab?: InspectorTabs['onTab']; prototype?: ReactNode }) {
  const layered = !documentView && !!onTab
  return <div ref={panelRef} className="properties-workspace" data-workspace-host="sketch-inspector">
    {resize}
    {layered && onTab && <div className="properties-tabs">
      <PropertyTabs label={label} tab={tab} onTab={onTab} titles={titles} />
    </div>}
    {layered ? <PropertyTabContent tab={tab}>{tab === 'prototype' ? prototype : children}</PropertyTabContent>
      : <div className="properties-content" role="region" id={documentView ? undefined : 'design-properties'}
      aria-label={documentView ? label : titles.design}>{children}</div>}
    {agent}
  </div>
}

/** Unified inspector host. The Figma/Sketch headers differ, but the content
 * and agent slots keep the same element position so a live layout switch does
 * not unmount DesignAgentDock, the assistant draft or popover state. */
export function PropertiesWorkspace({ panelRef, label, resize, children, agent, tab = 'design', onTab, titles, zoom, actions, inactive, inspect, documentView, prototype, pencil }: RightPanel & Partial<InspectorTabs> & {
  zoom?: ReactNode
  actions?: ReactNode
  inactive?: boolean
  inspect?: string
  pencil?: ReactNode
  documentView?: boolean
  prototype?: ReactNode
}) {
  const { uiMode } = useInterfacePreferences()
  const sketch = uiMode === 'sketch'
  const sketchPrototype = sketch && !documentView && !!prototype && tab === 'prototype'
  return <div ref={panelRef} className="properties-workspace" data-workspace-host={sketch ? 'sketch-inspector' : 'figma-inspector'} inert={sketch ? undefined : inactive}>
    {resize}
    {!sketch && actions && <div className="figma-properties-actions">{actions}</div>}
    {!sketch && <div className="properties-tabs">
      {inspect
        ? <h2 className="dev-inspector-title">{inspect}</h2>
        : titles && onTab && <PropertyTabs label={label} tab={tab} onTab={onTab} titles={titles} />}
      {zoom}
    </div>}
    {pencil}
    {sketchPrototype ? <>
      <div className="properties-content" id="prototype-properties" role="region" aria-label={titles?.prototype ?? label}>
        {prototype}
      </div>
      <div className="sketch-floating-design-inspector" data-testid="sketch-floating-design-inspector">
        <div className="sketch-design-content" id="sketch-design-properties" role="region" aria-label={titles?.design}>
          {children}
        </div>
      </div>
    </> : <div className="properties-content"
      id={sketch ? (documentView ? undefined : 'design-properties') : (inspect ? undefined : `${tab}-properties`)}
      role={sketch ? (documentView ? undefined : 'region') : (inspect ? undefined : 'tabpanel')}
      aria-label={sketch ? (documentView ? label : titles?.design) : inspect}
      aria-labelledby={sketch ? undefined : (inspect ? undefined : `${tab}-properties-tab`)}>
      {children}
    </div>}
    {agent}
  </div>
}

type FileMenuProps = { anchor: HTMLElement | null; close: () => void; children: ReactNode }
function fileMenuSummaryDetails(element: Element | null, menu: HTMLElement): { summary: HTMLElement; details: HTMLDetailsElement } | null {
  const summary = element?.closest<HTMLElement>('summary') ?? null
  if (!summary || !menu.contains(summary)) return null
  const parent = summary.parentElement
  if (!parent || parent.tagName !== 'DETAILS' || !menu.contains(parent)) return null
  return { summary, details: parent as HTMLDetailsElement }
}
function fileMenuOpenGroup(element: Element | null, menu: HTMLElement): HTMLDetailsElement | null {
  const details = element?.closest<HTMLDetailsElement>('details[open]') ?? null
  return details && menu.contains(details) ? details : null
}
function fileMenuGroupItems(details: HTMLDetailsElement): HTMLElement[] {
  return modalTabStops(details).filter(el => !(el.tagName === 'SUMMARY' && el.parentElement === details))
}
function focusFileMenuItem(item: HTMLElement | undefined | null) {
  if (!item) return
  item.focus({ preventScroll: true })
  item.scrollIntoView?.({ block: 'nearest' })
}
function FileMenuPortal({ anchor, close, children, className, uiMode }: FileMenuProps & { className: string; uiMode: 'figma' | 'sketch' }) {
  const layer = useRef<HTMLDivElement>(null), first = useRef<HTMLElement>(null), latestClose = useRef(close)
  const controllerRef = useRef<FileMenuSubmenuController | null>(null)
  const [layerNode, setLayerNode] = useState<HTMLDivElement | null>(null)
  const dismissed = useRef(false)
  latestClose.current = close
  const setLayerRef = useCallback((node: HTMLDivElement | null) => {
    layer.current = node
    setLayerNode(node)
  }, [])
  const layerContextValue = useMemo<FileMenuLayerContextValue>(() => ({ layer: layerNode, controllerRef }), [layerNode])
  useLayoutEffect(() => {
    const menu = layer.current?.querySelector<HTMLElement>('.file-menu')
    first.current = menu ? modalTabStops(menu)[0] ?? null : null
  }, [])
  useModalOwnership(layer, first, anchor)
  useEffect(() => {
    const boundary = (raw: Event) => {
      raw.stopImmediatePropagation()
      if (raw.type !== 'keydown') { raw.preventDefault(); return }
      const event = raw as KeyboardEvent
      const layerEl = layer.current
      const menu = layerEl?.querySelector<HTMLElement>('.file-menu') ?? null
      const submenu = layerEl?.querySelector<HTMLElement>('[data-figma-submenu-panel]') ?? null
      if (event.defaultPrevented || isCompositionKey(event)) return
      const active = document.activeElement as HTMLElement | null
      const inSubmenu = !!submenu && !!active && submenu.contains(active)
      const expandedTrigger = menu?.querySelector<HTMLElement>('[data-figma-submenu-trigger][aria-expanded="true"]') ?? null
      if (event.key === 'Escape') {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        event.preventDefault()
        if (event.repeat) return
        if (submenu || expandedTrigger) {
          controllerRef.current?.closeSubmenu()
          focusFileMenuItem(expandedTrigger)
          return
        }
        const openGroup = menu && active && menu.contains(active) ? fileMenuOpenGroup(active, menu) : null
        if (openGroup) {
          openGroup.open = false
          focusFileMenuItem(openGroup.querySelector<HTMLElement>(':scope > summary'))
          return
        }
        latestClose.current()
        return
      }
      const activeScope = inSubmenu && submenu ? submenu : menu
      const items = activeScope ? modalTabStops(activeScope) : []
      const inside = !!layerEl && event.target instanceof Node && (!!menu?.contains(event.target) || !!submenu?.contains(event.target))
      if (event.key === 'Tab') {
        event.preventDefault()
        const at = active ? items.indexOf(active) : -1
        const next = event.shiftKey ? at <= 0 ? items.length - 1 : at - 1 : at < 0 || at === items.length - 1 ? 0 : at + 1
        items[next]?.focus({ preventScroll: true })
        return
      }
      if (!inside || !menu) { event.preventDefault(); return }
      if (event.repeat && ['Enter', ' ', 'Escape'].includes(event.key)) { event.preventDefault(); return }
      const targetElement = (event.target instanceof Element ? event.target : active) as Element | null
      const submenuTrigger = targetElement?.closest<HTMLElement>('[data-figma-submenu-trigger]')
        ?? active?.closest<HTMLElement>('[data-figma-submenu-trigger]')
        ?? null
      const summaryGroup = fileMenuSummaryDetails(targetElement, menu) ?? fileMenuSummaryDetails(active, menu)
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        if (!inSubmenu && submenuTrigger && menu.contains(submenuTrigger)) {
          const sectionId = submenuTrigger.getAttribute('data-figma-submenu-trigger')
          if (sectionId) controllerRef.current?.openAndFocus(sectionId)
          return
        }
        if (summaryGroup && items.includes(summaryGroup.summary)) {
          summaryGroup.details.open = true
          const firstChild = fileMenuGroupItems(summaryGroup.details)[0]
          focusFileMenuItem(firstChild ?? summaryGroup.summary)
          return
        }
        const horizontalGroup = targetElement?.closest<HTMLElement>('[role="group"]')
        if (horizontalGroup && menu.contains(horizontalGroup)) {
          const groupStops = modalTabStops(horizontalGroup)
          const at = active ? groupStops.indexOf(active) : -1
          if (groupStops.length) focusFileMenuItem(groupStops[(at + 1 + groupStops.length) % groupStops.length])
        }
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        if (inSubmenu || expandedTrigger) {
          controllerRef.current?.closeSubmenu()
          focusFileMenuItem(expandedTrigger)
          return
        }
        const openGroup = fileMenuOpenGroup(active ?? targetElement, menu)
        if (openGroup) {
          openGroup.open = false
          focusFileMenuItem(openGroup.querySelector<HTMLElement>(':scope > summary'))
          return
        }
        const horizontalGroup = targetElement?.closest<HTMLElement>('[role="group"]')
        if (horizontalGroup && menu.contains(horizontalGroup)) {
          const groupStops = modalTabStops(horizontalGroup)
          const at = active ? groupStops.indexOf(active) : -1
          if (groupStops.length) focusFileMenuItem(groupStops[(at - 1 + groupStops.length) % groupStops.length])
        }
        return
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const at = active ? items.indexOf(active) : -1
        const forward = event.key === 'ArrowDown'
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
          at < 0 ? forward ? 0 : items.length - 1 :
            (at + (forward ? 1 : -1) + items.length) % items.length
        focusFileMenuItem(items[next])
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (!inSubmenu && submenuTrigger && menu.contains(submenuTrigger)) {
          const sectionId = submenuTrigger.getAttribute('data-figma-submenu-trigger')
          if (sectionId) controllerRef.current?.openAndFocus(sectionId)
          return
        }
        if (summaryGroup && items.includes(summaryGroup.summary)) {
          if (!summaryGroup.details.open) {
            summaryGroup.details.open = true
            const firstChild = fileMenuGroupItems(summaryGroup.details)[0]
            focusFileMenuItem(firstChild ?? summaryGroup.summary)
          } else {
            summaryGroup.details.open = false
            focusFileMenuItem(summaryGroup.summary)
          }
          return
        }
        const button = targetElement?.closest<HTMLButtonElement>('button')
        if (button && items.includes(button)) button.click()
      } else event.preventDefault()
    }
    for (const type of ['keydown', 'keypress', 'copy', 'cut', 'paste', 'beforeinput'])
      window.addEventListener(type, boundary, true)
    const blur = () => latestClose.current()
    window.addEventListener('blur', blur)
    return () => {
      for (const type of ['keydown', 'keypress', 'copy', 'cut', 'paste', 'beforeinput'])
        window.removeEventListener(type, boundary, true)
      window.removeEventListener('blur', blur)
    }
  }, [])
  return createPortal(<div ref={setLayerRef} className="file-menu-layer" onKeyDown={event => event.stopPropagation()}>
    <div className="menu-scrim"
      onPointerDownCapture={event => {
        if (event.target !== event.currentTarget) return
        primaryBackdropPress(event, () => {
          dismissed.current = true
          close()
        })
      }}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        event.stopPropagation()
        if (dismissed.current) {
          dismissed.current = false
          return
        }
        if (event.button === 0) close()
      }}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }} />
    <FileMenuLayerContext.Provider value={layerContextValue}>
      <AnchoredMenu anchor={anchor} className={`file-menu ${className}`} dataUiMode={uiMode} prefer="below" role="menu" label={anchor?.getAttribute('aria-label') ?? undefined}>{children}</AnchoredMenu>
    </FileMenuLayerContext.Provider>
  </div>, document.body)
}

function FigmaFileMenu(props: FileMenuProps) {
  return <FileMenuPortal {...props} className="figma-file-menu" uiMode="figma" />
}

function SketchFileMenu(props: FileMenuProps) {
  return <FileMenuPortal {...props} className="sketch-file-menu" uiMode="sketch" />
}

export const workspaceLayoutHosts = {
  figma: { Layers: LayersWorkspace, FileMenu: FigmaFileMenu, Properties: PropertiesWorkspace },
  sketch: { Layers: LayersWorkspace, FileMenu: SketchFileMenu, Properties: PropertiesWorkspace },
}
