import { recordLocalError } from '../local-diagnostics'
/**
 * Unified local-first storage facade for Design Memory, Design Knowledge Base,
 * Gateway Routing/Privacy Config, and Local Usage Ledger.
 *
 * - In Electron Desktop, delegates directly to the sandboxed main-process hosts
 *   (`design-memory.json`, `design-knowledge.json`, `design-agent-config.json`,
 *   `design-agent-usage.json`) via `desktopBridge()`.
 * - In Web preview / unit tests without Electron IPC, transparently runs the
 *   exact same local logic on `localStorage` so every Nomi Settings section
 *   and chat tool works offline with zero cloud dependencies.
 */
import {
  desktopBridge,
  type DesktopBridge,
  type DesignKnowledgeDocView,
  type DesignKnowledgeHit,
  type DesignKnowledgeStats,
  type DesignMemoryCategory,
  type DesignMemoryItem,
  type DesignMemoryStats,
  type GatewayConfigView,
  type PrivacyAction,
  type PrivacyHit,
  type PrivacyTestResult,
  type UsageSummary,
} from '../desktop'
import { safeTextEnd, truncateText } from './text-bounds'

export const AI_STORE_CHANGED = 'futureox-design-ai-store-changed'

const MEMORY_KEY = 'futureox.design-memory.v1'
const KB_KEY = 'futureox.design-kb.v1'
const GATEWAY_KEY = 'futureox.design-agent.gateway.v1'
/** Web-only local secret values: never returned by getGatewayConfig, only counts are. */
const GATEWAY_SECRETS_KEY = 'futureox.design-agent.gateway-secrets.v1'
const USAGE_KEY = 'futureox.design-agent.usage.v1'
const QUOTA_KEY = 'futureox.design-agent.quotas.v1'

export interface ProviderQuotaLimit {
  providerId: string
  tokenLimit: number // 0 = unlimited
  usdLimit: number // 0 = unlimited
  windowLabel: string // e.g. 'every 5 hours' | 'daily' | 'monthly' (localized)
}

function normalizeQuotas(raw: unknown): Record<string, ProviderQuotaLimit> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, ProviderQuotaLimit> = {}
  for (const [providerId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!providerId || !value || typeof value !== 'object' || Array.isArray(value)) continue
    const row = value as Partial<ProviderQuotaLimit>
    const tokenLimit = Number(row.tokenLimit)
    const usdLimit = Number(row.usdLimit)
    if (!Number.isFinite(tokenLimit) || tokenLimit < 0 || !Number.isFinite(usdLimit) || usdLimit < 0) continue
    out[providerId] = {
      providerId,
      tokenLimit,
      usdLimit,
      windowLabel: typeof row.windowLabel === 'string' ? row.windowLabel : '每月',
    }
  }
  return out
}

export function getProviderQuotas(): Record<string, ProviderQuotaLimit> {
  return readLocal<Record<string, ProviderQuotaLimit>>(QUOTA_KEY, {})
}

/** Desktop's Rust design-agent-config.json is the source of truth for quota
 * enforcement; mirror its quotas into the local cache when available so UI,
 * preflight checks, and the Rust loop never diverge. */
export async function loadProviderQuotas(desktop?: DesktopBridge | null): Promise<Record<string, ProviderQuotaLimit>> {
  const bridge = desktop ?? (typeof desktopBridge === 'function' ? desktopBridge() : null)
  if (bridge?.designAgent?.getConfig) {
    const res = await bridge.designAgent.getConfig().catch(() => null)
    if (res?.status === 'ok' && res.config) {
      const remote = normalizeQuotas((res.config as { quotas?: unknown }).quotas)
      if (remote !== null) {
        writeLocal(QUOTA_KEY, remote)
        return remote
      }
    }
  }
  return getProviderQuotas()
}

export async function setProviderQuota(
  limit: ProviderQuotaLimit,
  desktop?: DesktopBridge | null,
): Promise<Record<string, ProviderQuotaLimit>> {
  const bridge = desktop ?? (typeof desktopBridge === 'function' ? desktopBridge() : null)
  const all = { ...(await loadProviderQuotas(bridge)), [limit.providerId]: limit }
  const setConfig = bridge?.designAgent?.setConfig
  if (typeof setConfig === 'function') {
    // Persist to the Rust host's design-agent-config.json BEFORE reporting
    // success/failure; never fire-and-forget a policy mutation.
    const res = await setConfig.call(bridge!.designAgent, { quotas: all })
    if (res.status !== 'ok') {
      const message = res.status === 'error' ? res.message : '配额保存失败'
      recordLocalError('desktop', new Error(message))
      throw Object.assign(new Error(message || '配额保存失败'), { code: 'QUOTA_SAVE_FAILED' })
    }
    const remote = normalizeQuotas((res.config as { quotas?: unknown } | undefined)?.quotas)
    if (remote) {
      writeLocal(QUOTA_KEY, remote)
      notifyChange()
      return remote
    }
  }
  writeLocal(QUOTA_KEY, all)
  notifyChange()
  return all
}

export type ProviderQuotaEvaluation = ProviderQuotaLimit & {
  exceeded: boolean
  reason: 'token' | 'usd' | null
  usedTokens: number
  usedUsd: number
}

