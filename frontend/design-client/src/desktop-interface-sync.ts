import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type {
  DesktopBridge,
  DesktopFigmaReviewVisibility,
  DesktopFigmaViewOptions,
  DesktopInterfaceLayoutState,
  DesktopResult,
  DesktopSketchViewOptions,
} from './desktop'
import type { Editor } from './engine'
import type { InterfaceLocale, SketchFrameOrder, UiMode } from './interface-preference'
import { sketchCommandBarCombo, useInterfacePreferences } from './interface-preference'
import { shortcutPlatform, shortcutProfileForUiMode, type ShortcutProfile } from './shortcut-profiles'

import { batchRenameFormatRevision, lastBatchRenameFormat, subscribeBatchRenameFormat } from './batch-rename-session'
import { localizeEditHistoryLabel } from './professional-dialog-messages'
import { sketchLayoutShown } from './sketch-canvas-grids'
import { sketchSharedStyleMenuState } from './sketch-text-style'
import { sketchStackMenuState } from './sketch-stack-commands'
import { isSelectionSketchThumbnail } from './sketch-thumbnail'
import { sketchTextFeaturesForMenu } from './sketch-text-features'
import { listSketchDatasets, sketchDataRegistrySnapshot, subscribeSketchDataRegistry } from './sketch-data'

type DesktopEditHistory = NonNullable<DesktopInterfaceLayoutState['editHistory']>

export type DesktopInterfaceSyncInput = {
  desktop?: DesktopBridge | null
  editor: Editor
  uiMode: UiMode
  shortcutProfile?: ShortcutProfile
  locale: InterfaceLocale
  sketchOutlines: boolean
  sketchHighlights: boolean
  sketchGuides: boolean
  sketchComments: boolean
  sketchResolved: boolean
  sketchPrototyping: boolean
  sketchCommandBar: string
  sketchFrameOrder: SketchFrameOrder
  sketchPause: boolean | null
  librarySwap: 'none' | 'all' | 'selection'
  libraryEdit: 'none' | 'available' | 'unavailable'
  shortcutOverrides: Readonly<Record<string, string>>
  snapPixels: boolean
  grid: boolean
  rulers: boolean
  showOverview: boolean
  pixelPreview: boolean
  pixelGrid: boolean
  showAuthoredLayout: boolean
  outlines: boolean
  outlineHiddenLayers?: boolean
  outlineObjectBounds?: boolean
  minimizeLeftNav?: boolean
  spellCheck?: boolean
  doc: Editor['state']['doc']
  selection: string[]
  figmaComments: boolean
  figmaAnnotations: boolean
  figmaMaskOutlines: boolean
  figmaFrameOutlines: boolean
  figmaShowSlices: boolean
  enabled?: boolean
}

function readEditHistory(editor: Editor, locale: InterfaceLocale, uiMode: UiMode): DesktopEditHistory {
  return {
    canUndo: editor.canUndo,
    canRedo: editor.canRedo,
    undoLabel: localizeEditHistoryLabel(editor.undoLabel, locale, uiMode),
    redoLabel: localizeEditHistoryLabel(editor.redoLabel, locale, uiMode),
  }
}

/** Keeps every host menu/interface state synchronized (#5258). Initial mount
 * and ordinary edits use the focused individual channels; a mode switch sends
 * one atomic setInterfaceMode payload so the host applies all state and rebuilds
 * the native menu once. */
