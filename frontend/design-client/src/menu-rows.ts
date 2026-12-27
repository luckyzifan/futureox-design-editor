export const MIN_ROW_MENU_HEIGHT = 160

/**
 * Height of the scroll box for a menu taller than its room: the box ends on the
 * bottom edge of the last row that fits, so the window edge never cuts a row
 * (#2969). `rows` are measured from the box's padding edge. A room shorter than
 * `minimum`, or one where not a single row fits, keeps that minimum instead; some
 * clipping is then unavoidable.
 */
export function wholeRowsHeight(rows: readonly { top: number; height: number }[], room: number, minimum = MIN_ROW_MENU_HEIGHT) {
  let cut = 0
  for (const row of rows) {
    const end = row.top + row.height
    if (end > room) break
    cut = end
  }
  return room < minimum || cut === 0 ? minimum : cut
}

/**
 * Border-box maxHeight for a menu that fits the available room. An overflowing
 * menu stops on the bottom edge of its last whole direct child row instead of
 * clipping that row at the viewport edge (#4751).
 */
export function wholeRowsMaxHeight(element: HTMLElement, available: number) {
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(element) : null
  const borderTop = parseFloat(style?.borderTopWidth ?? '') || 0
  const borderBottom = parseFloat(style?.borderBottomWidth ?? '') || 0
  if (element.scrollHeight + borderTop + borderBottom <= available) return available
  const rows = Array.from(element.children)
    .filter((row): row is HTMLElement => typeof HTMLElement !== 'undefined' && row instanceof HTMLElement && !row.classList.contains('menu-scroll-hint'))
    .map(row => ({ top: row.offsetTop, height: row.offsetHeight }))
  const bounded = wholeRowsHeight(rows, available - borderTop - borderBottom, 0)
  return bounded > 0 ? Math.min(available, bounded + borderTop + borderBottom) : available
}
