import { useInterfaceText } from './interface-preference'
import { sketchDatasetCountLabel, sketchDatasetOriginLabel } from './sketch-compat-messages'
import { platformModifierText, type InterfaceMessageKey } from './interface-messages'
import { shortcutPlatform } from './shortcut-profiles'
import { canvasActions, CanvasAction, ActionSource, ActionOutcome } from './canvas-action-diagnostics'
import { desktopPet } from './desktop-pet'
import { InterfaceSettings } from './AdaptivePanels'
import { interfacePreference, useInterfacePreferences, validSketchGuideColor, type InterfacePreferences, type SketchAppearance } from './interface-preference'
import { LocalDiagnosticsPanel } from './LocalDiagnosticsPanel'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { modalPopoverOwnsNode, modalTabStops } from './modal-keyboard'
import { NudgeSettings } from './NudgeSettings'
import { nudgePreference } from './nudge-preference'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { shortcutPreference } from './shortcut-preference'
import { settingsPreference, useSettingsPersistence, type CanvasSetting } from './settings-preference'
import { devUnitPreference, rulerUnitPreference } from './ruler-units'
import { useSketchLayerPreferences, sketchLayerPreference, type SketchDistributionPolicy, type SketchFlattenScale } from './sketch-layer-preference'
import { pageMemoryPreference, useRenderMemoryTier } from './page-memory-preference'
import { validRenderMemoryTier } from './kernel/page-memory-policy'
import { AgentSettings } from './design-ai/AgentSettings'
import { ExportPresetsManager } from './ExportPresetsManager'
import { exportPresetsPreference } from './export-presets'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { ColorInput } from './ColorInput'
import { AppSelect } from './AppSelect'
import { requestSettingsSection, subscribeSettingsSection, type SettingsSection } from './settings-section'
import { listSketchDatasets } from './sketch-data'
import './settings-dialog.css'

export { requestSettingsSection, subscribeSettingsSection, type SettingsSection }
const commonSections: { id: SettingsSection; label: InterfaceMessageKey }[] = [
  { id: 'input', label: 'inputTab' }, { id: 'canvas', label: 'canvasTab' }, { id: 'accessibility', label: 'accessibilityTab' }, { id: 'exports', label: 'exportsTab' }, { id: 'saving', label: 'savingTab' }, { id: 'agent', label: 'agentTab' }, { id: 'diagnostics', label: 'diagnosticsTab' },
]
const canvasControls: { key: CanvasSetting; label: InterfaceMessageKey; detail: InterfaceMessageKey }[] = [
  { key: 'snap', label: 'snap', detail: 'snapHelp' },
  { key: 'snapPixels', label: 'snapPixels', detail: 'snapPixelsHelp' },
  { key: 'pixelGrid', label: 'pixelGrid', detail: 'pixelGridHelp' },
  { key: 'rulers', label: 'rulers', detail: 'rulersHelp' },
  { key: 'checkerboard', label: 'checkerboard', detail: 'checkerboardHelp' },
  { key: 'grid', label: 'grid', detail: 'gridHelp' },
]

