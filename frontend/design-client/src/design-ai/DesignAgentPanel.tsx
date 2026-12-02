import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  Camera,
  ImagePlus,
  Loader2,
  Plug,
  Shield,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react'
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import { agentAvailability, AGENT_CONNECTION_CHANGED, type AgentAvailability } from './agent-availability'
import { applyAgentOperations, explainApplyFailure, type AgentFence } from './apply-operations'
import { assistantStatus, cancelTurn, requestTurn, snapshotContext, type AgentTurn } from './agent-client'
import { compareUserFile, sketchRoundTripGaps, type DesignGap } from './format-gap'
import type { AgentTargetDetail } from './target-event'
import {
  DesignMcpBridge,
  DesignToolGate,
  type ToolExecutionImage,
} from './mcp-tool-bridge'
import {
  runStreamingAgentTurn,
  type AgentToolRecord,
  type LlmMessage,
  type PermissionPrompt,
  type StreamUsage,
} from './agent-loop'
import {
  filterSlashCommands,
  parseSlashInput,
  resolveSlashCommand,
  SLASH_COMMANDS,
  type PermissionMode,
} from './slash-commands'
import { formatTokenCount } from './provider-presets'
import { MarkdownView } from './MarkdownView'
import { ReasoningBlock, ToolTimeline } from './ToolTimeline'
import { PermissionCard } from './PermissionCard'
import './design-agent.css'
import { useProfessionalDialogText } from '../professional-dialog-messages'

type SystemCardData = {
  title: string
  subtitle?: string
  metrics?: Array<{ label: string; value: string }>
  items?: Array<{ label: string; badge?: string; detail?: string }>
}

type Row = {
  id: string
  role: 'user' | 'agent' | 'plan' | 'tool' | 'system'
  text: string
  reasoning?: string
  tools?: AgentToolRecord[]
  images?: ToolExecutionImage[]
  systemCard?: SystemCardData
  status?: string
  provider?: string
  model?: string
  usage?: StreamUsage
  streaming?: boolean
}

type ProviderOption = {
  id: string
  name: string
  kind: string
  model: string
  active: boolean
  coding_plan?: boolean
  models?: string[]
}

type SavedSession = {
  id: string
  title: string
  rows: Row[]
  llmMessages: LlmMessage[]
  usage: StreamUsage
  updatedAt: number
}

const SESSION_STORAGE_KEY = 'futureox.design-agent.sessions.v1'
const MAX_STORED_SESSIONS = 12

