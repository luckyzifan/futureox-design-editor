import { useSyncExternalStore } from 'react'
import { desktopBridge } from './desktop'
import type { DesignDocument } from './model'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { registerPaperPageProjection } from './paper-page-projection'
import { sketchPageColor } from './sketch-page-color'

type NativeAppearanceEvent = { shouldUseDarkColors: boolean; themeSource: 'system' | 'light' | 'dark' }

const media = () => typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: dark)')

// Host-owned nativeTheme state (when Electron reports it) takes precedence over
// matchMedia because Chromium's prefers-color-scheme can lag or miss programmatic
// nativeTheme.themeSource updates on macOS.
const listeners = new Set<() => void>()
let hostSystemDark: boolean | null = null
let activeCleanup: (() => void) | null = null

function emitAppearanceChange() {
  for (const listener of listeners) listener()
}

export function applyNativeSystemAppearance(value: NativeAppearanceEvent | { shouldUseDarkColors?: unknown } | null | undefined) {
  if (!value || typeof value.shouldUseDarkColors !== 'boolean') return
  if (hostSystemDark === value.shouldUseDarkColors) return
  hostSystemDark = value.shouldUseDarkColors
  emitAppearanceChange()
}

function attachSystemListeners() {
  if (activeCleanup) return
  const query = media()
  const onMediaChange = (event?: MediaQueryListEvent) => {
    const matches = typeof event?.matches === 'boolean' ? event.matches : media()?.matches === true
    if (hostSystemDark !== null) hostSystemDark = matches
    emitAppearanceChange()
  }
  query?.addEventListener?.('change', onMediaChange)
  const legacyListener = query && !query.addEventListener && typeof query.addListener === 'function'
  if (legacyListener) query.addListener(onMediaChange)
  const bridge = desktopBridge()
  let cancelled = false
  const unsubscribeHost = bridge?.onSystemAppearanceChange?.(value => {
    if (!cancelled) applyNativeSystemAppearance(value)
  })
  if (bridge?.getSystemAppearance) {
    void bridge.getSystemAppearance().then(
      result => {
        if (!cancelled && result.status === 'ok') applyNativeSystemAppearance(result)
      },
      () => undefined,
    )
  }
  activeCleanup = () => {
    cancelled = true
    query?.removeEventListener?.('change', onMediaChange)
    if (legacyListener) query?.removeListener?.(onMediaChange)
    unsubscribeHost?.()
    hostSystemDark = null
    activeCleanup = null
  }
}

const subscribe = (notify: () => void) => {
  listeners.add(notify)
  attachSystemListeners()
  return () => {
    listeners.delete(notify)
    if (listeners.size === 0) activeCleanup?.()
  }
}
const systemIsDark = () => (hostSystemDark !== null ? hostSystemDark : media()?.matches === true)
/** Current host-owned Sketch appearance without React subscription (plugins). */
export function currentSketchTheme(): 'light' | 'dark' {
  const prefs = interfacePreference.getSnapshot()
  if (prefs.sketchAppearance === 'dark') return 'dark'
  if (prefs.sketchAppearance === 'light') return 'light'
  if (typeof document !== 'undefined' && document.documentElement?.getAttribute('data-sketch-appearance') === 'dark') return 'dark'
  return systemIsDark() ? 'dark' : 'light'
}

export function useSketchAppearance() {
  const { sketchAppearance, sketchCanvas, uiMode } = useInterfacePreferences()
  const systemDark = useSyncExternalStore(subscribe, systemIsDark, () => false)
  const dark = sketchAppearance === 'dark' || (sketchAppearance === 'system' && systemDark)
  const figmaDark = uiMode === 'figma' && dark
  const sketchDark = uiMode === 'sketch' && dark
  const paper = uiMode === 'sketch'
    ? (sketchCanvas === 'dark' || (sketchCanvas === 'system' && sketchDark) ? '#121212' : '#f5f5f5')
    : (figmaDark ? '#1e1e1e' : undefined)
  return { dark: sketchDark || figmaDark, sketchDark, figmaDark, paper }
}

// Screen-only background for pages with no authored color. Project all
// uncolored pages once per (doc, color) so switching pages in Sketch mode
// preserves a single projected DesignDocument identity, keeps PageResidencyCache
// intact, and avoids full-document patch re-validation on every page switch.
// No authored paint, image, explicit page color or exported pixel is inverted.
const source = new WeakMap<DesignDocument, DesignDocument>()
const backgrounds = new WeakMap<DesignDocument, { color: string; view: DesignDocument }>()
const projectedPages = new WeakMap<DesignDocument['pages'], { color: string; meta: unknown; pages: DesignDocument['pages']; changed: boolean }>()

function paperBackgroundDocument(doc: DesignDocument, color?: string) {
  if (!color) return doc
  // Cancel/undo and multi-page switches can reuse the exact projected identity.
  const cached = backgrounds.get(doc)
  if (cached?.color === color) return cached.view
  const pageMeta = doc.designSystem?.sketchContainers?.sketchPageMetadata
  let priorPages = projectedPages.get(doc.pages)
  if (!priorPages || priorPages.color !== color || priorPages.meta !== pageMeta) {
    let changed = false
    const pages = doc.pages.map(p => {
      if (sketchPageColor(doc, p).enabled || p.background === color) return p
      changed = true
      return { ...p, background: color }
    })
    priorPages = { color, meta: pageMeta, pages: changed ? pages : doc.pages, changed }
    projectedPages.set(doc.pages, priorPages)
  }
  if (!priorPages.changed) return doc
  // A node-only edit is still incremental after projection. Reusing the
  // immutable page table avoids sending a page replacement to the renderer
  // and rebuilding its scene index for every new transform.
  const projected = { ...doc, pages: priorPages.pages }
  backgrounds.set(doc, { color, view: projected })
  source.set(projected, doc)
  registerPaperPageProjection(projected, doc, priorPages.pages, color)
  return projected
}

export function paperDocument(doc: DesignDocument, _pageId: string, color?: string) {
  // Both layouts display the exact authored glass optics, including Liquid
  // Glass tintColor; only the screen paper background is projected.
  return paperBackgroundDocument(doc, color)
}
export function authoredPageDocument(doc: DesignDocument) {
  return source.get(doc) ?? doc
}
