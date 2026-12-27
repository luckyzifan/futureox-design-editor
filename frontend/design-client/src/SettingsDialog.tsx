import { useInterfaceText } from './interface-preference'
import { ChevronDown, Database, Layers, LayoutGrid, Library, Puzzle, Sliders, SlidersHorizontal, Wrench } from 'lucide-react'
import { HostFileInput } from './HostFileInput'
import { sketchDatasetCountLabel, sketchDatasetOriginLabel } from './sketch-compat-messages'
import { platformModifierText, savingModeDescription, type InterfaceMessageKey } from './interface-messages'
import { shortcutPlatform } from './shortcut-profiles'
import { canvasActions, CanvasAction, ActionSource, ActionOutcome } from './canvas-action-diagnostics'
import { desktopPet } from './desktop-pet'
import { InterfaceSettings } from './AdaptivePanels'
import { interfacePreference, useInterfacePreferences, validSketchGuideColor, type InterfacePreferences, type SketchAppearance, type SketchNewDocumentColorProfile } from './interface-preference'
import { LocalDiagnosticsPanel } from './LocalDiagnosticsPanel'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type DragEvent as ReactDragEvent, type ReactNode } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { isPlainKey, modalPopoverOwnsNode, modalTabStops } from './modal-keyboard'
import { NudgeSettings } from './NudgeSettings'
import { nudgePreference } from './nudge-preference'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { shortcutPreference } from './shortcut-preference'
import { settingsPreference, useSettingsPersistence, type CanvasSetting } from './settings-preference'
import { savingPreference, useSavingPreferences, useSavingPersistence } from './saving-preferences'
import { SavingPreferencesSettings } from './SavingSettings'
import { devUnitPreference, rulerUnitPreference } from './ruler-units'
import { useSketchLayerPreferences, sketchLayerPreference, type SketchDistributionPolicy, type SketchFlattenScale } from './sketch-layer-preference'
import { pageMemoryPreference, useRenderMemoryTier } from './page-memory-preference'
import { validRenderMemoryTier } from './kernel/page-memory-policy'
import { AgentSettings } from './design-ai/AgentSettings'
import { ExportPresetsManager } from './ExportPresetsManager'
import { FramePresetsManager } from './FramePresetsManager'
import { exportPresetsPreference } from './export-presets'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { PluginsSettingsPanel } from './PluginsSettingsPanel'
import { acceptedDeclaredPluginsForHost, pluginMatchesLayout } from './plugins/catalog'
import { translateProfessional } from './professional-dialog-messages'
import { SketchGeneralSettings } from './SketchGeneralSettings'
import { FigmaCanvasPreferencesCard, FigmaEditingPreferencesCard, FigmaNavigationPreferences } from './FigmaPreferencesSettings'
import { ColorInput } from './ColorInput'
import { AppSelect } from './AppSelect'
import { requestSettingsSection, subscribeSettingsSection, type SettingsSection } from './settings-section'
import {
  isSketchDatasetEnabled,
  listSketchDatasets,
  mountLocalDataFiles,
  mountLocalImageFiles,
  registerGlobalSketchDataset,
  registerGlobalSketchDatasets,
  removeSketchDataset,
  forgetSketchDatasetRevealToken,
  rememberSketchDatasetRevealToken,
  resetSketchDataDisabled,
  resetSketchDataRevealTokens,
  setSketchDatasetEnabled,
  sketchDataRegistrySnapshot,
  sketchDatasetRevealToken,
  subscribeSketchDataRegistry,
} from './sketch-data'
import { resetSketchGridDefaults } from './sketch-canvas-grids'
import { guidesLockedPreference } from './guides-preferences'
import { resetSketchPreviewPreferences } from './SketchDesktopPreview'
import { desktopBridge } from './desktop'
import { hostHdrDisplay, hostRenderLaunchBit } from './kernel/host-display-policy'
import { buildRenderFlagValue } from './kernel/render-build-flags'
import {
  EXPERIMENTAL_OPT_IN_FLAGS,
  RUST_KERNEL_OPT_IN_FLAGS,
  isOptInFlagEnabled,
} from './kernel/render-flag-policy'
import './settings-dialog.css'

const LOCAL_LAB_STORAGE_KEYS = ['forma.render.hdr', 'forma.render.mips', 'forma.render.atlas'] as const
type LocalLabStorageKey = (typeof LOCAL_LAB_STORAGE_KEYS)[number]
function readLocalLabFlag(key: LocalLabStorageKey): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}
function writeLocalLabFlag(key: LocalLabStorageKey, enabled: boolean): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    if (enabled) localStorage.setItem(key, '1')
    else localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}
function resetLocalLabFlags(): boolean {
  let saved = true
  try {
    if (typeof localStorage === 'undefined') return false
    for (const key of LOCAL_LAB_STORAGE_KEYS) localStorage.removeItem(key)
  } catch {
    saved = false
  }
  return saved
}

