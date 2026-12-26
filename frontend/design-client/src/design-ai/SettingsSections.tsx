/**
 * Modular Nomi-style local-first Settings panels for the Figma AI Assistant.
 *
 * Distilled from Cookieboty/nomi-ai (`SettingsView`, `UsagePanel`,
 * `PrivacyModeSettings`, `ExtensionsPanel`, `MemoryPanel`, `KnowledgePanel`,
 * MIT License, Copyright (c) 2026 Cookieboty and contributors):
 *  - RoutingPrivacySection: Cross-provider auto-fallback, cooldowns, context
 *    compaction threshold, outbound secret privacy redaction & live dry-run tester
 *  - UsageSection: Local Token / Cache / Cost / Coding Plan / Privacy KPI cards & bars
 *  - McpExtensionsSection: External MCP (stdio + HTTP + mcp.json) trust & tool inspector
 *  - SkillsSection: Built-in & custom SKILL.md full create / edit / preview / toggle CRUD
 *  - MemorySection: Local-first Design Memory with secret-leak guard, pin & search
 *  - KnowledgeSection: Local-first Design Knowledge Base with Markdown upload & BM25 search
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  FilePlus2,
  Gauge,
  LayoutTemplate,
  Pin,
  Plug,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react'
import type { Editor } from '../engine'
import { extractDesignSystemFromCanvas } from './design-system-extract'
import {
  desktopBridge,
  type DesktopResult,
  type DesignKnowledgeDocView,
  type DesignKnowledgeHit,
  type DesignKnowledgeStats,
  type DesignMemoryCategory,
  type DesignMemoryItem,
  type DesignMemoryStats,
  type GatewayConfigView,
  type PrivacyAction,
  type PrivacyTestResult,
  type UsageSummary,
} from '../desktop'
import { formatTokenCount } from './provider-presets'
import { HostFileInput } from '../HostFileInput'
import { AppSelect } from '../AppSelect'
import {
  addDesignKnowledge,
  addDesignMemory,
  clearDesignMemories,
  DEFAULT_GATEWAY_CONFIG,
  EMPTY_USAGE_SUMMARY,
  getGatewayConfig,
  getProviderQuotas,
  getUsageSummary,
  listDesignKnowledge,
  listDesignMemories,
  loadProviderQuotas,
  removeDesignKnowledge,
  removeDesignMemory,
  resetUsageLedger,
  saveGatewayConfig,
  searchDesignKnowledge,
  setDesignMemoryEnabled,
  setProviderQuota,
  testPrivacyRedaction,
  toggleDesignKnowledge,
  updateDesignMemory,
  type ProviderQuotaLimit,
} from './local-ai-store'
import { useAgentText } from './agent-english'
import { requestAgentTemplate } from './design-agent-dock'
import {
  WorkflowTemplateError,
  applyWorkflowTemplate,
  captureWorkflowTemplate,
  deleteWorkflowTemplate,
  listDocumentLibraries,
  listWorkflowTemplates,
  subscribeWorkflowTemplates,
  workflowTemplateErrorMessage,
  type WorkflowTemplate,
} from './workflow-templates'

export type ProviderLite = {
  id: string
  name: string
  kind: string
  model: string
  active: boolean
  coding_plan?: boolean
}

export type ExternalMcpServerView = {
  name: string
  transport: 'stdio' | 'http'
  url?: string
  command?: string
  args?: string[]
  enabled: boolean
  trustLevel: 'ask' | 'read-auto' | 'auto'
  autoConnect?: boolean
  connected: boolean
  status: string
  error?: string
  tools: Array<{ name: string; description: string; danger: 'safe' | 'dangerous' }>
}

export type SkillView = {
  name: string
  title: string
  description: string
  builtin: boolean
  enabled: boolean
}

function refused(result: Exclude<DesktopResult, { status: 'ok' }>, en: boolean) {
  return result.status === 'cancelled' ? (en ? 'Cancelled' : '已取消') : result.message
}

const PRIVACY_KINDS: ReadonlyArray<{ key: string; label: string; example: string; exampleEn?: string }> = [
  { key: 'API_KEY', label: 'API 密钥', example: 'sk-… / AIza… / AKIA…' },
  { key: 'PRIVATE_KEY', label: 'PEM 私钥块', example: '-----BEGIN PRIVATE KEY-----' },
  { key: 'TOKEN', label: '访问令牌 / JWT', example: 'ghp_… / xoxb-… / eyJ…' },
  { key: 'PASSWORD', label: '密码赋值', example: 'password=… / *_SECRET=…' },
  { key: 'CONNECTION_STRING', label: '数据库连接串', example: 'postgres://user:pass@…' },
  { key: 'CUSTOM', label: '自定义敏感词', example: '手工登记的内部代号 / 令牌', exampleEn: 'Registered internal codename / Token' },
]

const MEMORY_CATEGORIES: ReadonlyArray<{ key: DesignMemoryCategory; label: string }> = [
  { key: 'brand', label: '品牌' },
  { key: 'color', label: '色彩' },
  { key: 'typography', label: '字体' },
  { key: 'layout', label: '布局' },
  { key: 'component', label: '组件' },
  { key: 'preference', label: '偏好' },
]

function categoryLabel(cat: DesignMemoryCategory): string {
  return MEMORY_CATEGORIES.find(c => c.key === cat)?.label || '偏好'
}

/**
 * App-styled select: keeps a native-looking form value while opening a rounded
 * listbox inside the settings surface instead of the OS-drawn native popup
 * (#3421, #3427). The menu stays inside the scroll container that owns the
 * trigger so it cannot cover the dialog footer, and opens above when the lower
 * edge has no room.
 */
