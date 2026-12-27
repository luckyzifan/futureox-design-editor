import type { InterfaceLocale } from './interface-preference'
import { localizedToolCommands, unavailableReason } from './tool-registry'
/** Ephemeral UI metadata only. Never serialize into a document or history label. */
export type OperationStatus =
  | { key: 'flattenSameParent' | 'flattenUnsupported' | 'flattenNoShapes' | 'flattenNoOutline' | 'divideNoOutline' | 'geometryInvalidTransform' | 'geometrySelection' | 'geometrySameParent' | 'geometryReadOnly' | 'geometryLocked' | 'geometryRepeatUnsupported' | 'geometryMaskUnsupported' }
  | { key: 'flattenLimit'; limit: number }
  | { key: 'confirmChanged' | 'librarySaved' | 'revisionRestoredWithChanges' | 'revisionRestoredCanvasKept' | 'localCopySavedWithChanges' | 'readChanged' | 'openHandleUnavailable' | 'copyRecovered' | 'closePendingCalculation' | 'closeChanged' | 'fileOperationBusy' | 'saveDuringDrag' | 'diskFileChanged' | 'noDiskVersion' | 'restoreDuringDrag' | 'diskRestored' | 'switchDuringDrag' }
  | { key: 'exportPreviewGenerating' | 'exportFileReady' | 'sketchExportGenerating' | 'sketchExportReadyCompatibility' | 'sketchExportReadyStaticGrid' | 'openBlockedActiveOperation' | 'imageImportBlockedActiveOperation' | 'designImportComplete' | 'finishOrCancelDrag' | 'propertiesCopied' | 'sharedFontStyleNeedsLocalOverride' | 'instanceDetachHint' | 'repeatInstanceProtected' | 'importInputTooLarge' | 'importInputInvalid' | 'openCanvasBeforeImageImport' | 'figExportGenerating' | 'exportCancelled' | 'exportDiscarded' | 'exportBusy' | 'exportBlocked' | 'exportStaleRefusal' | 'devModeReadOnly' | 'devModeCannotImportImages' | 'eyedropperLockedTarget' | 'eyedropperUnsupportedTarget' | 'eyedropperReadOnly' | 'saveBlockedObserver' | 'saveBlockedReadonlyFile' | 'detachTabWindowUnavailable' | 'detachTabWindowSaveBlocked' | 'detachTabWindowClosePending' | 'mergeWindowsUnavailable' | 'mergeWindowsBusy' | 'mergeWindowsCancelled' | 'mergeWindowsTabsIncomplete' | 'imageReduceReadOnly' | 'imageReduceNoImages' | 'imageReduceSelectLayers' | 'textPathRequiresContinuousPath' | 'bitmapEditLayerRequired' | 'sketchFitRequiresLayout' }
  | { key: 'importedGroupsAppended'; count: number; nodeIds?: string[] }
  | { key: 'mergeWindowsMerged'; count: number }
  | { key: 'layersMovedToPage'; pageName: string; layerName?: string; count: number; pageId?: string; nodeIds?: string[] }
  | { key: 'imageImportFailed' | 'designImportFailed' | 'saveFailedCanvasRetained' | 'kernelStartupFailed' | 'recoveryFailedAutosavePaused' | 'closeFailedDocumentRetained' | 'workspaceSwitchFailedDocumentRetained' | 'operationFailedCanvasRetained' | 'rasterExportFailed' | 'figExportFailed' | 'sketchExportFailed' | 'sketchExportReadyNotices' | 'detachTabWindowOpenFailed' | 'detachTabWindowFailed' | 'mergeWindowsFailed'; error: string }
  | { key: 'toolUnavailable' | 'unknownToolCommand'; commandId: string }
  | { key: 'emptyClipboard' | 'noCommentsToExport' }
  | { key: 'codeCopied'; format: 'tailwind' | 'swiftui' | 'compose' | 'css' | 'css-all' | 'animated-svg' }
  | { key: 'animatedSvgUnavailable' | 'animatedSvgUnsupportedMotion' }
  | { key: 'cssNoVisibleLayers'; format?: 'css' | 'html' | 'tailwind' | 'swiftui' | 'compose' }
  | { key: 'outlineHiddenLayers' | 'outlineObjectBounds'; enabled: boolean }
  | { key: 'figmaPreferenceToggled'; preference: string; labelEn: string; enabled: boolean }
  | { key: 'sketchLibrarySourceUnavailable' | 'sketchLibraryWorkspaceUnavailable' | 'sketchLibraryImported' | 'sketchLibraryUpdated' }
  | { key: 'sketchLibraryImportFailed' | 'sketchLibraryUninstallFailed'; error?: string }
  | { key: 'sketchDetachConfirmationUnavailable' | 'sketchPageDeleteConfirmationUnavailable' | 'sketchPageDeleteChanged' | 'sketchPageDependencyChanged' }
  | { key: 'sketchDataApplied'; inserted: number; populated: number }
  | { key: 'sketchDataFailed'; error: string }
  | { key: 'sizingSetToFixed'; axis: 'width' | 'height'; layerName: string }
  | { key: 'eyedropperAppliedVariable'; variableName: string }
  | { key: 'eyedropperColorBound'; name: string }
  | { key: 'eyedropperBindUnavailable' | 'eyedropperNoReference' }
  | { key: 'groupTintConvertBlocked' | 'lockedLayerEditBlocked' | 'prototypeNoFrames' | 'vectorCornerCannotPreserve' }
  | { key: 'pdfFramesExported'; delivered: string; output: 'book' | 'separate'; count: number; rasterCount: number; rasterScale: number }
