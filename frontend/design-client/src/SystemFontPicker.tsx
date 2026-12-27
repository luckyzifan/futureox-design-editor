import { usePropertyText, fontEditStatus, propertyStatusText, type PropertyStatus } from './property-interface-messages'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { desktopBridge, type DesktopFontData } from './desktop'
import { useEditorReadOnly } from './editor-selectors'
import { resourceLimits } from './resource-budget'
import type { Editor } from './engine'
import { useFigmaDevMode } from './figma-dev-mode'
import { useInterfacePreferences } from './interface-preference'
import { isCompositionKey } from './modal-keyboard'
import type { DesignDocument } from './model'
import { ImportOwner, importStep } from './import-ownership'
import { applySelectionFont, FONT_PAGE_SIZE, searchFontChoices, matchSourceFontsInDocument, unmatchedEditableSourceFontRequests } from './font-management'
import { commitPendingEdits } from './pending-edits'
import { catalogEntryFor, resolveListedFace } from './font-catalog'
import { fontMatchKey, type FontResource } from './font-matching'
import { initializeKernelModule } from './kernel/module'
import { invalidateDesktopHostFontCache, isStaleDesktopFontError, listAllDesktopFonts } from './kernel/host-font-resolver'
import { font_faces_json } from './generated/design-kernel/design_kernel'
import { base64ToBytes, bytesToBase64, digestToHex, sha256HexBytes } from './shared/encoding'

type BrowserFont = { family: string; style: string; postscriptName: string; blob(): Promise<Blob> }
type SystemFont = { id: string; family: string; style: string; postscript: string; index: number; weight?: number; italic?: boolean; variable?: boolean; axes?: ReadonlyArray<{ tag: string; min: number; max: number; default?: number }>; browserFont?: BrowserFont }
const queryFonts = () => (window as unknown as { queryLocalFonts?: () => Promise<BrowserFont[]> }).queryLocalFonts

export function fontAccessStatus(error: unknown): PropertyStatus {
  // DOMExceptions can originate in another realm. Store a presentation key so
  // a later locale change translates the existing result without re-requesting
  // permission. Unknown/native diagnostics remain intact.
  if (error && typeof error === 'object' && 'name' in error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return '本机字体访问未获授权；可重新授权或导入 TTF / OTF 字体'
    if (error.name === 'AbortError') return '已取消'
  }
  if (error === null || error === undefined) {
    return { zh: '无法读取本机字体，请稍后重试或导入 TTF / OTF 字体', en: 'Could not read local fonts. Try again or import a TTF / OTF font.' }
  }
  if (error instanceof Error) {
    if (!error.message.trim()) {
      return { zh: '无法读取本机字体，请稍后重试或导入 TTF / OTF 字体', en: 'Could not read local fonts. Try again or import a TTF / OTF font.' }
    }
    return String(error)
  }
  if (typeof error === 'string') return error || { zh: '无法读取本机字体，请稍后重试或导入 TTF / OTF 字体', en: 'Could not read local fonts. Try again or import a TTF / OTF font.' }
  return { zh: '无法读取本机字体，请稍后重试或导入 TTF / OTF 字体', en: 'Could not read local fonts. Try again or import a TTF / OTF font.' }
}

export async function browserFontResource(font: BrowserFont): Promise<FontResource> {
  const blob = await font.blob()
  if (blob.size > resourceLimits().maxDocumentFontBytes) throw new Error(`字体资源超过 ${Math.round(resourceLimits().maxDocumentFontBytes / 1024 / 1024)} MiB`)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  await initializeKernelModule()
  const faces = JSON.parse(font_faces_json(bytes)) as Array<{ postscript: string; index: number }>
  const found = faces.filter(f => f.postscript === font.postscriptName)
  if (found.length !== 1) throw new Error(`字体文件没有唯一匹配的字形：${font.postscriptName}`)
  return { family: `${font.family} ${font.style}`.trim().slice(0, 200), postscript: font.postscriptName,
    data: bytesToBase64(bytes), index: found[0].index }
}