function SettingsSelect<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
}: {
  ariaLabel: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (value: T) => void
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [placement, setPlacement] = useState<'below' | 'above'>('below')
  const [maxHeight, setMaxHeight] = useState(160)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listboxId = useId()
  const selected = options.find(option => option.value === value) || options[0]

  const show = (direction: 1 | -1 = 1) => {
    const trigger = triggerRef.current
    const wanted = options.length * 28 + 8
    let nextPlacement: 'below' | 'above' = 'below'
    let nextMaxHeight = wanted
    const rect = trigger?.getBoundingClientRect()
    if (trigger && rect && (rect.width > 0 || rect.height > 0)) {
      const boundary = trigger.closest<HTMLElement>('.settings-content, .nomi-settings-modal-body')?.getBoundingClientRect()
      const viewTop = boundary && boundary.height > 0 ? Math.max(0, boundary.top) : 0
      const viewBottom = boundary && boundary.height > 0
        ? Math.min(window.innerHeight || boundary.bottom, boundary.bottom)
        : (window.innerHeight || 0)
      const below = Math.max(0, viewBottom - rect.bottom - 10)
      const above = Math.max(0, rect.top - viewTop - 10)
      if (below >= wanted) {
        nextPlacement = 'below'
        nextMaxHeight = wanted
      } else if (above >= wanted) {
        nextPlacement = 'above'
        nextMaxHeight = wanted
      } else if (above > below) {
        nextPlacement = 'above'
        nextMaxHeight = Math.max(60, above)
      } else {
        nextPlacement = 'below'
        nextMaxHeight = Math.max(60, below)
      }
    }
    const currentIndex = Math.max(0, options.findIndex(option => option.value === value))
    setPlacement(nextPlacement)
    setMaxHeight(nextMaxHeight)
    setActive(direction === 1 ? currentIndex : Math.max(0, options.length - 1))
    setOpen(true)
  }

  const close = (restoreFocus = false) => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }

  const choose = (next: T) => {
    onChange(next)
    close(true)
  }

  useEffect(() => {
    if (!open) return
    const target = menuRef.current?.querySelector<HTMLButtonElement>(`[data-option-index="${active}"]`)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [open, active])

  useEffect(() => {
    if (!open) return
    const onDown = (event: Event) => {
      const target = event.target
      if (target instanceof Node && wrapRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('mousedown', onDown, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('mousedown', onDown, true)
    }
  }, [open])

  return (
    <div ref={wrapRef} className={`nomi-select${open ? ' is-open' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className="nomi-select-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={event => {
          event.preventDefault()
          event.stopPropagation()
          if (open) close(true)
          else show()
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (open) {
              setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
            } else {
              show(event.key === 'ArrowDown' ? 1 : -1)
            }
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            close(true)
          }
        }}
      >
        <span className="nomi-select-value">{selected?.label ?? ''}</span>
        <ChevronDown size={12} aria-hidden="true" className="nomi-select-chevron" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={listboxId}
          className={`nomi-select-menu is-${placement}`}
          role="listbox"
          aria-label={ariaLabel}
          style={{ maxHeight }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              close(true)
            } else if (event.key === 'Tab') {
              close()
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
              event.preventDefault()
              setActive(index => event.key === 'Home' ? 0
                : event.key === 'End' ? options.length - 1
                  : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              const option = options[active]
              if (option) choose(option.value)
            }
          }}
        >
          {options.map((option, index) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              data-option-index={index}
              data-option-value={option.value}
              tabIndex={index === active ? 0 : -1}
              className={`nomi-select-option${option.value === value ? ' is-selected' : ''}${index === active ? ' is-active' : ''}`}
              onMouseEnter={() => setActive(index)}
              onClick={event => {
                event.preventDefault()
                event.stopPropagation()
                choose(option.value)
              }}
            >
              <span>{option.label}</span>
              {option.value === value && <Check size={12} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function clampAutoCompactTokens(value: number) {
  return Math.max(4000, Math.min(500_000, Math.round(value)))
}

// ============================================================================
// 1. Routing & Outbound Secret Privacy Section
// ============================================================================

export function RoutingPrivacySection({
  providers,
  onNotify,
}: {
  providers: ProviderLite[]
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale, tr } = useAgentText()
  const en = locale === 'en'
  const desktop = desktopBridge()
  const [config, setConfig] = useState<GatewayConfigView>(DEFAULT_GATEWAY_CONFIG)
  const [autoCompactDraft, setAutoCompactDraft] = useState(() => String(DEFAULT_GATEWAY_CONFIG.autoCompactTokens))
  const [customSecretsInput, setCustomSecretsInput] = useState('')
  const [clearCustomSecrets, setClearCustomSecrets] = useState(false)
  const [allowlistInput, setAllowlistInput] = useState('')
  const [clearAllowlist, setClearAllowlist] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testInput, setTestInput] = useState(() =>
    locale === 'en'
      ? 'Call internal endpoint with key sk-proj-demo1234567890abcdef123456'
      : '使用密钥 sk-proj-demo1234567890abcdef123456 调用内部接口',
  )
  const [testResult, setTestResult] = useState<PrivacyTestResult | null>(null)
  const [testing, setTesting] = useState(false)

  useEffect(() => {
    void getGatewayConfig(desktop).then(next => {
      setConfig(next)
      setAutoCompactDraft(String(next.autoCompactTokens))
    })
  }, [desktop])

  const remoteProviders = useMemo(
    () => providers.filter(p => p.kind !== 'local'),
    [providers],
  )

  const addFallback = (id: string) => {
    if (!id || config.fallbackOrder.includes(id)) return
    setConfig(prev => ({ ...prev, fallbackOrder: [...prev.fallbackOrder, id] }))
  }

  const moveFallback = (index: number, dir: -1 | 1) => {
    setConfig(prev => {
      const next = [...prev.fallbackOrder]
      const target = index + dir
      if (target < 0 || target >= next.length) return prev
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return { ...prev, fallbackOrder: next }
    })
  }

  const removeFallback = (id: string) => {
    setConfig(prev => ({ ...prev, fallbackOrder: prev.fallbackOrder.filter(x => x !== id) }))
  }

  const setKindAction = (kind: string, action: PrivacyAction) => {
    setConfig(prev => ({
      ...prev,
      privacy: {
        ...prev.privacy,
        kindActions: { ...prev.privacy.kindActions, [kind]: action },
      },
    }))
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const customSecrets = customSecretsInput
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean)
      const allowlist = allowlistInput
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean)
      const parsedAutoCompact = Number(autoCompactDraft)
      const autoCompactTokens = autoCompactDraft.trim() && Number.isFinite(parsedAutoCompact)
        ? clampAutoCompactTokens(parsedAutoCompact)
        : config.autoCompactTokens
      const res = await saveGatewayConfig(
        {
          autoFallback: config.autoFallback,
          fallbackOrder: config.fallbackOrder,
          cooldownSecs: config.cooldownSecs,
          defaultPermissionMode: config.defaultPermissionMode,
          autoCompactTokens,
          privacy: {
            enabled: config.privacy.enabled,
            strictEntropy: config.privacy.strictEntropy,
            restoreOnReturn: config.privacy.restoreOnReturn,
            skipLocalhost: config.privacy.skipLocalhost,
            kindActions: config.privacy.kindActions,
            ...(customSecrets.length ? { appendCustomSecrets: customSecrets } : {}),
            ...(clearCustomSecrets ? { customSecrets: [] } : {}),
            ...(allowlist.length ? { appendAllowlist: allowlist } : {}),
            ...(clearAllowlist ? { allowlist: [] } : {}),
          },
        },
        desktop,
      )
      if (!res.ok) {
        onNotify('error', res.error)
      } else {
        setConfig(res.config)
        setAutoCompactDraft(String(res.config.autoCompactTokens))
        setCustomSecretsInput('')
        setClearCustomSecrets(false)
        setAllowlistInput('')
        setClearAllowlist(false)
        onNotify('status', tr('已保存网关路由与外发隐私保护配置（仅存于本机）。'))
      }
    } finally {
      setSaving(false)
    }
  }

  const handlePrivacyTest = async () => {
    if (!testInput.trim()) return
    setTesting(true)
    try {
      const extras = customSecretsInput.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      const allowlist = allowlistInput.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      const res = await testPrivacyRedaction(testInput, desktop, extras, {
        enabled: config.privacy.enabled,
        strictEntropy: config.privacy.strictEntropy,
        restoreOnReturn: config.privacy.restoreOnReturn,
        skipLocalhost: config.privacy.skipLocalhost,
        kindActions: config.privacy.kindActions,
        allowlist,
      })
      setTestResult(res)
    } catch (error) {
      setTestResult(null)
      onNotify('error', error instanceof Error && error.message
        ? error.message
        : tr('隐私脱敏测试失败。'))
    } finally {
      setTesting(false)
    }
  }

  const availableToAdd = remoteProviders.filter(p => !config.fallbackOrder.includes(p.id))

  return (
    <div className="nomi-sec-stack" aria-label={tr("路由与外发隐私保护")}>
      <div className="nomi-sec-header">
        <div>
          <h3>{tr("路由、上下文与外发隐私")}</h3>
          <p className="nomi-sec-desc nomi-sec-desc-terms">{tr("跨供应商自动故障转移、流式上下文自动压缩，以及本地优先的外发敏感信息脱敏与回程还原。")}</p>
        </div>
        <button type="button" className="primary nomi-btn-primary" disabled={saving} onClick={() => void handleSave()}>
          {saving ? tr('保存中…') : tr('保存路由与隐私')}
        </button>
      </div>

      {/* Routing & Compaction Card */}
      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><Activity size={14} /> <span>{tr("跨供应商故障转移与上下文压缩")}</span></div>

        <div className="nomi-setting-row">
          <div className="nomi-setting-meta">
            <strong>{tr("自动故障转移")}</strong>
            <span>{tr("主连接在首字节前触发 401/402/429/5xx 或网络超时时，自动冷却并静默切换至备用连接。")}</span>
          </div>
          <label className="nomi-switch">
            <input
              type="checkbox"
              aria-label={tr("启用自动故障转移")}
              checked={config.autoFallback}
              onChange={e => setConfig(prev => ({ ...prev, autoFallback: e.target.checked }))}
            />
            <span className="nomi-switch-track" />
          </label>
        </div>

        <div className="nomi-setting-row">
          <div className="nomi-setting-meta">
            <strong>{tr("备用连接优先级链")}</strong>
            <span>{tr("留空时开启自动故障转移会自动按剩余已配置云端连接顺延切换；也可在此显式排序。")}</span>
          </div>
          <div className="nomi-fallback-adder" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {availableToAdd.length > 0 && (
              <button
                type="button"
                className="agent-connection-action"
                onClick={() => setConfig(prev => ({
                  ...prev,
                  fallbackOrder: [...prev.fallbackOrder, ...availableToAdd.map(p => p.id)],
                }))}
              >
                {en ? `Add all cloud connections (${availableToAdd.length})` : `一键填入全部云端 (${availableToAdd.length})`}
              </button>
            )}
            <AppSelect
              ariaLabel={tr("添加备用连接")}
              value=""
              disabled={!availableToAdd.length}
              options={[
                { value: '', label: availableToAdd.length ? tr('+ 添加备用连接…') : tr('已全部加入') },
                ...availableToAdd.map(p => ({ value: p.id, label: `${p.name} (${p.model || p.kind})` })),
              ]}
              onChange={addFallback}
            />
          </div>
        </div>

        {config.fallbackOrder.length > 0 && (
          <ul className="nomi-fallback-list" aria-label={tr("故障转移优先级列表")}>
            {config.fallbackOrder.map((id, idx) => {
              const found = providers.find(p => p.id === id)
              const cooled = config.cooldowns.find(c => c.providerId === id)
              return (
                <li key={id}>
                  <span className="nomi-fallback-rank">#{idx + 1}</span>
                  <span className="agent-saved-summary">
                    {found ? `${found.name} · ${found.model}` : id}
                    {cooled && <span className="nomi-badge-warn">{en ? ` Cooldown ${cooled.remainingSecs}s` : ` 冷却 ${cooled.remainingSecs}s`}</span>}
                  </span>
                  <span className="agent-saved-actions">
                    <button type="button" className="agent-connection-action" disabled={idx === 0} onClick={() => moveFallback(idx, -1)} aria-label={tr("上移")}><ChevronUp size={12} /></button>
                    <button type="button" className="agent-connection-action" disabled={idx === config.fallbackOrder.length - 1} onClick={() => moveFallback(idx, 1)} aria-label={tr("下移")}><ChevronDown size={12} /></button>
                    <button type="button" className="agent-connection-action danger" onClick={() => removeFallback(id)}>{tr("移除")}</button>
                  </span>
                </li>
              )
            })}
          </ul>
        )}

        <div className="agent-settings-grid" style={{ marginTop: 8 }}>
          <label>
            {tr("故障冷却时长（秒）")}
            <input
              type="number"
              min={0}
              max={3600}
              aria-label={tr("故障冷却时长")}
              value={config.cooldownSecs}
              onChange={e => setConfig(prev => ({ ...prev, cooldownSecs: Math.max(0, Number(e.target.value) || 0) }))}
            />
          </label>
          <label>
            {tr("上下文自动压缩阈值（词元）")}
            <input
              type="number"
              min={4000}
              max={500000}
              step={2000}
              aria-label={tr("上下文自动压缩阈值")}
              value={autoCompactDraft}
              onChange={e => {
                const raw = e.target.value
                setAutoCompactDraft(raw)
                const parsed = Number(raw)
                if (raw.trim() && Number.isFinite(parsed) && parsed >= 4000 && parsed <= 500000) {
                  setConfig(prev => ({ ...prev, autoCompactTokens: clampAutoCompactTokens(parsed) }))
                }
              }}
              onBlur={() => {
                const parsed = Number(autoCompactDraft)
                const next = autoCompactDraft.trim() && Number.isFinite(parsed)
                  ? clampAutoCompactTokens(parsed)
                  : config.autoCompactTokens
                setAutoCompactDraft(String(next))
                setConfig(prev => ({ ...prev, autoCompactTokens: next }))
              }}
            />
          </label>
          <label className="is-wide">
            {tr("默认画布写入权限模式")}
            <AppSelect
              ariaLabel={tr("默认写入权限模式")}
              value={config.defaultPermissionMode}
              options={[
                { value: 'auto', label: tr("自动执行 — 自动读写画布，保留单步撤销") },
                { value: 'ask', label: tr("写入前确认 — 读取自动执行，画布修改前弹窗确认") },
                { value: 'plan', label: tr("只读规划 — 仅分析与审计，拦截一切画布写入") },
              ]}
              onChange={mode => setConfig(prev => ({ ...prev, defaultPermissionMode: mode }))}
            />
          </label>
        </div>
      </div>

      {/* Outbound Secret Privacy Card */}
      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><Shield size={14} /> <span>{tr("外发隐私保护（本地脱敏 & 流式还原）")}</span></div>

        <div className="nomi-setting-row">
          <div className="nomi-setting-meta">
            <strong>{tr("启用外发密钥脱敏")}</strong>
            <span>
              {en ? (
                <>Replaces API keys, private keys, and tokens with deterministic placeholders <code>{'{{KIND_tag8}}'}</code> in the local Rust gateway before sending to cloud LLMs, preserving KV cache.</>
              ) : (
                <>发送至云端大模型前在 Rust 网关层将密钥/私钥/令牌替换为确定性占位符 <code>{'{{KIND_tag8}}'}</code>，不破坏 KV 缓存。</>
              )}
            </span>
          </div>
          <label className="nomi-switch">
            <input
              type="checkbox"
              aria-label={tr("启用外发隐私保护")}
              checked={config.privacy.enabled}
              onChange={e => setConfig(prev => ({ ...prev, privacy: { ...prev.privacy, enabled: e.target.checked } }))}
            />
            <span className="nomi-switch-track" />
          </label>
        </div>

        <div className="nomi-setting-row">
          <div className="nomi-setting-meta">
            <strong>{tr("回程流式自动还原")}</strong>
            <span>{tr("流式返回包含占位符时，本地网关跨 SSE 分片透明还原为原始值。")}</span>
          </div>
          <label className="nomi-switch">
            <input
              type="checkbox"
              checked={config.privacy.restoreOnReturn}
              onChange={e => setConfig(prev => ({ ...prev, privacy: { ...prev.privacy, restoreOnReturn: e.target.checked } }))}
            />
            <span className="nomi-switch-track" />
          </label>
        </div>

        <div className="nomi-setting-row">
          <div className="nomi-setting-meta">
            <strong>{tr("本机回环模型免脱敏")}</strong>
            <span>{tr("Ollama / LM Studio / 127.0.0.1 本地流量不出本机，默认跳过脱敏扫描。")}</span>
          </div>
          <label className="nomi-switch">
            <input
              type="checkbox"
              checked={config.privacy.skipLocalhost}
              onChange={e => setConfig(prev => ({ ...prev, privacy: { ...prev.privacy, skipLocalhost: e.target.checked } }))}
            />
            <span className="nomi-switch-track" />
          </label>
        </div>

        <div className="nomi-setting-row">
          <div className="nomi-setting-meta">
            <strong>{tr("严格高熵启发式检测")}</strong>
            <span>
              {en ? (
                <>Also scan high-entropy <code>*_SECRET</code> / <code>*_TOKEN</code> assignments (may slightly increase false positives).</>
              ) : (
                <>额外扫描高熵值的 <code>*_SECRET</code> / <code>*_TOKEN</code> 赋值语句（可能略增误报）。</>
              )}
            </span>
          </div>
          <label className="nomi-switch">
            <input
              type="checkbox"
              checked={config.privacy.strictEntropy}
              onChange={e => setConfig(prev => ({ ...prev, privacy: { ...prev.privacy, strictEntropy: e.target.checked } }))}
            />
            <span className="nomi-switch-track" />
          </label>
        </div>

        <div className="nomi-privacy-matrix" aria-label={tr("敏感类型拦截策略")}>
          {PRIVACY_KINDS.map(item => (
            <div key={item.key} className="nomi-privacy-row">
              <div>
                <strong>{tr(item.label)}</strong>
                <span className="nomi-muted-small">{en && item.exampleEn ? item.exampleEn : item.example}</span>
              </div>
              <AppSelect
                ariaLabel={en ? `${tr(item.label)} action` : `${tr(item.label)}处理方式`}
                value={config.privacy.kindActions[item.key] || 'mask'}
                options={[
                  { value: 'mask', label: tr("脱敏替换") },
                  { value: 'warn', label: tr("仅记录告警") },
                  { value: 'block', label: tr("阻止外发") },
                ]}
                onChange={action => setKindAction(item.key, action)}
              />
            </div>
          ))}
        </div>

        <div className="agent-settings-grid" style={{ marginTop: 8 }}>
          <label>
            {en
              ? `Add custom secrets (one per line · ${config.privacy.customSecretCount} saved, never echoed)`
              : `新增自定义敏感词（每行一个 · 已登记 ${config.privacy.customSecretCount}\u00a0条，不回显原文）`}
            <textarea
              aria-label={tr("自定义敏感词")}
              placeholder={tr("例如：内部项目代号或私有令牌")}
              value={customSecretsInput}
              onChange={e => setCustomSecretsInput(e.target.value)}
            />
          </label>
          <label>
            {en
              ? `Redaction allowlist (one per line · ${config.privacy.allowlistCount} saved)`
              : `放行白名单（每行一个 · 已登记 ${config.privacy.allowlistCount}\u00a0条）`}
            <textarea
              aria-label={tr("脱敏白名单")}
              placeholder={tr("永远不脱敏的示例字符串")}
              value={allowlistInput}
              onChange={e => setAllowlistInput(e.target.value)}
            />
          </label>
        </div>

        <label className="nomi-inline-check">
          <input
            type="checkbox"
            aria-label={tr("清空已登记的自定义敏感词")}
            checked={clearCustomSecrets}
            onChange={e => setClearCustomSecrets(e.target.checked)}
            disabled={saving}
          />
          <span>{tr("保存时清空已登记的自定义敏感词（仅保留本次新增）")}</span>
        </label>
        <label className="nomi-inline-check">
          <input
            type="checkbox"
            aria-label={tr("清空已登记的脱敏白名单")}
            checked={clearAllowlist}
            onChange={e => setClearAllowlist(e.target.checked)}
            disabled={saving}
          />
          <span>{tr("保存时清空已登记的脱敏白名单（仅保留本次新增）")}</span>
        </label>

        <div className="nomi-privacy-tester">
          <label>
            {tr("脱敏效果实时试跑（纯本地校验，不消耗模型词元）")}
            <textarea
              aria-label={tr("脱敏测试文本")}
              value={testInput}
              onChange={e => setTestInput(e.target.value)}
            />
          </label>
          <div className="design-ai-actions">
            <button type="button" disabled={testing || !testInput.trim()} onClick={() => void handlePrivacyTest()}>
              {testing ? tr('检测中…') : tr('测试脱敏效果')}
            </button>
          </div>
          {testResult && (
            <div className="nomi-privacy-output" role="status">
              <div className="nomi-privacy-output-head">
                <span>{en ? `Matched ${testResult.hits.length} sensitive snippet(s)` : `命中 ${testResult.hits.length} 处敏感片段`}</span>
                {testResult.blockedKinds.length > 0 && (
                  <span className="nomi-badge-danger"><AlertTriangle size={11} /> {en ? `Blocked: ${testResult.blockedKinds.join(', ')}` : `已触发阻止：${testResult.blockedKinds.join(', ')}`}</span>
                )}
              </div>
              <pre className="nomi-tool-pre">{testResult.maskedText}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ============================================================================
// 2. Local Usage & Cost Ledger Section (Nomi UsagePanel)
// ============================================================================

export function UsageSection({
  providers = [],
  onNotify,
}: {
  providers?: ProviderLite[]
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale, tr } = useAgentText()
  const en = locale === 'en'
  const desktop = desktopBridge()
  const [summary, setSummary] = useState<UsageSummary>(EMPTY_USAGE_SUMMARY)
  const [range, setRange] = useState<'all' | '1d' | '7d' | '30d'>('all')
  const [quotas, setQuotas] = useState<Record<string, ProviderQuotaLimit>>(() => getProviderQuotas())
  const [editingQuotaId, setEditingQuotaId] = useState<string | null>(null)
  const [quotaTokensDraft, setQuotaTokensDraft] = useState('')
  const [quotaUsdDraft, setQuotaUsdDraft] = useState('')
  const [quotaWindowDraft, setQuotaWindowDraft] = useState(tr('每月'))
  const [loading, setLoading] = useState(false)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      setSummary(await getUsageSummary(desktop))
      setQuotas(await loadProviderQuotas(desktop))
    } finally {
      setLoading(false)
    }
  }, [desktop])

  useEffect(() => { void reload() }, [reload])

  const handleReset = async () => {
    await resetUsageLedger(desktop)
    await reload()
    onNotify('status', tr('已清空本地用量账本。'))
  }

  // Time-range filtered view derived from recentCalls when user picks 1d / 7d / 30d
  const scopedSummary = useMemo<UsageSummary>(() => {
    if (range === 'all' || summary.recentCalls.length === 0) return summary
    const windowMs = range === '1d' ? 86_400_000 : range === '7d' ? 7 * 86_400_000 : 30 * 86_400_000
    const cutoff = Date.now() - windowMs
    const calls = summary.recentCalls.filter(c => c.atMs >= cutoff)
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadTokens = 0
    let cacheWriteTokens = 0
    let totalTokens = 0
    let estimatedCostUsd = 0
    let okCalls = 0
    let codingPlanCalls = 0
    let codingPlanTokens = 0
    let redactedTotal = 0
    const pMap = new Map<string, UsageSummary['byProvider'][number]>()
    const mMap = new Map<string, UsageSummary['byModel'][number]>()
    for (const c of calls) {
      if (c.ok) okCalls += 1
      inputTokens += c.inputTokens
      outputTokens += c.outputTokens
      cacheReadTokens += c.cacheReadTokens
      cacheWriteTokens += c.cacheWriteTokens
      totalTokens += c.totalTokens
      estimatedCostUsd += c.estimatedCostUsd
      if (c.codingPlan) { codingPlanCalls += 1; codingPlanTokens += c.totalTokens }
      redactedTotal += c.redactedCount
      const pb = pMap.get(c.providerId) || { key: c.providerId, label: c.providerName, codingPlan: c.codingPlan, calls: 0, okCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, totalTokens: 0, estimatedCostUsd: 0 }
      pb.calls += 1; if (c.ok) pb.okCalls += 1; pb.inputTokens += c.inputTokens; pb.outputTokens += c.outputTokens; pb.cacheReadTokens += c.cacheReadTokens; pb.totalTokens += c.totalTokens; pb.estimatedCostUsd += c.estimatedCostUsd
      pMap.set(c.providerId, pb)
      const mb = mMap.get(c.model) || { key: c.model, label: c.model, codingPlan: c.codingPlan, calls: 0, okCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, totalTokens: 0, estimatedCostUsd: 0 }
      mb.calls += 1; if (c.ok) mb.okCalls += 1; mb.inputTokens += c.inputTokens; mb.outputTokens += c.outputTokens; mb.cacheReadTokens += c.cacheReadTokens; mb.totalTokens += c.totalTokens; mb.estimatedCostUsd += c.estimatedCostUsd
      mMap.set(c.model, mb)
    }
    const denom = inputTokens + cacheReadTokens
    return {
      totalCalls: calls.length,
      okCalls,
      failedCalls: calls.length - okCalls,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      cacheHitRate: denom > 0 ? cacheReadTokens / denom : 0,
      estimatedCostUsd,
      codingPlanCalls,
      codingPlanTokens,
      redactedTotal,
      byProvider: [...pMap.values()].sort((a, b) => b.totalTokens - a.totalTokens),
      byModel: [...mMap.values()].sort((a, b) => b.totalTokens - a.totalTokens),
      recentCalls: calls,
    }
  }, [range, summary])

  const quotaCards = useMemo(() => {
    const map = new Map<string, { id: string; label: string; codingPlan: boolean; totalTokens: number; calls: number; costUsd: number }>()
    for (const p of providers) {
      if (p.kind === 'local') continue
      map.set(p.id, { id: p.id, label: p.name, codingPlan: Boolean(p.coding_plan || p.kind === 'token_plan'), totalTokens: 0, calls: 0, costUsd: 0 })
    }
    for (const b of scopedSummary.byProvider) {
      const prev = map.get(b.key)
      map.set(b.key, {
        id: b.key,
        label: prev?.label || b.label,
        codingPlan: prev?.codingPlan || b.codingPlan,
        totalTokens: b.totalTokens,
        calls: b.calls,
        costUsd: b.estimatedCostUsd,
      })
    }
    return [...map.values()]
  }, [providers, scopedSummary.byProvider])

  const openQuotaEditor = (providerId: string, codingPlan: boolean) => {
    const existing = quotas[providerId]
    setEditingQuotaId(providerId)
    setQuotaTokensDraft(String(existing?.tokenLimit ?? (codingPlan ? 5_000_000 : 1_000_000)))
    setQuotaUsdDraft(String(existing?.usdLimit ?? (codingPlan ? 0 : 20)))
    setQuotaWindowDraft(existing?.windowLabel || (codingPlan ? tr('每 5 小时') : tr('每月')))
  }

  const saveQuotaEditor = async (providerId: string) => {
    try {
      const updated = await setProviderQuota({
        providerId,
        tokenLimit: Math.max(0, Number(quotaTokensDraft) || 0),
        usdLimit: Math.max(0, Number(quotaUsdDraft) || 0),
        windowLabel: quotaWindowDraft.trim() || tr('每月'),
      }, desktop)
      setQuotas(updated)
      setEditingQuotaId(null)
      onNotify('status', tr('已保存本机套餐/预算额度上限。'))
    } catch (error) {
      onNotify('error', error instanceof Error && error.message
        ? error.message
        : tr('保存配额上限失败。'))
    }
  }

  const maxProviderTokens = Math.max(1, ...scopedSummary.byProvider.map(b => b.totalTokens))
  const maxModelTokens = Math.max(1, ...scopedSummary.byModel.map(b => b.totalTokens))
  const successRate = scopedSummary.totalCalls > 0 ? Math.round((scopedSummary.okCalls / scopedSummary.totalCalls) * 100) : 100

  return (
    <div className="nomi-sec-stack" aria-label={tr("本地用量与费用统计")}>
      <div className="nomi-sec-header">
        <div>
          <h3>{tr("用量统计与套餐额度账本")}</h3>
          <p className="nomi-sec-desc">{tr("完全在本地统计每个套餐与模型的词元用量、缓存命中率、估算费用、预算水位与外发脱敏次数。")}</p>
        </div>
        <div className="nomi-header-actions">
          <button type="button" className="agent-connection-action" disabled={loading} onClick={() => void reload()}>
            <RefreshCw size={12} /> {tr("刷新")}
          </button>
          <button type="button" className="agent-connection-action danger" disabled={loading || summary.totalCalls === 0} onClick={() => void handleReset()}>
            {tr("清空账本")}
          </button>
        </div>
      </div>

      <div className="nomi-preset-tabs" role="tablist" aria-label={tr("统计时间范围")}>
        {([['all', tr('全部')], ['1d', tr('今日')], ['7d', tr('近 7 天')], ['30d', tr('近 30 天')]] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={range === key}
            className={`nomi-preset-tab${range === key ? ' is-active' : ''}`}
            onClick={() => setRange(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Nomi 4-Card KPI Grid */}
      <div className="nomi-usage-cards">
        <div className="nomi-usage-card">
          <span className="nomi-usage-label">{tr("总用量消耗")}</span>
          <strong className="nomi-usage-value">{formatTokenCount(scopedSummary.totalTokens)}</strong>
          <span className="nomi-usage-sub">
            {en
              ? `In ${formatTokenCount(scopedSummary.inputTokens)} · Out ${formatTokenCount(scopedSummary.outputTokens)}`
              : `输入 ${formatTokenCount(scopedSummary.inputTokens)} · 输出 ${formatTokenCount(scopedSummary.outputTokens)}`}
          </span>
        </div>
        <div className="nomi-usage-card">
          <span className="nomi-usage-label">{tr("提示词缓存命中率")}</span>
          <strong className="nomi-usage-value">{Math.round((scopedSummary.cacheHitRate || 0) * 100)}%</strong>
          <span className="nomi-usage-sub">
            {en
              ? `Cache read ${formatTokenCount(scopedSummary.cacheReadTokens)} tok`
              : `命中读取 ${formatTokenCount(scopedSummary.cacheReadTokens)} 词元`}
          </span>
        </div>
        <div className="nomi-usage-card">
          <span className="nomi-usage-label">{tr("调用次数与成功率")}</span>
          <strong className="nomi-usage-value">{en ? `${scopedSummary.totalCalls}` : `${scopedSummary.totalCalls} 次`}</strong>
          <span className="nomi-usage-sub">
            {en
              ? `OK ${scopedSummary.okCalls} · Failed ${scopedSummary.failedCalls} (${successRate}%)`
              : `成功 ${scopedSummary.okCalls} · 失败 ${scopedSummary.failedCalls}（${successRate}%）`}
          </span>
        </div>
        <div className="nomi-usage-card">
          <span className="nomi-usage-label">{tr("估算费用 / 套餐")}</span>
          <strong className="nomi-usage-value">${scopedSummary.estimatedCostUsd.toFixed(4)}</strong>
          <span className="nomi-usage-sub">
            {en
              ? `Plan calls ${scopedSummary.codingPlanCalls} · Redacted ${scopedSummary.redactedTotal}`
              : `套餐调用 ${scopedSummary.codingPlanCalls} 次 · 脱敏 ${scopedSummary.redactedTotal} 处`}
          </span>
        </div>
      </div>

      {/* Nomi Quota & Budget Cards Grid */}
      {quotaCards.length > 0 && (
        <div className="settings-card nomi-card">
          <div className="nomi-card-title"><Gauge size={14} /> <span>{tr("套餐额度与预算水位卡片")}</span></div>
          <div className="nomi-quota-grid" aria-label={tr("套餐与预算额度卡片")}>
            {quotaCards.map(card => {
              const q = quotas[card.id]
              const tokenLimit = q?.tokenLimit ?? (card.codingPlan ? 5_000_000 : 0)
              const usdLimit = q?.usdLimit ?? 0
              const pct = tokenLimit > 0
                ? Math.min(100, Math.round((card.totalTokens / tokenLimit) * 100))
                : usdLimit > 0
                  ? Math.min(100, Math.round((card.costUsd / usdLimit) * 100))
                  : 0
              const level: 'ok' | 'mid' | 'high' = pct >= 90 ? 'high' : pct >= 70 ? 'mid' : 'ok'
              const isEditing = editingQuotaId === card.id
              return (
                <article key={card.id} className="nomi-quota-card">
                  <div className="nomi-quota-head">
                    <strong>{tr(card.label)}</strong>
                    <span className="nomi-preset-badge">{card.codingPlan ? 'Coding Plan' : 'API'}</span>
                    <button
                      type="button"
                      className="nomi-mini-btn"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => isEditing ? setEditingQuotaId(null) : openQuotaEditor(card.id, card.codingPlan)}
                    >
                      {isEditing ? (en ? 'Cancel' : '取消') : tr('设额度')}
                    </button>
                  </div>
                  <div className="nomi-quota-meta">
                    <span>
                      {q?.windowLabel || (card.codingPlan ? tr('套餐窗口') : tr('预算周期'))} · {en ? `${card.calls} calls` : `${card.calls} 次调用`}
                    </span>
                    <span>
                      {tokenLimit > 0
                        ? `${formatTokenCount(card.totalTokens)} / ${formatTokenCount(tokenLimit)} (${pct}%)`
                        : usdLimit > 0
                          ? `$${card.costUsd.toFixed(3)} / $${usdLimit.toFixed(2)} (${pct}%)`
                          : `${formatTokenCount(card.totalTokens)} ${en ? 'tok' : '词元'} · $${card.costUsd.toFixed(4)}`}
                    </span>
                  </div>
                  {(tokenLimit > 0 || usdLimit > 0) && (
                    <div className="nomi-usage-bar-track">
                      <div className={`nomi-usage-bar-fill is-level-${level}`} style={{ width: `${Math.max(3, pct)}%` }} />
                    </div>
                  )}
                  {isEditing && (
                    <div className="nomi-quota-editor">
                      <label>{en ? 'Period' : '周期'}<input value={quotaWindowDraft} onChange={e => setQuotaWindowDraft(e.target.value)} /></label>
                      <label>{en ? 'Token limit' : '词元上限'}<input type="number" min={0} value={quotaTokensDraft} onChange={e => setQuotaTokensDraft(e.target.value)} /></label>
                      <label>{en ? 'USD budget' : 'USD 预算'}<input type="number" min={0} step="0.5" value={quotaUsdDraft} onChange={e => setQuotaUsdDraft(e.target.value)} /></label>
                      <button type="button" className="nomi-btn-primary" style={{ minHeight: 26, padding: '2px 10px' }} onClick={() => void saveQuotaEditor(card.id)}>
                        {en ? 'Save limit' : '保存额度'}
                      </button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        </div>
      )}

      {scopedSummary.byProvider.length > 0 && (
        <div className="settings-card nomi-card">
          <div className="nomi-card-title"><span>{en ? 'By provider / plan' : '按供应商 / 套餐分布'}</span></div>
          <div className="nomi-usage-bars">
            {scopedSummary.byProvider.map(b => (
              <div key={b.key} className="nomi-usage-bar-row">
                <span className="nomi-usage-bar-name" title={tr(b.label)}>
                  {tr(b.label)}
                  {b.codingPlan && <span className="nomi-preset-badge" style={{ marginLeft: 4 }}>{tr("套餐")}</span>}
                </span>
                <div className="nomi-usage-bar-track">
                  <div className="nomi-usage-bar-fill" style={{ width: `${Math.max(4, Math.round((b.totalTokens / maxProviderTokens) * 100))}%` }} />
                </div>
                <span className="nomi-usage-bar-stat">
                  {formatTokenCount(b.totalTokens)} · {en ? `${b.calls} calls` : `${b.calls}次`} · ${b.estimatedCostUsd.toFixed(3)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {scopedSummary.byModel.length > 0 && (
        <div className="settings-card nomi-card">
          <div className="nomi-card-title"><span>{en ? 'By model' : '按模型分布'}</span></div>
          <div className="nomi-usage-bars">
            {scopedSummary.byModel.slice(0, 10).map(b => (
              <div key={b.key} className="nomi-usage-bar-row">
                <span className="nomi-usage-bar-name" title={tr(b.label)}>{tr(b.label)}</span>
                <div className="nomi-usage-bar-track">
                  <div className="nomi-usage-bar-fill is-secondary" style={{ width: `${Math.max(4, Math.round((b.totalTokens / maxModelTokens) * 100))}%` }} />
                </div>
                <span className="nomi-usage-bar-stat">
                  {formatTokenCount(b.totalTokens)} · {en ? `${b.calls} calls` : `${b.calls}次`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><span>{en ? `Recent calls (${scopedSummary.recentCalls.length})` : `最近调用记录 (${scopedSummary.recentCalls.length})`}</span></div>
        {scopedSummary.recentCalls.length === 0 ? (
          <p className="nomi-empty-note">
            {en
              ? 'No local model calls recorded in this time range. Send a chat message to record token and cost details here.'
              : '当前时间范围内暂无本地模型调用记录。发送一条 AI 设计对话后将自动在此记录词元与费用明细。'}
          </p>
        ) : (
          <ul className="nomi-recent-calls">
            {scopedSummary.recentCalls.slice(0, 15).map(call => (
              <li key={call.id}>
                <span className={`nomi-dot ${call.ok ? 'is-ok' : 'is-err'}`} />
                <span className="agent-saved-summary">
                  {call.providerName} / <code>{call.model}</code>
                  {call.fallbackFrom && <span className="nomi-badge-warn">{en ? ` Failover from ${call.fallbackFrom}` : ` 转移自 ${call.fallbackFrom}`}</span>}
                  {call.redactedCount > 0 && <span className="nomi-badge-info">{en ? ` Redacted ${call.redactedCount}` : ` 脱敏 ${call.redactedCount}`}</span>}
                  {call.error && <span className="nomi-badge-danger"> {call.error.slice(0, 60)}</span>}
                </span>
                <span className="nomi-usage-bar-stat">
                  {formatTokenCount(call.totalTokens)} · {call.durationMs}ms
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

// ============================================================================
// 3. External MCP Extensions Section (Nomi ExtensionsPanel MCP Tab)
// ============================================================================

export function McpExtensionsSection({
  servers,
  onRefresh,
  onNotify,
}: {
  servers: ExternalMcpServerView[]
  onRefresh: () => Promise<unknown>
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale, tr } = useAgentText()
  const en = locale === 'en'
  const desktop = desktopBridge()
  const [transport, setTransport] = useState<'http' | 'stdio'>('http')
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpCommand, setMcpCommand] = useState('')
  const [mcpArgs, setMcpArgs] = useState('')
  const [mcpTrust, setMcpTrust] = useState<'ask' | 'read-auto' | 'auto'>('read-auto')
  const [mcpJsonText, setMcpJsonText] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)

  const totalTools = servers.reduce((s, srv) => s + (srv.connected ? srv.tools.length : 0), 0)
  const connectedCount = servers.filter(s => s.connected).length

  const addServer = async () => {
    if (!desktop?.externalMcp || !mcpName.trim()) return
    const payload = transport === 'http'
      ? { name: mcpName.trim(), transport: 'http', url: mcpUrl.trim(), trustLevel: mcpTrust }
      : {
          name: mcpName.trim(),
          transport: 'stdio',
          command: mcpCommand.trim(),
          args: mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [],
          trustLevel: mcpTrust,
        }
    const res = await desktop.externalMcp.upsert(payload)
    if (res.status !== 'ok') { onNotify('error', refused(res, en)); return }
    setMcpName('')
    setMcpUrl('')
    setMcpCommand('')
    setMcpArgs('')
    onNotify('status', en ? `Added external MCP server “${payload.name}”.` : `已添加外部 MCP 服务器「${payload.name}」。`)
    await onRefresh()
  }

  const importJson = async () => {
    if (!desktop?.externalMcp || !mcpJsonText.trim()) return
    const res = await desktop.externalMcp.importJson({ json: mcpJsonText })
    if (res.status !== 'ok') { onNotify('error', refused(res, en)); return }
    setMcpJsonText('')
    onNotify('status', en
      ? `Imported ${res.count} external MCP server(s): ${res.imported.join(', ')}`
      : `已导入 ${res.count} 个外部 MCP 服务器：${res.imported.join('、')}`)
    await onRefresh()
  }

  const toggleConnect = async (srv: ExternalMcpServerView) => {
    if (!desktop?.externalMcp) return
    const res = srv.connected
      ? await desktop.externalMcp.disconnect({ name: srv.name })
      : await desktop.externalMcp.connect({ name: srv.name })
    if (res.status !== 'ok') { onNotify('error', refused(res, en)); return }
    await onRefresh()
  }

  const updateTrust = async (srv: ExternalMcpServerView, trustLevel: 'ask' | 'read-auto' | 'auto') => {
    if (!desktop?.externalMcp?.setTrust) return
    const res = await desktop.externalMcp.setTrust({ name: srv.name, trustLevel })
    if (res.status !== 'ok') { onNotify('error', refused(res, en)); return }
    await onRefresh()
  }

  const toggleAutoConnect = async (srv: ExternalMcpServerView) => {
    if (!desktop?.externalMcp?.setTrust) return
    await desktop.externalMcp.setTrust({ name: srv.name, autoConnect: !srv.autoConnect })
    await onRefresh()
  }

  const removeServer = async (name: string) => {
    if (!desktop?.externalMcp) return
    await desktop.externalMcp.remove({ name })
    await onRefresh()
  }

  return (
    <div className="nomi-sec-stack" aria-label={tr("外部 MCP 服务器管理")}>
      <div className="nomi-sec-header">
        <div>
          <h3>{en ? 'MCP Servers & Tool Extensions' : 'MCP 服务器与工具扩展'}</h3>
          <p className="nomi-sec-desc">
            {en
              ? 'Alongside the 147 built-in Design API + Figma Facade tools, mount local stdio or HTTP MCP servers with per-server trust levels.'
              : '除内置 147 项设计接口与 Figma 适配工具外，可挂载本地 stdio 或 HTTP MCP 服务器，并按信任等级分级授权。'}
          </p>
        </div>
      </div>

      <div className="nomi-stats-bar">
        <div className="nomi-stat-cell"><span>{en ? 'Built-in Design MCP' : '内置设计 MCP'}</span><strong>{en ? '147+ tools' : '147+ 工具'}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'External servers' : '外部服务器'}</span><strong>{servers.length}</strong></div>
        <div className="nomi-stat-cell"><span>{tr("已连接")}</span><strong>{connectedCount}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Active external tools' : '外部活跃工具'}</span><strong>{totalTools}</strong></div>
      </div>

      {!desktop?.externalMcp ? (
        <div className="settings-card nomi-card">
          <p className="nomi-empty-note">
            {en
              ? 'External stdio / HTTP MCP servers run in the Electron desktop host. Manage external MCP servers in the desktop app; the 147 built-in Design API tools are ready in all modes.'
              : '外部 stdio / HTTP MCP 托管运行在 Electron 桌面主进程中，请在桌面端管理外部 MCP 服务器；内置 147 项设计接口工具已在所有模式就绪。'}
          </p>
        </div>
      ) : (
        <>
          {servers.length > 0 && (
            <div className="settings-card nomi-card">
              <div className="nomi-card-title"><Plug size={14} /> <span>{en ? `Configured external MCP (${connectedCount}/${servers.length})` : `已配置外部 MCP (${connectedCount}/${servers.length})`}</span></div>
              <ul aria-label={tr("外部 MCP 服务器列表")}>
                {servers.map(srv => (
                  <li key={srv.name} className={srv.connected ? 'is-active' : undefined} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <span className="agent-saved-summary">
                        <span className={`nomi-dot ${srv.connected ? 'is-ok' : srv.error ? 'is-err' : 'is-idle'}`} />
                        {srv.name} · <code>{srv.transport}</code> · {srv.connected ? (en ? `Connected (${srv.tools.length} tools)` : `已连接 (${srv.tools.length} 工具)`) : srv.status === 'connecting' ? (en ? 'Connecting…' : '正在连接…') : srv.error || tr('未连接')}
                      </span>
                      <span className="agent-saved-actions">
                        <AppSelect<'ask' | 'read-auto' | 'auto'>
                          ariaLabel={en ? `${srv.name} trust level` : `${srv.name} 信任级别`}
                          value={srv.trustLevel}
                          onChange={next => void updateTrust(srv, next)}
                          options={[
                            { value: 'ask', label: en ? 'Ask every time (ask)' : '每次确认 (ask)' },
                            { value: 'read-auto', label: en ? 'Read auto (read-auto)' : '只读自动 (read-auto)' },
                            { value: 'auto', label: en ? 'Trust all (auto)' : '全部信任 (auto)' },
                          ]}
                        />
                        <label className="nomi-inline-check" style={{ fontSize: 11 }}>
                          <input type="checkbox" checked={Boolean(srv.autoConnect)} onChange={() => void toggleAutoConnect(srv)} />
                          <span>{en ? 'Auto-connect' : '自动连'}</span>
                        </label>
                        {srv.tools.length > 0 && (
                          <button type="button" className="agent-connection-action" onClick={() => setExpanded(expanded === srv.name ? null : srv.name)}>
                            {en ? `Tools (${srv.tools.length})` : `工具 (${srv.tools.length})`}
                          </button>
                        )}
                        <button type="button" className="agent-connection-action" onClick={() => void toggleConnect(srv)}>
                          {srv.connected ? tr('断开') : tr('连接')}
                        </button>
                        <button type="button" className="agent-connection-action danger" onClick={() => void removeServer(srv.name)}>{tr("删除")}</button>
                      </span>
                    </div>
                    {expanded === srv.name && srv.tools.length > 0 && (
                      <div className="nomi-mcp-tools-drawer">
                        {srv.tools.map(t => (
                          <div key={t.name} className="nomi-mcp-tool-pill">
                            <code>{t.name}</code>
                            <span className={t.danger === 'safe' ? 'nomi-badge-ok' : 'nomi-badge-warn'}>
                              {t.danger === 'safe' ? tr('只读安全') : tr('写入敏感')}
                            </span>
                            {t.description && <span className="nomi-muted-small">{t.description.slice(0, 90)}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="settings-card nomi-card">
            <div className="nomi-card-title"><span>{en ? 'Add External MCP Server' : '添加外部 MCP 服务器'}</span></div>
            <div className="nomi-preset-tabs" style={{ marginBottom: 8 }}>
              <button type="button" className={`nomi-preset-tab${transport === 'http' ? ' is-active' : ''}`} onClick={() => setTransport('http')}>Streamable HTTP</button>
              <button type="button" className={`nomi-preset-tab${transport === 'stdio' ? ' is-active' : ''}`} onClick={() => setTransport('stdio')}>{en ? 'Local Stdio Process' : '本地 Stdio 进程'}</button>
            </div>
            <div className="agent-settings-grid">
              <label>{en ? 'Server name' : '服务器名称'}<input placeholder={tr("如 brand-tokens")} value={mcpName} onChange={e => setMcpName(e.target.value)} /></label>
              <label>
                {en ? 'Default trust level' : '默认信任级别'}
                <SettingsSelect
                  ariaLabel={en ? 'Default trust level' : '默认信任级别'}
                  value={mcpTrust}
                  options={[
                    { value: 'read-auto', label: en ? 'Read auto, confirm writes (recommended)' : '只读自动，写入确认 (推荐)' },
                    { value: 'ask', label: en ? 'Ask on every call' : '每次调用都确认' },
                    { value: 'auto', label: en ? 'Trust all automatically' : '完全信任自动执行' },
                  ]}
                  onChange={setMcpTrust}
                />
              </label>
              {transport === 'http' ? (
                <label className="is-wide">
                  HTTP MCP URL
                  <input placeholder="http://127.0.0.1:3845/mcp" value={mcpUrl} onChange={e => setMcpUrl(e.target.value)} />
                  <span className="nomi-muted-small">
                    {en
                      ? 'Allows public HTTP(S) or explicit local loopback (127.0.0.1 / localhost / [::1]); private LAN and metadata addresses remain blocked.'
                      : '允许公网 HTTP(S) 或显式本机回环地址（127.0.0.1 / localhost / [::1]）；内网段与元数据地址仍会被 SSRF 拦截。'}
                  </span>
                </label>
              ) : (
                <>
                  <label className="is-wide">{en ? 'Command' : '启动命令'}<input placeholder={en ? 'e.g. npx or node' : '如 npx 或 node'} value={mcpCommand} onChange={e => setMcpCommand(e.target.value)} /></label>
                  <label className="is-wide">{en ? 'Args (space-separated)' : '参数'}<input placeholder="-y @modelcontextprotocol/server-filesystem ." title="-y @modelcontextprotocol/server-filesystem ." value={mcpArgs} onChange={e => setMcpArgs(e.target.value)} /></label>
                </>
              )}
            </div>
            <div className="design-ai-actions">
              <button
                type="button"
                className="primary nomi-btn-primary"
                disabled={!mcpName.trim() || (transport === 'http' ? !mcpUrl.trim() : !mcpCommand.trim())}
                onClick={() => void addServer()}
              >
                {en ? 'Add MCP Server' : '添加 MCP 服务器'}
              </button>
            </div>
          </div>

          <div className="settings-card nomi-card">
            <div className="nomi-card-title"><span>{en ? 'Import Claude Desktop / Cursor / Nomi mcp.json' : '一键导入 Claude Desktop / Cursor / Nomi `mcp.json`'}</span></div>
            <textarea
              aria-label={tr("mcp.json 导入内容")}
              placeholder={'{"mcpServers":{"design-tokens":{"url":"http://127.0.0.1:3845/mcp"}}}'}
              value={mcpJsonText}
              onChange={e => setMcpJsonText(e.target.value)}
            />
            <div className="design-ai-actions">
              <button type="button" disabled={!mcpJsonText.trim()} onClick={() => void importJson()}>{en ? 'Import mcp.json' : '导入 mcp.json'}</button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

// ============================================================================
// 4. Skills (SKILL.md) Section with Create / Edit / Preview
// ============================================================================

export function SkillsSection({
  skills,
  onRefresh,
  onNotify,
}: {
  skills: SkillView[]
  onRefresh: () => Promise<unknown>
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale, tr } = useAgentText()
  const en = locale === 'en'
  const desktop = desktopBridge()
  const [editing, setEditing] = useState(false)
  const [previewSkill, setPreviewSkill] = useState<{ name: string; title: string; body: string } | null>(null)
  const [slug, setSlug] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState(() =>
    locale === 'en'
      ? '# Custom Design Skill\n\n## Steps\n1. Call `get_selection` to inspect the selected layers.\n2. Apply updates via `design_batch_apply`.\n3. Run `design_parallel_audit` to check contrast and grid alignment.'
      : '# 自定义设计技能\n\n## 工作步骤\n1. 先调用 `get_selection` 读取当前选中图层。\n2. 按照规范执行 `design_batch_apply`。\n3. 调用 `design_parallel_audit` 验证对比度与栅格对齐。',
  )

  const enabledCount = skills.filter(s => s.enabled).length
  const customCount = skills.filter(s => !s.builtin).length

  const toggleSkill = async (skill: SkillView) => {
    if (!desktop?.designSkills) return
    await desktop.designSkills.toggle({ name: skill.name, enabled: !skill.enabled })
    await onRefresh()
  }

  const openPreview = async (skill: SkillView) => {
    if (!desktop?.designSkills) return
    const res = await desktop.designSkills.load({ name: skill.name })
    if (res.status === 'ok' && res.skill.enabled) {
      setPreviewSkill({ name: res.skill.name, title: res.skill.title, body: res.skill.body })
    }
  }

  const saveCustomSkill = async () => {
    if (!desktop?.designSkills || !slug.trim() || !title.trim() || !body.trim()) return
    const res = await desktop.designSkills.save({
      name: slug.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
      title: title.trim(),
      description: description.trim() || title.trim(),
      body,
    })
    if (res.status !== 'ok') { onNotify('error', refused(res, en)); return }
    setEditing(false)
    setSlug('')
    setTitle('')
    setDescription('')
    onNotify('status', en ? `Saved custom design skill “${res.name}” (SKILL.md).` : `已保存自定义设计技能「${res.name}」（SKILL.md）。`)
    await onRefresh()
  }

  const removeCustomSkill = async (name: string) => {
    if (!desktop?.designSkills) return
    const res = await desktop.designSkills.remove({ name })
    if (res.status !== 'ok') { onNotify('error', refused(res, en)); return }
    if (previewSkill?.name === name) setPreviewSkill(null)
    onNotify('status', en ? `Deleted custom skill “${name}”.` : `已删除自定义技能「${name}」。`)
    await onRefresh()
  }

  return (
    <div className="nomi-sec-stack" aria-label={tr("设计技能 SKILL.md 管理")}>
      <div className="nomi-sec-header">
        <div>
          <h3>{en ? 'Design Skills (SKILL.md)' : '设计技能库（SKILL.md）'}</h3>
          <p className="nomi-sec-desc">
            {en ? (
              <>Standardized workflow playbooks loaded on demand via <code>design_skill_load</code> or activated in chat with <code>/skills</code>.</>
            ) : (
              <>标准化工作流指令：助手会在需要时自动加载对应技能，也可在对话中输入技能指令一键激活。</>
            )}
          </p>
        </div>
        {desktop?.designSkills && (
          <button type="button" className="primary nomi-btn-primary" onClick={() => setEditing(v => !v)}>
            <FilePlus2 size={13} /> {editing ? (en ? 'Hide editor' : '收起编辑器') : tr('新建 SKILL.md')}
          </button>
        )}
      </div>

      <div className="nomi-stats-bar">
        <div className="nomi-stat-cell"><span>{en ? 'Total skills' : '技能总数'}</span><strong>{skills.length}</strong></div>
        <div className="nomi-stat-cell"><span>{tr("已启用")}</span><strong>{enabledCount}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Built-in skills' : '内置技能'}</span><strong>{skills.length - customCount}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Custom skills' : '自定义技能'}</span><strong>{customCount}</strong></div>
      </div>

      {editing && desktop?.designSkills && (
        <div className="settings-card nomi-card">
          <div className="nomi-card-title"><Sparkles size={14} /> <span>{en ? 'Write Custom SKILL.md' : '编写自定义 SKILL.md'}</span></div>
          <div className="agent-settings-grid">
            <label>{en ? 'Skill slug' : '技能标识（英文 slug）'}<input aria-label={tr("技能标识")} placeholder={tr("如 brand-poster")} value={slug} onChange={e => setSlug(e.target.value)} /></label>
            <label>{en ? 'Display title' : '显示标题'}<input aria-label={tr("技能标题")} placeholder={tr("如 品牌海报排版规范")} value={title} onChange={e => setTitle(e.target.value)} /></label>
            <label className="is-wide">{en ? 'Short description' : '简短描述'}<input aria-label={tr("技能描述")} placeholder={tr("告诉 AI 什么时候应调用这项技能")} value={description} onChange={e => setDescription(e.target.value)} /></label>
            <label className="is-wide">
              {en ? 'SKILL.md body (Markdown)' : 'SKILL.md 正文（Markdown）'}
              <textarea aria-label={tr("技能正文")} style={{ minHeight: 110 }} value={body} onChange={e => setBody(e.target.value)} />
            </label>
          </div>
          <div className="design-ai-actions">
            <button type="button" className="primary nomi-btn-primary" disabled={!slug.trim() || !title.trim() || !body.trim()} onClick={() => void saveCustomSkill()}>
              {en ? 'Save SKILL.md' : '保存 SKILL.md'}
            </button>
          </div>
        </div>
      )}

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><span>{en ? 'Installed skills' : '已安装技能列表'}</span></div>
        {skills.length === 0 ? (
          <p className="nomi-empty-note">{en ? 'No SKILL.md skills are mounted in this environment.' : '当前环境暂无已挂载的 SKILL.md 技能。'}</p>
        ) : (
          <ul aria-label={tr("设计技能列表")}>
            {skills.map(skill => (
              <li key={skill.name} className={skill.enabled ? 'is-active' : undefined}>
                <span className="agent-saved-summary">
                  {skill.title} (<code>{skill.name}</code>)
                  <span className="nomi-preset-badge" style={{ marginLeft: 6 }}>{skill.builtin ? tr('内置') : tr('自定义')}</span>
                  <div className="nomi-muted-small">{skill.description}</div>
                </span>
                <span className="agent-saved-actions">
                  <button type="button" className="agent-connection-action" disabled={!skill.enabled} onClick={() => void openPreview(skill)}>
                    <Eye size={12} /> {en ? 'Preview' : '预览'}
                  </button>
                  <button type="button" className="agent-connection-action" onClick={() => void toggleSkill(skill)}>
                    {skill.enabled ? tr('已启用') : tr('已停用')}
                  </button>
                  {!skill.builtin && (
                    <button type="button" className="agent-connection-action danger" onClick={() => void removeCustomSkill(skill.name)}>
                      {tr("删除")}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {previewSkill && skills.some(skill => skill.name === previewSkill.name && skill.enabled) && (
        <div className="settings-card nomi-card">
          <div className="nomi-card-title" style={{ justifyContent: 'space-between' }}>
            <span>{en ? `SKILL.md preview: ${previewSkill.title}` : `SKILL.md 预览：${previewSkill.title}`} (<code>{previewSkill.name}</code>)</span>
            <button type="button" className="agent-connection-action" onClick={() => setPreviewSkill(null)}>{en ? 'Close' : '关闭'}</button>
          </div>
          <pre className="nomi-tool-pre" style={{ maxHeight: 240 }}>{previewSkill.body}</pre>
        </div>
      )}
    </div>
  )
}

// ============================================================================
// 4b. Reusable Workflow Template Library (#5868)
// ============================================================================

export function TemplatesSection({
  editor,
  skills,
  onNotify,
}: {
  editor?: Editor
  skills: SkillView[]
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale } = useAgentText()
  const en = locale === 'en'
  const [templates, setTemplates] = useState<WorkflowTemplate[]>(() => listWorkflowTemplates())
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [promptBlueprint, setPromptBlueprint] = useState('')
  const [skillName, setSkillName] = useState('')
  const [libraryIds, setLibraryIds] = useState<string[]>([])
  const [includeSkeleton, setIncludeSkeleton] = useState(true)

  useEffect(() => {
    setTemplates(listWorkflowTemplates())
    return subscribeWorkflowTemplates(() => setTemplates(listWorkflowTemplates()))
  }, [])

  const libraries = useMemo(
    () => editor ? listDocumentLibraries(editor.state.doc) : [],
    [editor, templates],
  )

  const saveTemplate = () => {
    if (!editor) {
      onNotify('error', en ? 'Open a document to save a workflow template.' : '请在打开设计文档后保存工作流模板。')
      return
    }
    try {
      const saved = captureWorkflowTemplate(editor, {
        name,
        description,
        promptBlueprint,
        skillName,
        libraryIds,
        includeSkeleton,
      })
      setName('')
      setDescription('')
      setPromptBlueprint('')
      setSkillName('')
      setLibraryIds([])
      setTemplates(listWorkflowTemplates())
      onNotify('status', en ? `Saved workflow template “${saved.name}” locally.` : `已保存本地工作流模板「${saved.name}」。`)
    } catch (failure) {
      const message = failure instanceof WorkflowTemplateError
        ? workflowTemplateErrorMessage(failure.code, locale)
        : failure instanceof Error ? failure.message : (en ? 'Could not save template.' : '保存模板失败。')
      onNotify('error', message)
    }
  }

  const applyTemplate = (template: WorkflowTemplate) => {
    if (!editor) {
      onNotify('error', en ? 'Open a document to apply a workflow template.' : '请在打开设计文档后套用工作流模板。')
      return
    }
    const outcome = applyWorkflowTemplate(editor, template)
    if (!outcome.ok) {
      onNotify('error', workflowTemplateErrorMessage(outcome.error ?? 'APPLY_FAILED', locale))
      return
    }
    requestAgentTemplate(outcome.promptBlueprint, outcome.skillName || undefined)
    const inserted = outcome.insertedRootIds.length
    const missing = outcome.missingLibraries
    const detail = [
      inserted > 0
        ? (en ? `inserted ${inserted} starting layer${inserted === 1 ? '' : 's'}` : `已插入 ${inserted} 个起始画板/图层`)
        : (en ? 'prompt and Make Kit applied' : '已套用提示词与 Make Kit'),
      missing.length
        ? (en ? `missing libraries: ${missing.join(', ')}` : `当前文档缺少设计库：${missing.join('、')}`)
        : '',
    ].filter(Boolean).join(' · ')
    onNotify('status', en ? `Applied template “${template.name}” — ${detail}.` : `已套用模板「${template.name}」— ${detail}。`)
  }

  const removeTemplate = (template: WorkflowTemplate) => {
    deleteWorkflowTemplate(template.id)
    setTemplates(listWorkflowTemplates())
    onNotify('status', en ? `Deleted template “${template.name}”.` : `已删除模板「${template.name}」。`)
  }

  const toggleLibrary = (id: string) => {
    setLibraryIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  }

  return (
    <div className="nomi-sec-stack" aria-label={en ? 'Workflow templates' : '工作流模板库'}>
      <div className="nomi-sec-header">
        <div>
          <h3>{en ? 'Workflow Templates' : '工作流模板库（Templates）'}</h3>
          <p className="nomi-sec-desc">
            {en
              ? 'Save a successful local design workflow as a reusable template: prompt blueprint, bound Make Kit/design skill, design libraries, and a starting canvas skeleton. Apply any template with one click; everything stays on this computer.'
              : '把一次成功的本地设计流程保存为可复用模板：提示词蓝图 + 绑定的 Make Kit/设计技能 + 设计库 + 起始画布骨架；一键套用，全部保存在本机。'}
          </p>
        </div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><LayoutTemplate size={14} /> <span>{en ? 'Save current workflow as template' : '保存当前流程为模板'}</span></div>
        <div className="agent-settings-grid">
          <label>{en ? 'Template name' : '模板名称'}<input aria-label={en ? 'Template name' : '模板名称'} maxLength={120} placeholder={en ? 'e.g. Product launch landing page' : '如：产品发布落地页'} value={name} onChange={e => setName(e.target.value)} /></label>
          <label>{en ? 'Description (optional)' : '说明（可选）'}<input aria-label={en ? 'Template description' : '模板说明'} maxLength={500} value={description} onChange={e => setDescription(e.target.value)} /></label>
          <label className="is-wide">
            {en ? 'Prompt blueprint' : '提示词蓝图'}
            <textarea aria-label={en ? 'Prompt blueprint' : '提示词蓝图'} maxLength={4000} style={{ minHeight: 84 }} placeholder={en ? 'Describe the repeatable workflow…' : '写下可复用的完整提示词与步骤…'} value={promptBlueprint} onChange={e => setPromptBlueprint(e.target.value)} />
          </label>
          <label>
            {en ? 'Bound Make Kit / design skill' : '绑定 Make Kit / 设计技能'}
            <input aria-label={en ? 'Bound Make Kit or design skill' : '绑定 Make Kit 或设计技能'} list="nomi-settings-template-skill-options" placeholder={en ? 'Optional skill name' : '可选技能名称'} value={skillName} onChange={e => setSkillName(e.target.value)} />
            <datalist id="nomi-settings-template-skill-options">
              {skills.map(skill => <option key={skill.name} value={skill.name}>{skill.title}</option>)}
            </datalist>
          </label>
          <label>
            {en ? 'Starting canvas skeleton' : '起始画布骨架'}
            <span className="nomi-inline-check">
              <input type="checkbox" aria-label={en ? 'Include starting canvas skeleton' : '包含起始画布骨架'} checked={includeSkeleton} onChange={e => setIncludeSkeleton(e.target.checked)} />
              <span>{en ? 'Capture current selection or page' : '捕获当前选区或当前页面'}</span>
            </span>
          </label>
        </div>
        {libraries.length > 0 && (
          <div className="nomi-template-libraries" aria-label={en ? 'Bound design libraries' : '绑定设计库'}>
            <span className="nomi-muted-small">{en ? 'Bound design libraries:' : '绑定设计库：'}</span>
            {libraries.map(library => (
              <label key={library.id} className="nomi-inline-check">
                <input type="checkbox" aria-label={library.name} checked={libraryIds.includes(library.id)} onChange={() => toggleLibrary(library.id)} />
                <span>{library.name}</span>
              </label>
            ))}
          </div>
        )}
        <div className="design-ai-actions">
          <button type="button" className="primary nomi-btn-primary" data-testid="settings-save-template" disabled={!editor || !name.trim() || !promptBlueprint.trim()} onClick={saveTemplate}>
            {en ? 'Save as template' : '保存为工作流模板'}
          </button>
        </div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><span>{en ? `Saved templates (${templates.length})` : `已保存模板 (${templates.length})`}</span></div>
        {templates.length === 0 ? (
          <p className="nomi-empty-note">{en ? 'No workflow templates yet. Save one above to reuse it with one click.' : '尚无工作流模板，请在上方保存，即可一键套用。'}</p>
        ) : (
          <ul className="nomi-template-list" aria-label={en ? 'Saved workflow templates' : '已保存工作流模板'}>
            {templates.map(template => (
              <li key={template.id} data-template-id={template.id}>
                <div className="nomi-template-item-body">
                  <strong>{template.name}</strong>
                  {template.description && <span className="nomi-muted-small">{template.description}</span>}
                  <span className="nomi-muted-small nomi-template-meta">{(en ? 'Prompt: ' : '提示词：') + template.promptBlueprint.slice(0, 100)}</span>
                  <span className="nomi-template-badges">
                    {template.makeKit.skillName && <span className="nomi-sys-badge">Skill · {template.makeKit.skillName}</span>}
                    {template.makeKit.libraries.map(library => <span key={library.id} className="nomi-sys-badge">Library · {library.name}</span>)}
                    {template.skeleton && <span className="nomi-sys-badge">{en ? `Skeleton · ${template.skeleton.roots.length} root` : `骨架 · ${template.skeleton.roots.length} 顶层`}</span>}
                  </span>
                </div>
                <span className="agent-saved-actions">
                  <button type="button" className="agent-connection-action" data-apply-template={template.id} aria-label={en ? `Apply template ${template.name}` : `套用模板 ${template.name}`} onClick={() => applyTemplate(template)}>
                    <Wand2 size={12} /> {en ? 'Apply' : '一键套用'}
                  </button>
                  <button type="button" className="agent-connection-action danger" data-delete-template={template.id} aria-label={en ? `Delete template ${template.name}` : `删除模板 ${template.name}`} onClick={() => removeTemplate(template)}>
                    <Trash2 size={12} /> {en ? 'Delete' : '删除'}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

// ============================================================================
// 5. Local Design Memory Section (Nomi MemoryPanel)
// ============================================================================

export function MemorySection({
  editor,
  onNotify,
}: {
  editor?: Editor
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale, tr } = useAgentText()
  const en = locale === 'en'
  const desktop = desktopBridge()
  const [enabled, setEnabled] = useState(true)
  const [items, setItems] = useState<DesignMemoryItem[]>([])
  const [stats, setStats] = useState<DesignMemoryStats>({ total: 0, enabledCount: 0, pinnedCount: 0, categories: 0 })
  const [filterCat, setFilterCat] = useState<'all' | DesignMemoryCategory>('all')
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [draftCat, setDraftCat] = useState<DesignMemoryCategory>('brand')
  const [draftPinned, setDraftPinned] = useState(false)

  const reload = useCallback(async () => {
    try {
      const res = await listDesignMemories(desktop)
      setEnabled(res.enabled)
      setItems(res.items)
      setStats(res.stats)
    } catch (error) {
      onNotify('error', error instanceof Error ? error.message : (en ? 'Design Memory could not be read.' : '设计记忆读取失败'))
    }
  }, [desktop, en, onNotify])

  useEffect(() => { void reload() }, [reload])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter(item => {
      if (filterCat !== 'all' && item.category !== filterCat) return false
      if (q && !item.content.toLowerCase().includes(q) && !item.category.includes(q)) return false
      return true
    })
  }, [items, filterCat, query])

  const handleExtractFromCanvas = async () => {
    if (!editor) return
    const extracted = extractDesignSystemFromCanvas(editor)
    if (!extracted.memoryItems.length) {
      onNotify('error', tr('当前画布暂无可提取的色板或排版图层。'))
      return
    }
    let added = 0
    for (const m of extracted.memoryItems) {
      const res = await addDesignMemory({ ...m, source: 'user' }, desktop)
      if (res.ok && !res.deduplicated) added += 1
    }
    onNotify('status', en
      ? `Extracted and saved ${added} design memories from “${extracted.docName}”.`
      : `已从画布「${extracted.docName}」提取并写入 ${added} 条品牌设计记忆。`)
    await reload()
  }

  const handleToggleMaster = async (next: boolean) => {
    setEnabled(await setDesignMemoryEnabled(next, desktop))
    onNotify('status', next ? tr('已启用本地长期设计记忆。') : tr('已暂停注入本地长期设计记忆。'))
  }

  const handleAdd = async () => {
    if (!draft.trim()) return
    const res = await addDesignMemory({ content: draft.trim(), category: draftCat, pinned: draftPinned, source: 'user' }, desktop)
    if (!res.ok) { onNotify('error', res.error); return }
    setDraft('')
    setDraftPinned(false)
    onNotify('status', res.deduplicated ? tr('该记忆已存在，已自动去重。') : tr('已写入本地设计记忆。'))
    await reload()
  }

  const handlePin = async (item: DesignMemoryItem) => {
    await updateDesignMemory({ id: item.id, pinned: !item.pinned }, desktop)
    await reload()
  }

  const handleToggleItem = async (item: DesignMemoryItem) => {
    await updateDesignMemory({ id: item.id, enabled: !item.enabled }, desktop)
    await reload()
  }

  const handleDelete = async (id: string) => {
    await removeDesignMemory(id, desktop)
    await reload()
  }

  const handleClear = async () => {
    await clearDesignMemories(desktop)
    onNotify('status', tr('已清空所有本地设计记忆。'))
    await reload()
  }

  return (
    <div className="nomi-sec-stack" aria-label={tr("本地设计记忆管理")}>
      <div className="nomi-sec-header">
        <div>
          <h3>{en ? 'Local Design Memory' : '本地设计记忆'}</h3>
          <p className="nomi-sec-desc">
            {en
              ? 'Remembers your brand colors, corner radii, type scale, and interaction preferences locally. Automatically rejects API keys and private keys.'
              : '持久记住您的品牌色、圆角规范、排版字号与交互偏好，纯本地存储，自动拒绝保存 API 密钥与私钥。'}
          </p>
        </div>
        <div className="nomi-header-actions">
          {editor && (
            <button type="button" className="agent-connection-action" onClick={() => void handleExtractFromCanvas()}>
              <Wand2 size={12} /> {en ? 'Extract from canvas' : '从当前画布提取'}
            </button>
          )}
          <label className="nomi-switch" title={tr("启用/暂停注入长期设计记忆")}>
            <input type="checkbox" aria-label={tr("启用设计记忆")} checked={enabled} onChange={e => void handleToggleMaster(e.target.checked)} />
            <span className="nomi-switch-track" />
          </label>
          {items.length > 0 && (
            <button type="button" className="agent-connection-action danger" onClick={() => void handleClear()}>
              {en ? 'Clear all' : '清空全部'}
            </button>
          )}
        </div>
      </div>

      {/* Nomi MemoryPanel 4-col Stats Bar */}
      <div className="nomi-stats-bar">
        <div className="nomi-stat-cell"><span>{en ? 'Total memories' : '记忆总数'}</span><strong>{stats.total}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Active' : '生效中'}</span><strong>{stats.enabledCount}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Pinned rules' : '置顶规则'}</span><strong>{stats.pinnedCount}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Categories' : '覆盖分类'}</span><strong>{stats.categories}</strong></div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><Brain size={14} /> <span>{en ? 'Add a long-term design preference' : '添加一条长期设计偏好'}</span></div>
        <div className="agent-settings-grid">
          <label className="is-wide">
            {en ? 'Memory content (e.g. Brand primary #C45425, 12px button radius, 8px grid)' : '记忆内容（例如：品牌主色 #C45425，按钮圆角统一 12px，使用 8px 栅格）'}
            <input
              aria-label={tr("新增设计记忆内容")}
              placeholder={tr("输入希望助手长期遵循的设计习惯或规范…")}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleAdd() } }}
            />
          </label>
          <label>
            {en ? 'Category' : '分类'}
            <SettingsSelect
              ariaLabel={tr("设计记忆分类")}
              value={draftCat}
              options={MEMORY_CATEGORIES.map(c => ({ value: c.key, label: tr(c.label) }))}
              onChange={setDraftCat}
            />
          </label>
          <label className="nomi-inline-check" style={{ alignSelf: 'end', paddingBottom: 6 }}>
            <input type="checkbox" checked={draftPinned} onChange={e => setDraftPinned(e.target.checked)} />
            <span>{en ? 'Pin (always inject into context first)' : '置顶（始终优先注入上下文）'}</span>
          </label>
        </div>
        <div className="design-ai-actions">
          <button type="button" className="primary nomi-btn-primary" disabled={!draft.trim()} onClick={() => void handleAdd()}>
            <Check size={12} /> {en ? 'Add memory' : '添加记忆'}
          </button>
        </div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-preset-toolbar">
          <div className="nomi-preset-tabs">
            <button type="button" className={`nomi-preset-tab${filterCat === 'all' ? ' is-active' : ''}`} onClick={() => setFilterCat('all')}>
              {en ? `All (${items.length})` : `全部 (${items.length})`}
            </button>
            {MEMORY_CATEGORIES.map(c => (
              <button key={c.key} type="button" className={`nomi-preset-tab${filterCat === c.key ? ' is-active' : ''}`} onClick={() => setFilterCat(c.key)}>
                {tr(c.label)}
              </button>
            ))}
          </div>
          <input
            type="search"
            className="nomi-preset-search"
            aria-label={tr("筛选设计记忆")}
            placeholder={tr("搜索记忆关键词…")}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.key !== 'Escape' || !query) return
              e.preventDefault()
              e.stopPropagation()
              setQuery('')
            }}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="nomi-empty-note">
            {en
              ? 'No matching design memories yet. Add one above or tell the assistant in chat: “Remember our primary color is #C45425”.'
              : '暂无匹配的设计记忆。您可以在此手动添加，或在对话中对助手说“记住我们的主色是 #C45425”。'}
          </p>
        ) : (
          <ul aria-label={tr("设计记忆列表")}>
            {filtered.map(item => (
              <li key={item.id} className={item.pinned ? 'is-active' : undefined}>
                <span className="agent-saved-summary" style={{ opacity: item.enabled ? 1 : 0.55 }}>
                  <span className="nomi-preset-badge" style={{ marginRight: 6 }}>{tr(categoryLabel(item.category))}</span>
                  {item.pinned && <span className="nomi-badge-info" style={{ marginRight: 6 }}>{tr("置顶")}</span>}
                  {item.content}
                </span>
                <span className="agent-saved-actions">
                  <button type="button" className="agent-connection-action" onClick={() => void handlePin(item)} title={tr("置顶/取消置顶")}>
                    <Pin size={11} /> {item.pinned ? tr('取消置顶') : tr('置顶')}
                  </button>
                  <button type="button" className="agent-connection-action" onClick={() => void handleToggleItem(item)}>
                    {item.enabled ? tr('已启用') : tr('已停用')}
                  </button>
                  <button type="button" className="agent-connection-action danger" onClick={() => void handleDelete(item.id)} aria-label={tr("删除记忆")}>
                    <Trash2 size={11} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

// ============================================================================
// 6. Local Design Knowledge Base Section (Nomi KnowledgePanel)
// ============================================================================

// Match the desktop knowledge host's document admission limit. Allow a
// bounded UTF-8 byte envelope before decoding, including a possible BOM.
const KNOWLEDGE_MAX_CHARS = 200_000
const KNOWLEDGE_MAX_FILE_BYTES = KNOWLEDGE_MAX_CHARS * 4 + 3

export function KnowledgeSection({
  editor,
  onNotify,
}: {
  editor?: Editor
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale, tr } = useAgentText()
  const en = locale === 'en'
  const desktop = desktopBridge()
  const [docs, setDocs] = useState<DesignKnowledgeDocView[]>([])
  const [stats, setStats] = useState<DesignKnowledgeStats>({ totalDocs: 0, enabledDocs: 0, totalChunks: 0, totalChars: 0 })
  const [title, setTitle] = useState('')
  const [tags, setTags] = useState('')
  const [content, setContent] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [hits, setHits] = useState<DesignKnowledgeHit[]>([])
  const [searched, setSearched] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const fileRead = useRef<FileReader | null>(null)
  const cancelFileRead = useCallback(() => {
    const previous = fileRead.current
    fileRead.current = null
    if (previous?.readyState === FileReader.LOADING) previous.abort()
  }, [])
  useEffect(() => cancelFileRead, [cancelFileRead])

  const reload = useCallback(async () => {
    try {
      const res = await listDesignKnowledge(desktop)
      setDocs(res.docs)
      setStats(res.stats)
    } catch (error) {
      onNotify('error', error instanceof Error ? error.message : (en ? 'Knowledge Base could not be read.' : '知识库读取失败'))
    }
  }, [desktop, en, onNotify])

  useEffect(() => { void reload() }, [reload])

  const handleExtractSpec = async () => {
    if (!editor) return
    const extracted = extractDesignSystemFromCanvas(editor)
    const res = await addDesignKnowledge(extracted.knowledgeDoc, desktop)
    if (!res.ok) { onNotify('error', res.error); return }
    onNotify('status', en
      ? `Generated “${res.doc.title}” from canvas with ${res.doc.chunkCount} offline search chunks.`
      : `已从画布生成《${res.doc.title}》并建立 ${res.doc.chunkCount} 个离线检索片段。`)
    await reload()
  }

  const handleAdd = async () => {
    if (!title.trim() || !content.trim()) return
    if (content.trim().length > KNOWLEDGE_MAX_CHARS) {
      onNotify('error', en ? 'The document exceeds 200,000 characters. Shorten it before adding.' : '文档超过 200,000 字符，请缩短后再加入。')
      return
    }
    cancelFileRead()
    const res = await addDesignKnowledge({ title: title.trim(), content: content.trim(), tags }, desktop)
    if (!res.ok) { onNotify('error', res.error); return }
    setTitle('')
    setTags('')
    setContent('')
    onNotify('status', en
      ? `Indexed spec document “${res.doc.title}” (${res.doc.chunkCount} offline chunks).`
      : `已索引规范文档「${res.doc.title}」（切分 ${res.doc.chunkCount} 个离线片段）。`)
    await reload()
  }

  const handleFileLoad = (file: File | undefined) => {
    if (!file) return
    cancelFileRead()
    if (file.size > KNOWLEDGE_MAX_FILE_BYTES) {
      onNotify('error', en ? 'The file exceeds the knowledge document byte limit; the draft was kept.' : '文件超过知识库文档字节上限，原草稿已保留。')
      return
    }
    const reader = new FileReader()
    fileRead.current = reader
    const readFailed = () => {
      if (fileRead.current !== reader) return
      fileRead.current = null
      onNotify('error', en ? 'The document could not be read; the draft was kept.' : '文档读取失败，原草稿已保留。')
    }
    reader.onerror = readFailed
    reader.onload = () => {
      if (fileRead.current !== reader) return
      if (typeof reader.result !== 'string') { readFailed(); return }
      fileRead.current = null
      if (reader.result.length > KNOWLEDGE_MAX_CHARS) {
        onNotify('error', en ? 'The document exceeds 200,000 characters; the draft was kept.' : '文档超过 200,000 字符，原草稿已保留。')
        return
      }
      setTitle(prev => prev || file.name.replace(/\.(md|markdown|txt|json)$/i, ''))
      setContent(reader.result)
    }
    try { reader.readAsText(file) } catch { readFailed() }
  }

  const handleSearch = async () => {
    if (!searchQuery.trim()) return
    setSearched(true)
    setHits(await searchDesignKnowledge(searchQuery.trim(), 5, desktop))
  }

  return (
    <div className="nomi-sec-stack" aria-label={tr("本地设计规范知识库")}>
      <div className="nomi-sec-header">
        <div>
          <h3>{en ? 'Local Design Knowledge Base' : '本地设计规范知识库'}</h3>
          <p className="nomi-sec-desc">
            {en
              ? 'Import Design System, brand manual, and component spec Markdown documents with zero cloud dependencies, offline chunking, and BM25 search.'
              : '导入团队设计系统、品牌手册、组件规范 Markdown 文档，零云端依赖离线切块与 BM25+中文双字检索。'}
          </p>
        </div>
        <div className="nomi-header-actions">
          {editor && (
            <button type="button" className="agent-connection-action" onClick={() => void handleExtractSpec()}>
              <Wand2 size={12} /> {en ? 'Generate spec from canvas' : '从画布生成规范'}
            </button>
          )}
          <button type="button" className="agent-connection-action" onClick={() => fileRef.current?.click()}>
            <Upload size={12} /> {en ? 'Import .md / .txt' : '导入 .md / .txt'}
          </button>
        </div>
        <HostFileInput
          ref={fileRef}
          accept=".md,.markdown,.txt,.json"
          hidden
          onFiles={files => { handleFileLoad(files[0]) }}
        />
      </div>

      <div className="nomi-stats-bar">
        <div className="nomi-stat-cell"><span>{en ? 'Documents' : '规范文档'}</span><strong>{stats.totalDocs}</strong></div>
        <div className="nomi-stat-cell"><span>{tr("已启用")}</span><strong>{stats.enabledDocs}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Offline chunks' : '离线切块'}</span><strong>{stats.totalChunks}</strong></div>
        <div className="nomi-stat-cell"><span>{en ? 'Indexed chars' : '索引字符'}</span><strong>{formatTokenCount(stats.totalChars)}</strong></div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><BookOpen size={14} /> <span>{en ? 'Add Design Spec Document' : '新增设计规范文档'}</span></div>
        <div className="agent-settings-grid">
          <label>{en ? 'Document title' : '文档标题'}<input aria-label={tr("知识库文档标题")} placeholder={tr("如：App 4.0 色彩与间距规范")} value={title} onChange={e => setTitle(e.target.value)} /></label>
          <label>{en ? 'Tags (comma-separated)' : '标签（逗号分隔）'}<input aria-label={tr("知识库标签")} placeholder="design-system, tokens, mobile" value={tags} onChange={e => setTags(e.target.value)} /></label>
          <label className="is-wide">
            {en ? 'Markdown spec content' : 'Markdown 规范正文'}
            <textarea
              aria-label={tr("知识库文档内容")}
              style={{ minHeight: 90 }}
              placeholder={en
                ? '# Color Tokens\nBrand primary #C45425...\n\n## Button Sizes\nPrimary button height 44px, radius 12px...'
                : '# 色彩规范\n品牌主色 #C45425...\n\n## 按钮尺寸\n主按钮高度 44px，圆角 12px...'}
              value={content}
              onChange={e => { cancelFileRead(); setContent(e.target.value) }}
            />
          </label>
        </div>
        <div className="design-ai-actions">
          <button type="button" className="primary nomi-btn-primary" disabled={!title.trim() || !content.trim()} onClick={() => void handleAdd()}>
            {en ? 'Add to Knowledge Base' : '加入本地知识库'}
          </button>
        </div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><Search size={14} /> <span>{en ? 'Offline BM25 Search Test' : '离线 BM25 检索测试'}</span></div>
        <div className="nomi-inline-search">
          <input
            type="search"
            aria-label={tr("检索本地知识库")}
            placeholder={tr("输入关键词测试检索命中（如：按钮高度 / 主色 / 间距）")}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleSearch() } }}
          />
          <button type="button" className="agent-connection-action" disabled={!searchQuery.trim()} onClick={() => void handleSearch()}>
            {en ? 'Search' : '检索'}
          </button>
        </div>
        {searched && (
          hits.length === 0 ? (
            <p className="nomi-empty-note" style={{ marginTop: 6 }}>
              {en ? 'No matching chunks found. Add and enable a spec document or try another keyword.' : '未命中相关片段，请先添加并启用规范文档或换个关键词。'}
            </p>
          ) : (
            <ul className="nomi-kb-hits" style={{ marginTop: 8 }}>
              {hits.map((hit, idx) => (
                <li key={`${hit.docId}-${idx}`}>
                  <div style={{ width: '100%' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                      <strong>{hit.title} · {hit.heading}</strong>
                      <span className="nomi-badge-ok">BM25 {hit.score}</span>
                    </div>
                    <div className="nomi-muted-small" style={{ whiteSpace: 'pre-wrap' }}>{hit.text.slice(0, 260)}</div>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><span>{en ? `Indexed documents (${docs.length})` : `已索引文档 (${docs.length})`}</span></div>
        {docs.length === 0 ? (
          <p className="nomi-empty-note">
            {en
              ? 'No design spec documents added yet. Enable the “KB” toggle below the chat input so the assistant retrieves matching chunks automatically.'
              : '尚未添加设计规范文档。开启对话底部的「知识库」开关后，助手会自动检索相关片段并严格遵循规范。'}
          </p>
        ) : (
          <ul aria-label={tr("知识库文档列表")}>
            {docs.map(doc => (
              <li key={doc.id} className={doc.enabled ? 'is-active' : undefined}>
                <span className="agent-saved-summary" style={{ opacity: doc.enabled ? 1 : 0.55 }}>
                  {doc.title} · {en ? `${doc.chunkCount} chunks · ${doc.charCount} chars` : `${doc.chunkCount} 片段 · ${doc.charCount} 字`}
                  {doc.tags.length > 0 && <span className="nomi-muted-small"> · #{doc.tags.join(' #')}</span>}
                  <div className="nomi-muted-small">{doc.preview}</div>
                </span>
                <span className="agent-saved-actions">
                  <button type="button" className="agent-connection-action" onClick={() => void toggleDesignKnowledge(doc.id, !doc.enabled, desktop).then(reload)}>
                    {doc.enabled ? tr('已启用') : tr('已停用')}
                  </button>
                  <button type="button" className="agent-connection-action danger" onClick={() => void removeDesignKnowledge(doc.id, desktop).then(reload)}>
                    {tr("删除")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

// Local Make Kits settings panel (canvas library + Markdown specs + local codebase).
export { MakeKitsSection } from './MakeKitsSection'