/** Evaluate one provider's configured monthly/all-time budget against the local ledger. */
export function evaluateProviderQuota(
  providerId: string,
  summary: UsageSummary,
  quotas: Record<string, ProviderQuotaLimit> = getProviderQuotas(),
): ProviderQuotaEvaluation | null {
  const quota = Object.hasOwn(quotas, providerId) ? quotas[providerId] : undefined
  if (!quota) return null
  const tokenLimit = Number.isFinite(quota.tokenLimit) && quota.tokenLimit > 0 ? quota.tokenLimit : 0
  const usdLimit = Number.isFinite(quota.usdLimit) && quota.usdLimit > 0 ? quota.usdLimit : 0
  if (tokenLimit === 0 && usdLimit === 0) return null
  const bucket = summary.byProvider.find(item => item.key === providerId)
  const usedTokens = Math.max(0, Number(bucket?.totalTokens ?? 0))
  const usedUsd = Math.max(0, Number(bucket?.estimatedCostUsd ?? 0))
  const tokenExceeded = tokenLimit > 0 && usedTokens >= tokenLimit
  const usdExceeded = usdLimit > 0 && usedUsd >= usdLimit
  return {
    ...quota,
    tokenLimit,
    usdLimit,
    usedTokens,
    usedUsd,
    exceeded: tokenExceeded || usdExceeded,
    reason: tokenExceeded ? 'token' : usdExceeded ? 'usd' : null,
  }
}

export function providerQuotaMessage(status: ProviderQuotaEvaluation, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  if (locale === 'en') {
    const detail = status.reason === 'usd'
      ? `$${status.usedUsd.toFixed(2)} / $${status.usdLimit.toFixed(2)} budget reached`
      : `${status.usedTokens} / ${status.tokenLimit} tokens limit reached`
    return `Provider quota exceeded for ${status.providerId}: ${detail}. Raise or clear the limit in Settings → Design assistant.`
  }
  const detail = status.reason === 'usd'
    ? `已使用 $${status.usedUsd.toFixed(2)} / $${status.usdLimit.toFixed(2)} 预算`
    : `已使用 ${status.usedTokens} / ${status.tokenLimit} 词元`
  return `供应商「${status.providerId}」配额已超额：${detail}。请在“设置 → 设计助手”中调整或清除额度上限。`
}

export async function checkProviderQuota(
  providerId: string | undefined | null,
  desktop?: DesktopBridge | null,
): Promise<ProviderQuotaEvaluation | null> {
  if (!providerId) return null
  const quotas = await loadProviderQuotas(desktop)
  if (!Object.hasOwn(quotas, providerId)) return null
  const summary = await getUsageSummary(desktop)
  const status = evaluateProviderQuota(providerId, summary, quotas)
  return status?.exceeded ? status : null
}

const SECRET_LEAK_RE = /(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/

/** A desktop host that answered is authoritative: a corrupt or denied store
 * must fail closed instead of masquerading as a healthy empty localStorage. */
const hostFailure = (res: unknown, fallback: string) => {
  const message = res && typeof res === 'object' && typeof (res as { message?: unknown }).message === 'string'
    ? (res as { message: string }).message : ''
  return Object.assign(new Error(message || fallback), { code: 'HOST_STORE_ERROR' })
}

function notifyChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AI_STORE_CHANGED))
  }
}

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(key) : null
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem(key, JSON.stringify(value))
    }
  } catch {}
}

// Search-only parsed-value cache keyed by the exact stored JSON string. Writes
// (or another tab) change that string, so stale values are never reused and
// the cache retains at most one parsed snapshot per key.
const localSearchValueCache = new Map<string, { raw: string; value: unknown }>()
function readLocalForSearch<T>(key: string, fallback: T): T {
  let raw: string | null = null
  try {
    raw = typeof window !== 'undefined' ? window.localStorage?.getItem(key) ?? null : null
  } catch {
    return fallback
  }
  if (raw === null) return fallback
  const cached = localSearchValueCache.get(key)
  if (cached && cached.raw === raw) return cached.value as T
  try {
    const value = JSON.parse(raw) as T
    localSearchValueCache.set(key, { raw, value })
    return value
  } catch {
    return fallback
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function tokenizeCjk(text: string): string[] {
  const lower = String(text || '').toLowerCase()
  const latin = lower.match(/[a-z0-9_#.-]{2,}/g) || []
  const cjk = lower.match(/[\u4e00-\u9fff]/g) || []
  const out = [...latin]
  for (let i = 0; i + 1 < cjk.length; i += 1) out.push(cjk[i] + cjk[i + 1])
  if (cjk.length === 1) out.push(cjk[0])
  return out
}

type MemorySearchAnalysis = { category: string; content: string; tokens: Set<string>; contentLower: string }
const memorySearchAnalysisCache = new WeakMap<DesignMemoryItem, MemorySearchAnalysis>()
function memorySearchAnalysis(item: DesignMemoryItem): MemorySearchAnalysis {
  const cached = memorySearchAnalysisCache.get(item)
  if (cached && cached.category === item.category && cached.content === item.content) return cached
  const next: MemorySearchAnalysis = {
    category: item.category,
    content: item.content,
    tokens: new Set(tokenizeCjk(`${item.category} ${item.content}`)),
    contentLower: item.content.toLowerCase(),
  }
  memorySearchAnalysisCache.set(item, next)
  return next
}

// ============================================================================
// 1. Local Design Memory Store
// ============================================================================

interface LocalMemoryState {
  enabled: boolean
  items: DesignMemoryItem[]
}

function isStoredMemoryItem(value: unknown): value is DesignMemoryItem {
  return isPlainRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.content === 'string' &&
    typeof value.category === 'string'
}

function normalizeMemoryState(raw: unknown): LocalMemoryState {
  if (!isPlainRecord(raw)) return { enabled: true, items: [] }
  return {
    enabled: raw.enabled !== false,
    items: Array.isArray(raw.items) ? raw.items.filter(isStoredMemoryItem) : [],
  }
}

function readMemoryState(): LocalMemoryState {
  return normalizeMemoryState(readLocal<unknown>(MEMORY_KEY, { enabled: true, items: [] }))
}

function readMemoryStateForSearch(): LocalMemoryState {
  return normalizeMemoryState(readLocalForSearch<unknown>(MEMORY_KEY, { enabled: true, items: [] }))
}

function memoryStats(items: DesignMemoryItem[]): DesignMemoryStats {
  return {
    total: items.length,
    enabledCount: items.filter(i => i.enabled !== false).length,
    pinnedCount: items.filter(i => i.pinned).length,
    categories: new Set(items.map(i => i.category)).size,
  }
}

export async function listDesignMemories(desktop?: DesktopBridge | null): Promise<{
  enabled: boolean
  items: DesignMemoryItem[]
  stats: DesignMemoryStats
}> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.list()
    if (res.status === 'ok') return { enabled: res.enabled, items: res.items, stats: res.stats }
    throw hostFailure(res, '设计记忆读取失败')
  }
  const state = readMemoryState()
  return { enabled: state.enabled, items: state.items, stats: memoryStats(state.items) }
}

export async function setDesignMemoryEnabled(enabled: boolean, desktop?: DesktopBridge | null): Promise<boolean> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.setEnabled({ enabled })
    if (res.status === 'ok') {
      notifyChange()
      return res.enabled
    }
    throw hostFailure(res, '设计记忆开关保存失败')
  }
  const state = readMemoryState()
  state.enabled = enabled
  writeLocal(MEMORY_KEY, state)
  notifyChange()
  return enabled
}

