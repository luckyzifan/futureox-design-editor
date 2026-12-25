import { requestSettingsSection } from './settings-section'
import { copySketchLayerIds } from './sketch-plugin-actions'
import { utf8ByteLength } from './shared/encoding'
import { applyCanvasBoldItalicToggle } from './font-style-toggle'
import { requestTextLinkDialog } from './TextLinkDialog'
import { editableNetwork } from './editable-network'
import { deleteSketchSelection, detachSketchSymbols } from './sketch-detach'
import { autoLinkLabel } from './sketch-auto-link'
import { ownedPropertyPreviewTarget } from './property-preview'
import { beginEditorAction } from './editor-action-route'
import { CanvasAction, ActionSource, ActionOutcome, ActionReason, type ActionSourceCode } from './canvas-action-diagnostics'
import {
  PROPERTY_PREFIX,
  copyProperties,
  readProperties,
  readSelectiveSourceFromGraph,
  pasteProperties,
  pasteSelectiveProperties,
  pasteImageAsFill,
  type PropertyClipboardPacket,
  type PropertyKind,
} from './property-clipboard'
import {
  isSketchSelectivePasteCommand,
  sketchSelectivePasteCommandIds,
  sketchSelectivePasteSpecs,
  type SketchSelectivePasteCommand,
} from './sketch-selective-paste'
import {
  canReduceFileSize,
  canReduceImageSize,
  isSketchImageCommand,
  replaceImageWithFill,
  requestReduceSizeDialog,
  requestRemoveBackgroundSheet,
  requestReplaceImagePicker,
  sketchImageCommandIds,
  trimImageTransparency,
  type SketchImageCommand,
} from './sketch-image-commands'
import {
  editSketchSharedStyle,
  isSketchSharedStyleCommand,
  sketchSharedStyleCommandIds,
  type SketchSharedStyleCommand,
} from './sketch-text-style'
import {
  editSketchCorners,
  isSketchCornerCommand,
  sketchCornerCommandIds,
  type SketchCornerCommand,
} from './sketch-corner-commands'
import {
  isSketchSizingCommand,
  sizeSelectionToFill,
  sketchSizingCommandIds,
  type SketchSizingCommand,
} from './sketch-sizing-commands'
import { toggleSketchThumbnail } from './sketch-thumbnail'
import { applyLastBatchRename, requestBatchRename } from './batch-rename-session'
import {activateTool} from './tool-activation'
import { armSketchShapePreset, clearSketchShapePreset, isSketchShapeToolPreset } from './sketch-shape-tool-presets'
import { modalOwnsKeyboard, editableOwnsKeyboard } from './modal-keyboard'
import { requestSketchSelectionReplacement, sketchReplaceCommands } from './sketch-replace-selection'
import { requestSketchSymbolDialog } from './sketch-symbol'
import { requestMakeGrid } from './sketch-make-grid'
import { markSketchSvgGraphic } from './sketch-graphic'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { requestLayoutSuggestion } from './layout-suggestion-request'
import { requestExportSelected } from './export-request'
import { requestCheckDesigns } from './check-designs-request'
import { toggleMultiEditVariants } from './multi-edit-variants'
import { rememberDetachedLibraryComponents } from './design-system'
import { requestSketchGridDialog, sketchLayoutShown } from './sketch-canvas-grids'
import { detach, pushInstanceChanges, resetInstance } from './components'
import { requestRotateCopies } from './sketch-rotate-copies'
import { finishImageCropEdit, requestPlaceImagePicker } from './image-editing'
import { readPngDensityScaleFromDataUrl } from './image-import'
import { reportImportWarnings } from './import-warnings-bus'
import { convertSelectionToHotspot, removePrototypeLinks, setSketchNavigation, sketchWireSources, setPrototypeStart } from './sketch-prototype-actions'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import type { Editor } from './engine'
import { requestImageAssistant } from './design-ai/image-assistant-session'
import { desktopBridge, type DesktopClipboard } from './desktop'
import { assertClipboardSize as assertSize, CLIPBOARD_TEXT_PREFIX as TEXT_PREFIX, readEditorClipboard as readClipboard, writeWebGraphClipboard } from './clipboard-adapter'
import { internalPageIds, pageDivider } from './fig-document'
import { commitPendingEdits, pendingEditOwnsTarget } from './pending-edits'
import { applySketchDataMenu, detachSketchData, refreshSketchData } from './sketch-data'
import { detachTextPath, linkTextPathToSource } from './text-path-link'
import { requestQuadTransform } from './quad-transform-session'
import { canvasText } from './canvas-interface-messages'
import { filterEffectRows, removePaintRow } from './paint-row-clipboard'
import { blank, defaultSizing, defaultTextStyle, effect, node, paint, sketchDefaultStroke, stroke, container, type Bounds, type Constraints, type DesignNode, type DesignDocument, type Point } from './model'
import { canAddSketchEffect } from './blur-settings'
import { createGlassEffect, prepareGlassFill } from './GlassEffectPanel'
import { canUseSketchFade, defaultSketchFade } from './sketch-shared-fade'
import { setSelectionFillRule } from './vector-fill-rule'
import { collectVectorEditTargets } from './vector-multi-edit'
import { applyMaskImage, canApplyMaskImage } from './sketch-mask-actions'
import { cloneValue } from './draft'
import { clearStyleStack } from './style-stack'
import { lockedSelectionIds, sketchSelectionCommands } from './canvas-menu-model'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { isNamedMaskGroup, setMaskMode } from './mask-mode'
import { deleteAndHealSelection, joinFigmaVectorEndpoints, requestFigmaVectorOperation, smoothJoinSelection, splitVectorSelection } from './figma-vector-menu'
import { moveSketchLayersToFrame, promoteSketchLayers } from './sketch-hierarchy-commands'
import { allowSketchLayerRename, sketchComponentAction } from './sketch-variants'
import { figmaDefaultStyle, sketchDefaultStyle } from './sketch-default-style'
import { canChangeSketchContainer, SKETCH_SECTION_PADDING } from './sketch-sections'
import { arrangePatches, type ArrangeCommand } from './align-engine'
import { applyNodeSizing, sketchRelativeRatio } from './layout-sizing'
import { changeSketchContainerType, convertPageGroupsToFrames } from './sketch-container-commands'
import { isMultiFrameSelection, multiFrameLocalTransform } from './multi-edit'
import { requestSketchSend, sendCommands, type SendCommand } from './sketch-send'
import { chooseSmartLayout, editSmartLayout, isSmartLayoutCommand, smartLayoutCommandIds, type SmartLayoutCommand } from './sketch-smart-layout-menu'
import { editSketchPrototype, isSketchPrototypeEdit, sketchPrototypeEditIds, type SketchPrototypeEdit } from './sketch-prototype-menu'
import { editSketchStack, isSketchStackCommand, sketchStackCommandIds, type SketchStackCommand } from './sketch-stack-commands'
import { fitBounds, fitSelectedBounds, fitSelectionWithHandles, fitSketchTopLevelFrameBounds, worldToScreen, zoomAt, zoomStep, type CanvasCamera } from './canvas-camera'
import { animateCanvasCamera } from './canvas-camera-animation'
export { cancelCanvasCameraAnimation } from './canvas-camera-animation'
import { recordSketchCanvasPosition, takeSketchCanvasPosition } from './sketch-zoom-back'
import { jumpFrame, stepSketchFrame, jumpPage, jumpToNode, selectedTopLevelFrameBounds } from './canvas-navigation'
import { togglePrototypeTab } from './prototype-chrome'
import { allParents, around, apply, bounds, boxPoints, hiddenActiveMaskSelectionEntry, intersectBounds, inverse, multiply, scene, unionBounds, worldMatrix, type SceneEntry } from './geometry'
import { selectionMemberCorners, selectionOutlineMembers, sharedRotationFrame } from './selection-outline'
import { selectionHandles } from './selection-handles'
import { SELECTION_HANDLE_PX } from './selection-blue'
import { selectionChromeChipWidth } from './canvas-measurements'
import { selectionSizeLabel } from './selection-size-label'
import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import { selectionPivotWorld, selectionRotationCenterWorld } from './selection-pivot'
import { sketchAutoPin } from './sketch-auto-pin'
import { syncSketchUnpinnedAxes } from './layout-constraints'
import { swapSelectionPaints, toggleSketchPaintVisibility } from './sketch-paint-commands'
import { canFitFrameContents, editableFrameCrop, frameCropPatches } from './selection-properties'
import { interfacePreference, type UiMode } from './interface-preference'
import { figmaDevMode } from './figma-dev-mode'
import { isActiveSiblingMask } from './mask-crop'
import { hasSketchSmartLayout } from './page-edit-scope'
import { SKETCH_RULER_SIZE } from './sketch-layout-metrics'
import { interactivePath } from './selection-hierarchy'
import { applySelectionUnwrap, applySelectionWrap, configureSelectionWrapper, prepareSelectionUnwrap, prepareSelectionWrap } from './commands/selection-command'
import {querySelection,type SelectionQuery} from './selection-queries'
import { dimensionNudgeCommands, isDimensionNudgeCommand, nudgeSelectionDimensions, selectAllCanvasIds, selectAllForceCanvasIds, selectTopLevelCanvasIds, type DimensionNudgeCommand } from './canvas-workflow-shortcuts'
import { activateDocumentFonts } from './kernel/picking'
import { applyPasteOverPlan, planPasteOverSelection } from './paste-over-selection'
import { getShortcutProfile } from './shortcut-preference'
import {
  alignSelection, alignmentCommandIds, alignmentCommands, isAlignmentCommand, isSketchFrameAlignment,
  sketchFrameAlignmentIds, sketchFrameAlignments, tidySelection, type AlignmentCommand, type SketchFrameAlignmentCommand,
} from './alignment-availability'
import { isSketchBooleanCommand, sketchBooleanCommands, sketchBooleanCommandIds, type SketchBooleanCommand } from './sketch-boolean-commands'
import { closeSelectionPath, joinSelectionPaths, openSelectionPath, reversePathDirection, reverseSelectionPath } from './sketch-path-commands'
import { flattenSelectionToBitmap, sketchConvertToOutlines } from './sketch-flatten-bitmap'
import { requestBitmapEdit, resizeSelectionToOriginalSize } from './bitmap-pixel-edit'
import { guidesLockedPreference, resetRulerOrigin } from './guides-preferences'
import { requestPrintDialog } from './print-request'
import { visitSketchSource } from './sketch-library-links'
import { componentSourceId, containingSymbolId } from './component-navigation'
import { applyCanvasTextFormatShortcut, isCanvasRichTextToggle } from './editor-shortcuts'
import { applyFigmaTextShortcut, figmaTextCommands, isFigmaTextCommand, type FigmaTextCommand } from './figma-text-shortcuts'
import {
  editSketchTypography, isSketchTypographyCommand, isTypographyCommand, requestInlineRichTextPaste,
  requestInlineTypography, requestTypographyInspector, sketchTypographyCommands, type SketchTypographyCommand,
} from './sketch-typography'
import { applyWholeTextStyle, styleTextRange } from './text'
import { parseClipboardRichText, richTextRunPatch } from './rich-text-paste'
import { sourceFonts, storeRemappedSourceFonts } from './font-matching'
import { shortcutPlatform, type ShortcutProfile } from './shortcut-profiles'

import { toolForCommand, unavailableReason, TOOL_COMMANDS } from './tool-registry'

export function isSketchRoundedRectangleMode(editor: Editor): boolean {
  return isSketchShapeToolPreset(editor, 'rounded-rectangle')
}
export function clearSketchRoundedRectangleMode(editor: Editor): void {
  if (isSketchRoundedRectangleMode(editor)) clearSketchShapePreset(editor)
}
// Sketch's Insert/Shape menu lists Triangle next to the polygon and rounded
// rectangle presets. Both are drag-to-draw tools in native Sketch, so the
// preset rides on the tool activation instead of placing a default-size layer.
export function isSketchTriangleMode(editor: Editor): boolean {
  return isSketchShapeToolPreset(editor, 'triangle')
}
export function clearSketchTriangleMode(editor: Editor): void {
  if (isSketchTriangleMode(editor)) clearSketchShapePreset(editor)
}
export async function armSketchShapeTool(editor: Editor, kind: 'triangle' | 'rounded-rectangle'): Promise<boolean> {
  clearSketchShapePreset(editor)
  if (editor.state.busy || editor.interactionActive) return false
  const tool: import('./engine').Tool = kind === 'triangle' ? 'polygon' : 'rectangle'
  await activateTool(editor, tool)
  if (editor.state.tool !== tool) return false
  armSketchShapePreset(editor, kind)
  return true
}

export type SetToolCommand = `set-tool-${string}`
type SketchPixelCommand = 'fit-pixel-bounds' | 'round-to-pixel'
export type SketchStyleCommandId = 'style-add-tint' | 'style-add-fill' | 'style-add-border' | 'style-add-shadow' | 'style-add-inner-shadow'
  | 'style-move-fills-to-tints' | 'style-copy-fills-to-tints' | 'style-set-default-style' | 'sketch-remove-unused-styles'
export const sketchStyleCommandIds: readonly SketchStyleCommandId[] = ['style-add-tint', 'style-add-fill', 'style-add-border', 'style-add-shadow', 'style-add-inner-shadow',
  'style-move-fills-to-tints', 'style-copy-fills-to-tints', 'style-set-default-style', 'sketch-remove-unused-styles']
type SketchLayerMenuCommand = 'sketch-clip-content'
  | 'pin-left' | 'pin-right' | 'pin-top' | 'pin-bottom' | 'pin-all' | 'pin-none' | 'reset-pins'
  | 'sketch-width-fixed' | 'sketch-width-fit' | 'sketch-width-fill' | 'sketch-width-relative'
  | 'sketch-height-fixed' | 'sketch-height-fit' | 'sketch-height-fill' | 'sketch-height-relative'
type SketchStyleEffectCommand = 'sketch-add-fade' | 'sketch-add-glass' | 'sketch-add-layer-blur' | 'sketch-add-background-blur' | 'sketch-add-motion-zoom-blur'
type VectorFillRuleCommand = 'fill-rule-evenodd' | 'fill-rule-nonzero'
type FigmaDesktopMenuCommand = 'figma-show-comments' | 'toggle-mask-outlines' | 'accessibility-settings' | 'nudge-amount' | 'sketch-text-on-path' | 'detach-text-on-path' | 'go-to-main-component' | 'suggest-auto-layout' | 'copy-link' | 'reset-instance' | 'push-instance-changes' | 'combine-variants' | 'export-selected' | 'toggle-layout-grids' | 'toggle-rulers' | 'toggle-lock-guides' | 'reset-ruler-origin' | 'page-setup' | 'print-document' | 'resize-to-original-size' | 'edit-bitmap' | 'toggle-visibility' | 'toggle-lock' | 'tidy-up' | 'text-bold' | 'text-italic' | 'text-underline' | 'text-strikethrough' | 'text-align-left' | 'text-align-center' | 'text-align-right' | 'text-align-justify' | 'simplify-vector' | 'offset-vector' | 'smooth-join' | 'delete-and-heal' | 'split-vector' | 'check-designs' | 'toggle-multi-edit-variants'
  | 'pack-horizontal' | 'pack-vertical'
  | 'distribute-left' | 'distribute-horizontal-centers' | 'distribute-right'
  | 'distribute-top' | 'distribute-vertical-centers' | 'distribute-bottom'
  | 'select-none' | 'copy-as-text' | 'set-default-properties'
  | 'convert-frame' | 'convert-group'
  | 'figma-width-hug' | 'figma-width-fill' | 'figma-height-hug' | 'figma-height-fill'
  | 'toggle-aspect-ratio-lock' | 'hide-other-layers'
  | 'text-direction-ltr' | 'text-direction-rtl' | 'text-create-link'
  | 'toggle-show-slices' | 'toggle-frame-outlines'
  | 'toggle-keep-tool-selected' | 'toggle-right-click-pan'
const sketchMenuCommands = [
  'edit-parent-component',
  'decrease-font-size',
  'decrease-font-weight',
  'decrease-letter-spacing',
  'decrease-line-height',
  'increase-font-size',
  'increase-font-weight',
  'increase-letter-spacing',
  'increase-line-height',
  'rename-all',
  'rename-with-last-format',
  'sketch-refresh-data',
  'sketch-detach-data',
  'sketch-transform',
  'sketch-grid-settings',
  'sketch-hide-grids',
  'sketch-layout-settings',
  'text-align-bottom',
  'text-align-middle',
  'text-align-top',
  'text-bullet-list',
  'text-case-lower',
  'text-case-none',
  'text-case-upper',
  'text-change-typeface',
  'text-kern-default',
  'text-list-none',
  'text-numbered-list',
  'toggle-layout-guides',
  'toggle-overview',
  'toggle-text-direction',
  'toggle-text-underline',
] as const
export type EditorCommand =
  | SendCommand
  | FigmaTextCommand
  | SketchTypographyCommand
  | SketchSelectivePasteCommand
  | SketchImageCommand
  | SketchSharedStyleCommand
  | SketchCornerCommand
  | SketchSizingCommand
  | SketchLayerMenuCommand
  | 'toggle-ui'
  | 'minimize-ui'
  | 'paste-properties-no-corners'
  | 'paste-as-rich-text'
  | 'duplicate-without-interactions'
  | 'sketch-set-thumbnail'
  | 'sketch-detach-all-contents' | `sketch-insert-data:${string}` | `sketch-populate-data:${string}` | SketchPrototypeEdit | 'sketch-copy-css' | 'sketch-copy-layer-id' | 'copy-as-css' | 'copy-as-tailwind' | 'copy-as-swiftui' | 'copy-as-compose' | 'copy-as-design-layers' | typeof sketchReplaceCommands[number] | FigmaDesktopMenuCommand | SketchPixelCommand | SketchStyleEffectCommand | SketchStyleCommandId | 'convert-groups-to-frames' | VectorFillRuleCommand | SketchBooleanCommand | AlignmentCommand | SketchFrameAlignmentCommand | SketchStackCommand | SmartLayoutCommand | 'sketch-toggle-smart-layout-pause' | 'sketch-choose-smart-layout' | 'sketch-toggle-template' | 'sketch-container-frame' | 'sketch-container-graphic' | 'sketch-container-group' | 'sketch-container-section' | 'section-selection' | 'sketch-move-to-frame' | 'sketch-move-up' | 'sketch-move-to-top' | 'select-children' | 'select-parent' | 'sketch-mask-outline' | 'sketch-mask-alpha' | 'bake-repeat' | 'tidy-selection' | 'rotate-180' | 'rotate-90-left' | 'rotate-90-right' | 'toggle-grid' | 'ignore-underlying-mask' | 'open-path' | 'toggle-text-bold' | 'toggle-text-italic' | 'toggle-text-strikethrough' | 'toggle-left-sidebar' | 'toggle-right-inspector' | 'toggle-both-sidebars' | 'sketch-design-tab' | 'sketch-prototype-tab' | 'graphic-selection' | 'edit-frame-bounds' | 'edit-selection' | 'close-path' | 'join-paths' | 'reverse-order' | 'select-containing-symbol' | 'toggle-outlines' | 'toggle-pixel-grid' | 'toggle-pixel-preview' | 'toggle-pixel-snapping' | DimensionNudgeCommand | 'copy-properties'|'paste-properties'|'copy-fills'|'copy-strokes'|'copy-effects' | SetToolCommand | `select-${SelectionQuery}` | 'rename' | 'new-page' | 'make-grid' | 'rotate-copies' | 'place-image' | 'sketch-create-interaction' | 'sketch-link-back' | 'sketch-auto-link-right' | 'set-prototype-start' | 'convert-to-hotspot' | 'remove-prototype-links' | 'frame-selection' | 'auto-layout' | 'remove-auto-layout' | 'auto-pin-contents' | 'auto-pin-selection' | 'create-component' | 'detach-instance' | 'mask-selection' | 'mask-image' | 'convert-section' | 'move-to-page' | 'copy-as-png' | 'copy-as-svg' | 'copy-as-html' | 'undo' | 'redo' | 'copy' | 'cut' | 'paste' | 'paste-to-replace' | 'paste-in-place' | 'paste-over-selection' | 'paste-here' | 'delete' | 'duplicate' | 'duplicate-behind' | 'group' | 'ungroup' | 'select-all' | 'select-all-force' | 'select-all-top-level' | 'zoom-in' | 'zoom-out' | 'zoom-100' | 'zoom-fit' | 'zoom-selection' | 'zoom-top-level-frame' | 'zoom-next-frame' | 'zoom-previous-frame' | 'next-page' | 'previous-page' | 'eraser-or-prototype' | 'jump-to-node' | 'center-selection' | 'fit-frame-content' | 'flip-horizontal' | 'flip-vertical' | 'bring-to-front' | 'send-to-back' | 'bring-forward' | 'send-backward' | 'lock-selection' | 'unlock-selection' | 'hide-selection' | 'show-selection' | 'outline-stroke' | 'flatten' | 'flatten-to-bitmap' | 'convert-vector' | 'remove-stroke' | 'remove-fill' | 'swap-fills-and-strokes' | 'toggle-sketch-borders' | 'toggle-sketch-fills' | typeof sketchMenuCommands[number] | 'toggle-rotation-origin' | 'image-expand' | 'image-vectorize'
