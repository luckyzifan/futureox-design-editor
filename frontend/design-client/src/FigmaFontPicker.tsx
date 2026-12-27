import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import { isBundledCjkTypeface, isBundledTypeface, loadBundledCjkTypeface, loadBundledTypeface } from './bundled-import-fonts'
import { desktopBridge } from './desktop'
import { pickedFilesToFiles } from './host-picked-files'
import { menuPlacementScale } from './menu-placement-scale'
import { useBodyOverlayPresence } from './workspace-body-state'
import { modalOwnsKeyboard, releaseFocusToCanvas } from './modal-keyboard'
import type { Editor } from './engine'
import {
  activeDigestSourceFontKey,
  buildUnifiedFontFamilies,
  ensureBundledFamilyPreviews,
  ensureLiveFontPreviews,
  familyPreviewCssStack,
  filterUnifiedFontFamilies,
  pickBestStyleInFamily,
  resolveActiveFamilyAndStyle,
  type BrowserLocalFont,
  type FontFilterTab,
  type LocalFontItem,
  type UnifiedFontFamily,
  type UnifiedFontStyleOption,
} from './font-family-groups'
import { FONT_IMPORT_ACCEPT, type FontUploadFile } from './font-file-import'
import { DEFAULT_FONT_FAMILY } from './font-family-resolution'
import type { FontResource } from './font-matching'
import { withFontResource } from './font-management'
import { importStep, ImportOwner, type ImportRequest } from './import-ownership'
import { defaultTextStyle, type DesignDocument } from './model'
import { allParents } from './geometry'
import { interfacePreference, useInterfacePreferences, type UiMode } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { applyWholeTextStyle } from './text'
import { unbindNodeProperties } from './node-bindings'
import { commitPendingEdits } from './pending-edits'
import { propertyStatusText, usePropertyText, type PropertyStatus } from './property-interface-messages'
import { resourceLimits } from './resource-budget'
import { base64ToBytes, sha256HexBytes } from './shared/encoding'
import { browserFontResource, nativeFontResource } from './SystemFontPicker'
import {
  invalidateDesktopHostFontCache,
  isStaleDesktopFontError,
  listAllDesktopFonts,
} from './kernel/host-font-resolver'
import {
  bumpCatalogEpoch,
  currentCatalogEpoch,
  nativeCatalogCache,
  readCachedLocalFonts,
  setWebCatalogCache,
  subscribeCatalog,
} from './host-local-fonts'
export { useHostLocalFonts } from './host-local-fonts'

const queryLocalFontsFn = () =>
  (typeof window !== 'undefined'
    ? (window as unknown as { queryLocalFonts?: () => Promise<BrowserLocalFont[]> }).queryLocalFonts
    : undefined)

async function computeResourceDigestId(resource: FontResource): Promise<string> {
  return `${await sha256HexBytes(base64ToBytes(resource.data))}-${resource.index || 0}`
}

function localErrorStatus(error: unknown): PropertyStatus {
  if (error && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError') {
    return '本机字体访问未获授权；可重新授权或导入 TTF / OTF 字体'
  }
  return String(error)
}

export async function resolveFontStyleResource(
  option: UnifiedFontStyleOption,
  request: ImportRequest | undefined,
  mergedDocFonts?: Record<string, FontResource>,
): Promise<{ fontId: string; weight: number; italic: boolean; resource?: FontResource }> {
  const step = <T,>(work: () => Promise<T>) => (request ? importStep(request, work) : work())

  if (option.fontId === 'default') {
    return { fontId: 'default', weight: option.weight, italic: option.italic }
  }

  if (option.fontId && mergedDocFonts && Object.hasOwn(mergedDocFonts, option.fontId)) {
    return { fontId: option.fontId, weight: option.weight, italic: option.italic }
  }

  if (option.fontId && isBundledTypeface(option.fontId)) {
    const signal = request?.signal ?? new AbortController().signal
    const resource = await step(() => loadBundledTypeface(option.fontId!, signal))
    return { fontId: option.fontId, weight: option.weight, italic: option.italic, resource }
  }

  if (option.fontId && isBundledCjkTypeface(option.fontId)) {
    const signal = request?.signal ?? new AbortController().signal
    const resource = await step(() => loadBundledCjkTypeface(option.fontId!, signal))
    return { fontId: option.fontId, weight: option.weight, italic: option.italic, resource }
  }

  if (option.localFont) {
    const local = option.localFont
    let resource: FontResource
    if (local.browserFont) {
      resource = await step(() => browserFontResource(local.browserFont!))
    } else {
      const native = desktopBridge()?.fonts
      if (!native) throw new Error('本机字体访问已不可用')
      const result = await step(() => native.read({ id: local.id }))
      if (result.status !== 'ok') {
        if (isStaleDesktopFontError(result)) invalidateDesktopHostFontCache(native)
        throw new Error(result.status === 'cancelled' ? '已取消' : result.message)
      }
      const limitMiB = Math.round(resourceLimits().maxDocumentFontBytes / 1024 / 1024)
      if (result.data.length > Math.ceil(resourceLimits().maxDocumentFontBytes / 3) * 4) {
        throw new Error(`字体资源超过 ${limitMiB} MiB`)
      }
      resource = nativeFontResource(result)
    }
    const id = await step(() => computeResourceDigestId(resource))
    return { fontId: id, weight: option.weight, italic: option.italic, resource }
  }

  return { fontId: option.fontId || 'default', weight: option.weight, italic: option.italic }
}

export function useUnifiedFontCatalog(params: {
  docFonts?: DesignDocument['fonts']
  draftFonts?: Record<string, FontResource>
  activeFontId: string
  activeWeight: number
  activeItalic?: boolean
  hostFont?: LocalFontItem
}) {
  const native = desktopBridge()?.fonts
  const epoch = useSyncExternalStore(subscribeCatalog, currentCatalogEpoch, () => 0)
  const localFonts = useMemo(() => {
    void epoch
    return readCachedLocalFonts(native)
  }, [native, epoch])

  const digestActiveKey = activeDigestSourceFontKey(params.activeFontId)
  const families = useMemo(
    () =>
      buildUnifiedFontFamilies({
        docFonts: params.docFonts,
        draftFonts: params.draftFonts,
        localFonts,
        activeFontId: digestActiveKey || undefined,
      }),
    [params.docFonts, params.draftFonts, localFonts, digestActiveKey],
  )

  const active = useMemo(
    () =>
      resolveActiveFamilyAndStyle(
        families,
        params.activeFontId,
        params.activeWeight,
        params.activeItalic ?? false,
        params.hostFont,
      ),
    [families, params.activeFontId, params.activeWeight, params.activeItalic, params.hostFont],
  )

  return {
    families,
    localFonts,
    hasLocalSupport: !!native || !!queryLocalFontsFn(),
    isElectronFonts: !!native,
    activeFamily: active.family,
    activeStyle: active.style,
  }
}