export function useDesktopInterfaceSync(input: DesktopInterfaceSyncInput) {
  const {
    desktop, editor, uiMode, locale, enabled = true,
    sketchOutlines, sketchHighlights, sketchGuides, sketchComments, sketchResolved, sketchPrototyping, sketchCommandBar, sketchFrameOrder,
    sketchPause, librarySwap, libraryEdit, shortcutOverrides,
    snapPixels, grid, rulers, showOverview, pixelPreview, pixelGrid, showAuthoredLayout, outlines, outlineHiddenLayers, outlineObjectBounds, minimizeLeftNav, spellCheck, doc, selection,
    figmaComments, figmaAnnotations, figmaMaskOutlines, figmaFrameOutlines, figmaShowSlices,
  } = input
  const shortcutProfile = input.shortcutProfile ?? shortcutProfileForUiMode(uiMode)
  const renameFormatRevision = useSyncExternalStore(subscribeBatchRenameFormat, batchRenameFormatRevision, () => 0)
  const dataRegistry = useSyncExternalStore(subscribeSketchDataRegistry, sketchDataRegistrySnapshot, sketchDataRegistrySnapshot)
  const sketchDynamicOptions = useMemo(() => {
    if (uiMode !== 'sketch') return ''
    return JSON.stringify({
      pixelFitting: snapPixels,
      thumbnail: isSelectionSketchThumbnail(editor),
      stack: sketchStackMenuState(editor),
      sharedStyle: sketchSharedStyleMenuState(editor),
      textFeatures: sketchTextFeaturesForMenu(doc, selection),
      dataSources: listSketchDatasets(doc, locale).slice(0, 128).map(dataset => ({
        id: dataset.id, name: dataset.name, kind: dataset.kind, ...(dataset.builtin ? { builtin: true } : {}),
      })),
    })
  }, [uiMode, editor, snapPixels, doc, selection, locale, dataRegistry])
  const sketchLayoutVisibility = uiMode === 'sketch' && sketchLayoutShown(editor)
  const sketchView = useMemo<DesktopSketchViewOptions>(() => {
    const extra = sketchDynamicOptions ? JSON.parse(sketchDynamicOptions) as Partial<DesktopSketchViewOptions> : {}
    return {
      librarySwap, libraryEdit,
      selection: sketchOutlines, highlight: sketchHighlights, guides: sketchGuides,
      comments: sketchComments, resolved: sketchResolved, prototyping: sketchPrototyping,
      commandBar: sketchCommandBarCombo(shortcutOverrides['open-command-search'] ?? sketchCommandBar),
      grid, rulers, layout: sketchLayoutVisibility, minimap: showOverview, pixelPreview,
      frameOrder: sketchFrameOrder, renameFormat: !!lastBatchRenameFormat(editor), ...extra,
    }
  }, [
    librarySwap, libraryEdit, sketchOutlines, sketchHighlights, sketchGuides, sketchComments, sketchResolved,
    sketchPrototyping, shortcutOverrides, sketchCommandBar, grid, rulers, sketchLayoutVisibility, showOverview,
    pixelPreview, sketchFrameOrder, editor, renameFormatRevision, sketchDynamicOptions,
  ])
  const prefs = useInterfacePreferences()
  const figmaView = useMemo<DesktopFigmaViewOptions>(() => ({
    pixelGrid,
    layoutGrids: showAuthoredLayout,
    rulers,
    outlines,
    ...(outlineHiddenLayers !== undefined ? { outlineHiddenLayers } : {}),
    ...(outlineObjectBounds !== undefined ? { outlineObjectBounds } : {}),
    pixelPreview,
    minimizeLeftNav: minimizeLeftNav ?? prefs.figmaMinimizeLeftNav,
    spellCheck: spellCheck ?? prefs.figmaSpellCheck,
    keepToolSelected: prefs.figmaKeepToolSelected,
    rightClickPan: prefs.figmaRightClickDragToPan,
    invertZoom: prefs.figmaInvertZoomDirection,
    keyboardZoomSelection: prefs.figmaKeyboardZoomsIntoSelection,
    renameDuplicates: prefs.figmaRenameDuplicatedLayers,
    snapGeometry: prefs.figmaSnapToGeometry,
    snapObjects: prefs.figmaSnapToObjects,
    flipResizing: prefs.figmaFlipObjectsWhileResizing,
    highlightHover: prefs.figmaHighlightLayersOnHover,
    showDimensions: prefs.figmaShowDimensionsOnObjects,
    hideUiChanges: prefs.figmaHideCanvasUiDuringChanges,
    smartQuotes: prefs.figmaSmartQuotes,
    numberOpacity: prefs.figmaUseNumberKeysForOpacity,
    oldOutlinesShortcut: prefs.figmaOldShortcutsForOutlines,
    arrowRotate: prefs.figmaRotateLayersWithArrowKeys,
  }), [
    pixelGrid, showAuthoredLayout, rulers, outlines, outlineHiddenLayers, outlineObjectBounds, pixelPreview,
    minimizeLeftNav, spellCheck, prefs.figmaMinimizeLeftNav, prefs.figmaSpellCheck,
    prefs.figmaKeepToolSelected, prefs.figmaRightClickDragToPan, prefs.figmaInvertZoomDirection,
    prefs.figmaKeyboardZoomsIntoSelection, prefs.figmaRenameDuplicatedLayers, prefs.figmaSnapToGeometry,
    prefs.figmaSnapToObjects, prefs.figmaFlipObjectsWhileResizing, prefs.figmaHighlightLayersOnHover,
    prefs.figmaShowDimensionsOnObjects, prefs.figmaHideCanvasUiDuringChanges, prefs.figmaSmartQuotes,
    prefs.figmaUseNumberKeysForOpacity, prefs.figmaOldShortcutsForOutlines, prefs.figmaRotateLayersWithArrowKeys,
  ])
  const figmaReview = useMemo<DesktopFigmaReviewVisibility>(() => ({
    comments: figmaComments,
    annotations: figmaAnnotations,
    maskOutlines: figmaMaskOutlines,
    frameOutlines: figmaFrameOutlines,
    showSlices: figmaShowSlices,
  }), [figmaComments, figmaAnnotations, figmaMaskOutlines, figmaFrameOutlines, figmaShowSlices])
  const editHistory = readEditHistory(editor, locale, uiMode)
  const sketchViewKey = JSON.stringify(sketchView)
  const figmaViewKey = JSON.stringify(figmaView)
  const figmaReviewKey = JSON.stringify(figmaReview)
  const editHistoryKey = JSON.stringify(editHistory)
  const latest = useRef({ sketchView, sketchPause, figmaView, figmaReview, editHistory })
  latest.current = { sketchView, sketchPause, figmaView, figmaReview, editHistory }
  const synced = useRef({
    mode: null as UiMode | null,
    shortcutProfile: null as ShortcutProfile | null,
    sketchKey: '', sketchPause: null as boolean | null, figmaViewKey: '', figmaReviewKey: '', editHistoryKey: '',
  })

  useLayoutEffect(() => {
    if (!desktop || !enabled) {
      synced.current.mode = null
      return
    }
    let active = true
    const { sketchView, sketchPause, figmaView, figmaReview, editHistory } = latest.current
    const notify = (result: DesktopResult | undefined) => {
      if (active && result?.status === 'error') editor.notify(result.message)
    }
    const fail = (error: unknown) => {
      if (active) editor.notify(error instanceof Error ? error.message : String(error))
    }
    const send = (request?: Promise<DesktopResult>) => { if (request) void request.then(notify).catch(fail) }
    const sendModeState = () => {
      if (uiMode === 'sketch') {
        if (desktop.setSketchViewOptions) send(desktop.setSketchViewOptions(sketchView))
      } else {
        if (desktop.setFigmaReviewVisibility) send(desktop.setFigmaReviewVisibility(figmaReview))
        if (desktop.setFigmaViewOptions) send(desktop.setFigmaViewOptions(figmaView))
      }
      if (desktop.setSketchSmartLayoutPause) send(desktop.setSketchSmartLayoutPause(sketchPause))
    }
    const previous = synced.current
    if (previous.mode === null) {
      synced.current = { mode: uiMode, shortcutProfile, sketchKey: sketchViewKey, sketchPause, figmaViewKey, figmaReviewKey, editHistoryKey }
      if (desktop.setInterfaceMode) {
        const hasOverrides = Object.keys(shortcutOverrides).length > 0
        if (uiMode === 'figma' && shortcutProfile === shortcutProfileForUiMode('figma') && !hasOverrides) send(desktop.setInterfaceMode(uiMode))
        else send(desktop.setInterfaceMode(uiMode, { shortcutProfile, ...(hasOverrides ? { shortcutOverrides } : {}) }))
      }
      if (desktop.setShortcutProfile) send(desktop.setShortcutProfile(shortcutProfile))
      if (desktop.setEditHistory) send(desktop.setEditHistory(editHistory))
      sendModeState()
      return () => { active = false }
    }
    if (previous.mode !== uiMode) {
      synced.current = { mode: uiMode, shortcutProfile, sketchKey: sketchViewKey, sketchPause, figmaViewKey, figmaReviewKey, editHistoryKey }
      if (desktop.setInterfaceMode) {
        send(desktop.setInterfaceMode(uiMode, uiMode === 'sketch'
          ? { shortcutProfile, shortcutOverrides, sketchView, sketchPause, editHistory }
          : { shortcutProfile, shortcutOverrides, figmaView, figmaReview, editHistory }))
      } else {
        if (desktop.setEditHistory) send(desktop.setEditHistory(editHistory))
        sendModeState()
      }
      return () => { active = false }
    }
    if (shortcutProfile !== previous.shortcutProfile) {
      previous.shortcutProfile = shortcutProfile
      if (desktop.setShortcutProfile) send(desktop.setShortcutProfile(shortcutProfile))
      else if (desktop.setInterfaceMode) send(desktop.setInterfaceMode(uiMode, { shortcutProfile, shortcutOverrides }))
    }
    if (editHistoryKey !== previous.editHistoryKey) {
      previous.editHistoryKey = editHistoryKey
      if (desktop.setEditHistory) send(desktop.setEditHistory(editHistory))
    }
    if (sketchViewKey !== previous.sketchKey) {
      previous.sketchKey = sketchViewKey
      if (uiMode === 'sketch' && desktop.setSketchViewOptions) send(desktop.setSketchViewOptions(sketchView))
    }
    if (sketchPause !== previous.sketchPause) {
      previous.sketchPause = sketchPause
      if (desktop.setSketchSmartLayoutPause) send(desktop.setSketchSmartLayoutPause(sketchPause))
    }
    if (figmaReviewKey !== previous.figmaReviewKey) {
      previous.figmaReviewKey = figmaReviewKey
      if (uiMode === 'figma' && desktop.setFigmaReviewVisibility) send(desktop.setFigmaReviewVisibility(figmaReview))
    }
    if (figmaViewKey !== previous.figmaViewKey) {
      previous.figmaViewKey = figmaViewKey
      if (uiMode === 'figma' && desktop.setFigmaViewOptions) send(desktop.setFigmaViewOptions(figmaView))
    }
    return () => { active = false }
  }, [desktop, enabled, editor, uiMode, shortcutProfile, locale, sketchViewKey, sketchPause, figmaViewKey, figmaReviewKey, editHistoryKey])

  useEffect(() => {
    const setEditHistory = enabled ? desktop?.setEditHistory : undefined
    if (!setEditHistory) return
    let disposed = false
    const publish = () => {
      if (disposed) return
      const next = readEditHistory(editor, locale, uiMode)
      const key = JSON.stringify(next)
      if (key === synced.current.editHistoryKey) return
      synced.current.editHistoryKey = key
      void setEditHistory(next).then(result => {
        if (!disposed && result.status === 'error') editor.notify(result.message)
      }).catch(error => { if (!disposed) editor.notify(String(error)) })
    }
    const unsubscribe = editor.subscribe(publish)
    return () => { disposed = true; unsubscribe() }
  }, [desktop, enabled, editor, locale, uiMode])
}