export async function addDesignMemory(
  input: { content: string; category?: DesignMemoryCategory; pinned?: boolean; source?: 'user' | 'agent' },
  desktop?: DesktopBridge | null,
): Promise<{ ok: true; item: DesignMemoryItem; deduplicated?: boolean } | { ok: false; error: string }> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.add(input)
    if (res.status === 'ok') {
      notifyChange()
      return { ok: true, item: res.item, deduplicated: res.deduplicated }
    }
    return { ok: false, error: res.status === 'error' ? res.message : '已取消' }
  }
  const content = String(input.content || '').trim()
  if (!content || content.length > 800) return { ok: false, error: '记忆内容需为 1–800 个字符' }
  if (SECRET_LEAK_RE.test(content)) return { ok: false, error: '检测到疑似 API 密钥或私钥，已拒绝写入长期记忆' }
  const state = readMemoryState()
  const dup = state.items.find(i => i.content === content)
  if (dup) return { ok: true, item: dup, deduplicated: true }
  const item: DesignMemoryItem = {
    id: `mem-${crypto.randomUUID()}`,
    content,
    category: input.category || 'preference',
    pinned: Boolean(input.pinned),
    enabled: true,
    source: input.source === 'agent' ? 'agent' : 'user',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  state.items = [item, ...state.items].slice(0, 300)
  writeLocal(MEMORY_KEY, state)
  notifyChange()
  return { ok: true, item }
}

export async function updateDesignMemory(
  input: { id: string; content?: string; category?: DesignMemoryCategory; pinned?: boolean; enabled?: boolean },
  desktop?: DesktopBridge | null,
): Promise<{ ok: true; item: DesignMemoryItem } | { ok: false; error: string }> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.update(input)
    if (res.status === 'ok') {
      notifyChange()
      return { ok: true, item: res.item }
    }
    return { ok: false, error: res.status === 'error' ? res.message : '更新失败' }
  }
  const state = readMemoryState()
  const item = state.items.find(i => i.id === input.id)
  if (!item) return { ok: false, error: '未找到该记忆条目' }
  if (input.content !== undefined) {
    const content = input.content.trim()
    if (!content || content.length > 800) return { ok: false, error: '记忆内容需为 1–800 个字符' }
    if (SECRET_LEAK_RE.test(content)) return { ok: false, error: '检测到疑似密钥，已拒绝保存' }
    item.content = content
  }
  if (input.category !== undefined) item.category = input.category
  if (input.pinned !== undefined) item.pinned = input.pinned
  if (input.enabled !== undefined) item.enabled = input.enabled
  item.updatedAt = Date.now()
  writeLocal(MEMORY_KEY, state)
  notifyChange()
  return { ok: true, item }
}

export async function removeDesignMemory(id: string, desktop?: DesktopBridge | null): Promise<void> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.remove({ id })
    if (res.status !== 'ok') throw hostFailure(res, '设计记忆删除失败')
    notifyChange()
    return
  }
  const state = readMemoryState()
  state.items = state.items.filter(i => i.id !== id)
  writeLocal(MEMORY_KEY, state)
  notifyChange()
}

export async function clearDesignMemories(desktop?: DesktopBridge | null): Promise<void> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.clear()
    if (res.status !== 'ok') throw hostFailure(res, '设计记忆清空失败')
    notifyChange()
    return
  }
  const state = readMemoryState()
  state.items = []
  writeLocal(MEMORY_KEY, state)
  notifyChange()
}