export type ResolvedFontSelection = {
  fontId: string
  weight: number
  italic: boolean
  resource?: FontResource
}

const FONT_ROW_HEIGHT = 30
const FONT_ROW_STRIDE = 31
const FONT_LIST_OVERSCAN = 6
const FONT_LIST_VIEWPORT = 276
const MAX_FONT_PREVIEW_CACHE = 32
const fontPreviewCache = new Map<string, { fontId: string; resource?: FontResource }>()

function rememberFontPreviewResource(key: string, entry: { fontId: string; resource?: FontResource }) {
  if (fontPreviewCache.has(key)) fontPreviewCache.delete(key)
  fontPreviewCache.set(key, entry)
  if (fontPreviewCache.size > MAX_FONT_PREVIEW_CACHE) {
    const oldest = fontPreviewCache.keys().next().value
    if (oldest !== undefined) fontPreviewCache.delete(oldest)
  }
}

function isFontSelectionEditBlocked(editor: Editor, uiMode: UiMode): boolean {
  if (editor.readOnly) return true
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return true
  const selection = editor.state.selection
  if (!selection.length) return false
  const parents = editor.parentMap()
  const scope = createProtectedNodeScope(doc, parents)
  const sketch = uiMode === 'sketch'
  return selection.some(id => {
    if (!doc.nodes[id]) return false
    if (protectedNodeReason(doc, id, scope) !== null) return true
    if (sketch && isEffectivelyLocked(doc, id, parents)) return true
    return false
  })
}

function applyTransientFontToSelection(
  draft: DesignDocument,
  selection: readonly string[],
  fontId: string,
  weight: number,
  italic: boolean,
  resource?: FontResource,
) {
  const parents = allParents(draft)
  const scope = createProtectedNodeScope(draft, parents)
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  const editableIds: string[] = []
  for (const id of selection) {
    const target = draft.nodes[id]
    if (!target || target.kind !== 'text') continue
    if (protectedNodeReason(draft, id, scope) !== null) continue
    if (sketch && isEffectivelyLocked(draft, id, parents)) continue
    editableIds.push(id)
  }
  if (!editableIds.length) return
  if (resource && fontId && fontId !== 'default') {
    draft.fonts = withFontResource(draft.fonts, fontId, resource)
  }
  for (const id of editableIds) {
    const target = draft.nodes[id]
    if (!target || target.kind !== 'text') continue
    if (target.styleRefs?.textStyle) {
      delete target.styleRefs.textStyle
      if (!Object.keys(target.styleRefs).length) delete target.styleRefs
    }
    const previousFontId = target.textStyle?.fontId ?? 'default'
    const previousWeight = target.textStyle?.weight ?? 400
    const unbindPaths: string[] = []
    if (previousFontId !== fontId) unbindPaths.push('textStyle.fontId')
    if (previousWeight !== weight) unbindPaths.push('textStyle.weight')
    unbindNodeProperties(target, unbindPaths)
    if (!target.textStyle) target.textStyle = defaultTextStyle()
    applyWholeTextStyle(target, { fontId, weight, italic })
  }
}

function useFontHoverPreview(
  editor: Editor,
  enabled: boolean,
  mergedFonts: Record<string, FontResource>,
) {
  const tokenRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const clearPreview = useCallback(() => {
    tokenRef.current++
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    if (enabled) editor.clearTransientPreview()
  }, [editor, enabled])

  useEffect(() => {
    if (enabled) return
    tokenRef.current++
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    editor.clearTransientPreview()
  }, [editor, enabled])

  useEffect(() => () => {
    tokenRef.current++
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    if (enabled) editor.clearTransientPreview()
  }, [editor, enabled])

  const previewStyleOption = useCallback((option: UnifiedFontStyleOption | null) => {
    if (!enabled || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
      editor.clearTransientPreview()
      return
    }
    tokenRef.current++
    const token = tokenRef.current
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    if (!option) {
      editor.clearTransientPreview()
      return
    }
    const selection = editor.state.selection
    if (!selection.length) return
    const apply = (fontId: string, resource?: FontResource) => {
      if (tokenRef.current !== token || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) return
      editor.setTransientPreview(draft => {
        applyTransientFontToSelection(draft, editor.state.selection, fontId, option.weight, option.italic, resource)
      })
    }
    if (option.fontId === 'default' || (option.fontId && Object.hasOwn(mergedFonts, option.fontId))) {
      apply(option.fontId || 'default')
      return
    }
    const cacheKey = option.fontId || option.localFont?.id || option.key
    const cached = fontPreviewCache.get(cacheKey)
    if (cached) {
      apply(cached.fontId, cached.resource)
      return
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined
      void resolveFontStyleResource(option, undefined, mergedFonts)
        .then(resolved => {
          rememberFontPreviewResource(cacheKey, { fontId: resolved.fontId, resource: resolved.resource })
          apply(resolved.fontId, resolved.resource)
        })
        .catch(() => {
          // Ignore transient hover preview font-load failures.
        })
    }, 45)
  }, [editor, enabled, mergedFonts])

  return { previewStyleOption, clearPreview }
}

