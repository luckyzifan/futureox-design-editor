const INSPECTOR_EDIT_TARGETS = '.properties-workspace, .properties-content, .inspector, .inspector-scroll, .text-style-panel, [data-property-section]'
const TEXT_EDITOR_POPOVER_TARGETS = '.property-color-popover, .figma-font-popover, .figma-shared-style-popover, .rich-text-editor-font-menu, .figma-font-style-menu-toolbar'

/** Right-inspector controls keep an active canvas text session alive while
 * focus is in the property panels. */
export function isTextEditorInspectorTarget(target: Element | null | undefined): boolean {
  return !!target?.closest?.(INSPECTOR_EDIT_TARGETS)
}

export function isTextEditorPopoverTarget(target: Element | null | undefined): boolean {
  return !!target?.closest?.(TEXT_EDITOR_POPOVER_TARGETS)
}

export function isTextEditorKeepAliveTarget(target: Element | null | undefined): boolean {
  return isTextEditorInspectorTarget(target) || isTextEditorPopoverTarget(target)
}