export async function searchDesignMemories(
  query = '',
  limit = 8,
  desktop?: DesktopBridge | null,
): Promise<DesignMemoryItem[]> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.search({ query, limit })
    if (res.status === 'ok') return res.hits
    throw hostFailure(res, '设计记忆检索失败')
  }
  const state = readMemoryStateForSearch()
  if (state.enabled === false) return []
  const maxHits = Number.isFinite(limit) ? Math.max(0, Math.min(300, Math.trunc(limit))) : 8
  if (maxHits === 0) return []
  const active = state.items.filter(i => i.enabled !== false)
  const clean = query.trim()
  if (!clean) {
    return [...active]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
      .slice(0, maxHits)
      .map(item => ({ ...item }))
  }
  const qSet = new Set(tokenizeCjk(clean))
  const qLower = clean.toLowerCase()
  return active
    .map(item => {
      const analysis = memorySearchAnalysis(item)
      let score = 0
      if (analysis.contentLower.includes(qLower)) score += 4
      for (const t of qSet) if (analysis.tokens.has(t)) score += 1
      if (score > 0 && item.pinned) score += 1.5
      return { item, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxHits)
    .map(x => ({ ...x.item }))
}

// 2. Local Design Knowledge Base Store (Offline Markdown Chunking + BM25)
// ============================================================================

interface StoredKbDoc {
  id: string
  title: string
  tags: string[]
  content: string
  chunks: Array<{ heading: string; text: string }>
  charCount: number
  enabled: boolean
  createdAt: number
  updatedAt: number
}

function isStoredKbChunk(value: unknown): value is { heading: string; text: string } {
  return isPlainRecord(value) && typeof value.heading === 'string' && typeof value.text === 'string'
}

function isStoredKbDoc(value: unknown): value is StoredKbDoc {
  if (!isPlainRecord(value)) return false
  if (typeof value.id !== 'string' || typeof value.title !== 'string' || typeof value.content !== 'string') return false
  if (value.tags !== undefined && (!Array.isArray(value.tags) || !value.tags.every(tag => typeof tag === 'string'))) return false
  if (value.chunks !== undefined && (!Array.isArray(value.chunks) || !value.chunks.every(isStoredKbChunk))) return false
  return true
}

function readKbDocs(raw: unknown): StoredKbDoc[] {
  return Array.isArray(raw) ? raw.filter(isStoredKbDoc) : []
}

type KbChunkAnalysis = { tf: Map<string, number>; len: number; textLower: string }
type KbDocAnalysis = {
  title: string
  chunksRef: Array<{ heading: string; text: string }>
  chunks: KbChunkAnalysis[]
  titleLower: string
  postings: Map<string, number[]> | null
  totalLen: number
}
const kbDocAnalysisCache = new WeakMap<StoredKbDoc, KbDocAnalysis>()
function ensureKbPostings(analysis: KbDocAnalysis): Map<string, number[]> {
  if (analysis.postings) return analysis.postings
  const postings = new Map<string, number[]>()
  for (let i = 0; i < analysis.chunks.length; i += 1) {
    for (const term of analysis.chunks[i].tf.keys()) {
      let list = postings.get(term)
      if (!list) { list = []; postings.set(term, list) }
      list.push(i)
    }
  }
  analysis.postings = postings
  return postings
}
function analyzeKbDoc(doc: StoredKbDoc): KbDocAnalysis {
  const cached = kbDocAnalysisCache.get(doc)
  if (cached && cached.title === doc.title && cached.chunksRef === doc.chunks) {
    ensureKbPostings(cached)
    return cached
  }
  const chunks = Array.isArray(doc.chunks) ? doc.chunks : []
  const analyzed: KbChunkAnalysis[] = new Array(chunks.length)
  let totalLen = 0
  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i]
    const tags = Array.isArray(doc.tags) ? doc.tags : []
    const terms = tokenizeCjk(`${doc.title} ${tags.join(' ')} ${ch.heading} ${ch.text}`)
    const tf = new Map<string, number>()
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1)
    const len = terms.length || 1
    totalLen += len
    analyzed[i] = { tf, len, textLower: ch.text.toLowerCase() }
  }
  const next: KbDocAnalysis = {
    title: doc.title,
    chunksRef: chunks,
    chunks: analyzed,
    titleLower: doc.title.toLowerCase(),
    postings: null,
    totalLen,
  }
  kbDocAnalysisCache.set(doc, next)
  return next
}

function chunkMarkdownClient(title: string, content: string): Array<{ heading: string; text: string }> {
  const clean = String(content || '').replace(/\r\n/g, '\n').trim()
  if (!clean) return []
  const paragraphs = clean.split(/\n{2,}/)
  const chunks: Array<{ heading: string; text: string }> = []
  let heading = title
  let buf = ''
  const target = 560
  const flush = () => {
    const text = buf.trim()
    if (text) chunks.push({ heading, text })
    buf = ''
  }
  for (const raw of paragraphs) {
    const para = raw.trim()
    if (!para) continue
    const h = /^#{1,4}\s+(.+)$/.exec(para.split('\n')[0])
    if (h) {
      flush()
      heading = h[1].trim()
    }
    if (buf.length + para.length + 2 > target && buf.length > 100) flush()
    if (para.length > target * 1.5) {
      let start = 0
      while (start < para.length) {
        let end = safeTextEnd(para, start + target)
        if (end <= start) end = Math.min(start + target, para.length)
        chunks.push({ heading, text: para.slice(start, end) })
        start = end
      }
    } else {
      buf = buf ? `${buf}\n\n${para}` : para
    }
  }
  flush()
  return chunks
}

function viewKbDoc(doc: StoredKbDoc): DesignKnowledgeDocView {
  return {
    id: doc.id,
    title: doc.title,
    tags: Array.isArray(doc.tags) ? doc.tags : [],
    enabled: doc.enabled !== false,
    chunkCount: Array.isArray(doc.chunks) ? doc.chunks.length : 0,
    charCount: doc.charCount,
    preview: truncateText(doc.content, 180),
    updatedAt: doc.updatedAt,
  }
}

function kbStats(docs: StoredKbDoc[]): DesignKnowledgeStats {
  return {
    totalDocs: docs.length,
    enabledDocs: docs.filter(d => d.enabled !== false).length,
    totalChunks: docs.reduce((s, d) => s + (Array.isArray(d.chunks) ? d.chunks.length : 0), 0),
    totalChars: docs.reduce((s, d) => s + d.charCount, 0),
  }
}

