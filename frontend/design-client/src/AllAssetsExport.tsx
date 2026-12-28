import { gunzipSync } from 'fflate'
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import {
  ALL_ASSETS_FILE_LIMIT_REASON,
  ALL_ASSETS_PATH_REASON,
  allAssetScaleFilterValue,
  allAssetScaleLabel,
  planAllAssets,
  type AllAssetScope,
  type AllAssetTask,
} from './all-assets-plan'
import {
  allAssetsStatusText,
  allAssetsZip,
  bytesBlob,
  mergeAllAssetRuns,
  runAllAssets,
  type AllAssetEncoder,
  type AllAssetRun,
} from './all-assets-run'
import { commitExportEdits } from './export-ownership'
import { AppSelect } from './AppSelect'
import { subtreeNeedsExplicitColorEncoding } from './export-metadata'
import { immutableDocument } from './immutable-document'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { desktopBridge } from './desktop'
import { reportDesktopProgress } from './desktop-progress'
import { ColorSwatchPicker } from './ColorInput'
import { revealSavedExport, saveMultipleExports, saveSingleExport } from './export-delivery'
import { exportLeafName, filename, truncateExportStem } from './export-names'
import { DEFAULT_JPEG_MATTE, normalizeMatteHex } from './export-transcode'
import { dispatchEditorCommand } from './editor-commands'
import { AllAssetsThumbnail } from './AllAssetsThumbnail'
import { DesktopSlider } from './DesktopSlider'

const messageEnglish: Record<string, string> = {
  'Sketch 2026 无法生成 EPS。预设已保留，请选择 SVG 或 PDF。': 'Sketch 2026 cannot export EPS. Your preset is preserved. Choose SVG or PDF.',
  '与其他所选预设的文件名冲突，未写入': 'This file name collides with another selected preset, so nothing was written.',
  '批量导出总尺寸超过 6400 万像素，请拆分批次': 'The combined export exceeds 64 million pixels. Split the batch.',
  '已取消导出': 'Export cancelled',
  '请选择当前页面的 1–1000 个可见图层': 'Choose 1–1000 visible layers on the current page.',
  '包含仅用于 Sketch 往返的格式或零倍率设置；请改用可执行格式和正倍率': 'This preset is only for Sketch round-trip. Choose an executable format and a positive scale.',
  '广色域 / HDR 或负值分量需要先明确选择输出编码；图层预设不会静默裁成 8 位': 'Wide-gamut, HDR, or negative channels need an output encoding first. Layer presets are not silently clipped to 8-bit.',
  '导出结果为空': 'The export was empty.',
  '图层不存在': 'The layer is missing.',
  [ALL_ASSETS_FILE_LIMIT_REASON]: 'The batch exceeds the 2000-file limit. Split the batch.',
  [ALL_ASSETS_PATH_REASON]: 'The export path is invalid or exceeds 200 characters.',
}

const ALL_ASSETS_VIRTUAL_THRESHOLD = 40
const ALL_ASSETS_ROW_HEIGHT = 34
const ALL_ASSETS_VIEWPORT_HEIGHT = 280
const ALL_ASSETS_OVERSCAN = 5

function assetMimeType(format: AllAssetTask['format'], path: string): string | undefined {
  if (path.toLowerCase().endsWith('.svgz')) return 'application/gzip'
  switch (format) {
    case 'png': return 'image/png'
    case 'jpeg':
    case 'jpg': return 'image/jpeg'
    case 'webp': return 'image/webp'
    case 'avif': return 'image/avif'
    case 'svg': return 'image/svg+xml'
    case 'pdf':
    case 'pdf-vector': return 'application/pdf'
    case 'eps': return 'application/postscript'
    case 'tiff': return 'image/tiff'
    case 'heic': return 'image/heic'
    default: return undefined
  }
}

function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
}

function svgPreviewBlob(bytes: Uint8Array): Blob | undefined {
  if (!isGzipBytes(bytes)) return undefined
  try {
    return bytesBlob(gunzipSync(bytes), 'image/svg+xml')
  } catch {
    return undefined
  }
}

function formatLabel(format: AllAssetTask['format'], english: boolean, figmaMode = false): string {
  if (format === 'pdf-vector' || (figmaMode && format === 'pdf')) return english ? 'PDF · vector' : 'PDF · 矢量'
  if (format === 'pdf') return english ? 'PDF · bitmap' : 'PDF · 位图'
  if (format === 'jpg') return 'JPG'
  if (format === 'jpeg') return 'JPEG'
  if (format === 'webp') return 'WebP'
  return format.toUpperCase()
}

function statusLabel(status: AllAssetRun['items'][number]['status'], english: boolean): string {
  if (english) return status
  if (status === 'delivered') return '已生成'
  if (status === 'blocked') return '已阻止'
  if (status === 'failed') return '失败'
  if (status === 'cancelled') return '已取消'
  return status
}

function defaultChecked(tasks: readonly AllAssetTask[]): Set<string> {
  return new Set(tasks.filter(task => task.executable).map(task => task.id))
}