function loadStoredSessions(): SavedSession[] {
  try {
    const raw = window.localStorage?.getItem(SESSION_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.slice(0, MAX_STORED_SESSIONS) : []
  } catch {
    return []
  }
}

function saveStoredSessions(sessions: SavedSession[]) {
  try {
    const compact = sessions.slice(0, MAX_STORED_SESSIONS).map(s => ({
      ...s,
      rows: s.rows.slice(-40).map(r => ({
        ...r,
        streaming: false,
        // Avoid filling localStorage with huge inline base64 screenshots
        images: undefined,
        tools: r.tools?.map(t => ({ ...t, images: undefined, output: t.output?.slice(0, 600) })),
      })),
      llmMessages: s.llmMessages.slice(-24).map(m => ({ ...m, images: undefined })),
    }))
    window.localStorage?.setItem(SESSION_STORAGE_KEY, JSON.stringify(compact))
  } catch {}
}

function rowsFrom(turn: AgentTurn, previous: Row[]): Row[] {
  const next = [...previous]
  for (const item of turn.items) {
    const type = String(item.type || '')
    const id = String(item.id || `${type}-${next.length}`)
    if (type === 'UserMessage') next.push({ id, role: 'user', text: String(item.text || '') })
    else if (type === 'Plan') next.push({ id, role: 'plan', text: String(item.text || '') })
    else if (type === 'AgentMessage') next.push({ id, role: 'agent', text: String(item.text || '') })
    else if (type === 'McpToolCall') next.push({ id, role: 'tool', text: `${item.tool} · ${item.status}`, status: String(item.status || '') })
  }
  return next
}

const PERMISSION_LABELS: Record<PermissionMode, { zh: string; en: string; desc: string }> = {
  plan: { zh: '规划', en: 'Plan', desc: '仅读取分析，不修改画布' },
  ask: { zh: '确认', en: 'Ask', desc: '读取自动执行，写入前弹窗确认' },
  auto: { zh: '自动', en: 'Auto', desc: '自动读写画布（支持单步撤销）' },
}

export default function DesignAgentPanel({ editor, desktop, onClose, endpoint, initial, onImport, active = true }: {
  editor: Editor
  desktop?: DesktopBridge | null
  onClose(): void
  endpoint?: string
  initial?: AgentTargetDetail | null
  onImport?: (file: File, mode: 'open' | 'append') => void
  active?: boolean
}) {
  const { locale, tr } = useProfessionalDialogText()
  const snapshot = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const [rows, setRows] = useState<Row[]>([])
  const [input, setInput] = useState(initial?.prompt || '')
  const [pinned, setPinned] = useState<string | null>(initial?.pageId ?? null)
  const pinnedDocument = useRef(editor.state.doc.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failurePrompt, setFailurePrompt] = useState<{ message: string; pageId: string } | null>(null)
  const [gaps, setGaps] = useState<DesignGap[]>([])
  const [gapLabel, setGapLabel] = useState('')
  const [actor, setActor] = useState('')
  const [availability, setAvailability] = useState<AgentAvailability | { tone: 'pending'; text: string } | null>(null)
  const [providers, setProviders] = useState<ProviderOption[]>([])
  const [selectedModel, setSelectedModel] = useState('')
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('auto')
  const [pendingPermission, setPendingPermission] = useState<PermissionPrompt | null>(null)
  const [attachments, setAttachments] = useState<ToolExecutionImage[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [mcpToolStats, setMcpToolStats] = useState({ active: 12, total: 147, externalConnected: 0 })
  const [sessionUsage, setSessionUsage] = useState<StreamUsage>({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() => loadStoredSessions())
  const [activeSkillNote, setActiveSkillNote] = useState('')

  const session = useRef(`page-${crypto.randomUUID()}`)
  const llmMessages = useRef<LlmMessage[]>([])
  const gateRef = useRef(new DesignToolGate())
  const bridgeRef = useRef<DesignMcpBridge | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const permResolverRef = useRef<((d: 'allow' | 'allow-session' | 'deny') => void) | null>(null)
  const history = useRef<string[]>([])
  const generation = useRef(0)
  const file = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const chosen = useRef<File | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const target = pinned && pinnedDocument.current === snapshot.doc.id ? pinned : snapshot.page
  const page = snapshot.doc.pages.find(item => item.id === target)
  const followingCurrent = target === snapshot.page
  const knownNodeIds = useMemo(() => new Set(Object.keys(snapshot.doc.nodes)), [snapshot.doc.nodes])
  const slashMatches = useMemo(() => filterSlashCommands(input), [input])
  const activeProvider = useMemo(() => providers.find(p => p.active), [providers])

  const getBridge = useCallback(() => {
    if (!bridgeRef.current) {
      bridgeRef.current = new DesignMcpBridge(editor, desktop)
    }
    return bridgeRef.current
  }, [editor, desktop])

  useEffect(() => {
    bridgeRef.current = new DesignMcpBridge(editor, desktop)
    const b = bridgeRef.current
    setMcpToolStats({
      active: b.activeTools(gateRef.current).length,
      total: b.allTools().length,
      externalConnected: b.getExternalServers().filter(s => s.connected).length,
    })
    void b.refreshExternalAndSkills().then(() => {
      if (bridgeRef.current === b) {
        setMcpToolStats({
          active: b.activeTools(gateRef.current).length,
          total: b.allTools().length,
          externalConnected: b.getExternalServers().filter(s => s.connected).length,
        })
      }
    }).catch(() => {})
  }, [editor, desktop])

  useEffect(() => {
    if (!active || !desktop?.designAgent) return undefined
    let live = true
    let request = 0
    const refresh = () => {
      const ticket = ++request
      setAvailability({ tone: 'pending', text: '正在连接本机设计助手…' })
      void desktop.designAgent!.status().then(result => {
        if (!live || ticket !== request) return
        setAvailability(agentAvailability(result))
        if (result.status === 'ok' && Array.isArray(result.providers)) {
          setProviders(result.providers as ProviderOption[])
          const current = result.providers.find(p => p.active)
          if (current?.model) setSelectedModel(prev => prev || current.model)
        }
      }).catch(failure => {
        if (live && ticket === request) setAvailability({ tone: 'error', text: failure instanceof Error ? failure.message : '设计助手不可用' })
      })
    }
    refresh()
    window.addEventListener(AGENT_CONNECTION_CHANGED, refresh)
    return () => { live = false; window.removeEventListener(AGENT_CONNECTION_CHANGED, refresh) }
  }, [active, desktop])

  const persistCurrentSession = useCallback((nextRows: Row[], nextUsage: StreamUsage) => {
    if (!nextRows.length) return
    const firstUser = nextRows.find(r => r.role === 'user')?.text || '设计对话'
    const entry: SavedSession = {
      id: session.current,
      title: firstUser.slice(0, 28),
      rows: nextRows,
      llmMessages: llmMessages.current,
      usage: nextUsage,
      updatedAt: Date.now(),
    }
    setSavedSessions(prev => {
      const next = [entry, ...prev.filter(s => s.id !== entry.id)].slice(0, MAX_STORED_SESSIONS)
      saveStoredSessions(next)
      return next
    })
  }, [])

  const selectCanvasNode = useCallback((nodeId: string) => {
    if (!editor.state.doc.nodes[nodeId]) return
    editor.select([nodeId])
  }, [editor])

  const captureCanvasAttachment = useCallback(async () => {
    const bridge = getBridge()
    const res = await bridge.executeTool('get_screenshot', { scale: 1 }, gateRef.current)
    if (res.ok && res.images?.length) {
      setAttachments(prev => [...prev, ...res.images!].slice(-4))
      return true
    }
    setError(res.error || '当前无法截取画布预览')
    return false
  }, [getBridge])

  const addImageFiles = useCallback((files: FileList | File[]) => {
    const arr = Array.from(files).filter(f => /^image\/(png|jpeg|webp|gif)$/i.test(f.type))
    for (const f of arr.slice(0, 4)) {
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAttachments(prev => [...prev, { mimeType: f.type || 'image/png', data: reader.result as string }].slice(-4))
        }
      }
      reader.readAsDataURL(f)
    }
  }, [])

  const pushSystemCard = useCallback((card: SystemCardData) => {
    setRows(current => [
      ...current,
      { id: `sys-${crypto.randomUUID()}`, role: 'system', text: card.title, systemCard: card },
    ])
  }, [])

  const executeSlashCommand = useCallback(async (raw: string): Promise<boolean> => {
    const parsed = parseSlashInput(raw)
    if (!parsed || !parsed.command) return false
    const cmd = resolveSlashCommand(parsed.command)
    if (!cmd) return false

    const bridge = getBridge()
    await bridge.refreshExternalAndSkills()

    if (cmd.name === 'new') {
      freshConversation()
      return true
    }

    if (cmd.name === 'help') {
      pushSystemCard({
        title: '斜杠命令（不消耗模型 Token）',
        items: SLASH_COMMANDS.map(c => ({
          label: `/${c.name}${c.argHint ? ` ${c.argHint}` : ''}`,
          detail: locale === 'en' ? c.descriptionEn : c.description,
        })),
      })
      return true
    }

    if (cmd.name === 'mcp') {
      const activeTools = bridge.activeTools(gateRef.current)
      const allTools = bridge.allTools()
      const ext = bridge.getExternalServers()
      setMcpToolStats({ active: activeTools.length, total: allTools.length, externalConnected: ext.filter(s => s.connected).length })
      pushSystemCard({
        title: 'MCP 工具与服务器状态',
        metrics: [
          { label: '已激活工具（按需门控）', value: `${activeTools.length} / ${allTools.length}` },
          { label: '内置 Design API', value: `${bridge.getDesignApiCount()} 项` },
          { label: '已解锁工具组', value: [...gateRef.current.unlockedGroups].join(', ') },
          { label: '外部 MCP 服务器', value: `${ext.filter(s => s.connected).length} / ${ext.length} 已连接` },
        ],
        items: [
          { label: 'futureox-figma-mcp', badge: '内置只读/截图', detail: 'get_selection · get_metadata · get_design_context · get_screenshot · search_design_system' },
          { label: 'futureox-design', badge: `${bridge.getDesignApiCount()} Ops`, detail: 'design_batch_apply · design_tool_search 按需解锁全部 Design API' },
          ...ext.map(s => ({
            label: s.name,
            badge: s.connected ? `已连接 · ${s.tools.length} 工具` : '未连接',
            detail: `信任级别：${s.trustLevel}`,
          })),
        ],
      })
      return true
    }

    if (cmd.name === 'context') {
      const activeTools = bridge.activeTools(gateRef.current)
      pushSystemCard({
        title: '当前设计上下文与用量',
        metrics: [
          { label: '文档 / 目标页', value: `${snapshot.doc.name} · ${page?.name || '未知'}` },
          { label: '当前选区', value: `${snapshot.selection.length} 个图层` },
          { label: '激活 MCP 工具', value: `${activeTools.length} / ${bridge.allTools().length}` },
          { label: '会话累计 Token', value: formatTokenCount(sessionUsage.totalTokens) },
        ],
      })
      return true
    }

    if (cmd.name === 'screenshot') {
      const ok = await captureCanvasAttachment()
      if (ok) {
        pushSystemCard({
          title: '已附着当前画布截图',
          subtitle: '可直接输入问题，支持视觉模型分析排版、配色与细节。',
        })
      }
      return true
    }

    if (cmd.name === 'mode') {
      const next = parsed.args.toLowerCase()
      if (next === 'plan' || next === 'ask' || next === 'auto') {
        setPermissionMode(next)
        pushSystemCard({
          title: `权限模式已切换为：${PERMISSION_LABELS[next].zh}`,
          subtitle: PERMISSION_LABELS[next].desc,
        })
      } else {
        pushSystemCard({
          title: `当前权限模式：${PERMISSION_LABELS[permissionMode].zh}`,
          items: (['plan', 'ask', 'auto'] as PermissionMode[]).map(m => ({
            label: `/mode ${m}`,
            badge: m === permissionMode ? '当前' : undefined,
            detail: PERMISSION_LABELS[m].desc,
          })),
        })
      }
      return true
    }

    if (cmd.name === 'model') {
      if (parsed.args) {
        setSelectedModel(parsed.args)
        pushSystemCard({
          title: `本会话模型已切换为 ${parsed.args}`,
          subtitle: activeProvider ? `当前连接：${activeProvider.name}` : undefined,
        })
      } else {
        pushSystemCard({
          title: '模型与连接',
          metrics: [
            { label: '当前连接', value: activeProvider?.name || '本机模式' },
            { label: '当前模型', value: selectedModel || activeProvider?.model || '本机规则' },
          ],
          items: providers.map(p => ({
            label: p.name,
            badge: p.active ? '使用中' : p.coding_plan ? 'Coding Plan' : p.kind,
            detail: p.model,
          })),
        })
      }
      return true
    }

    if (cmd.name === 'skills') {
      const list = bridge.getSkills()
      if (parsed.args) {
        const match = list.find(s => s.name === parsed.args || s.title.includes(parsed.args))
        if (match) {
          setActiveSkillNote(match.name)
          pushSystemCard({
            title: `已启用设计技能：${match.title} (${match.name})`,
            subtitle: `${match.description} — 下一条消息将自动指导助手遵循此技能规范。`,
          })
          return true
        }
      }
      pushSystemCard({
        title: `可用设计技能（${list.length}）`,
        subtitle: '输入 /skills <名称> 激活技能，或让助手按需调用 design_skill_load',
        items: list.map(s => ({
          label: s.name,
          badge: s.builtin ? '内置' : '自定义',
          detail: `${s.title} — ${s.description}`,
        })),
      })
      return true
    }

    return false
  }, [activeProvider, captureCanvasAttachment, getBridge, locale, page?.name, permissionMode, providers, pushSystemCard, selectedModel, sessionUsage.totalTokens, snapshot.doc.name, snapshot.selection.length])

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort()
    if (permResolverRef.current) {
      permResolverRef.current('deny')
      permResolverRef.current = null
      setPendingPermission(null)
    }
    void cancelTurn(desktop, endpoint, session.current)
  }, [desktop, endpoint])

  const canUseStreamingMcp = useCallback((useLocalRules?: boolean) => {
    if (useLocalRules) return false
    // Stay 100% compatible with local mode and test mocks without `stream`
    const isLocalMode = availability?.tone === 'local' || activeProvider?.kind === 'local'
    if (isLocalMode) return false
    if (desktop?.designAgent) {
      return typeof desktop.designAgent.stream === 'function' && typeof desktop.designAgent.onStreamEvent === 'function' && Boolean(activeProvider && activeProvider.kind !== 'local')
    }
    return Boolean(endpoint)
  }, [activeProvider, availability?.tone, desktop, endpoint])

  const send = async (message: string, pageId = target, options?: { useLocalRules?: boolean }) => {
    const text = message.trim()
    if (!text || busy) return

    // Intercept local `/` slash commands before hitting any LLM
    if (text.startsWith('/') && !options?.useLocalRules) {
      const handled = await executeSlashCommand(text)
      if (handled) {
        setInput('')
        return
      }
    }

    if (!editor.state.doc.pages.some(item => item.id === pageId)) {
      setError('指定的页面不在当前文档中')
      return
    }

    const ticket = generation.current
    const sessionId = session.current
    const pendingImages = [...attachments]
    const skillPrefix = activeSkillNote ? `[请先调用 design_skill_load 加载并遵循技能 "${activeSkillNote}"]\n` : ''
    const effectiveMessage = `${skillPrefix}${text}`

    setBusy(true)
    setError('')
    setFailurePrompt(null)
    setInput('')
    setAttachments([])
    if (activeSkillNote) setActiveSkillNote('')

    // Streaming live-MCP path for configured models
    if (canUseStreamingMcp(options?.useLocalRules)) {
      const userRowId = `user-${crypto.randomUUID()}`
      const agentRowId = `agent-${crypto.randomUUID()}`
      const controller = new AbortController()
      abortRef.current = controller

      setRows(current => [
        ...current,
        { id: userRowId, role: 'user', text, ...(pendingImages.length ? { images: pendingImages } : {}) },
        { id: agentRowId, role: 'agent', text: '', reasoning: '', tools: [], streaming: true },
      ])

      const bridge = getBridge()
      const updateAgentRow = (updater: (row: Row) => Row) => {
        if (ticket !== generation.current) return
        setRows(current => current.map(row => (row.id === agentRowId ? updater(row) : row)))
      }

      try {
        const result = await runStreamingAgentTurn({
          desktop,
          endpoint,
          sessionId,
          providerId: activeProvider?.id,
          model: selectedModel || activeProvider?.model || undefined,
          targetPageId: pageId,
          priorMessages: llmMessages.current,
          userMessage: effectiveMessage,
          images: pendingImages,
          bridge,
          gate: gateRef.current,
          permissionMode,
          signal: controller.signal,
          callbacks: {
            onMeta: meta => {
              if (ticket !== generation.current) return
              setActor(`执行者：${meta.provider} · ${meta.model}`)
              updateAgentRow(row => ({ ...row, provider: meta.provider, model: meta.model }))
            },
            onDelta: delta => {
              updateAgentRow(row => ({ ...row, text: row.text + delta }))
            },
            onReasoning: r => {
              updateAgentRow(row => ({ ...row, reasoning: (row.reasoning || '') + r }))
            },
            onToolUpdate: tool => {
              updateAgentRow(row => {
                const list = [...(row.tools || [])]
                const idx = list.findIndex(item => item.id === tool.id)
                if (idx >= 0) list[idx] = tool
                else list.push(tool)
                return { ...row, tools: list }
              })
              setMcpToolStats({
                active: bridge.activeTools(gateRef.current).length,
                total: bridge.allTools().length,
                externalConnected: bridge.getExternalServers().filter(s => s.connected).length,
              })
            },
            onUsage: usage => {
              updateAgentRow(row => ({ ...row, usage }))
            },
            requestPermission: prompt =>
              new Promise(resolve => {
                if (ticket !== generation.current) {
                  resolve('deny')
                  return
                }
                permResolverRef.current = resolve
                setPendingPermission(prompt)
              }),
          },
        })

        if (ticket !== generation.current) return
        llmMessages.current = result.messages
        history.current = [...history.current, text].slice(-12)

        const nextUsage: StreamUsage = {
          inputTokens: sessionUsage.inputTokens + result.usage.inputTokens,
          outputTokens: sessionUsage.outputTokens + result.usage.outputTokens,
          totalTokens: sessionUsage.totalTokens + result.usage.totalTokens,
        }
        setSessionUsage(nextUsage)

        if (!result.ok && result.error && !result.cancelled) {
          setError(result.error.message)
          setActor(assistantStatus(result.provider || 'api', result.error))
          setFailurePrompt({ message: text, pageId })
        }

        setRows(current => {
          const updated = current.map(row =>
            row.id === agentRowId
              ? {
                  ...row,
                  text: result.text || (result.cancelled ? '已停止生成。' : result.error?.message || row.text),
                  reasoning: result.reasoning || row.reasoning,
                  tools: result.tools,
                  usage: result.usage.totalTokens > 0 ? result.usage : row.usage,
                  streaming: false,
                }
              : row,
          )
          persistCurrentSession(updated, nextUsage)
          return updated
        })
      } catch (failure) {
        if (ticket !== generation.current) return
        const msg = failure instanceof Error ? failure.message : '设计助手失败'
        setError(msg)
        setFailurePrompt({ message: text, pageId })
        updateAgentRow(row => ({ ...row, text: row.text || msg, streaming: false }))
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        if (ticket === generation.current) setBusy(false)
      }
      return
    }

    // Legacy / local-rules synchronous turn path (preserves 100% of existing lifecycle & availability behavior)
    const context = snapshotContext(editor, pageId, text)
    const fence: AgentFence = { documentId: context.document_id, session: context.session, revision: context.revision }
    try {
      const turn = await requestTurn(desktop, endpoint, {
        session_id: sessionId,
        message: text,
        history: history.current,
        context,
        use_local_rules: options?.useLocalRules === true,
      })
      if (ticket !== generation.current) return
      history.current = [...history.current, text].slice(-12)
      if (turn.failure) {
        setActor(assistantStatus(turn.assistant, turn.failure))
        setError(turn.failure.message)
        setFailurePrompt({ message: text, pageId })
        setRows(current => rowsFrom(turn, current))
        return
      }
      if (turn.operations.length) {
        const applied = await applyAgentOperations(editor, turn.operations, turn.skills.includes('detail-adjust') ? '细节调整' : '一键出图', turn.mutationId, fence)
        if (ticket !== generation.current) return
        if (!applied.ok) {
          const reason = explainApplyFailure(applied.error)
          setError(reason)
          setActor('')
          setRows(current => [...current, { id: `user-${crypto.randomUUID()}`, role: 'user', text }, { id: `conflict-${crypto.randomUUID()}`, role: 'agent', text: reason }])
          return
        }
      }
      if (ticket !== generation.current) return
      setActor(assistantStatus(turn.assistant, null))
      setRows(current => rowsFrom(turn, current))
      const failed = !turn.operations.length ? turn.items.find(item => String(item.type) === 'McpToolCall' && String(item.status) === 'Failed') : undefined
      if (failed) setError(String(failed.error || turn.summary || '操作没有执行'))
      if (turn.targetPageId && editor.state.doc.pages.some(item => item.id === turn.targetPageId)) {
        pinnedDocument.current = editor.state.doc.id
        setPinned(turn.targetPageId)
      }
    } catch (failure) {
      if (ticket !== generation.current) return
      setError(failure instanceof Error ? failure.message : '设计助手失败')
    } finally {
      if (ticket === generation.current) setBusy(false)
    }
  }

  const appliedTarget = useRef<AgentTargetDetail | null>(null)
  useEffect(() => {
    if (!initial?.pageId || appliedTarget.current === initial) return
    appliedTarget.current = initial
    pinnedDocument.current = editor.state.doc.id
    if (!editor.state.doc.pages.some(item => item.id === initial.pageId)) {
      setPinned(initial.pageId)
      setError('指定的页面不在当前文档中')
      return
    }
    setPinned(initial.pageId)
    if (!initial.prompt) return
    if (initial.send === false) setInput(initial.prompt)
    else void send(initial.prompt, initial.pageId)
  }, [initial])

  const freshConversation = () => {
    const previous = session.current
    generation.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    if (permResolverRef.current) {
      permResolverRef.current('deny')
      permResolverRef.current = null
    }
    session.current = `page-${crypto.randomUUID()}`
    history.current = []
    llmMessages.current = []
    gateRef.current.reset()
    setRows([])
    setInput('')
    setActor('')
    setError('')
    setFailurePrompt(null)
    setPendingPermission(null)
    setAttachments([])
    setGaps([])
    setGapLabel('')
    setActiveSkillNote('')
    setSessionUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })
    setBusy(false)
    void cancelTurn(desktop, endpoint, previous)
  }

  const loadSession = (saved: SavedSession) => {
    if (busy) return
    generation.current += 1
    session.current = saved.id
    llmMessages.current = saved.llmMessages || []
    setRows(saved.rows || [])
    setSessionUsage(saved.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 })
    setError('')
    setFailurePrompt(null)
  }

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [rows, busy, pendingPermission])

  const compare = async () => {
    const selected = chosen.current
    if (!selected) { setError('先选择一个 .fig 或 .sketch 文件'); return }
    setBusy(true); setError('')
    try {
      const found = await compareUserFile(editor.state.doc, selected)
      setGaps(found); setGapLabel(selected.name)
    } catch (failure) { setError(failure instanceof Error ? failure.message : '比较失败') }
    finally { setBusy(false) }
  }
  const roundTrip = () => {
    setError('')
    try {
      const report = sketchRoundTripGaps(editor.state.doc)
      setGaps(report.gaps); setGapLabel('当前文档 Sketch 往返')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Sketch 导出失败') }
  }

  const cyclePermissionMode = () => {
    const order: PermissionMode[] = ['auto', 'ask', 'plan']
    const next = order[(order.indexOf(permissionMode) + 1) % order.length]
    setPermissionMode(next)
  }

  const switchProvider = async (providerId: string) => {
    if (!desktop?.designAgent || busy) return
    const res = await desktop.designAgent.activate({ id: providerId })
    if (res.status === 'ok') {
      const chosenProvider = providers.find(p => p.id === providerId)
      if (chosenProvider?.model) setSelectedModel(chosenProvider.model)
      window.dispatchEvent(new Event(AGENT_CONNECTION_CHANGED))
    }
  }

  const handlePermissionDecision = useCallback((decision: 'allow' | 'allow-session' | 'deny') => {
    const resolver = permResolverRef.current
    permResolverRef.current = null
    setPendingPermission(null)
    resolver?.(decision)
  }, [])

  const targetLine = !page
    ? tr('指定页面已不存在')
    : locale === 'en'
      ? `${followingCurrent ? 'Edits' : 'Will edit'} “${page.name}”. ${tr('点名其他页面时，助手会改那一页。')}`
      : `${followingCurrent ? '默认改' : '将修改'}「${page.name}」。${tr('点名其他页面时，助手会改那一页。')}`

  return (
    <aside className="design-agent-panel" aria-label={tr('设计助手')}>
      <header className="design-agent-header">
        <h2>
          <Sparkles size={14} />
          {tr('设计助手')}
        </h2>
        <button type="button" onClick={freshConversation}>{tr('新对话')}</button>
        <button type="button" aria-pressed="true" onClick={onClose}>{tr('切换')}</button>
      </header>

      {savedSessions.length > 1 && (
        <div className="nomi-session-bar" aria-label="历史对话">
          {savedSessions.slice(0, 6).map(item => (
            <button
              key={item.id}
              type="button"
              className={`nomi-session-tab${item.id === session.current ? ' is-current' : ''}`}
              onClick={() => loadSession(item)}
              title={item.title}
            >
              {item.title}
            </button>
          ))}
        </div>
      )}

      {availability?.text && (
        <p className={`design-agent-mode is-${availability.tone}`} role={availability.tone === 'error' ? 'alert' : 'status'} data-agent-mode={availability.tone}>
          {tr(availability.text)}
        </p>
      )}
      <p className="design-agent-target" data-target-page={target}>{targetLine}</p>
      {actor && <p className="design-agent-actor" role="status">{tr(actor)}</p>}

      <div className="design-agent-log" ref={scroller} aria-live="polite">
        {rows.length === 0 && (
          <div className="design-agent-empty">
            <p>{tr('用一键出图生成一整页，或悬停页面列表里的 AI 做定向修改。')}</p>
            <div className="nomi-empty-hints">
              <button type="button" className="nomi-empty-pill" onClick={() => void send('/mcp')}>/mcp 查看工具</button>
              <button type="button" className="nomi-empty-pill" onClick={() => void send('/skills')}>/skills 设计技能</button>
              <button type="button" className="nomi-empty-pill" onClick={() => void send('/context')}>/context 画布上下文</button>
            </div>
          </div>
        )}

        {rows.map(row => (
          <article key={row.id} className={`design-agent-row is-${row.role}`} data-status={row.status || ''}>
            {row.role === 'user' && (
              <>
                {row.images && row.images.length > 0 && (
                  <div className="nomi-attach-row">
                    {row.images.map((img, idx) => (
                      <button key={idx} type="button" className="nomi-img-thumb-btn" onClick={() => setLightboxSrc(img.data)}>
                        <img src={img.data} alt="附带图片" className="nomi-attach-thumb" style={{ height: 56 }} />
                      </button>
                    ))}
                  </div>
                )}
                <div className="nomi-user-bubble">{row.text}</div>
              </>
            )}

            {row.role === 'plan' && (
              <div className="nomi-plan-box">{row.text}</div>
            )}

            {row.role === 'tool' && (
              <div className="nomi-plan-box">{row.text}</div>
            )}

            {row.role === 'system' && row.systemCard && (
              <div className="nomi-sys-card" role="region" aria-label={row.systemCard.title}>
                <div className="nomi-sys-card-head">
                  <span>{row.systemCard.title}</span>
                  <Terminal size={13} />
                </div>
                {row.systemCard.subtitle && <div style={{ color: 'var(--cd-color-text-muted)', fontSize: 11 }}>{row.systemCard.subtitle}</div>}
                {row.systemCard.metrics && (
                  <div className="nomi-sys-card-grid">
                    {row.systemCard.metrics.map((m, idx) => (
                      <div key={idx} className="nomi-sys-kv">
                        <span>{m.label}</span>
                        <strong title={m.value}>{m.value}</strong>
                      </div>
                    ))}
                  </div>
                )}
                {row.systemCard.items && (
                  <ul className="nomi-sys-list">
                    {row.systemCard.items.map((item, idx) => (
                      <li key={idx}>
                        <div style={{ minWidth: 0 }}>
                          <strong>{item.label}</strong>
                          {item.detail && <div style={{ color: 'var(--cd-color-text-subtle)', fontSize: 10 }}>{item.detail}</div>}
                        </div>
                        {item.badge && <span className="nomi-sys-badge">{item.badge}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {row.role === 'agent' && (
              <>
                {(row.provider || row.model || row.usage) && (
                  <div className="nomi-row-meta">
                    {row.provider && <span>{row.provider}</span>}
                    {row.model && <><span className="nomi-row-sep">·</span><span className="nomi-row-model" title={row.model}>{row.model}</span></>}
                    {row.usage && row.usage.totalTokens > 0 && (
                      <><span className="nomi-row-sep">·</span><span>{formatTokenCount(row.usage.totalTokens)} tok</span></>
                    )}
                  </div>
                )}
                {row.reasoning && <ReasoningBlock text={row.reasoning} streaming={row.streaming && !row.text} />}
                {row.tools && row.tools.length > 0 && (
                  <ToolTimeline
                    tools={row.tools}
                    onSelectNode={selectCanvasNode}
                    onUndo={() => editor.undo()}
                    onZoomImage={setLightboxSrc}
                  />
                )}
                {row.text ? (
                  <MarkdownView text={row.text} knownNodeIds={knownNodeIds} onSelectNode={selectCanvasNode} />
                ) : row.streaming ? (
                  <div className="nomi-status-line">
                    <span className="nomi-tool-status nomi-tool-spin"><Loader2 size={13} /></span>
                    <span>正在生成回复…</span>
                  </div>
                ) : null}
              </>
            )}
          </article>
        ))}

        {pendingPermission && (
          <PermissionCard prompt={pendingPermission} onDecide={handlePermissionDecision} />
        )}
      </div>

      <details className="design-agent-compare">
        <summary>{tr('导入导出与 Fig / Sketch 差距')}</summary>
        <label className="design-agent-file">{tr('选择文件')}<input ref={file} aria-label={tr('选择 Fig 或 Sketch')} type="file" accept=".fig,.sketch" disabled={busy}
          onChange={event => { chosen.current = event.target.files?.[0] || null }} /></label>
        <div className="design-ai-actions">
          <button type="button" disabled={busy} onClick={() => void compare()}>{tr('查看差距')}</button>
          <button type="button" disabled={busy || !chosen.current} onClick={() => { const selected = chosen.current; if (selected) onImport?.(selected, 'append') }}>{tr('追加导入')}</button>
          <button type="button" disabled={busy || !chosen.current} onClick={() => { const selected = chosen.current; if (selected) onImport?.(selected, 'open') }}>{tr('打开为文档')}</button>
          <button type="button" disabled={busy} onClick={roundTrip}>{tr('导出 Sketch 并比较往返')}</button>
        </div>
        {gapLabel && <p role="status">{tr(gapLabel)}{gaps.length ? tr(` · ${gaps.length} 处差距`) : tr(' · 没有列出差距')}</p>}
        {!!gaps.length && <ul>{gaps.map(gap => <li key={`${gap.code}-${gap.detail}`}>{tr(gap.detail)}</li>)}</ul>}
      </details>

      <form className="design-agent-composer" onSubmit={event => { event.preventDefault(); void send(input) }}>
        <div className="design-ai-actions">
          <button type="button" disabled={busy} onClick={() => void send(input.trim() || tr('一键出图：做一个可编辑的产品落地页，标题、副标题和三个卖点'))}>{tr('一键出图')}</button>
          <button type="button" disabled={busy} onClick={() => void send(input.trim() || tr('细节调整：把这一页的标题对比加强，圆角 20'))}>{tr('细节调整')}</button>
          {activeSkillNote && (
            <button type="button" className="nomi-pill-btn is-active" onClick={() => setActiveSkillNote('')}>
              技能：{activeSkillNote} ×
            </button>
          )}
        </div>

        <div
          className={`nomi-composer-box${dragOver ? ' is-dragover' : ''}`}
          onDragOver={event => { event.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={event => {
            event.preventDefault()
            setDragOver(false)
            if (event.dataTransfer?.files?.length) addImageFiles(event.dataTransfer.files)
          }}
        >
          {slashMatches.length > 0 && !busy && (
            <div className="nomi-slash-palette" role="listbox" aria-label="斜杠命令">
              {slashMatches.map((cmd, idx) => (
                <button
                  key={cmd.name}
                  type="button"
                  role="option"
                  aria-selected={idx === slashIndex}
                  className={`nomi-slash-item${idx === slashIndex ? ' is-selected' : ''}`}
                  onMouseDown={event => {
                    event.preventDefault()
                    const completed = cmd.argHint ? `/${cmd.name} ` : `/${cmd.name}`
                    if (cmd.argHint) setInput(completed)
                    else void send(completed)
                  }}
                >
                  <span className="nomi-slash-cmd">/{cmd.name}</span>
                  <span className="nomi-slash-desc">{locale === 'en' ? cmd.descriptionEn : cmd.description}</span>
                </button>
              ))}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="nomi-attach-row">
              {attachments.map((img, idx) => (
                <div key={idx} className="nomi-attach-item">
                  <img src={img.data} alt={`附件 ${idx + 1}`} className="nomi-attach-thumb" onClick={() => setLightboxSrc(img.data)} />
                  <button
                    type="button"
                    className="nomi-attach-remove"
                    aria-label="移除图片"
                    onClick={() => setAttachments(prev => prev.filter((_, i) => i !== idx))}
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <input
            ref={imageInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            onChange={event => {
              if (event.target.files?.length) addImageFiles(event.target.files)
              event.target.value = ''
            }}
          />

          <textarea
            aria-label={tr('设计对话')}
            rows={2}
            value={input}
            disabled={busy}
            maxLength={4000}
            onChange={event => {
              setInput(event.target.value)
              setSlashIndex(0)
            }}
            onPaste={event => {
              const items = event.clipboardData?.files
              if (items && items.length > 0) addImageFiles(items)
            }}
            onKeyDown={event => {
              if (slashMatches.length > 0) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setSlashIndex(i => (i + 1) % slashMatches.length)
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setSlashIndex(i => (i - 1 + slashMatches.length) % slashMatches.length)
                  return
                }
                if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                  event.preventDefault()
                  const picked = slashMatches[slashIndex] || slashMatches[0]
                  if (picked) {
                    if (picked.argHint) setInput(`/${picked.name} `)
                    else void send(`/${picked.name}`)
                  }
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setInput('')
                  return
                }
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void send(input)
              }
            }}
            placeholder={tr('输入设计需求，或输入 / 调用命令（/mcp /screenshot /skills /mode）')}
          />

          <div className="nomi-composer-bar">
            <div className="nomi-composer-left">
              <button
                type="button"
                className="nomi-icon-btn"
                title="上传参考图"
                aria-label="上传参考图"
                disabled={busy}
                onClick={() => imageInput.current?.click()}
              >
                <ImagePlus size={14} />
              </button>
              <button
                type="button"
                className="nomi-icon-btn"
                title="附带当前选区/画板截图"
                aria-label="附带当前选区截图"
                disabled={busy}
                onClick={() => void captureCanvasAttachment()}
              >
                <Camera size={14} />
              </button>
              <button
                type="button"
                className="nomi-pill-btn"
                title="查看已挂载的 MCP 工具与外部服务器"
                onClick={() => void send('/mcp')}
              >
                <Plug size={12} />
                <span>MCP {mcpToolStats.active}/{mcpToolStats.total}</span>
              </button>
              <button
                type="button"
                className={`nomi-pill-btn${permissionMode !== 'auto' ? ' is-active' : ''}`}
                title={PERMISSION_LABELS[permissionMode].desc}
                onClick={cyclePermissionMode}
              >
                <Shield size={12} />
                <span>{locale === 'en' ? PERMISSION_LABELS[permissionMode].en : PERMISSION_LABELS[permissionMode].zh}</span>
              </button>
              {providers.length > 1 && (
                <select
                  aria-label="切换模型连接"
                  className="nomi-model-select"
                  value={activeProvider?.id || 'local'}
                  disabled={busy}
                  onChange={event => void switchProvider(event.target.value)}
                >
                  {providers.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}{p.model ? ` · ${p.model}` : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="nomi-composer-right">
              {sessionUsage.totalTokens > 0 && (
                <span style={{ fontSize: 10, color: 'var(--cd-color-text-subtle)', fontVariantNumeric: 'tabular-nums' }}>
                  {formatTokenCount(sessionUsage.totalTokens)}
                </span>
              )}
              {busy ? (
                <button type="button" className="nomi-send-btn is-stop" onClick={stopGeneration} aria-label="停止生成">
                  <Square size={11} />
                  <span>停止</span>
                </button>
              ) : (
                <button type="submit" className="primary nomi-send-btn" disabled={busy || !input.trim()}>
                  {tr('发送')}
                </button>
              )}
            </div>
          </div>
        </div>

        {busy && <span role="status" className="nomi-status-line">{tr('正在执行…')}</span>}
        {error && <p className="design-agent-failure" role="alert">{tr(error)}</p>}
        {failurePrompt && (
          <div className="design-ai-actions">
            <button type="button" disabled={busy} onClick={() => void send(failurePrompt.message, failurePrompt.pageId)}>{tr('重试')}</button>
            <button type="button" disabled={busy} onClick={() => void send(failurePrompt.message, failurePrompt.pageId, { useLocalRules: true })}>{tr('使用本机规则模板')}</button>
          </div>
        )}
      </form>

      {lightboxSrc && (
        <div className="nomi-lightbox" role="dialog" aria-label="图片预览" onClick={() => setLightboxSrc(null)}>
          <img src={lightboxSrc} alt="大图预览" />
        </div>
      )}
    </aside>
  )
}