export async function listDesignKnowledge(desktop?: DesktopBridge | null): Promise<{
  docs: DesignKnowledgeDocView[]
  stats: DesignKnowledgeStats
}> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designKnowledge) {
    const res = await bridge.designKnowledge.list()
    if (res.status === 'ok') return { docs: res.docs, stats: res.stats }
    throw hostFailure(res, '知识库读取失败')
  }
  const docs = readKbDocs(readLocal<unknown>(KB_KEY, []))
  return { docs: docs.map(viewKbDoc), stats: kbStats(docs) }
}

export async function addDesignKnowledge(
  input: { title: string; content: string; tags?: string[] | string },
  desktop?: DesktopBridge | null,
): Promise<{ ok: true; doc: DesignKnowledgeDocView } | { ok: false; error: string }> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designKnowledge) {
    const res = await bridge.designKnowledge.add(input)
    if (res.status === 'ok') {
      notifyChange()
      return { ok: true, doc: res.doc }
    }
    return { ok: false, error: res.status === 'error' ? res.message : '添加失败' }
  }
  const title = truncateText(String(input.title || '').trim(), 120)
  const content = String(input.content || '').trim()
  if (!title) return { ok: false, error: '请填写文档标题' }
  if (!content) return { ok: false, error: '文档内容不能为空' }
  const tags = Array.isArray(input.tags)
    ? input.tags.map(t => t.trim()).filter(Boolean).slice(0, 12)
    : String(input.tags || '').split(/[,，\s]+/).map(t => t.trim()).filter(Boolean).slice(0, 12)
  const doc: StoredKbDoc = {
    id: `kb-${crypto.randomUUID()}`,
    title,
    tags,
    content,
    chunks: chunkMarkdownClient(title, content),
    charCount: content.length,
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  const docs = [doc, ...readKbDocs(readLocal<unknown>(KB_KEY, []))].slice(0, 80)
  writeLocal(KB_KEY, docs)
  notifyChange()
  return { ok: true, doc: viewKbDoc(doc) }
}

export async function toggleDesignKnowledge(id: string, enabled: boolean, desktop?: DesktopBridge | null): Promise<void> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designKnowledge) {
    const res = await bridge.designKnowledge.update({ id, enabled })
    if (res.status !== 'ok') throw hostFailure(res, '知识库更新失败')
    notifyChange()
    return
  }
  const docs = readKbDocs(readLocal<unknown>(KB_KEY, []))
  const target = docs.find(d => d.id === id)
  if (target) {
    target.enabled = enabled
    target.updatedAt = Date.now()
    writeLocal(KB_KEY, docs)
    notifyChange()
  }
}

export async function removeDesignKnowledge(id: string, desktop?: DesktopBridge | null): Promise<void> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designKnowledge) {
    const res = await bridge.designKnowledge.remove({ id })
    if (res.status !== 'ok') throw hostFailure(res, '知识库删除失败')
    notifyChange()
    return
  }
  const docs = readKbDocs(readLocal<unknown>(KB_KEY, [])).filter(d => d.id !== id)
  writeLocal(KB_KEY, docs)
  notifyChange()
}

export async function searchDesignKnowledge(
  query: string,
  limit = 5,
  desktop?: DesktopBridge | null,
): Promise<DesignKnowledgeHit[]> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designKnowledge) {
    const res = await bridge.designKnowledge.search({ query, limit })
    if (res.status === 'ok') return res.hits
    throw hostFailure(res, '知识库检索失败')
  }
  const maxHits = Number.isFinite(limit) ? Math.max(0, Math.min(500, Math.trunc(limit))) : 5
  const clean = query.trim()
  const docs = readKbDocs(readLocalForSearch<unknown>(KB_KEY, [])).filter(d => d.enabled !== false)
  if (!clean || !docs.length || maxHits === 0) return []
  const qTerms = [...new Set(tokenizeCjk(clean))]
  if (!qTerms.length) return []
  const shards: Array<{ doc: StoredKbDoc; analysis: KbDocAnalysis; offset: number; count: number }> = []
  let totalChunks = 0
  let totalLen = 0
  for (const doc of docs) {
    const analysis = analyzeKbDoc(doc)
    const count = analysis.chunks.length
    if (!count) continue
    shards.push({ doc, analysis, offset: totalChunks, count })
    totalChunks += count
    totalLen += analysis.totalLen
  }
  if (!totalChunks) return []
  const avgLen = totalLen / totalChunks
  const k1 = 1.5
  const b = 0.75
  const N = totalChunks
  const idfByTerm = new Map<string, number>()
  for (const t of qTerms) {
    let n = 0
    for (const shard of shards) {
      const postings = shard.analysis.postings
      if (postings) {
        const list = postings.get(t)
        if (list) n += list.length
      } else {
        for (const chunk of shard.analysis.chunks) if (chunk.tf.has(t)) n += 1
      }
    }
    idfByTerm.set(t, Math.log(1 + (N - n + 0.5) / (n + 0.5)))
  }
  const qLower = clean.toLowerCase()
  const candidates = new Uint8Array(N)
  const bonusFlags = new Uint8Array(N)
  for (const t of qTerms) {
    for (const shard of shards) {
      const postings = shard.analysis.postings
      const offset = shard.offset
      if (postings) {
        const list = postings.get(t)
        if (list) for (let i = 0; i < list.length; i += 1) candidates[offset + list[i]] = 1
      } else {
        for (let i = 0; i < shard.count; i += 1) {
          if (shard.analysis.chunks[i].tf.has(t)) candidates[offset + i] = 1
        }
      }
    }
  }
  for (const shard of shards) {
    const { analysis, offset, count } = shard
    if (analysis.titleLower.includes(qLower)) {
      for (let i = 0; i < count; i += 1) {
        candidates[offset + i] = 1
        bonusFlags[offset + i] = 1
      }
    } else {
      for (let i = 0; i < count; i += 1) {
        if (analysis.chunks[i].textLower.includes(qLower)) {
          candidates[offset + i] = 1
          bonusFlags[offset + i] = 1
        }
      }
    }
  }
  const scored: Array<{ shard: (typeof shards)[number]; local: number; score: number }> = []
  let shardIndex = 0
  for (let ordinal = 0; ordinal < N; ordinal += 1) {
    if (!candidates[ordinal]) continue
    while (ordinal >= shards[shardIndex].offset + shards[shardIndex].count) shardIndex += 1
    const shard = shards[shardIndex]
    const local = ordinal - shard.offset
    const entry = shard.analysis.chunks[local]
    let score = bonusFlags[ordinal] ? 3 : 0
    for (const t of qTerms) {
      const f = entry.tf.get(t) || 0
      if (!f) continue
      score += (idfByTerm.get(t) ?? 0) * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (entry.len / avgLen))))
    }
    if (score > 0) scored.push({ shard, local, score })
  }
  scored.sort((a, b2) => b2.score - a.score)
  return scored.slice(0, maxHits).map(({ shard, local, score }) => {
    const chunk = shard.doc.chunks[local]
    return {
      docId: shard.doc.id,
      title: shard.doc.title,
      heading: chunk.heading,
      text: chunk.text,
      score: Math.round(score * 100) / 100,
    }
  })
}