export function AllAssetsExport({ editor, encode, selectionOnly = false, compactFigma = false, onOpenFullExport, onClose }: {
  editor: Editor; encode?: AllAssetEncoder; selectionOnly?: boolean; compactFigma?: boolean; onOpenFullExport?: () => void; onClose?: () => void
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const figmaMode = uiMode === 'figma'
  const english = locale === 'en'
  const desktop = desktopBridge()
  const text = (zh: string, en: string) => english ? en : zh
  // panelSnapshot: camera-only frames must not rebuild the export plan list.
  // execute() re-reads editor.snapshot() fresh, so run-time correctness keeps
  // the full committed state.
  const snap = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, version: panel.version }),
  )
  const [pageScope, setScope] = useState<'page' | 'document'>('page')
  const scope: AllAssetScope = selectionOnly ? 'selection' : pageScope
  const [selection] = useState(() => selectionOnly ? {
    documentId: snap.doc.id, pageId: snap.page, session: editor.sessionGeneration, ids: editor.topSelection(),
  } : undefined)
  const selectionIsCurrent = selection?.documentId === snap.doc.id && selection.pageId === snap.page &&
    selection.session === editor.sessionGeneration
  const [query, setQuery] = useState('')
  const [formatFilter, setFormatFilter] = useState('all')
  const [scaleFilter, setScaleFilter] = useState('all')
  const [encoding, setEncoding] = useState<'srgb' | 'display-p3' | ''>('')
  const [busy, setBusy] = useState(false)
  const [run, setRun] = useState<AllAssetRun | null>(null)
  const [runEncoding, setRunEncoding] = useState<'srgb' | 'display-p3' | ''>('')
  const [runRasterKey, setRunRasterKey] = useState('')
  const [progress, setProgress] = useState('')
  const [jpegQuality, setJpegQuality] = useState(100)
  const [jpegMatteColor, setJpegMatteColor] = useState(DEFAULT_JPEG_MATTE)
  const [webpLossless, setWebpLossless] = useState(true)
  const [webpQuality, setWebpQuality] = useState(90)
  const [savingFolder, setSavingFolder] = useState(false)
  const folderDelivery = useRef(0)
  const [revealToken, setRevealToken] = useState<string | null>(null)
  const hasNativeSave = Boolean(desktop?.saveExportFile)
  const hasNativeFolder = Boolean(desktop?.saveExportFolder)
  const plan = useMemo(
    () => planAllAssets(snap.doc, { scope, pageId: snap.page, revision: snap.version,
      nodeIds: selectionIsCurrent ? selection?.ids : undefined, figmaMode }),
    [snap.doc, snap.page, snap.version, scope, selection, selectionIsCurrent, figmaMode],
  )
  const planKey = useMemo(() => `${plan.documentId}:${plan.revision}:${plan.scope}:${plan.pageId}:${plan.tasks.map(task => `${task.id}:${task.executable}:${task.path}`).join('|')}`, [plan])
  const [checkedState, setCheckedState] = useState<{ key: string; ids: Set<string> }>(() => ({
    key: planKey,
    ids: defaultChecked(plan.tasks),
  }))
  const checked = useMemo(
    () => checkedState.key === planKey ? checkedState.ids : defaultChecked(plan.tasks),
    [checkedState, planKey, plan.tasks],
  )
  useEffect(() => {
    setCheckedState(previous => previous.key === planKey ? previous : { key: planKey, ids: defaultChecked(plan.tasks) })
  }, [planKey, plan.tasks])
  const needsChoice = useMemo(() => {
    const ids = new Set<string>()
    if (!snap.doc.colorManagement) return ids
    for (const task of plan.tasks) {
      if (task.executable && subtreeNeedsExplicitColorEncoding(snap.doc, task.nodeId)) ids.add(task.id)
    }
    return ids
  }, [snap.doc, plan])
  const encodingForRun: 'srgb' | 'display-p3' | '' = encoding || (needsChoice.size && snap.doc.colorManagement ? '' : 'srgb')
  const waitingForEncoding = [...checked].some(id => needsChoice.has(id)) && encodingForRun === ''
  const { formats, scaleOptions } = useMemo(() => {
    const byValue = new Map<string, { value: string; label: string; order: number }>()
    for (const task of plan.tasks) {
      const value = allAssetScaleFilterValue(task)
      if (!byValue.has(value)) byValue.set(value, { value, label: allAssetScaleLabel(task), order: task.scale })
    }
    return {
      formats: [...new Set(plan.tasks.map(task => task.format))],
      scaleOptions: [...byValue.values()]
        .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))
        .map(({ value, label }) => ({ value, label })),
    }
  }, [plan])
  const effectiveFormat = formatFilter === 'all' || formats.includes(formatFilter as AllAssetTask['format']) ? formatFilter : 'all'
  const effectiveScale = scaleFilter === 'all' || scaleOptions.some(option => option.value === scaleFilter) ? scaleFilter : 'all'
  useEffect(() => {
    if (effectiveFormat !== formatFilter) setFormatFilter('all')
    if (effectiveScale !== scaleFilter) setScaleFilter('all')
  }, [effectiveFormat, formatFilter, effectiveScale, scaleFilter])
  const deferredQuery = useDeferredValue(query)
  const searchable = useMemo(() => new Map(plan.tasks.map(task => [task.id,
    `${task.nodeName}\n${task.pageName}\n${task.path}\n${task.suffix}\n${task.format}`.toLocaleLowerCase('en-US')])), [plan])
  const visible = useMemo(() => {
    const needle = deferredQuery.trim().toLocaleLowerCase('en-US')
    return plan.tasks.filter(task => {
      if (effectiveFormat !== 'all' && task.format !== effectiveFormat) return false
      if (effectiveScale !== 'all' && allAssetScaleFilterValue(task) !== effectiveScale) return false
      if (!needle) return true
      return searchable.get(task.id)?.includes(needle) ?? false
    })
  }, [plan, effectiveFormat, effectiveScale, deferredQuery, searchable])
  const groups = useMemo(() => {
    const next: { nodeId: string; nodeName: string; pageId: string; pageName: string; hidden: boolean; tasks: AllAssetTask[] }[] = []
    for (const task of visible) {
      const last = next.at(-1)
      if (last && last.nodeId === task.nodeId && last.pageId === task.pageId) last.tasks.push(task)
      else next.push({ nodeId: task.nodeId, nodeName: task.nodeName, pageId: task.pageId, pageName: task.pageName, hidden: task.hidden, tasks: [task] })
    }
    return next
  }, [visible])
  const [listScrollTop, setListScrollTop] = useState(0)
  const listRef = useRef<HTMLDivElement | null>(null)
  const rows = useMemo(() => {
    type Group = (typeof groups)[number]
    type Row =
      | { kind: 'layer'; key: string; group: Group }
      | { kind: 'task'; key: string; group: Group; task: AllAssetTask }
    const next: Row[] = []
    for (const group of groups) {
      const groupKey = `${group.pageName}:${group.nodeId}`
      next.push({ kind: 'layer', key: `layer:${groupKey}`, group })
      for (const task of group.tasks) next.push({ kind: 'task', key: `task:${task.id}`, group, task })
    }
    return next
  }, [groups])
  const virtualized = rows.length > ALL_ASSETS_VIRTUAL_THRESHOLD
  const firstRow = virtualized
    ? Math.min(Math.max(0, rows.length - 1), Math.max(0, Math.floor(listScrollTop / ALL_ASSETS_ROW_HEIGHT) - ALL_ASSETS_OVERSCAN))
    : 0
  const lastRow = virtualized
    ? Math.min(rows.length, Math.max(firstRow + 1, Math.ceil((listScrollTop + ALL_ASSETS_VIEWPORT_HEIGHT) / ALL_ASSETS_ROW_HEIGHT) + ALL_ASSETS_OVERSCAN))
    : rows.length
  const virtualWindowKey = virtualized ? `${firstRow}:${lastRow}` : 'all'
  useEffect(() => {
    setListScrollTop(0)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [planKey, deferredQuery, effectiveFormat, effectiveScale])
  const layerInputs = useRef(new Map<string, HTMLInputElement>())
  const selectAllInput = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController | null>(null)
  const [links, setLinks] = useState<{ zip: string; files: ReadonlyMap<string, string>; previews: ReadonlyMap<string, string> }>({ zip: '', files: new Map(), previews: new Map() })
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)
  const [savingDir, setSavingDir] = useState(false)
  // A completed run belongs to the exact preset set and encoding it encoded.
  // Showing its ZIP after the user changes the set would write files that are
  // no longer selected, even when the new count happens to match.
  const rasterOptionKey = `${jpegQuality}:${normalizeMatteHex(jpegMatteColor)}:${webpLossless}:${webpQuality}`
  const currentRun = run?.documentId === plan.documentId && run.revision === plan.revision &&
    run.scope === plan.scope && run.pageId === plan.pageId && runEncoding === encodingForRun &&
    runRasterKey === rasterOptionKey &&
    run.items.length === checked.size && run.items.every(item => checked.has(item.task.id)) ? run : null
  function focusLayer(pageId: string, nodeId: string) {
    if (busy) return
    if (editor.state.page !== pageId && !editor.switchPage(pageId)) return
    editor.select([nodeId])
    void dispatchEditorCommand(editor, 'center-selection')
    onClose?.()
  }
  const executableTasks = useMemo(() => plan.tasks.filter(task => task.executable), [plan.tasks])
  const allExecutableChecked = executableTasks.length > 0 && executableTasks.every(task => checked.has(task.id))
  const someExecutableChecked = executableTasks.some(task => checked.has(task.id))
  useEffect(() => {
    if (selectAllInput.current) {
      selectAllInput.current.indeterminate = someExecutableChecked && !allExecutableChecked
    }
  }, [someExecutableChecked, allExecutableChecked])
  useEffect(() => {
    for (const group of groups) {
      const input = layerInputs.current.get(`${group.pageName}:${group.nodeId}`)
      if (!input) continue
      const executable = group.tasks.filter(task => task.executable)
      const selected = executable.filter(task => checked.has(task.id)).length
      input.indeterminate = selected > 0 && selected < executable.length
    }
  }, [groups, checked, virtualWindowKey])
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      request.current?.abort()
      request.current = null
      folderDelivery.current++
    }
  }, [])
  useLayoutEffect(() => {
    if (!currentRun?.counts.delivered) {
      setLinks({ zip: '', files: new Map(), previews: new Map() })
      return
    }
    const created: string[] = []
    const files = new Map<string, string>()
    const previews = new Map<string, string>()
    for (const item of currentRun.items) {
      if (item.status !== 'delivered' || !item.bytes) continue
      const mime = assetMimeType(item.task.format, item.task.path)
      const url = URL.createObjectURL(bytesBlob(item.bytes, mime))
      created.push(url)
      files.set(item.task.id, url)
      if (['png', 'jpeg', 'jpg', 'webp', 'avif', 'svg'].includes(item.task.format)) {
        if (item.task.format === 'svg' && (item.task.path.toLowerCase().endsWith('.svgz') || isGzipBytes(item.bytes))) {
          const previewBlob = svgPreviewBlob(item.bytes)
          if (previewBlob) {
            const previewUrl = URL.createObjectURL(previewBlob)
            created.push(previewUrl)
            previews.set(item.task.id, previewUrl)
          }
        } else {
          previews.set(item.task.id, url)
        }
      }
    }
    const zip = desktop ? '' : URL.createObjectURL(bytesBlob(allAssetsZip(currentRun), 'application/zip'))
    if (zip) created.push(zip)
    setLinks({ zip, files, previews })
    return () => { for (const url of created) URL.revokeObjectURL(url) }
  }, [currentRun, desktop])
  async function saveNativeAssets(destination: 'zip' | 'folder') {
    if (!currentRun || savingRef.current || saving) return
    savingRef.current = true
    setSaving(true)
    try {
      const zipName = `${filenameBase(snap.doc.name)}-assets.zip`
      const zipBytes = allAssetsZip(currentRun)
      if (destination === 'zip' && !desktop?.exportProductFile && hasNativeSave) {
        const saved = await saveSingleExport(zipName, bytesBlob(zipBytes, 'application/zip'), { title: text('保存资产压缩包', 'Save assets ZIP') })
        if (!mountedRef.current) return
        if (saved.status === 'ok') {
          setRevealToken(saved.revealToken ?? null)
          setProgress(text(`已保存 ${saved.displayName}`, `Saved ${saved.displayName}`))
        } else if (saved.status === 'error') throw new Error(saved.message)
        return
      }
      const req = { filename: zipName, bytes: zipBytes }
      const result = destination === 'folder'
        ? await desktop?.exportAssetFolder?.(req)
        : await desktop?.exportProductFile?.({ kind: 'assets-zip', ...req })
      if (!mountedRef.current) return
      if (!result) throw new Error(text('本机素材保存入口不可用', 'Local asset saving is unavailable.'))
      if (result.status === 'ok') setProgress(text(`已保存 ${result.displayName}`, `Saved ${result.displayName}`))
      else if (result.status !== 'cancelled') throw new Error(result.message)
    } catch (error) {
      if (mountedRef.current) setProgress(String(error instanceof Error ? error.message : error))
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }
  async function saveFolder() {
    if (!currentRun || savingFolder) return
    const delivered = currentRun.items.filter(item => item.status === 'delivered' && item.bytes?.byteLength)
    if (!delivered.length) return
    setSavingFolder(true)
    try {
      const saved = await saveMultipleExports(
        delivered.map(item => ({ relativeName: item.task.path, blob: bytesBlob(item.bytes!, assetMimeType(item.task.format, item.task.path)) })),
        { title: text('选择导出文件夹', 'Choose export folder') },
      )
      if (saved.status === 'cancelled') {
        setProgress(text('已取消保存', 'Save cancelled'))
      } else if (saved.status !== 'ok') {
        throw new Error(saved.message)
      } else {
        setRevealToken(saved.revealToken ?? null)
        setProgress(
          text(
            `已保存 ${saved.savedCount} 个文件到 ${saved.directoryName}`,
            `Saved ${saved.savedCount} files to ${saved.directoryName}`,
          ),
        )
      }
    } catch (error) {
      setProgress(String(error instanceof Error ? error.message : error))
    } finally {
      setSavingFolder(false)
    }
  }
  async function saveSingleItem(task: AllAssetTask, bytes: Uint8Array) {
    if (savingRef.current || saving) return
    savingRef.current = true
    setSaving(true)
    try {
      const saved = await saveSingleExport(
        exportLeafName(task.path) || task.path,
        bytesBlob(bytes, assetMimeType(task.format, task.path)),
        { title: text('保存资产文件', 'Save asset file') },
      )
      if (!mountedRef.current) return
      if (saved.status === 'ok') {
        setRevealToken(saved.revealToken ?? null)
        setProgress(text(`已保存 ${saved.displayName}`, `Saved ${saved.displayName}`))
      } else if (saved.status === 'error') {
        setProgress(saved.message)
      }
    } catch (error) {
      if (mountedRef.current) setProgress(String(error instanceof Error ? error.message : error))
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }
  function toggleIds(tasks: readonly AllAssetTask[], on: boolean) {
    setCheckedState(previous => {
      const base = previous.key === planKey ? previous.ids : defaultChecked(plan.tasks)
      const next = new Set(base)
      for (const task of tasks) {
        if (on) {
          if (task.executable) next.add(task.id)
        } else {
          next.delete(task.id)
        }
      }
      return { key: planKey, ids: next }
    })
  }
  function present(message: string | undefined): string {
    if (!message) return ''
    if (!english) return message
    return messageEnglish[message] ?? message
  }
  async function exportToFolder() {
    if (busy || savingDir || !checked.size || !desktop?.exportAssetsDirectory) return
    const delivery = ++folderDelivery.current
    const session = editor.sessionGeneration
    const current = () => delivery === folderDelivery.current && session === editor.sessionGeneration
    setSavingDir(true)
    try {
      const completed = await execute(checked, null)
      if (!completed || !current()) return
      const now = editor.snapshot()
      if (editor.sessionGeneration !== session || completed.documentId !== now.doc.id ||
          completed.pageId !== now.page || completed.revision !== now.version) {
        setProgress(text('文档已变化，未写入任何文件。', 'The document changed. No files were written.'))
        return
      }
      // Encoding success alone is not a filesystem receipt. Keep folder
      // writes atomic and show the failed tasks in the existing result list.
      const { delivered, failed, cancelled, blocked, conflict } = completed.counts
      if (!completed.complete) {
        setProgress(text(
          `未写入任何文件。已生成 ${delivered} 个，${failed} 个预设失败，取消 ${cancelled} 个，受阻或冲突 ${blocked + conflict} 个。`,
          `No files written. Generated ${delivered}, failed ${failed}, cancelled ${cancelled}, blocked or conflicting ${blocked + conflict}.`,
        ))
        return
      }
      const entries = completed.items
        .filter(item => item.status === 'delivered' && item.bytes)
        .map(item => ({ path: item.task.path, bytes: item.bytes! }))
      if (!entries.length || entries.length !== checked.size) {
        setProgress(text('导出内容不完整，未写入任何文件。', 'Export data is incomplete. No files were written.'))
        return
      }
      const written = await desktop.exportAssetsDirectory({ entries })
      if (!current()) return
      const latest = editor.snapshot()
      if (latest.doc.id !== now.doc.id || latest.version !== now.version || latest.page !== now.page) return
      if (written.status === 'ok') {
        setProgress(text(`已导出 ${written.count} 个文件到「${written.displayName}」`, `Exported ${written.count} file(s) to “${written.displayName}”`))
      } else if (written.status === 'cancelled') {
        setProgress(text('已取消导出，未写入任何文件。', 'Export cancelled. No files were written.'))
      } else {
        setProgress(written.message)
      }
    } catch (error) {
      if (current()) setProgress(String(error instanceof Error ? error.message : error))
    } finally {
      if (delivery === folderDelivery.current) setSavingDir(false)
    }
  }
  async function execute(ids: ReadonlySet<string>, previous: AllAssetRun | null): Promise<AllAssetRun | null> {
    if (busy || !ids.size || !commitExportEdits(editor)) return null
    const current = editor.snapshot()
    if (selection && (current.doc.id !== selection.documentId || current.page !== selection.pageId ||
        editor.sessionGeneration !== selection.session)) return null
    const document = immutableDocument(current.doc) ? current.doc : structuredClone(current.doc)
    const fresh = planAllAssets(document, { scope, pageId: current.page, revision: current.version,
      nodeIds: selection?.ids, figmaMode })
    const rasterOptions = {
      jpegQuality,
      jpegMatteColor: normalizeMatteHex(jpegMatteColor),
      webpLossless,
      webpQuality,
    }
    const runRasterOptionsKey = `${rasterOptions.jpegQuality}:${rasterOptions.jpegMatteColor}:${rasterOptions.webpLossless}:${rasterOptions.webpQuality}`
    const session = editor.sessionGeneration
    const controller = new AbortController()
    request.current = controller
    const stop = editor.subscribe(() => {
      const now = editor.snapshot()
      if (now.doc.id !== current.doc.id || now.version !== current.version || now.page !== current.page || editor.sessionGeneration !== session) controller.abort()
    })
    setBusy(true)
    setProgress(text('正在按预设导出…', 'Exporting presets…'))
    const total = fresh.tasks.filter(task => ids.has(task.id)).length
    let seen = 0
    reportDesktopProgress(0.05)
    try {
      const next = await runAllAssets({
        document,
        plan: fresh,
        selectedIds: ids,
        encoding: encodingForRun,
        signal: controller.signal,
        encode,
        rasterOptions,
        onItem: () => {
          seen += 1
          reportDesktopProgress(total > 0 ? seen / total : 1)
          setProgress(text(`正在导出 ${seen}/${total}…`, `Exporting ${seen}/${total}…`))
        },
      })
      if (request.current !== controller) return null
      const merged = previous ? mergeAllAssetRuns(previous, next) : next
      setRun(merged)
      setRunEncoding(encodingForRun)
      setRunRasterKey(runRasterOptionsKey)
      setProgress('')
      return merged
    } finally {
      reportDesktopProgress(-1)
      stop()
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }
  const retryIds = new Set((currentRun?.items ?? []).filter(item => item.status === 'failed' || item.status === 'cancelled').map(item => item.task.id))
  const renderPresetList = () => (
    <div className={compactFigma ? 'all-assets-list figma-export-compact-list' : 'all-assets-list'} ref={listRef} onScroll={virtualized ? event => setListScrollTop(event.currentTarget.scrollTop) : undefined}>
      {groups.length === 0 && <div className="library-empty"><p role="status">{text('没有匹配的导出预设，请调整搜索或筛选条件。', 'No export presets match the current search or filters.')}</p></div>}
      {virtualized ? (
        <div className="all-assets-virtual-rows" style={{ position: 'relative', height: rows.length * ALL_ASSETS_ROW_HEIGHT, minWidth: 0 }}>
          {rows.slice(firstRow, lastRow).map((row, offset) => {
            const top = (firstRow + offset) * ALL_ASSETS_ROW_HEIGHT
            const style: CSSProperties = { position: 'absolute', top, left: 0, right: 0, height: ALL_ASSETS_ROW_HEIGHT, display: 'flex', alignItems: 'center', minWidth: 0, overflow: 'hidden' }
            if (row.kind === 'layer') {
              const group = row.group
              const groupExecutable = group.tasks.filter(task => task.executable)
              const selected = groupExecutable.filter(task => checked.has(task.id)).length
              const key = `${group.pageName}:${group.nodeId}`
              return <section className="all-assets-layer" key={row.key} style={{ ...style, border: '1px solid var(--workspace-border)', borderRadius: 8, padding: '0 8px', boxSizing: 'border-box' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <input
                    ref={node => { if (node) layerInputs.current.set(key, node); else layerInputs.current.delete(key) }}
                    type="checkbox"
                    aria-label={text(`选择 ${group.nodeName} 的预设`, `Select presets for ${group.nodeName}`)}
                    checked={selected === groupExecutable.length && groupExecutable.length > 0}
                    disabled={busy || groupExecutable.length === 0}
                    onChange={event => toggleIds(group.tasks, event.target.checked)}
                  />
                  <button
                    type="button"
                    className="all-assets-layer-focus"
                    disabled={busy}
                    title={text('定位画布图层', 'Locate layer on canvas')}
                    onClick={event => { event.preventDefault(); focusLayer(group.pageId, group.nodeId) }}
                  >
                    <strong>{group.nodeName}</strong>
                  </button>
                  {scope === 'document' && <span className="dialog-badge">{group.pageName}</span>}
                  {group.hidden && <span className="dialog-badge">{text('隐藏', 'Hidden')}</span>}
                </label>
              </section>
            }
            const task = row.task
            const imageThumb = links.previews.get(task.id)
            const dims = task.width && task.height ? `${task.width} × ${task.height}` : ''
            return <div key={row.key} style={{ ...style, paddingLeft: 20, boxSizing: 'border-box' }}>
              <label className="all-assets-task" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, width: '100%' }}>
                <input
                  type="checkbox"
                  aria-label={text(`${task.nodeName} ${formatLabel(task.format, false, figmaMode)} ${allAssetScaleLabel(task)} ${task.suffix || '无后缀'}`, `${task.nodeName} ${formatLabel(task.format, true, figmaMode)} ${allAssetScaleLabel(task)} ${task.suffix || 'no suffix'}`)}
                  checked={checked.has(task.id)}
                  disabled={busy || !task.executable}
                  onChange={event => toggleIds([task], event.target.checked)}
                />
                <AllAssetsThumbnail
                  doc={snap.doc}
                  task={task}
                  formatTag={formatLabel(task.format, english, figmaMode)}
                  src={imageThumb}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{formatLabel(task.format, english, figmaMode)} · {allAssetScaleLabel(task)}{dims ? ` · ${dims}` : ''} · {task.suffix || text('无后缀', 'no suffix')} · {task.path}{task.blockReason ? ` · ${present(task.blockReason)}` : ''}</span>
              </label>
            </div>
          })}
        </div>
      ) : groups.map(group => {
        const groupExecutable = group.tasks.filter(task => task.executable)
        const selected = groupExecutable.filter(task => checked.has(task.id)).length
        const key = `${group.pageName}:${group.nodeId}`
        return <section className="all-assets-layer" key={key}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <input
              ref={node => { if (node) layerInputs.current.set(key, node); else layerInputs.current.delete(key) }}
              type="checkbox"
              aria-label={text(`选择 ${group.nodeName} 的预设`, `Select presets for ${group.nodeName}`)}
              checked={selected === groupExecutable.length && groupExecutable.length > 0}
              disabled={busy || groupExecutable.length === 0}
              onChange={event => toggleIds(group.tasks, event.target.checked)}
            />
            <button
              type="button"
              className="all-assets-layer-focus"
              disabled={busy}
              title={text('定位画布图层', 'Locate layer on canvas')}
              onClick={event => { event.preventDefault(); focusLayer(group.pageId, group.nodeId) }}
            >
              <strong>{group.nodeName}</strong>
            </button>
            {scope === 'document' && <span className="dialog-badge">{group.pageName}</span>}
            {group.hidden && <span className="dialog-badge">{text('隐藏', 'Hidden')}</span>}
          </label>
          {group.tasks.map(task => {
            const imageThumb = links.previews.get(task.id)
            const dims = task.width && task.height ? `${task.width} × ${task.height}` : ''
            return <label className="all-assets-task" key={task.id} style={{ paddingLeft: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                aria-label={text(`${task.nodeName} ${formatLabel(task.format, false, figmaMode)} ${allAssetScaleLabel(task)} ${task.suffix || '无后缀'}`, `${task.nodeName} ${formatLabel(task.format, true, figmaMode)} ${allAssetScaleLabel(task)} ${task.suffix || 'no suffix'}`)}
                checked={checked.has(task.id)}
                disabled={busy || !task.executable}
                onChange={event => toggleIds([task], event.target.checked)}
              />
              <AllAssetsThumbnail
                doc={snap.doc}
                task={task}
                formatTag={formatLabel(task.format, english, figmaMode)}
                src={imageThumb}
              />
              <span>{formatLabel(task.format, english, figmaMode)} · {allAssetScaleLabel(task)}{dims ? ` · ${dims}` : ''} · {task.suffix || text('无后缀', 'no suffix')} · {task.path}{task.blockReason ? ` · ${present(task.blockReason)}` : ''}</span>
            </label>
          })}
        </section>
      })}
    </div>
  )
  const renderFormatQualityControls = () => (
    <>
      {(formats.includes('jpeg') || formats.includes('jpg')) && (
        <div className="dialog-card" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8 }}>
          <div className="dialog-row" style={{ gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 12 }}>{text('JPEG 质量', 'JPEG quality')}</span>
            <DesktopSlider
              aria-label={text('批量 JPEG 质量', 'Batch JPEG quality')}
              min={1}
              max={100}
              step={1}
              value={jpegQuality}
              disabled={busy}
              style={{ flex: 1 }}
              onChange={next => setJpegQuality(Math.max(1, Math.min(100, Math.round(next) || 100)))}
            />
            <span style={{ fontSize: 12, minWidth: 34, textAlign: 'right' }}>{jpegQuality}%</span>
          </div>
          <div className="dialog-row" style={{ gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 12 }}>{text('JPEG 透明底色', 'JPEG matte color')}</span>
            <ColorSwatchPicker
              label={text('批量 JPEG 底色', 'Batch JPEG matte color')}
              value={normalizeMatteHex(jpegMatteColor)}
              disabled={busy}
              onChange={value => setJpegMatteColor(normalizeMatteHex(value))}
            />
            <span style={{ fontFamily: 'monospace', fontSize: 11 }}>{normalizeMatteHex(jpegMatteColor)}</span>
          </div>
        </div>
      )}
      {formats.includes('webp') && (
        <div className="dialog-card" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              aria-label={text('批量 WebP 无损编码', 'Batch lossless WebP')}
              checked={webpLossless}
              disabled={busy}
              onChange={event => setWebpLossless(event.target.checked)}
            />
            <span>{text('WebP 无损编码', 'Lossless WebP')}</span>
          </label>
          {!webpLossless && (
            <div className="dialog-row" style={{ gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 12 }}>{text('WebP 质量', 'WebP quality')}</span>
              <DesktopSlider
                aria-label={text('批量 WebP 质量', 'Batch WebP quality')}
                min={1}
                max={99}
                step={1}
                value={webpQuality}
                disabled={busy}
                style={{ flex: 1 }}
                onChange={next => setWebpQuality(Math.max(1, Math.min(99, Math.round(next) || 90)))}
              />
              <span style={{ fontSize: 12, minWidth: 34, textAlign: 'right' }}>{webpQuality}%</span>
            </div>
          )}
        </div>
      )}
    </>
  )
  const renderEncodingRow = () => (
    <>
      <div className="dialog-row"><div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 12 }}><span>{text('输出编码', 'Output encoding')}</span><AppSelect<'srgb' | 'display-p3' | ''> ariaLabel={text('全部资产输出编码', 'All assets output encoding')} value={encodingForRun} disabled={busy} minMenuWidth={110}
        options={[
          ...(needsChoice.size > 0 ? [{ value: '' as const, label: text('请选择', 'Choose') }] : []),
          { value: 'srgb' as const, label: 'sRGB' },
          { value: 'display-p3' as const, label: 'Display P3' },
        ]}
        onChange={next => setEncoding(next)} /></div></div>
      {waitingForEncoding && <p className="dialog-status-note">{text('有图层含广色域、HDR 或负值分量。请先选择与顶部导出相同的输出编码。', 'Some layers contain wide-gamut, HDR, or negative channels. Choose the same output encoding as the top export first.')}</p>}
    </>
  )
  const renderRunResults = () => (
    <>
      {!!currentRun?.items.length && <ul className="all-assets-results dialog-card" style={{ maxHeight: 160, overflow: 'auto' }}>
        {currentRun.items.map(item => {
          const itemBytes = item.bytes
          return <li key={item.task.id} data-status={item.status} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span>{item.task.path} · {statusLabel(item.status, english)}{item.message ? ` · ${present(item.message)}` : ''}</span>
            {item.status === 'delivered' && (hasNativeSave && itemBytes
              ? <button type="button" className="dialog-btn" disabled={saving || busy} onClick={() => void saveSingleItem(item.task, itemBytes)}>{text('保存…', 'Save…')} {item.task.path}</button>
              : links.files.get(item.task.id) && <a href={links.files.get(item.task.id)} download={item.task.path.split('/').at(-1)}>{text('下载', 'Download')} {item.task.path}</a>)}
          </li>
        })}
      </ul>}
    </>
  )
  if (compactFigma) {
    const statusMessage = progress || (currentRun ? allAssetsStatusText(currentRun, english) : '')
    return (
      <div className="all-assets-export figma-export-compact" role="group" aria-label={selectionOnly ? text('选区导出预设', 'Selection export presets') : text('全部资产', 'All assets')}>
        <div className="figma-export-compact-bar">
          <label className="figma-export-select-all">
            <input
              ref={selectAllInput}
              type="checkbox"
              aria-label={text('全选导出预设', 'Select all export presets')}
              checked={allExecutableChecked}
              disabled={busy || executableTasks.length === 0}
              onChange={event => toggleIds(plan.tasks, event.target.checked)}
            />
            <span>{text(`已选 ${checked.size} / ${plan.tasks.length}`, `${checked.size} of ${plan.tasks.length} selected`)}</span>
          </label>
          <button
            type="button"
            className="dialog-btn primary"
            data-testid="figma-export-primary-btn"
            disabled={busy || savingDir || !checked.size || waitingForEncoding}
            onClick={() => {
              if (desktop?.exportAssetsDirectory) void exportToFolder()
              else void execute(checked, null)
            }}
          >
            {busy || savingDir ? text('导出中…', 'Exporting…') : text('导出', 'Export')}
          </button>
        </div>
        {plan.tasks.length === 0 ? (
          <div className="figma-export-empty" data-testid="figma-export-empty-state">
            <p>{text('所选图层没有导出设置。', 'No selected layers have export settings.')}</p>
            <p>{text('点击右侧属性面板「导出」区的 + 添加一项。', 'Click + in the export section of the properties panel to add one.')}</p>
          </div>
        ) : (
          <>
            {waitingForEncoding && renderEncodingRow()}
            {renderPresetList()}
            {renderRunResults()}
            {(statusMessage || busy || revealToken || currentRun?.counts.delivered || retryIds.size > 0) && (
              <div className="figma-export-compact-status">
                {statusMessage && <p className="dialog-status-note" role="status" aria-live="polite">{statusMessage}</p>}
                <div className="figma-export-compact-delivery">
                  {revealToken && <button type="button" className="dialog-btn" onClick={() => void revealSavedExport(revealToken)}>{text('在文件夹中显示', 'Reveal in folder')}</button>}
                  {!!currentRun?.counts.delivered && (hasNativeFolder ? (
                    <button type="button" className="dialog-btn" disabled={savingFolder} onClick={() => void saveFolder()}>
                      {text(`保存到文件夹…（${currentRun.counts.delivered} 个文件）`, `Save to folder… (${currentRun.counts.delivered} files)`)}
                    </button>
                  ) : desktop?.exportAssetFolder && (
                    <button type="button" className="dialog-btn" disabled={saving} onClick={() => void saveNativeAssets('folder')}>
                      {text('保存到文件夹…', 'Save to folder…')}
                    </button>
                  ))}
                  {!!currentRun?.counts.delivered && ((desktop?.exportProductFile || hasNativeSave)
                    ? <button type="button" className="dialog-btn" disabled={saving} onClick={() => void saveNativeAssets('zip')}>{text(`保存 ZIP（${currentRun.counts.delivered} 个文件和清单）`, `Save ZIP (${currentRun.counts.delivered} files and manifest)`)}</button>
                    : links.zip && <a className="dialog-btn" style={{ textDecoration: 'none' }} href={links.zip} download={`${filenameBase(snap.doc.name)}-assets.zip`}>{text(`下载 ZIP（${currentRun.counts.delivered} 个文件和清单）`, `Download ZIP (${currentRun.counts.delivered} files and manifest)`)}</a>)}
                  {!!retryIds.size && !busy && <button type="button" className="dialog-btn" onClick={() => void execute(retryIds, currentRun)}>{text('重试失败和已取消项', 'Retry failed and cancelled')}</button>}
                  {busy && <button type="button" className="dialog-btn" onClick={() => { request.current?.abort(); setProgress(text('已取消导出', 'Export cancelled')) }}>{text('取消导出', 'Cancel export')}</button>}
                </div>
              </div>
            )}
            <details className="dialog-details figma-export-options-details" data-testid="figma-export-advanced-options">
              <summary>{text('筛选与导出选项', 'Filters & options')}</summary>
              <div className="dialog-details-body">
                {!selectionOnly && (
                  <div className="dialog-row" style={{ gap: 12, justifyContent: 'flex-start' }}>
                    <label className="sketch-check-row"><input type="radio" name="all-assets-scope" checked={scope === 'page'} disabled={busy} onChange={() => { setScope('page'); setRun(null) }} />{text('当前页面', 'Current page')}</label>
                    <label className="sketch-check-row"><input type="radio" name="all-assets-scope" checked={scope === 'document'} disabled={busy} onChange={() => { setScope('document'); setRun(null) }} />{text('整个文档', 'Entire document')}</label>
                  </div>
                )}
                <div className="all-assets-filters">
                  <label className="dialog-field"><span>{text('图层', 'Layer')}</span><input placeholder={text('搜索图层或后缀…', 'Search layer or suffix…')} aria-label={selectionOnly ? text('搜索选区资产', 'Search selected assets') : text('搜索全部资产', 'Search all assets')} value={query} disabled={busy} onChange={event => setQuery(event.target.value)} /></label>
                  <div className="dialog-field"><span>{text('格式', 'Format')}</span><AppSelect ariaLabel={text('按格式筛选资产', 'Filter assets by format')} value={effectiveFormat} disabled={busy} minMenuWidth={150} options={[
                    { value: 'all', label: text('全部格式', 'All formats') },
                    ...formats.map(format => ({ value: format, label: formatLabel(format, english, figmaMode) })),
                  ]} onChange={value => setFormatFilter(value)} /></div>
                  <div className="dialog-field"><span>{text('倍率', 'Scale')}</span><AppSelect ariaLabel={text('按倍率筛选资产', 'Filter assets by scale')} value={effectiveScale} disabled={busy} minMenuWidth={120} options={[
                    { value: 'all', label: text('全部倍率', 'All scales') },
                    ...scaleOptions,
                  ]} onChange={value => setScaleFilter(value)} /></div>
                </div>
                <div className="dialog-row" style={{ gap: 6, justifyContent: 'flex-start' }}>
                  <button type="button" className="dialog-btn" disabled={busy || !visible.some(task => task.executable)} onClick={() => toggleIds(visible, true)}>{text('勾选所列', 'Select listed')}</button>
                  <button type="button" className="dialog-btn" disabled={busy || !visible.some(task => checked.has(task.id))} onClick={() => toggleIds(visible, false)}>{text('取消所列', 'Clear listed')}</button>
                </div>
                {renderFormatQualityControls()}
                {!waitingForEncoding && renderEncodingRow()}
                {onOpenFullExport && (
                  <div className="dialog-row" style={{ justifyContent: 'flex-end' }}>
                    <button type="button" className="dialog-btn" disabled={busy} onClick={onOpenFullExport}>
                      {text('常规导出图像选项…', 'Full export options…')}
                    </button>
                  </div>
                )}
              </div>
            </details>
          </>
        )}
      </div>
    )
  }
  return <div className="all-assets-export" role="group" aria-label={selectionOnly ? text('选区导出预设', 'Selection export presets') : text('全部资产', 'All assets')}>
    {!selectionOnly && <fieldset className="dialog-card" style={{ padding: 6 }} disabled={busy}>
      <legend className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{text('范围', 'Scope')}</legend>
      <div className="dialog-segmented">
        <label><input type="radio" name="all-assets-scope" checked={scope === 'page'} onChange={() => { setScope('page'); setRun(null) }} />{text('当前页面', 'Current page')}</label>
        <label><input type="radio" name="all-assets-scope" checked={scope === 'document'} onChange={() => { setScope('document'); setRun(null) }} />{text('整个文档', 'Entire document')}</label>
      </div>
    </fieldset>}
    <div className="all-assets-filters">
      <label className="dialog-field"><span>{text('图层', 'Layer')}</span><input placeholder={text('搜索图层或后缀…', 'Search layer or suffix…')} aria-label={selectionOnly ? text('搜索选区资产', 'Search selected assets') : text('搜索全部资产', 'Search all assets')} value={query} disabled={busy} onChange={event => setQuery(event.target.value)} /></label>
      <div className="dialog-field"><span>{text('格式', 'Format')}</span><AppSelect ariaLabel={text('按格式筛选资产', 'Filter assets by format')} value={effectiveFormat} disabled={busy} minMenuWidth={150} options={[
        { value: 'all', label: text('全部格式', 'All formats') },
        ...formats.map(format => ({ value: format, label: formatLabel(format, english, figmaMode) })),
      ]} onChange={value => setFormatFilter(value)} /></div>
      <div className="dialog-field"><span>{text('倍率', 'Scale')}</span><AppSelect ariaLabel={text('按倍率筛选资产', 'Filter assets by scale')} value={effectiveScale} disabled={busy} minMenuWidth={120} options={[
        { value: 'all', label: text('全部倍率', 'All scales') },
        ...scaleOptions,
      ]} onChange={value => setScaleFilter(value)} /></div>
    </div>
    <div className="dialog-row feature-row" style={{ margin: 0 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="dialog-btn" disabled={busy || !visible.some(task => task.executable)} onClick={() => toggleIds(visible, true)}>{text('勾选所列', 'Select listed')}</button>
        <button type="button" className="dialog-btn" disabled={busy || !visible.some(task => checked.has(task.id))} onClick={() => toggleIds(visible, false)}>{text('取消所列', 'Clear listed')}</button>
      </div>
      <span className="dialog-badge">{text(`已选 ${checked.size} / ${plan.tasks.length} 项预设`, `${checked.size} of ${plan.tasks.length} presets selected`)}</span>
    </div>
    {plan.tasks.length === 0 && <div className="library-empty"><p>{selectionOnly ? text('选区暂无导出预设。', 'The selection has no export presets.') :
      text('这个范围里还没有图层预设。可改为整个文档，或在右侧导出里为图层添加预设。', 'This scope has no layer presets. Switch to the whole document, or add presets in the inspector.')}</p></div>}
    {plan.tasks.length > 0 && renderPresetList()}
    {renderFormatQualityControls()}
    {renderEncodingRow()}
    {renderRunResults()}
    <div className="dialog-row feature-row all-assets-actions">
      <p className="dialog-status-note" role="status" aria-live="polite" style={{ flex: 1 }}>{progress || (currentRun ? allAssetsStatusText(currentRun, english) : '')}</p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {revealToken && <button type="button" className="dialog-btn" onClick={() => void revealSavedExport(revealToken)}>{text('在文件夹中显示', 'Reveal in folder')}</button>}
        {!!currentRun?.counts.delivered && (hasNativeFolder ? (
          <button type="button" className="dialog-btn" disabled={savingFolder} onClick={() => void saveFolder()}>
            {text(`保存到文件夹…（${currentRun.counts.delivered} 个文件）`, `Save to folder… (${currentRun.counts.delivered} files)`)}
          </button>
        ) : desktop?.exportAssetFolder && (
          <button type="button" className="dialog-btn" disabled={saving} onClick={() => void saveNativeAssets('folder')}>
            {text('保存到文件夹…', 'Save to folder…')}
          </button>
        ))}
        {!!currentRun?.counts.delivered && ((desktop?.exportProductFile || hasNativeSave)
          ? <button type="button" className="dialog-btn" disabled={saving} onClick={() => void saveNativeAssets('zip')}>{text(`保存 ZIP（${currentRun.counts.delivered} 个文件和清单）`, `Save ZIP (${currentRun.counts.delivered} files and manifest)`)}</button>
          : links.zip && <a className="dialog-btn" style={{ textDecoration: 'none' }} href={links.zip} download={`${filenameBase(snap.doc.name)}-assets.zip`}>{text(`下载 ZIP（${currentRun.counts.delivered} 个文件和清单）`, `Download ZIP (${currentRun.counts.delivered} files and manifest)`)}</a>)}
        {!!retryIds.size && !busy && <button type="button" className="dialog-btn" onClick={() => void execute(retryIds, currentRun)}>{text('重试失败和已取消项', 'Retry failed and cancelled')}</button>}
        {busy && <button type="button" className="dialog-btn" onClick={() => { request.current?.abort(); setProgress(text('已取消导出', 'Export cancelled')) }}>{text('取消导出', 'Cancel export')}</button>}
        {desktop?.exportAssetsDirectory && <button type="button" className="dialog-btn primary" disabled={busy || savingDir || !checked.size || waitingForEncoding} onClick={() => void exportToFolder()}>{savingDir ? text('正在导出到文件夹…', 'Exporting to folder…') : text('导出到文件夹…', 'Export to folder…')}</button>}
        <button type="button" className={desktop?.exportAssetsDirectory ? 'dialog-btn' : 'dialog-btn primary'} disabled={busy || savingDir || !checked.size || waitingForEncoding} onClick={() => void execute(checked, null)}>{busy ? text('导出中…', 'Exporting…') : text('导出所选预设', 'Export selected presets')}</button>
      </div>
    </div>
  </div>
}

function filenameBase(name: string): string {
  if (!name || /^[. ]*$/.test(name)) return 'assets'
  return truncateExportStem(filename(name), 69)
}
