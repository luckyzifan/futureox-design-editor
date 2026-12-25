import { lazy } from 'react'

// Heavy canvas/inspector/settings panels load as separate chunks so the Home
// first screen only synchronously loads the app shell. `preloadEditorChunks`
// warms them after Home commits so the first editor interaction stays instant.
export const MemoizedCanvas = lazy(() => import('./Canvas').then(module => ({ default: module.MemoizedCanvas })))
export const MemoizedLayers = lazy(() => import('./Layers').then(module => ({ default: module.MemoizedLayers })))
export const Inspector = lazy(() => import('./Inspector').then(module => ({ default: module.Inspector })))
export const SettingsDialog = lazy(() => import('./SettingsDialog').then(module => ({ default: module.SettingsDialog })))
export const ColorPanel = lazy(() => import('./ColorPanel').then(module => ({ default: module.ColorPanel })))
export const DesignTools = lazy(() => import('./DesignTools').then(module => ({ default: module.DesignTools })))
export const SketchComponentsView = lazy(() => import('./SketchComponentsView').then(module => ({ default: module.SketchComponentsView })))
export const SketchWindowTools = lazy(() => import('./SketchWindowTools').then(module => ({ default: module.SketchWindowTools })))
export const CommandSearch = lazy(() => import('./CommandSearch').then(module => ({ default: module.CommandSearch })))
export const ShortcutReference = lazy(() => import('./ShortcutReference').then(module => ({ default: module.ShortcutReference })))
export const SketchRunScriptDialog = lazy(() => import('./SketchRunScriptDialog').then(module => ({ default: module.SketchRunScriptDialog })))
export const SourceDocumentStatus = lazy(() => import('./SourceDocumentStatus').then(module => ({ default: module.SourceDocumentStatus })))
export const ImportNotice = lazy(() => import('./ImportNotice').then(module => ({ default: module.ImportNotice })))
export const SketchInsertionDialog = lazy(() => import('./SketchInsertionDialog').then(module => ({ default: module.SketchInsertionDialog })))
export const SketchReplacementDialog = lazy(() => import('./SketchReplacementDialog').then(module => ({ default: module.SketchReplacementDialog })))
export const SketchSelectionReplacementDialog = lazy(() => import('./SketchReplacementDialog').then(module => ({ default: module.SketchSelectionReplacementDialog })))
export const NewFromTemplateDialog = lazy(() => import('./NewFromTemplateDialog').then(module => ({ default: module.NewFromTemplateDialog })))
export const SketchTemplateReplacementDialog = lazy(() => import('./SketchTemplateReplacementDialog').then(module => ({ default: module.SketchTemplateReplacementDialog })))
export const FramePresetPanel = lazy(() => import('./FramePresetPanel').then(module => ({ default: module.FramePresetPanel })))
export const SketchDetachDialog = lazy(() => import('./SketchDetachDialog').then(module => ({ default: module.SketchDetachDialog })))
export const SketchImageAppearanceDialog = lazy(() => import('./SketchImageAppearanceDialog').then(module => ({ default: module.SketchImageAppearanceDialog })))
export const ExportRefusalChoiceDialog = lazy(() => import('./ExportRefusalChoiceDialog').then(module => ({ default: module.ExportRefusalChoiceDialog })))
export const SketchSymbolDialog = lazy(() => import('./SketchSymbolDialog').then(module => ({ default: module.SketchSymbolDialog })))
export const SketchMakeGridDialog = lazy(() => import('./SketchMakeGridDialog').then(module => ({ default: module.SketchMakeGridDialog })))
export const SketchRotateCopiesDialog = lazy(() => import('./SketchRotateCopiesDialog').then(module => ({ default: module.SketchRotateCopiesDialog })))
export const SketchSmartLayoutDialog = lazy(() => import('./SketchSmartLayoutDialog').then(module => ({ default: module.SketchSmartLayoutDialog })))
export const SketchSendControls = lazy(() => import('./SketchSendControls').then(module => ({ default: module.SketchSendControls })))
export const SketchDistributionDialog = lazy(() => import('./SketchDistributionDialog').then(module => ({ default: module.SketchDistributionDialog })))
export const SketchGridSettingsDialog = lazy(() => import('./SketchGridSettingsDialog').then(module => ({ default: module.SketchGridSettingsDialog })))
export const SketchLibraryLocate = lazy(() => import('./SketchLibraryLocate').then(module => ({ default: module.SketchLibraryLocate })))
export const SketchFindColor = lazy(() => import('./SketchFindColor').then(module => ({ default: module.SketchFindColor })))
export const LibraryPreview = lazy(() => import('./SketchLibraryReplacement').then(module => ({ default: module.LibraryPreview })))
export const SketchImageDialogs = lazy(() => import('./SketchImageDialogs').then(module => ({ default: module.SketchImageDialogs })))
export const SketchStyleRenameDialog = lazy(() => import('./SketchStyleRenameDialog').then(module => ({ default: module.SketchStyleRenameDialog })))
export const SketchLibraryUnlinkBanner = lazy(() => import('./SketchLibraryUnlinkBanner').then(module => ({ default: module.SketchLibraryUnlinkBanner })))
export const ReviewsPanel = lazy(() => import('./ReviewsPanel').then(module => ({ default: module.ReviewsPanel })))
export const SketchPrototypePopup = lazy(() => import('./SketchPrototypePopup').then(module => ({ default: module.SketchPrototypePopup })))
export const SketchDesktopPreview = lazy(() => import('./SketchDesktopPreview').then(module => ({ default: module.SketchDesktopPreview })))
export const TiffPagePickerDialog = lazy(() => import('./TiffPagePickerDialog').then(module => ({ default: module.TiffPagePickerDialog })))
export const CodeConnectHost = lazy(() => import('./CodeConnectPanel').then(module => ({ default: module.CodeConnectHost })))
export const BatchRenameDialog = lazy(() => import('./BatchRenameDialog').then(module => ({ default: module.BatchRenameDialog })))
export const TextLinkDialog = lazy(() => import('./TextLinkDialog').then(module => ({ default: module.TextLinkDialog })))
export const NativeSketchDialog = lazy(() => import('./NativeSketchDialog').then(module => ({ default: module.NativeSketchDialog })))
export const WorkspaceLibrary = lazy(() => import('./WorkspaceLibrary').then(module => ({ default: module.WorkspaceLibrary })))
export const AppDesignToolbar = lazy(() => import('./AppDesignToolbar').then(module => ({ default: module.AppDesignToolbar })))
export const MemoryUsageDialog = lazy(() => import('./MemoryUsageDialog').then(module => ({ default: module.MemoryUsageDialog })))

export function preloadEditorChunks() {
  void Promise.allSettled([
    import('./Canvas'),
    import('./AppDesignToolbar'),
    import('./Layers'),
    import('./Inspector'),
    import('./SettingsDialog'),
    import('./ColorPanel'),
    import('./DesignTools'),
    import('./SketchComponentsView'),
    import('./SketchWindowTools'),
    import('./CommandSearch'),
    import('./ShortcutReference'),
    import('./SketchRunScriptDialog'),
    import('./SourceDocumentStatus'),
    import('./ImportNotice'),
    import('./SketchInsertionDialog'),
    import('./SketchReplacementDialog'),
    import('./NewFromTemplateDialog'),
    import('./SketchTemplateReplacementDialog'),
  ])
}
