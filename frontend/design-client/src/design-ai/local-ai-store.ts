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
  windowLabel: string // e.g. '每 5 小时' | '每日' | '每月'
}

export function getProviderQuotas(): Record<string, ProviderQuotaLimit> {
  return readLocal<Record<string, ProviderQuotaLimit>>(QUOTA_KEY, {})
}

export function setProviderQuota(limit: ProviderQuotaLimit): Record<string, ProviderQuotaLimit> {
  const all = getProviderQuotas()
  all[limit.providerId] = limit
  writeLocal(QUOTA_KEY, all)
  // The desktop host mirrors the same limits into design-agent config so the
  // Rust loop enforces them even for direct requests.
  const bridge = typeof desktopBridge === 'function' ? desktopBridge() : null
  const setConfig = bridge?.designAgent?.setConfig
  if (typeof setConfig === 'function') {
    try { void Promise.resolve(setConfig.call(bridge!.designAgent, { quotas: all })).catch(error => { recordLocalError('desktop', error) }) } catch (error) { recordLocalError('desktop', error) }
  }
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
  const quotas = getProviderQuotas()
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

function tokenizeCjk(text: string): string[] {
  const lower = String(text || '').toLowerCase()
  const latin = lower.match(/[a-z0-9_#.-]{2,}/g) || []
  const cjk = lower.match(/[\u4e00-\u9fff]/g) || []
  const out = [...latin]
  for (let i = 0; i + 1 < cjk.length; i += 1) out.push(cjk[i] + cjk[i + 1])
  if (cjk.length === 1) out.push(cjk[0])
  return out
}

// ============================================================================
// 1. Local Design Memory Store
// ============================================================================

interface LocalMemoryState {
  enabled: boolean
  items: DesignMemoryItem[]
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
  const state = readLocal<LocalMemoryState>(MEMORY_KEY, { enabled: true, items: [] })
  return { enabled: state.enabled !== false, items: state.items || [], stats: memoryStats(state.items || []) }
}

export async function setDesignMemoryEnabled(enabled: boolean, desktop?: DesktopBridge | null): Promise<boolean> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designMemory) {
    const res = await bridge.designMemory.setEnabled({ enabled })
    if (res.status === 'ok') {
      notifyChange()
      return res.enabled
    }
    return false
  }
  const state = readLocal<LocalMemoryState>(MEMORY_KEY, { enabled: true, items: [] })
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
  const state = readLocal<LocalMemoryState>(MEMORY_KEY, { enabled: true, items: [] })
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
  const state = readLocal<LocalMemoryState>(MEMORY_KEY, { enabled: true, items: [] })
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
  const state = readLocal<LocalMemoryState>(MEMORY_KEY, { enabled: true, items: [] })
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
  const state = readLocal<LocalMemoryState>(MEMORY_KEY, { enabled: true, items: [] })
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
  const state = readLocal<LocalMemoryState>(MEMORY_KEY, { enabled: true, items: [] })
  if (state.enabled === false) return []
  const active = (state.items || []).filter(i => i.enabled !== false)
  const clean = query.trim()
  if (!clean) {
    return [...active]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
      .slice(0, limit)
  }
  const qSet = new Set(tokenizeCjk(clean))
  return active
    .map(item => {
      const hay = new Set(tokenizeCjk(`${item.category} ${item.content}`))
      let score = item.pinned ? 1.5 : 0
      if (item.content.toLowerCase().includes(clean.toLowerCase())) score += 4
      for (const t of qSet) if (hay.has(t)) score += 1
      return { item, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(x => x.item)
}

// ============================================================================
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
      for (let i = 0; i < para.length; i += target) {
        chunks.push({ heading, text: para.slice(i, i + target) })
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
    tags: doc.tags || [],
    enabled: doc.enabled !== false,
    chunkCount: doc.chunks.length,
    charCount: doc.charCount,
    preview: doc.content.slice(0, 180),
    updatedAt: doc.updatedAt,
  }
}

function kbStats(docs: StoredKbDoc[]): DesignKnowledgeStats {
  return {
    totalDocs: docs.length,
    enabledDocs: docs.filter(d => d.enabled !== false).length,
    totalChunks: docs.reduce((s, d) => s + d.chunks.length, 0),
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
  const docs = readLocal<StoredKbDoc[]>(KB_KEY, [])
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
  const title = String(input.title || '').trim().slice(0, 120)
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
  const docs = [doc, ...readLocal<StoredKbDoc[]>(KB_KEY, [])].slice(0, 80)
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
  const docs = readLocal<StoredKbDoc[]>(KB_KEY, [])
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
  const docs = readLocal<StoredKbDoc[]>(KB_KEY, []).filter(d => d.id !== id)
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
  const clean = query.trim()
  const docs = readLocal<StoredKbDoc[]>(KB_KEY, []).filter(d => d.enabled !== false)
  if (!clean || !docs.length) return []
  const qTerms = [...new Set(tokenizeCjk(clean))]
  if (!qTerms.length) return []
  const entries: Array<{ doc: StoredKbDoc; heading: string; text: string; tf: Map<string, number>; len: number }> = []
  for (const doc of docs) {
    for (const ch of doc.chunks) {
      const terms = tokenizeCjk(`${doc.title} ${doc.tags.join(' ')} ${ch.heading} ${ch.text}`)
      const tf = new Map<string, number>()
      for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1)
      entries.push({ doc, heading: ch.heading, text: ch.text, tf, len: terms.length || 1 })
    }
  }
  if (!entries.length) return []
  const avgLen = entries.reduce((s, e) => s + e.len, 0) / entries.length
  const df = new Map<string, number>()
  for (const t of qTerms) df.set(t, entries.filter(e => e.tf.has(t)).length)
  const k1 = 1.5
  const b = 0.75
  const N = entries.length
  const qLower = clean.toLowerCase()
  return entries
    .map(e => {
      let score = 0
      for (const t of qTerms) {
        const f = e.tf.get(t) || 0
        if (!f) continue
        const n = df.get(t) || 0
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (e.len / avgLen))))
      }
      if (e.text.toLowerCase().includes(qLower) || e.doc.title.toLowerCase().includes(qLower)) score += 3
      return { e, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b2) => b2.score - a.score)
    .slice(0, limit)
    .map(({ e, score }) => ({
      docId: e.doc.id,
      title: e.doc.title,
      heading: e.heading,
      text: e.text,
      score: Math.round(score * 100) / 100,
    }))
}

// ============================================================================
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
  }
}