const SKETCH_SETTINGS_COPY = {
  en: {
    tabGeneral: 'General',
    tabCanvas: 'Canvas',
    tabLayers: 'Layers',
    tabLibraries: 'Libraries',
    tabData: 'Data',
    tabPlugins: 'Plugins',
    tabPresets: 'Presets',
    advancedButton: 'Advanced',
    advancedDrawerLabel: 'Advanced settings',
    unmanagedSrgb: 'Unmanaged (sRGB)',
    addedGlobalData: 'Added global data source(s).',
    addedSessionData: 'Added for this session (storage quota exceeded).',
    localImages: 'Local Images',
    addedImages: (n: number) => `Added ${n} local image(s).`,
    addedSessionImages: 'Added for this session (images exceed localStorage cap).',
    imageFolder: 'Image Folder',
    addedFolder: (name: string) => `Added image folder "${name}".`,
    addTextJson: 'Add TXT / JSON…',
    addDataFolder: 'Add Data Folder…',
    addImages: 'Add Images…',
    addFolder: 'Add Image Folder…',
    enable: 'Enable',
    remove: 'Remove',
    removedDataset: (name: string) => `Removed "${name}".`,
    readOnlyDatasetRemove: 'This document is read-only. Document datasets cannot be removed.',
    hdrTitle: 'HDR / float display compositing',
    hdrHelp: 'Opt into float display output on next reload. Exact PNG/export/readback output is unchanged.',
    hdrLockedHost: 'Locked by desktop host launch policy',
    hdrLockedBuild: 'Locked by build environment (VITE_DESIGN_HDR=1)',
    mipsTitle: 'Deterministic image mip-chain sampling',
    mipsHelp: 'Enable deterministic kernel mip-chain sampling for minified images on next reload.',
    mipsLockedBuild: 'Locked by build environment (VITE_DESIGN_MIPS)',
    mipsLockedHost: 'Locked by desktop host launch policy',
    atlasTitle: 'Grid-sampled image atlas packing',
    atlasHelp: 'Enable byte-exact texture atlas residency for grid-sampled images on next reload.',
    atlasLockedBuild: 'Locked by build environment (VITE_DESIGN_IMAGE_ATLAS)',
    atlasLockedHost: 'Locked by desktop host launch policy',
    labsHeading: 'Sketch Labs (Opt-in Beta Features)',
    labsHelp: 'Experimental display options default to Off to preserve exact rendering. Local toggles apply on next reload; desktop host launch policy always takes precedence.',
    labsScope: 'Experimental display settings · Saved in this app profile; render switches take effect after reloading the window.',
    labReloadNote: 'Experimental render switches take effect after reloading the window.',
    labSaved: 'Saved. Reload the window for render policy changes to take effect.',
    labUnsaved: 'Storage unavailable; this opt-in toggle could not be saved.',
    hostFlagsHeading: (n: number) => `Host Opt-in Render Flags (${n})`,
    hostFlagsHelp: 'Read-only view of host-owned experimental opt-in flags (default Off unless explicitly enabled by trusted host environment).',
    filterFlagsAria: 'Filter experimental flags',
    filterFlagsPlaceholder: 'Filter flag name…',
    flagEnabledHost: 'Enabled (host env)',
    flagEnabledLocal: 'Enabled (local setting)',
    flagOffDefault: 'Off (default)',
  },
  'zh-CN': {
    tabGeneral: '通用',
    tabCanvas: '画布',
    tabLayers: '图层',
    tabLibraries: '组件库',
    tabData: '数据',
    tabPlugins: '插件',
    tabPresets: '预设',
    advancedButton: '高级',
    advancedDrawerLabel: '高级与工程设置',
    unmanagedSrgb: '未托管（默认 sRGB）',
    addedGlobalData: '已添加全局数据源，将在所有文档中可用。',
    addedSessionData: '已在本次会话添加（超出本地存储配额）。',
    localImages: '本地图片组',
    addedImages: (n: number) => `已添加 ${n} 张全局本地图片。`,
    addedSessionImages: '已在本次会话添加（图片超出本地存储配额）。',
    imageFolder: '本地图片目录',
    addedFolder: (name: string) => `已添加图片目录「${name}」。`,
    addTextJson: '添加 TXT / JSON…',
    addDataFolder: '添加数据目录…',
    addImages: '添加图片…',
    addFolder: '添加图片目录…',
    enable: '启用',
    remove: '移除',
    removedDataset: (name: string) => `已移除「${name}」。`,
    readOnlyDatasetRemove: '当前文档为只读，无法移除文档数据集。',
    hdrTitle: 'HDR / 浮点显示合成',
    hdrHelp: '在下一次重载时尝试启用浮点显示输出；不影响 PNG/精确导出与回读结果。',
    hdrLockedHost: '由桌面宿主启动策略锁定',
    hdrLockedBuild: '由构建环境变量锁定（VITE_DESIGN_HDR=1）',
    mipsTitle: '确定性图像 Mipmap 采样',
    mipsHelp: '在下一次重载时为缩小图像启用内核确定性 Mipmap 采样。',
    mipsLockedBuild: '由构建环境变量锁定（VITE_DESIGN_MIPS）',
    mipsLockedHost: '由桌面宿主启动策略锁定',
    atlasTitle: '网格采样图像图集打包',
    atlasHelp: '在下一次重载时对网格采样图像启用字节精确纹理图集常驻。',
    atlasLockedBuild: '由构建环境变量锁定（VITE_DESIGN_IMAGE_ATLAS）',
    atlasLockedHost: '由桌面宿主启动策略锁定',
    labsHeading: 'Sketch 实验室（可选 Beta 渲染功能）',
    labsHelp: '实验性显示选项默认关闭以保证渲染精确性。本地开关在下一次重载后生效；桌面宿主启动策略始终具有最高优先级。',
    labsScope: '实验性显示设置 · 保存在当前应用配置；渲染开关需重新加载窗口后生效。',
    labReloadNote: '实验性渲染开关需重新加载窗口后生效。',
    labSaved: '已保存，重新加载窗口后生效。',
    labUnsaved: '存储不可用，无法持久化该实验室开关。',
    hostFlagsHeading: (n: number) => `宿主环境可选渲染开关（共 ${n} 项）`,
    hostFlagsHelp: '只读展示宿主环境拥有的实验性可选渲染开关（仅在受信任宿主环境中显式开启时生效，默认全部关闭）。',
    filterFlagsAria: '筛选实验性渲染开关',
    filterFlagsPlaceholder: '筛选开关名称…',
    flagEnabledHost: '已启用（宿主环境）',
    flagEnabledLocal: '已启用（本地设置）',
    flagOffDefault: '默认关闭',
  },
} as const
function sketchSettingsCopy(locale: string) {
  return locale === 'en' ? SKETCH_SETTINGS_COPY.en : SKETCH_SETTINGS_COPY['zh-CN']
}

