// Test-only eager aliases for `app-lazy.tsx`. Vitest mounts the app shell and
// asserts synchronous DOM behavior; production builds keep the lazy split.
export { MemoizedCanvas } from './Canvas'
export { MemoizedLayers } from './Layers'
export { Inspector } from './Inspector'
export { SettingsDialog } from './SettingsDialog'
export { ColorPanel } from './ColorPanel'
export { DesignTools } from './DesignTools'
export { SketchComponentsView } from './SketchComponentsView'
export { SketchWindowTools } from './SketchWindowTools'
export { CommandSearch } from './CommandSearch'
export { ShortcutReference } from './ShortcutReference'
export { SketchRunScriptDialog } from './SketchRunScriptDialog'
export { SourceDocumentStatus } from './SourceDocumentStatus'
export { ImportNotice } from './ImportNotice'
export function preloadEditorChunks() {}
