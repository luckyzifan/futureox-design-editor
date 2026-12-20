/** Page-row action menu. Figma and Sketch do not share one fixed list:
 * Figma offers a reopenable page link (only when the host supplies one) and a
 * one-step "Move to top" for the last page; Sketch keeps its single-page menu
 * to Duplicate then Rename instead of showing disabled move/delete rows. */
export const PAGE_MENU_ACTIONS = [
  'copy-link',
  'rename',
  'duplicate',
  'add-divider',
  'export-page',
  'move-up',
  'move-down',
  'move-to-top',
  'delete',
] as const

export type PageMenuAction = typeof PAGE_MENU_ACTIONS[number]
export type PageMenuMode = 'figma' | 'sketch'

export function pageMenuActions(
  mode: PageMenuMode,
  index: number,
  count: number,
  canCopyLink = false,
): PageMenuAction[] {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || count < 1 || index < 0 || index >= count)
    throw new Error('Invalid page menu position')
  // The native Sketch context menu keeps only the operations a page can own;
  // a single-page document has no ordering or removal to offer here.
  if (mode === 'sketch')
    return count <= 1
      ? ['duplicate', 'rename', 'add-divider', 'export-page']
      : ['duplicate', 'rename', 'add-divider', 'export-page', 'move-up', 'move-down', 'delete']
  const actions: PageMenuAction[] = []
  // A link is only real when the host supplies a reopenable route; a local-only
  // document stays without a public address rather than inventing one.
  if (canCopyLink) actions.push('copy-link')
  actions.push('rename', 'duplicate', 'add-divider', 'export-page')
  if (index > 0) actions.push('move-up')
  if (index < count - 1) actions.push('move-down')
  else if (index > 0) actions.push('move-to-top')
  actions.push('delete')
  return actions
}