function resourceBytes(resource: FontResource) {
  return base64ToBytes(resource.data)
}
async function resourceId(resource: FontResource) {
  return `${await sha256HexBytes(resourceBytes(resource))}-${resource.index || 0}`
}
async function resourceSha1(resource: FontResource) {
  return digestToHex(await crypto.subtle.digest('SHA-1', resourceBytes(resource)))
}
/** read.index addresses the returned bytes; a collection's source index addresses different bytes. */
export function nativeFontResource(read: DesktopFontData): NonNullable<DesignDocument['fonts']>[string] {
  if (!Number.isSafeInteger(read.index) || read.index < 0 || (read.extracted && read.index !== 0))
    throw new Error('本机字体返回了无效的字形索引，请重新读取字体')
  return { family: `${read.font.family} ${read.font.style}`.trim().slice(0, 200), data: read.data, index: read.index,
    ...(read.font.postscript ? { postscript: read.font.postscript } : {}) }
}
export function SystemFontPicker({ editor, ids, detachSharedStyle = false }: { editor: Editor; ids: string[]; detachSharedStyle?: boolean }) {
  const { locale, tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const editorReadOnly = useEditorReadOnly(editor)
  const readOnly = editorReadOnly || (uiMode === 'figma' && devMode)
  const native = desktopBridge()?.fonts
  const [open, setOpen] = useState(false), [fonts, setFonts] = useState<SystemFont[]>([])
  const [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState<PropertyStatus>(''), [pageIndex, setPageIndex] = useState(0)
  const matches = useMemo(() => searchFontChoices(fonts, query), [fonts, query])
  const page = Math.min(pageIndex, Math.max(0, Math.ceil(matches.length / FONT_PAGE_SIZE) - 1))
  const visible = matches.slice(page * FONT_PAGE_SIZE, (page + 1) * FONT_PAGE_SIZE)
  const [owner] = useState(() => new ImportOwner())
  useEffect(() => { owner.activate(); return () => owner.dispose() }, [owner])
  const targetsKey = ids.join('\0')
  const session = useSyncExternalStore(editor.subscribe, () => editor.sessionGeneration)
  useEffect(() => { owner.invalidate(); setBusy(false) }, [owner, editor, targetsKey, session])
  useEffect(() => {
    if (!readOnly) return
    owner.invalidate()
    setBusy(false)
    setOpen(false)
  }, [readOnly, owner])
  useEffect(() => {
    if (!open) return
    const closePicker = () => {
      owner.invalidate()
      setBusy(false)
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) ||
          event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      closePicker()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', closePicker)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', closePicker)
    }
  }, [open, owner])
  const available = !!native || typeof window !== 'undefined' && !!queryFonts()
  const list = async (
    request?: { isCurrent(): boolean },
    options?: { fresh?: boolean },
  ): Promise<{ fonts: SystemFont[]; notice: string; noticeEnglish: string }> => {
    if (native) {
      const result = await listAllDesktopFonts(native, {
        fresh: options?.fresh,
        onProgress: (found) => {
          if (!request || request.isCurrent()) {
            setMessage({
              zh: `正在读取本机字体…已发现 ${found.length} 款`,
              en: `Reading local fonts… ${found.length} found`,
            })
          }
        },
      })
      if (result.status !== 'ok') throw new Error(result.status === 'cancelled' ? '已取消' : result.message)
      if (result.complete === false) throw new Error('字体扫描耗时过长，请重新刷新本机字体')
      const noticeParts: string[] = []
      const noticeEnglishParts: string[] = []
      if (result.truncated) {
        noticeParts.push('已达到本机返回上限')
        noticeEnglishParts.push('The native result limit was reached')
      }
      if (result.skippedCollections) {
        noticeParts.push(`跳过 ${result.skippedCollections} 个不可读取的字体集合`)
        noticeEnglishParts.push(`skipped ${result.skippedCollections} unreadable font collections`)
      }
      if (result.skippedTooLarge) {
        const limitMiB = Math.round(resourceLimits().maxDocumentFontBytes / 1024 / 1024)
        noticeParts.push(`跳过 ${result.skippedTooLarge} 个超过 ${limitMiB} MiB 上限的字体`)
        noticeEnglishParts.push(`skipped ${result.skippedTooLarge} fonts exceeding the ${limitMiB} MiB limit`)
      }
      return { fonts: result.fonts, notice: noticeParts.join('；'), noticeEnglish: noticeEnglishParts.join('; ') }
    }
    const query = queryFonts()
    if (!query) throw new Error('此浏览器不支持本机字体访问，请导入 TTF / OTF 字体')
    // Called directly from a user click; never query fonts at page startup.
    return { fonts: (await query.call(window)).map(f => ({ id: f.postscriptName, family: f.family, style: f.style,
      postscript: f.postscriptName, index: 0, browserFont: f })), notice: '', noticeEnglish: '' }
  }
  const read = async (font: SystemFont) => {
    if (font.browserFont) return browserFontResource(font.browserFont)
    if (!native) throw new Error('本机字体访问已不可用')
    const result = await native.read({ id: font.id })
    if (result.status !== 'ok') {
      if (isStaleDesktopFontError(result)) invalidateDesktopHostFontCache(native)
      throw new Error(result.status === 'cancelled' ? '已取消' : result.message)
    }
    if (result.data.length > Math.ceil(resourceLimits().maxDocumentFontBytes / 3) * 4) throw new Error(`字体资源超过 ${Math.round(resourceLimits().maxDocumentFontBytes / 1024 / 1024)} MiB`)
    return nativeFontResource(result)
  }
  const load = async (fresh = false) => {
    if (readOnly || editor.readOnly || !commitPendingEdits(editor)) return
    setOpen(true); setBusy(true); setMessage('正在读取本机字体…')
    if (fresh && native) invalidateDesktopHostFontCache(native)
    const request = owner.begin(editor)
    try {
      const result = await importStep(request, () => list(request, { fresh }))
      setFonts(result.fonts); setPageIndex(0)
      setMessage({ zh: `${result.fonts.length} 个字体${result.notice ? `；${result.notice}` : ''}`, en: `${result.fonts.length} fonts${result.noticeEnglish ? `; ${result.noticeEnglish}` : ''}` })
    } catch (e) { if (request.isCurrent()) setMessage(fontAccessStatus(e)) }
    finally { if (request.isCurrent()) setBusy(false); request.finish() }
  }
  const choose = async (font: SystemFont) => {
    if (readOnly || editor.readOnly || !commitPendingEdits(editor)) return
    const request = owner.begin(editor); setBusy(true)
    try {
      const resource = await importStep(request, () => read(font))
      const id = await importStep(request, () => resourceId(resource))
      request.assertCurrent()
      const result = applySelectionFont(editor, ids, id, {
        detachSharedStyle,
        ...(font.weight !== undefined ? { weight: font.weight } : {}),
        ...(font.italic !== undefined ? { italic: font.italic } : {}),
      }, resource)
      setMessage(fontEditStatus(result, 'apply'))
      if (result.status === 'committed' || result.status === 'unchanged') setOpen(false)
    } catch (e) { if (request.isCurrent()) setMessage(fontAccessStatus(e)) }
    finally { if (request.isCurrent()) setBusy(false); request.finish() }
  }
  const matchDocument = async () => {
    if (readOnly || editor.readOnly || !commitPendingEdits(editor)) return
    const request = owner.begin(editor); setBusy(true); setMessage('正在匹配原字体…')
    try {
      const { fonts } = await importStep(request, () => list(request))
      const requests = unmatchedEditableSourceFontRequests(editor.state.doc)
      const matched = new Map<string, { id: string; resource: FontResource }>(), missing: string[] = []
      const loaded = new Map<string, { id: string; resource: FontResource }>(), faces = new Map<string, { id: string; resource: FontResource }>()
      const seen = new Set<string>()
      for (const source of requests) {
        const key = fontMatchKey(source.name, source.digest)
        if (seen.has(key)) continue
        seen.add(key)
        const family = catalogEntryFor(source.name)?.entry.family
        const preferred = resolveListedFace(source.name, fonts)
        const sameFamily = family ? fonts.filter(font => font.family.normalize('NFKC').replace(/[\s_-]+/g, '').toLowerCase() === family.normalize('NFKC').replace(/[\s_-]+/g, '').toLowerCase()) : []
        const candidates = source.digest
          ? [...(preferred ? [preferred] : []), ...sameFamily.filter(font => font !== preferred)].slice(0, 8)
          : preferred ? [preferred] : []
        if (!candidates.length) { missing.push(source.digest ? `${source.name} 摘要 ${source.digest}` : source.name); continue }
        let entry: { id: string; resource: FontResource } | undefined
        for (const font of candidates) {
          let cached = faces.get(font.id)
          if (!cached) {
            const resource = await importStep(request, () => read(font))
            const id = await importStep(request, () => resourceId(resource))
            cached = loaded.get(id)
            if (!cached) {
              // Admission allows 32 resources. Retain at most that many plus
              // the single face currently being identified; aliases reuse bytes.
              if (loaded.size >= resourceLimits().maxDocumentFonts) throw Error(`文档最多支持 ${resourceLimits().maxDocumentFonts} 个字体资源；请先缩小原字体匹配范围`)
              cached = { id, resource }; loaded.set(id, cached)
            }
            faces.set(font.id, cached)
          }
          if (!source.digest || await resourceSha1(cached.resource) === source.digest) { entry = cached; break }
        }
        if (!entry) { missing.push(source.digest ? `${source.name} 摘要 ${source.digest}` : source.name); continue }
        matched.set(key, entry)
      }
      request.assertCurrent()
      if (!commitPendingEdits(editor)) { setMessage(editor.state.message); return }
      let changed = 0, skipped = 0, deferredInherited = 0
      const result = matched.size ? editor.change('匹配文档原字体', document => { const edit = matchSourceFontsInDocument(document, matched); changed = edit.changed; skipped = edit.skippedLinked + edit.skippedLocked; deferredInherited = edit.deferredInherited }) : undefined
      setMessage(result?.status === 'rejected' ? result.message : { zh: `已匹配 ${changed} 处原字体引用${skipped ? `；跳过 ${skipped} 个锁定或共享样式图层` : ''}${deferredInherited ? `；跳过 ${deferredInherited} 个含继承字体片段的图层，请在主组件检查` : ''}${missing.length ? `；未找到：${missing.join('、')}` : ''}`, en: `Matched ${changed} source-font references${skipped ? `; skipped ${skipped} locked or shared-style layers` : ''}${deferredInherited ? `; skipped ${deferredInherited} layers with inherited source-font runs; check the main component` : ''}${missing.length ? `; not found: ${missing.join(', ')}` : ''}` })
    } catch (e) { if (request.isCurrent()) setMessage(fontAccessStatus(e)) }
    finally { if (request.isCurrent()) setBusy(false); request.finish() }
  }
  if (!available) return null
  return <>
    <button type="button" disabled={readOnly || busy} onClick={() => void load()}>{tr("选择本机字体")}</button>
    <button type="button" disabled={readOnly || busy} onClick={() => void matchDocument()}>{tr("匹配文档原字体")}</button>
    {!open && message && <p role="status">{propertyStatusText(message, locale)}</p>}
    {open && <section className="system-font-picker" aria-label={tr("本机字体选择")}>
      <div className="remote-actions"><input aria-label={tr("搜索本机字体")} placeholder={tr("字体名称或样式")} value={query} onChange={e => { setQuery(e.target.value); setPageIndex(0) }} /><button type="button" onClick={() => { owner.invalidate(); setBusy(false); setOpen(false) }}>{tr("关闭")}</button></div>
      <p role="status">{propertyStatusText(message, locale)}</p>
      <div style={{maxHeight:240,overflowY:'auto'}}>{visible.map(f =>
        <button type="button" style={{display:'flex',width:'100%',justifyContent:'space-between'}} disabled={readOnly || busy || !ids.length} key={f.id} onClick={() => void choose(f)}><span>{f.family}</span><small>{f.style}{f.variable ? ` · ${tr('可变')}` : ''}</small></button>)}</div>
      <div className="selection-actions"><button type="button" disabled={page === 0} onClick={() => setPageIndex(page - 1)}>{tr("上一页字体")}</button><span>{matches.length ? page * FONT_PAGE_SIZE + 1 : 0}–{Math.min((page + 1) * FONT_PAGE_SIZE, matches.length)} / {matches.length}</span><button type="button" disabled={(page + 1) * FONT_PAGE_SIZE >= matches.length} onClick={() => setPageIndex(page + 1)}>{tr("下一页字体")}</button></div>
    </section>}
  </>
}