export const editorCommands: readonly EditorCommand[] = [...sketchStyleCommandIds, 'sketch-clip-content',
  'pin-left', 'pin-right', 'pin-top', 'pin-bottom', 'pin-all', 'pin-none', 'reset-pins',
  'toggle-mask-outlines', 'accessibility-settings', 'nudge-amount', 'sketch-text-on-path', 'detach-text-on-path',
  'sketch-width-fixed', 'sketch-width-fit', 'sketch-width-fill', 'sketch-width-relative',
  'sketch-height-fixed', 'sketch-height-fit', 'sketch-height-fill', 'sketch-height-relative',
  'toggle-ui', 'minimize-ui', 'convert-groups-to-frames', 'sketch-detach-all-contents','sketch-copy-layer-id',...dimensionNudgeCommands,'bake-repeat','fit-pixel-bounds','round-to-pixel','sketch-add-fade','sketch-add-glass','sketch-add-layer-blur','sketch-add-background-blur','sketch-add-motion-zoom-blur','fill-rule-evenodd','fill-rule-nonzero','copy-properties','paste-properties','paste-properties-no-corners','paste-as-rich-text',...sketchSelectivePasteCommandIds,'duplicate-without-interactions',...sketchImageCommandIds,...sketchSharedStyleCommandIds,...sketchCornerCommandIds,...sketchSizingCommandIds,'sketch-set-thumbnail','copy-fills','copy-strokes','copy-effects',...(['fill','stroke','effect','text','font','instance','variant','properties','matching','inverse'] as const).map(q=>`select-${q}` as const), ...TOOL_COMMANDS.map((c) => `set-tool-${c.id.slice(9)}` as const).filter((v, i, a) => a.indexOf(v) === i), 'rename','frame-selection','auto-layout','remove-auto-layout','create-component','go-to-main-component','suggest-auto-layout','copy-link','reset-instance','push-instance-changes','combine-variants','export-selected','detach-instance','mask-selection','mask-image','convert-section','move-to-page','copy-as-png','copy-as-svg','copy-as-html','copy-as-tailwind','copy-as-swiftui','copy-as-compose','copy-as-design-layers','undo','redo','copy','cut','paste','paste-to-replace','paste-in-place','paste-over-selection','paste-here','delete','duplicate','group','ungroup','select-all','zoom-in','zoom-out','zoom-100','zoom-fit','zoom-selection','center-selection','flip-horizontal','flip-vertical','rotate-180','rotate-90-left','rotate-90-right','bring-to-front','send-to-back','bring-forward','send-backward','lock-selection','unlock-selection','hide-selection','show-selection','outline-stroke','flatten','flatten-to-bitmap','convert-vector','new-page','zoom-next-frame','zoom-previous-frame','next-page','previous-page','eraser-or-prototype','jump-to-node','fit-frame-content','graphic-selection','edit-frame-bounds','edit-selection','close-path','open-path','join-paths','smooth-join','delete-and-heal','split-vector','simplify-vector','offset-vector','reverse-order','select-containing-symbol','toggle-outlines','toggle-pixel-grid','toggle-pixel-preview','toggle-pixel-snapping','toggle-grid','toggle-layout-grids','toggle-rulers','toggle-lock-guides','reset-ruler-origin','page-setup','print-document','resize-to-original-size','edit-bitmap','toggle-visibility','toggle-lock','tidy-up','text-bold','text-italic','text-underline','text-strikethrough','text-align-left','text-align-center','text-align-right','text-align-justify','ignore-underlying-mask','tidy-selection','toggle-text-bold','toggle-text-italic','toggle-text-strikethrough','toggle-left-sidebar','toggle-right-inspector','toggle-both-sidebars','sketch-design-tab','sketch-prototype-tab','remove-stroke','remove-fill', ...alignmentCommandIds, ...sketchBooleanCommandIds, 'zoom-top-level-frame', 'auto-pin-contents', 'auto-pin-selection', 'swap-fills-and-strokes', 'toggle-sketch-borders', 'toggle-sketch-fills', 'duplicate-behind', 'select-all-force', 'select-all-top-level', 'make-grid', 'rotate-copies', 'place-image', 'set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links', ...sketchFrameAlignmentIds, 'sketch-mask-outline', 'sketch-mask-alpha', ...sketchStackCommandIds, 'sketch-move-up', 'sketch-move-to-top', 'select-children', 'select-parent', ...smartLayoutCommandIds, 'sketch-choose-smart-layout', 'sketch-toggle-template', 'sketch-container-frame', 'sketch-container-graphic', 'sketch-container-group', 'sketch-toggle-smart-layout-pause', 'sketch-container-section', 'section-selection', 'sketch-create-interaction', 'sketch-link-back', 'sketch-auto-link-right', 'sketch-move-to-frame', ...sketchReplaceCommands, 'sketch-copy-css', 'copy-as-css', ...sketchPrototypeEditIds, ...sendCommands, ...sketchMenuCommands, ...figmaTextCommands, ...sketchTypographyCommands, 'toggle-rotation-origin', 'check-designs', 'toggle-multi-edit-variants', 'figma-show-comments', 'image-expand', 'image-vectorize',
  'pack-horizontal', 'pack-vertical',
  'distribute-left', 'distribute-horizontal-centers', 'distribute-right',
  'distribute-top', 'distribute-vertical-centers', 'distribute-bottom',
  'select-none', 'copy-as-text', 'set-default-properties',
  'convert-frame', 'convert-group',
  'figma-width-hug', 'figma-width-fill', 'figma-height-hug', 'figma-height-fill',
  'toggle-aspect-ratio-lock', 'hide-other-layers',
  'text-direction-ltr', 'text-direction-rtl', 'text-create-link',
  'toggle-show-slices', 'toggle-frame-outlines',
  'toggle-keep-tool-selected', 'toggle-right-click-pan']
/** Normalize the native menu/accelerator bridge at one renderer boundary.
 * Focus ownership remains in dispatchEditorCommand, not in the native host. */
export function resolveDesktopEditorCommand(name: string): EditorCommand | undefined {
  const aliases: Record<string, EditorCommand> = {
    'sketch-mask-image': 'mask-image',
    zoomIn: 'zoom-in', zoomOut: 'zoom-out', zoom100: 'zoom-100',
    'smooth-join-selection': 'smooth-join', 'delete-and-heal-selection': 'delete-and-heal',
    'simplify-vector': 'simplify-vector', 'offset-vector': 'offset-vector',
  }
  const canonical = aliases[name] ?? name
  if (/^sketch-(?:insert|populate)-data:[^\u0000-\u001f\u007f]{1,256}$/.test(canonical)) return canonical as EditorCommand
  if (/^text-feature-[A-Za-z0-9_]{1,4}$/.test(canonical)) return canonical as EditorCommand
  return editorCommands.includes(canonical as EditorCommand) ? canonical as EditorCommand : undefined
}
const copiedPackets = new WeakMap<Editor, string>()
type CutReceipt = {
  doc: Editor['state']['doc']; page: string; version: number; session: number;
  selection: string; sequence: number
}
const pendingClipboardCuts = new WeakMap<Editor, { promise: Promise<CutReceipt | undefined>; signal: AbortSignal }>()
const pendingClipboardWrites = new WeakMap<Editor, Promise<void>>()
/** The lossless packet is complete before optional cross-app SVG/PNG
 * representations are rendered or the OS clipboard write settles. A paste in
 * that window must commit this packet immediately instead of waiting for the
 * best-effort cross-app render (#5487, #5475, #5505). */
const pendingClipboardPackets = new WeakMap<Editor, string>()
const clipboardWriteSequence = new WeakMap<Editor, number>()
const clipboardWriteAbort = new WeakMap<Editor, AbortController>()
function beginClipboardWrite(editor: Editor) {
  const sequence = (clipboardWriteSequence.get(editor) ?? 0) + 1
  clipboardWriteSequence.set(editor, sequence)
  clipboardWriteAbort.get(editor)?.abort()
  const controller = new AbortController()
  clipboardWriteAbort.set(editor, controller)
  return { sequence, signal: controller.signal }
}
function cancelableClipboard<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) {
    void promise.then(() => undefined, () => undefined)
    return Promise.resolve(undefined)
  }
  return new Promise<T | undefined>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      resolve(undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}
function packet(document: DesignDocument) { return JSON.stringify({ format:'forma-nodes', version:1, document, roots:document.pages[0].children }) }
function finiteBox(box: Bounds | undefined): box is Bounds {
  return !!box && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0
}
function nodeWorldBox(editor: Editor, id: string, parents = allParents(editor.state.doc)): Bounds | undefined {
  const node = editor.state.doc.nodes[id]
  if (!node || !node.visible) return
  const matrix = worldMatrix(editor.state.doc, id, parents)
  if (node.kind === 'group') return bounds(boxPoints(fitSelectionLocalBounds(editor.state.doc, id)).map(point => apply(matrix, point)))
  return bounds([{ x: 0, y: 0 }, { x: node.width, y: 0 }, { x: 0, y: node.height }, { x: node.width, y: node.height }].map(point => apply(matrix, point)))
}
/** World bounds of the selection. Scene entries are the usual source. A box
 * that does not contain the node's world center is a local or stale box and
 * cannot be used to center a high-zoom camera: that is how a 664×707 group
 * nested in a distant frame stays off the pasteboard.
 * Empty, hidden, off-page and missing ids do not move the camera. Locked
 * layers on the current page still do: lock is not visibility. */
export function selectionCameraBox(editor: Editor): Bounds | undefined {
  const parents = allParents(editor.state.doc)
  const ids = editor.state.selection.filter(id => interactivePath(editor.state.doc, editor.state.page, id, true, parents).length > 0)
  if (!ids.length) return
  const selected = new Set(ids)
  const entries = editor.entries().filter(entry => selected.has(entry.id))
  if (entries.length < selected.size) {
    const found = new Set(entries.map(entry => entry.id))
    for (const id of ids) {
      if (found.has(id)) continue
      const entry = hiddenActiveMaskSelectionEntry(editor.state.doc, editor.state.page, id, parents)
      if (entry) { entries.push(entry); found.add(id) }
    }
  }
  const sceneBox = entries.length ? unionBounds(entries.map(entry => entryFitBounds(editor.state.doc, entry))) : undefined
  const directBoxes = ids.flatMap(id => {
    const box = nodeWorldBox(editor, id, parents)
    return box ? [box] : []
  })
  const direct = directBoxes.length ? unionBounds(directBoxes) : undefined
  if (finiteBox(sceneBox) && finiteBox(direct)) {
    const covers = directBoxes.every(box => {
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2
      return cx >= sceneBox.x - 1 && cx <= sceneBox.x + sceneBox.width + 1 &&
        cy >= sceneBox.y - 1 && cy <= sceneBox.y + sceneBox.height + 1
    })
    if (covers) return sceneBox
  }
  return finiteBox(direct) ? direct : finiteBox(sceneBox) ? sceneBox : undefined
}
// The Ghent toolbar floats over the canvas. Center in the unobscured area.
function pageCameraBox(editor: Editor): Bounds | undefined {
  const entries = editor.entries().filter(entry => entry.depth === 0)
  if (!entries.length) return undefined
  const box = unionBounds(entries.map(entry => entry.bounds))
  return finiteBox(box) ? box : undefined
}
function boundsVisibleInViewport(
  box: Bounds,
  view: { x: number; y: number; zoom: number },
  width: number,
  height: number,
  inset: number,
): boolean {
  const left = box.x * view.zoom + view.x
  const right = (box.x + box.width) * view.zoom + view.x
  const top = box.y * view.zoom + view.y
  const bottom = (box.y + box.height) * view.zoom + view.y
  const margin = Math.min(24, width * 0.1, Math.max(0, height - inset) * 0.1)
  return right > margin && left < width - margin && bottom > inset + margin && top < height - margin
}
function sketchToolbarInset(mode: UiMode) {
  if (mode !== 'sketch' || typeof document === 'undefined') return 0
  const canvas = document.querySelector('[data-testid="canvas"]')
  const header = canvas?.closest('.editor-shell:not(.chrome-minimized)')?.querySelector('.sketch-window-toolbar')
  if (!canvas || !header) return 0
  return Math.max(0, header.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top)
}
/** A mask group's visible region is clipped to its active sibling mask.
 * Scene/group bounds intentionally retain clipped-away overflow for hit tests,
 * so camera fitting intersects the clipped siblings instead. */
function maskedGroupVisibleLocalBounds(doc: DesignDocument, id: string): Bounds | null {
  const node = doc.nodes[id]
  if (!node || node.kind !== 'group' || node.booleanOperation || hasSketchSmartLayout(doc, node)) return null
  let mask: Bounds | undefined, result: Bounds | undefined, hasMask = false
  for (const childId of node.children) {
    const child = doc.nodes[childId]
    if (!child) continue
    if (isActiveSiblingMask(child)) {
      mask = bounds(boxPoints(selectionLocalBounds(doc, child.id)).map(point => apply(child.transform, point)))
      hasMask = true
      if (child.visible) result = result ? unionBounds([result, mask]) : mask
      continue
    }
    if (child.maskChain === 'break') mask = undefined
    if (!child.visible) continue
    let box: Bounds | null = bounds(boxPoints(selectionLocalBounds(doc, child.id)).map(point => apply(child.transform, point)))
    if (mask) box = intersectBounds(box, mask)
    if (box) result = result ? unionBounds([result, box]) : box
  }
  return hasMask && result ? result : null
}

function fitSelectionLocalBounds(doc: DesignDocument, id: string): Bounds {
  return maskedGroupVisibleLocalBounds(doc, id) ?? selectionLocalBounds(doc, id)
}

function entryFitBounds(doc: DesignDocument, entry: SceneEntry): Bounds {
  const local = maskedGroupVisibleLocalBounds(doc, entry.id)
  return local ? bounds(boxPoints(local).map(point => apply(entry.matrix, point))) : entry.bounds
}

function fitSelectionCorners(doc: DesignDocument, selected: readonly SceneEntry[]) {
  const spatial = selected.some(entry => [entry.id, ...entry.ancestors].some(id =>
    doc.nodes[id]?.spatial?.pose?.visible || doc.nodes[id]?.spatial?.preserve3d))
  let oriented: Point[] | null = null
  if (!spatial && selected.length === 1) {
    const entry = selected[0], local = fitSelectionLocalBounds(doc, entry.id)
    oriented = entry.matrix.every(Number.isFinite) && [local.x, local.y, local.width, local.height].every(Number.isFinite)
      ? boxPoints(local).map(point => apply(entry.matrix, point)) : null
  } else if (!spatial) {
    oriented = sharedRotationFrame(selectionOutlineMembers(doc, selected))?.corners ?? null
  }
  return oriented ?? boxPoints(unionBounds(selected.map(entry => entry.bounds)))
}
function fitFigmaEditorCamera(editor: Editor, box: Bounds, size: { width: number; height: number }, selected: readonly SceneEntry[]) {
  const canvas = typeof document === 'undefined' ? null : document.querySelector('[data-testid="canvas"]')
  const toolbar = canvas?.closest('.editor-shell')?.querySelector('.floating-toolbar')
  if (!canvas || !toolbar) return fitSelectedBounds(box, size, 'figma')
  const canvasRect = canvas.getBoundingClientRect(), toolbarRect = toolbar.getBoundingClientRect()
  if (toolbarRect.width <= 0 || toolbarRect.height <= 0 || toolbarRect.bottom <= canvasRect.top || toolbarRect.top >= canvasRect.bottom) {
    return fitSelectedBounds(box, size, 'figma')
  }
  const available = { ...size, height: size.height - Math.min(canvasRect.height, canvasRect.bottom - toolbarRect.top) }
  const view = fitSelectedBounds(box, available, 'figma')
  const controls = toolbar.querySelector('[data-testid="figma-view-tools"]')?.getBoundingClientRect()
  if (!controls || !selected.length || controls.width <= 0 || controls.height <= 0 || controls.top <= canvasRect.top || controls.top >= toolbarRect.top) return view

  const corners = fitSelectionCorners(editor.state.doc, selected)
  const projected = corners.map(({ x, y }) => ({ x: canvasRect.left + view.x + x * view.zoom, y: canvasRect.top + view.y + y * view.zoom }))
  const overlaps = (left: number, top: number, right: number, bottom: number) =>
    right > controls.left && left < controls.right && bottom > controls.top && top < controls.bottom
  const handleBlocked = projected.some(({ x, y }) =>
    overlaps(x - SELECTION_HANDLE_PX, y - SELECTION_HANDLE_PX, x + SELECTION_HANDLE_PX, y + SELECTION_HANDLE_PX))
  const selection = bounds(projected)
  const labelWidth = canvas.querySelector('[data-testid="canvas-selection-size"]')?.getBoundingClientRect().width ||
    selectionChromeChipWidth(selectionSizeLabel(null, bounds(corners)), 10) + 12
  const labelX = selection.x + selection.width / 2, labelY = selection.y + selection.height
  // Keep the standard fit clearance below the selection where its size chip sits.
  const labelBlocked = overlaps(labelX - labelWidth / 2, labelY, labelX + labelWidth / 2, labelY + 40)
  return handleBlocked || labelBlocked
    ? fitSelectedBounds(box, { ...size, height: size.height - (canvasRect.bottom - controls.top) }, 'figma')
    : view
}

function fitSketchEditorSelection(editor: Editor, box: Bounds, size: { width: number; height: number },
  selected: readonly SceneEntry[], view: CanvasCamera, toolbarInset: number): CanvasCamera {
  const { doc, tool } = editor.state
  if (!['select', 'multiselect', 'scale'].includes(tool) || selected.some(entry => entry.locked)) return view
  const canvas = typeof document === 'undefined' ? null : document.querySelector('[data-testid="canvas"]')
  const window = canvas?.ownerDocument.defaultView
  const rect = canvas?.getBoundingClientRect()
  if (!canvas || !window || !rect?.width || !rect.height) return view

  const ruler = editor.state.rulers ? SKETCH_RULER_SIZE : 0
  const x = Math.max(0, -rect.left) + ruler
  const y = Math.max(0, -rect.top, toolbarInset + ruler)
  const vertical = canvas.querySelector('.canvas-scrollbar.vertical')?.getBoundingClientRect()
  const horizontal = canvas.querySelector('.canvas-scrollbar.horizontal')?.getBoundingClientRect()
  const right = Math.min(size.width, window.innerWidth - rect.left, vertical?.width ? vertical.left - rect.left : Infinity)
  const bottom = Math.min(size.height, window.innerHeight - rect.top, horizontal?.height ? horizontal.top - rect.top : Infinity)
  const viewport = { x, y, width: right - x, height: bottom - y }
  const corners = fitSelectionCorners(doc, selected)
  const rotate = tool !== 'scale' && !selected.some(entry => doc.nodes[entry.id]?.kind === 'section')
  const handleBoxes = (camera: CanvasCamera) => selectionHandles(corners, camera.zoom).map(handle => {
    const points = rotate ? [...handle.rotatePoints, ...handle.resizePoints] : handle.resizePoints
    return bounds(points.map(point => worldToScreen(camera, point)))
  })
  const original = handleBoxes(view)
  const grips = unionBounds(original)
  const fit = fitSelectionWithHandles(box, view, viewport, grips)
  const shown = fit === view ? original : handleBoxes(fit)

  // Source and import cards float above the canvas independently of the toolbar.
  // Reserve their actual height only when a fitted handle would touch a card.
  let unobstructedTop = y
  for (const card of canvas.closest('.canvas-workspace')?.querySelectorAll('.import-notice, .source-status-card') ?? []) {
    const notice = card.getBoundingClientRect()
    if (!notice.width || !notice.height) continue
    const style = window.getComputedStyle(card)
    if (style.visibility === 'hidden' || style.pointerEvents === 'none') continue
    if (shown.some(handle => rect.left + handle.x < notice.right &&
        rect.left + handle.x + handle.width > notice.left &&
        rect.top + handle.y < notice.bottom && rect.top + handle.y + handle.height > notice.top))
      unobstructedTop = Math.max(unobstructedTop, notice.bottom - rect.top)
  }
  return unobstructedTop === y ? fit : fitSelectionWithHandles(box, view,
    { ...viewport, y: unobstructedTop, height: bottom - unobstructedTop }, grips)
}

