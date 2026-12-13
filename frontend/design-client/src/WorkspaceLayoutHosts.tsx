import { useEffect, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AnchoredMenu } from './anchored-menu'
import { modalTabStops, useModalOwnership } from './modal-keyboard'
import type { PropertiesTab } from './prototype-chrome'
import { useInterfacePreferences } from './interface-preference'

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
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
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

export function FigmaPropertiesWorkspace({ panelRef, label, resize, children, agent, tab, onTab, titles, zoom, actions, inactive, inspect }: RightPanel & InspectorTabs & {
  zoom: ReactNode
  actions: ReactNode
  inactive?: boolean
  inspect?: string
}) {
  return <div ref={panelRef} className="properties-workspace" data-workspace-host="figma-inspector" inert={inactive}>
    {resize}
    {actions && <div className="figma-properties-actions">{actions}</div>}
    <div className="properties-tabs">
      {inspect ? <h2 className="dev-inspector-title">{inspect}</h2> : <PropertyTabs label={label} tab={tab} onTab={onTab} titles={titles} />}
      {zoom}
    </div>
    {inspect ? <div className="properties-content" aria-label={inspect}>{children}</div>
      : <PropertyTabContent tab={tab}>{children}</PropertyTabContent>}
    {agent}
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
    {layered && tab === 'prototype' ? prototype : <div className="properties-content" role="region" id={documentView ? undefined : 'design-properties'}
      aria-label={documentView ? label : titles.design}>{children}</div>}
    {agent}
  </div>
}

/** Unified inspector host. The Figma/Sketch headers differ, but the content
 * and agent slots keep the same element position so a live layout switch does
 * not unmount DesignAgentDock, the assistant draft or popover state. */
export function PropertiesWorkspace({ panelRef, label, resize, children, agent, tab = 'design', onTab, titles, zoom, actions, inactive, inspect, documentView, prototype }: RightPanel & Partial<InspectorTabs> & {
  zoom?: ReactNode
  actions?: ReactNode
  inactive?: boolean
  inspect?: string
  documentView?: boolean
  prototype?: ReactNode
}) {
  const { uiMode } = useInterfacePreferences()
  const sketch = uiMode === 'sketch'
  const layered = sketch && !documentView && !!onTab
  const sketchPrototype = sketch && !!prototype && tab === 'prototype'
  return <div ref={panelRef} className="properties-workspace" data-workspace-host={sketch ? 'sketch-inspector' : 'figma-inspector'} inert={sketch ? undefined : inactive}>
    {resize}
    {!sketch && actions && <div className="figma-properties-actions">{actions}</div>}
    {(sketch ? layered : true) && <div className="properties-tabs">
      {!sketch && inspect
        ? <h2 className="dev-inspector-title">{inspect}</h2>
        : (!sketch || layered) && titles && onTab && <PropertyTabs label={label} tab={tab} onTab={onTab} titles={titles} />}
      {!sketch && zoom}
    </div>}
    {sketch && layered ? <PropertyTabContent tab={tab}>{sketchPrototype ? prototype : children}</PropertyTabContent>
      : <div className="properties-content"
      id={sketch ? (documentView ? undefined : 'design-properties') : (inspect ? undefined : `${tab}-properties`)}
      role={sketch ? (documentView ? undefined : 'region') : (inspect ? undefined : 'tabpanel')}
      aria-label={sketch ? (documentView ? label : titles?.design) : inspect}
      aria-labelledby={sketch || inspect ? undefined : `${tab}-properties-tab`}>
      {sketchPrototype ? prototype : children}
    </div>}
    {agent}
  </div>
}

type FileMenuProps = { anchor: HTMLElement | null; close: () => void; children: ReactNode }
function FileMenuPortal({ anchor, close, children, className }: FileMenuProps & { className: string }) {
  const layer = useRef<HTMLDivElement>(null), first = useRef<HTMLElement>(null), latestClose = useRef(close)
  latestClose.current = close
  useLayoutEffect(() => {
    const menu = layer.current?.querySelector<HTMLElement>('.file-menu')
    first.current = menu ? modalTabStops(menu)[0] ?? null : null
  }, [])
  useModalOwnership(layer, first, anchor)
  useEffect(() => {
    const boundary = (raw: Event) => {
      raw.stopImmediatePropagation()
      if (raw.type !== 'keydown') { raw.preventDefault(); return }
      const event = raw as KeyboardEvent, menu = layer.current?.querySelector<HTMLElement>('.file-menu')
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!event.repeat) latestClose.current()
        return
      }
      const items = menu ? modalTabStops(menu) : []
      const active = document.activeElement as HTMLElement | null
      const inside = !!menu && event.target instanceof Node && menu.contains(event.target)
      if (event.key === 'Tab') {
        event.preventDefault()
        const at = active ? items.indexOf(active) : -1
        const next = event.shiftKey ? at <= 0 ? items.length - 1 : at - 1 : at < 0 || at === items.length - 1 ? 0 : at + 1
        items[next]?.focus({ preventScroll: true })
        return
      }
      if (!inside || event.isComposing || event.keyCode === 229) { event.preventDefault(); return }
      if (event.repeat && ['Enter', ' ', 'Escape'].includes(event.key)) { event.preventDefault(); return }
      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const at = active ? items.indexOf(active) : -1
        const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight'
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
          at < 0 ? forward ? 0 : items.length - 1 :
            (at + (forward ? 1 : -1) + items.length) % items.length
        items[next]?.focus({ preventScroll: true }); items[next]?.scrollIntoView?.({ block: 'nearest' })
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        const button = (event.target as Element).closest<HTMLButtonElement>('button')
        if (button && items.includes(button)) button.click()
      } else event.preventDefault()
    }
    for (const type of ['keydown', 'keyup', 'keypress', 'copy', 'cut', 'paste', 'beforeinput'])
      window.addEventListener(type, boundary, true)
    const blur = () => latestClose.current()
    window.addEventListener('blur', blur)
    return () => {
      for (const type of ['keydown', 'keyup', 'keypress', 'copy', 'cut', 'paste', 'beforeinput'])
        window.removeEventListener(type, boundary, true)
      window.removeEventListener('blur', blur)
    }
  }, [])
  return createPortal(<div ref={layer} className="file-menu-layer" onKeyDown={event => event.stopPropagation()}>
    <div className="menu-scrim" onClick={close} />
    <AnchoredMenu anchor={anchor} className={`file-menu ${className}`} prefer="below" role="menu" label={anchor?.getAttribute('aria-label') ?? undefined}>{children}</AnchoredMenu>
  </div>, document.body)
}

function FigmaFileMenu(props: FileMenuProps) {
  return <FileMenuPortal {...props} className="figma-file-menu" />
}

function SketchFileMenu(props: FileMenuProps) {
  return <FileMenuPortal {...props} className="sketch-file-menu" />
}

export const workspaceLayoutHosts = {
  figma: { Layers: LayersWorkspace, FileMenu: FigmaFileMenu, Properties: PropertiesWorkspace },
  sketch: { Layers: LayersWorkspace, FileMenu: SketchFileMenu, Properties: PropertiesWorkspace },
}
