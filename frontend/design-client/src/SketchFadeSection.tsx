import { ArrowLeftRight, ChevronDown, ChevronRight, Minus, Plus, RotateCw, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { insertFadeStop } from './sketch-fade-geometry'
import { isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { NumberField } from './fields'
import type { DesignDocument, DesignNode, SketchFade } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { deleteSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { usePropertyText } from './property-interface-messages'
import { useInterfacePreferences } from './interface-preference'
import { isCompositionKey, isPlainKey, menuOverlayOwnsEscape } from './modal-keyboard'
import { canUseSketchFade, defaultSketchFade } from './sketch-shared-fade'
import { bodyPortalScale } from './menu-placement-scale'
import { useFloatingPanelOffset } from './floating-panel-position'

export { canUseSketchFade, defaultSketchFade }

type Update = (edit: (node: DesignNode, doc: DesignDocument) => void, label?: string) => void

export function SketchFadeSection({ editor, node, doc, update, hideWhenEmpty = false }: {
  editor: Editor; node: DesignNode; doc: DesignDocument; update: Update; hideWhenEmpty?: boolean
}) {
  const { locale } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const text = (zh: string, en: string) => locale === 'en' ? en : zh
  const trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const [sectionOpen, setSectionOpen] = useState(true)
  const panelDrag = useFloatingPanelOffset('futureox.sketch.floating.fade-panel')
  const readOnly = useEditorReadOnly(editor)
  const liveDoc = useSyncExternalStore(editor.subscribe, () => editor.state.doc)
  const livePage = useSyncExternalStore(editor.subscribe, () => editor.state.page)
  const liveBusy = useSyncExternalStore(editor.subscribe, () => editor.state.busy)
  const active = useSyncExternalStore(editor.subscribe, () => editor.state.sketchFadeEdit)
  const parents = editor.parentMap(liveDoc)
  const protectedScope = createProtectedNodeScope(liveDoc, parents)
  const isNodeEditBlocked = (target: DesignNode | undefined): boolean => {
    if (!target) return true
    if (readOnly || editor.readOnly || liveBusy) return true
    if (protectedNodeReason(liveDoc, target.id, protectedScope) !== null) return true
    if (liveDoc.nodes[target.id] && isProtectedPage(liveDoc, livePage)) return true
    if (uiMode === 'sketch' && (target.locked || isEffectivelyLocked(liveDoc, target.id, parents))) return true
    return false
  }
  const fade = node.sketchFade
  const supported = canUseSketchFade(node)
  const activeNode = active ? liveDoc.nodes[active.id] ?? doc.nodes[active.id] : undefined
  const activeFade = activeNode?.sketchFade
  const activeSupported = !!activeNode && canUseSketchFade(activeNode)
  const nodeEditBlocked = isNodeEditBlocked(node)
  const panelTargetNode = uiMode === 'sketch' ? activeNode : (active?.id === node.id ? node : undefined)
  const panelEditBlocked = isNodeEditBlocked(panelTargetNode)
  const ownOpen = active?.id === node.id && !!fade && supported
  // Sketch keeps the floating editor available after selecting another layer;
  // Figma retains its per-selection inspector popover.
  const open = (uiMode === 'sketch'
    ? !!active && !!activeNode && !!activeFade && activeSupported
    : ownOpen) && !panelEditBlocked
  const panelTargetId = open && activeNode ? activeNode.id : node.id
  const panelFade = open && activeNode ? activeNode.sketchFade : undefined
  useEffect(() => {
    if (active && panelTargetNode && panelEditBlocked) {
      editor.set({ sketchFadeEdit: undefined })
    }
  }, [active, panelTargetNode, panelEditBlocked, editor])
  const close = () => {
    if (!commitPendingEdits(editor)) return
    editor.set({ sketchFadeEdit: undefined })
    trigger.current?.focus({ preventScroll: true })
  }
  const lastAnchor = useRef<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!open || !popup.current) return
    const element = popup.current, button = trigger.current
    const anchor = button?.closest('.properties-workspace') ?? button
    const place = () => {
      // The body portal scales the popup visually around its top-left corner;
      // offset sizes are layout pixels and convert to visual once (#4725).
      const scale = bodyPortalScale()
      const width = element.offsetWidth * scale, height = element.offsetHeight * scale
      if (button && anchor) lastAnchor.current = {
        left: anchor.getBoundingClientRect().left, top: button.getBoundingClientRect().top,
      }
      const base = lastAnchor.current ?? { left: window.innerWidth, top: 20 }
      const left = base.left - width - 10 + panelDrag.offset.x
      const top = base.top - 12 + panelDrag.offset.y
      element.style.left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) + 'px'
      element.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + 'px'
    }
    place()
    if (!element.contains(document.activeElement)) element.focus({ preventScroll: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(element)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    const outside = (event: PointerEvent) => {
      // Panels over Popovers: the floating fade editor stays open while the
      // user selects or inspects another layer, until Close/Escape.
      const target = event.target
      if (uiMode === 'sketch') return
      if (target instanceof Element && !element.contains(target) && !button?.contains(target) &&
          !target.closest('[data-sketch-fade-handles]') && commitPendingEdits(editor)) editor.set({ sketchFadeEdit: undefined })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || isCompositionKey(event) ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (document.querySelector('[aria-modal="true"]') || menuOverlayOwnsEscape()) return
      event.preventDefault()
      event.stopPropagation()
      if (commitPendingEdits(editor)) {
        editor.set({ sketchFadeEdit: undefined })
        button?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, active?.id, node.id, uiMode, sectionOpen, !!fade, editor, panelDrag.offset.x, panelDrag.offset.y])
  const title = text('渐隐', 'Fade')
  const addFade = () => {
    if (nodeEditBlocked) return
    setSectionOpen(true)
    update((target, document) => {
      target.sketchFade = defaultSketchFade()
      if (document.schemaVersion < 38) document.schemaVersion = 38
    }, '添加渐隐')
    editor.set({ sketchFadeEdit: { id: node.id, stop: 0 } })
  }
  const removeFade = () => {
    if (nodeEditBlocked) return
    if (editor.state.sketchFadeEdit?.id === node.id) editor.set({ sketchFadeEdit: undefined })
    update((target, document) => {
      delete target.sketchFade
      deleteSketchNodeBinding(document, target, 'sketchSourceFade')
    }, '移除渐隐')
  }
  const edit = (fn: (fade: SketchFade) => void) => {
    if (nodeEditBlocked) return
    update((target, document) => {
      if (target.sketchFade) {
        fn(target.sketchFade)
        if (document.schemaVersion < 38) document.schemaVersion = 38
      }
    }, '修改渐隐')
  }
  const select = (stop: number) => {
    if (nodeEditBlocked) return
    editor.set({ sketchFadeEdit: { id: node.id, stop } })
  }
  const updateFor = (targetId: string, fn: (node: DesignNode, document: DesignDocument) => void, label?: string) =>
    targetId === node.id ? update(fn, label) : editor.updateProperties([targetId], fn, label)
  const editPanel = (fn: (fade: SketchFade) => void) => {
    if (panelEditBlocked) return
    updateFor(panelTargetId, (target, document) => {
      if (target.sketchFade) {
        fn(target.sketchFade)
        if (document.schemaVersion < 38) document.schemaVersion = 38
      }
    }, '修改渐隐')
  }
  const selectPanel = (stop: number) => {
    if (panelEditBlocked) return
    editor.set({ sketchFadeEdit: { id: panelTargetId, stop } })
  }
  const button = (label: string, icon: React.ReactNode, click: () => void, disabled = false) =>
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={click}>{icon}</button>
  const color = (a: number) => `rgba(89,91,255,${a})`
  const barFor = (value: SketchFade) => 'linear-gradient(90deg,' + value.stops.map(s => color(s.alpha) + ' ' + 100 * s.position + '%').join(',') + ')'
  const portalAt = panelFade ? Math.min(active?.stop ?? 0, panelFade.stops.length - 1) : 0
  const addPanel = (position: number) => {
    if (!panelFade || panelEditBlocked) return
    const value = structuredClone(panelFade), index = insertFadeStop(value, position)
    if (index < 0) return
    if (value.stops.length !== panelFade.stops.length) editPanel(f => { f.stops = value.stops })
    selectPanel(index)
  }
  const removePanel = () => {
    if (!panelFade || panelEditBlocked || panelFade.stops.length <= 2) return
    editPanel(v => { v.stops.splice(portalAt, 1) })
    selectPanel(Math.min(portalAt, panelFade.stops.length - 2))
  }
  const midpoint = panelFade ? Math.min(portalAt, panelFade.stops.length - 2) : 0
  const portalBar = panelFade ? barFor(panelFade) : ''
  const portal = panelFade && createPortal(<div ref={popup} className="sketch-fade-popup" data-ui-mode={uiMode} role="dialog" tabIndex={-1} aria-label={title}
    data-panel-owner={panelTargetId}
    onKeyDown={event => {
      if (event.defaultPrevented || event.repeat || isCompositionKey(event.nativeEvent)) return
      if (event.key === 'Escape' && isPlainKey(event)) { event.preventDefault(); event.stopPropagation(); close() }
      else if (!panelEditBlocked && isPlainKey(event) && (event.key === 'Backspace' || event.key === 'Delete') && event.target instanceof HTMLButtonElement && event.target.classList.contains('gradient-stop-thumb')) {
        event.preventDefault(); event.stopPropagation(); removePanel()
      }
    }}>
    <header {...panelDrag.dragHandleProps}><strong>{title}</strong>{button(text('关闭', 'Close'), <X size={13} />, close)}</header>
    <fieldset className="sketch-locked-fieldset" disabled={panelEditBlocked} style={{ display: 'grid', gap: '9px' }}>
      <div className="sketch-fade-mode" aria-label={text('渐隐类型', 'Fade type')} role="group">
        {[false, true].map(radial => <button type="button" key={String(radial)} aria-pressed={panelFade.radial === radial}
          disabled={panelEditBlocked}
          onClick={() => !panelEditBlocked && panelFade.radial !== radial && editPanel(v => {
            v.radial = radial; v.from = [radial ? .5 : 0, .5]; v.to = [1, .5]; v.ellipse = radial ? 1 : 0
          })}>{radial ? text('径向', 'Radial') : text('线性', 'Linear')}</button>)}
      </div>
      <div className="sketch-fade-strip">
        {button(text('反转渐隐', 'Invert fade'), <ArrowLeftRight size={14} />, () => {
          if (panelEditBlocked) return
          editPanel(v => { v.stops = v.stops.map(s => ({ ...s, position: 1 - s.position })).reverse() })
          selectPanel(panelFade.stops.length - 1 - portalAt)
        }, panelEditBlocked)}
        <div className="sketch-fade-track" role="group" aria-label={text('渐隐色标', 'Fade stops')}
          style={{ backgroundImage: portalBar + ',repeating-conic-gradient(#ddd 0 25%, white 0 50%)' }}
          onClick={event => {
            if (panelEditBlocked || event.target !== event.currentTarget) return
            const rect = event.currentTarget.getBoundingClientRect()
            if (rect.width <= 0) return
            addPanel((event.clientX - rect.left) / rect.width)
          }}>
          {panelFade.stops.map((stop, index) => <button key={index} type="button" className="gradient-stop-thumb"
            disabled={panelEditBlocked}
            aria-label={text('渐隐色标 ', 'Fade stop ') + (index + 1)} aria-pressed={portalAt === index}
            style={{ left: stop.position * 100 + '%', background: color(stop.alpha) }}
            onClick={() => selectPanel(index)}
            onPointerDown={event => {
              if (panelEditBlocked || event.isPrimary === false || event.button !== 0 || !commitPendingEdits(editor)) return
              selectPanel(index)
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={event => {
              if (panelEditBlocked || !event.currentTarget.hasPointerCapture(event.pointerId)) return
              const rect = event.currentTarget.parentElement!.getBoundingClientRect()
              if (rect.width <= 0) return
              const next = Math.min(panelFade.stops[index + 1]?.position ?? 1,
                Math.max(panelFade.stops[index - 1]?.position ?? 0, (event.clientX - rect.left) / rect.width))
              event.currentTarget.style.left = next * 100 + '%'
            }}
            onPointerUp={event => {
              const captured = event.currentTarget.hasPointerCapture?.(event.pointerId)
              if (captured) {
                try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch (error) { void error }
              }
              if (panelEditBlocked || !captured) return
              const position = parseFloat(event.currentTarget.style.left) / 100
              if (Math.abs(position - stop.position) > 1e-7) editPanel(v => { v.stops[index].position = position })
            }}
            onPointerCancel={event => {
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch (error) { void error }
              }
              event.currentTarget.style.left = stop.position * 100 + '%'
            }} />)}
        </div>
        {button(text('旋转渐隐', 'Rotate fade'), <RotateCw size={14} />, () => !panelEditBlocked && editPanel(v => {
          for (const key of ['from', 'to'] as const) v[key] = [1 - v[key][1], v[key][0]]
        }), panelEditBlocked)}
      </div>
      <NumberField label={text('色标不透明度', 'Stop opacity')} caption="◐" sliderLabel={text('不透明度', 'Opacity')} sliderResetValue={100}
        disabled={panelEditBlocked}
        unit="percent" min={0} max={100} value={100 * panelFade.stops[portalAt].alpha}
        onChange={value => editPanel(v => { v.stops[portalAt].alpha = value / 100 })} />
      <details><summary>{text('位置', 'Position')}</summary>
        <div className="sketch-fade-strip">
          <NumberField label={text('色标位置', 'Stop position')} unit="percent" value={100 * panelFade.stops[portalAt].position}
            disabled={panelEditBlocked}
            min={(panelFade.stops[portalAt - 1]?.position ?? 0) * 100} max={(panelFade.stops[portalAt + 1]?.position ?? 1) * 100}
            onChange={value => editPanel(v => { v.stops[portalAt].position = value / 100 })} />
          {button(text('添加渐隐色标', 'Add Fade stop'), <Plus size={14} />,
            () => addPanel((panelFade.stops[midpoint].position + panelFade.stops[midpoint + 1].position) / 2), panelEditBlocked || panelFade.stops.length >= 64)}
          {button(text('移除渐隐色标', 'Remove Fade stop'), <Trash2 size={14} />, removePanel, panelEditBlocked || panelFade.stops.length <= 2)}
        </div>
        <div className="field-grid">
          {(['from', 'to'] as const).flatMap(key => (['X', 'Y'] as const).map((axis, index) =>
            <NumberField key={key + axis} label={(key === 'from' ? text('起点', 'Start') : text('终点', 'End')) + ' ' + axis}
              disabled={panelEditBlocked}
              unit="percent" min={-100000} max={100000} value={panelFade[key][index] * 100}
              onChange={value => editPanel(v => { v[key][index] = value / 100 })} />))}
          {panelFade.radial && <NumberField label={text('轴比', 'Aspect ratio')} value={panelFade.ellipse || 1}
            disabled={panelEditBlocked}
            min={.0001} max={10000} step={.1} onChange={value => editPanel(v => { v.ellipse = value })} />}
        </div>
      </details>
    </fieldset>
  </div>, document.body)
  if (!supported) {
    if (!fade && !readSketchNodeBinding(doc, node, 'sketchSourceFade')) return <>{portal}</>
    return <section data-property-section="fade" aria-label={title}>
      {portal}
      <h3>{title}</h3>
      <p className="muted" role="note">{node.instance || node.instanceOrigin
        ? text('此实例继承组件源的渐隐。请在组件源编辑。', 'Edit the inherited Fade on the component source.')
        : text('导回 .sketch 会保留渐隐。此图层暂不支持渐隐编辑、预览和图像导出。',
          'Sketch files retain this Fade. Editing, preview and image exports cannot show Fade on this layer.')}</p>
    </section>
  }
  const header = (
    <h3 className="sketch-style-section-heading">
      <input
        type="checkbox"
        role="switch"
        className="sketch-style-check"
        aria-label={text('启用渐隐', 'Enable Fade')}
        checked={!!fade?.enabled}
        disabled={nodeEditBlocked}
        onChange={event => {
          if (nodeEditBlocked) return
          const enabled = event.currentTarget.checked
          if (!fade) {
            if (enabled) addFade()
            return
          }
          edit(v => { v.enabled = enabled })
        }}
      />
      <button type="button" className="sketch-style-disclosure" aria-expanded={sectionOpen} onClick={() => setSectionOpen(value => !value)}>
        {sectionOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
        <span>{title}</span>
      </button>
      <span className="sketch-style-section-actions">
        {fade
          ? button(text('移除渐隐', 'Remove Fade'), <Minus size={15} />, removeFade, nodeEditBlocked)
          : button(text('添加渐隐', 'Add Fade'), <Plus size={15} />, addFade, nodeEditBlocked)}
      </span>
    </h3>
  )
  if (!fade) {
    if (hideWhenEmpty) return <>{portal}</>
    return <section data-property-section="fade" aria-label={title}>
      {header}
      {sectionOpen && <p className="muted">{text('无渐隐', 'No fade')}</p>}
      {portal}
    </section>
  }
  const bar = barFor(fade)
  return <section data-property-section="fade" aria-label={title}>
    {header}
    {sectionOpen && <div className="sketch-fade-row">
      <button type="button" ref={trigger} aria-expanded={!!(ownOpen && !panelEditBlocked)} aria-label={text('编辑渐隐', 'Edit Fade')}
        disabled={nodeEditBlocked}
        onClick={() => {
          if (nodeEditBlocked) return
          if (ownOpen) close()
          else select(0)
        }}><i style={{ background: bar }} />{fade.radial ? text('径向渐隐', 'Radial Fade') : text('线性渐隐', 'Linear Fade')}</button>
    </div>}
    {portal}
  </section>
}