const editorSourceFitBounds = new WeakMap<Editor, Bounds>()
/** Read-only large-document overview owns a blank Editor document; register
 * the active source page's artboard bounds so fit commands frame that page
 * instead of falling back to an empty document camera. */
export function setEditorSourceFitBounds(editor: Editor, bounds: Bounds | undefined) {
  if (bounds) editorSourceFitBounds.set(editor, bounds)
  else editorSourceFitBounds.delete(editor)
}

export function fitEditorCamera(editor: Editor, size: { width: number; height: number }, onlySelection: boolean, uiMode: UiMode, animate = false) {
  const sourceBounds = editorSourceFitBounds.get(editor)
  if (sourceBounds) {
    const target = fitBounds(sourceBounds, size)
    if (animate && animateCanvasCamera(editor, target)) return
    editor.setViewFromCommand(target)
    return
  }
  const selected = new Set(editor.state.selection)
  const sceneEntries = editor.entries()
  const visibleSelection = onlySelection ? scene(editor.state.doc, editor.state.page, undefined, true).filter(entry => selected.has(entry.id)) : []
  const entries = onlySelection ? visibleSelection : sceneEntries.filter(entry => entry.depth === 0)
  if (onlySelection) {
    const found = new Set(entries.map(entry => entry.id))
    for (const id of selected) {
      if (found.has(id)) continue
      const entry = hiddenActiveMaskSelectionEntry(editor.state.doc, editor.state.page, id)
      if (entry) { entries.push(entry); found.add(id) }
    }
  }
  if (!entries.length) return
  const box = onlySelection
    ? unionBounds(entries.map(entry => entryFitBounds(editor.state.doc, entry)))
    : unionBounds(entries.map(entry => entry.bounds))
  const apply = (target: CanvasCamera) => {
    if (onlySelection) {
      // A tiny backdrop can sample far outside its geometry. Keep its three-radius
      // support within half the short viewport edge and at most 1024 device pixels
      // per side for automatic fits. Preserve the toolbar-adjusted anchor. This
      // is camera framing only, never a renderer admission or quality decision.
      let support = 0
      for (const entry of entries) {
        const [a, b, c, d] = entry.matrix
        let radius = 0
        for (const effect of editor.state.doc.nodes[entry.id].effects)
          if (effect.visible && effect.kind === 'background-blur') radius += effect.radius
        support = Math.max(support, 3 * radius * Math.max(Math.hypot(a, b), Math.hypot(c, d)))
      }
      const margin = Math.min(size.width / 2, size.height / 2, 1024 / (globalThis.devicePixelRatio || 1))
      if (support > 0 && support * target.zoom > margin)
        target = zoomAt(target, margin / support, worldToScreen(target, { x: box.x + box.width / 2, y: box.y + box.height / 2 }))
    }
    if (animate && animateCanvasCamera(editor, target)) return
    editor.setViewFromCommand(target)
  }
  if (uiMode === 'figma') {
    apply(fitFigmaEditorCamera(editor, box, size, onlySelection ? entries : []))
    return
  }
  const inset = sketchToolbarInset(uiMode)
  const fitted = fitSelectedBounds(box, { ...size, height: size.height - inset }, uiMode)
  const view = { ...fitted, y: fitted.y + inset }
  apply(onlySelection ? fitSketchEditorSelection(editor, box, size, entries, view, inset) : view)
}

type PaintStack = 'fills' | 'strokes'
function nodeHasRemovablePaint(node: DesignNode | undefined, stack: PaintStack): boolean {
  return !!node && (node[stack].length > 0 || node.styleRefs?.[stack] !== undefined)
}
export function convertFigmaContainerType(editor: Editor, targetKind: 'frame' | 'group' | 'section') {
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
  const before = editor.state.doc
  const containerParents = editor.parentMap(before)
  const en = interfacePreference.getSnapshot().locale === 'en'
  const defaultNames: Record<'frame' | 'group' | 'section', readonly string[]> = {
    frame: ['画框', '画板', 'Frame', 'Artboard'],
    group: ['编组', 'Group'],
    section: ['分区', 'Section'],
  }
  const label = targetKind === 'section' ? '转换为分区' : targetKind === 'frame' ? '转换为画框' : '转换为编组'
  editor.update(editor.topSelection(), n => {
    const parentId = containerParents.get(n.id)
    const parentNode = parentId ? before.nodes[parentId] : undefined
    if (n.kind === targetKind || !canChangeSketchContainer(before, n, parentNode, targetKind)) return
    const prevKind = n.kind as 'frame' | 'group' | 'section'
    if (defaultNames[prevKind]?.includes(n.name)) {
      n.name = targetKind === 'section' ? (en ? 'Section' : '分区') : targetKind === 'frame' ? (en ? 'Frame' : '画框') : (en ? 'Group' : '编组')
    }
    n.kind = targetKind
    delete n.graphic
    if (targetKind === 'section' || targetKind === 'group') {
      delete n.layout
      if (n.sizing && (n.sizing.width === 'hug' || n.sizing.height === 'hug')) {
        n.sizing = {
          ...n.sizing,
          width: n.sizing.width === 'hug' ? 'fixed' : n.sizing.width,
          height: n.sizing.height === 'hug' ? 'fixed' : n.sizing.height,
        }
      }
      delete n.layoutGrid
      delete n.layoutGrids
      delete n.prototypeOverflow
      delete n.sketchTemplate
      delete n.spatial
    }
    if (targetKind === 'group') {
      n.clip = false
      delete n.devStatus
      delete n.guides
      delete n.strokeWeights
      n.fills = []
      n.strokes = []
    }
  }, label)
}

