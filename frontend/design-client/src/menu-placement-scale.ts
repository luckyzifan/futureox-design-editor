/**
 * Coordinate space of portaled menus. Body-portaled menus are scaled around
 * their top-left corner by styles.css, while dialogs inside the zoomed editor
 * shell inherit CSS zoom on every offset and size. Both report trigger rects in
 * visual viewport pixels, so sizes must be converted back once (#4725).
 */
export function menuPlacementScale(menu: HTMLElement | null, portal: HTMLElement | null) {
  if (typeof document === 'undefined') return { scale: 1, zoom: false }
  const root = document.documentElement
  const declared = root?.getAttribute('data-interface-scale')
  if (declared == null) return { scale: 1, zoom: false }
  const raw = root?.style.getPropertyValue('--workspace-ui-scale') || declared
  const parsed = Number(raw)
  const scale = Number.isFinite(parsed) && parsed > 0 ? parsed : 1
  if (scale === 1) return { scale: 1, zoom: false }
  const host = menu?.parentElement ?? portal
  if (host === document.body) return { scale, zoom: false }
  // The file menu portals through a wrapper (`body > .file-menu-layer >
  // .file-menu`); the body-child scale rule reaches the menu inside it.
  if (host?.classList.contains('file-menu-layer')) return { scale, zoom: false }
  if (host && typeof host.closest === 'function' && host.closest('.editor-shell')) return { scale, zoom: true }
  return { scale: 1, zoom: false }
}

/** Scale the styles.css body-portal rule applies to menus that always portal
 * into document.body (`body > :is(…)`); 1 when interface scaling is off. */
export function bodyPortalScale(): number {
  if (typeof document === 'undefined') return 1
  return menuPlacementScale(null, document.body).scale
}