// 3. Gateway Routing & Privacy Config Store
// ============================================================================

export const DEFAULT_GATEWAY_CONFIG: GatewayConfigView = {
  autoFallback: true,
  fallbackOrder: [],
  cooldownSecs: 60,
  defaultPermissionMode: 'auto',
  autoCompactTokens: 32_000,
  privacy: {
    enabled: true,
    strictEntropy: false,
    restoreOnReturn: true,
    skipLocalhost: true,
    kindActions: {
      API_KEY: 'mask',
      PRIVATE_KEY: 'mask',
      TOKEN: 'mask',
      PASSWORD: 'mask',
      CONNECTION_STRING: 'mask',
      CUSTOM: 'mask',
    },
    customSecretCount: 0,
    allowlistCount: 0,
  },
  cooldowns: [],
}

export interface GatewayConfigUpdate {
  autoFallback: boolean
  fallbackOrder: string[]
  cooldownSecs: number
  defaultPermissionMode: 'auto' | 'ask' | 'plan'
  autoCompactTokens: number
  privacy: {
    enabled: boolean
    strictEntropy: boolean
    restoreOnReturn: boolean
    skipLocalhost: boolean
    kindActions: Record<string, PrivacyAction>
    customSecrets?: string[]
    appendCustomSecrets?: string[]
    allowlist?: string[]
    appendAllowlist?: string[]
  }
}

export interface PrivacyTestFormConfig {
  enabled?: boolean
  strictEntropy?: boolean
  restoreOnReturn?: boolean
  skipLocalhost?: boolean
  kindActions?: Record<string, PrivacyAction>
  allowlist?: string[]
}

export async function getGatewayConfig(desktop?: DesktopBridge | null): Promise<GatewayConfigView> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designAgent?.getConfig) {
    const res = await bridge.designAgent.getConfig().catch(() => null)
    if (res?.status === 'ok' && res.config) return res.config
  }
  const stored = readLocal<Partial<GatewayConfigView>>(GATEWAY_KEY, {})
  const cooldownSecs = typeof stored.cooldownSecs === 'number' && Number.isFinite(stored.cooldownSecs)
    ? Math.max(0, Math.min(3600, Math.round(stored.cooldownSecs)))
    : DEFAULT_GATEWAY_CONFIG.cooldownSecs
  const autoCompactTokens = typeof stored.autoCompactTokens === 'number' && Number.isFinite(stored.autoCompactTokens)
    ? Math.max(4000, Math.min(500_000, Math.round(stored.autoCompactTokens)))
    : DEFAULT_GATEWAY_CONFIG.autoCompactTokens
  return {
    ...DEFAULT_GATEWAY_CONFIG,
    ...stored,
    cooldownSecs,
    autoCompactTokens,
    privacy: {
      ...DEFAULT_GATEWAY_CONFIG.privacy,
      ...(stored.privacy || {}),
      kindActions: {
        ...DEFAULT_GATEWAY_CONFIG.privacy.kindActions,
        ...(stored.privacy?.kindActions || {}),
      },
    },
    cooldowns: [],
  }
}

