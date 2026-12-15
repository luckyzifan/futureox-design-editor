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
