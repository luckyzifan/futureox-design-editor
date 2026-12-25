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

export function preloadEditorChunks() {
  void Promise.allSettled([
    import('./Canvas'),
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