export async function saveGatewayConfig(
  update: GatewayConfigUpdate,
  desktop?: DesktopBridge | null,
): Promise<{ ok: true; config: GatewayConfigView } | { ok: false; error: string }> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designAgent?.setConfig) {
    const res = await bridge.designAgent.setConfig(update)
    if (res.status === 'ok') {
      notifyChange()
      return { ok: true, config: res.config }
    }
    return { ok: false, error: res.status === 'error' ? res.message : '保存失败' }
  }
  const previous = await getGatewayConfig(null)
  const previousSecrets = readLocal<{ customSecrets?: string[]; allowlist?: string[] }>(GATEWAY_SECRETS_KEY, {})
  // Omitting either list preserves the saved one; an explicit list (even empty)
  // replaces it, while appendCustomSecrets adds new entries without clearing
  // the saved list. A save that only edits unrelated fields must not zero counts.
  let nextCustomSecrets = previousSecrets.customSecrets
  if (update.privacy.customSecrets !== undefined) nextCustomSecrets = update.privacy.customSecrets
  if (update.privacy.appendCustomSecrets !== undefined) {
    const merged = [...(nextCustomSecrets ?? [])]
    for (const secret of update.privacy.appendCustomSecrets) {
      const clean = secret.trim()
      if (clean && !merged.includes(clean)) merged.push(clean)
    }
    nextCustomSecrets = merged
  }
  let nextAllowlist = update.privacy.allowlist === undefined ? previousSecrets.allowlist : update.privacy.allowlist
  if (update.privacy.appendAllowlist !== undefined) {
    const merged = [...(nextAllowlist ?? [])]
    for (const entry of update.privacy.appendAllowlist) {
      const clean = entry.trim()
      if (clean && !merged.includes(clean)) merged.push(clean)
    }
    nextAllowlist = merged
  }
  if (
    update.privacy.customSecrets !== undefined ||
    update.privacy.appendCustomSecrets !== undefined ||
    update.privacy.allowlist !== undefined ||
    update.privacy.appendAllowlist !== undefined
  )
    writeLocal(GATEWAY_SECRETS_KEY, { customSecrets: nextCustomSecrets, allowlist: nextAllowlist })
  const cooldownSecs = typeof update.cooldownSecs === 'number' && Number.isFinite(update.cooldownSecs)
    ? Math.max(0, Math.min(3600, Math.round(update.cooldownSecs)))
    : (Number.isFinite(previous.cooldownSecs) ? previous.cooldownSecs : DEFAULT_GATEWAY_CONFIG.cooldownSecs)
  const autoCompactTokens = typeof update.autoCompactTokens === 'number' && Number.isFinite(update.autoCompactTokens)
    ? Math.max(4000, Math.min(500_000, Math.round(update.autoCompactTokens)))
    : (Number.isFinite(previous.autoCompactTokens) ? previous.autoCompactTokens : DEFAULT_GATEWAY_CONFIG.autoCompactTokens)
  const view: GatewayConfigView = {
    autoFallback: update.autoFallback,
    fallbackOrder: update.fallbackOrder,
    cooldownSecs,
    defaultPermissionMode: update.defaultPermissionMode,
    autoCompactTokens,
    privacy: {
      enabled: update.privacy.enabled,
      strictEntropy: update.privacy.strictEntropy,
      restoreOnReturn: update.privacy.restoreOnReturn,
      skipLocalhost: update.privacy.skipLocalhost,
      kindActions: update.privacy.kindActions,
      customSecretCount: nextCustomSecrets === undefined ? previous.privacy.customSecretCount : nextCustomSecrets.filter(s => s.trim()).length,
      allowlistCount: nextAllowlist === undefined ? previous.privacy.allowlistCount : nextAllowlist.filter(s => s.trim()).length,
    },
    cooldowns: [],
  }
  writeLocal(GATEWAY_KEY, view)
  notifyChange()
  return { ok: true, config: view }
}