export async function getGatewayConfig(desktop?: DesktopBridge | null): Promise<GatewayConfigView> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.designAgent?.getConfig) {
    const res = await bridge.designAgent.getConfig().catch(() => null)
    if (res?.status === 'ok' && res.config) return res.config
  }
  const stored = readLocal<Partial<GatewayConfigView>>(GATEWAY_KEY, {})
  return {
    ...DEFAULT_GATEWAY_CONFIG,
    ...stored,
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
  const nextAllowlist = update.privacy.allowlist === undefined ? previousSecrets.allowlist : update.privacy.allowlist
  if (update.privacy.customSecrets !== undefined || update.privacy.appendCustomSecrets !== undefined || update.privacy.allowlist !== undefined)
    writeLocal(GATEWAY_SECRETS_KEY, { customSecrets: nextCustomSecrets, allowlist: nextAllowlist })
  const view: GatewayConfigView = {
    autoFallback: update.autoFallback,
    fallbackOrder: update.fallbackOrder,
    cooldownSecs: Math.max(0, Math.min(3600, update.cooldownSecs)),
    defaultPermissionMode: update.defaultPermissionMode,
    autoCompactTokens: Math.max(4000, Math.min(500_000, update.autoCompactTokens)),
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
): Promise<PrivacyTestResult> {
  const bridge = desktop ?? desktopBridge()
  const cfg = await getGatewayConfig(bridge)
  if (bridge?.designAgent?.testPrivacy) {
    // Forward the transient secrets and the current policy as a config override;
    // the bridge otherwise tests only the stored gateway config and silently
    // misses a secret typed into this dialog.
    const config = {
      enabled: cfg.privacy.enabled,
      strictEntropy: cfg.privacy.strictEntropy,
      restoreOnReturn: cfg.privacy.restoreOnReturn,
      skipLocalhost: cfg.privacy.skipLocalhost,
      kindActions: cfg.privacy.kindActions,
      ...(customSecrets?.length ? { customSecrets } : {}),
    }
    const res = await bridge.designAgent.testPrivacy({ text, baseUrl: 'https://api.openai.com/v1', config })
    if (res.status === 'ok') {
      return { maskedText: res.maskedText, hits: res.hits || [], blockedKinds: res.blockedKinds || [] }
    }
  }
  if (!cfg.privacy.enabled) return { maskedText: text, hits: [], blockedKinds: [] }
  const storedSecrets = readLocal<{ customSecrets?: string[]; allowlist?: string[] }>(GATEWAY_SECRETS_KEY, {})
  const secrets = [...new Set([...(storedSecrets.customSecrets ?? []), ...(customSecrets ?? [])])]
  const allowlist = new Set((storedSecrets.allowlist ?? []).map(value => value.trim()).filter(Boolean))
  const hits: PrivacyHit[] = []
  const blockedKinds: string[] = []
  let maskedText = text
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
    const action = cfg.privacy.kindActions[kind] || 'mask'
    maskedText = maskedText.replace(re, match => {
      if (allowlist.has(match.trim())) return match
      const placeholder = `{{${kind}_${String(idx++).padStart(4, '0')}abcd}}`
      hits.push({ kind, prefix: match.slice(0, 6), length: match.length, placeholder, action })
      if (action === 'block' && !blockedKinds.includes(kind)) blockedKinds.push(kind)
      if (action !== 'mask') return match
      const separator = /^[^\s=:]+[\s]*[=:][\s]*/.exec(match)?.[0]
      return kind === 'PASSWORD' && separator ? `${separator}${placeholder}` : placeholder
    })
  }
  if (cfg.privacy.strictEntropy) {
    const action = cfg.privacy.kindActions.API_KEY || 'mask'
    maskedText = maskedText.replace(/\b[A-Za-z0-9+/=_-]{24,}\b/g, match => {
      if (match.startsWith('{{') || allowlist.has(match) || !/[A-Za-z]/.test(match) || !/\d/.test(match)) return match
      const counts = new Map<string, number>()
      for (const char of match) counts.set(char, (counts.get(char) ?? 0) + 1)
      const entropy = -[...counts.values()].reduce((sum, count) => sum + (count / match.length) * Math.log2(count / match.length), 0)
      if (entropy < 3.2) return match
      const placeholder = `{{API_KEY_${String(idx++).padStart(4, '0')}abcd}}`
      hits.push({ kind: 'API_KEY', prefix: match.slice(0, 6), length: match.length, placeholder, action })
      if (action === 'block' && !blockedKinds.includes('API_KEY')) blockedKinds.push('API_KEY')
      return action === 'mask' ? placeholder : match
    })
  }
  for (const sec of secrets) {
    const clean = sec.trim()
    if (clean.length < 4 || allowlist.has(clean) || !maskedText.includes(clean)) continue
    const action = cfg.privacy.kindActions.CUSTOM || 'mask'
    const placeholder = `{{CUSTOM_${String(idx++).padStart(4, '0')}abcd}}`
    hits.push({ kind: 'CUSTOM', prefix: clean.slice(0, 4), length: clean.length, placeholder, action })
    if (action === 'block' && !blockedKinds.includes('CUSTOM')) blockedKinds.push('CUSTOM')
    if (action === 'mask') maskedText = maskedText.split(clean).join(placeholder)
  }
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
    await bridge.designAgent.resetUsage()
    notifyChange()
    return
  }
  writeLocal(USAGE_KEY, EMPTY_USAGE_SUMMARY)
  notifyChange()
}
