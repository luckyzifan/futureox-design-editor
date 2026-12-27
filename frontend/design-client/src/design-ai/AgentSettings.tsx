/**
 * Local-First Multi-Section AI Settings Workbench for Futureox Design.
 *
 * Layout and multi-section architecture distilled from Cookieboty/nomi-ai
 * (`SettingsView`, `UsagePanel`, `PrivacyModeSettings`, `ExtensionsPanel`,
 * `MemoryPanel`, `KnowledgePanel`, MIT License, Copyright (c) 2026 Cookieboty
 * and contributors). Defaults to the `models` tab so all saved-connection and
 * provider-availability flows remain immediately accessible.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  BarChart3,
  BookOpen,
  Brain,
  Cpu,
  Image as ImageIcon,
  LayoutTemplate,
  Plug,
  Shield,
  Sparkles,
} from 'lucide-react'
import { agentAvailability, AGENT_CONNECTION_CHANGED } from './agent-availability'
import type { Editor } from '../engine'
import { desktopBridge, type DesktopResult } from '../desktop'
import {
  findModelMeta,
  findProviderPreset,
  formatTokenCount,
  PROTOCOL_OPTIONS,
  PROVIDER_PRESETS,
  searchProviderPresets,
  type ProviderPreset,
  type ProviderWire,
} from './provider-presets'
import {
  KnowledgeSection,
  McpExtensionsSection,
  MemorySection,
  RoutingPrivacySection,
  SkillsSection,
  TemplatesSection,
  UsageSection,
  type ExternalMcpServerView,
  type SkillView,
} from './SettingsSections'
import { DesignImageAssistant } from './DesignImageAssistant'
import { MakeKitsSection } from './MakeKitsSection'
import './design-agent.css'
import { AppSelect } from '../AppSelect'
import { useProfessionalDialogText } from '../professional-dialog-messages'
import { platformModifierText } from '../interface-messages'
import { shortcutPlatform } from '../shortcut-profiles'

export type AgentSettingsSectionId =
  | 'models'
  | 'routing'
  | 'usage'
  | 'mcp'
  | 'skills'
  | 'templates'
  | 'images'
  | 'image'
  | 'memory'
  | 'knowledge'
  | 'makeKits'

function refused(result: Exclude<DesktopResult, { status: 'ok' }>, en: boolean) {
  return result.status === 'cancelled' ? (en ? 'Cancelled' : '已取消') : result.message
}

type ProviderView = {
  id: string
  name: string
  kind: string
  model: string
  base_url: string
  active: boolean
  has_secret: boolean
  wire?: string
  preset_id?: string
  coding_plan?: boolean
  key_count?: number
  models?: string[]
}

type CcSwitch = {
  present?: boolean
  detail?: string
  providers?: Array<{ id: string; name: string; app_type: string; current: boolean; kind?: string; model?: string; has_secret?: boolean }>
}

const builtinIds = new Set(['local', 'grok', 'api', 'token-plan', 'ccswitch'])

function providerNameHash(value: string) {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    first ^= code
    first = Math.imul(first, 0x01000193)
    second ^= code + 0x9e37
    second = Math.imul(second, 0x85ebca6b)
    second = (second << 13) | (second >>> 19)
  }
  return `${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`
}

/** Stable host-valid provider id slug. Lossless ASCII slug names keep the
 * legacy slug; names whose normalization is lossy (spaces, punctuation,
 * non-ASCII, or > 24 chars) receive a deterministic hash suffix so distinct
 * names like "My-API" and "My API" never collide onto the same id. */
function customProviderSlug(name: string) {
  const normalized = name.trim().toLowerCase()
  if (!normalized) return 'custom'
  const ascii = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (/^[a-z0-9-]+$/.test(normalized) && ascii === normalized && ascii.length <= 24) return ascii
  const base = ascii.slice(0, 12).replace(/-$/g, '')
  return `${base ? `${base}-` : 'name-'}${providerNameHash(normalized)}`
}

function canDelete(provider: ProviderView) {
  return !builtinIds.has(provider.id)
}

