import { useCallback, useEffect, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { startOrResumeAgentSession, toggleAgentDock } from './design-ai/design-agent-dock'
import type { DesktopBridge, SketchLayerAction } from './desktop'
import type { WorkspaceSection } from './EditorChrome'
import type { Editor } from './engine'
import { sketchTemplateTargetGate } from './sketch-templates'
import type { InterfaceLocale, UiMode } from './interface-preference'
import { keyboardPlacementPoint } from './keyboard-placement'
import type { SourceWorkspace } from './LargeDocumentWorkspace'
import { modalOwnsKeyboard } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import type { SketchComponentCategory } from './SketchComponentsView'
import type { SketchInsertionAnchor } from './SketchInsertionDialog'
import type { SketchSymbolTarget } from './SketchSymbolDialog'
import { assetLink, unlinkAsset } from './sketch-library-links'
import { bindSketchSelectionReplacement, replacementSelection, type ReplaceSelection } from './sketch-replace-selection'
import { bindSketchSymbolDialog, sketchSymbolSelection } from './sketch-symbol'
import { bindTypographyInspector } from './sketch-typography'
import { variantMembers } from './sketch-variants'
import { requestSketchListOptionsDialog } from './sketch-list-options'
import { bindSketchWorkspaceActions } from './sketch-workspace-actions'
import { openTypefaceSelect } from './typeface-shortcut'
import { openSketchLibraryFilePicker } from './sketch-library-operations'
import { sketchAssetComponentId } from './sketch-variants'
import { requestSettingsSection } from './settings-section'
import { interfacePreference } from './interface-preference'
import { requestCommandSearch } from './command-search-session'

export type SketchTemplateTarget = {
  targetId: string
  documentId: string
  page: string
  generation: number
}

export type UseSketchWorkspaceActionsParams = {
  editor: Editor
  desktop: DesktopBridge | undefined
  locale: InterfaceLocale
  uiMode: UiMode
  ready: boolean
  switching: boolean
  showHome: boolean
  largeDocument: unknown
  source: SourceWorkspace | undefined
  desktopBusy: boolean
  desktopTransitioning: boolean
  editorBusy: boolean
  sketchComponentsVisible: boolean
  sketchComponentSearch: RefObject<HTMLInputElement | null>
  assetCommand: MutableRefObject<((command: string) => void) | null>
  setShowInspector: Dispatch<SetStateAction<boolean>>
  setUiMinimized: Dispatch<SetStateAction<boolean>>
  setSelectionReplacement: Dispatch<SetStateAction<ReplaceSelection | undefined>>
  setSketchSymbol: Dispatch<SetStateAction<SketchSymbolTarget | null>>
  setSketchTemplateTarget: Dispatch<SetStateAction<SketchTemplateTarget | null>>
  setShowNewFromTemplate: Dispatch<SetStateAction<boolean>>
  setSketchInsertion: Dispatch<SetStateAction<SketchInsertionAnchor | null>>
  setSketchComponents: Dispatch<SetStateAction<boolean>>
  setWorkspaceSection: Dispatch<SetStateAction<WorkspaceSection>>
  setShowLayers: Dispatch<SetStateAction<boolean>>
  setSketchCategory: Dispatch<SetStateAction<SketchComponentCategory>>
  sketchLayersAction?: MutableRefObject<((action: SketchLayerAction) => void) | undefined>
  requestSketchPreview?: (from?: string) => void
  openSketchDocumentSettings?: () => void
}

export function useSketchWorkspaceActions({
  editor,
  desktop,
  locale,
  uiMode,
  ready,
  switching,
  showHome,
  largeDocument,
  source,
  desktopBusy,
  desktopTransitioning,
  editorBusy,
  sketchComponentsVisible,
  sketchComponentSearch,
  assetCommand,
  setShowInspector,
  setUiMinimized,
  setSelectionReplacement,
  setSketchSymbol,
  setSketchTemplateTarget,
  setShowNewFromTemplate,
  setSketchInsertion,
  setSketchComponents,
  setWorkspaceSection,
  setShowLayers,
  setSketchCategory,
  sketchLayersAction,
  requestSketchPreview,
  openSketchDocumentSettings,
}: UseSketchWorkspaceActionsParams) {
  const canUseSketchSelectionCommand = useCallback(() =>
    uiMode === 'sketch' && ready && !switching && !showHome && !largeDocument && !source?.nativeCanvas &&
    !source?.openingPreview && !desktopBusy && !desktopTransitioning && !editor.state.busy &&
    !editor.interactionActive && !modalOwnsKeyboard(document.activeElement),
  [uiMode, ready, switching, showHome, largeDocument, source, desktopBusy, desktopTransitioning, editor])

  const openTypographyInspector = useCallback((command: 'text-change-typeface' | 'text-list-options') => {
    if (!canUseSketchSelectionCommand()) return false
    const ids = editor.topSelection()
    if (!ids.length || ids.some(id => editor.state.doc.nodes[id]?.kind !== 'text') ||
        ['comments', 'annotate'].includes(editor.state.tool) || !commitPendingEdits(editor)) return false
    flushSync(() => { setShowInspector(true); setUiMinimized(false) })
    if (command === 'text-change-typeface') {
      return openTypefaceSelect(document.querySelector<HTMLElement>('.properties-content [data-layer-typeface]'))
    }
    if (requestSketchListOptionsDialog(editor)) return true
    const list = document.querySelector<HTMLElement>('.properties-content [data-testid="data-layer-list-type"]')
    if (!list) return false
    for (let ancestor = list.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
    }
    list.scrollIntoView?.({ block: 'nearest' })
    list.focus({ preventScroll: true })
    return true
  }, [editor, canUseSketchSelectionCommand, setShowInspector, setUiMinimized])

  useEffect(() => bindTypographyInspector(editor, openTypographyInspector), [editor, openTypographyInspector])

  useEffect(() => bindSketchSelectionReplacement(editor, kind => {
    if (!canUseSketchSelectionCommand() || sketchComponentsVisible || !commitPendingEdits(editor)) return
    if (source) {
      editor.notify(locale === 'en' ? 'Open the complete document to replace a source layer.' : '请打开完整文档后替换源图层。')
      return
    }
    if (interfacePreference.getSnapshot().commandBarReplacesComponents) {
      requestCommandSearch(document.activeElement, 'components', kind)
      return
    }
    setSelectionReplacement(replacementSelection(editor, kind))
  }), [editor, canUseSketchSelectionCommand, sketchComponentsVisible, source, locale, setSelectionReplacement])

  useEffect(() => bindSketchSymbolDialog(editor, () => {
    if (!canUseSketchSelectionCommand() || sketchComponentsVisible || !commitPendingEdits(editor)) return false
    const ids = sketchSymbolSelection(editor)
    if (!ids.length) return false
    setSketchSymbol({ ids, documentId: editor.state.doc.id, page: editor.state.page, generation: editor.sessionGeneration })
    return true
  }), [editor, canUseSketchSelectionCommand, sketchComponentsVisible, setSketchSymbol])

  const replaceSketchTemplate = useCallback(() => {
    if (!canUseSketchSelectionCommand()) return false
    const canApply = () => sketchTemplateTargetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap()) === 'ready'
    if (!canApply() || !commitPendingEdits(editor) || !canApply()) return false
    setSketchTemplateTarget({
      targetId: editor.state.selection[0],
      documentId: editor.state.doc.id,
      page: editor.state.page,
      generation: editor.sessionGeneration,
    })
    return true
  }, [canUseSketchSelectionCommand, editor, setSketchTemplateTarget])

  const openSketchInsertion = useCallback((kind: SketchInsertionAnchor['kind']) => {
    if (!canUseSketchSelectionCommand() || !commitPendingEdits(editor)) return false
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
    if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return false
    setSketchInsertion({
      kind,
      documentId: editor.state.doc.id,
      page: editor.state.page,
      generation: editor.sessionGeneration,
      point: keyboardPlacementPoint(editor.flushPendingView(), { width: canvas.clientWidth, height: canvas.clientHeight }),
    })
    return true
  }, [canUseSketchSelectionCommand, editor, setSketchInsertion])

  const switchSketchWorkspace = useCallback((components: boolean) => {
    if (!canUseSketchSelectionCommand() || !commitPendingEdits(editor)) return false
    editor.flushPendingView()
    flushSync(() => {
      setSketchComponents(components)
      if (!components) {
        setWorkspaceSection('layers')
        setShowLayers(true)
        setUiMinimized(false)
      }
    })
    if (components) sketchComponentSearch.current?.focus({ preventScroll: true })
    else document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
    return true
  }, [canUseSketchSelectionCommand, editor, sketchComponentSearch, setSketchComponents, setWorkspaceSection, setShowLayers, setUiMinimized])

  const openSketchAssetCategory = useCallback((category: SketchComponentCategory) => {
    if (!canUseSketchSelectionCommand() || !commitPendingEdits(editor)) return false
    editor.flushPendingView()
    flushSync(() => {
      setSketchCategory(category)
      setSketchComponents(true)
      setUiMinimized(false)
    })
    sketchComponentSearch.current?.focus({ preventScroll: true })
    return true
  }, [canUseSketchSelectionCommand, editor, sketchComponentSearch, setSketchCategory, setSketchComponents, setUiMinimized])

  const showSelectedInAssetsView = useCallback(() => {
    if (!canUseSketchSelectionCommand() || !commitPendingEdits(editor)) return false
    const sel = editor.topSelection()
    const doc = editor.state.doc
    const sourceIds = sel.map(id => {
      const selected = doc.nodes[id]
      const componentId = selected?.componentSet ? selected.id
        : selected?.component ? selected.id
        : selected?.instance?.componentId
        ?? (selected?.instanceOrigin ? doc.nodes[selected.instanceOrigin.owner]?.instance?.componentId : undefined)
      return componentId ? sketchAssetComponentId(doc, componentId) : undefined
    })
    if (!sourceIds.length || sourceIds.some(id => !id || !doc.nodes[id]?.component)) {
      editor.notify(locale === 'en' ? 'Select a component source or instance.' : '请选择组件源或组件实例。')
      return false
    }
    const unique = [...new Set(sourceIds as string[])]
    flushSync(() => {
      setSketchCategory('symbols')
      setSketchComponents(true)
      setUiMinimized(false)
    })
    assetCommand.current?.('reveal:' + unique.join(','))
    return true
  }, [canUseSketchSelectionCommand, editor, locale, assetCommand, setSketchCategory, setSketchComponents, setUiMinimized])

  const unlinkSelectedFromLibrary = useCallback(() => {
    if (!canUseSketchSelectionCommand() || !commitPendingEdits(editor)) return false
    const sel = editor.topSelection()
    const single = sel.length === 1 ? editor.state.doc.nodes[sel[0]] : undefined
    const sourceId = single?.component ? single.id : single?.instance?.componentId
    const link = sourceId ? assetLink(editor.authoredDocument, 'symbols', sourceId) : undefined
    if (!link) {
      editor.notify(locale === 'en' ? 'Selected component is not linked to a library.' : '所选组件未关联外部组件库。')
      return false
    }
    unlinkAsset(editor, editor.authoredDocument, link)
    return true
  }, [canUseSketchSelectionCommand, editor, locale])

  const openSketchAgentsToggle = useCallback(() => {
    if (!ready || switching || showHome || editorBusy || editor.interactionActive || !commitPendingEdits(editor)) return false
    const nextOpen = toggleAgentDock()
    if (nextOpen) {
      setSketchComponents(false)
      setShowInspector(true)
      setUiMinimized(false)
    }
    return true
  }, [editor, ready, editorBusy, setSketchComponents, setShowInspector, setUiMinimized, showHome, switching])

  const openSketchAgentsSession = useCallback(() => {
    if (!ready || switching || showHome || editorBusy || editor.interactionActive || !commitPendingEdits(editor)) return false
    setSketchComponents(false)
    setShowInspector(true)
    setUiMinimized(false)
    startOrResumeAgentSession()
    return true
  }, [editor, ready, editorBusy, setSketchComponents, setShowInspector, setUiMinimized, showHome, switching])

  const handleSketchMcpServer = useCallback((op: 'start' | 'stop') => {
    const en = locale === 'en'
    if (!desktop?.automation) {
      editor.notify(en ? 'Local MCP Server is available in the desktop app.' : '本机 MCP 服务器仅在桌面端可用。')
      return
    }
    if (op === 'stop') {
      void desktop.automation.disable().then(res => {
        editor.notify(!res.enabled
          ? (en ? 'Local MCP Server stopped.' : '已停止本机 MCP 服务器。')
          : (en ? 'Could not stop MCP Server.' : '未能停止 MCP 服务器。'))
      }).catch(err => editor.notify(String(err)))
      return
    }
    void desktop.automation.status().then(status => {
      if (status.enabled) {
        editor.notify(en ? 'Local MCP Server is already running.' : '本机 MCP 服务器已在运行。')
        return
      }
      return desktop.automation!.enable({ scope: 'write' }).then(res => {
        const url = res.sketchMcp?.url ?? res.figmaMcp?.url
        editor.notify(res.enabled
          ? (url ? (en ? `Local MCP Server started: ${url}` : `已启动本机 MCP 服务器：${url}`)
            : (en ? 'Local MCP Server started.' : '已启动本机 MCP 服务器。'))
          : (en ? 'Could not start MCP Server.' : '未能启动本机 MCP 服务器。'))
      })
    }).catch(err => editor.notify(String(err)))
  }, [desktop, editor, locale])

  useEffect(() => {
    if (uiMode !== 'sketch') return
    return bindSketchWorkspaceActions(editor, action => {
      if (action === 'toggle-agents') openSketchAgentsToggle()
      else if (action === 'start-agent-session') openSketchAgentsSession()
      else if (action === 'insert-text-style') openSketchInsertion('text')
      else if (action === 'insert-layer-style') openSketchInsertion('layer')
      else if (action === 'insert-frame-template') openSketchInsertion('frame-template')
      else if (action === 'insert-graphic-template') openSketchInsertion('graphic-template')
      else if (action === 'replace-template') replaceSketchTemplate()
      else if (action === 'new-from-template') {
        if (ready && !switching && !editorBusy && !desktopBusy && !desktopTransitioning &&
            !editor.state.busy && !editor.interactionActive && commitPendingEdits(editor)) setShowNewFromTemplate(true)
      }
      else if (action === 'show-in-assets') showSelectedInAssetsView()
      else if (action === 'start-mcp-server') handleSketchMcpServer('start')
      else if (action === 'stop-mcp-server') handleSketchMcpServer('stop')
      else if (action === 'add-library') openSketchLibraryFilePicker(editor, locale)
      else if (action === 'manage-libraries') requestSettingsSection('libraries')
      else if (action === 'sketch-focus-layers') sketchLayersAction?.current?.('sketch-focus-layers')
      else if (action === 'sketch-collapse-layers') sketchLayersAction?.current?.('sketch-collapse-layers')
      else if (action === 'sketch-reveal-layer') sketchLayersAction?.current?.('sketch-reveal-layer')
      else if (action === 'sketch-find-layer') sketchLayersAction?.current?.('sketch-find-layer')
      else if (action === 'preview-prototype') requestSketchPreview?.()
      else if (action === 'document-settings') openSketchDocumentSettings?.()
      else if (action === 'show-canvas') switchSketchWorkspace(false)
      else if (action === 'show-assets') switchSketchWorkspace(true)
    })
  }, [editor, handleSketchMcpServer, locale, openSketchAgentsSession, openSketchAgentsToggle, openSketchDocumentSettings, openSketchInsertion, replaceSketchTemplate, requestSketchPreview, showSelectedInAssetsView, sketchLayersAction, switchSketchWorkspace, uiMode, ready, switching, editorBusy, desktopBusy, desktopTransitioning, setShowNewFromTemplate])

  return {
    canUseSketchSelectionCommand,
    openTypographyInspector,
    replaceSketchTemplate,
    openSketchInsertion,
    switchSketchWorkspace,
    openSketchAssetCategory,
    showSelectedInAssetsView,
    unlinkSelectedFromLibrary,
    openSketchAgentsToggle,
    openSketchAgentsSession,
    handleSketchMcpServer,
  }
}
