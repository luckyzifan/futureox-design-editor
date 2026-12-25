import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { desktopBridge } from './desktop'
import type { LocalFontItem } from './font-family-groups'
import { listAllDesktopFonts, onDesktopFontCatalogInvalidated } from './kernel/host-font-resolver'

// Cache native system font listings per DesktopFonts object instance so real Electron
// stays 0ms instant after the first open while per-test mock objects never leak across tests.
export const nativeCatalogCache = new WeakMap<object, LocalFontItem[]>()
const nativeCatalogInFlight = new WeakMap<object, Promise<void>>()
let webCatalogCache: LocalFontItem[] | undefined
let catalogEpoch = 0
const catalogListeners = new Set<() => void>()

export function bumpCatalogEpoch() {
  catalogEpoch++
  catalogListeners.forEach((listener) => listener())
}

export function currentCatalogEpoch() {
  return catalogEpoch
}

export function setWebCatalogCache(items: LocalFontItem[]) {
  webCatalogCache = items
}

onDesktopFontCatalogInvalidated((bridge) => {
  if (bridge) {
    nativeCatalogCache.delete(bridge)
    bumpCatalogEpoch()
  }
})

export function subscribeCatalog(listener: () => void) {
  catalogListeners.add(listener)
  return () => {
    catalogListeners.delete(listener)
  }
}

export function readCachedLocalFonts(nativeObj: object | undefined): LocalFontItem[] {
  if (nativeObj) return nativeCatalogCache.get(nativeObj) ?? []
  return webCatalogCache ?? []
}

/**
 * Subscribe to the cached host font catalog and, when `autoLoadDesktop` is true
 * in Electron Desktop (`desktopBridge()?.fonts`), populate the native catalog
 * once so imported Sketch/FIG source font names resolve to installed host faces
 * without mutating `doc.fonts` or prompting browser `queryLocalFonts()`.
 */
export function useHostLocalFonts(autoLoadDesktop = false): LocalFontItem[] {
  const native = desktopBridge()?.fonts
  const epoch = useSyncExternalStore(subscribeCatalog, currentCatalogEpoch, () => 0)
  const localFonts = useMemo(() => {
    void epoch
    return readCachedLocalFonts(native)
  }, [native, epoch])

  useEffect(() => {
    if (!autoLoadDesktop || !native || nativeCatalogCache.has(native) || nativeCatalogInFlight.has(native)) {
      return
    }
    const task = Promise.resolve()
      .then(() => listAllDesktopFonts(native))
      .then((result) => {
        if (result.status === 'ok') {
          nativeCatalogCache.set(native, result.fonts)
          bumpCatalogEpoch()
        }
      })
      .catch((error) => {
        // Ignore background host font enumeration errors; manual picker retains diagnostics.
        void error
      })
      .finally(() => {
        nativeCatalogInFlight.delete(native)
      })
    nativeCatalogInFlight.set(native, task)
  }, [autoLoadDesktop, native])

  return localFonts
}