export function AgentSettings({
  initialSection = 'models',
  editor,
}: {
  initialSection?: AgentSettingsSectionId
  editor?: Editor
} = {}) {
  const { locale, tr } = useProfessionalDialogText()
  const en = locale === 'en'
  const desktop = desktopBridge()
  const normalizeSection = (value: AgentSettingsSectionId): Exclude<AgentSettingsSectionId, 'image'> =>
    value === 'image' ? 'images' : value
  const [section, setSection] = useState<Exclude<AgentSettingsSectionId, 'image'>>(() => normalizeSection(initialSection))
  const [presetFilter, setPresetFilter] = useState<'all' | 'coding_plan' | 'vendor' | 'platform'>('all')
  const [presetQuery, setPresetQuery] = useState('')
  const [selectedPresetId, setSelectedPresetId] = useState('custom')
  const [kind, setKind] = useState<'api' | 'token_plan' | 'ccswitch'>('api')
  const [wire, setWire] = useState<ProviderWire>('openai_chat')
  const [name, setName] = useState(() => (locale === 'en' ? 'My API' : '我的 API'))
  const [baseUrl, setBaseUrl] = useState('')
  const [fullUrl, setFullUrl] = useState(false)
  const [model, setModel] = useState('')
  const [secret, setSecret] = useState('')
  const [extraSecrets, setExtraSecrets] = useState('')
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [probeDetail, setProbeDetail] = useState('')
  const [providers, setProviders] = useState<ProviderView[]>([])
  const [ccswitch, setCcswitch] = useState<CcSwitch | null>(null)
  const [mcpServers, setMcpServers] = useState<ExternalMcpServerView[]>([])
  const [skills, setSkills] = useState<SkillView[]>([])
  const [message, setMessage] = useState('')
  const [tone, setTone] = useState<'status' | 'local' | 'configured' | 'error' | 'pending'>('status')
  const [pending, setPending] = useState('')
  const pendingRef = useRef('')

  useEffect(() => {
    setSection(normalizeSection(initialSection))
  }, [initialSection])

  const visiblePresets = useMemo(
    () => searchProviderPresets(presetQuery, presetFilter, PROVIDER_PRESETS),
    [presetQuery, presetFilter],
  )

  const selectedPreset = useMemo(() => findProviderPreset(selectedPresetId), [selectedPresetId])

  const candidateModels = useMemo(() => {
    const merged = new Set<string>([...fetchedModels, ...(selectedPreset?.models || [])])
    return [...merged]
  }, [fetchedModels, selectedPreset])

  const draftProviderId = useMemo(() => {
    const slug = selectedPresetId !== 'custom'
      ? selectedPresetId.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'custom'
      : customProviderSlug(name)
    return `${kind}-${slug}`
  }, [kind, name, selectedPresetId])

  const matchingSavedProvider = useMemo(
    () => providers.find(provider => provider.id === draftProviderId),
    [providers, draftProviderId],
  )

  const notify = (nextTone: 'status' | 'error', text: string) => {
    setTone(nextTone)
    setMessage(text)
  }

  const refresh = async (announce = false) => {
    if (!desktop?.designAgent) {
      setTone('error')
      setMessage(en
        ? 'The desktop app connects to the local design assistant. Open Design Assistant in the desktop app to configure a model connection.'
        : '桌面版会连接本机设计助手。请从桌面应用打开设计助手并配置模型连接。')
      return null
    }
    try {
      const status = await desktop.designAgent.status()
      if (status.status !== 'ok') { setTone('error'); setMessage(refused(status, en)); return null }
      const availability = agentAvailability(status)
      if (announce) { setTone(availability.tone); setMessage(availability.text) }
      const next = status.providers || []
      setProviders(next)
      setCcswitch(status.ccswitch || null)
      if (desktop.externalMcp) {
        const mcpRes = await desktop.externalMcp.list().catch(() => null)
        if (mcpRes?.status === 'ok') setMcpServers((mcpRes.servers || []) as ExternalMcpServerView[])
      }
      if (desktop.designSkills) {
        const skillRes = await desktop.designSkills.list().catch(() => null)
        if (skillRes?.status === 'ok') setSkills(skillRes.skills || [])
      }
      window.dispatchEvent(new Event(AGENT_CONNECTION_CHANGED))
      return next
    } catch (error) {
      setTone('error')
      setMessage(error instanceof Error ? error.message : (en ? 'Failed to refresh assistant status.' : '刷新设计助手状态失败。'))
      return null
    }
  }
  useEffect(() => { void refresh(true) }, [])

  const applyPreset = (preset: ProviderPreset) => {
    setSelectedPresetId(preset.id)
    setKind(preset.codingPlan ? 'token_plan' : 'api')
    setWire(preset.wire)
    setName(locale === 'en' ? preset.nameEn : preset.name)
    setBaseUrl(preset.baseUrl)
    setModel(preset.defaultModel)
    setFullUrl(false)
    setFetchedModels(preset.models || [])
    setProbeDetail('')
  }

  const useSwitch = async (provider: { id: string; app_type: string; name: string }) => {
    if (pendingRef.current) return
    if (!desktop?.designAgent) {
      setTone('error')
      setMessage(en ? 'Select a CC Switch provider in the desktop app.' : '请在桌面版里选择 CC Switch 供应商。')
      return
    }
    pendingRef.current = 'ccswitch'
    setPending('ccswitch')
    try {
      const result = await desktop.designAgent.activate({ id: 'ccswitch', profile_id: `${provider.app_type}:${provider.id}` })
      if (result.status !== 'ok') { setTone('error'); setMessage(refused(result, en)); return }
      if (!await refresh()) return
      setTone('status')
      setMessage(en
        ? `Switched to CC Switch “${provider.name}”. Secrets remain in the CC Switch database.`
        : `已改用 CC Switch 的「${provider.name}」。密钥仍留在 CC Switch 数据库里。`)
    } catch (error) {
      setTone('error')
      setMessage(error instanceof Error ? error.message : (en ? 'Failed to switch CC Switch provider.' : '切换 CC Switch 供应商失败。'))
    } finally {
      pendingRef.current = ''
      setPending('')
    }
  }

  const probeCurrent = async () => {
    if (!desktop?.designAgent?.probe || pendingRef.current) return
    pendingRef.current = 'probe'; setPending('probe'); setProbeDetail(en ? 'Probing protocol endpoints and fetching models…' : '正在并行探测多协议端点与拉取模型…')
    try {
      const res = await desktop.designAgent.probe({
        providerId: draftProviderId,
        presetId: selectedPresetId !== 'custom' ? selectedPresetId : undefined,
        baseUrl: baseUrl.trim(),
        secret: secret.trim() || undefined,
        wire,
        model: model.trim() || undefined,
        fullUrl,
      })
      if (res.status !== 'ok') { setProbeDetail(refused(res, en)); return }
      const probe = res.probe as {
        ok?: boolean
        recommendedWire?: ProviderWire
        models?: Array<{ id: string }>
        detail?: string
      }
      if (probe.recommendedWire) setWire(probe.recommendedWire)
      if (Array.isArray(probe.models) && probe.models.length) {
        const ids = probe.models.map(m => m.id)
        setFetchedModels(ids)
        if (!model.trim()) setModel(ids[0])
      }
      setProbeDetail(probe.detail || (probe.ok ? (en ? 'Probe succeeded' : '探测通过') : (en ? 'Probe failed' : '探测未通过')))
    } catch (error) {
      const errText = error instanceof Error ? error.message : (en ? 'Probe failed.' : '探测失败。')
      setProbeDetail(errText)
      setTone('error')
      setMessage(errText)
    } finally { pendingRef.current = ''; setPending('') }
  }

  const fetchModelsNow = async () => {
    if (!desktop?.designAgent?.models || pendingRef.current) return
    pendingRef.current = 'models'; setPending('models'); setProbeDetail(en ? 'Fetching upstream model list…' : '正在拉取上游模型列表…')
    try {
      const res = await desktop.designAgent.models({
        providerId: draftProviderId,
        baseUrl: baseUrl.trim(),
        secret: secret.trim() || undefined,
        wire,
        fullUrl,
      })
      if (res.status !== 'ok') { setProbeDetail(refused(res, en)); return }
      const ids = (res.models || []).map(m => m.id)
      setFetchedModels(ids)
      if (ids.length && !model.trim()) setModel(ids[0])
      setProbeDetail(ids.length
        ? (en ? `Fetched ${ids.length} models. Click a chip below to fill it in.` : `已拉取 ${ids.length} 个模型，点击下方标签即可填入。`)
        : (en ? 'No models returned by the endpoint. Enter a model ID manually.' : '接口未返回模型列表，可手动输入模型 ID。'))
    } catch (error) {
      const errText = error instanceof Error ? error.message : (en ? 'Failed to fetch model list.' : '拉取模型列表失败。')
      setProbeDetail(errText)
      setTone('error')
      setMessage(errText)
    } finally { pendingRef.current = ''; setPending('') }
  }

  const save = async () => {
    if (pendingRef.current) return
    if (!desktop?.designAgent) {
      setTone('error')
      setMessage(en ? 'Save API, Token plan, or CC Switch connections in the desktop app.' : '请在桌面版里保存 API、Token plan 或 CC Switch。')
      return
    }
    pendingRef.current = 'save'
    setPending('save')
    try {
      const id = draftProviderId
      const parsedExtras = extraSecrets
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
      const trimmedSecret = secret.trim()
      const secrets = trimmedSecret ? [trimmedSecret, ...parsedExtras] : parsedExtras
      const payload: Record<string, unknown> = {
        id,
        name: name.trim(),
        kind,
        base_url: baseUrl.trim(),
        model: model.trim(),
        secret: trimmedSecret,
        wire,
      }
      if (secrets.length > 1 || parsedExtras.length > 0) payload.secrets = secrets
      if (selectedPresetId && selectedPresetId !== 'custom') payload.preset_id = selectedPresetId
      if (fullUrl) payload.full_url = true
      if (selectedPreset?.codingPlan) payload.coding_plan = true
      if (selectedPreset?.urls) payload.urls = selectedPreset.urls
      if (selectedPreset?.quirks) payload.quirks = selectedPreset.quirks
      if (candidateModels.length) payload.models = candidateModels.slice(0, 40)

      const result = await desktop.designAgent.upsert(payload)
      if (result.status !== 'ok') { setTone('error'); setMessage(refused(result, en)); return }
      setSecret('')
      setExtraSecrets('')
      const activated = await desktop.designAgent.activate({ id })
      if (activated.status !== 'ok') { setTone('error'); setMessage(refused(activated, en)); await refresh(); return }
      if (!await refresh()) return
      setTone('status')
      setMessage(en ? 'Saved to the local assistant. Secrets never appear in the list.' : '已保存到本机助手，密钥不会出现在列表里。')
    } catch (error) {
      setTone('error')
      setMessage(error instanceof Error ? error.message : (en ? 'Failed to save connection.' : '保存连接失败。'))
    } finally {
      pendingRef.current = ''
      setPending('')
    }
  }

  const useLocal = async () => {
    if (!desktop?.designAgent || pendingRef.current) return
    pendingRef.current = 'local'; setPending('local')
    try {
      const result = await desktop.designAgent.activate({ id: 'local' })
      if (result.status !== 'ok') { setTone('error'); setMessage(refused(result, en)); return }
      if (!await refresh()) return
      setTone('local')
      setMessage(en
        ? 'Switched to Local mode. No external model API key is required; built-in rules edit the canvas directly.'
        : '已改用本机模式。不需要外部模型密钥，一键出图由本机规则直接改画布。')
    } catch (error) {
      setTone('error')
      setMessage(error instanceof Error ? error.message : (en ? 'Failed to switch to local mode.' : '切换本机模式失败。'))
    } finally { pendingRef.current = ''; setPending('') }
  }

  const activateSaved = async (provider: ProviderView) => {
    if (!desktop?.designAgent || pendingRef.current || provider.active) return
    pendingRef.current = provider.id
    setPending(provider.id)
    try {
      const result = await desktop.designAgent.activate({ id: provider.id })
      if (result.status !== 'ok') { setTone('error'); setMessage(refused(result, en)); await refresh(); return }
      if (!await refresh()) return
      setTone('status')
      setMessage(en
        ? `Switched to “${provider.name}”. The next design chat will use this connection.`
        : `已改用「${provider.name}」。下一轮设计对话会打到这条连接。`)
    } catch (error) {
      setTone('error')
      setMessage(error instanceof Error ? error.message : (en ? 'Failed to switch connection.' : '切换连接失败'))
    } finally { pendingRef.current = ''; setPending('') }
  }

  const removeSaved = async (provider: ProviderView) => {
    if (!desktop?.designAgent || pendingRef.current || !canDelete(provider)) return
    pendingRef.current = provider.id
    setPending(provider.id)
    try {
      const result = await desktop.designAgent.remove({ id: provider.id })
      if (result.status !== 'ok') { setTone('error'); setMessage(refused(result, en)); await refresh(); return }
      const next = await refresh()
      if (!next) return
      const current = next.find(item => item.active)
      setTone('status')
      setMessage(provider.active
        ? (en
            ? `Deleted “${provider.name}”. Now using “${current?.name || 'Local assistant'}”.`
            : `已删除「${provider.name}」。当前使用「${current?.name || '本机助手'}」。`)
        : (en ? `Deleted “${provider.name}”.` : `已删除「${provider.name}」。`))
    } catch (error) {
      setTone('error')
      setMessage(error instanceof Error ? error.message : (en ? 'Failed to delete connection.' : '删除连接失败'))
    } finally { pendingRef.current = ''; setPending('') }
  }

  const codingPlanCount = PROVIDER_PRESETS.filter(p => p.codingPlan).length

  const navGroups: ReadonlyArray<{
    id: string
    group: string
    items: ReadonlyArray<{
      id: AgentSettingsSectionId
      label: string
      icon: typeof Cpu
      badge?: string
    }>
  }> = [
    {
      id: 'models-gateway',
      group: en ? 'Models & Gateway' : '模型与网关',
      items: [
        { id: 'models', label: en ? 'Models & Plans' : '模型与套餐', icon: Cpu, badge: providers.length ? String(providers.length) : undefined },
        { id: 'routing', label: en ? 'Routing & Privacy' : '路由与隐私', icon: Shield },
        { id: 'usage', label: en ? 'Usage & Cost' : '用量统计', icon: BarChart3 },
      ],
    },
    {
      id: 'extensions',
      group: en ? 'Extensions' : '能力扩展',
      items: [
        { id: 'mcp', label: en ? 'MCP Servers' : 'MCP 服务器', icon: Plug, badge: mcpServers.length ? `${mcpServers.filter(s => s.connected).length}/${mcpServers.length}` : undefined },
        { id: 'skills', label: en ? 'Design Skills' : '设计技能', icon: Sparkles, badge: skills.length ? String(skills.filter(s => s.enabled).length) : undefined },
        { id: 'templates', label: en ? 'Workflow Templates' : '工作流模板', icon: LayoutTemplate },
        { id: 'images', label: en ? 'Image AI' : '图像生成', icon: ImageIcon },
      ],
    },
    {
      id: 'local-knowledge',
      group: en ? 'Local Knowledge' : '本地知识',
      items: [
        { id: 'memory', label: en ? 'Design Memory' : '设计记忆', icon: Brain },
        { id: 'knowledge', label: en ? 'Knowledge Base' : '规范知识库', icon: BookOpen },
        { id: 'makeKits', label: en ? 'Make Kits' : 'Make Kits 套件', icon: BookOpen },
      ],
    },
  ]

  return (
    <div className="agent-settings nomi-settings-shell">
      <nav className="nomi-settings-nav" aria-label={en ? 'AI assistant settings navigation' : 'AI 助手设置导航'}>
        {navGroups.map(grp => (
          <div key={grp.id} className="nomi-nav-group">
            <div className="nomi-nav-group-label">{grp.group}</div>
            {grp.items.map(item => {
              const Icon = item.icon
              const active = section === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  data-settings-section={item.id}
                  aria-current={active ? 'page' : undefined}
                  className={`nomi-nav-item${active ? ' is-active' : ''}`}
                  onClick={() => setSection(normalizeSection(item.id))}
                >
                  <Icon size={14} className="nomi-nav-icon" />
                  <span className="nomi-nav-label">{item.label}</span>
                  {item.badge && <span className="nomi-nav-badge">{item.badge}</span>}
                </button>
              )
            })}
          </div>
        ))}
      </nav>

      <div className="nomi-settings-content">
        {message && <p role={tone === 'error' ? 'alert' : 'status'} data-agent-mode={tone} className="nomi-settings-banner">{tr(message)}</p>}

        {section === 'models' && (
          <div className="nomi-sec-stack">
            {!!providers.length && (
              <div className="settings-card">
                <h3>{tr('已保存的连接')}</h3>
                <ul className="agent-saved-list" aria-label={tr('已保存的连接')}>
                  {providers.map(provider => (
                    <li
                      key={provider.id}
                      className={provider.active ? 'is-active' : undefined}
                      onClick={() => { if (!provider.active && !pending) void activateSaved(provider) }}
                    >
                      <span className="agent-saved-summary">
                        {provider.active ? tr('使用中 · ') : ''}
                        {tr(provider.name)}
                        {provider.id === 'local' || provider.kind === 'local' ? '' : ` · ${provider.kind}`}
                        {' · '}{tr(provider.model)}
                        {provider.coding_plan ? ' · Coding Plan' : ''}
                        {provider.key_count && provider.key_count > 1 ? ` · ${provider.key_count} Keys` : ''}
                        {provider.has_secret ? tr(' · 已保存密钥') : ''}
                      </span>
                      <span className="agent-saved-actions">
                        <button
                          type="button"
                          className="agent-connection-action"
                          disabled={provider.active || pending !== ''}
                          aria-label={tr(provider.active ? `使用中：${provider.name}` : `用这条连接：${provider.name}`)}
                          onClick={event => { event.stopPropagation(); void activateSaved(provider) }}
                        >
                          {tr(provider.active ? '使用中' : '用这条连接')}
                        </button>
                        {canDelete(provider) && (
                          <button
                            type="button"
                            className="agent-connection-action danger"
                            disabled={pending !== ''}
                            aria-label={tr(`删除连接：${provider.name}`)}
                            onClick={event => { event.stopPropagation(); void removeSaved(provider) }}
                          >
                            {tr('删除')}
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="settings-card">
              <h3>
                {en
                  ? `${tr('模型连接')} (${PROVIDER_PRESETS.length - 1} official presets & ${codingPlanCount} Coding Plans)`
                  : `${tr('模型连接')}（支持 ${PROVIDER_PRESETS.length - 1} 种官方预设与 ${codingPlanCount} 种 Coding Plan 套餐）`}
              </h3>

              <div className="nomi-preset-toolbar">
                <div className="nomi-preset-tabs" role="tablist" aria-label={en ? 'Preset categories' : '预设分类'}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={presetFilter === 'all'}
                    className={`nomi-preset-tab${presetFilter === 'all' ? ' is-active' : ''}`}
                    onClick={() => setPresetFilter('all')}
                  >
                    {en ? `All (${PROVIDER_PRESETS.length})` : `全部 (${PROVIDER_PRESETS.length})`}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={presetFilter === 'coding_plan'}
                    className={`nomi-preset-tab${presetFilter === 'coding_plan' ? ' is-active' : ''}`}
                    onClick={() => setPresetFilter('coding_plan')}
                  >
                    {en ? `Coding Plans (${codingPlanCount})` : `Coding Plan 套餐 (${codingPlanCount})`}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={presetFilter === 'vendor'}
                    className={`nomi-preset-tab${presetFilter === 'vendor' ? ' is-active' : ''}`}
                    onClick={() => setPresetFilter('vendor')}
                  >
                    {en ? 'Model Vendors' : '模型厂商'}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={presetFilter === 'platform'}
                    className={`nomi-preset-tab${presetFilter === 'platform' ? ' is-active' : ''}`}
                    onClick={() => setPresetFilter('platform')}
                  >
                    {en ? 'Gateways / Local' : '聚合 / 本地'}
                  </button>
                </div>
                <input
                  type="search"
                  className="nomi-preset-search"
                  aria-label={en ? 'Search provider presets' : '搜索供应商预设'}
                  placeholder={en ? 'Search GLM / Bailian / DeepSeek / Kimi / Ollama…' : '搜索 GLM / 百炼 / DeepSeek / Kimi / Ollama…'}
                  value={presetQuery}
                  onChange={event => setPresetQuery(event.target.value)}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.key !== 'Escape') return
                    if (!presetQuery) return
                    event.preventDefault()
                    event.stopPropagation()
                    setPresetQuery('')
                  }}
                />
              </div>

              <div className="nomi-preset-grid" aria-label={en ? 'Provider and plan presets' : '供应商与套餐预设'}>
                {visiblePresets.map(preset => (
                  <button
                    key={preset.id}
                    type="button"
                    data-preset-id={preset.id}
                    className={`nomi-preset-card${selectedPresetId === preset.id ? ' is-selected' : ''}`}
                    onClick={() => applyPreset(preset)}
                  >
                    <span className="nomi-preset-head">
                      <span>{locale === 'en' ? preset.nameEn : preset.name}</span>
                      {preset.codingPlan ? (
                        <span className="nomi-preset-badge">{en ? 'Plan' : '套餐'}</span>
                      ) : !preset.requiresApiKey && preset.id !== 'custom' ? (
                        <span className="nomi-preset-badge">{en ? 'Local' : '本地'}</span>
                      ) : null}
                    </span>
                    {preset.hint && <span className="nomi-preset-hint">{locale === 'en' ? (preset.hintEn || preset.hint) : preset.hint}</span>}
                  </button>
                ))}
              </div>

              <div className="agent-settings-grid">
                <label>{tr('类型')}
                  <AppSelect<'api' | 'token_plan' | 'ccswitch'>
                    value={kind}
                    ariaLabel={tr('连接类型')}
                    triggerTestId="agent-kind"
                    menuTestId="agent-kind-menu"
                    minMenuWidth={200}
                    options={[
                      { value: 'api', label: 'API' },
                      { value: 'token_plan', label: 'Token plan / Coding Plan' },
                      { value: 'ccswitch', label: 'CC Switch' },
                    ]}
                    onChange={next => setKind(next)}
                  />
                </label>
                <label>{tr('名称')}
                  <input aria-label={tr('连接名称')} value={name} onChange={event => setName(event.target.value)} />
                </label>
                {/* Protocol and model need the full track: the protocol option
                    labels name the endpoint path, and the model placeholder
                    lists three ids. Both clipped mid-glyph when they owned
                    half of the ~120px column (#3029). */}
                <label className="is-wide">{tr('上游协议')}
                  <AppSelect<ProviderWire>
                    value={wire}
                    ariaLabel={tr('上游协议')}
                    triggerTestId="agent-wire"
                    menuTestId="agent-wire-menu"
                    minMenuWidth={340}
                    options={PROTOCOL_OPTIONS.map(opt => ({ value: opt.value, label: opt.label }))}
                    onChange={next => setWire(next)}
                  />
                </label>
                <label className="is-wide">{tr('模型')}
                  <input aria-label={tr('模型名')} placeholder={en ? 'e.g. glm-5.3 / deepseek-v4-pro / claude-sonnet-4-5' : '如 glm-5.3 / deepseek-v4-pro / claude-sonnet-4-5'} value={model} onChange={event => setModel(event.target.value)} />
                </label>
                <label className="is-wide">{tr('地址')}
                  <input aria-label={tr('接口地址')} placeholder={kind === 'ccswitch' ? 'http://127.0.0.1:15721/v1' : 'https://…/v1'} value={baseUrl} onChange={event => setBaseUrl(event.target.value)} />
                </label>
                <label className="is-wide">
                  {tr(kind === 'token_plan' ? '套餐令牌 / Coding Plan 密钥' : 'API 密钥')}
                  <input
                    aria-label={tr('密钥')}
                    type="password"
                    autoComplete="off"
                    placeholder={matchingSavedProvider?.has_secret ? (en ? 'Leave blank to keep saved key' : '留空则保留已保存的密钥') : undefined}
                    value={secret}
                    onChange={event => setSecret(event.target.value)}
                  />
                </label>
              </div>

              {candidateModels.length > 0 && (
                <div className="nomi-model-chips" aria-label={en ? 'Recommended and fetched models' : '推荐与已拉取模型'}>
                  {candidateModels.slice(0, 16).map(m => {
                    const meta = findModelMeta(selectedPresetId, m)
                    const tags = [
                      meta?.ctx ? formatTokenCount(meta.ctx) : '',
                      meta?.vision ? (en ? 'Vision' : '视觉') : '',
                      meta?.reasoning ? (en ? 'Reasoning' : '思考') : '',
                    ].filter(Boolean).join('·')
                    return (
                      <button
                        key={m}
                        type="button"
                        className={`nomi-model-chip${model === m ? ' is-active' : ''}`}
                        onClick={() => setModel(m)}
                      >
                        {m}{tags ? ` (${tags})` : ''}
                      </button>
                    )
                  })}
                </div>
              )}

              <details className="dialog-details" style={{ marginTop: 8 }}>
                <summary>{tr('高级选项（多密钥自动轮询 / 完整 URL）')}</summary>
                <div className="dialog-details-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label className="nomi-inline-check">
                    <input type="checkbox" checked={fullUrl} onChange={event => setFullUrl(event.target.checked)} />
                    <span>{en ? 'Full URL mode (send the endpoint verbatim without appending /chat/completions or /v1/messages)' : '完整 URL 模式（原样发送接口地址，不再自动拼接 /chat/completions 或 /v1/messages）'}</span>
                  </label>
                  <label>
                    {tr('备用 API 密钥池（每行一个，遇到 401/402/403/429 在首字前自动静默切换）')}
                    <textarea
                      aria-label={tr('备用密钥池')}
                      placeholder={tr('可选：每行填一个备用密钥')}
                      autoComplete="off"
                      spellCheck={false}
                      style={{ WebkitTextSecurity: 'discard' } as unknown as CSSProperties}
                      value={extraSecrets}
                      onChange={event => setExtraSecrets(event.target.value)}
                    />
                  </label>
                </div>
              </details>

              <div className="design-ai-actions">
                <button type="button" className="primary" disabled={pending !== ''} onClick={() => void save()}>{tr('保存并使用')}</button>
                {desktop?.designAgent?.probe && (
                  <button type="button" disabled={pending !== '' || !baseUrl.trim()} onClick={() => void probeCurrent()}>{tr('探测协议')}</button>
                )}
                {desktop?.designAgent?.models && (
                  <button type="button" disabled={pending !== '' || !baseUrl.trim()} onClick={() => void fetchModelsNow()}>{tr('拉取模型')}</button>
                )}
                <button type="button" disabled={pending !== ''} onClick={() => void useLocal()}>{tr('改用本机模式')}</button>
              </div>

              {matchingSavedProvider && (
                <p className="settings-help" data-overwrite-provider={matchingSavedProvider.id}>
                  {en
                    ? `Saving will overwrite existing connection “${matchingSavedProvider.name}” (${matchingSavedProvider.id}).`
                    : `保存将覆盖已有连接「${matchingSavedProvider.name}」（${matchingSavedProvider.id}）。`}
                </p>
              )}
              {probeDetail && <p role="status" className="settings-help">{probeDetail}</p>}
              <p className="settings-help">{tr('支持 OpenAI Chat / Responses、Anthropic Messages、Google Gemini 四种协议与全部主流 Coding Plan 套餐；密钥仅存于本机桌面端，支持多密钥自动故障转移。')}</p>
            </div>

            {ccswitch && (
              <details className="dialog-details" open={!!ccswitch.providers?.length}>
                <summary>CC Switch ({ccswitch.providers?.length ?? 0})</summary>
                <div className="dialog-details-body">
                  <p role="status">{locale === 'en' ? `CC Switch database ${ccswitch.present ? 'found' : 'not found'}.` : `CC Switch 数据库${ccswitch.present ? '已找到' : '未找到'}。`} {ccswitch.detail || ''}</p>
                  {!!ccswitch.providers?.length && (
                    <ul aria-label={tr('CC Switch 供应商')}>
                      {ccswitch.providers.map(provider => (
                        <li key={`${provider.app_type}:${provider.id}`} className={provider.current ? 'is-active' : undefined}>
                          <span>{provider.current ? tr('当前 · ') : ''}{provider.name} · {provider.kind || provider.app_type} · {provider.model || tr('未写模型')}{provider.has_secret ? tr(' · 已有密钥') : tr(' · 缺少可执行地址或密钥')}</span>
                          <button type="button" className="agent-connection-action" disabled={pending !== ''} onClick={() => void useSwitch(provider)}>{tr('用这条连接')}</button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </details>
            )}
          </div>
        )}

        {section === 'routing' && (
          <RoutingPrivacySection providers={providers} onNotify={notify} />
        )}

        {section === 'usage' && (
          <UsageSection providers={providers} onNotify={notify} />
        )}

        {section === 'mcp' && (
          <McpExtensionsSection servers={mcpServers} onRefresh={() => refresh(false)} onNotify={notify} />
        )}

        {section === 'skills' && (
          <SkillsSection skills={skills} onRefresh={() => refresh(false)} onNotify={notify} />
        )}

        {section === 'templates' && (
          <TemplatesSection editor={editor} skills={skills} onNotify={notify} />
        )}

        {section === 'images' && (
          <div className="nomi-sec-stack">
            <div className="settings-card">
              <h3>{en ? 'Image Generation & Layer Decomposition (Volcengine Seedream)' : '图像生成与图层分解（火山方舟 Seedream）'}</h3>
              {editor ? (
                <DesignImageAssistant editor={editor} bridge={desktop?.designAi} />
              ) : (
                <p role="status" className="settings-help">{en ? 'Open these settings in the desktop app to connect the image service to the active canvas.' : '请在桌面版设计中打开此设置，以便把图像服务连接到当前画布。'}</p>
              )}
              <p className="settings-help">{platformModifierText(en ? 'API keys remain only in desktop host settings and are never saved into documents; generated layers commit atomically with ⌘Z undo.' : '密钥只保存在桌面宿主设置中，不写入文档；生成结果以可编辑图层写入画布，可用 ⌘Z 撤销。', shortcutPlatform())}</p>
            </div>
          </div>
        )}

        {section === 'memory' && (
          <MemorySection editor={editor} onNotify={notify} />
        )}

        {section === 'knowledge' && (
          <KnowledgeSection editor={editor} onNotify={notify} />
        )}

        {section === 'makeKits' && (
          <MakeKitsSection editor={editor} onNotify={notify} />
        )}
      </div>
    </div>
  )
}