export type MessagePresentation = Readonly<{ raw: string; status: OperationStatus }>
/** Only explicitly tagged producers localize; arbitrary text is never interpreted. */
export function operationStatusText(raw: string, presentation: MessagePresentation | undefined, locale: InterfaceLocale): string {
  if (locale !== 'en' || !presentation || presentation.raw !== raw) return raw
  const status = presentation.status
  switch (status?.key) {
    case 'flattenSameParent': return 'Select layers in the same container to flatten them.'
    case 'flattenUnsupported': return 'Slices and components cannot be flattened.'
    case 'flattenNoShapes': return 'Select a shape to flatten.'
    case 'flattenNoOutline': return 'Flattening produced no outline.'
    case 'divideNoOutline': return 'Divide produced no outlines.'
    case 'geometryInvalidTransform': return 'Parent transform is singular and cannot be used for geometry operations.'
    case 'geometrySelection': return 'Select a shape or vector layer.'
    case 'geometrySameParent': return 'Select layers in the same container for this operation.'
    case 'geometryReadOnly': return 'Read-only document cannot be modified.'
    case 'geometryLocked': return 'Locked layers cannot be modified by geometry operations.'
    case 'geometryRepeatUnsupported': return 'Bake repeated layers before running boolean or divide operations.'
    case 'geometryMaskUnsupported': return 'Convert masked layers to independent vectors first.'
    case 'flattenLimit': return `Flatten up to ${status.limit} shapes at a time.`
    case 'confirmChanged': return 'The design changed during confirmation. The current canvas was kept. Try again.'
    case 'librarySaved': return 'Saved to the local library'
    case 'revisionRestoredWithChanges': return 'The version was restored to the library. Your newer changes were kept. Reopen to view the restored version.'
    case 'revisionRestoredCanvasKept': return 'The version was restored to the library. The canvas was kept. Reopen to view the restored version.'
    case 'localCopySavedWithChanges': return 'Local copy saved. Your newer changes were kept.'
    case 'readChanged': return 'The design changed while loading. The current canvas was kept. Try again.'
    case 'openHandleUnavailable': return 'The design opened, but the file could not be linked. Use Save As.'
    case 'copyRecovered': return 'Recovered an unsaved copy. The original file is unchanged.'
    case 'closePendingCalculation': return 'The design is still processing. The window will stay open. Try again later.'
    case 'closeChanged': return 'The design changed while closing. The window will stay open.'
    case 'fileOperationBusy': return 'Another file operation is in progress. Try again later.'
    case 'saveDuringDrag': return 'Finish dragging or press Esc to cancel before saving.'
    case 'diskFileChanged': return 'The file changed on disk. Reload it or save a copy.'
    case 'noDiskVersion': return 'This design has no linked file to revert to.'
    case 'restoreDuringDrag': return 'Finish dragging or press Esc to cancel before reverting.'
    case 'diskRestored': return 'Reverted to the last saved version on disk'
    case 'switchDuringDrag': return 'Finish dragging or press Esc to cancel before switching documents.'
    case 'emptyClipboard': return 'The clipboard has no layers, images, or text to paste'
    case 'noCommentsToExport': return 'No comments to export'
    case 'prototypeNoFrames': return 'This page has no frames to preview'
    case 'codeCopied': return `Copied ${status.format === 'tailwind' ? 'Tailwind CSS HTML' : status.format === 'swiftui' ? 'SwiftUI code' : status.format === 'css' ? 'CSS code' : status.format === 'css-all' ? 'CSS code (all layers)' : status.format === 'animated-svg' ? 'animated SVG' : 'Jetpack Compose code'}.`
    case 'animatedSvgUnsupportedMotion': return 'SVG SMIL cannot preserve path trims or text animations. Use video export for this selection.'
    case 'cssNoVisibleLayers': return status.format && status.format !== 'css' ? 'Select a visible layer to copy code.' : 'Select a visible layer to copy CSS.'
    case 'animatedSvgUnavailable': return 'No animation clip found for the selected layer.'
    case 'outlineHiddenLayers': return status.enabled ? 'Outlines include hidden layers.' : 'Outlines exclude hidden layers.'
    case 'outlineObjectBounds': return status.enabled ? 'Outlines include object bounds.' : 'Outlines exclude object bounds.'
    case 'figmaPreferenceToggled': return `${status.labelEn || 'Preference'} ${status.enabled ? 'enabled' : 'disabled'}.`
    case 'sketchLibrarySourceUnavailable': return 'The library source file is not available. Relocate the .sketch file first.'
    case 'sketchLibraryWorkspaceUnavailable': return 'Editing a library requires the local desktop workspace.'
    case 'sketchLibraryImported': return 'Library imported'
    case 'sketchLibraryUpdated': return 'Library updated'
    case 'sketchLibraryImportFailed': return status.error ? `Library import failed: ${status.error}` : 'Library import failed'
    case 'sketchLibraryUninstallFailed': return status.error ? `Library uninstall failed: ${status.error}` : 'Library uninstall failed'
    case 'sketchDetachConfirmationUnavailable': return 'The detach confirmation could not be shown. Select the source again.'
    case 'sketchPageDeleteConfirmationUnavailable': return 'The delete confirmation could not be shown. Select the page again.'
    case 'sketchPageDeleteChanged': return 'The document changed. Select the page again.'
    case 'sketchPageDependencyChanged': return 'The component dependency changed. Select the page again.'
    case 'sizingSetToFixed': return `${status.axis === 'width' ? 'Width' : 'Height'} set to Fixed for ${status.layerName}`
    case 'eyedropperAppliedVariable': return `Applied Color Variable ${status.variableName}`
    case 'pdfFramesExported': {
      const countText = status.output === 'book'
        ? `${status.count} ${status.count === 1 ? 'page' : 'pages'}`
        : `${status.count} ${status.count === 1 ? 'PDF file' : 'PDF files'}`
      const rasterText = status.rasterCount > 0 ? `, ${status.rasterCount} raster at ${status.rasterScale}×` : ''
      return `Exported ${status.delivered} (${countText}${rasterText}).`
    }
    case 'exportPreviewGenerating': return 'Generating export preview…'
    case 'exportFileReady': return 'Export file ready'
    case 'figExportGenerating': return 'Generating native .fig archive…'
    case 'sketchExportGenerating': return 'Generating Sketch compatibility file…'
    case 'sketchExportReadyCompatibility': return 'Sketch compatibility file ready; also keep the .fd file for complete editing information'
    case 'sketchExportReadyStaticGrid': return 'Sketch compatibility file ready. Grid layers were exported at their current positions. Keep the .fd file to edit the grid.'
    case 'rasterExportFailed': case 'figExportFailed': case 'sketchExportFailed': case 'sketchExportReadyNotices': case 'designImportFailed': return status.error || raw
    case 'exportCancelled': return 'Export cancelled.'
    case 'exportDiscarded': return 'The document or selection changed while the export was running, so this result was discarded and no file was written. Export again.'
    case 'exportBusy': return 'An export is already running. Wait for it to finish before exporting again.'
    case 'exportBlocked': return 'Cannot export: finish or cancel the current input or current operation, then try again.'
    case 'exportStaleRefusal': return 'The document changed after the export refusal. Review the current layers and export again.'
    case 'openBlockedActiveOperation': return 'Finish the current operation before opening a file'
    case 'imageImportBlockedActiveOperation': return 'Finish the current operation before importing an image'
    case 'importedGroupsAppended': return `Appended ${status.count} groups; move them together or undo this import`
    case 'layersMovedToPage': return `${status.layerName || (status.count === 1 ? '1 layer' : `${status.count} layers`)} moved to ${status.pageName}`
    case 'designImportComplete': return 'Import complete; you can continue editing'
    case 'openCanvasBeforeImageImport': return 'Open a canvas before importing an image'
    case 'importInputTooLarge': return 'Import file exceeds the 1 GiB (1,073,741,824 bytes) input limit'
    case 'importInputInvalid': return 'Invalid import file byte count'
    case 'imageImportFailed': return `Image import failed: ${status.error}`
    case 'saveFailedCanvasRetained': return `Save failed; the current canvas was retained: ${status.error}`
    case 'operationFailedCanvasRetained': return `Operation failed; the current canvas was retained: ${status.error}`
    case 'kernelStartupFailed': return `Design kernel failed to load: ${status.error}`
    case 'recoveryFailedAutosavePaused': return `Local recovery failed; autosave is paused: ${status.error}`
    case 'closeFailedDocumentRetained': return `Close request failed; the design was retained: ${status.error}`
    case 'workspaceSwitchFailedDocumentRetained': return `Workspace switch failed; the current design was retained: ${status.error}`
    case 'detachTabWindowUnavailable': return 'This tab cannot be moved to a new window right now'
    case 'detachTabWindowSaveBlocked': return 'The design was not saved; the tab stayed in this window'
    case 'detachTabWindowOpenFailed': return status.error || 'Could not move the tab to a new window'
    case 'detachTabWindowClosePending': return 'The tab opened in a new window, but could not be closed here'
    case 'detachTabWindowFailed': return status.error
    case 'mergeWindowsUnavailable': return 'Merging windows is not available in this window'
    case 'mergeWindowsBusy': return 'Finish the current operation before merging windows'
    case 'mergeWindowsCancelled': return 'Window merge was cancelled'
    case 'mergeWindowsFailed': return status.error || 'Could not merge all windows'
    case 'mergeWindowsTabsIncomplete': return 'Some windows could not be merged into tabs'
    case 'mergeWindowsMerged': return `Merged ${status.count} design${status.count === 1 ? '' : 's'} into tabs`
    case 'finishOrCancelDrag': return 'Finish dragging, or press Esc to cancel'
    case 'propertiesCopied': return 'Properties copied'
    case 'toolUnavailable': {
      const tool = localizedToolCommands(locale).find(entry => entry.id === status.commandId)
      return tool ? `“${tool.label}” is unavailable: ${unavailableReason(status.commandId, locale)}` : raw
    }
    case 'unknownToolCommand': return `Unknown tool command ${status.commandId}`
    case 'sharedFontStyleNeedsLocalOverride': return 'Selected text uses a shared style; enable “Convert to local text style” first'
    case 'instanceDetachHint': return 'Instance content derives from its main component: use “Detach instance” on the context menu to edit child layers'
    case 'repeatInstanceProtected': return 'Instance internal structure is controlled by its main component. Detach the instance first.'
    case 'devModeReadOnly': return 'Dev Mode is view-only; documents cannot be modified.'
    case 'devModeCannotImportImages': return 'Dev Mode is view-only; images cannot be imported.'
    case 'eyedropperLockedTarget': return 'Locked layers cannot be changed with the eyedropper'
    case 'eyedropperUnsupportedTarget': return 'The selected layer cannot receive an eyedropper color'
    case 'eyedropperReadOnly': return 'Read-only document cannot be modified with the eyedropper'
    case 'eyedropperColorBound': return `Bound ${status.name}`
    case 'eyedropperBindUnavailable': return 'The selected layer cannot bind that color variable or style'
    case 'eyedropperNoReference': return 'No color variable or style on the target layer; fill was not changed'
    case 'saveBlockedObserver': return 'Another window is editing this design. The current document is read-only; reload or take over editing before saving.'
    case 'saveBlockedReadonlyFile': return 'This file is read-only or locked. Save a copy instead.'
    case 'textPathRequiresContinuousPath': return 'Text on path requires one continuous path without branches or multiple contours.'
    case 'bitmapEditLayerRequired': return 'Select an editable bitmap layer.'
    case 'sketchFitRequiresLayout': return 'Fit sizing requires text or auto layout.'
    case 'sketchDataApplied': return status.inserted ? 'Inserted data layer on the canvas.' : `Populated ${status.populated} data layer(s).`
    case 'sketchDataFailed': return `Sketch Data operation failed: ${status.error}`
    case 'imageReduceReadOnly': return 'Read-only document cannot be modified.'
    case 'imageReduceNoImages': return 'This document has no embedded images to reduce.'
    case 'imageReduceSelectLayers': return 'Select unlocked image layers.'
    case 'groupTintConvertBlocked': return 'Remove the group tints before converting this group to a frame.'
    case 'lockedLayerEditBlocked': return 'Unlock selected layers and their parents before editing.'
    case 'vectorCornerCannotPreserve': return 'Vector corner radii cannot be preserved at this position'
    default: return raw
  }
}
