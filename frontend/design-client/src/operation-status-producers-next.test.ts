import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { operationStatusText, type OperationStatus } from './operation-status-messages'
const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
const colorPicker = readFileSync(new URL('./canvas-color-picker.ts', import.meta.url), 'utf8')
const exportActions = readFileSync(new URL('./app-export-actions.ts', import.meta.url), 'utf8')
const desktopSession = readFileSync(new URL('./desktop-session.ts', import.meta.url), 'utf8')
const desktopSessionClose = readFileSync(new URL('./desktop-session-close.ts', import.meta.url), 'utf8')
const desktopCloseFlow = readFileSync(new URL('./desktop-close-flow.ts', import.meta.url), 'utf8')
const appStatus = readFileSync(new URL('./app-status-chrome.tsx', import.meta.url), 'utf8')
const commands = readFileSync(new URL('./editor-commands.ts', import.meta.url), 'utf8')
const fonts = readFileSync(new URL('./font-management.ts', import.meta.url), 'utf8')
const libraryOperations = readFileSync(new URL('./sketch-library-operations.ts', import.meta.url), 'utf8')
const libraryWorkspace = readFileSync(new URL('./SketchLibraryWorkspace.tsx', import.meta.url), 'utf8')
const sketchDetach = readFileSync(new URL('./sketch-detach.ts', import.meta.url), 'utf8')
const persistence = readFileSync(new URL('./persistence.ts', import.meta.url), 'utf8')
const figmaContainerCommands = readFileSync(new URL('./figma-container-commands.ts', import.meta.url), 'utf8')
const figmaMenuCommands = readFileSync(new URL('./figma-menu-commands.ts', import.meta.url), 'utf8')
const figmaPreferences = readFileSync(new URL('./figma-preferences.ts', import.meta.url), 'utf8')
const clipboardExport = readFileSync(new URL('./clipboard-export.ts', import.meta.url), 'utf8')
// Explicit producer allowlist. These checks are wiring contracts, not twenty
// independently mounted workflows or twenty claimed Electron GUI operations.
const geometry = readFileSync(new URL('./editor-geometry-actions.ts', import.meta.url), 'utf8')
const sources: Record<OperationStatus['key'], string> = {
 flattenSameParent: geometry, flattenUnsupported: geometry, flattenNoShapes: geometry,
 noCommentsToExport: persistence,
 flattenNoOutline: geometry, divideNoOutline: geometry, geometryInvalidTransform: geometry, geometrySelection: geometry, geometrySameParent: geometry, geometryReadOnly: geometry, geometryLocked: geometry, geometryRepeatUnsupported: geometry, geometryMaskUnsupported: geometry, flattenLimit: geometry,
 confirmChanged: desktopSession,
 librarySaved: desktopSession,
 revisionRestoredWithChanges: desktopSession,
 revisionRestoredCanvasKept: desktopSession,
 localCopySavedWithChanges: desktopSession,
 readChanged: desktopSession,
 openHandleUnavailable: desktopSession,
 copyRecovered: desktopSession,
 closePendingCalculation: desktopSessionClose,
 closeChanged: desktopSessionClose,
 fileOperationBusy: desktopSession,
 saveDuringDrag: desktopSession,
 diskFileChanged: desktopSession,
 noDiskVersion: desktopSession,
 restoreDuringDrag: desktopSession,
 diskRestored: desktopSession,
 switchDuringDrag: desktopSession,
 exportPreviewGenerating: exportActions, exportFileReady: exportActions, sketchExportGenerating: exportActions, sketchExportReadyCompatibility: exportActions, sketchExportReadyStaticGrid: exportActions,
 rasterExportFailed: exportActions, figExportGenerating: exportActions, figExportFailed: exportActions, sketchExportFailed: exportActions, sketchExportReadyNotices: exportActions, exportCancelled: exportActions, exportDiscarded: exportActions, exportBusy: exportActions, exportBlocked: app, exportStaleRefusal: exportActions,
 openBlockedActiveOperation: app, imageImportBlockedActiveOperation: app, importedGroupsAppended: app, designImportComplete: app,
 detachTabWindowUnavailable: app, detachTabWindowSaveBlocked: app, detachTabWindowOpenFailed: app, detachTabWindowClosePending: app, detachTabWindowFailed: app,
 mergeWindowsUnavailable: app, mergeWindowsBusy: app, mergeWindowsCancelled: app, mergeWindowsFailed: app, mergeWindowsTabsIncomplete: app, mergeWindowsMerged: app,
 layersMovedToPage: commands,
 imageImportFailed: app, designImportFailed: app, saveFailedCanvasRetained: app, kernelStartupFailed: app, recoveryFailedAutosavePaused: app, closeFailedDocumentRetained: desktopCloseFlow, workspaceSwitchFailedDocumentRetained: app,
 operationFailedCanvasRetained: readFileSync(new URL('./desktop-session.ts', import.meta.url), 'utf8'),
 finishOrCancelDrag: commands, propertiesCopied: commands, toolUnavailable: commands, unknownToolCommand: commands, sketchFitRequiresLayout: commands, sketchDataApplied: commands, sketchDataFailed: commands, sharedFontStyleNeedsLocalOverride: fonts,
 emptyClipboard: readFileSync(new URL('./engine.ts', import.meta.url), 'utf8'),
 codeCopied: clipboardExport,
 animatedSvgUnavailable: clipboardExport, animatedSvgUnsupportedMotion: clipboardExport, cssNoVisibleLayers: clipboardExport,
 figmaPreferenceToggled: figmaPreferences,
 outlineHiddenLayers: figmaMenuCommands,
 outlineObjectBounds: figmaMenuCommands,
 importInputTooLarge: readFileSync(new URL('./import-input-policy.ts', import.meta.url), 'utf8'),
 importInputInvalid: readFileSync(new URL('./import-input-policy.ts', import.meta.url), 'utf8'),
 openCanvasBeforeImageImport: app,
 devModeReadOnly: app, devModeCannotImportImages: app,
 eyedropperLockedTarget: colorPicker, eyedropperUnsupportedTarget: colorPicker, eyedropperReadOnly: colorPicker, eyedropperAppliedVariable: colorPicker,
 eyedropperColorBound: colorPicker, eyedropperBindUnavailable: colorPicker, eyedropperNoReference: colorPicker,
 saveBlockedObserver: readFileSync(new URL('./desktop-session.ts', import.meta.url), 'utf8'),
 saveBlockedReadonlyFile: readFileSync(new URL('./desktop-session.ts', import.meta.url), 'utf8'),
 instanceDetachHint: readFileSync(new URL('./Canvas.tsx', import.meta.url), 'utf8'),
 repeatInstanceProtected: readFileSync(new URL('./repeat-transforms.ts', import.meta.url), 'utf8'),
 sketchLibrarySourceUnavailable: libraryWorkspace, sketchLibraryWorkspaceUnavailable: libraryWorkspace,
 sketchLibraryImported: libraryOperations, sketchLibraryUpdated: libraryOperations,
 sketchLibraryImportFailed: libraryOperations, sketchLibraryUninstallFailed: libraryOperations,
 sketchDetachConfirmationUnavailable: sketchDetach, sketchPageDeleteConfirmationUnavailable: sketchDetach, sketchPageDeleteChanged: sketchDetach, sketchPageDependencyChanged: sketchDetach,
 sizingSetToFixed: readFileSync(new URL('./layout-sizing.ts', import.meta.url), 'utf8'),
 pdfFramesExported: readFileSync(new URL('./ExportFramesPdfDialog.tsx', import.meta.url), 'utf8'),
 textPathRequiresContinuousPath: readFileSync(new URL('./utility-tools.tsx', import.meta.url), 'utf8'),
 bitmapEditLayerRequired: readFileSync(new URL('./PaintEditor.tsx', import.meta.url), 'utf8'),
 imageReduceReadOnly: commands, imageReduceNoImages: commands, imageReduceSelectLayers: commands,
 groupTintConvertBlocked: figmaContainerCommands, lockedLayerEditBlocked: figmaContainerCommands,
 prototypeNoFrames: app,
 vectorCornerCannotPreserve: readFileSync(new URL('./vector-edit-gestures.ts', import.meta.url), 'utf8'),
}
test.each(Object.keys(sources) as OperationStatus['key'][])('explicit producer %s localizes only tagged display; raw diagnostic/history APIs remain raw', key => {
 expect(sources[key]).toContain(`'${key}'`)
 const raw = '作者原文 <>& 已复制属性', error = '原错误 /file:文件 <>&'
 const status = { key, error, count: 3, limit: 5, pageName: 'Page <>&', commandId: 'set-tool-not-real' } as OperationStatus
 const tagged = { raw, status }
 expect(operationStatusText(raw, tagged, 'zh-CN')).toBe(raw)
 expect(operationStatusText(raw, undefined, 'en')).toBe(raw)
 const translated = operationStatusText(raw, tagged, 'en')
 if (key === 'toolUnavailable') expect(translated).toBe(raw) // Unknown registry entry is not invented.
 else expect(translated).not.toBe(raw)
 if (key.endsWith('Failed') || ['saveFailedCanvasRetained','kernelStartupFailed','recoveryFailedAutosavePaused','closeFailedDocumentRetained','workspaceSwitchFailedDocumentRetained','operationFailedCanvasRetained'].includes(key)) expect(translated).toContain(error)
})
test('raw failure/author boundaries stay explicit and errors are never globally translated', () => {
 expect(app).toContain("if (cancelled) editor.notify('图片导入期间画布已变化，请重新导入')")
 expect(app).toContain('diagnostics.every(diagnostic => diagnostic.fail(error) === ImportFailure.cancelled)')
 expect(app).toContain('setStartupError(`设计内核载入失败：${String(e)}`)')
 expect(fonts).toContain('return emptyResult(editor.state.message)')
 expect(commands).toContain('未知工具命令 ${command}')
 expect(appStatus).toContain('const statusMessage = operationStatusText(s.message, s.messagePresentation, locale)')
 expect(appStatus).toContain('{pageMoveFeedback ? statusMessage : translateProfessional(canvasStatusLabel(statusMessage), locale)}')
})

test('multi-file drops use the batch opener without the obsolete single-file rejection', () => {
 expect(app).toContain('await openDroppedDesignBatch(decision.indexes.map(index => files[index]), skipped)')
 expect(app).not.toContain("'singleDesignFileRequired'")
})
