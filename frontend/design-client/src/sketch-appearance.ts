import { useSyncExternalStore } from 'react'
import type { DesignDocument } from './model'
import { useInterfacePreferences } from './interface-preference'
import { sketchPageColor } from './sketch-page-color'

const media = () => typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: dark)')
const subscribe = (notify: () => void) => {
  const query = media()
  query?.addEventListener?.('change', notify)
  return () => query?.removeEventListener?.('change', notify)
}
const systemIsDark = () => media()?.matches === true
export function useSketchAppearance() {
  const { sketchAppearance, sketchCanvas, uiMode } = useInterfacePreferences()
  const systemDark = useSyncExternalStore(subscribe, systemIsDark, () => false)
  const dark = uiMode === 'sketch' && (sketchAppearance === 'dark' || sketchAppearance === 'system' && systemDark)
  const paper = uiMode !== 'sketch' ? undefined :
    sketchCanvas === 'dark' || sketchCanvas === 'system' && dark ? '#121212' :
    '#f5f5f5'
  return { dark, paper }
}

// Screen-only background for pages with no authored color. Keep the exact
// immutable source identity for gesture acknowledgements, thumbnails and history.
// No authored paint, image, explicit page color or exported pixel is inverted.
const source = new WeakMap<DesignDocument, DesignDocument>()
const backgrounds = new WeakMap<DesignDocument, { pageId: string; color: string; view: DesignDocument }>()
export function paperDocument(doc: DesignDocument, pageId: string, color?: string) {
  if (!color) return doc
  const page = doc.pages.find(item => item.id === pageId)
  if (!page || sketchPageColor(doc, page).enabled || page.background === color) return doc
  // Cancel/undo can return to exactly the document that was presented
  // before the gesture. Reuse its projected identity for that frame too.
  const cached = backgrounds.get(doc)
  if (cached?.pageId === pageId && cached.color === color) return cached.view
  const projected = { ...doc, pages: doc.pages.map(p => p === page ? { ...p, background: color } : p) }
  backgrounds.set(doc, { pageId, color, view: projected })
  source.set(projected, doc)
  return projected
}
export function authoredPageDocument(doc: DesignDocument) {
  return source.get(doc) ?? doc
}
