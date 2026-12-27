import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useEditorPanelSlice } from './editor-selectors'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { useRenderMemoryTier } from './page-memory-preference'
import { requestSettingsSection } from './settings-section'
import { desktopBridge } from './desktop'
import { primaryBackdropPress, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { RASTER_REF } from './raster-assets'
import { notifyMemoryReclaim } from './kernel/memory-reclaim-bus'
import type { DesignDocument } from './model'
import type { RenderMemoryTier } from './kernel/page-memory-policy'

export type DocumentMemoryLevel = 'normal' | 'elevated' | 'high'

export type DocumentMemorySummary = Readonly<{
  pageCount: number
  nodeCount: number
  componentCount: number
  imageAssetCount: number
  estimatedDocumentBytes: number
  estimatedImageBytes: number
  budgetBytes: number
  usagePercent: number
  level: DocumentMemoryLevel
  tier: RenderMemoryTier
}>

const TIER_BUDGET_BYTES: Record<RenderMemoryTier, number> = {
  conservative: 128 * 1024 * 1024,
  balanced: 256 * 1024 * 1024,
  expanded: 512 * 1024 * 1024,
}

const COPY: Record<InterfaceLocale, {
  title: string
  subtitle: string
  close: string
  usageHeading: string
  pages: string
  layers: string
  components: string
  images: string
  docEstimate: string
  imagePayload: string
  cacheTier: string
  tiers: Record<RenderMemoryTier, string>
  levels: Record<DocumentMemoryLevel, string>
  levelAdvice: Record<DocumentMemoryLevel, string>
  reclaim: string
  reclaimed: string
  reclaimFailed: string
  openCacheSettings: string
  privacyNote: string
}> = {
  en: {
    title: 'Memory usage',
    subtitle: 'Local document footprint and offline memory budget diagnostics.',
    close: 'Close memory usage',
    usageHeading: 'Estimated local document memory',
    pages: 'Pages',
    layers: 'Layers',
    components: 'Components',
    images: 'Embedded images',
    docEstimate: 'Document structure',
    imagePayload: 'Raster asset payload',
    cacheTier: 'Render cache tier',
    tiers: { conservative: 'Conservative (128 MiB)', balanced: 'Balanced (256 MiB)', expanded: 'Expanded (512 MiB)' },
    levels: { normal: 'Normal', elevated: 'Elevated', high: 'High' },
    levelAdvice: {
      normal: 'Document memory is comfortably within the local offline budget.',
      elevated: 'Memory usage is rising. Consider trimming unused raster assets or reclaiming cached surfaces.',
      high: 'Approaching the local memory budget. Reclaim cached memory or split large pages to keep editing smooth.',
    },
    reclaim: 'Reclaim cached memory',
    reclaimed: 'Cached render surfaces reclaimed.',
    reclaimFailed: 'Memory reclaim is unavailable in this session.',
    openCacheSettings: 'Cache settings…',
    privacyNote: 'Purely local aggregate counts and byte estimates. No layer names, IDs, paths, or document contents are collected or transmitted.',
  },
  'zh-CN': {
    title: '内存占用',
    subtitle: '本机文档内存估算与离线缓存预算诊断。',
    close: '关闭内存占用面板',
    usageHeading: '当前文档估算内存',
    pages: '页面数量',
    layers: '图层总数',
    components: '组件数量',
    images: '内嵌图像资源',
    docEstimate: '文档结构估算',
    imagePayload: '位图资源体积',
    cacheTier: '渲染缓存档位',
    tiers: { conservative: '保守（128 MiB）', balanced: '均衡（256 MiB）', expanded: '扩展（512 MiB）' },
    levels: { normal: '正常', elevated: '偏高', high: '告警' },
    levelAdvice: {
      normal: '当前文档内存占用处于本机离线安全范围内。',
      elevated: '内存占用偏高，建议清理未使用的位图资源或手动回收缓存。',
      high: '即将接近本机内存预算上限，建议立即回收缓存或拆分大型页面以保持流畅。',
    },
    reclaim: '回收缓存内存',
    reclaimed: '已请求回收缓存的渲染内存。',
    reclaimFailed: '当前会话暂不支持主动回收内存。',
    openCacheSettings: '缓存设置…',
    privacyNote: '仅在本机离线计算汇总数量与字节估算，绝不记录或上传任何图层名称、ID、路径或文档内容。',
  },
}

/** Content-free aggregate memory estimate for the currently open document. */
export function computeDocumentMemorySummary(doc: DesignDocument, tier: RenderMemoryTier): DocumentMemorySummary {
  const nodes = Object.values(doc.nodes)
  const pageCount = doc.pages.length
  const nodeCount = nodes.length
  let componentCount = 0
  let totalPoints = 0
  let totalFills = 0
  let totalTextChars = 0
  const uniqueImages = new Set<string>()
  let estimatedImageBytes = 0
  // Count the encoded payload once, regardless of the number or kind
  // of paint references. Never decode, fetch, or duplicate a large URL.
  const countImage = (image: unknown) => {
    if (typeof image !== 'string' || !image || image.startsWith(RASTER_REF) || uniqueImages.has(image)) return
    uniqueImages.add(image)
    const comma = image.startsWith('data:') ? image.indexOf(',') : -1
    if (comma >= 7 && image.startsWith(';base64', comma - 7)) {
      const pad = image.endsWith('==') ? 2 : image.endsWith('=') ? 1 : 0
      estimatedImageBytes += Math.max(0, Math.floor((image.length - comma - 1) * 3 / 4) - pad)
    } else estimatedImageBytes += image.length * 2
  }
  const scanPaints = (fills: unknown, strokes: unknown) => {
    if (Array.isArray(fills)) for (const fill of fills) countImage(fill?.image)
    if (Array.isArray(strokes)) for (const stroke of strokes) countImage(stroke?.paint?.image)
  }
  for (const data of Object.values(doc.designSystem?.rasterAssets ?? {})) countImage(data)
  for (const style of Object.values(doc.designSystem?.styles ?? {})) {
    if (style.kind === 'paint') scanPaints(style.value, style.strokes)
  }
  for (const item of nodes) {
    if (item.component || item.componentSet) componentCount++
    if (item.network) totalPoints += item.network.vertices.length + item.network.edges.length
    totalFills += (item.fills?.length ?? 0) + (item.strokes?.length ?? 0) + (item.effects?.length ?? 0)
    if (item.text) totalTextChars += item.text.length
    scanPaints(item.fills, item.strokes)
    if (item.instance) for (const patch of Object.values(item.instance.overrides)) {
      scanPaints(patch.fills, patch.strokes)
    }
  }
  const imageAssetCount = uniqueImages.size
  let estimatedFontBytes = 0
  for (const font of Object.values(doc.fonts ?? {})) {
    if (typeof font?.data === 'string') estimatedFontBytes += Math.floor((font.data.length * 3) / 4)
  }
  const estimatedDocumentBytes = nodeCount * 1024 + totalPoints * 48 + totalFills * 128 + totalTextChars * 2 + estimatedImageBytes + estimatedFontBytes
  const budgetBytes = TIER_BUDGET_BYTES[tier] ?? TIER_BUDGET_BYTES.balanced
  const rawPct = budgetBytes > 0 ? (estimatedDocumentBytes / budgetBytes) * 100 : 0
  const usagePercent = Math.min(100, Math.round(rawPct * 10) / 10)
  const level: DocumentMemoryLevel = usagePercent >= 85 ? 'high' : usagePercent >= 60 ? 'elevated' : 'normal'
  return Object.freeze({
    pageCount,
    nodeCount,
    componentCount,
    imageAssetCount,
    estimatedDocumentBytes,
    estimatedImageBytes,
    budgetBytes,
    usagePercent,
    level,
    tier,
  })
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export function MemoryUsageDialog({
  editor,
  onClose,
  onOpenSettings,
}: {
  editor: Editor
  onClose: () => void
  onOpenSettings?: () => void
}) {
  const { locale } = useInterfacePreferences()
  const copy = COPY[locale]
  const tier = useRenderMemoryTier()
  const doc = useEditorPanelSlice(editor, panel => panel.doc)
  const summary = useMemo(() => computeDocumentMemorySummary(doc, tier), [doc, tier])
  const [status, setStatus] = useState('')
  const closeRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  const backdrop = useRef<HTMLDivElement>(null)
  const [reclaiming, setReclaiming] = useState(false)
  const inFlight = useRef<symbol | null>(null)
  useModalOwnership(backdrop, closeRef)
  useEffect(() => () => { inFlight.current = null }, [])
  const handleReclaim = async () => {
    if (inFlight.current) return
    const request = Symbol()
    inFlight.current = request
    setReclaiming(true)
    setStatus('')
    try {
      notifyMemoryReclaim()
      const result = await desktopBridge()?.reclaimMemory?.()
      const succeeded = result === undefined || result?.status === 'ok'
      if (inFlight.current === request) setStatus(succeeded ? copy.reclaimed : copy.reclaimFailed)
    } catch {
      if (inFlight.current === request) setStatus(copy.reclaimFailed)
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null
        setReclaiming(false)
      }
    }
  }

  return createPortal(
    <div
      ref={backdrop}
      onKeyDown={event => {
        if (!event.defaultPrevented && !event.currentTarget.closest('[inert]') &&
            event.currentTarget.contains(event.target as Node)) modalKeyDown(event, onClose)
      }}
      className="settings-backdrop"
      data-testid="memory-usage-backdrop"
      onPointerDown={event => primaryBackdropPress(event, onClose)}
    >
      <section
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="memory-usage-dialog"
        data-memory-level={summary.level}
        style={{ maxWidth: 460 }}
      >
        <header className="settings-header">
          <div>
            <h2 id={titleId}>{copy.title}</h2>
            <p>{copy.subtitle}</p>
          </div>
          <button ref={closeRef} type="button" aria-label={copy.close} onClick={onClose}>×</button>
        </header>
        <div className="settings-content" style={{ padding: 16 }}>
          <div className="settings-card">
            <div className="dialog-row">
              <h3>{copy.usageHeading}</h3>
              <span className="dialog-badge" data-testid="memory-usage-level">{copy.levels[summary.level]} · {summary.usagePercent}%</span>
            </div>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(summary.usagePercent)}
              style={{ height: 8, borderRadius: 4, background: 'var(--workspace-border)', overflow: 'hidden', marginBlock: 8 }}
            >
              <div style={{
                width: `${Math.max(2, summary.usagePercent)}%`,
                height: '100%',
                background: summary.level === 'high' ? '#dc2626' : summary.level === 'elevated' ? '#d97706' : 'var(--workspace-accent)',
              }} />
            </div>
            <p className="settings-help">{copy.levelAdvice[summary.level]}</p>
            <dl style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '6px 16px', margin: '12px 0 0', fontSize: 12 }}>
              <dt>{copy.docEstimate}</dt><dd data-testid="memory-usage-bytes">{formatBytes(summary.estimatedDocumentBytes)} / {formatBytes(summary.budgetBytes)}</dd>
              <dt>{copy.imagePayload}</dt><dd>{formatBytes(summary.estimatedImageBytes)}</dd>
              <dt>{copy.pages}</dt><dd data-testid="memory-usage-pages">{summary.pageCount}</dd>
              <dt>{copy.layers}</dt><dd data-testid="memory-usage-layers">{summary.nodeCount}</dd>
              <dt>{copy.components}</dt><dd>{summary.componentCount}</dd>
              <dt>{copy.images}</dt><dd>{summary.imageAssetCount}</dd>
              <dt>{copy.cacheTier}</dt><dd>{copy.tiers[summary.tier]}</dd>
            </dl>
          </div>
          {status && <p role="status" className="settings-help" data-testid="memory-usage-status">{status}</p>}
          <p className="settings-help">{copy.privacyNote}</p>
        </div>
        <footer className="settings-footer">
          <div className="settings-actions">
            <button type="button" className="secondary" data-testid="memory-usage-reclaim" disabled={reclaiming} onClick={handleReclaim}>
              {copy.reclaim}
            </button>
            <button
              type="button"
              className="secondary"
              data-testid="memory-usage-settings"
              onClick={() => {
                onClose()
                requestSettingsSection('canvas')
                onOpenSettings?.()
              }}
            >
              {copy.openCacheSettings}
            </button>
            <button type="button" className="primary" onClick={onClose}>{copy.close}</button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  )
}