/** Dry-run privacy redaction tester: uses Rust gateway in Desktop, local regex engine in Web. */
export async function testPrivacyRedaction(
  text: string,
  desktop?: DesktopBridge | null,
  customSecrets?: string[],
  form?: PrivacyTestFormConfig,
): Promise<PrivacyTestResult> {
  const bridge = desktop ?? desktopBridge()
  const cfg = await getGatewayConfig(bridge)
  const effectiveEnabled = form?.enabled ?? cfg.privacy.enabled
  const effectiveStrictEntropy = form?.strictEntropy ?? cfg.privacy.strictEntropy
  const effectiveKindActions = form?.kindActions ?? cfg.privacy.kindActions
  if (bridge?.designAgent?.testPrivacy) {
    // Forward the transient secrets/allowlist and the current unsaved form policy
    // as a config override; the bridge otherwise tests only the stored gateway
    // config and silently misses values typed into this dialog.
    const config = {
      enabled: effectiveEnabled,
      strictEntropy: effectiveStrictEntropy,
      restoreOnReturn: form?.restoreOnReturn ?? cfg.privacy.restoreOnReturn,
      skipLocalhost: form?.skipLocalhost ?? cfg.privacy.skipLocalhost,
      kindActions: effectiveKindActions,
      ...(customSecrets?.length ? { customSecrets } : {}),
      ...(form?.allowlist !== undefined ? { allowlist: form.allowlist } : {}),
    }
    const res = await bridge.designAgent.testPrivacy({ text, baseUrl: 'https://api.openai.com/v1', config })
    if (res.status === 'ok') {
      return { maskedText: res.maskedText, hits: res.hits || [], blockedKinds: res.blockedKinds || [] }
    }
    // The desktop Rust tester is authoritative: never downgrade to the
    // heuristic JS regex engine when it rejects or fails.
    throw Object.assign(
      new Error(res.status === 'error' && res.message ? res.message : '隐私脱敏测试失败'),
      { code: res.status === 'error' ? (res.code || 'AGENT_PRIVACY_TEST') : 'AGENT_PRIVACY_TEST' },
    )
  }
  if (!effectiveEnabled) return { maskedText: text, hits: [], blockedKinds: [] }
  const storedSecrets = readLocal<{ customSecrets?: string[]; allowlist?: string[] }>(GATEWAY_SECRETS_KEY, {})
  const secrets = [...new Set([...(storedSecrets.customSecrets ?? []), ...(customSecrets ?? [])])]
  const allowlist = new Set([
    ...(storedSecrets.allowlist ?? []).map(value => value.trim()),
    ...((form?.allowlist ?? []).map(value => value.trim())),
  ].filter(Boolean))
  const hits: PrivacyHit[] = []
  const blockedKinds: string[] = []
  type PrivacySegment = { text: string; protected: boolean }
  let segments: PrivacySegment[] = [{ text, protected: false }]
  const applyRegex = (
    re: RegExp,
    onMatch: (match: string) => { prefix?: string; placeholder: string } | null,
  ) => {
    const next: PrivacySegment[] = []
    for (const seg of segments) {
      if (seg.protected || !seg.text) {
        next.push(seg)
        continue
      }
      re.lastIndex = 0
      let cursor = 0
      for (let match = re.exec(seg.text); match; match = re.exec(seg.text)) {
        const matched = match[0]
        if (!matched) {
          re.lastIndex += 1
          continue
        }
        const replaced = onMatch(matched)
        if (!replaced) continue
        if (match.index > cursor) next.push({ text: seg.text.slice(cursor, match.index), protected: false })
        if (replaced.prefix) next.push({ text: replaced.prefix, protected: false })
        next.push({ text: replaced.placeholder, protected: true })
        cursor = match.index + matched.length
      }
      if (cursor < seg.text.length) next.push({ text: seg.text.slice(cursor), protected: false })
    }
    segments = next
  }
  const applyLiteral = (needle: string, placeholder: string, shouldMask: boolean): boolean => {
    let found = false
    const next: PrivacySegment[] = []
    for (const seg of segments) {
      if (seg.protected || !seg.text.includes(needle)) {
        next.push(seg)
        continue
      }
      found = true
      if (!shouldMask) {
        next.push(seg)
        continue
      }
      const parts = seg.text.split(needle)
      for (let i = 0; i < parts.length; i += 1) {
        if (parts[i]) next.push({ text: parts[i], protected: false })
        if (i + 1 < parts.length) next.push({ text: placeholder, protected: true })
      }
    }
    if (shouldMask && found) segments = next
    return found
  }
  const patterns: Array<{ kind: string; re: RegExp }> = [
    { kind: 'PRIVATE_KEY', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
    { kind: 'API_KEY', re: /\b(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16})\b/g },
    { kind: 'TOKEN', re: /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,})\b/g },
    { kind: 'CONNECTION_STRING', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:[^@\s/]+@[^\s]+/gi },
    // `password=SuperSecret999` style assignments: mask the value, keep the key.
    { kind: 'PASSWORD', re: /\b(?:password|passwd|pwd)\s*[=:]\s*["']?[^\s"',;)}\]]{4,}/gi },
  ]
  let idx = 1
  for (const { kind, re } of patterns) {
    const action = effectiveKindActions[kind] || 'mask'
    applyRegex(re, match => {
      if (allowlist.has(match.trim())) return null
      const placeholder = `{{${kind}_${String(idx++).padStart(4, '0')}abcd}}`
      hits.push({ kind, prefix: match.slice(0, 6), length: match.length, placeholder, action })
      if (action === 'block' && !blockedKinds.includes(kind)) blockedKinds.push(kind)
      if (action !== 'mask') return null
      const separator = /^[^\s=:]+[\s]*[=:][\s]*/.exec(match)?.[0]
      return kind === 'PASSWORD' && separator
        ? { prefix: separator, placeholder }
        : { placeholder }
    })
  }
  if (effectiveStrictEntropy) {
    const action = effectiveKindActions.API_KEY || 'mask'
    applyRegex(/\b[A-Za-z0-9+/=_-]{24,}\b/g, match => {
      if (match.startsWith('{{') || allowlist.has(match) || !/[A-Za-z]/.test(match) || !/\d/.test(match)) return null
      const counts = new Map<string, number>()
      for (const char of match) counts.set(char, (counts.get(char) ?? 0) + 1)
      const entropy = -[...counts.values()].reduce((sum, count) => sum + (count / match.length) * Math.log2(count / match.length), 0)
      if (entropy < 3.2) return null
      const placeholder = `{{API_KEY_${String(idx++).padStart(4, '0')}abcd}}`
      hits.push({ kind: 'API_KEY', prefix: match.slice(0, 6), length: match.length, placeholder, action })
      if (action === 'block' && !blockedKinds.includes('API_KEY')) blockedKinds.push('API_KEY')
      return action === 'mask' ? { placeholder } : null
    })
  }
  for (const sec of secrets) {
    const clean = sec.trim()
    if (clean.length < 4 || allowlist.has(clean)) continue
    const action = effectiveKindActions.CUSTOM || 'mask'
    const placeholder = `{{CUSTOM_${String(idx).padStart(4, '0')}abcd}}`
    if (!applyLiteral(clean, placeholder, action === 'mask')) continue
    idx += 1
    hits.push({ kind: 'CUSTOM', prefix: clean.slice(0, 4), length: clean.length, placeholder, action })
    if (action === 'block' && !blockedKinds.includes('CUSTOM')) blockedKinds.push('CUSTOM')
  }
  const maskedText = segments.map(seg => seg.text).join('')
  return { maskedText, hits, blockedKinds }
}

// ============================================================================
// 4. Local Usage & Cost Ledger Store
// ============================================================================

export const EMPTY_USAGE_SUMMARY: UsageSummary = {
  totalCalls: 0,
  okCalls: 0,
  failedCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  cacheHitRate: 0,
  estimatedCostUsd: 0,
  codingPlanCalls: 0,
  codingPlanTokens: 0,
  redactedTotal: 0,
  byProvider: [],
  byModel: [],
  recentCalls: [],
}

export async function getUsageSummary(desktop?: DesktopBridge | null): Promise<UsageSummary> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designAgent?.usage) {
    const res = await bridge.designAgent.usage().catch(() => null)
    if (res?.status === 'ok' && res.summary) return res.summary
  }
  return readLocal<UsageSummary>(USAGE_KEY, EMPTY_USAGE_SUMMARY)
}

export async function resetUsageLedger(desktop?: DesktopBridge | null): Promise<void> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designAgent?.resetUsage) {
    const res = await bridge.designAgent.resetUsage()
    if (res && res.status !== 'ok') {
      throw hostFailure(res, '用量账本重置失败')
    }
    notifyChange()
    return
  }
  writeLocal(USAGE_KEY, EMPTY_USAGE_SUMMARY)
  notifyChange()
}