export function FigmaFontPicker({
  editor,
  docFonts,
  draftFonts,
  activeFontId,
  activeWeight,
  activeItalic = false,
  hostFont,
  disabled = false,
  allowInherit = false,
  isInherited = false,
  mixed = false,
  variant = 'inspector',
  inlinePopover = false,
  portalContainer,
  onSelectResolved,
  onSelectInherit,
  onImportFiles,
  onBeforeOpen,
  onRestoreFocus,
  openSignal,
}: {
  editor: Editor
  docFonts?: DesignDocument['fonts']
  draftFonts?: Record<string, FontResource>
  activeFontId: string
  activeWeight: number
  activeItalic?: boolean
  hostFont?: LocalFontItem
  disabled?: boolean
  allowInherit?: boolean
  isInherited?: boolean
  mixed?: boolean
  variant?: 'inspector' | 'toolbar'
  inlinePopover?: boolean
  portalContainer?: HTMLElement | null
  onSelectResolved: (selection: ResolvedFontSelection) => void | Promise<void>
  onSelectInherit?: () => void
  onImportFiles: (files: FileList | File[]) => void | Promise<void>
  onBeforeOpen?: () => void
  onRestoreFocus?: () => void
  openSignal?: number
}) {
  const { locale, tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const selectionBlocked = useSyncExternalStore(
    editor.subscribe,
    () => isFontSelectionEditBlocked(editor, uiMode),
    () => isFontSelectionEditBlocked(editor, uiMode),
  )
  const editBlocked = disabled || selectionBlocked
  const native = desktopBridge()?.fonts
  const {
    families,
    localFonts,
    hasLocalSupport,
    isElectronFonts,
    activeFamily,
  } = useUnifiedFontCatalog({
    docFonts,
    draftFonts,
    activeFontId,
    activeWeight,
    activeItalic,
    hostFont,
  })

  const [open, setOpen] = useState(false)
  useBodyOverlayPresence('figmaFontPopoverOpen', open)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<FontFilterTab>('all')
  const [busy, setBusy] = useState(false)
  const [catalogPending, setCatalogPending] = useState(false)
  const [status, setStatus] = useState<PropertyStatus>('')
  const [highlightIndex, setHighlightIndex] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const [popoverCoords, setPopoverCoords] = useState<{ left: number; top: number }>({ left: 16, top: 64 })

  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pickingImportFiles = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const observerRef = useRef<IntersectionObserver | null>(null)
  const observedRowsRef = useRef(new Set<HTMLElement>())
  const renderedFamiliesRef = useRef(new Map<string, UnifiedFontFamily>())
  const [owner] = useState(() => new ImportOwner())
  const [catalogOwner] = useState(() => new ImportOwner())
  const cancelCatalog = useCallback(() => {
    catalogOwner.invalidate()
    setCatalogPending(false)
    setStatus('')
  }, [catalogOwner])

  useEffect(() => {
    owner.activate()
    catalogOwner.activate()
    return () => { owner.dispose(); catalogOwner.dispose() }
  }, [owner, catalogOwner])

  const session = useSyncExternalStore(editor.subscribe, () => editor.sessionGeneration)
  useEffect(() => {
    owner.invalidate()
    cancelCatalog()
    setBusy(false)
  }, [owner, editor, session, cancelCatalog])

  const mergedFonts = useMemo(
    () => ({ ...(docFonts ?? {}), ...(draftFonts ?? {}) }),
    [docFonts, draftFonts],
  )
  const { previewStyleOption, clearPreview: clearFontPreview } = useFontHoverPreview(
    editor,
    variant === 'inspector' && !editBlocked,
    mergedFonts,
  )
  const previewFamily = useCallback((family: UnifiedFontFamily | null) => {
    if (!family || busy) {
      clearFontPreview()
      return
    }
    const chosen = pickBestStyleInFamily(family, activeWeight, activeItalic)
    previewStyleOption(chosen ?? null)
  }, [activeItalic, activeWeight, busy, clearFontPreview, previewStyleOption])

  const filtered = useMemo(
    () => filterUnifiedFontFamilies(families, query, tab),
    [families, query, tab],
  )
  const inheritRow = allowInherit && !query && tab === 'all' && !!onSelectInherit
  const rowOffset = inheritRow ? 1 : 0
  const totalRows = filtered.length + rowOffset
  const firstVisibleRow = Math.max(0, Math.floor(scrollTop / FONT_ROW_STRIDE) - FONT_LIST_OVERSCAN)
  const lastVisibleRow = Math.min(totalRows, Math.ceil((scrollTop + FONT_LIST_VIEWPORT) / FONT_ROW_STRIDE) + FONT_LIST_OVERSCAN)
  const windowStart = Math.max(0, firstVisibleRow - rowOffset)
  const windowEnd = Math.min(filtered.length, Math.max(windowStart, lastVisibleRow - rowOffset))
  const renderedFamilies = useMemo(
    () => filtered.slice(windowStart, windowEnd),
    [filtered, windowStart, windowEnd],
  )
  renderedFamiliesRef.current = new Map(renderedFamilies.map(family => [family.key, family]))

  // Load CSS @font-face previews lazily ONLY for rows intersecting (or just outside)
  // the visible scroll viewport instead of firing 45+ concurrent TTF fetches (~34 MiB) on open.
  useEffect(() => {
    if (!open) return
    ensureLiveFontPreviews(docFonts, draftFonts)
  }, [open, docFonts, draftFonts])

  useEffect(() => {
    if (!open) return
    const list = listRef.current
    if (!list || typeof IntersectionObserver !== 'function') return
    const observer = new IntersectionObserver(
      (entries) => {
        const entering: UnifiedFontFamily[] = []
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const key = (entry.target as HTMLElement).dataset.familyKey
          const family = key ? renderedFamiliesRef.current.get(key) : undefined
          if (family) entering.push(family)
          observer.unobserve(entry.target)
        }
        if (entering.length) ensureBundledFamilyPreviews(entering)
      },
      { root: list, rootMargin: '80px 0px', threshold: 0.01 },
    )
    observerRef.current = observer
    for (const row of list.querySelectorAll<HTMLElement>('[data-family-key]')) {
      observer.observe(row)
      observedRowsRef.current.add(row)
    }
    return () => {
      observer.disconnect()
      observedRowsRef.current.clear()
      if (observerRef.current === observer) observerRef.current = null
    }
  }, [open])

  useEffect(() => {
    const observer = observerRef.current
    const list = listRef.current
    if (!open || !observer || !list) return
    const mounted = new Set<HTMLElement>(Array.from(list.querySelectorAll<HTMLElement>('[data-family-key]')))
    for (const row of [...observedRowsRef.current]) {
      if (mounted.has(row)) continue
      observer.unobserve(row)
      observedRowsRef.current.delete(row)
    }
    for (const row of mounted) {
      if (observedRowsRef.current.has(row)) continue
      observer.observe(row)
      observedRowsRef.current.add(row)
    }
  }, [open, windowStart, windowEnd, filtered])

  useEffect(() => {
    if (!open || typeof IntersectionObserver === 'function') return
    ensureBundledFamilyPreviews(filtered.slice(0, 14))
  }, [open, filtered])

  useEffect(() => {
    if (!open) return
    setScrollTop(0)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [open, query, tab])

  const loadLocalCatalog = useCallback(
    async (forceRefresh = false) => {
      if (!hasLocalSupport) return
      if (!forceRefresh && localFonts.length > 0) return
      const request = catalogOwner.begin(editor)
      setCatalogPending(true)
      setStatus('正在读取本机字体…')
      try {
        if (native) {
          if (forceRefresh) invalidateDesktopHostFontCache(native)
          // A cold scan is chunked so it cannot block saves or hit the sidecar
          // deadline. Keep requesting bounded pages until the host reports the
          // enumeration complete; refresh restarts it from the first root.
          const result = await listAllDesktopFonts(native, {
            fresh: forceRefresh,
            runStep: (work) => importStep(request, work),
            onProgress: (found) => {
              if (request.isCurrent()) {
                setStatus({
                  zh: `正在读取本机字体…已发现 ${found.length} 款`,
                  en: `Reading local fonts… ${found.length} found`,
                })
              }
            },
          })
          if (result.status !== 'ok') {
            throw new Error(result.status === 'cancelled' ? '已取消' : result.message)
          }
          if (result.complete === false) {
            throw new Error('字体扫描耗时过长，请重新刷新本机字体')
          }
          nativeCatalogCache.set(native, result.fonts)
          bumpCatalogEpoch()
          const limitMiB = Math.round(resourceLimits().maxDocumentFontBytes / 1024 / 1024)
          const zhExtra = `${result.truncated ? '；已达到本机返回上限' : ''}${result.skippedCollections ? `；跳过 ${result.skippedCollections} 个不可读取合集` : ''}${result.skippedTooLarge ? `；跳过 ${result.skippedTooLarge} 个超过 ${limitMiB} MiB 上限的字体` : ''}`
          const enExtra = `${result.truncated ? '; native limit reached' : ''}${result.skippedCollections ? `; skipped ${result.skippedCollections} collections` : ''}${result.skippedTooLarge ? `; skipped ${result.skippedTooLarge} fonts exceeding ${limitMiB} MiB` : ''}`
          setStatus({
            zh: `已就绪 ${result.fonts.length} 款本机字体${zhExtra}`,
            en: `${result.fonts.length} local fonts ready${enExtra}`,
          })
        } else {
          const queryFn = queryLocalFontsFn()
          if (!queryFn) return
          const raw = await importStep(request, () => queryFn.call(window))
          const items = raw.map((f) => ({
            id: f.postscriptName,
            family: f.family,
            style: f.style,
            postscript: f.postscriptName,
            index: 0,
            browserFont: f,
          }))
          setWebCatalogCache(items)
          bumpCatalogEpoch()
          setStatus({
            zh: `已授权 ${items.length} 款本机字体`,
            en: `${items.length} local fonts authorized`,
          })
        }
      } catch (err) {
        if (request.isCurrent()) setStatus(localErrorStatus(err))
      } finally {
        if (request.isCurrent()) setCatalogPending(false)
        request.finish()
      }
    },
    [editor, hasLocalSupport, localFonts.length, native, catalogOwner],
  )

  const updatePopoverPosition = useCallback(() => {
    const btn = triggerRef.current
    if (!btn || typeof window === 'undefined') return
    const rect = btn.getBoundingClientRect()
    // The body portal scales the popover visually around its top-left anchor,
    // so anchor offsets reserve the visual width and height floors; zoomed
    // hosts scale every CSS length and take the divided left/top (#4725).
    const { scale, zoom } = menuPlacementScale(popoverRef.current, portalContainer ?? document.body)
    const toLayout = (value: number) => zoom ? value / scale : value
    const visualWidth = 300 * scale
    const vw = window.innerWidth || 1280
    const vh = window.innerHeight || 800
    const measuredHeight = popoverRef.current?.getBoundingClientRect().height || 0
    const popoverHeight = Math.min(Math.max(430 * scale, Math.ceil(measuredHeight)), Math.max(160 * scale, vh - 16))

    let left = rect.left
    let top = rect.bottom + 6

    if (variant === 'inspector') {
      // Sit against the inspector's left edge so the list does not cover the
      // property column. Fall back under the trigger only when that side is
      // narrower than the popover.
      const beside = rect.left - visualWidth - 16
      left = beside >= 8 ? beside : Math.max(8, Math.min(vw - visualWidth - 8, rect.left))
    } else {
      left = Math.max(8, Math.min(vw - visualWidth - 8, rect.left))
    }
    if (top + popoverHeight > vh - 8) {
      const above = rect.top - popoverHeight - 6
      top = above >= 8 ? above : Math.max(8, vh - popoverHeight - 8)
    }
    setPopoverCoords({ left: Math.round(toLayout(left)), top: Math.round(toLayout(top)) })
  }, [portalContainer, variant])

  const openPopover = useCallback(() => {
    if (disabled || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) return
    if (variant === 'inspector' && !commitPendingEdits(editor)) return
    onBeforeOpen?.()
    setQuery('')
    setScrollTop(0)
    setOpen(true)
    // Auto-enumerate Electron local fonts on first open (no OS permission popup needed in Electron)
    if (isElectronFonts && localFonts.length === 0) {
      void loadLocalCatalog(false)
    }
  }, [disabled, editor, isElectronFonts, loadLocalCatalog, localFonts.length, onBeforeOpen, variant])

  const closePopover = useCallback(
    (restore = true) => {
      clearFontPreview()
      owner.invalidate()
      cancelCatalog()
      setBusy(false)
      setDraggingFiles(false)
      setOpen(false)
      if (restore) {
        if (onRestoreFocus) onRestoreFocus()
        else if (!triggerRef.current || modalOwnsKeyboard(triggerRef.current)) triggerRef.current?.focus({ preventScroll: true })
        else releaseFocusToCanvas(triggerRef.current)
      }
    },
    [clearFontPreview, onRestoreFocus, owner, cancelCatalog],
  )

  // Font-file import (#3430): the desktop host owns the localized picker so
  // the popover never opens Chromium's native Open Files dialog. The hidden
  // input remains the browser/test fallback.
  const pickFontFiles = async () => {
    if (disabled || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) return
    const pick = desktopBridge()?.pickFontFiles
    if (!pick) { fileInputRef.current?.click(); return }
    if (busy || pickingImportFiles.current) return
    pickingImportFiles.current = true
    const pickSession = editor.sessionGeneration
    const pickPage = editor.state.page
    try {
      const picked = await pick()
      if (editor.sessionGeneration !== pickSession || editor.state.page !== pickPage) return
      if (picked.status === 'cancelled') return
      if (picked.status !== 'ok') { setStatus(picked.message); return }
      if (!picked.files.length || busy) return
      cancelCatalog()
      setBusy(true)
      try {
        await onImportFiles(pickedFilesToFiles(picked.files))
        closePopover(true)
      } catch (err) {
        setStatus(String(err))
      } finally {
        setBusy(false)
      }
    } catch (err) {
      setStatus(String(err))
    } finally {
      pickingImportFiles.current = false
    }
  }

  useEffect(() => {
    if (editBlocked && open) closePopover(false)
  }, [closePopover, editBlocked, open])

  const lastSignal = useRef(openSignal)
  useEffect(() => {
    if (openSignal !== undefined && openSignal !== lastSignal.current) {
      lastSignal.current = openSignal
      openPopover()
    }
  }, [openPopover, openSignal])

  useLayoutEffect(() => {
    if (!open) return
    updatePopoverPosition()
    const activeIdx = inheritRow && isInherited ? -1 : filtered.findIndex((f) => f.key === activeFamily?.key)
    setHighlightIndex(activeIdx >= (inheritRow ? -1 : 0) ? activeIdx : 0)
    queueMicrotask(() => {
      searchInputRef.current?.focus({ preventScroll: true })
      searchInputRef.current?.select()
    })
  }, [open, updatePopoverPosition])

  useEffect(() => {
    if (!open) return
    const onResize = () => updatePopoverPosition()
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && popoverRef.current?.contains(target)) return
      updatePopoverPosition()
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      closePopover(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        closePopover(true)
      }
    }
    window.addEventListener('resize', onResize)
    document.addEventListener('scroll', onScroll, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('resize', onResize)
      document.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [closePopover, open, updatePopoverPosition])

  const selectFamily = async (family: UnifiedFontFamily) => {
    clearFontPreview()
    if (disabled || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) {
      closePopover(false)
      return
    }
    const chosenStyle = pickBestStyleInFamily(family, activeWeight, activeItalic)
    if (!chosenStyle || busy) return
    cancelCatalog()
    const request = owner.begin(editor)
    setBusy(true)
    try {
      const resolved = await resolveFontStyleResource(chosenStyle, request, mergedFonts)
      request.assertCurrent()
      await onSelectResolved(resolved)
      if (request.isCurrent()) closePopover(true)
    } catch (err) {
      if (request.isCurrent()) setStatus(localErrorStatus(err))
    } finally {
      if (request.isCurrent()) setBusy(false)
      request.finish()
    }
  }

  const handleListKeyDown = (event: ReactKeyboardEvent) => {
    if (event.nativeEvent.isComposing) return
    const minIndex = inheritRow ? -1 : 0
    const maxIndex = filtered.length - 1
    const currentIndex = !inheritRow && highlightIndex < 0 ? 0 : highlightIndex
    const moveHighlight = (nextIndex: number) => {
      if (maxIndex < minIndex) return
      const clamped = Math.max(minIndex, Math.min(maxIndex, nextIndex))
      setHighlightIndex(clamped)
      previewFamily(clamped >= 0 ? (filtered[clamped] ?? null) : null)
      const list = listRef.current
      if (list) {
        const rowTop = (rowOffset + clamped) * FONT_ROW_STRIDE
        const viewHeight = Math.max(FONT_ROW_HEIGHT, list.clientHeight || FONT_LIST_VIEWPORT)
        if (rowTop < list.scrollTop) list.scrollTop = rowTop
        else if (rowTop + FONT_ROW_HEIGHT > list.scrollTop + viewHeight)
          list.scrollTop = rowTop + FONT_ROW_HEIGHT - viewHeight
        setScrollTop(list.scrollTop)
      }
      requestAnimationFrame(() => {
        const option = listRef.current?.querySelector<HTMLElement>(`[data-font-option-index="${clamped}"]`)
        option?.scrollIntoView?.({ block: 'nearest' })
      })
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveHighlight(currentIndex + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveHighlight(currentIndex - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      moveHighlight(minIndex)
    } else if (event.key === 'End') {
      event.preventDefault()
      moveHighlight(maxIndex)
    } else if (event.key === 'PageDown') {
      event.preventDefault()
      moveHighlight(currentIndex + 8)
    } else if (event.key === 'PageUp') {
      event.preventDefault()
      moveHighlight(currentIndex - 8)
    } else if (event.key === 'Enter') {
      const targetEl = event.target as HTMLElement | null
      const nonTabButton = targetEl?.closest('button:not([role="tab"])')
      if (nonTabButton) return
      const unselectedTab = targetEl?.closest('button[role="tab"][aria-selected="false"]')
      if (unselectedTab) return
      if (inheritRow && currentIndex === -1) {
        event.preventDefault()
        clearFontPreview()
        onSelectInherit?.()
        closePopover(true)
        return
      }
      const target = filtered[currentIndex]
      if (target) {
        event.preventDefault()
        void selectFamily(target)
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePopover(true)
    }
  }

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    setDraggingFiles(false)
    if (busy || disabled || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) return
    cancelCatalog()
    const dropped = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
      /\.(ttf|otf|ttc|otc)$/i.test(f.name),
    )
    if (dropped.length === 0) {
      setStatus({
        zh: '请拖入 .ttf、.otf 或 .ttc 字体文件',
        en: 'Drop .ttf, .otf, or .ttc font files',
      })
      return
    }
    setBusy(true)
    try {
      await onImportFiles(dropped)
      closePopover(true)
    } catch (err) {
      setStatus(String(err))
    } finally {
      setBusy(false)
    }
  }

  const triggerLabel = mixed
    ? tr('混合')
    : isInherited
      ? tr('跟随文本样式')
      : activeFamily?.family || DEFAULT_FONT_FAMILY

  const popoverOpen = open && !editBlocked
  const popoverNode = popoverOpen ? (
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-label={tr('字体选择器')}
      data-testid="figma-font-popover"
      className={`figma-font-popover${draggingFiles ? ' is-dragging-files' : ''}`}
      style={{ left: popoverCoords.left, top: popoverCoords.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        handleListKeyDown(e)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!draggingFiles) setDraggingFiles(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDraggingFiles(false)
        }
      }}
      data-local-drop-zone="true"
      onDrop={(e) => void handleDrop(e)}
    >
      <div className="figma-font-popover-header">
        <div className="figma-font-search">
          <span className="figma-font-glyph-icon" aria-hidden="true">⌕</span>
          <input
            ref={searchInputRef}
            type="text"
            aria-label={tr('搜索字体')}
            placeholder={tr('搜索字体、拼音别名或字重…')}
            value={query}
            onChange={(e) => {
              clearFontPreview()
              setQuery(e.currentTarget.value)
              setHighlightIndex(0)
              setScrollTop(0)
            }}
          />
          {query && (
            <button
              type="button"
              className="figma-font-icon-btn"
              aria-label={tr('清除搜索')}
              onClick={() => {
                setQuery('')
                setHighlightIndex(0)
                searchInputRef.current?.focus()
              }}
            >
              ×
            </button>
          )}
        </div>
        <button
          type="button"
          className="figma-font-icon-btn"
          aria-label={tr('关闭字体选择器')}
          onClick={() => closePopover(true)}
        >
          ✕
        </button>
      </div>

      <div className="figma-font-tabs" role="tablist" aria-label={tr('字体来源筛选')}>
        {(
          [
            ['all', '全部'],
            ['document', '文档'],
            ['builtin', '内置'],
            ...(hasLocalSupport ? ([['local', '本机']] as const) : []),
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            disabled={busy}
            className={`figma-font-tab${tab === key ? ' is-active' : ''}`}
            onClick={() => {
              searchInputRef.current?.focus({ preventScroll: true })
              if (tab === key) return
              cancelCatalog()
              setTab(key)
              setHighlightIndex(0)
              setScrollTop(0)
              if ((key === 'local' || (key === 'all' && isElectronFonts)) && localFonts.length === 0) {
                void loadLocalCatalog(false)
              }
            }}
          >
            {tr(label)}
          </button>
        ))}
        {hasLocalSupport && (
          <button
            type="button"
            className="figma-font-icon-btn figma-font-refresh-btn"
            title={localFonts.length > 0 ? tr('刷新本机字体') : tr('读取本机字体')}
            aria-label={localFonts.length > 0 ? tr('刷新本机字体') : tr('读取本机字体')}
            disabled={busy || catalogPending}
            onClick={() => void loadLocalCatalog(true)}
          >
            ↻
          </button>
        )}
      </div>

      {hasLocalSupport && !isElectronFonts && localFonts.length === 0 && (
        <div className="figma-font-local-banner">
          <span>{tr('授权读取电脑已安装字体')}</span>
          <button type="button" disabled={busy || catalogPending} onClick={() => void loadLocalCatalog(true)}>
            {tr('读取本机字体')}
          </button>
        </div>
      )}

      <div
        ref={listRef}
        className="figma-font-list"
        role="listbox"
        aria-label={tr('字体家族列表')}
        onMouseLeave={() => clearFontPreview()}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div className="figma-font-list-rows" style={{ position: 'relative', width: '100%', flex: '0 0 auto', height: totalRows * FONT_ROW_STRIDE }}>
          {inheritRow && (
            <button
              type="button"
              role="option"
              aria-selected={isInherited}
              data-font-option-index={-1}
              className={`figma-font-item${isInherited ? ' is-selected' : ''}${highlightIndex === -1 ? ' is-highlighted' : ''}`}
              style={{ position: 'absolute', top: 0, left: 0, right: 0, height: FONT_ROW_HEIGHT }}
              onMouseEnter={() => { setHighlightIndex(-1); clearFontPreview() }}
              onClick={() => {
                onSelectInherit?.()
                closePopover(true)
              }}
            >
              <span className="figma-font-check">{isInherited ? '✓' : ''}</span>
              <span className="figma-font-item-name">{tr('跟随文本样式')}</span>
              <span className="figma-font-item-meta">{tr('默认')}</span>
            </button>
          )}

          {renderedFamilies.map((family, offset) => {
            const index = windowStart + offset
            const isSelected = !isInherited && family.key === activeFamily?.key
            const isHighlighted = index === highlightIndex
            const styleCount = family.styles.length
            return (
              <button
                key={family.key}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-family-key={family.key}
                data-font-option-index={index}
                disabled={busy}
                className={`figma-font-item${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                style={{ position: 'absolute', top: (rowOffset + index) * FONT_ROW_STRIDE, left: 0, right: 0, height: FONT_ROW_HEIGHT }}
                onMouseEnter={() => { setHighlightIndex(index); previewFamily(family) }}
                onClick={() => void selectFamily(family)}
              >
                <span className="figma-font-check">{isSelected ? '✓' : ''}</span>
                <span
                  className="figma-font-item-name"
                  style={{ fontFamily: familyPreviewCssStack(family) }}
                >
                  {family.family}
                </span>
                <span className="figma-font-item-meta">
                  {family.variable && <em className="figma-font-badge">VF</em>}
                  {styleCount > 1
                    ? locale === 'en'
                      ? `${styleCount} styles`
                      : `${styleCount} 款`
                    : family.styles[0]?.label || 'Regular'}
                </span>
              </button>
            )
          })}
        </div>

        {filtered.length === 0 && (
          <div className="figma-font-empty">
            {tr('没有匹配的字体，可尝试搜索其他名称或直接导入字体文件')}
          </div>
        )}
      </div>

      <div className="figma-font-popover-footer">
        <button
          type="button"
          className="figma-font-import-btn"
          data-testid="figma-font-batch-import-btn"
          title={tr('导入字体文件 (.ttf / .otf / .ttc，可多选) 提示')}
          disabled={busy}
          onClick={() => void pickFontFiles()}
        >
          <span className="figma-font-import-plus" aria-hidden="true">＋</span>
          <span className="figma-font-import-label">{tr('导入字体文件 (.ttf / .otf / .ttc，可多选)')}</span>
        </button>
        <HostFileInput
          ref={fileInputRef}
          multiple
          accept={FONT_IMPORT_ACCEPT}
          hidden
          data-testid="figma-font-batch-file-input"
          onFiles={async (files) => {
            if (files.length === 0 || busy) return
            cancelCatalog()
            setBusy(true)
            try {
              await onImportFiles(files)
              closePopover(true)
            } catch (err) {
              setStatus(String(err))
            } finally {
              setBusy(false)
            }
          }}
        />
        {status && (
          <p className="figma-font-status" role="status">
            {propertyStatusText(status, locale)}
          </p>
        )}
      </div>
    </div>
  ) : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid={variant === 'toolbar' ? 'rich-text-font-picker-trigger' : 'figma-font-picker-trigger'}
        aria-label={variant === 'toolbar' ? tr('选择选中文字字体家族') : tr('选择字体家族')}
        aria-haspopup="dialog"
        aria-expanded={popoverOpen}
        disabled={editBlocked}
        className={`figma-font-trigger figma-font-trigger-${variant}`}
        onMouseDown={(e) => {
          if (variant === 'toolbar') e.preventDefault()
        }}
        onPointerDown={(e) => {
          if (variant === 'toolbar') e.preventDefault()
        }}
        onClick={() => {
          if (editBlocked) return
          if (popoverOpen) closePopover(true)
          else openPopover()
        }}
      >
        <span
          className="figma-font-trigger-label"
          style={isInherited || mixed ? undefined : { fontFamily: familyPreviewCssStack(activeFamily) }}
        >
          {triggerLabel}
        </span>
        <span aria-hidden="true" className="figma-font-trigger-chevron">▾</span>
      </button>
      {popoverNode &&
        (inlinePopover || typeof document === 'undefined'
          ? popoverNode
          : createPortal(popoverNode, portalContainer ?? document.body))}
    </>
  )
}

/** Linux's native <select> popup is OS-drawn: it can paint past the window and
 * cannot scroll. This listbox stays inside the viewport and scrolls itself
 * (#3027, #3028). Arrow keys only move the highlight; Enter/click commits, so
 * an abandoned navigation never becomes an unundoable style edit (#3026). */
export function LinuxFontStyleMenu({
  label,
  styles,
  selectedKey,
  mixed = false,
  disabled = false,
  testId = 'figma-font-style-select',
  variant = 'inspector',
  onChoose,
  onOptionHover,
}: {
  label: string
  styles: readonly { key: string; label: string }[]
  selectedKey: string
  mixed?: boolean
  disabled?: boolean
  testId?: string
  variant?: 'inspector' | 'toolbar'
  onChoose: (key: string) => void
  onOptionHover?: (key: string | null) => void
}) {
  const { tr } = usePropertyText()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const released = useRef(false)
  const [placement, setPlacement] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
  const [active, setActive] = useState(0)
  const open = placement !== null
  const selected = styles.find(style => style.key === selectedKey)
  const onOptionHoverRef = useRef(onOptionHover)
  onOptionHoverRef.current = onOptionHover
  const hoveredKeyRef = useRef<string | null>(null)
  const emitHover = useCallback((next: string | null) => {
    if (hoveredKeyRef.current === next) return
    hoveredKeyRef.current = next
    onOptionHoverRef.current?.(next)
  }, [])

  const show = useCallback((direction: 1 | -1 = 1) => {
    const triggerButton = trigger.current
    if (disabled || !triggerButton || !styles.length) return
    const rect = triggerButton.getBoundingClientRect()
    const width = Math.max(rect.width, 208)
    const wanted = styles.length * 27 + 8
    const below = window.innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const maxHeight = Math.max(80, Math.min(wanted, Math.max(below, above)))
    const opensBelow = below >= Math.min(wanted, maxHeight) || below >= above
    const top = opensBelow ? rect.bottom + 4 : Math.max(8, rect.top - maxHeight - 4)
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    const selectedIndex = Math.max(0, styles.findIndex(style => style.key === selectedKey))
    released.current = false
    setPlacement({ left, top, width, maxHeight })
    setActive(direction === 1 ? selectedIndex : styles.length - 1)
  }, [disabled, selectedKey, styles])

  const close = useCallback((restoreFocus = false) => {
    emitHover(null)
    released.current = true
    setPlacement(null)
    if (restoreFocus) trigger.current?.focus({ preventScroll: true })
  }, [emitHover])

  useEffect(() => () => { emitHover(null) }, [emitHover])

  useEffect(() => {
    if (disabled && open) close(false)
  }, [close, disabled, open])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && (menu.current?.contains(target) || trigger.current?.contains(target))) return
      close()
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open, close])

  useEffect(() => {
    if (!open) return
    const button = menu.current?.querySelector<HTMLButtonElement>(`[data-style-index="${active}"]`)
    button?.focus({ preventScroll: true })
    button?.scrollIntoView?.({ block: 'nearest' })
  }, [open, active])

  const choose = (key: string) => {
    emitHover(null)
    close(true)
    onChoose(key)
  }

  return <>
    <button
      ref={trigger}
      type="button"
      aria-label={label}
      data-testid={testId}
      className={`figma-font-style-select figma-font-style-select-${variant} figma-font-style-trigger`}
      aria-haspopup="listbox"
      aria-expanded={open}
      disabled={disabled || styles.length === 0}
      onClick={() => open ? close() : show()}
      onBlur={() => { released.current = false }}
      onKeyDown={event => {
        if (!open && (event.key === 'Enter' || (event.key === ' ' && !released.current))) {
          event.preventDefault()
          event.stopPropagation()
          show()
          return
        }
        if (!open && event.key === 'Escape' && !modalOwnsKeyboard(event.currentTarget)) {
          event.preventDefault()
          event.stopPropagation()
          releaseFocusToCanvas(event.currentTarget)
          return
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        if (!open && released.current && !modalOwnsKeyboard(event.currentTarget)) return
        event.preventDefault()
        if (open) setActive(index => Math.max(0, Math.min(styles.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
        else show(event.key === 'ArrowDown' ? 1 : -1)
      }}
    >
      <span className="figma-font-style-label">{mixed ? tr('混合') : selected?.label ?? ''}</span>
      <span aria-hidden="true" className="figma-font-style-chevron">▾</span>
    </button>
    {open && !disabled && createPortal(<div
      ref={menu}
      role="listbox"
      aria-label={label}
      className={`figma-font-style-menu figma-font-style-menu-${variant}`}
      style={{ left: placement.left, top: placement.top, width: placement.width, maxHeight: placement.maxHeight }}
      onMouseLeave={() => emitHover(null)}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? styles.length - 1
            : Math.max(0, Math.min(styles.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)))
          setActive(next)
          emitHover(styles[next]?.key ?? null)
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          const option = styles[active]
          if (option) choose(option.key)
        }
      }}
    >
      {styles.map((style, index) => <button
        key={style.key}
        type="button"
        role="option"
        aria-selected={style.key === selectedKey}
        data-style-index={index}
        data-style-key={style.key}
        tabIndex={index === active ? 0 : -1}
        className={index === active ? 'is-active' : undefined}
        onMouseEnter={() => { setActive(index); emitHover(style.key) }}
        onClick={() => choose(style.key)}
      >{style.label}</button>)}
    </div>, document.body)}
  </>
}

export function FigmaFontStyleSelect({
  editor,
  docFonts,
  draftFonts,
  activeFontId,
  activeWeight,
  activeItalic = false,
  hostFont,
  disabled = false,
  mixed = false,
  variant = 'inspector',
  onSelectResolved,
}: {
  editor: Editor
  docFonts?: DesignDocument['fonts']
  draftFonts?: Record<string, FontResource>
  activeFontId: string
  activeWeight: number
  activeItalic?: boolean
  hostFont?: LocalFontItem
  disabled?: boolean
  mixed?: boolean
  variant?: 'inspector' | 'toolbar'
  onSelectResolved: (selection: ResolvedFontSelection) => void | Promise<void>
}) {
  const { tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const selectionBlocked = useSyncExternalStore(
    editor.subscribe,
    () => isFontSelectionEditBlocked(editor, uiMode),
    () => isFontSelectionEditBlocked(editor, uiMode),
  )
  const editBlocked = disabled || selectionBlocked
  const { activeFamily, activeStyle } = useUnifiedFontCatalog({
    docFonts,
    draftFonts,
    activeFontId,
    activeWeight,
    activeItalic,
    hostFont,
  })
  const [owner] = useState(() => new ImportOwner())
  useEffect(() => {
    owner.activate()
    return () => owner.dispose()
  }, [owner])

  const mergedFonts = useMemo(
    () => ({ ...(docFonts ?? {}), ...(draftFonts ?? {}) }),
    [docFonts, draftFonts],
  )

  const baseStyles = activeFamily?.styles ?? []
  const italicBase = activeStyle ?? baseStyles[0]
  // Built-in/default families such as Noto Sans SC have no separate italic
  // face. When the layer is synthetically italic (⌘I / textStyle.italic), the
  // style menu must still show an italic selection instead of snapping back to
  // Regular, and expose a synthetic italic choice. (#6098)
  const syntheticItalic: UnifiedFontStyleOption | undefined =
    activeItalic && !activeStyle?.italic
      ? {
          key: `synthetic-italic:${italicBase?.key ?? activeFontId}:${activeWeight}`,
          label: tr('斜体'),
          weight: activeWeight,
          italic: true,
          source: italicBase?.source ?? 'builtin',
          fontId: italicBase?.fontId ?? (activeFontId || 'default'),
          localFont: italicBase?.localFont,
          postscript: italicBase?.postscript,
          variable: italicBase?.variable,
        }
      : undefined
  const styles = syntheticItalic ? [...baseStyles, syntheticItalic] : baseStyles
  const selectedKey = syntheticItalic?.key ?? activeStyle?.key ?? styles[0]?.key ?? ''
  const { previewStyleOption, clearPreview: clearStylePreview } = useFontHoverPreview(
    editor,
    variant === 'inspector' && !editBlocked,
    mergedFonts,
  )
  const previewStyleKey = useCallback((nextKey: string | null) => {
    if (!nextKey || editBlocked || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) {
      clearStylePreview()
      return
    }
    const option = styles.find((item) => item.key === nextKey)
    previewStyleOption(option ?? null)
  }, [clearStylePreview, editBlocked, editor, previewStyleOption, styles])

  const chooseStyle = async (nextKey: string) => {
    clearStylePreview()
    if (disabled || isFontSelectionEditBlocked(editor, interfacePreference.getSnapshot().uiMode)) return
    const option = styles.find((item) => item.key === nextKey)
    if (!option) return
    if (variant === 'inspector' && !commitPendingEdits(editor)) return
    const request = owner.begin(editor)
    try {
      const resolved = await resolveFontStyleResource(option, request, mergedFonts)
      request.assertCurrent()
      await onSelectResolved(resolved)
    } catch (err) {
      if (request.isCurrent()) editor.notify(String(err))
    } finally {
      request.finish()
    }
  }
  const label = variant === 'toolbar' ? tr('选中文字字重样式') : tr('字体样式')
  const testId = variant === 'toolbar' ? 'rich-text-font-style-select' : 'figma-font-style-select'
  return <LinuxFontStyleMenu label={label} styles={styles} selectedKey={selectedKey} mixed={mixed}
    disabled={editBlocked || styles.length === 0} testId={testId} variant={variant}
    onOptionHover={previewStyleKey}
    onChoose={(key) => void chooseStyle(key)} />
}

export type { FontUploadFile }