export { requestSettingsSection, subscribeSettingsSection, type SettingsSection }
const commonSections: { id: SettingsSection; label: InterfaceMessageKey }[] = [
  { id: 'input', label: 'inputTab' }, { id: 'canvas', label: 'canvasTab' }, { id: 'accessibility', label: 'accessibilityTab' }, { id: 'exports', label: 'exportsTab' }, { id: 'saving', label: 'savingTab' }, { id: 'agent', label: 'agentTab' }, { id: 'diagnostics', label: 'diagnosticsTab' },
]
const SKETCH_ADVANCED_SECTIONS: readonly { id: SettingsSection; label: InterfaceMessageKey }[] = [
  { id: 'labs', label: 'labsTab' },
  { id: 'accessibility', label: 'accessibilityTab' },
  { id: 'saving', label: 'savingTab' },
  { id: 'agent', label: 'agentTab' },
  { id: 'diagnostics', label: 'diagnosticsTab' },
]
const SKETCH_ADVANCED_IDS = new Set<SettingsSection>(SKETCH_ADVANCED_SECTIONS.map(item => item.id))
const SKETCH_PRIMARY_TAB_ICONS: Readonly<Record<'input' | 'canvas' | 'layers' | 'libraries' | 'data' | 'plugins' | 'exports', typeof SlidersHorizontal>> = {
  input: SlidersHorizontal,
  canvas: LayoutGrid,
  layers: Layers,
  libraries: Library,
  data: Database,
  plugins: Puzzle,
  exports: Sliders,
}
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
    sketchAnimateZoom, sketchZoomSelection, sketchZoomBack, sketchInvertScroll, sketchGuideColor,
    sketchMeasureColor, sketchPrototypeColor, sketchNewDocumentColorProfile, sketchUseCommandBarReplace } = useInterfacePreferences()
  const en = locale === 'en'
  const sketchCopy = sketchSettingsCopy(locale)
  const sketchPrimaryTabs: readonly { id: keyof typeof SKETCH_PRIMARY_TAB_ICONS; title: string }[] = [
    { id: 'input', title: sketchCopy.tabGeneral },
    { id: 'canvas', title: sketchCopy.tabCanvas },
    { id: 'layers', title: sketchCopy.tabLayers },
    { id: 'libraries', title: sketchCopy.tabLibraries },
    { id: 'data', title: sketchCopy.tabData },
    { id: 'plugins', title: sketchCopy.tabPlugins },
    { id: 'exports', title: sketchCopy.tabPresets },
  ]
  const sections: { id: SettingsSection; label: InterfaceMessageKey }[] = uiMode === 'sketch'
    ? [
        ...sketchPrimaryTabs.map(item => ({ id: item.id as SettingsSection, label: 'inputTab' as InterfaceMessageKey })),
        ...SKETCH_ADVANCED_SECTIONS,
      ]
    : [...commonSections]
  const [tab, setSection] = useState<SettingsSection>(initialSection ?? 'input')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const section = sections.some(item => item.id === tab) ? tab : sections[0].id
  const isSketchAdvancedSection = uiMode === 'sketch' && SKETCH_ADVANCED_IDS.has(section)
  const showSketchAdvancedDrawer = uiMode === 'sketch' && (advancedOpen || isSketchAdvancedSection)
  const state = useEditorPanelSlice(editor, panel => ({
    doc: uiMode === 'sketch' && section === 'data' ? panel.doc : null,
    scrollWheelZoom: panel.scrollWheelZoom,
    snap: panel.snap,
    snapPixels: panel.snapPixels,
    pixelGrid: panel.pixelGrid,
    rulers: panel.rulers,
    checkerboard: panel.checkerboard,
    grid: panel.grid,
  }), undefined, [uiMode, section])
  const persistence = useSettingsPersistence()
  const layerPreferences = useSketchLayerPreferences()
  const memoryTier = useRenderMemoryTier()
  const savingPreferences = useSavingPreferences()
  const savingPersistence = useSavingPersistence()
  const memoryPersistence = useSyncExternalStore(pageMemoryPreference.subscribe, pageMemoryPreference.getPersistenceSnapshot)
  const interfacePersistence = useSyncExternalStore(interfacePreference.subscribe, interfacePreference.getPersistenceSnapshot)
  const sketchPersistence = useSyncExternalStore(sketchLayerPreference.subscribe, sketchLayerPreference.getPersistenceSnapshot)
  const nudgePersistence = useSyncExternalStore(nudgePreference.subscribe, nudgePreference.getPersistenceSnapshot)
  useSyncExternalStore(subscribeSketchDataRegistry, sketchDataRegistrySnapshot, sketchDataRegistrySnapshot)
  const dataFileInput = useRef<HTMLInputElement>(null)
  const dataFolderInput = useRef<HTMLInputElement>(null)
  const dataImagesInput = useRef<HTMLInputElement>(null)
  const dataDirInput = useRef<HTMLInputElement>(null)
  const [dataStatus, setDataStatus] = useState('')
  const [dataError, setDataError] = useState('')
  const [dataDragOver, setDataDragOver] = useState(false)
  const [dataPlugins, setDataPlugins] = useState<{ id: string; name: string }[]>([])
  const [labsQuery, setLabsQuery] = useState('')
  const [labToggles, setLabToggles] = useState<Record<LocalLabStorageKey, boolean>>(() => ({
    'forma.render.hdr': readLocalLabFlag('forma.render.hdr'),
    'forma.render.mips': readLocalLabFlag('forma.render.mips'),
    'forma.render.atlas': readLocalLabFlag('forma.render.atlas'),
  }))
  const [labStatus, setLabStatus] = useState('')
  useEffect(() => {
    const dirEl = dataDirInput.current
    if (dirEl) {
      dirEl.setAttribute('webkitdirectory', '')
      dirEl.setAttribute('directory', '')
    }
  }, [uiMode])
  const id = useId(), dialog = useRef<HTMLElement>(null), backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null), close = useRef(onClose), closing = useRef(false)
  const restoreTarget = useRef(returnFocus)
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
  const savingGuard = useRef<(() => boolean) | null>(null)
  const registerSavingGuard = useCallback((guard: (() => boolean) | null) => { savingGuard.current = guard }, [])
  close.current = onClose
  useEffect(() => {
    if (uiMode !== 'sketch') return
    const bridge = desktopBridge()?.plugins
    const list = bridge?.list
    if (!bridge || !list) { setDataPlugins([]); return }
    let alive = true
    const load = () => {
      void list().then(result => {
        if (!alive) return
        if (result.status !== 'ok' || result.safeMode === true) { setDataPlugins([]); return }
        setDataPlugins(
          acceptedDeclaredPluginsForHost(result.plugins, 'figma')
            .filter(plugin => !plugin.disabled && pluginMatchesLayout(plugin, 'sketch'))
            .map(plugin => ({ id: plugin.id, name: plugin.name })),
        )
      }).catch(() => { if (alive) setDataPlugins([]) })
    }
    load()
    const off = bridge.onChanged?.(load)
    return () => { alive = false; off?.() }
  }, [uiMode])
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
    if (savingGuard.current && !savingGuard.current()) {
      setSection('saving')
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
    const savingSaved = savingPreference.reset()
    const memorySaved = pageMemoryPreference.reset()
    const petSaved = desktopPet.configure('off')
    // Reset presentation defaults in one atomic update; the active layout and
    // language are not settings defaults to flip through transient states.
    const interfaceSaved = interfacePreference.reset({ uiMode: activeUiMode, locale: activeLocale })
    const sketchLayerSaved = sketchLayerPreference.reset()
    const sketchGridSaved = resetSketchGridDefaults()
    const guidesLockedSaved = guidesLockedPreference.reset()
    const previewSaved = resetSketchPreviewPreferences()
    const dataResetSaved = resetSketchDataDisabled()
    resetSketchDataRevealTokens()
    const labResetSaved = resetLocalLabFlags()
    setLabToggles({ 'forma.render.hdr': false, 'forma.render.mips': false, 'forma.render.atlas': false })
    setLabStatus('')
    const canvasSaved = settingsPreference.reset()
    const keyboardSaved = shortcutPreference.reset()
    const nudgeSaved = nudgePreference.reset()
    rulerUnitPreference.reset()
    devUnitPreference.reset()
    const presetsSaved = exportPresetsPreference.reset()
    const wheelSaved = setWheel(false)
    setKeyboardReset(value => value + 1)
    setMessage(savingSaved && memorySaved && petSaved && interfaceSaved && sketchLayerSaved && sketchGridSaved && guidesLockedSaved && previewSaved && dataResetSaved && labResetSaved && canvasSaved && keyboardSaved && nudgeSaved && presetsSaved && wheelSaved ? 'defaultsRestored' : 'defaultsTemporary')
  }

  const revealFileToken = (file: File | undefined) => {
    const token = (file as (File & { revealToken?: unknown }) | undefined)?.revealToken
    return typeof token === 'string' && /^[0-9a-f-]{36}$/.test(token) ? token : undefined
  }
  const rememberTokensForData = (datasets: readonly { id: string; name: string }[], files: readonly File[]) => {
    for (const dataset of datasets) {
      const match = files.find(file => {
        const stem = file.name.replace(/\.(?:json|txt)$/i, '').trim().toLocaleLowerCase()
        return stem === dataset.name.toLocaleLowerCase() || file.name.toLocaleLowerCase() === dataset.name.toLocaleLowerCase()
      })
      const token = revealFileToken(match)
      if (token) rememberSketchDatasetRevealToken(dataset.id, token)
    }
  }
  const handleDataFiles = async (files: File[], options: { images?: boolean; dataFolder?: boolean } = {}) => {
    if (!files.length) return
    setDataError(''); setDataStatus('')
    try {
      if (options.images || options.dataFolder) {
        const rel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath
        const folder = rel && rel.includes('/') ? rel.split('/')[0] : options.dataFolder ? sketchCopy.imageFolder : sketchCopy.localImages
        const dataset = await mountLocalImageFiles(folder, files)
        const res = registerGlobalSketchDataset(dataset)
        const token = revealFileToken(files.find(file => /^image\//i.test(file.type) || /\.(?:png|jpe?g|webp|gif|tiff?)$/i.test(file.name)))
        if (token) rememberSketchDatasetRevealToken(dataset.id, token)
        setDataStatus(options.dataFolder
          ? (res.saved ? sketchCopy.addedFolder(dataset.name) : sketchCopy.addedSessionImages)
          : (res.saved ? sketchCopy.addedImages(dataset.items.length) : sketchCopy.addedSessionImages))
        return
      }
      const datasets = await mountLocalDataFiles(files)
      const res = registerGlobalSketchDatasets(datasets)
      rememberTokensForData(res.datasets, files)
      setDataStatus(res.saved ? sketchCopy.addedGlobalData : sketchCopy.addedSessionData)
    } catch (err) {
      setDataError(err instanceof Error ? err.message : String(err))
    }
  }
  const handleDataDrop = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault(); event.stopPropagation()
    setDataDragOver(false)
    const dropped = [...(event.dataTransfer?.files ?? [])]
    if (!dropped.length) return
    const imageOnly = dropped.every(file => /^image\//i.test(file.type) || /\.(?:png|jpe?g|webp|gif|tiff?)$/i.test(file.name))
    void handleDataFiles(dropped, { images: imageOnly })
  }
  const revealDataSet = async (datasetId: string) => {
    setDataError(''); setDataStatus('')
    const token = sketchDatasetRevealToken(datasetId)
    const reveal = desktopBridge()?.revealPickedFile
    if (!token || !reveal) {
      setDataError(en ? 'The original file location is unavailable.' : '原始文件位置不可用，无法在访达中显示。')
      return
    }
    try {
      const result = await reveal(token)
      if (result.status === 'error' || result.status === 'conflict') setDataError(result.message)
    } catch (err) {
      setDataError(err instanceof Error ? err.message : String(err))
    }
  }
  return createPortal(<div ref={backdrop} className="settings-backdrop"
    onPointerDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) dismiss() }}
    onPointerUp={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <section ref={dialog} className="settings-dialog" data-ui-mode={uiMode} role="dialog" aria-modal="true" aria-busy={busy || undefined} aria-labelledby={`${id}-title`} aria-describedby={`${id}-scope`} tabIndex={-1}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === 'Escape' && isPlainKey(event)) {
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
        <div><h2 id={`${id}-title`}>{text.settingsTitle}</h2><p id={`${id}-scope`}>{section === 'labs' ? sketchCopy.labsScope : text.settingsScope}</p></div>
        <button ref={closeButton} type="button" aria-label={text.closeSettings} disabled={busy} onClick={dismiss}>×</button>
      </header>
      <div className="settings-layout">
        {uiMode === 'sketch' ? (
          <div className="settings-sketch-nav">
            <div className="settings-sketch-toolbar">
              <div className="settings-tabs" role="tablist" aria-label={text.settingsCategories}>
                {sketchPrimaryTabs.map(({ id: value, title }, index) => {
                  const Icon = SKETCH_PRIMARY_TAB_ICONS[value]
                  const selected = section === value
                  return (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      id={`${id}-tab-${value}`}
                      aria-controls={`${id}-panel-${value}`}
                      aria-selected={selected}
                      tabIndex={selected || (isSketchAdvancedSection && index === 0) ? 0 : -1}
                      onClick={() => {
                        setSection(value)
                        setAdvancedOpen(false)
                      }}
                      onKeyDown={event => {
                        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
                        event.preventDefault()
                        const next = event.key === 'Home' ? 0 : event.key === 'End' ? sketchPrimaryTabs.length - 1
                          : (index + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + sketchPrimaryTabs.length) % sketchPrimaryTabs.length
                        setSection(sketchPrimaryTabs[next].id)
                        setAdvancedOpen(false)
                        document.getElementById(`${id}-tab-${sketchPrimaryTabs[next].id}`)?.focus()
                      }}
                    >
                      <Icon size={18} aria-hidden="true" />
                      <span>{title}</span>
                    </button>
                  )
                })}
              </div>
              <button
                type="button"
                className="settings-sketch-advanced-toggle"
                data-testid="sketch-settings-advanced-toggle"
                aria-expanded={showSketchAdvancedDrawer}
                data-active={isSketchAdvancedSection || undefined}
                onClick={() => setAdvancedOpen(value => !value)}
              >
                <Wrench size={14} aria-hidden="true" />
                <span>{sketchCopy.advancedButton}</span>
                <ChevronDown size={12} aria-hidden="true" />
              </button>
            </div>
            {showSketchAdvancedDrawer && (
              <div
                className="settings-sketch-advanced-drawer"
                data-testid="sketch-settings-advanced-drawer"
                role="group"
                aria-label={sketchCopy.advancedDrawerLabel}
              >
                {SKETCH_ADVANCED_SECTIONS.map(({ id: value, label }) => (
                  <button
                    key={value}
                    type="button"
                    id={`${id}-tab-${value}`}
                    data-sketch-advanced-section={value}
                    aria-pressed={section === value}
                    onClick={() => {
                      setSection(value)
                      setAdvancedOpen(true)
                    }}
                  >
                    {text[label]}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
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
        )}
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
            <div className="settings-card">
              <h3>{en ? 'Auto Save' : '自动保存'}</h3>
              <label className="settings-toggle">
                <input type="checkbox" data-testid="auto-save-toggle" checked={savingPreferences.autoSave}
                  onChange={event => { setMessage(''); savingPreference.set({ autoSave: event.target.checked }) }} />
                <span>{en ? 'Auto Save' : '自动保存'}</span>
              </label>
              <p className="settings-help">{en
                ? 'Off: edits stay unsaved until you choose Save. Duplicate becomes Save As, and background autosave stops.'
                : '关闭后，修改需手动保存；复制文档将切换为另存为，后台自动保存也会暂停。'}</p>
            </div>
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
            {uiMode === 'sketch' && <SketchGeneralSettings locale={locale} />}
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
              {uiMode === 'figma' && <FigmaNavigationPreferences onChanged={() => setMessage('')} />}
            </div>
            {uiMode === 'figma' && <FigmaEditingPreferencesCard onChanged={() => setMessage('')} />}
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
            <div className="settings-card" data-testid="sketch-component-replace-card">
              <h3>{en ? 'Replacing Components' : '替换组件'}</h3>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-use-command-bar-replace"
                checked={sketchUseCommandBarReplace}
                onChange={event => interfacePreference.set({ sketchUseCommandBarReplace: event.currentTarget.checked })} />
                <span>{en ? 'Always use the Command Bar to replace components' : '默认使用命令栏替换组件'}</span></label>
              <p className="settings-help">{en
                ? 'Open component replacement in the Command Bar instead of the Inspector search popup.'
                : '替换组件时使用命令栏搜索，而非检查器内的搜索弹窗。'}</p>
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
            <div className="settings-card" data-testid="sketch-style-defaults-card">
              <h3>{en ? 'New Text Styles' : '新建文字样式'}</h3>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-new-text-style-include-color"
                checked={layerPreferences.newTextStyleIncludeColor}
                onChange={event => { setMessage(''); sketchLayerPreference.set({ newTextStyleIncludeColor: event.target.checked }) }} />
                <span>{en ? 'Include color' : '包含颜色'}</span></label>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-new-text-style-include-alignment"
                checked={layerPreferences.newTextStyleIncludeAlignment}
                onChange={event => { setMessage(''); sketchLayerPreference.set({ newTextStyleIncludeAlignment: event.target.checked }) }} />
                <span>{en ? 'Include alignment' : '包含对齐'}</span></label>
              <p className="settings-help">{en
                ? 'New text styles exclude color and alignment by default, matching Sketch. Turn these on to include them when creating a style.'
                : '新建文字样式默认不包含颜色与对齐（与 Sketch 一致）。开启后，新建样式会包含对应选项。'}</p>
            </div>
            <div className="settings-card" data-testid="sketch-layer-style-defaults-card">
              <h3>{en ? 'New Layer Styles' : '新建图层样式'}</h3>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-new-layer-style-include-corners"
                checked={layerPreferences.newLayerStyleIncludeCorners}
                onChange={event => { setMessage(''); sketchLayerPreference.set({ newLayerStyleIncludeCorners: event.target.checked }) }} />
                <span>{en ? 'Include corners' : '包含圆角'}</span></label>
              <p className="settings-help">{en
                ? 'Include corner radius values when creating a layer style.'
                : '创建图层样式时包含圆角半径值。'}</p>
            </div>
            <div className="settings-card" data-testid="sketch-import-defaults-card">
              <h3>{en ? 'Importing' : '导入'}</h3>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-import-image-scale-to-fit"
                checked={layerPreferences.importImageScaleToFit}
                onChange={event => { setMessage(''); sketchLayerPreference.set({ importImageScaleToFit: event.target.checked }) }} />
                <span>{en ? 'Scale images down to fit inside frames' : '缩小图像以适应画框'}</span></label>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-import-pdf-as-vector"
                checked={layerPreferences.importPdfAsVector}
                onChange={event => { setMessage(''); sketchLayerPreference.set({ importPdfAsVector: event.target.checked }) }} />
                <span>{en ? 'Import PDFs as vector paths' : '将 PDF 导入为矢量路径'}</span></label>
            </div>
            <div className="settings-card" data-testid="sketch-drawing-defaults-card">
              <h3>{en ? 'Drawing Layers' : '绘制图层'}</h3>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-lock-proportions-shift"
                checked={layerPreferences.lockProportionsWithShift}
                onChange={event => { setMessage(''); sketchLayerPreference.set({ lockProportionsWithShift: event.target.checked }) }} />
                <span>{en ? 'Hold ⇧ to lock proportions of new layers' : '按住 ⇧ 锁定新图层的比例'}</span></label>
              <p className="settings-help">{en
                ? 'When off, drawing shapes while holding Shift follows the pointer freely.'
                : '关闭后，按住 Shift 绘制形状将不再锁定宽高比例。'}</p>
            </div>
            <div className="settings-card" data-testid="sketch-editing-shapes-card">
              <h3>{en ? 'Editing Shapes' : '编辑形状'}</h3>
              <label className="settings-toggle"><input type="checkbox" data-testid="sketch-close-path-on-endpoints"
                checked={layerPreferences.closePathOnEndpoints}
                onChange={event => { setMessage(''); sketchLayerPreference.set({ closePathOnEndpoints: event.target.checked }) }} />
                <span>{en ? 'Clicking the first or last endpoint closes an open path' : '点击首尾端点闭合开放路径'}</span></label>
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
            {uiMode === 'figma' && <FigmaCanvasPreferencesCard onChanged={() => setMessage('')} />}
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
                    interfacePreference.set({ sketchGuideColor: value.trim().toLowerCase() })
                  }} />
              </div>
              <div className="settings-select-row" data-testid="sketch-measure-color">
                <span id={`${id}-measure-color-label`}>{text.sketchMeasureColor}</span>
                <ColorInput value={sketchMeasureColor} label={text.sketchMeasureColor} editableHex
                  onChange={value => {
                    if (!validSketchGuideColor(value)) return
                    setMessage('')
                    interfacePreference.set({ sketchMeasureColor: value.trim().toLowerCase() })
                  }} />
              </div>
              <div className="settings-select-row" data-testid="sketch-prototype-color">
                <span id={`${id}-prototype-color-label`}>{text.sketchPrototypeColor}</span>
                <ColorInput value={sketchPrototypeColor} label={text.sketchPrototypeColor} editableHex
                  onChange={value => {
                    if (!validSketchGuideColor(value)) return
                    setMessage('')
                    interfacePreference.set({ sketchPrototypeColor: value.trim().toLowerCase() })
                  }} />
              </div>
              <p id={`${id}-guide-color-help`} className="settings-help">{text.sketchGuideColorHelp}</p>
              <div className="settings-select-row" data-testid="sketch-new-doc-color-profile-row">
                <label htmlFor={`${id}-new-doc-color-profile`}>{text.sketchNewDocumentColorProfile}</label>
                <AppSelect<SketchNewDocumentColorProfile>
                  id={`${id}-new-doc-color-profile`}
                  value={sketchNewDocumentColorProfile}
                  ariaLabel={text.sketchNewDocumentColorProfile}
                  triggerTestId="sketch-new-doc-color-profile"
                  menuTestId="sketch-new-doc-color-profile-menu"
                  options={[
                    { value: 'unmanaged', label: sketchCopy.unmanagedSrgb },
                    { value: 'srgb', label: 'sRGB IEC61966-2.1' },
                    { value: 'display-p3', label: 'Display P3' },
                  ]}
                  onChange={next => {
                    setMessage('')
                    interfacePreference.set({ sketchNewDocumentColorProfile: next })
                  }}
                />
              </div>
              <p className="settings-help">{text.sketchNewDocumentColorProfileHelp}</p>
            </div>}
          </section>
          {uiMode === 'sketch' && <section role="tabpanel" id={`${id}-panel-data`} aria-labelledby={`${id}-tab-data`} hidden={section !== 'data'} data-testid="sketch-data-settings-panel"
            data-drop-active={dataDragOver || undefined}
            onDragOver={event => {
              if (!(Array.from(event.dataTransfer?.types ?? []).includes('Files') || (event.dataTransfer?.files?.length ?? 0) > 0)) return
              event.preventDefault(); event.stopPropagation(); setDataDragOver(true)
            }}
            onDragLeave={event => { if (event.currentTarget === event.target) setDataDragOver(false) }}
            onDrop={handleDataDrop}>
            <div className="settings-card">
              <h3>{text.dataTab}</h3>
              <p className="settings-help">{text.dataSettingsHelp}</p>
              <p className="settings-help" data-testid="sketch-data-drop-hint">{en ? 'Drag and drop TXT, JSON, or image files here to import them as data sources.' : '可将 TXT、JSON 或图片文件拖放到此处以导入为数据源。'}</p>
              <div className="settings-btn-row" data-testid="sketch-data-settings-actions">
                <HostFileInput
                  ref={dataFileInput}
                  data-testid="sketch-data-settings-file-input"
                  accept=".json,.txt,image/png,image/jpeg,image/webp,image/gif,image/tiff"
                  multiple
                  hidden
                  onFiles={files => handleDataFiles(files)}
                />
                <HostFileInput
                  ref={dataFolderInput}
                  data-testid="sketch-data-settings-folder-input"
                  accept=".json,.txt,image/png,image/jpeg,image/webp,image/gif,image/tiff"
                  multiple
                  directory
                  hidden
                  onFiles={files => handleDataFiles(files)}
                />
                <HostFileInput
                  ref={dataImagesInput}
                  data-testid="sketch-data-settings-images-input"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/tiff"
                  multiple
                  hidden
                  onFiles={files => handleDataFiles(files, { images: true })}
                />
                <HostFileInput
                  ref={dataDirInput}
                  data-testid="sketch-data-settings-dir-input"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/tiff"
                  multiple
                  directory
                  hidden
                  onFiles={files => handleDataFiles(files, { dataFolder: true })}
                />
                <button type="button" className="primary" data-testid="sketch-data-add-text" onClick={() => dataFileInput.current?.click()}>
                  {sketchCopy.addTextJson}
                </button>
                <button type="button" data-testid="sketch-data-add-data-folder" onClick={() => dataFolderInput.current?.click()}>
                  {sketchCopy.addDataFolder}
                </button>
                <button type="button" data-testid="sketch-data-add-images" onClick={() => dataImagesInput.current?.click()}>
                  {sketchCopy.addImages}
                </button>
                <button type="button" data-testid="sketch-data-add-folder" onClick={() => dataDirInput.current?.click()}>
                  {sketchCopy.addFolder}
                </button>
              </div>
              {dataError && <p role="alert" className="settings-help">{dataError}</p>}
              {dataStatus && !dataError && <p role="status" className="settings-help">{dataStatus}</p>}
              <ul className="sketch-data-settings-list">
                {state.doc && listSketchDatasets(state.doc, locale, { includeDisabled: true }).map(dataset => {
                  const enabled = isSketchDatasetEnabled(dataset.id)
                  const inDocument = Object.hasOwn(state.doc?.designSystem?.sketchDatasets ?? {}, dataset.id)
                  const removeDisabled = inDocument && editor.readOnly
                  return <li key={dataset.id} data-dataset-id={dataset.id} className="sketch-data-settings-row">
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        checked={enabled}
                        aria-label={`${sketchCopy.enable} ${dataset.name}`}
                        onChange={event => {
                          setDataError('')
                          const saved = setSketchDatasetEnabled(dataset.id, event.currentTarget.checked)
                          if (!saved) setMessage('defaultsTemporary')
                        }}
                      />
                      <span>
                        <strong>{dataset.name}</strong>{' · '}
                        {sketchDatasetCountLabel(dataset.kind, dataset.kind === 'json' ? (dataset.records?.length ?? 0) : dataset.items.length, locale)}
                        {` · ${sketchDatasetOriginLabel(dataset.builtin, locale)}`}
                      </span>
                    </label>
                    {!dataset.builtin && (
                      <>
                        <button
                          type="button"
                          data-testid={`sketch-data-reveal-${dataset.id}`}
                          onClick={() => void revealDataSet(dataset.id)}
                        >
                          {en ? 'Show in Finder' : '在访达中显示'}
                        </button>
                        <button
                          type="button"
                          data-testid={`sketch-data-remove-${dataset.id}`}
                          aria-label={`${sketchCopy.remove} ${dataset.name}`}
                          disabled={removeDisabled}
                          onClick={() => {
                            setDataError('')
                            setDataStatus('')
                            if (inDocument && editor.readOnly) {
                              setDataError(editor.readOnlyMessage
                                ? translateProfessional(editor.readOnlyMessage, locale)
                                : sketchCopy.readOnlyDatasetRemove)
                              return
                            }
                            try {
                              removeSketchDataset(editor, dataset.id)
                              forgetSketchDatasetRevealToken(dataset.id)
                              setDataStatus(sketchCopy.removedDataset(dataset.name))
                            } catch (cause) {
                              const raw = cause instanceof Error ? cause.message : String(cause)
                              setDataError(translateProfessional(raw, locale) || sketchCopy.readOnlyDatasetRemove)
                            }
                          }}
                        >
                          {sketchCopy.remove}
                        </button>
                      </>
                    )}
                  </li>
                })}
              </ul>
            </div>
            <div className="settings-card" data-testid="sketch-data-plugins">
              <h3>{en ? 'Data Plugins' : '数据插件'}</h3>
              {dataPlugins.length
                ? <ul className="sketch-data-settings-list">{dataPlugins.map(plugin => <li key={plugin.id} className="sketch-data-settings-row" data-testid={`sketch-data-plugin-${plugin.id}`}>{plugin.name}</li>)}</ul>
                : <p className="settings-help">{en ? 'No local data plugins installed.' : '尚未安装本地数据插件。'}</p>}
            </div>
          </section>}
          {uiMode === 'sketch' && <section role="tabpanel" id={`${id}-panel-plugins`} aria-labelledby={`${id}-tab-plugins`} hidden={section !== 'plugins'} data-testid="plugins-settings-panel">
            {section === 'plugins' && <PluginsSettingsPanel editor={editor} />}
          </section>}
          {uiMode === 'sketch' && <section role="tabpanel" id={`${id}-panel-labs`} aria-labelledby={`${id}-tab-labs`} hidden={section !== 'labs'} data-testid="sketch-labs-settings-panel">
            {(() => {
              const hostRenderPolicy = desktopBridge()?.renderPolicy
              const hostHdr = hostHdrDisplay(hostRenderPolicy)
              const hostMips = hostRenderLaunchBit(hostRenderPolicy, 'imageMips')
              const hostAtlas = hostRenderLaunchBit(hostRenderPolicy, 'imageAtlas')
              const buildHdrValue = buildRenderFlagValue('VITE_DESIGN_HDR')
              const buildHdr = buildHdrValue === '1'
              const buildMipsValue = buildRenderFlagValue('VITE_DESIGN_MIPS')
              const buildMips = buildMipsValue === '1' || buildMipsValue === '0'
              const buildAtlasValue = buildRenderFlagValue('VITE_DESIGN_IMAGE_ATLAS')
              const buildAtlas = buildAtlasValue === '1' || buildAtlasValue === '0'
              const rustKernelFlags = hostRenderPolicy?.rustKernelFlags
                ?? (hostRenderPolicy as { hostRenderFlags?: unknown } | undefined)?.hostRenderFlags
              const rustFlagEnabled = (name: string) => Array.isArray(rustKernelFlags)
                ? rustKernelFlags.includes(name)
                : !!rustKernelFlags && typeof rustKernelFlags === 'object' &&
                  (rustKernelFlags as Record<string, unknown>)[name] === true
              const labEffectiveHdr = hostHdr !== undefined ? hostHdr : (buildHdr || labToggles['forma.render.hdr'])
              const labEffectiveMips = hostMips !== undefined ? hostMips : buildMips ? buildMipsValue === '1' : labToggles['forma.render.mips']
              const labEffectiveAtlas = hostAtlas !== undefined ? hostAtlas : buildAtlas ? buildAtlasValue === '1' : labToggles['forma.render.atlas']
              const localLabItems: {
                key: LocalLabStorageKey
                testId: string
                title: string
                help: string
                locked: boolean
                effective: boolean
                sourceNote: string
              }[] = [
                {
                  key: 'forma.render.hdr',
                  testId: 'sketch-lab-hdr',
                  title: sketchCopy.hdrTitle,
                  help: sketchCopy.hdrHelp,
                  locked: hostHdr !== undefined || buildHdr,
                  effective: labEffectiveHdr,
                  sourceNote: hostHdr !== undefined ? sketchCopy.hdrLockedHost : buildHdr ? sketchCopy.hdrLockedBuild : '',
                },
                {
                  key: 'forma.render.mips',
                  testId: 'sketch-lab-mips',
                  title: sketchCopy.mipsTitle,
                  help: sketchCopy.mipsHelp,
                  locked: hostMips !== undefined || buildMips,
                  effective: labEffectiveMips,
                  sourceNote: hostMips !== undefined ? sketchCopy.mipsLockedHost : buildMips ? sketchCopy.mipsLockedBuild : '',
                },
                {
                  key: 'forma.render.atlas',
                  testId: 'sketch-lab-atlas',
                  title: sketchCopy.atlasTitle,
                  help: sketchCopy.atlasHelp,
                  locked: hostAtlas !== undefined || buildAtlas,
                  effective: labEffectiveAtlas,
                  sourceNote: hostAtlas !== undefined ? sketchCopy.atlasLockedHost : buildAtlas ? sketchCopy.atlasLockedBuild : '',
                },
              ]
              const term = labsQuery.trim().toLowerCase()
              const optInFlags = EXPERIMENTAL_OPT_IN_FLAGS.filter(flag => !term || flag.toLowerCase().includes(term))
              const rustFlags = RUST_KERNEL_OPT_IN_FLAGS.filter(flag => !term || flag.toLowerCase().includes(term))
              return <>
                <div className="settings-card">
                  <h3>{sketchCopy.labsHeading}</h3>
                  <p className="settings-help">{sketchCopy.labsHelp}</p>
                  {localLabItems.map(item => (
                    <div className="settings-control" key={item.key}>
                      <label className="settings-toggle">
                        <input
                          type="checkbox"
                          data-testid={item.testId}
                          checked={item.effective}
                          disabled={item.locked}
                          onChange={event => {
                            const next = event.currentTarget.checked
                            const saved = writeLocalLabFlag(item.key, next)
                            setMessage('')
                            setLabToggles(prev => ({ ...prev, [item.key]: next }))
                            setLabStatus(saved ? sketchCopy.labSaved : sketchCopy.labUnsaved)
                          }}
                        />
                        <span>{item.title}</span>
                      </label>
                      <p className="settings-help">{item.help}{item.sourceNote ? ` (${item.sourceNote})` : ''}</p>
                    </div>
                  ))}
                  {labStatus && <p role="status" className="settings-help">{labStatus}</p>}
                </div>
                <div className="settings-card">
                  <h3>{sketchCopy.hostFlagsHeading(EXPERIMENTAL_OPT_IN_FLAGS.length + RUST_KERNEL_OPT_IN_FLAGS.length)}</h3>
                  <p className="settings-help">{sketchCopy.hostFlagsHelp}</p>
                  <input
                    type="search"
                    className="sketch-labs-filter"
                    data-testid="sketch-labs-flag-search"
                    aria-label={sketchCopy.filterFlagsAria}
                    placeholder={sketchCopy.filterFlagsPlaceholder}
                    value={labsQuery}
                    onChange={event => setLabsQuery(event.currentTarget.value)}
                  />
                  <ul className="sketch-labs-flag-list" data-testid="sketch-labs-flag-list">
                    {optInFlags.map(flag => {
                      const buildActive = isOptInFlagEnabled({ [flag]: buildRenderFlagValue(flag) }, flag)
                      const flagName: string = flag
                      const active = flagName === 'VITE_DESIGN_HDR' ? labEffectiveHdr
                        : flagName === 'VITE_DESIGN_MIPS' ? labEffectiveMips
                          : flagName === 'VITE_DESIGN_IMAGE_ATLAS' ? labEffectiveAtlas : buildActive
                      const localOnly = (flagName === 'VITE_DESIGN_HDR' && hostHdr === undefined && !buildHdr) ||
                        (flagName === 'VITE_DESIGN_MIPS' && hostMips === undefined && !buildMips) ||
                        (flagName === 'VITE_DESIGN_IMAGE_ATLAS' && hostAtlas === undefined && !buildAtlas)
                      const label = active
                        ? localOnly ? sketchCopy.flagEnabledLocal : sketchCopy.flagEnabledHost
                        : sketchCopy.flagOffDefault
                      return <li key={flag} data-flag={flag} data-enabled={active ? 'true' : 'false'}>
                        <code>{flag}</code>
                        <span className="dialog-badge">{label}</span>
                      </li>
                    })}
                    {rustFlags.map(flag => {
                      const active = rustFlagEnabled(flag)
                      return <li key={flag} data-flag={flag} data-enabled={active ? 'true' : 'false'}>
                        <code>{flag}</code>
                        <span className="dialog-badge">{active ? sketchCopy.flagEnabledHost : sketchCopy.flagOffDefault}</span>
                      </li>
                    })}
                  </ul>
                </div>
              </>
            })()}
          </section>}
          <section role="tabpanel" id={`${id}-panel-exports`} aria-labelledby={`${id}-tab-exports`} hidden={section !== 'exports'}>
            <div className="settings-card">
              <ExportPresetsManager />
              {uiMode === 'sketch' && <FramePresetsManager />}
            </div>
          </section>
          <section role="tabpanel" id={`${id}-panel-saving`} aria-labelledby={`${id}-tab-saving`} hidden={section !== 'saving'}>
            {workspaceControls}
            <SavingPreferencesSettings onRegisterGuard={registerSavingGuard} onEdit={() => setMessage('')} />
            <div className="settings-card">
              <h3>{text.savingMode}</h3>
              {desktop ? <p>{savingModeDescription(text.savingDesktop, savingPreferences.autosaveIdleMs, locale)}</p> : <p>{savingModeDescription(text.savingWeb, savingPreferences.autosaveIdleMs, locale)}</p>}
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
          {(() => {
            const base = message ? text[message] : ((persistence === 'session-only' || nudgePersistence === 'session-only' || savingPersistence === 'session-only' || memoryPersistence === 'session-only' || !interfacePersistence || sketchPersistence === 'session-only' || wheelTemporary) ? text.preferencesTemporary : section === 'labs' ? sketchCopy.labReloadNote : text.preferencesImmediate)
            return section === 'labs' && message ? `${base} ${sketchCopy.labReloadNote}` : base
          })()}
        </div>
        <div className="settings-actions"><button type="button" className="secondary" disabled={busy} onClick={restoreDefaults}>{text.restoreDefaults}</button><button type="button" className="primary" disabled={busy} onClick={dismiss}>{text.done}</button></div>
      </footer>
    </section>
  </div>, document.body)
}