/** The parent binds bindEditorSettings(editor) for the complete Editor lifetime. */
export function SettingsDialog({ editor, onClose, desktop = false, returnFocus, workspaceControls, busy = false, initialSection }: {
  editor: Editor
  onClose: () => void
  desktop?: boolean
  returnFocus?: HTMLElement | null
  workspaceControls?: ReactNode
  busy?: boolean
  initialSection?: SettingsSection
}) {
  const text = useInterfaceText()
  const platform = shortcutPlatform()
  const { uiMode, locale, sketchAppearance, sketchFrameOrder, marqueeContainMode, figmaScreenReader, figmaSimplifyActionsFocus, figmaEnhancedContrast, figmaIgnoreTextShortcuts,
    figmaKeepToolSelected, figmaRightClickDragToPan,
    sketchAnimateZoom, sketchZoomSelection, sketchZoomBack, sketchInvertScroll, sketchGuideColor } = useInterfacePreferences()
  const sections: typeof commonSections = uiMode === 'sketch'
    ? [
        ...commonSections.slice(0, 2),
        { id: 'layers', label: 'layersTab' },
        { id: 'libraries', label: 'librariesTab' },
        { id: 'data', label: 'dataTab' },
        ...commonSections.slice(2),
      ]
    : [...commonSections]
  const state = useEditorPanelSlice(editor, panel => ({
    doc: panel.doc,
    scrollWheelZoom: panel.scrollWheelZoom,
    snap: panel.snap,
    snapPixels: panel.snapPixels,
    pixelGrid: panel.pixelGrid,
    rulers: panel.rulers,
    checkerboard: panel.checkerboard,
    grid: panel.grid,
  }))
  const persistence = useSettingsPersistence()
  const layerPreferences = useSketchLayerPreferences()
  const memoryTier = useRenderMemoryTier()
  const memoryPersistence = useSyncExternalStore(pageMemoryPreference.subscribe, pageMemoryPreference.getPersistenceSnapshot)
  const interfacePersistence = useSyncExternalStore(interfacePreference.subscribe, interfacePreference.getPersistenceSnapshot)
  const sketchPersistence = useSyncExternalStore(sketchLayerPreference.subscribe, sketchLayerPreference.getPersistenceSnapshot)
  const nudgePersistence = useSyncExternalStore(nudgePreference.subscribe, nudgePreference.getPersistenceSnapshot)
  const id = useId(), dialog = useRef<HTMLElement>(null), backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null), close = useRef(onClose), closing = useRef(false)
  const restoreTarget = useRef(returnFocus), [tab, setSection] = useState<SettingsSection>(initialSection ?? 'input')
  const section = sections.some(item => item.id === tab) ? tab : sections[0].id
  useEffect(() => {
    if (!sections.some(item => item.id === tab)) {
      const fallback = sections[0].id
      setSection(fallback)
      if (!dialog.current?.contains(document.activeElement)) {
        dialog.current?.querySelector<HTMLButtonElement>(`[role="tab"][id="${id}-tab-${fallback}"]`)?.focus({ preventScroll: true })
      }
    }
  }, [tab, uiMode, id])
  const [message, setMessage] = useState<InterfaceMessageKey | ''>(''), [wheelTemporary, setWheelTemporary] = useState(false)
  const [keyboardReset, setKeyboardReset] = useState(0)
  const [nudgeFocus, setNudgeFocus] = useState(0)
  const nudgeGuard = useRef<(() => boolean) | null>(null)
  const registerNudgeGuard = useCallback((guard: (() => boolean) | null) => { nudgeGuard.current = guard }, [])
  close.current = onClose
  useEffect(() => {
    if (!nudgeFocus || section !== 'input') return
    dialog.current?.querySelector<HTMLInputElement>('.nudge-settings input[aria-invalid="true"]')?.focus({ preventScroll: true })
  }, [nudgeFocus, section])
  const dismiss = () => {
    if (busy || closing.current) return
    if (nudgeGuard.current && !nudgeGuard.current()) {
      setSection('input')
      setNudgeFocus(value => value + 1)
      return
    }
    closing.current = true
    close.current()
  }
  const controls = () => (dialog.current ? modalTabStops(dialog.current) : [])

  useLayoutEffect(() => {
    const previous = restoreTarget.current || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    const bodyOverflow = document.body.style.overflow
    // Inert removes the background from keyboard and assistive-technology navigation.
    // Restore exact prior attributes, including a pre-existing inert owner.
    const background = [...document.body.children].filter(element => element !== backdrop.current)
      .map(element => ({ element, inert: element.getAttribute('inert') }))
    for (const { element } of background) element.setAttribute('inert', '')
    document.body.style.overflow = 'hidden'
    ;(closeButton.current?.disabled ? dialog.current : closeButton.current)?.focus({ preventScroll: true })
    const retainFocus = (event: FocusEvent) => {
      if (!(event.target instanceof Node)) return
      if (dialog.current?.contains(event.target) || modalPopoverOwnsNode(event.target)) return
      ;(closeButton.current?.disabled ? dialog.current : closeButton.current)?.focus({ preventScroll: true })
    }
    document.addEventListener('focusin', retainFocus)
    return () => {
      document.removeEventListener('focusin', retainFocus)
      for (const { element, inert } of background) {
        if (inert === null) element.removeAttribute('inert'); else element.setAttribute('inert', inert)
      }
      document.body.style.overflow = bodyOverflow
      const target = previous?.isConnected && !previous.closest('[inert]') && previous !== document.body
        ? previous : document.querySelector<HTMLElement>('[data-testid="canvas"]')
      target?.focus({ preventScroll: true })
    }
  }, [])

  // These stores are independent of the six canvas-aid booleans. Observe
  // applied family changes only; never emit chosen values or preference JSON.
  useLayoutEffect(() => {
    const watch = (get: () => unknown, subscribe: (listener: () => void) => () => void, commandCode: number) => {
      let previous = get()
      return subscribe(() => {
        const next = get()
        if (Object.is(previous, next)) return
        previous = next
        canvasActions(editor).event(CanvasAction.settings, ActionSource.properties, ActionOutcome.observed, undefined, { commandCode })
      })
    }
    const stops = [watch(shortcutPreference.getSnapshot, shortcutPreference.subscribe, 340),
      watch(nudgePreference.getSnapshot, nudgePreference.subscribe, 341),
      watch(interfacePreference.getSnapshot, interfacePreference.subscribe, 342),
      watch(desktopPet.snapshot, desktopPet.subscribe, 343)]
    return () => { for (const stop of stops) stop() }
  }, [editor])

  const setWheel = (enabled: boolean) => {
    const previous = editor.state.scrollWheelZoom
    editor.setScrollWheelZoom(enabled)
    canvasActions(editor).event(CanvasAction.settings, ActionSource.properties, previous === editor.state.scrollWheelZoom ? ActionOutcome.unchanged : ActionOutcome.observed, undefined, { commandCode: 344 })
    let persisted = false
    try { persisted = localStorage.getItem('forma-scroll-wheel-zoom') === String(enabled) } catch { /* Denied storage remains session-only. */ }
    setWheelTemporary(!persisted)
    return persisted
  }
  const restoreDefaults = () => {
    canvasActions(editor).event(CanvasAction.settings, ActionSource.properties, ActionOutcome.observed, undefined, { commandCode: 349 })
    const { uiMode: activeUiMode, locale: activeLocale } = interfacePreference.getSnapshot()
    const memorySaved = pageMemoryPreference.reset()
    const petSaved = desktopPet.configure('off')
    const interfaceResetSaved = interfacePreference.reset()
    const afterReset = interfacePreference.getSnapshot()
    const interfaceSaved = activeUiMode === afterReset.uiMode && activeLocale === afterReset.locale
      ? interfaceResetSaved
      : interfacePreference.set({ uiMode: activeUiMode, locale: activeLocale }) && interfaceResetSaved
    const sketchLayerSaved = sketchLayerPreference.reset()
    const canvasSaved = settingsPreference.reset()
    const keyboardSaved = shortcutPreference.reset()
    const nudgeSaved = nudgePreference.reset()
    rulerUnitPreference.reset()
    devUnitPreference.reset()
    const presetsSaved = exportPresetsPreference.reset()
    const wheelSaved = setWheel(false)
    setKeyboardReset(value => value + 1)
    setMessage(memorySaved && petSaved && interfaceSaved && sketchLayerSaved && canvasSaved && keyboardSaved && nudgeSaved && presetsSaved && wheelSaved ? 'defaultsRestored' : 'defaultsTemporary')
  }

  return createPortal(<div ref={backdrop} className="settings-backdrop"
    onPointerDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) dismiss() }}
    onPointerUp={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <section ref={dialog} className="settings-dialog" role="dialog" aria-modal="true" aria-busy={busy || undefined} aria-labelledby={`${id}-title`} aria-describedby={`${id}-scope`} tabIndex={-1}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault(); if (!event.repeat) dismiss(); return
        }
        if (event.key !== 'Tab') return
        const enabled = controls(), first = enabled[0], last = enabled.at(-1)
        if (!first) { event.preventDefault(); dialog.current?.focus(); return }
        if (event.shiftKey && (document.activeElement === first || !enabled.includes(document.activeElement as HTMLElement))) {
          event.preventDefault(); last?.focus()
        } else if (!event.shiftKey && (document.activeElement === last || !enabled.includes(document.activeElement as HTMLElement))) {
          event.preventDefault(); first.focus()
        }
      }}>
      <header className="settings-header">
        <div><h2 id={`${id}-title`}>{text.settingsTitle}</h2><p id={`${id}-scope`}>{text.settingsScope}</p></div>
        <button ref={closeButton} type="button" aria-label={text.closeSettings} disabled={busy} onClick={dismiss}>×</button>
      </header>
      <div className="settings-layout">
        <div className="settings-tabs" role="tablist" aria-label={text.settingsCategories}>
          {sections.map(({ id: value, label }, index) => <button key={value} type="button" role="tab" id={`${id}-tab-${value}`}
            aria-controls={`${id}-panel-${value}`} aria-selected={section === value} tabIndex={section === value ? 0 : -1}
            onClick={() => setSection(value)} onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1
                : (index + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + sections.length) % sections.length
              setSection(sections[next].id)
              document.getElementById(`${id}-tab-${sections[next].id}`)?.focus()
            }}>{text[label]}</button>)}
        </div>
        <div className="settings-content">
          <section role="tabpanel" id={`${id}-panel-accessibility`} aria-labelledby={`${id}-tab-accessibility`} hidden={section !== 'accessibility'} data-testid="accessibility-settings-panel">
            <div className="settings-card">
              <h3>{locale === 'en' ? 'Accessibility settings' : '无障碍设置'}</h3>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  data-testid="a11y-screen-reader"
                  checked={figmaScreenReader}
                  onChange={event => { setMessage(''); interfacePreference.set({ figmaScreenReader: event.target.checked }) }}
                />
                <span>{locale === 'en' ? 'Adapt content to screen readers' : '适配屏幕阅读器内容'}</span>
              </label>
              <p className="settings-help">
                {locale === 'en'
                  ? 'Expose richer ARIA landmarks and live announcements for canvas selection and document structure.'
                  : '为画布选区和文档结构提供更完整的 ARIA 语义与实时朗读提示。'}
              </p>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  data-testid="a11y-simplify-actions-focus"
                  checked={figmaSimplifyActionsFocus}
                  onChange={event => { setMessage(''); interfacePreference.set({ figmaSimplifyActionsFocus: event.target.checked }) }}
                />
                <span>{locale === 'en' ? 'Simplify focus navigation in the Actions menu' : '简化操作菜单中的焦点导航'}</span>
              </label>
              <p className="settings-help">
                {locale === 'en'
                  ? 'Keep Tab focus directly on the Actions search box and command results instead of auxiliary header controls.'
                  : platformModifierText('在操作菜单（⌘K）中跳过辅助筛选按钮，使 Tab 焦点集中在搜索框和命令列表。', platform)}
              </p>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  data-testid="a11y-enhanced-contrast"
                  checked={figmaEnhancedContrast}
                  onChange={event => { setMessage(''); interfacePreference.set({ figmaEnhancedContrast: event.target.checked }) }}
                />
                <span>{locale === 'en' ? 'Enhanced contrast' : '为界面启用增强对比度'}</span>
              </label>
              <p className="settings-help">
                {locale === 'en'
                  ? 'Increase contrast for panel borders, muted labels, and keyboard focus outlines across the editor.'
                  : '提高面板边框、弱化文字标签以及键盘焦点轮廓的对比度。'}
              </p>
              {uiMode === 'figma' && <>
                <label className="settings-toggle">
                  <input
                    type="checkbox"
                    data-testid="a11y-ignore-text-shortcuts"
                    checked={figmaIgnoreTextShortcuts}
                    onChange={event => { setMessage(''); interfacePreference.set({ figmaIgnoreTextShortcuts: event.target.checked }) }}
                  />
                  <span>{locale === 'en' ? 'Ignore Figma-specific shortcuts in text fields' : '在文本字段中忽略 Figma 专用快捷键'}</span>
                </label>
                <p className="settings-help">
                  {locale === 'en'
                    ? 'Disable Figma-specific typography shortcuts while editing text so system and assistive shortcuts take priority.'
                    : '编辑文字时禁用 Figma 专用排版快捷键，优先保留系统与辅助工具快捷键。'}
                </p>
              </>}
            </div>
          </section>
          <section role="tabpanel" id={`${id}-panel-input`} aria-labelledby={`${id}-tab-input`} hidden={section !== 'input'}>
            <div className="settings-card" data-testid="settings-appearance-card">
              <h3>{text.appearance}</h3>
              <div className="settings-select-row">
                <label htmlFor={`${id}-general-appearance`}>{text.appearance}</label>
                <AppSelect<SketchAppearance>
                  id={`${id}-general-appearance`}
                  value={sketchAppearance}
                  ariaLabel={text.appearance}
                  triggerTestId="settings-general-appearance"
                  menuTestId="settings-general-appearance-menu"
                  options={[
                    { value: 'system', label: text.appearanceSystem },
                    { value: 'light', label: text.appearanceLight },
                    { value: 'dark', label: text.appearanceDark },
                  ]}
                  onChange={value => { setMessage(''); interfacePreference.set({ sketchAppearance: value }) }}
                />
              </div>
              <p className="settings-help">{text.appearanceHelp}</p>
            </div>
            <div className="settings-card">
              <h3>{text.keyboard}</h3>
              <KeyboardProfileSettings key={keyboardReset} />
            </div>
            <NudgeSettings key={`nudge-${keyboardReset}`} onRegisterGuard={registerNudgeGuard} />
            <div className="settings-card">
              <h3>{text.canvasNavigation}</h3>
              <label className="settings-toggle"><input type="checkbox" checked={state.scrollWheelZoom} aria-describedby={`${id}-wheel-help`}
                onChange={event => { setMessage(''); setWheel(event.target.checked) }} /><span>{text.wheelZoom}</span></label>
              <p className="settings-help" id={`${id}-wheel-help`}>{platformModifierText(text.wheelHelp, platform)}</p>
              {uiMode === 'figma' && <>
                <label className="settings-toggle">
                  <input
                    type="checkbox"
                    data-testid="figma-keep-tool-selected"
                    checked={figmaKeepToolSelected}
                    onChange={event => { setMessage(''); interfacePreference.set({ figmaKeepToolSelected: event.target.checked }) }}
                  />
                  <span>{locale === 'en' ? 'Keep tool selected after use' : '使用后保持创建工具选中'}</span>
                </label>
                <p className="settings-help">
                  {locale === 'en'
                    ? 'When off, drawing a shape, frame, or section automatically switches back to the Move tool.'
                    : '关闭时，绘制矩形、画框或分区后将自动切回移动工具（V）。'}
                </p>
                <label className="settings-toggle">
                  <input
                    type="checkbox"
                    data-testid="figma-right-click-pan"
                    checked={figmaRightClickDragToPan}
                    onChange={event => { setMessage(''); interfacePreference.set({ figmaRightClickDragToPan: event.target.checked }) }}
                  />
                  <span>{locale === 'en' ? 'Right-click and drag to pan' : '右键拖拽平移画布'}</span>
                </label>
                <p className="settings-help">
                  {locale === 'en'
                    ? 'Hold right-click and drag on the canvas to pan; a plain right-click still opens the context menu.'
                    : '在画布上按住右键拖拽即可平移视图；单击右键仍正常打开右键菜单。'}
                </p>
              </>}
            </div>
          </section>
          {uiMode==='sketch' && <section role="tabpanel" id={`${id}-panel-layers`} aria-labelledby={`${id}-tab-layers`} hidden={section !== 'layers'}>
            <div className="settings-card">
              <h3>{locale==='en' ? 'Auto Link' : '自动链接'}</h3>
              <div className="settings-select-row">
                <label htmlFor={`${id}-frame-order`}>{locale==='en' ? 'Frame Order' : '画框顺序'}</label>
                <AppSelect
                  id={`${id}-frame-order`}
                  value={sketchFrameOrder}
                  ariaLabel={locale==='en' ? 'Frame Order' : '画框顺序'}
                  triggerTestId="sketch-frame-order"
                  menuTestId="sketch-frame-order-menu"
                  options={[
                    { value: 'ltr', label: locale==='en'?'Left to Right':'从左往右' },
                    { value: 'rtl', label: locale==='en'?'Right to Left':'从右往左' },
                  ]}
                  onChange={next => interfacePreference.set({ sketchFrameOrder: next === 'rtl' ? 'rtl' : 'ltr' })}
                />
              </div>
              <p className="settings-help">{locale==='en'
                ? 'Auto Link follows this order on each row, then continues on the row below.'
                : '自动链接按此顺序连接每一行的画框，再继续连接下一行。'}</p>
            </div>
            <div className="settings-card">
              <h3>{locale==='en' ? 'Pixel Fitting' : '像素对齐'}</h3>
              <div className="settings-select-row">
                <label htmlFor={`${id}-distribution-policy`}>{locale==='en' ? 'When Distributing' : '分布时'}</label>
                <AppSelect
                  id={`${id}-distribution-policy`}
                  value={layerPreferences.distributionPolicy}
                  ariaLabel={locale==='en' ? 'When Distributing' : '分布时'}
                  triggerTestId="sketch-distribution-policy"
                  menuTestId="sketch-distribution-policy-menu"
                  options={[
                    { value: 'ask', label: locale==='en' ? 'Ask Every Time' : '每次询问' },
                    { value: 'subpixels', label: locale==='en' ? 'Place on Sub-pixels' : '置于亚像素上' },
                    { value: 'pixels', label: locale==='en' ? 'Distribute Unevenly' : '不均匀整像素分布' },
                  ]}
                  onChange={next => sketchLayerPreference.set({
                    distributionPolicy: next as SketchDistributionPolicy,
                  })}
                />
              </div>
              <p className="settings-help">{locale==='en'
                ? 'Applies when Snap to Pixel Grid is on and equal spacing does not land on whole pixels.'
                : '开启像素吸附且等距分布无法落在整像素上时生效。'}</p>
            </div>
            <div className="settings-card">
              <h3>{locale==='en' ? 'Flatten Bitmaps' : '拼合位图'}</h3>
              <div className="settings-select-row">
                <label htmlFor={`${id}-flatten-scale`}>{locale==='en' ? 'Flatten to' : '拼合倍率'}</label>
                <AppSelect
                  id={`${id}-flatten-scale`}
                  value={String(layerPreferences.flattenBitmapScale)}
                  ariaLabel={locale==='en' ? 'Flatten to' : '拼合倍率'}
                  triggerTestId="sketch-flatten-scale"
                  menuTestId="sketch-flatten-scale-menu"
                  options={[
                    { value: '1', label: '@1x' },
                    { value: '2', label: '@2x' },
                    { value: '3', label: '@3x' },
                  ]}
                  onChange={next => sketchLayerPreference.set({
                    flattenBitmapScale: Number(next) as SketchFlattenScale,
                  })}
                />
              </div>
              <p className="settings-help">{locale==='en'
                ? 'Raster resolution used by Flatten Selection to Bitmap.'
                : '“拼合选中图像”使用的栅格分辨率。'}</p>
            </div>
            <div className="settings-card">
              <h3>{locale==='en' ? 'Duplicating' : '复制'}</h3>
              <label className="settings-toggle"><input type="checkbox" checked={layerPreferences.duplicateOffset}
                data-testid="sketch-duplicate-offset"
                onChange={event => sketchLayerPreference.set({ duplicateOffset: event.currentTarget.checked })} />
                <span>{locale==='en' ? 'Offset duplicated layers' : '偏移复制图层的位置'}</span></label>
              <label className="settings-toggle"><input type="checkbox" checked={layerPreferences.renameDuplicates}
                data-testid="sketch-duplicate-rename"
                onChange={event => sketchLayerPreference.set({ renameDuplicates: event.currentTarget.checked })} />
                <span>{locale==='en' ? 'Rename duplicated layers' : '重命名复制图层'}</span></label>
              <p className="settings-help">{locale==='en'
                ? `Applies to ${platform === 'mac' ? 'Command+D' : 'Ctrl+D'} and other duplicate commands. Offset uses the native 10pt step.`
                : `作用于 ${platform === 'mac' ? '⌘D' : 'Ctrl+D'} 等复制命令；偏移采用原生的 10pt 步长。`}</p>
            </div>
            {(!interfacePersistence || sketchPersistence === 'session-only') && <p role="status">{text.temporary}</p>}
          </section>}
          {uiMode === 'sketch' && <section role="tabpanel" id={`${id}-panel-libraries`} aria-labelledby={`${id}-tab-libraries`} hidden={section !== 'libraries'} data-testid="libraries-settings-panel">
            <div className="settings-card">
              <h3>{text.librariesTab}</h3>
              <SketchLibrariesManager editor={editor} compact />
            </div>
          </section>}
          <section role="tabpanel" id={`${id}-panel-canvas`} aria-labelledby={`${id}-tab-canvas`} hidden={section !== 'canvas'}>
            <InterfaceSettings />
            <div className="settings-card">
              <div className="settings-select-row">
                <label htmlFor={`${id}-memory-tier`}>{text.cacheMemory}</label>
                <AppSelect
                  id={`${id}-memory-tier`}
                  value={memoryTier}
                  ariaLabel={text.cacheMemory}
                  ariaDescribedBy={`${id}-memory-help`}
                  triggerTestId="settings-memory-tier"
                  menuTestId="settings-memory-tier-menu"
                  minMenuWidth={236}
                  options={[
                    { value: 'conservative', label: text.cacheConservative },
                    { value: 'balanced', label: text.cacheBalanced },
                    { value: 'expanded', label: text.cacheExpanded },
                  ]}
                  onChange={next => {
                    if (validRenderMemoryTier(next)) {
                      const saved = pageMemoryPreference.set(next)
                      setMessage(saved ? 'cacheSaved' : 'cacheTemporary')
                    }
                  }}
                />
              </div>
              {memoryPersistence === 'session-only' && <p role="status">{text.cacheTemporary}</p>}
              <details className="dialog-details">
                <summary>{text.pageRetention}</summary>
                <div className="dialog-details-body"><p id={`${id}-memory-help`} className="settings-help">{text.cacheHelp}</p></div>
              </details>
            </div>
            <div className="settings-card">
              <h3>{text.displaySnapping}</h3>
              {canvasControls.map(({ key, label, detail }) => <div className="settings-control" key={key}>
                <label className="settings-toggle"><input type="checkbox" checked={!!state[key]} aria-describedby={`${id}-${key}-help`}
                  onChange={event => { setMessage(''); editor.set({ [key]: event.target.checked }) }} /><span>{text[label]}</span></label>
                <p id={`${id}-${key}-help`} className="settings-help">{text[detail]}</p>
              </div>)}
              <div className="settings-control">
                <label className="settings-toggle">
                  <input type="checkbox" data-testid="marquee-contain-mode"
                    checked={marqueeContainMode === 'contain'}
                    onChange={event => {
                      setMessage('')
                      interfacePreference.set({ marqueeContainMode: event.target.checked ? 'contain' : 'intersect' })
                    }} />
                  <span>{locale === 'en' ? 'Marquee selects only fully contained layers' : '框选仅选中完全包含的图层'}</span>
                </label>
                <p className="settings-help">{locale === 'en'
                  ? 'When enabled, dragging a marquee selects only layers completely inside the box (hold Alt/Option to intersect).'
                  : '开启后，拖动框选仅选中完全落在选框内的图层（按住 Option/Alt 可临时相交选中）。'}</p>
              </div>
            </div>
            {uiMode === 'sketch' && <div className="settings-card">
              <h3>{text.sketchZoomScrolling}</h3>
              {([
                ['sketchAnimateZoom', 'sketch-animate-zoom', sketchAnimateZoom, text.sketchAnimateZoom, text.sketchAnimateZoomHelp],
                ['sketchZoomSelection', 'sketch-zoom-selection', sketchZoomSelection, text.sketchZoomSelection, text.sketchZoomSelectionHelp],
                ['sketchZoomBack', 'sketch-zoom-back', sketchZoomBack, text.sketchZoomBack, text.sketchZoomBackHelp],
                ['sketchInvertScroll', 'sketch-invert-scroll', sketchInvertScroll, text.sketchInvertScroll, text.sketchInvertScrollHelp],
              ] as const).map(([key, testId, checked, label, help]) => <div className="settings-control" key={key}>
                <label className="settings-toggle"><input type="checkbox" data-testid={testId} checked={checked}
                  aria-describedby={`${id}-${testId}-help`}
                  onChange={event => { setMessage(''); interfacePreference.set({ [key]: event.target.checked } as Partial<InterfacePreferences>) }} />
                  <span>{label}</span></label>
                <p id={`${id}-${testId}-help`} className="settings-help">{platformModifierText(help, platform)}</p>
              </div>)}
            </div>}
            {uiMode === 'sketch' && <div className="settings-card">
              <h3>{text.sketchGuideColors}</h3>
              <div className="settings-select-row" data-testid="sketch-guide-color">
                <span id={`${id}-guide-color-label`}>{text.sketchGuideColor}</span>
                <ColorInput value={sketchGuideColor} label={text.sketchGuideColor} editableHex
                  onChange={value => {
                    if (!validSketchGuideColor(value)) return
                    setMessage('')
                    interfacePreference.set({ sketchGuideColor: value.toLowerCase() })
                  }} />
              </div>
              <p id={`${id}-guide-color-help`} className="settings-help">{text.sketchGuideColorHelp}</p>
            </div>}
          </section>
          {uiMode === 'sketch' && <section role="tabpanel" id={`${id}-panel-data`} aria-labelledby={`${id}-tab-data`} hidden={section !== 'data'} data-testid="sketch-data-settings-panel">
            <div className="settings-card">
              <h3>{text.dataTab}</h3>
              <p className="settings-help">{text.dataSettingsHelp}</p>
              <ul className="sketch-data-settings-list">
                {listSketchDatasets(state.doc, locale).map(dataset => <li key={dataset.id} data-dataset-id={dataset.id}>
                  <strong>{dataset.name}</strong>{' · '}
                  {sketchDatasetCountLabel(dataset.kind, dataset.kind === 'json' ? (dataset.records?.length ?? 0) : dataset.items.length, locale)}
                  {` · ${sketchDatasetOriginLabel(dataset.builtin, locale)}`}
                </li>)}
              </ul>
            </div>
          </section>}
          <section role="tabpanel" id={`${id}-panel-exports`} aria-labelledby={`${id}-tab-exports`} hidden={section !== 'exports'}>
            <div className="settings-card">
              <ExportPresetsManager />
            </div>
          </section>
          <section role="tabpanel" id={`${id}-panel-saving`} aria-labelledby={`${id}-tab-saving`} hidden={section !== 'saving'}>
            {workspaceControls}
            <div className="settings-card">
              <h3>{text.savingMode}</h3>
              {desktop ? <p>{text.savingDesktop}</p> : <p>{text.savingWeb}</p>}
              <details className="dialog-details">
                <summary>{text.preferencesDocuments}</summary>
                <div className="dialog-details-body">
                  <p className="settings-help">{text.savingHelp}</p>
                  <p>{text.preferencesScope}{desktop ? text.preferencesDesktop : text.preferencesWeb}{text.documentsScope}</p>
                  <p className="settings-help">{text.resetScope}</p>
                </div>
              </details>
            </div>
          </section>
          <section role="tabpanel" id={`${id}-panel-agent`} aria-labelledby={`${id}-tab-agent`} hidden={section !== 'agent'}>
            {section === 'agent' && <AgentSettings editor={editor} />}
          </section>
          <section role="tabpanel" id={`${id}-panel-diagnostics`} aria-labelledby={`${id}-tab-diagnostics`} hidden={section !== 'diagnostics'}>
            {section === 'diagnostics' && <LocalDiagnosticsPanel />}
          </section>
        </div>
      </div>
      <footer className="settings-footer">
        <div className="settings-status" role="status" aria-live="polite">
          {message ? text[message] : ((persistence === 'session-only' || nudgePersistence === 'session-only' || memoryPersistence === 'session-only' || !interfacePersistence || sketchPersistence === 'session-only' || wheelTemporary) ? text.preferencesTemporary : text.preferencesImmediate)}
        </div>
        <div className="settings-actions"><button type="button" className="secondary" disabled={busy} onClick={restoreDefaults}>{text.restoreDefaults}</button><button type="button" className="primary" disabled={busy} onClick={dismiss}>{text.done}</button></div>
      </footer>
    </section>
  </div>, document.body)
}