export async function dispatchEditorCommand(editor: Editor, command: EditorCommand, options: {
  worldPoint?: Point
  pageId?: string
  nodeId?: string
  zoomAnchor?: Point
  shortcutProfile?: ShortcutProfile
  actionSource?: ActionSourceCode
  preserveFrameContents?: boolean
  fitAxes?: readonly ('width' | 'height')[]
  navigation?: boolean
} = {}): Promise<void> {
  if ((command as string) === 'sketch-mask-image') command = 'mask-image'
  const category = command === 'copy' ? CanvasAction.copy : command === 'cut' ? CanvasAction.cut : command.startsWith('paste') ? CanvasAction.paste : command === 'undo' ? CanvasAction.undo : command === 'redo' ? CanvasAction.redo : command === 'delete' ? CanvasAction.delete : (command === 'duplicate' || command === 'duplicate-behind' || command === 'duplicate-without-interactions') ? CanvasAction.duplicate : command === 'group' || command === 'frame-selection' || command === 'graphic-selection' ? CanvasAction.group : command === 'ungroup' ? CanvasAction.ungroup : (command === 'select-all' || command === 'select-all-force' || command === 'select-all-top-level') ? CanvasAction.selectAll : CanvasAction.command
  const action = beginEditorAction(editor, category, options.actionSource ?? ActionSource.unknown, editorCommands.indexOf(command) + 1)
  try {
  const active = typeof document === 'undefined' ? null : document.activeElement
  const numericHistory = (command === 'undo' || command === 'redo') && active?.hasAttribute?.('data-document-number') &&
    !pendingEditOwnsTarget(editor, active) && !modalOwnsKeyboard(active)
  const selectHistory = (command === 'undo' || command === 'redo') &&
    active?.matches?.('button[data-document-history][role="combobox"][aria-expanded="false"]') &&
    !modalOwnsKeyboard(active)
  const editable = !numericHistory && !selectHistory && editableOwnsKeyboard(active)
  if (editable && !modalOwnsKeyboard(active) && command === 'paste-as-rich-text') {
    const beforeDoc = editor.state.doc, beforePage = editor.state.page, beforeGeneration = editor.sessionGeneration
    const beforeSelection = editor.state.selection.join('\n')
    const content = await readClipboard({ richText: true })
    if (editor.sessionGeneration !== beforeGeneration || editor.state.doc !== beforeDoc ||
        editor.state.page !== beforePage || editor.state.selection.join('\n') !== beforeSelection)
      throw Error('读取剪贴板期间设计已变化，请重新粘贴')
    if (!content) throw Error('剪贴板为空')
    const parsed = parseClipboardRichText(content)
    if (parsed) {
      const applied = requestInlineRichTextPaste(editor, active, parsed)
      if (applied !== undefined) {
        action.result(applied ? ActionOutcome.observed : ActionOutcome.blocked, ActionReason.editingText)
        return
      }
    }
    const native = desktopBridge()?.performTextCommand
    if (native) await native('paste')
    else if (typeof document !== 'undefined') document.execCommand('paste')
    action.result(ActionOutcome.observed, ActionReason.editingText)
    return
  }
  if (editable && !modalOwnsKeyboard(active) && isTypographyCommand(command)) {
    const applied = requestInlineTypography(editor, command, active)
    if (applied !== undefined) {
      action.result(applied ? ActionOutcome.observed : ActionOutcome.blocked, ActionReason.editingText)
      return
    }
  }
  const layerSearchNavigation = interfacePreference.getSnapshot().uiMode === 'sketch' && !!active?.closest?.('[data-sketch-layer-search]') &&
    ['zoom-fit', 'zoom-selection', 'zoom-top-level-frame'].includes(command)
  const ownsPropertyPopover = ownedPropertyPreviewTarget(editor, active)
  const textCommand = command === 'select-all' ? 'selectAll' : (command === 'paste-in-place' || command === 'paste-over-selection') ? 'paste' : command
  // The canvas rich-text editor keeps an unsaved draft and its own toolbar
  // transactions. Native webContents.undo() cannot see either, so route the
  // native Edit-menu chord back through that textarea's own handler.
  if ((command === 'undo' || command === 'redo') && active?.closest('[data-canvas-text-editor]')) {
    active.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'z', code: 'KeyZ', bubbles: true, cancelable: true,
      metaKey: shortcutPlatform() === 'mac', ctrlKey: shortcutPlatform() !== 'mac',
      shiftKey: command === 'redo',
    }))
    action.result(ActionOutcome.observed, ActionReason.editingText)
    return
  }
  // Resolve focused text ownership before any document boundary. Native menus
  // must still copy/paste/select invalid or composing drafts without committing
  // them. Read-only controls retain the native text command's own semantics.
  if (editable && ['undo','redo','cut','copy','paste','delete','selectAll'].includes(textCommand) && !(command === 'undo' && ownsPropertyPopover)) {
    const native = desktopBridge()?.performTextCommand
    try {
      if (native) await native(textCommand as 'undo'|'redo'|'cut'|'copy'|'paste'|'delete'|'selectAll')
      else if (!document.execCommand(textCommand)) { action.result(ActionOutcome.rejected, ActionReason.validation); return }
      action.result(ActionOutcome.observed, ActionReason.editingText)
    } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); editor.notify(String(error)) }
    return
  }
  // Only this popover's first Undo and explicit tool activation may cross its
  // keyboard boundary. Unrelated text fields/dialogs cannot settle its draft.
  const propertyCommand = ownsPropertyPopover && (command === 'undo' || command.startsWith('set-tool-'))
  if ((editable || modalOwnsKeyboard(active)) && !propertyCommand && !layerSearchNavigation && !(command === 'jump-to-node' && options.navigation === true)) { action.result(ActionOutcome.blocked, ActionReason.wrongOwner); return }
  if (interfacePreference.getSnapshot().uiMode === 'sketch' && command.startsWith('rotate-') &&
      editor.topSelection().some(id => editor.state.doc.nodes[id].kind === 'section')) return
  if (command === 'toggle-outlines') {
    if (!editor.interactionActive) editor.set({ outlines: !editor.state.outlines })
    return
  }
  if (command === 'toggle-pixel-grid') {
    if (!editor.interactionActive) editor.set({ pixelGrid: !editor.state.pixelGrid })
    return
  }
  if (command === 'toggle-pixel-preview') {
    const current = editor.state
    editor.set({ pixelPreview: current.pixelPreview ? 0 : current.lastPixelPreview })
    return
  }
  if (command === 'toggle-pixel-snapping') {
    if (!editor.interactionActive) {
      const next = !editor.state.snapPixels
      editor.set({ snapPixels: next })
      if (interfacePreference.getSnapshot().uiMode === 'sketch') {
        const en = interfacePreference.getSnapshot().locale === 'en'
        editor.notify(
          next
            ? (en ? 'Enabled “Fit layers to pixel bounds”' : '已启用“将图层对齐到像素边缘”')
            : (en ? 'Disabled “Fit layers to pixel bounds”' : '已禁用“将图层对齐到像素边缘”'),
        )
      }
    }
    return
  }
  if (command === 'toggle-grid') {
    if (!editor.interactionActive) editor.set({ grid: !editor.state.grid })
    return
  }
  if (command === 'toggle-layout-grids' || command === 'toggle-layout-guides') {
    if (!editor.interactionActive) editor.set({ showAuthoredLayout: interfacePreference.getSnapshot().uiMode === 'sketch'
      ? !sketchLayoutShown(editor) : editor.state.showAuthoredLayout === false })
    return
  }
  if (command === 'figma-show-comments') {
    const preferences = interfacePreference.getSnapshot()
    if (preferences.uiMode === 'figma' && !editor.interactionActive && !editor.state.busy) {
      const comments = !preferences.figmaComments
      interfacePreference.set({ figmaComments: comments })
      const text = canvasText[preferences.locale]
      editor.notify(comments ? text.commentsShown : text.commentsHidden)
    }
    return
  }
  if (command === 'toggle-mask-outlines') {
    const preferences = interfacePreference.getSnapshot()
    if (preferences.uiMode === 'figma' && !editor.interactionActive && !editor.state.busy) {
      const next = !preferences.figmaMaskOutlines
      interfacePreference.set({ figmaMaskOutlines: next })
      editor.notify(preferences.locale === 'en'
        ? (next ? 'Mask outlines shown' : 'Mask outlines hidden')
        : (next ? '已显示蒙版轮廓' : '已隐藏蒙版轮廓'))
    }
    return
  }
  if (command === 'toggle-show-slices') {
    if (interfacePreference.getSnapshot().uiMode !== 'figma') return
    const preferences = interfacePreference.getSnapshot()
    if (!editor.interactionActive && !editor.state.busy) {
      const next = !preferences.figmaShowSlices
      interfacePreference.set({ figmaShowSlices: next })
      editor.notify(preferences.locale === 'en'
        ? (next ? 'Slices shown' : 'Slices hidden')
        : (next ? '已显示切片' : '已隐藏切片'))
    }
    return
  }
  if (command === 'toggle-frame-outlines') {
    if (interfacePreference.getSnapshot().uiMode !== 'figma') return
    const preferences = interfacePreference.getSnapshot()
    if (!editor.interactionActive && !editor.state.busy) {
      const next = !preferences.figmaFrameOutlines
      interfacePreference.set({ figmaFrameOutlines: next })
      editor.notify(preferences.locale === 'en'
        ? (next ? 'Frame outlines shown' : 'Frame outlines hidden')
        : (next ? '已显示画框轮廓' : '已隐藏画框轮廓'))
    }
    return
  }
  if (command === 'toggle-keep-tool-selected') {
    if (interfacePreference.getSnapshot().uiMode !== 'figma') return
    const preferences = interfacePreference.getSnapshot()
    if (!editor.interactionActive && !editor.state.busy) {
      const next = !preferences.figmaKeepToolSelected
      interfacePreference.set({ figmaKeepToolSelected: next })
      editor.notify(preferences.locale === 'en'
        ? (next ? 'Keep tool selected after use enabled' : 'Keep tool selected after use disabled')
        : (next ? '已开启“使用后保持创建工具选中”' : '已关闭“使用后保持创建工具选中”'))
    }
    return
  }
  if (command === 'toggle-right-click-pan') {
    if (interfacePreference.getSnapshot().uiMode !== 'figma') return
    const preferences = interfacePreference.getSnapshot()
    if (!editor.interactionActive && !editor.state.busy) {
      const next = !preferences.figmaRightClickDragToPan
      interfacePreference.set({ figmaRightClickDragToPan: next })
      editor.notify(preferences.locale === 'en'
        ? (next ? 'Right-click and drag to pan enabled' : 'Right-click and drag to pan disabled')
        : (next ? '已开启右键拖拽平移画布' : '已关闭右键拖拽平移画布'))
    }
    return
  }
  if (command === 'accessibility-settings') {
    if (!editor.interactionActive) requestSettingsSection('accessibility')
    return
  }
  if (command === 'nudge-amount') {
    if (!editor.interactionActive) requestSettingsSection('input')
    return
  }
  if (command === 'detach-text-on-path') {
    if (!commitPendingEdits(editor)) return
    const textIds = editor.state.selection.filter(id => {
      const target = editor.state.doc.nodes[id]
      return target?.kind === 'text' && !!target.textPath && !target.locked
    })
    if (textIds.length) {
      editor.update(textIds, target => { detachTextPath(target) }, '解除路径文本')
    }
    return
  }
  if (command === 'sketch-text-on-path') {
    if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
    const doc = editor.state.doc
    const parents = allParents(doc)
    const insideInstance = (n: DesignNode) => {
      for (let at: string | undefined = n.id; at && doc.nodes[at]; at = parents.get(at)) {
        const node = doc.nodes[at]
        if (node.instanceOrigin || node.instance) return true
      }
      return false
    }
    const usable = (n: DesignNode | undefined): n is DesignNode => {
      if (!n || isEffectivelyLocked(doc, n.id, parents) || isEffectivelyHidden(doc, n.id, parents)) return false
      if (insideInstance(n)) return false
      return true
    }
    const isPathShapeBase = (n: DesignNode | undefined): n is DesignNode =>
      !!n && !['text', 'frame', 'section', 'group', 'slice'].includes(n.kind) && !n.booleanOperation
    const isUsablePathShape = (n: DesignNode | undefined): n is DesignNode => usable(n) && isPathShapeBase(n)
    const selectedIds = editor.state.selection
    const selectedNodes = selectedIds.map(id => doc.nodes[id]).filter((n): n is DesignNode => !!n)
    const textLayer = selectedNodes.find(n => n.kind === 'text')
    // Selected text, or an explicitly selected path candidate, must be an
    // editable visible layer outside component instances and live booleans.
    if (selectedNodes.some(n => n.kind !== 'text' && !isUsablePathShape(n))) return
    if (textLayer && !usable(textLayer)) return
    if (textLayer?.textPath) {
      editor.update([textLayer.id], target => { detachTextPath(target) }, '解除路径文本')
      return
    }
    if (textLayer) {
      const rawParentId = parents.get(textLayer.id)
      const parentNode = rawParentId ? doc.nodes[rawParentId] : undefined
      const parentId = parentNode ? rawParentId : undefined
      const siblings = parentNode
        ? parentNode.children
        : (doc.pages.find(pg => pg.id === editor.state.page)?.children ?? [])
      const explicitShape = selectedNodes.find(n => n.id !== textLayer.id && isUsablePathShape(n))
      const textIdx = siblings.indexOf(textLayer.id)
      let belowShape: DesignNode | undefined
      if (!explicitShape && textIdx > 0) {
        for (let i = textIdx - 1; i >= 0; i--) {
          const cand = doc.nodes[siblings[i]]
          if (isUsablePathShape(cand)) { belowShape = cand; break }
        }
      }
      const shape = explicitShape ?? belowShape
      if (shape) {
        const nextTransform = parentId
          ? multiply(inverse(worldMatrix(doc, parentId, parents)), worldMatrix(doc, shape.id, parents))
          : worldMatrix(doc, shape.id, parents)
        const network = editableNetwork(shape)
        editor.change('附加路径文本', draft => {
          if (draft.schemaVersion < 10) draft.schemaVersion = 10
          const target = draft.nodes[textLayer.id]
          if (!target) return
          target.transform = nextTransform
          target.width = shape.width
          target.height = Math.max(shape.height, 40)
          target.textPath = { network, offset: 0, normal: 0, reverse: false }
          linkTextPathToSource(target, shape.id)
        }, [textLayer.id])
        return
      }
    }
    editor.set({ tool: 'text-path' })
    return
  }
  if (command === 'toggle-rulers') {
    if (!editor.interactionActive) editor.set({ rulers: !editor.state.rulers })
    return
  }
  if (command === 'sketch-hide-grids' || command === 'sketch-grid-settings' || command === 'sketch-layout-settings') {
    const { uiMode, locale } = interfacePreference.getSnapshot()
    if (uiMode !== 'sketch' || editor.state.busy || editor.interactionActive) return
    if (command === 'sketch-hide-grids') editor.set({ grid: false, showAuthoredLayout: false })
    else if (commitPendingEdits(editor) && !requestSketchGridDialog(editor, command === 'sketch-grid-settings' ? 'square' : 'layout'))
      editor.notify(locale === 'en' ? 'Select the page or a single top-level frame.' : '请选择页面或一个顶层画框。')
    return
  }
  if (command === 'toggle-lock-guides') {
    if (!editor.interactionActive) guidesLockedPreference.toggle()
    return
  }
  if (command === 'reset-ruler-origin') {
    if (!editor.interactionActive) resetRulerOrigin(editor)
    return
  }
  if (command === 'page-setup') {
    if (!editor.interactionActive && !editor.state.busy) requestPrintDialog(editor, 'page-setup')
    return
  }
  if (command === 'print-document') {
    if (!editor.interactionActive && !editor.state.busy) requestPrintDialog(editor, 'print')
    return
  }
  if (command === 'resize-to-original-size') {
    if (!editor.interactionActive && !editor.state.busy) {
      const ok = await resizeSelectionToOriginalSize(editor)
      action.result(ok ? ActionOutcome.committed : ActionOutcome.unchanged)
    }
    return
  }
  if (command === 'edit-bitmap') {
    if (!editor.interactionActive && !editor.state.busy) {
      const ok = requestBitmapEdit(editor)
      action.result(ok ? ActionOutcome.observed : ActionOutcome.blocked)
    }
    return
  }
  if (command === 'undo' && editor.propertyPreviewActive) { editor.undo(); action.result(ActionOutcome.cancelled, ActionReason.escape); return }
  if (editor.propertyPreviewActive && !editor.settleOwnedPropertyPreview(command.startsWith('set-tool-') ? 'tool' : 'edit')) {
    action.result(ActionOutcome.blocked, ActionReason.validation); return
  }
  if (typeof command === 'string' && command.startsWith('set-tool-')) {
    const tool = toolForCommand(command)
    if (tool && (editor.readOnly || interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) &&
        !['select', 'hand', 'zoom', 'comments', 'annotate', 'measure'].includes(tool)) {
      action.result(ActionOutcome.blocked, ActionReason.wrongOwner)
      return
    }
    if (tool) {
      const uiMode = interfacePreference.getSnapshot().uiMode
      if (tool === 'marquee' && uiMode !== 'sketch') {
        action.result(ActionOutcome.unsupported, ActionReason.unsupported)
        return
      }
      if ((command === 'set-tool-rounded-rectangle' && uiMode !== 'sketch') ||
          (uiMode === 'figma' && (tool === 'graphic' || tool === 'hotspot'))) {
        action.result(ActionOutcome.unsupported, ActionReason.unsupported)
        return
      }
      clearSketchTriangleMode(editor)
      const roundedRectangle = command === 'set-tool-rounded-rectangle'
      if (!roundedRectangle) clearSketchRoundedRectangleMode(editor)
      const session = editor.sessionGeneration, beforeTool = editor.state.tool
      await activateTool(editor,tool as import('./engine').Tool)
      // Activation clears every preset first so a direct tool switch cannot
      // keep a previous shape preset armed.
      if (roundedRectangle && editor.state.tool === 'rectangle') armSketchShapePreset(editor, 'rounded-rectangle')
      action.result(session !== editor.sessionGeneration ? ActionOutcome.cancelled : editor.state.tool !== beforeTool ? ActionOutcome.observed : ActionOutcome.unchanged, session !== editor.sessionGeneration ? ActionReason.staleSession : ActionReason.none)
    }
    else {
      action.result(ActionOutcome.unsupported, ActionReason.unsupported)
      // Never let a decoded-but-unimplemented tool command pass silently.
      const entry = TOOL_COMMANDS.find((c) => c.id === command)
      editor.notify(
        entry ? `「${entry.label}」工具不可用：${unavailableReason(command)}` : `未知工具命令 ${command}`,
        { key: entry ? 'toolUnavailable' : 'unknownToolCommand', commandId: command },
      )
    }
    return
  }
  // Copy can expose its complete packet while optional representations render.
  // Cut cannot: a paste would change the selection and cancel its own removal.
  // Wait only for a graph cut, before capturing the paste's mutation fence.
  const pendingCut = pendingClipboardCuts.get(editor)
  if (pendingCut && !pendingCut.signal.aborted &&
      (command === 'paste' || command === 'paste-in-place' || command === 'paste-here')) {
    const mode = interfacePreference.getSnapshot().uiMode
    let receipt: CutReceipt | undefined
    try { receipt = await cancelableClipboard(pendingCut.promise, pendingCut.signal) }
    catch { action.result(ActionOutcome.cancelled, ActionReason.superseded); return }
    const state = editor.state
    const focus = typeof document === 'undefined' ? null : document.activeElement
    if (!receipt || state.doc !== receipt.doc || state.version !== receipt.version ||
        state.page !== receipt.page || editor.sessionGeneration !== receipt.session ||
        state.selection.join('\n') !== receipt.selection ||
        clipboardWriteSequence.get(editor) !== receipt.sequence ||
        interfacePreference.getSnapshot().uiMode !== mode ||
        editableOwnsKeyboard(focus) || modalOwnsKeyboard(focus)) {
      action.result(ActionOutcome.cancelled, ActionReason.superseded)
      return
    }
  }
  if (editor.state.busy) { action.result(ActionOutcome.blocked, ActionReason.busy); return }
  if (editor.interactionActive) { action.result(ActionOutcome.blocked, ActionReason.wrongOwner); editor.notify('请先结束拖动，或按 Esc 取消', { key: 'finishOrCancelDrag' }); return }
  if (!commitPendingEdits(editor)) { action.result(ActionOutcome.blocked, ActionReason.validation); return }
  const before = editor.state.doc, epoch = editor.sessionGeneration, version = editor.state.version, page = editor.state.page, selection = editor.state.selection.join('\n')
  const matches = () => editor.state.doc === before && !editor.state.busy && editor.sessionGeneration === epoch && editor.state.version === version && editor.state.page === page &&
    editor.state.selection.join('\n') === selection && !editor.interactionActive &&
    (typeof document === 'undefined' || layerSearchNavigation || (!editableOwnsKeyboard(document.activeElement) && !modalOwnsKeyboard(document.activeElement)))
  let invalidated = false
  const stopFence = editor.subscribe(() => { if (!matches()) invalidated = true })
  const current = () => !invalidated && matches()
  try {
    if (isSketchBooleanCommand(command)) {
      if (sketchSelectionCommands(editor).canCombine) await editor.geometry(sketchBooleanCommands[command].operation)
      return
    }
    if (isSmartLayoutCommand(command)) {
      editSmartLayout(editor, command)
      return
    }
    if (isSketchPrototypeEdit(command)) {
      editSketchPrototype(editor, command)
      return
    }
    if (isSketchStackCommand(command)) {
      if (interfacePreference.getSnapshot().uiMode === 'sketch') editSketchStack(editor, command)
      return
    }
    if (isSketchSharedStyleCommand(command)) {
      if (interfacePreference.getSnapshot().uiMode === 'sketch') editSketchSharedStyle(editor, command)
      return
    }
    if (isSketchCornerCommand(command)) {
      if (interfacePreference.getSnapshot().uiMode === 'sketch') editSketchCorners(editor, command)
      return
    }
    if (isSketchImageCommand(command)) {
      if (command === 'sketch-image-reduce-size' || command === 'sketch-reduce-file-size') {
        const en = interfacePreference.getSnapshot().locale === 'en'
        const scope = command === 'sketch-reduce-file-size' ? 'document' : 'selection'
        if (editor.readOnly) {
          editor.notify(en ? 'Read-only document cannot be modified.' : '只读文档无法修改。', { key: 'imageReduceReadOnly' })
          action.result(ActionOutcome.blocked, ActionReason.validation)
          return
        }
        const eligible = scope === 'document' ? canReduceFileSize(editor) : canReduceImageSize(editor)
        if (!eligible) {
          editor.notify(
            scope === 'document'
              ? (en ? 'This document has no embedded images to reduce.' : '当前文档没有可优化的嵌入图像。')
              : (en ? 'Select unlocked image layers.' : '请选择未锁定的图像图层。'),
            { key: scope === 'document' ? 'imageReduceNoImages' : 'imageReduceSelectLayers' },
          )
          action.result(ActionOutcome.blocked, ActionReason.validation)
          return
        }
        if (!requestReduceSizeDialog(editor, scope)) action.result(ActionOutcome.blocked, ActionReason.notReady)
        return
      }
      if (command === 'sketch-image-replace') requestReplaceImagePicker(editor)
      else if (command === 'sketch-image-trim-transparency') await trimImageTransparency(editor)
      else if (command === 'sketch-image-replace-with-fill') replaceImageWithFill(editor)
      else if (command === 'sketch-image-remove-bg-people') requestRemoveBackgroundSheet(editor, 'people')
      else if (command === 'sketch-image-remove-bg-object') requestRemoveBackgroundSheet(editor, 'object')
      return
    }
    if (isSketchSizingCommand(command)) {
      if (command === 'size-to-fill') sizeSelectionToFill(editor, ['width', 'height'])
      else if (command === 'size-to-fill-width') sizeSelectionToFill(editor, ['width'])
      else if (command === 'size-to-fill-height') sizeSelectionToFill(editor, ['height'])
      else if (command === 'fit-frame-width') await dispatchEditorCommand(editor, 'fit-frame-content', { ...options, fitAxes: ['width'] })
      else if (command === 'fit-frame-height') await dispatchEditorCommand(editor, 'fit-frame-content', { ...options, fitAxes: ['height'] })
      return
    }
    if (command === 'sketch-set-thumbnail') {
      toggleSketchThumbnail(editor)
      return
    }
    if (isSketchFrameAlignment(command)) {
      if (interfacePreference.getSnapshot().uiMode !== 'sketch') return
      const { axis, mode } = alignmentCommands[sketchFrameAlignments[command]]
      alignSelection(editor, axis, mode, true)
      return
    }
    if (isAlignmentCommand(command)) {
      const { axis, mode } = alignmentCommands[command]
      alignSelection(editor, axis, mode, false)
      return
    }
    if (command === 'tidy-selection') {
      tidySelection(editor)
      return
    }
    if (isCanvasRichTextToggle(command)) {
      applyCanvasTextFormatShortcut(editor, command)
      return
    }
    if (isFigmaTextCommand(command)) {
      applyFigmaTextShortcut(editor, command)
      return
    }
    if (isSketchTypographyCommand(command) && interfacePreference.getSnapshot().uiMode === 'sketch') {
      if (command === 'text-change-typeface' || command === 'text-list-options') requestTypographyInspector(editor, command)
      else if (!lockedSelectionIds(editor).length) {
        const ids = editor.topSelection().filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (ids.length) editor.updateProperties(ids, (node, draft) => editSketchTypography(node, draft, command, 'all'), '修改文字排版')
      }
      return
    }
    if (isDimensionNudgeCommand(command)) {
      nudgeSelectionDimensions(editor, command, false, options.preserveFrameContents)
      return
    }
    if(['fill','stroke','effect','text','font','instance','variant','properties','matching','inverse'].some(q=>command===`select-${q}`)){
      editor.select(querySelection(editor.state.doc,editor.state.page,editor.state.selection,command.slice(7) as SelectionQuery,interfacePreference.getSnapshot().uiMode));return
    }
    if (command === 'select-none') {
      editor.clearSelection()
      return
    }
    if (command === 'pack-horizontal' || command === 'pack-vertical' ||
        command === 'distribute-left' || command === 'distribute-horizontal-centers' || command === 'distribute-right' ||
        command === 'distribute-top' || command === 'distribute-vertical-centers' || command === 'distribute-bottom') {
      const ids = editor.topSelection()
      if (!ids.length || lockedSelectionIds(editor).length) return
      const patches = arrangePatches(editor.state.doc, editor.state.page, ids, command as ArrangeCommand)
      if (!patches || !Object.keys(patches).length) return
      const label = command === 'pack-horizontal' ? '水平紧贴排列'
        : command === 'pack-vertical' ? '垂直紧贴排列'
        : '分布图层'
      editor.change(label, draft => {
        for (const [id, patch] of Object.entries(patches)) {
          if (draft.nodes[id]) draft.nodes[id].transform = patch.transform
        }
      })
      return
    }
    if (command === 'copy-as-text') {
      const textParts: string[] = []
      const visitText = (id: string) => {
        const n = editor.state.doc.nodes[id]
        if (!n) return
        if (n.kind === 'text' && n.text) textParts.push(n.text)
        for (const child of n.children) visitText(child)
      }
      for (const id of editor.topSelection()) visitText(id)
      const text = textParts.join('\n')
      if (!text) {
        editor.notify(interfacePreference.getSnapshot().locale === 'en' ? 'No text in selection' : '所选图层中没有文字')
        return
      }
      beginClipboardWrite(editor)
      const native = desktopBridge()?.clipboard
      if (native) {
        const res = await native.write({ text })
        if (res.status !== 'ok') throw new Error(res.status === 'cancelled' ? '复制已取消' : res.message)
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
      editor.notify(interfacePreference.getSnapshot().locale === 'en' ? 'Copied as text' : '已复制为文本')
      return
    }
    const resolveIncludeCorners = (packet: PropertyClipboardPacket, forceWithoutCorners: boolean): boolean => {
      if (forceWithoutCorners) return false
      if (interfacePreference.getSnapshot().uiMode === 'sketch') {
        return packet.styleIncludesCorners === true
      }
      return true
    }
    const applyProperties = (text: string, forceWithoutCorners = false) => {
      assertSize(text)
      const ids = editor.topSelection()
      if (!ids.length || lockedSelectionIds(editor).length) throw Error('请选择未锁定的粘贴目标')
      const value = readProperties(text)
      const includeCorners = resolveIncludeCorners(value, forceWithoutCorners)
      const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
      const undoLabel = sketch
        ? (forceWithoutCorners ? '粘贴样式而不保留角' : '粘贴样式')
        : '粘贴属性'
      editor.change(undoLabel, d => pasteProperties(d, ids, value, { includeCorners }))
    }
    const readAfterCopy = (richText = false): Promise<DesktopClipboard | null> => {
      const pending = pendingClipboardWrites.get(editor)
      if (!pending) return readClipboard(richText ? { richText: true } : undefined)
      const pendingPacket = pendingClipboardPackets.get(editor)
      if (pendingPacket !== undefined) return Promise.resolve<DesktopClipboard>({ forma: pendingPacket })
      return pending.then(() => {
        if (!current()) throw Error('读取剪贴板期间设计已变化，请重新粘贴')
        return readClipboard(richText ? { richText: true } : undefined)
      })
    }
    const readClipboardPropertyPacket = (content: Awaited<ReturnType<typeof readClipboard>>): PropertyClipboardPacket | null => {
      if (content?.text?.startsWith(PROPERTY_PREFIX)) {
        assertSize(content.text)
        return readProperties(content.text)
      }
      // Only fall back to the in-memory copy cache when no OS/Web clipboard API
      // is available (`content === null`). Once a live clipboard read succeeds,
      // unrelated text or empty contents must not revive a stale copied packet.
      const encoded = content === null
        ? copiedPackets.get(editor)
        : content.forma !== undefined
          ? content.forma
          : (content.text?.startsWith(TEXT_PREFIX) ? content.text.slice(TEXT_PREFIX.length) : undefined)
      if (encoded) {
        assertSize(encoded)
        return readSelectiveSourceFromGraph(encoded)
      }
      return null
    }
    if (command === 'copy-link') {
      const ids = editor.topSelection().slice(0, 32)
      if (!ids.length) throw Error('请选择图层')
      const text = ids.map(id => `futureox-design:${editor.state.doc.id}?node-id=${encodeURIComponent(id)}`).join('\n')
      if (text.length > 4096) throw Error('链接过长')
      beginClipboardWrite(editor)
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({ text })
        if (result.status !== 'ok') throw Error(result.status === 'cancelled' ? '复制已取消' : result.message)
      } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
      else throw Error('系统剪贴板不可用')
      action.result(ActionOutcome.observed)
      editor.notify('已复制链接')
      return
    }
    if(['copy-properties','copy-fills','copy-strokes','copy-effects'].includes(command)){
      if(editor.state.selection.length!==1)throw Error('请选择一个来源图层')
      const kind:PropertyKind=command==='copy-properties'?'all':command.slice(5) as PropertyKind
      const text=copyProperties(editor.state.doc,editor.state.selection[0],kind);assertSize(text)
      beginClipboardWrite(editor)
      copiedPackets.delete(editor)
      const native=desktopBridge()?.clipboard
      if(native){const result=await native.write({text});if(result.status!=='ok')throw Error(result.status==='cancelled'?'复制已取消':result.message)}
      else if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text)
      else throw Error('系统剪贴板不可用')
      action.result(ActionOutcome.observed);editor.notify('已复制属性', { key: 'propertiesCopied' });return
    }
    if (command === 'paste-properties' || command === 'paste-properties-no-corners') {
      const content = await readAfterCopy()
      if (!current()) throw Error('读取剪贴板期间设计已变化，请重新粘贴')
      const forceWithoutCorners = command === 'paste-properties-no-corners'
      if (content?.text?.startsWith(PROPERTY_PREFIX)) {
        applyProperties(content.text, forceWithoutCorners)
        return
      }
      const fallbackPacket = readClipboardPropertyPacket(content)
      if (!fallbackPacket) throw Error('剪贴板中没有属性')
      const ids = editor.topSelection()
      if (!ids.length || lockedSelectionIds(editor).length) throw Error('请选择未锁定的粘贴目标')
      const includeCorners = resolveIncludeCorners(fallbackPacket, forceWithoutCorners)
      const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
      editor.change(sketch
        ? (forceWithoutCorners ? '粘贴样式而不保留角' : '粘贴样式')
        : '粘贴属性', d =>
        pasteProperties(d, ids, fallbackPacket, { includeCorners }),
      )
      return
    }
    if (isSketchSelectivePasteCommand(command)) {
      const content = await readAfterCopy()
      if (!current()) throw Error('读取剪贴板期间设计已变化，请重新粘贴')
      const ids = editor.topSelection()
      if (!ids.length || lockedSelectionIds(editor).length) throw Error('请选择未锁定的粘贴目标')
      const spec = sketchSelectivePasteSpecs[command]
      if (spec.mode === 'image-as-fill' && content?.image) {
        assertSize(content.image)
        if (!/^data:image\/(png|jpeg|webp|gif|tiff);base64,/.test(content.image) && !/^fd-raster:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(content.image)) throw Error('剪贴板图片格式不支持')
        editor.change(spec.undo, d => pasteImageAsFill(d, ids, content.image!))
        return
      }
      const sourcePacket = readClipboardPropertyPacket(content)
      if (!sourcePacket) throw Error(spec.mode === 'image-as-fill' ? '剪贴板中没有可用的图像' : '剪贴板中没有属性；请先复制图层或拷贝属性')
      editor.change(spec.undo, d => pasteSelectiveProperties(d, ids, sourcePacket, spec.mode))
      return
    }
    if (command === 'paste-as-rich-text') {
      const content = await readAfterCopy(true)
      if (!current()) throw Error('读取剪贴板期间设计已变化，请重新粘贴')
      if (!content) throw Error('剪贴板为空')
      const encoded = content.forma !== undefined ? content.forma : (content.text?.startsWith(TEXT_PREFIX) ? content.text.slice(TEXT_PREFIX.length) : undefined)
      if (encoded) {
        assertSize(encoded)
        editor.importClipboard(encoded)
        editor.pasteToSelection(false)
        return
      }
      const parsed = parseClipboardRichText(content)
      if (!parsed || !parsed.text) throw Error('剪贴板中没有可粘贴的文本')
      assertSize(parsed.text)
      const doc = blank('粘贴的富文本')
      doc.schemaVersion = (parsed.runs.some(run => run.italic) ? 27 : parsed.runs.length ? Math.max(doc.schemaVersion, 4) : doc.schemaVersion) as DesignDocument['schemaVersion']
      const n = node('text', 0, 0, 240, 32)
      n.text = parsed.text
      n.textStyle = { ...defaultTextStyle(), wrap: true }
      if (parsed.runs.length) n.textRuns = parsed.runs.map(run => ({ start: run.start, end: run.end, ...richTextRunPatch(run) }))
      doc.nodes[n.id] = n
      doc.pages[0].children.push(n.id)
      editor.importClipboard(packet(doc))
      editor.pasteToSelection(false)
      return
    }
    if (command === 'sketch-copy-layer-id') {
      const copied = await copySketchLayerIds(editor, desktopBridge())
      action.result(copied ? ActionOutcome.observed : ActionOutcome.blocked)
      return
    }
    if (command === 'sketch-copy-css') {
      if (interfacePreference.getSnapshot().uiMode === 'sketch' && editor.state.selection.length) {
        const { sequence, signal } = beginClipboardWrite(editor)
        const { copySelectionAsset } = await import('./clipboard-export')
        if (clipboardWriteSequence.get(editor) === sequence && !signal.aborted) {
          await copySelectionAsset(editor, 'css', signal)
          if (clipboardWriteSequence.get(editor) === sequence) action.result(ActionOutcome.observed)
        }
      }
      return
    }
    if (command === 'copy-as-css') {
      if (editor.state.selection.length) {
        const { sequence, signal } = beginClipboardWrite(editor)
        const { copySelectionAsset } = await import('./clipboard-export')
        if (clipboardWriteSequence.get(editor) === sequence && !signal.aborted) {
          await copySelectionAsset(editor, 'css', signal)
          if (clipboardWriteSequence.get(editor) === sequence) action.result(ActionOutcome.observed)
        }
      }
      return
    }
    if (command === 'copy-as-design-layers') {
      const { activeCodePreviewSession } = await import('./code-preview-session')
      const session = activeCodePreviewSession(editor)
      if (!session) throw Error('请先打开交互式代码预览（Point and edit）')
      await session.copyAsDesignLayers()
      action.result(ActionOutcome.observed)
      return
    }
    if (command === 'copy-as-png' || command === 'copy-as-svg' || command === 'copy-as-html' ||
        command === 'copy-as-tailwind' || command === 'copy-as-swiftui' || command === 'copy-as-compose') {
      const format = command === 'copy-as-png' ? 'png'
        : command === 'copy-as-svg' ? 'svg'
          : command === 'copy-as-html' ? 'html'
            : command === 'copy-as-tailwind' ? 'tailwind'
              : command === 'copy-as-swiftui' ? 'swiftui' : 'compose'
      const { sequence, signal } = beginClipboardWrite(editor)
      const { copySelectionAsset } = await import('./clipboard-export')
      if (clipboardWriteSequence.get(editor) === sequence && !signal.aborted) {
        await copySelectionAsset(editor, format, signal)
        if (clipboardWriteSequence.get(editor) === sequence) action.result(ActionOutcome.observed)
      }
      return
    }
    if (command === 'copy' || command === 'cut') {
      const cutting = command === 'cut'
      const forma = editor.exportClipboard(cutting)
      if (!forma) return
      assertSize(forma)
      copiedPackets.set(editor, forma)
      pendingClipboardPackets.set(editor, forma)
      // Snapshot document/page/selection synchronously before any async Sketch
      // representation render so later selection changes cannot mutate inputs or
      // abort a read-only copy and leave stale OS clipboard data for Ctrl+V (#4039).
      const copyDoc = editor.state.doc
      const copyPage = editor.state.page
      const copySelection = editor.state.selection.slice()
      // Cross-app SVG/PNG only renders the copied subgraph. Exporting the full
      // source document for a tiny selection blocked later paste input.
      const exportedSnapshot = editor.clipboardExportSnapshot?.()
      const representationDoc = exportedSnapshot?.document ?? copyDoc
      const representationPage = exportedSnapshot?.page ?? copyPage
      const representationSelection = exportedSnapshot?.selection ?? copySelection
      const plainText = copySelection.map(id => { const n = copyDoc.nodes[id]; return n?.kind === 'text' ? n.text : n?.name || '' }).join('\n')
      const writeSession = editor.sessionGeneration
      const { sequence: writeSeq, signal } = beginClipboardWrite(editor)
      const writeClipboard = async (externalAssets: { svg?: string; image?: string }) => {
        if (signal.aborted || clipboardWriteSequence.get(editor) !== writeSeq) return
        // Keep combined clipboard payload under the 32 MiB host limit; internal `forma` always wins.
        const baseBytes = utf8ByteLength(forma) + utf8ByteLength(plainText)
        const svgBytes = externalAssets.svg ? utf8ByteLength(externalAssets.svg) : 0
        const imgBytes = externalAssets.image ? utf8ByteLength(externalAssets.image) : 0
        if (baseBytes + svgBytes + imgBytes > 30 * 1024 * 1024) {
          externalAssets = baseBytes + svgBytes <= 30 * 1024 * 1024 ? { svg: externalAssets.svg } : {}
        }
        // Drop a slow superseded copy instead of overwriting a newer clipboard write.
        if (clipboardWriteSequence.get(editor) !== writeSeq) return
        const native = desktopBridge()?.clipboard
        if (native) {
          const result = await native.write({
            forma,
            text: plainText,
            ...(externalAssets.svg ? { svg: externalAssets.svg } : {}),
            ...(externalAssets.image ? { image: externalAssets.image } : {}),
          })
          if (result.status !== 'ok') throw new Error(result.status === 'cancelled' ? '复制已取消' : result.message)
        } else await writeWebGraphClipboard(forma, externalAssets.svg || externalAssets.image ? { text: plainText, ...externalAssets } : undefined)
        if (clipboardWriteSequence.get(editor) === writeSeq) copiedPackets.set(editor, forma)
      }
      const releasePending = (pending: Promise<unknown>) => {
        if (pendingClipboardWrites.get(editor) === pending) pendingClipboardWrites.delete(editor)
        if (pendingClipboardPackets.get(editor) === forma) pendingClipboardPackets.delete(editor)
      }
      if (cutting) {
        // Cut commits the lossless packet immediately instead of waiting for
        // optional cross-app SVG/PNG rendering; deletion stays atomic with the
        // OS clipboard write's success and rapid paste awaits cutResult.
        const pending = writeClipboard({})
        pendingClipboardWrites.set(editor, pending)
        const cutResult = pending.then(() => {
          action.result(ActionOutcome.unchanged)
          if (!current()) throw new Error('复制期间选择已变化，原图层已保留')
          if (signal.aborted || clipboardWriteSequence.get(editor) !== writeSeq) return undefined
          const version = editor.state.version
          editor.removeClipboardCut(forma)
          const state = editor.state
          action.result(state.version !== version ? ActionOutcome.committed : ActionOutcome.unchanged)
          if (state.version === version) return undefined
          return {
            doc: state.doc, page: state.page, version: state.version, session: editor.sessionGeneration,
            selection: state.selection.join('\n'), sequence: writeSeq,
          }
        })
        pendingClipboardCuts.set(editor, { promise: cutResult, signal })
        try {
          await cutResult
        } catch (error) {
          if (copiedPackets.get(editor) === forma) copiedPackets.delete(editor)
          throw error
        } finally {
          releasePending(pending)
          if (pendingClipboardCuts.get(editor)?.promise === cutResult) pendingClipboardCuts.delete(editor)
        }
        // Cross-app SVG/PNG remains best-effort after the cut commits.
        if (desktopBridge()?.clipboard && !signal.aborted && clipboardWriteSequence.get(editor) === writeSeq) {
          setTimeout(() => { void (async () => {
            const { renderSketchClipboardRepresentations, cancelClipboardAsset } = await import('./clipboard-export')
            if (signal.aborted || clipboardWriteSequence.get(editor) !== writeSeq || editor.sessionGeneration !== writeSession) return
            cancelClipboardAsset(editor)
            const externalAssets = await cancelableClipboard(
              renderSketchClipboardRepresentations(representationDoc, representationPage, representationSelection, signal),
              signal,
            ) ?? {}
            if (signal.aborted || clipboardWriteSequence.get(editor) !== writeSeq || editor.sessionGeneration !== writeSession) return
            if (externalAssets.svg || externalAssets.image) await writeClipboard(externalAssets)
          })().catch(() => undefined) }, 0)
        }
        return
      }
      const writeClipboardWithRepresentations = async () => {
        const { renderSketchClipboardRepresentations, cancelClipboardAsset } = await import('./clipboard-export')
        if (signal.aborted || clipboardWriteSequence.get(editor) !== writeSeq) return
        cancelClipboardAsset(editor)
        const externalAssets = await cancelableClipboard(
          renderSketchClipboardRepresentations(representationDoc, representationPage, representationSelection, signal),
          signal,
        ) ?? {}
        if (signal.aborted || clipboardWriteSequence.get(editor) !== writeSeq) return
        await writeClipboard(externalAssets)
      }
      const pending = writeClipboardWithRepresentations()
      pendingClipboardWrites.set(editor, pending)
      try {
        await pending
        action.result(ActionOutcome.observed)
      } catch (error) {
        if (copiedPackets.get(editor) === forma) copiedPackets.delete(editor)
        throw error
      } finally { releasePending(pending) }
      return
    }
    if (command === 'paste' || command === 'paste-to-replace' || command === 'paste-in-place' || command === 'paste-over-selection' || command === 'paste-here') {
      if (command === 'paste-here' && (!options.worldPoint || !Number.isFinite(options.worldPoint.x) || !Number.isFinite(options.worldPoint.y))) throw new Error('粘贴位置无效')
      // A fast copy → paste chord must wait until the OS clipboard carries the
      // packet this copy produced instead of pasting the previous clipboard.
      const content = await readAfterCopy()
      if (!current()) throw new Error('读取剪贴板期间设计已变化，请重新粘贴')
      let normalized: string | undefined
      let pastedPlainText: { width: number; height: number } | undefined
      let importedWarnings: string[] | undefined
      let importedDroppedOccurrences: number | undefined
      const versionBeforePaste = editor.state.version
      if (content) {
        if(content.text?.startsWith(PROPERTY_PREFIX)){
          if (command === 'paste-to-replace') throw Error('粘贴替换需要图层、图片或文字内容，不支持属性剪贴板')
          if (command === 'paste-over-selection') throw Error('覆盖粘贴需要图层、图片或文字内容，不支持属性剪贴板')
          if (command === 'paste-here') throw Error('粘贴到此处需要图层、图片或文字内容')
          applyProperties(content.text);return
        }
        const encoded = content.forma !== undefined ? content.forma : (content.text?.startsWith(TEXT_PREFIX) ? content.text.slice(TEXT_PREFIX.length) : undefined)
        if (encoded !== undefined) { if (!encoded) throw new Error('剪贴板图层数据为空'); assertSize(encoded); normalized = encoded }
        else if (content.figma) {
          assertSize(content.figma)
          const raw = content.figma.replace(/\s+/g, '')
          if (!raw || raw.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error('剪贴板 Figma 数据无效')
          const binary = atob(raw)
          const bytes = new Uint8Array(binary.length)
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
          const [{ importFig, retainFigTextBoxes }, { applyBundledFigFonts }] = await Promise.all([
            import('./import-fig'),
            import('./bundled-import-fonts'),
          ])
          if (!current()) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return }
          const pasteLocale = interfacePreference.getSnapshot().locale
          const { instanceTextLayouts, ...fig } = importFig(bytes, pasteLocale === 'en' ? 'Pasted Figma layers' : '粘贴的 Figma 图层')
          const imported = await applyBundledFigFonts(fig, instanceTextLayouts, retainFigTextBoxes)
          if (!current()) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return }
          const hidden = new Set(internalPageIds(imported.document))
          const sourcePage = imported.document.pages.find(p =>
            p.children.length > 0 && p.name !== 'Internal Only Canvas' && !hidden.has(p.id))
          if (!sourcePage) throw new Error('剪贴板 Figma 数据不包含可粘贴图层')
          if (imported.warnings.length) importedWarnings = imported.warnings
          if (imported.droppedOccurrences !== undefined) importedDroppedOccurrences = imported.droppedOccurrences
          normalized = JSON.stringify({ format: 'forma-nodes', version: 1, document: imported.document, roots: sourcePage.children })
        }
        else if (
          content.svg ||
          /^\s*(?:(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[\s\S]*?>)\s*)*<svg[\s>]/i.test(content.text || '')
        ) {
          const { importSvg } = await import('./import-svg')
          const input = content.svg || content.text!; assertSize(input)
          if (!current()) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return }
          const pasteLocale = interfacePreference.getSnapshot().locale
          const titleMatch = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(input)
          const svgTitle = titleMatch?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 80)
          const imported = importSvg(input, svgTitle || (pasteLocale === 'en' ? 'Pasted vector' : '粘贴的矢量'))
          const hasGeometry = (id: string): boolean => {
            const layer = imported.document.nodes[id]
            if (!layer) return false
            if (layer.kind !== 'frame' && layer.kind !== 'group') return true
            return layer.children.some(hasGeometry)
          }
          const importedRootId = imported.document.pages[0]?.children[0]
          if (!importedRootId || !hasGeometry(importedRootId))
            throw new Error(pasteLocale === 'en' ? 'Clipboard SVG contains no importable layers' : '剪贴板中的 SVG 不包含可导入的图层')
          if (interfacePreference.getSnapshot().uiMode === 'sketch')
            markSketchSvgGraphic(imported.document, imported.document.pages[0]?.children ?? [importedRootId])
          if (imported.warnings.length) importedWarnings = imported.warnings
          normalized = packet(imported.document)
        } else if (content.image) {
          assertSize(content.image)
          const mime = /^data:image\/(png|jpeg|webp|gif|tiff|heic);base64,/.exec(content.image)?.[1]
          if (!mime) throw new Error('剪贴板图片格式不支持')
          let pixelWidth = 0, pixelHeight = 0
          if (mime === 'gif' || mime === 'tiff' || mime === 'heic') {
            const { trustedRasterSize } = await import('./image-import')
            const info = await trustedRasterSize(content.image, editor.state.doc.colorManagement)
            if (!current()) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return }
            pixelWidth = info.width
            pixelHeight = info.height
          } else {
            const image = new Image(); image.src = content.image; await image.decode()
            if (!current()) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return }
            pixelWidth = image.naturalWidth
            pixelHeight = image.naturalHeight
            const { hasKnownStillRasterMagic, admitRasterDataUrl } = await import('./image-import')
            if (hasKnownStillRasterMagic(content.image)) {
              const admitted = await admitRasterDataUrl(content.image, editor.state.doc.colorManagement)
              if (!current()) { action.result(ActionOutcome.cancelled, ActionReason.superseded); return }
              pixelWidth = admitted.width
              pixelHeight = admitted.height
            }
          }
          if (pixelWidth * pixelHeight > 16_777_216) throw new Error('剪贴板图片像素过大')
          const density = mime === 'png' && content.pngScale === undefined ? readPngDensityScaleFromDataUrl(content.image) : null
          const scaleX = mime === 'png' && content.pngScale === 2 ? 2 : (density?.x ?? 1)
          const scaleY = mime === 'png' && content.pngScale === 2 ? 2 : (density?.y ?? 1)
          const pasteImgLocale = interfacePreference.getSnapshot().locale
          const doc = blank(pasteImgLocale === 'en' ? 'Pasted image' : '粘贴的图片'), n = node('rectangle', 0, 0, Math.max(1, pixelWidth / scaleX), Math.max(1, pixelHeight / scaleY))
          if (editor.state.doc.colorManagement) {
            doc.colorManagement = { ...editor.state.doc.colorManagement }
            doc.schemaVersion = Math.max(doc.schemaVersion, editor.state.doc.schemaVersion, 12) as DesignDocument['schemaVersion']
            delete doc.rasterProfile
          }
          n.fills = [{ ...paint(), kind:'image', image:content.image, fit:'cover' }]
          doc.nodes[n.id] = n; doc.pages[0].children.push(n.id); normalized = packet(doc)
        } else if (content.text && content.text.trim().length > 0) {
          assertSize(content.text)
          const doc = blank('粘贴的文字'), n = node('text', 0, 0, 240, 32)
          if (interfacePreference.getSnapshot().uiMode === 'figma') {
            n.fontSize = 12
            n.fills[0].color = '#000000'
            n.textStyle = { ...defaultTextStyle(), lineHeightAuto: true }
            pastedPlainText = { width: n.width, height: n.height }
          }
          n.text = content.text; doc.nodes[n.id] = n; doc.pages[0].children.push(n.id); normalized = packet(doc)
        } else if (command === 'paste-here' || command === 'paste-to-replace') {
          action.result(ActionOutcome.rejected, ActionReason.validation)
          editor.notifyEmptyClipboard()
          return
        } else return
      }
      if (command === 'paste-over-selection') {
        normalized ??= content ? undefined : copiedPackets.get(editor)
        if (!normalized) throw Error('剪贴板中没有可覆盖粘贴的图层；请先复制内容')
        const plan = planPasteOverSelection(before, page, editor.state.selection, normalized, options.shortcutProfile ?? getShortcutProfile())
        if (!current()) throw Error('读取剪贴板期间设计已变化，请重新粘贴')
        try { editor.change('覆盖粘贴', draft => applyPasteOverPlan(draft, before, plan.document), plan.selection) }
        finally { activateDocumentFonts(editor.state.doc) }
        if (importedWarnings?.length && editor.state.version !== versionBeforePaste) reportImportWarnings(editor, importedWarnings, importedDroppedOccurrences)
        return
      }
      const reuseSessionClipboard = !!normalized &&
        copiedPackets.get(editor) === normalized &&
        editor.hasMatchingSessionClipboard(normalized)
      if (normalized && !reuseSessionClipboard) editor.importClipboard(normalized)
      if (command === 'paste' && pastedPlainText && !editor.topSelection().length) {
        const point = options.worldPoint && Number.isFinite(options.worldPoint.x) && Number.isFinite(options.worldPoint.y)
          ? options.worldPoint
          : (() => {
            const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
            const width = host?.clientWidth || 800, height = host?.clientHeight || 600
            const view = editor.flushPendingView()
            const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1
            return {
              x: Math.round((width / 2 - view.x) / zoom - pastedPlainText.width / 2),
              y: Math.round((height / 2 - view.y) / zoom - pastedPlainText.height / 2),
            }
          })()
        editor.paste(false, point, false)
        return
      }
      if (command === 'paste' && interfacePreference.getSnapshot().uiMode === 'figma') {
        const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
        if (editor.pasteAtViewportCenterIfOffscreen({ width: host?.clientWidth || 800, height: host?.clientHeight || 600 })) {
          if (importedWarnings?.length && editor.state.version !== versionBeforePaste) reportImportWarnings(editor, importedWarnings, importedDroppedOccurrences)
          return
        }
      }
      if(command==='paste' || command==='paste-to-replace') editor.pasteToSelection(command==='paste-to-replace')
      else if (command === 'paste-in-place' && interfacePreference.getSnapshot().uiMode === 'sketch') editor.pasteToSelection(false, true)
      else editor.paste(command === 'paste-in-place', command === 'paste-here' ? options.worldPoint : undefined)
      if (importedWarnings?.length && editor.state.version !== versionBeforePaste) reportImportWarnings(editor, importedWarnings, importedDroppedOccurrences)
      return
    }
    if (command === 'eraser-or-prototype' || command === 'zoom-next-frame' || command === 'zoom-previous-frame' || command === 'next-page' || command === 'previous-page' || command === 'jump-to-node') {
      const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
      const size = { width: host?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0) || 800, height: host?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0) || 600 }
      if (command === 'eraser-or-prototype') {
        const tool = editor.state.tool
        if (tool === 'eraser') await activateTool(editor, 'vector')
        else if (['vector', 'pen', 'pencil', 'brush', 'marker', 'washi-tape'].includes(tool)) await activateTool(editor, 'eraser')
        else if (interfacePreference.getSnapshot().uiMode === 'figma') togglePrototypeTab()
      } else if (command === 'zoom-next-frame' || command === 'zoom-previous-frame') {
        const direction = command === 'zoom-next-frame' ? 1 : -1
        if (interfacePreference.getSnapshot().uiMode === 'sketch') stepSketchFrame(editor, direction, size, sketchToolbarInset('sketch'))
        else jumpFrame(editor, direction, size)
      } else if (command === 'next-page' || command === 'previous-page') jumpPage(editor, command === 'next-page' ? 1 : -1)
      else if (options.nodeId) jumpToNode(editor, options.nodeId, size)
      return
    }
    if (command === 'center-selection' || command === 'zoom-top-level-frame') {
      const box = command === 'center-selection' ? selectionCameraBox(editor) : selectedTopLevelFrameBounds(editor)
      if (!box) return
      const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
      const width = host?.clientWidth || 800, height = host?.clientHeight || 600
      const view = editor.flushPendingView()
      const inset = sketchToolbarInset(interfacePreference.getSnapshot().uiMode)
      const zoom = command === 'zoom-top-level-frame'
        ? fitSketchTopLevelFrameBounds(box, { width, height: height - inset }).zoom : view.zoom
      editor.setViewFromCommand({ ...view, zoom, x: width / 2 - (box.x + box.width / 2) * zoom,
        y: (inset + height) / 2 - (box.y + box.height / 2) * zoom })
      return
    }
    if (command.startsWith('zoom-')) {
      if (editor.interactionActive) return
      const host = document.querySelector('[data-testid=canvas]'), width = host?.clientWidth || 800, height = host?.clientHeight || 600
      // Land any parked wheel camera first: computing from the committed view
      // would let the next rAF commit roll this command's zoom back.
      const view = editor.flushPendingView()
      const prefs = interfacePreference.getSnapshot()
      const uiMode = prefs.uiMode
      const sketch = uiMode === 'sketch'
      const animated = sketch && prefs.sketchAnimateZoom && !prefs.reducedMotion
      const applyCamera = (target: CanvasCamera) => {
        if (animated && animateCanvasCamera(editor, target)) return
        editor.setViewFromCommand(target)
      }
      // Sketch's Zoom Back returns to the camera recorded before the last
      // zoom-in. An empty stack keeps the regular centred zoom-out.
      if (sketch && prefs.sketchZoomBack && command === 'zoom-out') {
        const previous = takeSketchCanvasPosition(editor)
        if (previous) { applyCamera(previous); return }
      }
      if (command === 'zoom-fit' || command === 'zoom-selection') {
        fitEditorCamera(editor, { width, height }, command === 'zoom-selection', uiMode, animated)
      } else {
        const hasExplicitAnchor = Boolean(options.zoomAnchor && Number.isFinite(options.zoomAnchor.x) && Number.isFinite(options.zoomAnchor.y))
        const sketchStep = uiMode === 'sketch' && command !== 'zoom-100'
        const zoomToSelection = sketch && prefs.sketchZoomSelection && command === 'zoom-in'
        const inset = sketchToolbarInset(uiMode)
        const selectionBox = !hasExplicitAnchor && (!sketchStep || zoomToSelection) ? selectionCameraBox(editor) : undefined
        const targetBox = command === 'zoom-100' && !hasExplicitAnchor ? (selectionBox ?? pageCameraBox(editor)) : undefined
        const anchor = hasExplicitAnchor
          ? options.zoomAnchor!
          : sketchStep && !zoomToSelection ? { x: width / 2, y: height / 2 }
          : (() => {
            if (command !== 'zoom-100' && selectionBox && boundsVisibleInViewport(selectionBox, view, width, height, inset)) {
              const cx = (selectionBox.x + selectionBox.width / 2) * view.zoom + view.x
              const cy = (selectionBox.y + selectionBox.height / 2) * view.zoom + view.y
              return { x: Math.max(0, Math.min(width, cx)), y: Math.max(inset, Math.min(height, cy)) }
            }
            return { x: width / 2, y: (inset + height) / 2 }
          })()
        let next = zoomAt(view, command === 'zoom-100' ? 1 : zoomStep(view.zoom, command === 'zoom-in' ? 1 : -1, uiMode), anchor)
        if (command === 'zoom-100' && targetBox && !boundsVisibleInViewport(targetBox, next, width, height, inset)) {
          next = {
            zoom: 1,
            x: width / 2 - (targetBox.x + targetBox.width / 2),
            y: (inset + height) / 2 - (targetBox.y + targetBox.height / 2),
          }
        }
        if (sketch && prefs.sketchZoomBack && command === 'zoom-in' && next.zoom !== view.zoom)
          recordSketchCanvasPosition(editor, view)
        applyCamera(next)
      }
      return
    }
    if (command.startsWith('sketch-insert-data:') || command.startsWith('sketch-populate-data:')) {
      if (interfacePreference.getSnapshot().uiMode !== 'sketch') return
      const insertOnly = command.startsWith('sketch-insert-data:')
      const datasetId = command.slice((insertOnly ? 'sketch-insert-data:' : 'sketch-populate-data:').length)
      const locale = interfacePreference.getSnapshot().locale
      const en = locale === 'en'
      try {
        const result = applySketchDataMenu(editor, datasetId, { insertOnly, locale: en ? 'en' : 'zh-CN' })
        editor.notify(
          result.mode === 'inserted'
            ? (en ? `Inserted data layer from ${result.dataset.name}.` : `已从「${result.dataset.name}」插入数据图层`)
            : (en ? `Populated ${result.populated} layer(s) from ${result.dataset.name}.` : `已向 ${result.populated} 个图层填充「${result.dataset.name}」`),
          { key: 'sketchDataApplied', inserted: result.mode === 'inserted' ? 1 : 0, populated: result.mode === 'populated' ? result.populated : 0 },
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        editor.notify(message, { key: 'sketchDataFailed', error: message })
      }
      return
    }
    switch (command) {
      case 'new-page': editor.addPage(); break
      case 'make-grid':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') requestMakeGrid(editor)
        break
      case 'rotate-copies':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') requestRotateCopies(editor)
        break
      case 'place-image':
        finishImageCropEdit(editor)
        requestPlaceImagePicker()
        break
      case 'sketch-create-interaction':
      case 'sketch-auto-link-right':
      case 'sketch-link-back': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch') break
        const ids = sketchWireSources(editor)
        if (command === 'sketch-auto-link-right') {
          if (ids.length) editor.change(autoLinkLabel(interfacePreference.getSnapshot().locale), draft => setSketchNavigation(draft, ids, null, true))
        } else if (command === 'sketch-link-back') {
          if (ids.length) editor.change('链接到上一个画框', draft => setSketchNavigation(draft, ids, null))
        } else if (ids.length) editor.set({ tool: 'select', sketchWire: true })
        else if (!editor.state.selection.length) await activateTool(editor, 'hotspot')
        break
      }
      case 'set-prototype-start':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') setPrototypeStart(editor)
        break
      case 'convert-to-hotspot':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') convertSelectionToHotspot(editor)
        break
      case 'remove-prototype-links':
        removePrototypeLinks(editor)
        break
      case 'undo': editor.undo(); break
      case 'redo': editor.redo(); break
      case 'delete': deleteSketchSelection(editor); break
      case 'duplicate': editor.duplicate(); break
      case 'go-to-main-component': {
        if (editor.state.selection.length !== 1) break
        const id = editor.state.selection[0]
        const source = componentSourceId(before, id, editor.parentMap())
        if (!source) break
        if (interfacePreference.getSnapshot().uiMode === 'sketch') {
          const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
          if (!visitSketchSource(editor, source, id) &&
              !jumpToNode(editor, source, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })) {
            editor.goToMain(id)
          }
        } else {
          editor.goToMain(id)
        }
        break
      }
      case 'suggest-auto-layout':
        if (interfacePreference.getSnapshot().uiMode === 'figma') requestLayoutSuggestion(editor)
        break
      case 'export-selected':
        if (interfacePreference.getSnapshot().uiMode === 'sketch' && editor.state.selection.length) requestExportSelected(editor)
        break
      case 'reset-instance': {
        if (lockedSelectionIds(editor).length) break
        const ids = editor.topSelection().filter(id => editor.state.doc.nodes[id]?.instance)
        if (ids.length) editor.change('重置全部更改', draft => { for (const id of ids) resetInstance(draft, id) })
        break
      }
      case 'push-instance-changes': {
        if (interfacePreference.getSnapshot().uiMode !== 'figma' || lockedSelectionIds(editor).length) break
        const ids = editor.topSelection().filter(id => editor.state.doc.nodes[id]?.instance)
        if (ids.length === 1) editor.change('将更改推送到主组件', draft => { pushInstanceChanges(draft, ids[0]) })
        break
      }
      case 'combine-variants':
        if (interfacePreference.getSnapshot().uiMode === 'figma') editor.combineVariants()
        break
      case 'duplicate-behind':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') editor.duplicate(true)
        break
      case 'duplicate-without-interactions':
        editor.duplicate(false, true)
        break
      case 'rename': {
        if (!allowSketchLayerRename(editor,editor.state.selection)) break
        if (editor.state.selection.length > 1) requestBatchRename(editor)
        else if (editor.state.selection.length === 1) {
          const targetId = editor.state.selection[0]
          if (editor.state.doc.nodes[targetId]) editor.set({ renamingLayer: targetId })
        }
        break
      }
      case 'rename-all':
        if (!allowSketchLayerRename(editor,editor.state.selection)) break
        requestBatchRename(editor, editor.state.selection.length ? 'selection' : 'page')
        break
      case 'rename-with-last-format':
        if (!allowSketchLayerRename(editor,editor.state.selection) || lockedSelectionIds(editor).length) break
        applyLastBatchRename(editor)
        break
      case 'sketch-detach-data': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch') break
        const locale = interfacePreference.getSnapshot().locale
        const en = locale === 'en'
        try {
          const count = detachSketchData(editor)
          editor.notify(en ? `Disconnected ${count} data layer(s).` : `已断开 ${count} 个图层的数据绑定`, { key: 'sketchDataApplied', inserted: 0, populated: count })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          editor.notify(message, { key: 'sketchDataFailed', error: message })
        }
        break
      }
      case 'sketch-refresh-data': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch') break
        const locale = interfacePreference.getSnapshot().locale
        try {
          const { refreshed } = refreshSketchData(
            editor,
            editor.state.selection.length ? editor.state.selection : undefined,
            Date.now(),
            locale === 'en' ? 'en' : 'zh-CN',
          )
          editor.notify(refreshed > 0
            ? (locale === 'en' ? `Refreshed ${refreshed} bound layers.` : `已刷新 ${refreshed} 个绑定图层的数据`)
            : (locale === 'en' ? 'No bound Data layers found in scope.' : '当前范围内没有已绑定数据集的图层'))
        } catch (error) {
          editor.notify(error instanceof Error ? error.message : String(error))
        }
        break
      }
      case 'sketch-transform': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch') break
        const locale = interfacePreference.getSnapshot().locale
        if (!requestQuadTransform(editor)) {
          editor.notify(locale === 'en'
            ? 'Select one or more unlocked layers to transform'
            : '请选择一个或多个未锁定的图层进行变换')
        }
        break
      }
      case 'fit-frame-content': {
        const ids = editor.topSelection()
        const frame = ids.length === 1 ? before.nodes[ids[0]] : undefined
        const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
        if (!frame || !canFitFrameContents(before, frame, sketch) || lockedSelectionIds(editor).length) break
        const axes = options.fitAxes ?? ['width', 'height']
        if (frame.instance) {
          const source = before.nodes[frame.instance.componentId]
          const children = frame.children.map(id => before.nodes[id]).filter((child): child is DesignNode => !!child?.visible)
          if (!source || !children.length) break
          const content = unionBounds(children.map(child => selectionParentBounds(before, child.id)))
          let smart: { axis?: number; anchor?: number; minSize?: number; maxSize?: number; leading?: number; trailing?: number } | undefined
          const rawSmart = readSketchNodeBinding(before, source, 'sketchSmartLayout')
          if (rawSmart) { try { smart = JSON.parse(rawSmart) } catch { smart = undefined } }
          let width = frame.width, height = frame.height
          if (smart && (smart.axis === 0 || smart.axis === 1)) {
            const axis = smart.axis
            const leading = typeof smart.leading === 'number' && Number.isFinite(smart.leading) ? smart.leading : 0
            const trailing = typeof smart.trailing === 'number' && Number.isFinite(smart.trailing) ? smart.trailing : 0
            const start = axis === 0 ? content.x : content.y
            const end = axis === 0 ? content.x + content.width : content.y + content.height
            let target = leading + (end - start) + trailing
            const minSize = typeof smart.minSize === 'number' && smart.minSize > 0 ? smart.minSize : 0
            const maxSize = typeof smart.maxSize === 'number' && smart.maxSize > 0 ? smart.maxSize : 0
            if (minSize > 0) target = Math.max(target, minSize)
            if (maxSize > 0) target = Math.min(target, maxSize)
            target = Math.max(0.01, target)
            if (axis === 0 && axes.includes('width')) width = target
            else if (axis === 1 && axes.includes('height')) height = target
          } else {
            const padding = (frame.layout && frame.layout.mode !== 'none' ? frame.layout : source.layout)?.padding ?? [0, 0, 0, 0]
            if (axes.includes('width')) width = Math.max(0.01, content.width + padding[1] + padding[3])
            if (axes.includes('height')) height = Math.max(0.01, content.height + padding[0] + padding[2])
          }
          let dx = 0, dy = 0
          if (smart?.axis === 0 && smart.anchor === 1) dx = (frame.width - width) / 2
          else if (smart?.axis === 0 && smart.anchor === 2) dx = frame.width - width
          if (smart?.axis === 1 && smart.anchor === 1) dy = (frame.height - height) / 2
          else if (smart?.axis === 1 && smart.anchor === 2) dy = frame.height - height
          const rootOverride = frame.instance.overrides.$root
          if (width === frame.width && height === frame.height && !dx && !dy &&
              !rootOverride?.width && !rootOverride?.height) break
          editor.change('调整尺寸以适应内容', draft => {
            const target = draft.nodes[frame.id]
            target.width = width
            target.height = height
            if (dx || dy) target.transform = [target.transform[0], target.transform[1], target.transform[2], target.transform[3], target.transform[4] + dx, target.transform[5] + dy]
            const instance = target.instance
            const root = instance?.overrides.$root
            if (instance && root) {
              delete root.width
              delete root.height
              if (!Object.keys(root).length) delete instance.overrides.$root
            }
          })
          break
        }
        const sizing = { ...defaultSizing(), ...frame.sizing }
        if (frame.kind === 'text') {
          for (const axis of axes) {
            sizing[axis] = 'hug'
            if (axis === 'width') delete sizing.widthRatio
            else delete sizing.heightRatio
          }
          if (sizing.width === 'hug') {
            sizing.height = 'hug'
            delete sizing.heightRatio
          }
          editor.updateProperties(ids, node => {
            node.sizing = sizing
            applyWholeTextStyle(node, { wrap: sizing.width !== 'hug' })
          }, '调整尺寸以适应内容')
          break
        }
        const stack = frame.layout?.mode === 'horizontal' || frame.layout?.mode === 'vertical'
        for (const axis of axes) {
          sizing[axis] = stack ? 'hug' : 'fixed'
          if (axis === 'width') delete sizing.widthRatio
          else delete sizing.heightRatio
        }
        if (stack) {
          if (axes.every(axis => frame.sizing?.[axis] === 'hug')) break
          editor.change('调整尺寸以适应内容', draft => { draft.nodes[frame.id].sizing = sizing })
          break
        }
        const children = frame.children.filter(id => before.nodes[id].visible)
        const box = unionBounds(children.map(id => selectionParentBounds(before, id)))
        if (frame.kind === 'section') {
          box.x -= SKETCH_SECTION_PADDING
          box.y -= SKETCH_SECTION_PADDING
          box.width += SKETCH_SECTION_PADDING * 2
          box.height += SKETCH_SECTION_PADDING * 2
        }
        if (axes.some(axis => !(box[axis] > 0))) break
        const fitWidth = axes.includes('width'), fitHeight = axes.includes('height')
        const origin = apply(frame.transform, { x: fitWidth ? box.x : 0, y: fitHeight ? box.y : 0 })
        const patches = frameCropPatches(before, frame.id, {
          transform: [...frame.transform.slice(0, 4), origin.x, origin.y] as DesignNode['transform'],
          width: fitWidth ? box.width : frame.width, height: fitHeight ? box.height : frame.height,
          sizing,
        })
        editor.change('调整尺寸以适应内容', draft => {
          for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
        })
        break
      }
      case 'frame-selection':
        editor.group(false, undefined, 'frame', { clipFrame: interfacePreference.getSnapshot().uiMode === 'figma' })
        break
      case 'graphic-selection': editor.group(false, undefined, 'graphic'); break
      case 'edit-frame-bounds': {
        const id = editableFrameCrop(editor)
        if (id && interfacePreference.getSnapshot().uiMode === 'sketch')
          editor.set({ tool: 'select', frameCrop: editor.state.frameCrop === id ? null : id })
        break
      }
      case 'edit-selection': {
        const selected = editor.state.selection
        if (!selected.length) break
        const targets = collectVectorEditTargets(before, selected, editor.parentMap())
        if (selected.length > 1) {
          if (targets.length) {
            editor.select(targets)
            editor.set({ tool: 'vector', editingVertex: null, editingVertices: [], editingHandle: null })
          }
          break
        }
        const id = selected[0], node = before.nodes[id]
        const source = componentSourceId(before, id, editor.parentMap())
        const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
        if (source && visitSketchSource(editor,source,id)) break
        if (source && jumpToNode(editor, source, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })) break
        if (!node?.component && editableFrameCrop(editor)) {
          editor.set({ tool: 'select', frameCrop: editor.state.frameCrop === id ? null : id })
          break
        }
        if (node && !container(node) && node.kind !== 'text' && node.kind !== 'slice' && !node.connector)
          editor.set({ tool: 'vector', editingVertex: null, editingVertices: [], editingHandle: null })
        else if (node?.kind === 'group' && targets.length) {
          editor.select(targets)
          editor.set({ tool: 'vector', editingVertex: null, editingVertices: [], editingHandle: null })
        } else editor.selectChildren()
        break
      }
      case 'edit-parent-component': {
        if (editor.state.selection.length !== 1) break
        const id = editor.state.selection[0]
        if (!before.nodes[id]) break
        const parents = editor.parentMap()
        const source = componentSourceId(before, id, parents)
        let target = source
        if (!target) {
          // A layer inside a component master, or a nested component master,
          // belongs to the nearest enclosing component. Never fall through to
          // Edit's vector-anchor editing for an ordinary shape (#4802).
          let at = parents.get(id)
          while (at && before.nodes[at]) {
            if (before.nodes[at].component) { target = at; break }
            at = parents.get(at)
          }
        }
        if (!target) {
          // A selected component master has no enclosing parent; entering its
          // contents is the only parent-component edit context it owns.
          if (before.nodes[id]?.component) editor.selectChildren()
          break
        }
        const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
        if (source && visitSketchSource(editor, source, id)) break
        jumpToNode(editor, target, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
        break
      }
      case 'select-containing-symbol': {
        if (editor.state.selection.length !== 1) break
        const target = containingSymbolId(before, editor.state.selection[0], editor.parentMap())
        const host = typeof document === 'undefined' ? null : document.querySelector('[data-testid=canvas]')
        if (target) jumpToNode(editor, target, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
        break
      }
      case 'close-path':
        closeSelectionPath(editor)
        break
      case 'open-path':
        openSelectionPath(editor)
        break
      case 'join-paths':
        if (interfacePreference.getSnapshot().uiMode === 'figma' && editor.state.tool === 'vector')
          joinFigmaVectorEndpoints(editor)
        else joinSelectionPaths(editor)
        break
      case 'smooth-join':
        if (interfacePreference.getSnapshot().uiMode === 'figma') smoothJoinSelection(editor)
        break
      case 'delete-and-heal':
        if (interfacePreference.getSnapshot().uiMode === 'figma') deleteAndHealSelection(editor)
        break
      case 'split-vector':
        if (interfacePreference.getSnapshot().uiMode === 'figma') splitVectorSelection(editor)
        break
      case 'simplify-vector':
        if (interfacePreference.getSnapshot().uiMode === 'figma') requestFigmaVectorOperation(editor, 'simplify')
        break
      case 'check-designs':
        requestCheckDesigns(editor)
        break
      case 'toggle-multi-edit-variants':
        if (interfacePreference.getSnapshot().uiMode === 'figma' && !figmaDevMode() &&
            editor.state.tool !== 'vector' && !editor.state.vectorEditLatched)
          toggleMultiEditVariants(editor)
        break
      case 'offset-vector':
        if (interfacePreference.getSnapshot().uiMode === 'figma') requestFigmaVectorOperation(editor, 'offset')
        break
      case 'tidy-up':
        tidySelection(editor)
        break
      case 'toggle-visibility': {
        if (!editor.state.selection.length) break
        const allVisible = editor.state.selection.every(id => editor.state.doc.nodes[id]?.visible)
        editor.update(editor.state.selection, { visible: !allVisible }, '切换可见性')
        break
      }
      case 'toggle-lock': {
        const locks = lockedSelectionIds(editor)
        if (locks.length) editor.update(locks, { locked: false }, '切换锁定')
        else if (editor.state.selection.length) editor.update(editor.state.selection, { locked: true }, '切换锁定')
        break
      }
      case 'text-case-none':
      case 'text-case-upper':
      case 'text-case-lower': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        const textCase = command === 'text-case-upper' ? 'upper' : command === 'text-case-lower' ? 'lower' : 'original'
        editor.change('修改文字大小写', draft => {
          if (textCase !== 'original' && draft.schemaVersion < 15) draft.schemaVersion = 15
          for (const id of textIds) {
            const n = draft.nodes[id]
            if (n?.kind === 'text' && !n.locked) applyWholeTextStyle(n, { textCase })
          }
        })
        break
      }
      case 'text-align-top':
      case 'text-align-middle':
      case 'text-align-bottom': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        const verticalAlign = command === 'text-align-top' ? 'top' : command === 'text-align-middle' ? 'center' : 'bottom'
        editor.updateProperties(textIds, n => applyWholeTextStyle(n, { verticalAlign }), '修改文字垂直对齐')
        break
      }
      case 'text-kern-default': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        editor.updateProperties(textIds, n => applyWholeTextStyle(n, { letterSpacing: 0 }), '重置字距')
        break
      }
      case 'toggle-text-direction': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        editor.updateProperties(textIds, n => applyWholeTextStyle(n, { direction: n.textStyle?.direction === 'rtl' ? 'ltr' : 'rtl' }), '切换书写方向')
        break
      }
      case 'text-direction-ltr':
      case 'text-direction-rtl': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        const direction = command === 'text-direction-rtl' ? 'rtl' : 'ltr'
        editor.updateProperties(textIds, n => applyWholeTextStyle(n, { direction }), '修改书写方向')
        break
      }
      case 'text-create-link': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text' && !editor.state.doc.nodes[id]?.locked)
        if (!textIds.length) break
        const first = editor.state.doc.nodes[textIds[0]]
        const currentLink = first.textRuns?.find(r => r.link)?.link ?? ''
        requestTextLinkDialog(editor, textIds, currentLink)
        break
      }
      case 'toggle-overview':
        editor.set({ showOverview: !editor.state.showOverview })
        break
      case 'text-change-typeface': {
        if (!editor.state.selection.length) break
        if (typeof document === 'undefined') break
        document.getElementById('design-properties-tab')?.click()
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-layer-typeface]')?.focus({ preventScroll: true }))
        break
      }
      case 'text-bold': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        applyCanvasBoldItalicToggle(editor, textIds, 'bold', '切换文字加粗')
        break
      }
      case 'text-italic': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        applyCanvasBoldItalicToggle(editor, textIds, 'italic', '切换文字斜体')
        break
      }
      case 'text-underline':
      case 'text-strikethrough': {
        const mark = command === 'text-underline' ? 'underline' : 'strikethrough'
        const parents = editor.parentMap(editor.state.doc)
        const textIds = editor.state.selection.filter(id => {
          const n = editor.state.doc.nodes[id]
          return n?.kind === 'text' && n.text.length > 0 && !isEffectivelyLocked(editor.state.doc, id, parents)
        })
        if (!textIds.length) break
        const allMarked = textIds.every(id => {
          const n = editor.state.doc.nodes[id]
          const runs = n.textRuns ?? []
          let pos = 0
          for (const run of runs) {
            if (run.start > pos || !run[mark]) return false
            pos = Math.max(pos, run.end)
          }
          return pos >= n.text.length
        })
        editor.change('修改文字样式', draft => {
          if (!allMarked) {
            if (draft.schemaVersion < 4) draft.schemaVersion = 4
          }
          const draftParents = editor.parentMap(draft)
          for (const id of textIds) {
            const n = draft.nodes[id]
            if (!n || n.kind !== 'text' || !n.text.length || isEffectivelyLocked(draft, id, draftParents)) continue
            const fonts = styleTextRange(n, 0, n.text.length, { [mark]: allMarked ? undefined : true }, sourceFonts(draft, n))
            storeRemappedSourceFonts(draft, n.id, fonts)
            if (n.textRuns) {
              n.textRuns = n.textRuns.filter(run => Object.keys(run).some(key => key !== 'start' && key !== 'end' && run[key as keyof typeof run] !== undefined))
              if (!n.textRuns.length) delete n.textRuns
            }
          }
        })
        break
      }
      case 'text-align-left':
      case 'text-align-center':
      case 'text-align-right':
      case 'text-align-justify': {
        const textIds = editor.state.selection.filter(id => editor.state.doc.nodes[id]?.kind === 'text')
        if (!textIds.length) break
        const align = command === 'text-align-left' ? 'start' : command === 'text-align-center' ? 'center' : command === 'text-align-right' ? 'end' : 'justify'
        editor.updateProperties(textIds, n => applyWholeTextStyle(n, { align }), '修改文字对齐')
        break
      }
      case 'reverse-order':
        if (interfacePreference.getSnapshot().uiMode === 'figma') reversePathDirection(editor)
        else reverseSelectionPath(editor)
        break
      case 'auto-layout': editor.autoLayout(); break
      case 'remove-auto-layout': editor.autoLayout('none'); break
      case 'bake-repeat': editor.bakeSelectionRepeats(); break
      case 'auto-pin-selection':
      case 'auto-pin-contents':
        if (interfacePreference.getSnapshot().uiMode === 'sketch')
          sketchAutoPin(editor, command === 'auto-pin-selection' ? 'selection' : 'contents')
        break
      case 'sketch-replace-with-component':
        requestSketchSelectionReplacement(editor,'component')
        break
      case 'sketch-replace-layer-style':
        requestSketchSelectionReplacement(editor,'paint')
        break
      case 'sketch-replace-text-style':
        requestSketchSelectionReplacement(editor,'text')
        break
      case 'create-component': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch') {
          if (!lockedSelectionIds(editor).length) editor.createComponent()
          break
        }
        const action = sketchComponentAction(before, editor.topSelection(), editor.parentMap(before))
        if (!action.enabled || lockedSelectionIds(editor).length) break
        if (action.kind === 'add') editor.addVariant(action.source)
        else if (action.kind === 'combine') editor.combineVariants()
        else if (requestSketchSymbolDialog(editor) === undefined) {
          const ids = editor.topSelection()
          if (ids.length > 1) editor.createSelectedComponents(false)
          else editor.createComponent()
        }
        break
      }
      case 'sketch-detach-all-contents':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') detachSketchSymbols(editor,'contents')
        break
      case 'detach-instance':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') detachSketchSymbols(editor,'instance')
        else if (!lockedSelectionIds(editor).length) {
          const ids = editor.topSelection().filter(id => {
            const node = editor.state.doc.nodes[id]
            return !!node?.instance && !node.instanceOrigin
          })
          if (ids.length) editor.change('分离实例', draft => {
            rememberDetachedLibraryComponents(draft, ids)
            for (const id of ids) detach(draft, id)
          })
        }
        break
      case 'mask-selection': {
        const { selection } = editor.state
        if (!selection.length || lockedSelectionIds(editor).length) break
        const selectedNodes = selection.map(id => before.nodes[id]).filter((node): node is DesignNode => !!node)
        if (selectedNodes.length !== selection.length ||
            selectedNodes.some(node => node.kind === 'slice' || node.kind === 'section' || !!node.componentSet)) break
        if (interfacePreference.getSnapshot().uiMode !== 'figma') {
          if (selection.length === 1) {
            const target = before.nodes[selection[0]]
            if (!target || target.instanceOrigin || (!target.visible && !target.mask)) break
            // A second ⌃⌘M on the mask group created by the first one unmasks
            // (#5834): dissolve the group like the Figma branch. It must never
            // promote the whole group into an outer mask clipping unrelated
            // upper siblings; a renamed group without a mask child keeps the
            // plain use-as-mask toggle below.
            if (target.kind === 'group' && (target.name === '蒙版组' || target.name === 'Mask group')) {
              const maskChildren = target.children.filter(id => before.nodes[id]?.mask)
              if (maskChildren.length === 1) {
                const plan = prepareSelectionUnwrap(before, [target.id], { fresh: true })
                editor.change('移除蒙版', draft => { applySelectionUnwrap(draft, plan) })
                break
              }
              if (maskChildren.length > 1) {
                editor.updateProperties(maskChildren, mask => {
                  mask.mask = false
                  delete mask.maskType
                  delete mask.maskChain
                }, '移除蒙版')
                break
              }
            }
            editor.updateProperties([target.id], (node, doc) => {
              node.mask = !node.mask
              if (node.mask) {
                node.maskType ??= 'shape'
                if (node.maskChain === 'break') delete node.maskChain
                if (doc.schemaVersion < 4) doc.schemaVersion = 4
              } else {
                delete node.maskType
                delete node.maskChain
              }
            }, target.mask ? '移除蒙版' : '用作蒙版')
          } else {
            const roots = editor.topSelection()
            if (roots.length < 2) break
            const masks = roots.map(id => before.nodes[id]).filter(node => node?.mask)
            if (masks.length) {
              // Multi-selecting an existing mask toggles it off instead of
              // wrapping the layers in a second, nested mask group.
              editor.updateProperties(masks.map(node => node.id), node => {
                node.mask = false
                delete node.maskType
                delete node.maskChain
              }, '移除蒙版')
            } else {
              editor.group(true)
            }
          }
          break
        }
        const roots = editor.topSelection()
        if (roots.some(id => before.nodes[id]?.kind === 'section')) break
        if (selection.length > 1 && roots.length < 2) break
        const parents = editor.parentMap()
        if (selection.length > 1) {
          // Figma wraps a multi-selection in its own Mask group. Applying the
          // flag to the bottom selected sibling in place made the mask own
          // every unselected sibling above it, silently clipping unrelated
          // layers (#2621). Only the selected roots may enter the wrapper.
          if (roots.some(id => {
            const node = before.nodes[id]
            return !node || node.instanceOrigin || (!node.visible && !node.mask)
          })) break
          const plan = prepareSelectionWrap(before, roots, { fresh: true })
          const first = before.nodes[plan.ids[0]]
          if (first.mask && roots.every(id => parents.get(id) === plan.parent)) {
            const holder = before.nodes[plan.parent]
            if (holder && isNamedMaskGroup(holder) &&
                holder.children.length === roots.length && holder.children.every(id => roots.includes(id))) {
              const unwrap = prepareSelectionUnwrap(before, [holder.id], { fresh: true })
              editor.change('移除蒙版', draft => { applySelectionUnwrap(draft, unwrap) },
                unwrap.entries.flatMap(entry => entry.children))
              break
            }
            editor.updateProperties([first.id], mask => {
              mask.mask = false
              delete mask.maskType
              if (mask.maskChain === 'start') delete mask.maskChain
            }, '移除蒙版')
            break
          }
          const group = node('group', 0, 0, plan.width, plan.height)
          configureSelectionWrapper(group, plan)
          group.name = interfacePreference.getSnapshot().locale === 'en' ? 'Mask group' : '蒙版组'
          editor.change('用作蒙版', draft => {
            const mask = draft.nodes[plan.ids[0]]
            if (!mask) throw new Error('蒙版目标已删除')
            mask.mask = true
            mask.maskType ??= 'alpha'
            mask.maskChain = 'start'
            if (draft.schemaVersion < 4) draft.schemaVersion = 4
            applySelectionWrap(draft, plan, group)
          }, [group.id])
          break
        }
        const targetId = selection[0]
        const target = targetId ? before.nodes[targetId] : undefined
        if (!target || target.instanceOrigin || (!target.visible && !target.mask)) break
        {
          if (isNamedMaskGroup(target) && target.children.some(id => before.nodes[id]?.mask)) {
            const plan = prepareSelectionUnwrap(before, [target.id], { fresh: true })
            editor.change('移除蒙版', draft => { applySelectionUnwrap(draft, plan) },
              plan.entries.flatMap(entry => entry.children))
            break
          }
          const parentId = parents.get(target.id)
          const holder = parentId ? before.nodes[parentId] : undefined
          const namedHolder = isNamedMaskGroup(holder)
          const hasOtherMaskChild = namedHolder && holder !== undefined && holder.children.some(cid => cid !== target.id && before.nodes[cid]?.mask)
          if (target.mask && parentId && namedHolder && !hasOtherMaskChild) {
            const plan = prepareSelectionUnwrap(before, [parentId], { fresh: true })
            editor.change('移除蒙版', draft => {
              applySelectionUnwrap(draft, plan)
              const released = draft.nodes[target.id]
              if (released) {
                released.mask = false
                delete released.maskType
                if (released.maskChain === 'start') delete released.maskChain
              }
            })
            break
          }
          if (target.mask) {
            editor.updateProperties([target.id], node => {
              node.mask = false
              delete node.maskType
              if (node.maskChain === 'start') delete node.maskChain
            }, '移除蒙版')
            break
          }
          // Inside a container (frame/group/section) with siblings above this layer,
          // Figma toggles mask in place so the bottom layer masks upper siblings immediately.
          // At page root (or with no siblings above), wrap in a Mask group (#2435).
          const holderIdx = holder ? holder.children.indexOf(target.id) : -1
          if (holder && holderIdx >= 0 && holderIdx < holder.children.length - 1) {
            editor.updateProperties([target.id], (child, draft) => {
              child.mask = true
              child.maskType ??= 'alpha'
              child.maskChain = 'start'
              if (draft.schemaVersion < 4) draft.schemaVersion = 4
            }, '用作蒙版')
            break
          }
          const plan = prepareSelectionWrap(before, [target.id], { fresh: true })
          const group = node('group', 0, 0, plan.width, plan.height)
          configureSelectionWrapper(group, plan)
          group.name = interfacePreference.getSnapshot().locale === 'en' ? 'Mask group' : '蒙版组'
          editor.change('用作蒙版', draft => {
            const child = draft.nodes[target.id]
            if (!child) throw new Error('蒙版目标已删除')
            child.mask = true
            child.maskType ??= 'alpha'
            child.maskChain = 'start'
            if (draft.schemaVersion < 4) draft.schemaVersion = 4
            applySelectionWrap(draft, plan, group)
          }, [target.id])
          break
        }
      }
      case 'mask-image': {
        if (interfacePreference.getSnapshot().uiMode === 'sketch' && canApplyMaskImage(editor)) applyMaskImage(editor)
        break
      }
      case 'sketch-mask-outline':
      case 'sketch-mask-alpha': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || lockedSelectionIds(editor).length) break
        const ids = editor.topSelection()
        if (!ids.length || ids.some(id => !before.nodes[id]?.mask || before.nodes[id].instanceOrigin)) break
        editor.updateProperties(ids, (node, doc) => {
          const mode = command === 'sketch-mask-alpha' ? 'alpha' : node.maskType === 'outline' ? 'outline' : 'shape'
          setMaskMode(doc, node, mode, true)
        }, '修改蒙版模式')
        break
      }
      case 'ignore-underlying-mask': {
        const ids = editor.topSelection().filter(id => {
          const n = before.nodes[id]
          return !!n && !n.instanceOrigin && !n.mask
        })
        if (!ids.length || lockedSelectionIds(editor).length) break
        const enable = ids.some(id => before.nodes[id]?.maskChain !== 'break')
        editor.updateProperties(ids, (node, doc) => {
          if (enable) {
            node.maskChain = 'break'
            if (doc.schemaVersion < 4) doc.schemaVersion = 4
          } else {
            delete node.maskChain
          }
        }, enable ? '忽略底层蒙版' : '恢复底层蒙版')
        break
      }
      case 'convert-section':
      case 'convert-frame':
      case 'convert-group': {
        const targetKind = command === 'convert-section' ? 'section' : command === 'convert-frame' ? 'frame' : 'group'
        if (interfacePreference.getSnapshot().uiMode === 'sketch') { changeSketchContainerType(editor, targetKind); break }
        convertFigmaContainerType(editor, targetKind)
        break
      }
      case 'figma-width-hug':
      case 'figma-width-fill':
      case 'figma-height-hug':
      case 'figma-height-fill': {
        const ids = editor.topSelection().filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        const parents = editor.parentMap(before)
        const axis = command.includes('width') ? 'width' : 'height'
        const mode = command.endsWith('-hug') ? 'hug' : 'fill'
        editor.updateProperties(ids, (target, draft) => {
          applyNodeSizing(draft, target, { [axis]: mode }, { figma: true, parentId: parents.get(target.id) })
        }, axis === 'width' ? '修改宽度模式' : '修改高度模式')
        break
      }
      case 'toggle-aspect-ratio-lock': {
        const ids = editor.topSelection().filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        const next = !ids.every(id => !!before.nodes[id].constrainProportions)
        editor.updateProperties(ids, target => { target.constrainProportions = next }, '锁定宽高比')
        break
      }
      case 'hide-other-layers': {
        const selected = new Set(editor.state.selection)
        if (!selected.size) break
        const parents = editor.parentMap(before)
        const keep = new Set<string>()
        for (const id of selected) {
          keep.add(id)
          for (let at = parents.get(id); at && before.nodes[at]; at = parents.get(at)) keep.add(at)
          const markSubtree = (nodeId: string) => {
            keep.add(nodeId)
            for (const child of before.nodes[nodeId]?.children ?? []) markSubtree(child)
          }
          markSubtree(id)
        }
        const pageObj = before.pages.find(p => p.id === page)
        if (!pageObj) break
        const toHide: string[] = []
        const collectSiblings = (children: readonly string[]) => {
          for (const child of children) {
            if (keep.has(child)) {
              const nodeObj = before.nodes[child]
              if (nodeObj && !selected.has(child)) collectSiblings(nodeObj.children)
            } else if (before.nodes[child]?.visible) {
              toHide.push(child)
            }
          }
        }
        collectSiblings(pageObj.children)
        if (toHide.length) editor.updateProperties(toHide, target => { target.visible = false }, '隐藏其他图层')
        break
      }
      case 'set-default-properties': {
        const id = editor.topSelection()[0]
        const target = id ? before.nodes[id] : undefined
        if (!target || lockedSelectionIds(editor).length) break
        const store = interfacePreference.getSnapshot().uiMode === 'sketch' ? sketchDefaultStyle : figmaDefaultStyle
        const locale = interfacePreference.getSnapshot().locale
        if (!store.capture(target)) {
          editor.notify(locale === 'en' ? 'The selected style is too large to use as a default.' : '所选样式规模过大，无法设为默认样式。')
          break
        }
        editor.notify(locale === 'en' ? 'Default properties updated.' : '已更新新建图形默认属性。')
        break
      }
      case 'move-to-page': {
        const target = before.pages.find(p => p.id === options.pageId && p.id !== page && !pageDivider(p))
        if (!target) return
        if (interfacePreference.getSnapshot().uiMode === 'sketch') {
          editor.moveLayersToPage(target.id)
          break
        }
        const moved = editor.topSelection()
        const receipt = editor.committedEditReceipt(editor.reparentMany(moved, target.id, undefined, []))
        if (!receipt) break
        const ownsMove = () => editor.state.doc === receipt.document && editor.state.version === receipt.revision &&
          editor.state.page === page && editor.sessionGeneration === epoch
        if (!ownsMove()) break
        const count = moved.length
        const layerName = count === 1 ? before.nodes[moved[0]]?.name : undefined
        const subject = layerName || `${count} 个图层`
        editor.notify(`已将 ${subject} 移动到 ${target.name}`, { key: 'layersMovedToPage', pageName: target.name, layerName, count, pageId: target.id, nodeIds: moved })
        break
      }
      case 'group':
        editor.group(false, undefined, 'group', { stack: interfacePreference.getSnapshot().uiMode === 'figma' ? 'front' : 'back' })
        break
      case 'ungroup': editor.ungroup(); break
      case 'sketch-container-frame': changeSketchContainerType(editor, 'frame'); break
      case 'sketch-container-graphic': changeSketchContainerType(editor, 'graphic'); break
      case 'sketch-container-group': changeSketchContainerType(editor, 'group'); break
      case 'sketch-container-section': changeSketchContainerType(editor, 'section'); break
      case 'section-selection':
        editor.group(false, undefined, 'section')
        break
      case 'sketch-choose-smart-layout': chooseSmartLayout(editor); break
      case 'sketch-toggle-smart-layout-pause': editor.toggleSketchSmartLayoutPause(); break
      case 'sketch-toggle-template': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || lockedSelectionIds(editor).length) break
        const ids = editor.topSelection()
        if (!ids.length || !ids.every(id => {
          const layer = before.nodes[id]
          return layer.kind === 'frame' && !layer.component && !layer.componentSet && !layer.instance && !layer.instanceOrigin
        })) break
        const enabled = ids.some(id => !before.nodes[id].sketchTemplate)
        editor.updateProperties(ids, node => {
          if (enabled) node.sketchTemplate = true
          else delete node.sketchTemplate
        }, '设置为模板')
        break
      }
      case 'select-children':
        editor.selectChildren()
        break
      case 'select-parent':
        editor.selectParent()
        break
      case 'sketch-send-to':
      case 'sketch-send-new-page':
      case 'sketch-send-components':
        requestSketchSend(editor, command, options.pageId)
        break
      case 'sketch-move-to-frame':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') moveSketchLayersToFrame(editor)
        break
      case 'sketch-move-up':
      case 'sketch-move-to-top':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') promoteSketchLayers(editor, command === 'sketch-move-to-top')
        break
      case 'bring-to-front': editor.reorder('front'); break
      case 'send-to-back': editor.reorder('back'); break
      case 'bring-forward': editor.reorder('forward'); break
      case 'send-backward': editor.reorder('backward'); break
      case 'lock-selection': editor.update(editor.state.selection, { locked: true }, '切换锁定'); break
      case 'unlock-selection': editor.update(lockedSelectionIds(editor), { locked: false }, '切换锁定'); break
      case 'hide-selection': editor.update(editor.state.selection, { visible: false }, '切换可见性'); break
      case 'show-selection': editor.update(editor.state.selection, { visible: true }, '切换可见性'); break
      case 'convert-vector': editor.convert(); break
      case 'image-expand': requestImageAssistant(editor, 'expand'); break
      case 'image-vectorize': requestImageAssistant(editor, 'vectorize'); break
      case 'outline-stroke': {
        if (interfacePreference.getSnapshot().uiMode === 'sketch') {
          await sketchConvertToOutlines(editor)
        } else {
          const layers = editor.topSelection().map(id => before.nodes[id]).filter(Boolean)
          if (layers.length && !lockedSelectionIds(editor).length) {
            const textOnly = layers.every(n => n.kind === 'text' && n.text.trim().length > 0)
            if (textOnly) await sketchConvertToOutlines(editor)
            else await editor.geometry('outline')
          }
        }
        action.result(ActionOutcome.observed, ActionReason.unobserved)
        break
      }
      case 'swap-fills-and-strokes': {
        const { locale } = interfacePreference.getSnapshot()
        swapSelectionPaints(editor, locale === 'en'
          ? 'Some selected layers have fills or borders that cannot be swapped.'
          : '选区包含无法交换填充与描边的图层。')
        break
      }
      case 'toggle-sketch-borders':
      case 'toggle-sketch-fills':
        if (interfacePreference.getSnapshot().uiMode === 'sketch' &&
            ['select', 'multiselect', 'scale', 'zoom'].includes(editor.state.tool))
          toggleSketchPaintVisibility(editor, command === 'toggle-sketch-fills' ? 'fills' : 'strokes')
        break
      case 'style-add-tint':
      case 'style-add-fill':
      case 'style-add-border': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch') break
        if (!commitPendingEdits(editor)) break
        const ids = editor.state.selection.filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        editor.update(ids, target => {
          if (command === 'style-add-border') {
            if (target.strokes.length < 16) target.strokes.push(sketchDefaultStroke('#000000', 1))
            return
          }
          // Tints live in the fill stack for plain groups, instances and
          // Sketch container frames/graphics. Plain groups render fills[0] as
          // tint, so Add Fill must not paint a gray tint overlay over children.
          const isPlainGroup = target.kind === 'group' && !target.booleanOperation && !target.instance
          const isTintContainer = target.kind === 'frame' || !!target.instance
          if (command === 'style-add-tint' && !(target.instance || isPlainGroup || isTintContainer)) return
          if (command === 'style-add-fill' && isPlainGroup) return
          if (target.fills.length >= 16) return
          if (command === 'style-add-tint' && isTintContainer) {
            if (!target.fills.some(entry => entry.id === 'sketch-instance-tint'))
              target.fills.push({ ...paint('#007aff'), id: 'sketch-instance-tint' })
          } else {
            const firstContainerFill = command === 'style-add-fill' && target.fills.length === 0 &&
              (target.kind === 'frame' || target.kind === 'section')
            target.fills.push(paint(command === 'style-add-tint' ? '#007aff' : firstContainerFill ? '#ffffff' : '#d9d9d9'))
          }
        }, command === 'style-add-border' ? '添加描边' : command === 'style-add-tint' ? '添加色调' : '添加填充')
        break
      }
      case 'style-add-shadow':
      case 'style-add-inner-shadow': {
        if (!commitPendingEdits(editor)) break
        const ids = editor.state.selection.filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        const kind = command === 'style-add-shadow' ? 'shadow' : 'inner-shadow'
        editor.update(ids, target => {
          if (target.effects.length >= 16) return
          const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
          if (sketch && !canAddSketchEffect(kind, target.effects, target)) return
          const added = effect(kind)
          if (sketch && kind === 'shadow') {
            added.shadowKnockout = true
            added.sketchShadowOffset = true
          }
          target.effects.push(added)
        }, '添加效果')
        break
      }
      case 'style-move-fills-to-tints':
      case 'style-copy-fills-to-tints': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) break
        const ids = editor.state.selection.filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        const copy = command === 'style-copy-fills-to-tints'
        let unsupported = false
        editor.update(ids, target => {
          const group = target.kind === 'group' && !target.booleanOperation && !target.instance
          if (group) {
            // Plain-group fills already composite as tints. Copying more than
            // one tint is not representable by the single-tint render graph,
            // so fail closed instead of silently dropping a copied tint.
            if (copy) unsupported = true
            return
          }
          if (!(target.instance || target.kind === 'frame')) return
          const existingTint = target.fills.find(entry => entry.id === 'sketch-instance-tint')
          if (copy && existingTint) { unsupported = true; return }
          const source = target.fills.find(entry =>
            entry.id !== 'sketch-instance-tint' && entry.visible && entry.kind === 'solid' && entry.opacity > 0)
          if (!source) {
            if (!existingTint) unsupported = true
            return
          }
          if (copy) {
            target.fills.push({ ...cloneValue(source), id: 'sketch-instance-tint' })
          } else {
            source.id = 'sketch-instance-tint'
          }
        }, copy ? '将填充复制到色调' : '将填充移至色调')
        if (unsupported) {
          editor.notify(interfacePreference.getSnapshot().locale === 'en'
            ? 'This tint combination cannot be represented exactly yet. Nothing was changed.'
            : '当前色调组合暂无法精确表示，文档未发生变化。')
        }
        break
      }
      case 'style-set-default-style': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) break
        const id = editor.topSelection()[0]
        const target = id ? before.nodes[id] : undefined
        if (!target || lockedSelectionIds(editor).length) break
        if (!sketchDefaultStyle.capture(target)) {
          editor.notify(interfacePreference.getSnapshot().locale === 'en'
            ? 'The selected style is too large to use as a default.'
            : '所选样式规模过大，无法设为默认样式。')
          break
        }
        editor.notify(interfacePreference.getSnapshot().locale === 'en'
          ? 'Set as the default style for new shapes.'
          : '已设为新建图形的默认样式。')
        break
      }
      case 'sketch-clip-content': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) break
        const ids = editor.state.selection.filter(id => {
          const node = before.nodes[id]
          return node && node.kind === 'frame' && !node.instanceOrigin
        })
        if (!ids.length || lockedSelectionIds(editor).length) break
        editor.update(ids, target => { target.clip = !target.clip }, '裁剪内容')
        break
      }
      case 'pin-left':
      case 'pin-right':
      case 'pin-top':
      case 'pin-bottom':
      case 'pin-all':
      case 'pin-none':
      case 'reset-pins': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) break
        const ids = editor.state.selection.filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        const parents = editor.parentMap(before)
        const references = new Map(ids.map(id => {
          const parent = before.nodes[parents.get(id) ?? '']
          return [id, { width: parent?.width ?? before.nodes[id].width, height: parent?.height ?? before.nodes[id].height }]
        }))
        editor.update(ids, target => {
          if (command === 'reset-pins') {
            delete target.constraints
            syncSketchUnpinnedAxes(target)
            return
          }
          const reference = references.get(target.id)!
          const constraints: Constraints = {
            horizontal: target.constraints?.horizontal ?? 'start',
            vertical: target.constraints?.vertical ?? 'start',
            referenceWidth: reference.width,
            referenceHeight: reference.height,
          }
          if (command === 'pin-left') constraints.horizontal = 'start'
          else if (command === 'pin-right') constraints.horizontal = 'end'
          else if (command === 'pin-top') constraints.vertical = 'start'
          else if (command === 'pin-bottom') constraints.vertical = 'end'
          else if (command === 'pin-all') { constraints.horizontal = 'stretch'; constraints.vertical = 'stretch' }
          else if (command === 'pin-none') { constraints.horizontal = 'scale'; constraints.vertical = 'scale' }
          target.constraints = constraints
          syncSketchUnpinnedAxes(target)
        }, command === 'reset-pins' ? '重置固定' : '修改固定')
        break
      }
      case 'sketch-width-fixed':
      case 'sketch-width-fit':
      case 'sketch-width-fill':
      case 'sketch-width-relative':
      case 'sketch-height-fixed':
      case 'sketch-height-fit':
      case 'sketch-height-fill':
      case 'sketch-height-relative': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) break
        const ids = editor.state.selection.filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        const axis = command.includes('width') ? 'width' : 'height'
        const mode = command.endsWith('-fixed') ? 'fixed' : command.endsWith('-fit') ? 'hug'
          : command.endsWith('-fill') ? 'fill' : 'relative'
        if (mode === 'hug' && ids.some(id => before.nodes[id].kind !== 'text' &&
          (!before.nodes[id].layout || before.nodes[id].layout?.mode === 'none'))) {
          editor.notify('仅文本或自动布局图层支持适应尺寸', { key: 'sketchFitRequiresLayout' })
          break
        }
        const parents = editor.parentMap(before)
        editor.update(ids, (target, doc) => {
          const nextSizing = { ...defaultSizing(), ...target.sizing, [axis]: mode }
          if (mode === 'relative') {
            const ratioKey = axis === 'width' ? 'widthRatio' : 'heightRatio'
            const currentRatio = nextSizing[ratioKey]
            if (target.sizing?.[axis] !== 'relative' || typeof currentRatio !== 'number' || !Number.isFinite(currentRatio)) {
              nextSizing[ratioKey] = sketchRelativeRatio(doc, target, axis, parents.get(target.id)) ?? 1
            }
          } else if (axis === 'width') {
            delete nextSizing.widthRatio
          } else {
            delete nextSizing.heightRatio
          }
          target.sizing = nextSizing
          if (axis === 'width' && target.kind === 'text') applyWholeTextStyle(target, { wrap: nextSizing.width !== 'hug' })
        }, axis === 'width' ? '修改宽度模式' : '修改高度模式')
        break
      }
      case 'sketch-remove-unused-styles': {
        if (!commitPendingEdits(editor)) break
        const ids = editor.state.selection.filter(id => before.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        editor.update(ids, target => {
          for (const field of ['fills', 'strokes'] as const) {
            for (let index = target[field].length - 1; index >= 0; index--) {
              if (target[field][index].visible === false) removePaintRow(target, field, index)
            }
          }
          filterEffectRows(target, entry => entry.visible !== false)
        }, '移除未使用的样式')
        break
      }
      case 'convert-groups-to-frames': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) break
        convertPageGroupsToFrames(editor)
        break
      }
      case 'remove-fill':
      case 'remove-stroke': {
        // Figma clears the whole stack on the unlocked top selection. A locked
        // layer, a child of a locked ancestor, and a descendant of another
        // selected layer are not targets. One undo restores those same layers.
        // An empty stack does not write history.
        const fills = command === 'remove-fill'
        const stack = fills ? 'fills' : 'strokes'
        // Fill applies to the top editable selection. Stroke applies to
        // every selected layer that owns the paint, including locked and
        // hidden layers and a selected child of another selected layer.
        const selection = fills ? editor.topSelection() : editor.state.selection
        const ids = selection.filter(id => nodeHasRemovablePaint(editor.state.doc.nodes[id], stack))
        if (!ids.length) break
        if (fills) editor.update(ids, node => clearStyleStack(node, stack), '去掉填充')
        else editor.updateProperties(ids, node => clearStyleStack(node, stack), '去掉描边')
        break
      }
      case 'flatten':
        await editor.flattenSelection(interfacePreference.getSnapshot().uiMode === 'figma' ? 'front' : 'back')
        break
      case 'flatten-to-bitmap':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') await flattenSelectionToBitmap(editor)
        break
      case 'fit-pixel-bounds':
        if (interfacePreference.getSnapshot().uiMode === 'sketch') fitSelectionToPixelBounds(editor)
        break
      case 'round-to-pixel':
        roundSelectionToPixels(editor)
        break
      case 'flip-horizontal':
      case 'flip-vertical': {
        if (editor.state.selection.some(id => editor.state.doc.nodes[id]?.kind === 'section')) break
        const top = editor.topSelection()
        if (isMultiFrameSelection(editor.state.doc, top) && !lockedSelectionIds(editor).length) {
          multiFrameLocalTransform(editor, top, command)
          break
        }
        const box = editor.selectionBounds()
        if (!box || editor.selectionSplitsLocked()) break
        const horizontal = command === 'flip-horizontal'
        editor.transformSelection(horizontal ? [-1, 0, 0, 1, 2 * box.x + box.width, 0] : [1, 0, 0, -1, 0, 2 * box.y + box.height], horizontal ? '水平翻转' : '垂直翻转')
        break
      }
      case 'rotate-180':
      case 'rotate-90-left':
      case 'rotate-90-right': {
        if (editor.state.selection.some(id => editor.state.doc.nodes[id]?.kind === 'section')) break
        const top = editor.topSelection()
        if (lockedSelectionIds(editor).length) break
        const customPivot = selectionPivotWorld(editor)
        if (!customPivot && isMultiFrameSelection(editor.state.doc, top)) {
          multiFrameLocalTransform(editor, top, command)
          break
        }
        const box = editor.selectionBounds()
        if (!box && !customPivot) break
        // A custom rotation origin owns every rotation of the current selection.
        const center = customPivot ?? selectionRotationCenterWorld(editor) ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        const matrix: DesignNode['transform'] = command === 'rotate-180'
          ? [-1, 0, 0, -1, 0, 0]
          : command === 'rotate-90-right'
            ? [0, 1, -1, 0, 0, 0]
            : [0, -1, 1, 0, 0, 0]
        const label = command === 'rotate-180' ? '旋转 180°' : command === 'rotate-90-right' ? '顺时针旋转 90°' : '逆时针旋转 90°'
        editor.transformSelection(around(center, matrix), label)
        break
      }
      case 'fill-rule-evenodd':
      case 'fill-rule-nonzero':
        setSelectionFillRule(editor, command === 'fill-rule-evenodd' ? 'evenodd' : 'nonzero')
        break
      case 'sketch-add-fade': {
        if (interfacePreference.getSnapshot().uiMode !== 'sketch') break
        const ids = editor.state.selection.filter(id => editor.state.doc.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        editor.updateProperties(ids, (target, draft) => {
          if (!canUseSketchFade(target) || target.sketchFade) return
          target.sketchFade = defaultSketchFade()
          if (draft.schemaVersion < 38) draft.schemaVersion = 38
        }, interfacePreference.getSnapshot().uiMode === 'sketch' ? '添加渐隐' : '添加淡化')
        if (ids.length === 1 && editor.state.doc.nodes[ids[0]]?.sketchFade) {
          editor.set({ sketchFadeEdit: { id: ids[0], stop: 0 } })
        }
        break
      }
      case 'sketch-add-glass':
      case 'sketch-add-layer-blur':
      case 'sketch-add-background-blur':
      case 'sketch-add-motion-zoom-blur': {
        const ids = editor.state.selection.filter(id => editor.state.doc.nodes[id])
        if (!ids.length || lockedSelectionIds(editor).length) break
        const uiMode = interfacePreference.getSnapshot().uiMode
        const kind = command === 'sketch-add-glass' ? 'glass'
          : command === 'sketch-add-layer-blur' ? (uiMode === 'sketch' ? 'gaussian-blur' : 'blur')
          : command === 'sketch-add-background-blur' ? 'background-blur'
          : 'motion-blur'
        editor.updateProperties(ids, (target, draft) => {
          if (target.effects.length >= 16) return
          if (uiMode === 'sketch' && !canAddSketchEffect(kind, target.effects, target)) return
          const added = kind === 'glass' ? createGlassEffect(uiMode) : effect(kind)
          if (uiMode === 'sketch' && kind === 'background-blur') added.sketchBackdrop = true
          if (kind === 'blur' || kind === 'gaussian-blur' || kind === 'background-blur' || kind === 'motion-blur') {
            added.radius = uiMode === 'figma' ? 4 : 10
          }
          if (kind === 'motion-blur') added.motionAngle = 0
          if (added.glass) {
            prepareGlassFill(target, uiMode)
            if (draft.schemaVersion < 5) draft.schemaVersion = 5
          }
          if ((kind === 'gaussian-blur' || kind === 'motion-blur') && draft.schemaVersion < 18) draft.schemaVersion = 18
          target.effects.push(added)
        }, '添加效果')
        break
      }
      case 'toggle-rotation-origin': {
        if (!editor.topSelection().length) break
        const current = editor.selectionPivot
        editor.setSelectionPivot({ point: current?.point ?? { x: .5, y: .5 }, visible: !current?.visible })
        break
      }
      case 'select-all': editor.select(selectAllCanvasIds(editor.state.doc, editor.state.page, editor.state.selection, options.shortcutProfile ?? getShortcutProfile())); break
      case 'select-all-force':
      case 'select-all-top-level':
        if (interfacePreference.getSnapshot().uiMode === 'sketch' && (options.shortcutProfile ?? getShortcutProfile()) === 'sketch-like') {
          const { doc, page, selection } = editor.state
          editor.select(command === 'select-all-force' ? selectAllForceCanvasIds(doc, page, selection) : selectTopLevelCanvasIds(doc, page))
        }
        break
    }
  } catch (error) { action.result(ActionOutcome.rejected, ActionReason.validation); editor.notify(error instanceof Error ? error.message : String(error)) }
  finally {
    stopFence()
    // Clipboard parsing/layout may temporarily install another document's fonts.
    // Restore the *current* document, including after asynchronous cancellation
    // or a successful paste which adopted additional embedded fonts.
    if (command === 'copy' || command === 'cut' || command.startsWith('paste')) activateDocumentFonts(editor.state.doc)
  }
  } finally { action.finish() }
}
