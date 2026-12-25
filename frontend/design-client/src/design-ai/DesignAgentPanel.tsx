import { loadStoredSessions, saveStoredSessions, MAX_STORED_SESSIONS } from './agent-session-storage'
import type { EditDraft, LocalWritePrompt, QueuedMessage, Row, SavedSession, SystemCardData } from './agent-panel-types'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useEditorPanelSlice } from '../editor-selectors'
import { createPortal } from 'react-dom'
import {
  AppWindow,
  ArrowDown,
  BookOpen,
  Camera,
  ChevronRight,
  Check,
  Copy,
  ExternalLink,
  GitBranch,
  GitCompare,
  ImagePlus,
  Layers,
  PanelRight,
  Pencil,
  Plug,
  RotateCcw,
  Settings,
  Shield,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  X,
} from 'lucide-react'
import { userPages } from '../fig-document'
import type { Editor } from '../engine'
import type { DesktopBridge } from '../desktop'
import { interfacePreference, useInterfacePreferences } from '../interface-preference'
import { HostFileInput } from '../HostFileInput'
import { agentAvailability, AGENT_CONNECTION_CHANGED, type AgentAvailability } from './agent-availability'
import { applyAgentOperations, explainApplyFailure, summarizeAgentOperations, type AgentFence } from './apply-operations'
import {
  mcpStatusCard,
  permissionModeCopy,
  permissionModeCurrentCard,
  permissionModeSwitchedCard,
  planModePreviewText,
  queuedSelectionLabel,
  selectionContextText,
  translateAgentRuntimeText,
} from './agent-runtime-i18n'
import { assistantStatus, cancelTurn, requestTurn, snapshotContext, type AgentTurn } from './agent-client'
import { selectionAiLocalBlockedMessage, selectionAiModelSettingsLabel } from './selection-ai-actions'
import { compareUserFile, sketchRoundTripGaps, type DesignGap } from './format-gap'
import type { AgentTargetDetail } from './target-event'
import { subscribeAgentSettings, takePendingAgentSettings, takePendingAgentTemplate } from './design-agent-dock'
import {
  DesignMcpBridge,
  DesignToolGate,
  type TaskPlanState,
  type ToolExecutionImage,
} from './mcp-tool-bridge'
import {
  compactLlmMessages,
  estimateMessageTokens,
  hasExternalMcpTaint,
  runDesignJuryCritique,
  runStreamingAgentTurn,
  sanitizeLlmMessages,
  type AgentToolRecord,
  type ContextCompactionInfo,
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
import { AGENT_TASK_GROUPS, pageSummaryCard, summarizePage, type AgentTaskGroup } from './agent-tasks'
import { lintDesignDocument } from './design-linter'
import {
  DEFAULT_CRITIQUE_THRESHOLD,
  DEFAULT_MAX_CRITIQUE_ROUNDS,
  computeWeightedComposite,
  createCritiqueRatchet,
  seedCritiqueFromLinter,
  type ScoringPanelistRole,
} from './critique-ratchet'
import { formatTokenCount } from './provider-presets'
import { LayerRichText } from './MarkdownView'
import { AssistantMessageView } from './AssistantMessage'
import {
  activeAtMention,
  buildLayerContextBlock,
  formatLayerRef,
  layerKindBadge,
  listMentionableLayers,
  parseLayerRefs,
  type MentionableLayer,
} from './layer-references'
import { PermissionCard } from './PermissionCard'
import { ModelPickerPopover, placeFixedPopoverAboveAnchor, type PickerProvider } from './ModelPickerPopover'
import { peekImageAssistantRequest, subscribeImageAssistant } from './image-assistant-session'
import { assistantWindowHost } from '../assistant-window'
import { assistantWindowMessages, assistantWindowPlan, assistantWindowTransient } from './assistant-window-projection'
import { ContextCompactionBar, DesignChangesPanel, TaskPlanCard } from './DesignChangesPanel'
import { AiCheckpointCardForRow, useAiCheckpointRecorder } from './AiCheckpointViews'
import { SpeechInputButton } from './SpeechInputButton'
import { WorkflowTemplatesMenu } from './WorkflowTemplatesMenu'
import { appendSpeechTranscript } from './local-speech'
import { truncateLlmMessagesBeforeUser, truncateLlmMessagesThroughRow } from './conversation-history'
import { ContextUsageRing } from './ContextUsageRing'
import { AgentSettings, type AgentSettingsSectionId } from './AgentSettings'
import { ImageAssistantDialog } from './ImageAssistantDialog'
import type { UnsupportedFeatureDiagnostic } from './unsupported-features'
import { attachmentLocaleFor, attachmentToToolImages, buildAttachmentContext, promptAttachmentMeta, type PromptAttachment, type PromptAttachmentMeta } from './prompt-attachments'
import { PromptAttachmentFileInput, PromptContextTray } from './PromptAttachmentTray'
import { usePromptAttachments } from './usePromptAttachments'
import { buildMakeKitContextForIds, type MakeKit } from './make-kits'
import { listMakeKits, MAKE_KITS_CHANGED } from './make-kits-store'
import {
  captureCanvasSnapshot,
  diffCanvasSnapshots,
  findNodePageId,
  revertDesignChange,
  revertDesignChanges,
  type DesignChangeItem,
} from './design-changes'
import { attachCheckpointToRows } from './ai-checkpoints'
import { modalKeyDown, useModalOwnership } from '../modal-keyboard'
import { extractDesignSystemFromCanvas } from './design-system-extract'
import {
  addDesignKnowledge,
  addDesignMemory,
  AI_STORE_CHANGED,
  getGatewayConfig,
  getUsageSummary,
  listDesignKnowledge,
  searchDesignKnowledge,
  searchDesignMemories,
  checkProviderQuota, providerQuotaMessage,
} from './local-ai-store'
import './design-agent.css'
import { useProfessionalDialogText } from '../professional-dialog-messages'

export type { SavedSession } from './agent-panel-types'
type FailurePrompt = { message: string; pageId: string; selection?: readonly string[]; images?: ToolExecutionImage[]; attachments?: PromptAttachment[]; skillNote?: string }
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

export default function DesignAgentPanel({ editor, desktop, onClose, endpoint, initial, onImport, active = true, focusSerial = 0, resumeSerial = 0, floating = false, onToggleFloating }: {
  editor: Editor
  desktop?: DesktopBridge | null
  onClose(): void
  endpoint?: string
  initial?: AgentTargetDetail | null
  onImport?: (file: File, mode: 'open' | 'append') => void
  active?: boolean
  focusSerial?: number
  resumeSerial?: number
  floating?: boolean
  onToggleFloating?: () => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const en = locale === 'en'
  const { uiMode, sketchAppearance } = useInterfacePreferences()
  const sketchMode = uiMode === 'sketch'
  const snapshot = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, selection: panel.selection, version: panel.version }),
  )
  const [rows, setRows] = useState<Row[]>([])
  const [input, setInput] = useState(initial?.prompt || '')
  const [cursorPos, setCursorPos] = useState(0)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [layerNotice, setLayerNotice] = useState('')
  const [pinned, setPinned] = useState<string | null>(initial?.pageId ?? null)
  const pinnedDocument = useRef(editor.state.doc.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [modelSetupNeeded, setModelSetupNeeded] = useState(false)
  const [failurePrompt, setFailurePrompt] = useState<FailurePrompt | null>(null)
  const [gaps, setGaps] = useState<DesignGap[]>([])
  const [gapLabel, setGapLabel] = useState('')
  const [comparisonFile, setComparisonFile] = useState<File | null>(null)
  const [actor, setActor] = useState('')
  const [availability, setAvailability] = useState<AgentAvailability | { tone: 'pending'; text: string } | null>(null)
  const [providers, setProviders] = useState<PickerProvider[]>([])
  // A model id is only meaningful together with the connection it was chosen
  // for. `modelOwner` records that connection so a pending or failed switch can
  // never repaint the picker or leak the target model onto the old endpoint.
  const [selectedModel, setSelectedModel] = useState('')
  const [modelOwner, setModelOwner] = useState('')
  const [switching, setSwitching] = useState(false)
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('auto')
  const [autoCompactTokens, setAutoCompactTokens] = useState(32_000)
  const [useKnowledgeBase, setUseKnowledgeBase] = useState(false)
  const [kbDocCount, setKbDocCount] = useState(0)
  const [pendingPermission, setPendingPermission] = useState<PermissionPrompt | null>(null)
  const [pendingQueue, setPendingQueue] = useState<QueuedMessage[]>([])
  const [unsupportedDiagnostic, setUnsupportedDiagnostic] = useState<UnsupportedFeatureDiagnostic | null>(null)
  const { attachments, addFiles, appendToolImages, removeAttachment, clearAttachments } = usePromptAttachments({
    locale: attachmentLocaleFor(locale), desktop, setError, setUnsupportedDiagnostic,
  })
  const [kits, setKits] = useState<MakeKit[]>([])
  const [attachedKitIds, setAttachedKitIds] = useState<string[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const [poppedOut, setPoppedOut] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  // Escape or closing the assistant hides the derived `/` and `@` palettes
  // without touching the draft (#3096, #3092); editing the text while visible
  // re-opens them.
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [taskGroup, setTaskGroup] = useState<string | null>('tidy')
  // Layers the user removed from the *next* prompt only. The canvas selection
  // itself is untouched, matching Figma's per-prompt context chip.
  const [excludedSelection, setExcludedSelection] = useState<string[]>([])
  const [mcpToolStats, setMcpToolStats] = useState({ active: 17, total: 152, externalConnected: 0 })
  const [sessionUsage, setSessionUsage] = useState<StreamUsage>({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() => loadStoredSessions())
  const savedSessionsRef = useRef<SavedSession[]>(savedSessions)
  const [editingDraft, setEditingDraft] = useState<EditDraft | null>(null)
  const [localWritePrompt, setLocalWritePrompt] = useState<LocalWritePrompt | null>(null)
  const [activeSkillNote, setActiveSkillNote] = useState('')
  const [taskPlan, setTaskPlan] = useState<TaskPlanState | null>(null)
  const [designChanges, setDesignChanges] = useState<DesignChangeItem[]>([])
  const [turnChangeIds, setTurnChangeIds] = useState<string[]>([])
  const [showChanges, setShowChanges] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const [copiedRowId, setCopiedRowId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState<AgentSettingsSectionId | null>(null)
  const [imageAssistantOpen, setImageAssistantOpen] = useState(false)
  const { record: recordCheckpoint } = useAiCheckpointRecorder(editor, snapshot.doc.id)

  const [initialSessionId] = useState(() => `page-${crypto.randomUUID()}`)
  const session = useRef(initialSessionId)
  const llmMessages = useRef<LlmMessage[]>([])
  const sessionAutoApprovedRef = useRef(false)
  const sessionTaintedRef = useRef(false)
  const [initialGate] = useState(() => new DesignToolGate())
  const gateRef = useRef(initialGate)
  const hostPermissionDefault = useRef<PermissionMode | null>(null)
  const permissionTouchedRef = useRef(false)
  const bridgeRef = useRef<DesignMcpBridge | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const localAbortRef = useRef<AbortController | null>(null)
  const permResolverRef = useRef<((d: 'allow' | 'allow-session' | 'deny') => void) | null>(null)
  const writeResolverRef = useRef<((allowed: boolean) => void) | null>(null)
  const switchingRef = useRef(false)
  const shownDocument = useRef(editor.state.doc.id)
  const pageDrafts = useRef<Map<string, string>>(new Map())
  const lastTarget = useRef<string>(initial?.pageId ?? editor.state.page)
  const docDrafts = useRef<Map<string, string>>(new Map())
  useEffect(() => () => {
    abortRef.current?.abort()
    abortRef.current = null
    localAbortRef.current?.abort()
    localAbortRef.current = null
    permResolverRef.current?.('deny')
    permResolverRef.current = null
    writeResolverRef.current?.(false)
    writeResolverRef.current = null
  }, [])
  const history = useRef<string[]>([])
  const generation = useRef(0)
  const imageInput = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const composerBoxRef = useRef<HTMLDivElement>(null)
  const lastFocusSerial = useRef(0)
  const lastResumeSerial = useRef(0)

  const target = pinned && pinnedDocument.current === snapshot.doc.id ? pinned : snapshot.page
  const page = useMemo(() => userPages(snapshot.doc).find(item => item.id === target), [snapshot.doc, target])
  const followingCurrent = target === snapshot.page
  const visibleSessions = useMemo(
    () => savedSessions.filter(item => item.documentId === snapshot.doc.id),
    [savedSessions, snapshot.doc.id],
  )
  const nodes = snapshot.doc.nodes
  const knownNodeIds = useMemo(() => ({ has: (id: string) => Object.hasOwn(nodes, id) }), [nodes])
  const slashMatches = useMemo(() => (active && !slashDismissed ? filterSlashCommands(input) : []), [active, input, slashDismissed])
  // Editing the draft while the panel is visible re-opens a palette that Escape
  // or hiding the assistant dismissed.
  useEffect(() => {
    if (!active) return
    if (slashDismissed) setSlashDismissed(false)
    if (mentionDismissed) setMentionDismissed(false)
  }, [input])
  // Portaled overlays live on document.body outside #design-agent-dock, so
  // hiding the sidebar cannot rely on ancestor display:none. Clear every
  // composer popup and lightbox whenever the assistant hides so none remain
  // visible/clickable while closed or resurrect stale popups on reopen (#3092).
  useEffect(() => {
    if (active) return
    setSlashDismissed(true)
    setMentionDismissed(true)
    setSlashIndex(0)
    setMentionIndex(0)
    setLightboxSrc(null)
  }, [active])
  const atMention = useMemo(() => (active && !mentionDismissed && !slashMatches.length ? activeAtMention(input, cursorPos) : null), [active, mentionDismissed, input, cursorPos, slashMatches.length])
  const mentionPageId = page ? target : snapshot.page
  const mentionMatches = useMemo(
    () => (atMention ? listMentionableLayers(snapshot.doc, mentionPageId, snapshot.selection, atMention.query, uiMode, 14, locale) : []),
    [atMention, snapshot.doc, mentionPageId, snapshot.selection, uiMode, locale],
  )
  const inputLayerRefs = useMemo(() => parseLayerRefs(input), [input])
  const activeProvider = useMemo(() => providers.find(p => p.active), [providers])
  // Ownership rule: the picker label and the next request use the model of the
  // last successfully active connection. A model id owned by any other
  // connection (pending target, rejected switch, stale status) is ignored.
  const activeModel = activeProvider
    ? (modelOwner === activeProvider.id ? selectedModel : activeProvider.model)
    : ''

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
    let live = true
    const reload = () => {
      void listMakeKits(desktop).then(next => {
        if (!live) return
        setKits(next)
        setAttachedKitIds(prev => prev.filter(id => next.some(kit => kit.id === id && kit.enabled)).slice(0, 4))
      }).catch(() => { if (live) setKits([]) })
    }
    reload()
    window.addEventListener(MAKE_KITS_CHANGED, reload)
    window.addEventListener(AI_STORE_CHANGED, reload)
    return () => {
      live = false
      window.removeEventListener(MAKE_KITS_CHANGED, reload)
      window.removeEventListener(AI_STORE_CHANGED, reload)
    }
  }, [desktop])

  // Selection quick actions may ask the dock to surface one settings section
  // (e.g. the image generator); consume the pending request on mount and on
  // later requests while the panel is already open.
  useEffect(() => {
    const consume = () => {
      const section = takePendingAgentSettings()
      if (section === 'image') setImageAssistantOpen(true); else if (section) setSettingsOpen(section)
      const template = takePendingAgentTemplate()
      if (template) {
        setInput(template.prompt)
        if (template.skillName) setActiveSkillNote(template.skillName)
      }
    }
    consume()
    return subscribeAgentSettings(consume)
  }, [])

  // Load local-first gateway defaults (permission mode, auto-compact threshold) and KB doc count
  useEffect(() => {
    let live = true
    const syncLocalSettings = (fromStoreEvent = false) => {
      void getGatewayConfig(desktop).then(cfg => {
        if (!live) return
        if (cfg.defaultPermissionMode === 'auto' || cfg.defaultPermissionMode === 'ask' || cfg.defaultPermissionMode === 'plan') {
          const previousDefault = hostPermissionDefault.current
          hostPermissionDefault.current = cfg.defaultPermissionMode
          if (previousDefault === null) {
            if (!fromStoreEvent && !permissionTouchedRef.current) setPermissionMode(cfg.defaultPermissionMode)
          } else if (previousDefault !== cfg.defaultPermissionMode) {
            setPermissionMode(current => current === previousDefault && !permissionTouchedRef.current ? cfg.defaultPermissionMode : current)
          }
        }
        if (cfg.autoCompactTokens >= 4000) setAutoCompactTokens(cfg.autoCompactTokens)
      }).catch(() => {})
      void listDesignKnowledge(desktop).then(res => {
        if (live) setKbDocCount(res.stats.enabledDocs)
      }).catch(() => {})
    }
    syncLocalSettings()
    const onStoreChanged = () => syncLocalSettings(true)
    window.addEventListener(AI_STORE_CHANGED, onStoreChanged)
    return () => { live = false; window.removeEventListener(AI_STORE_CHANGED, onStoreChanged) }
  }, [desktop])

  useEffect(() => {
    if (!active) return
    if (peekImageAssistantRequest()) setImageAssistantOpen(true)
    return subscribeImageAssistant(() => setImageAssistantOpen(true))
  }, [active])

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
          setProviders(result.providers as PickerProvider[])
        }
      }).catch(failure => {
        if (live && ticket === request) setAvailability({ tone: 'error', text: failure instanceof Error ? failure.message : '设计助手不可用' })
      })
    }
    refresh()
    window.addEventListener(AGENT_CONNECTION_CHANGED, refresh)
    return () => { live = false; window.removeEventListener(AGENT_CONNECTION_CHANGED, refresh) }
  }, [active, desktop])

  const commitSavedSessions = useCallback((next: SavedSession[]) => {
    const bounded = next.slice(0, MAX_STORED_SESSIONS)
    savedSessionsRef.current = bounded
    saveStoredSessions(bounded)
    setSavedSessions(bounded)
  }, [])

  const persistCurrentSession = useCallback((nextRows: Row[], nextUsage: StreamUsage, documentId = editor.state.doc.id) => {
    if (!nextRows.length) return
    const firstUser = nextRows.find(r => r.role === 'user')?.text || '设计对话'
    const cleanMessages = sanitizeLlmMessages(llmMessages.current)
    const entry: SavedSession = {
      id: session.current,
      title: firstUser.slice(0, 28),
      rows: nextRows,
      llmMessages: cleanMessages,
      usage: nextUsage,
      updatedAt: Date.now(),
      documentId,
      ...(sessionTaintedRef.current || hasExternalMcpTaint(cleanMessages) ? { sessionTainted: true } : {}),
    }
    commitSavedSessions([entry, ...savedSessionsRef.current.filter(s => s.id !== entry.id)])
  }, [commitSavedSessions, editor])

  // Switching files must never reuse the previous file's chat. Persist the
  // conversation under the document that owns it, then restore (or start) the
  // conversation for the newly active document.
  useEffect(() => {
    const documentId = snapshot.doc.id
    if (shownDocument.current === documentId) return
    const previousDocument = shownDocument.current
    const previousSession = session.current
    if (rows.length > 0) persistCurrentSession(rows, sessionUsage, previousDocument)
    if (input) pageDrafts.current.set(target, input)
    generation.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    localAbortRef.current?.abort()
    localAbortRef.current = null
    if (permResolverRef.current) {
      permResolverRef.current('deny')
      permResolverRef.current = null
    }
    if (writeResolverRef.current) {
      writeResolverRef.current(false)
      writeResolverRef.current = null
    }
    shownDocument.current = documentId
    docDrafts.current.set(previousDocument, input)
    const restored = savedSessionsRef.current
      .filter(item => item.documentId === documentId)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    const restoredMessages = sanitizeLlmMessages(restored?.llmMessages ?? [])
    session.current = restored?.id ?? `page-${crypto.randomUUID()}`
    llmMessages.current = restoredMessages
    sessionAutoApprovedRef.current = false
    sessionTaintedRef.current = Boolean(restored?.sessionTainted) || hasExternalMcpTaint(restoredMessages)
    history.current = []
    gateRef.current.reset()
    setRows(restored?.rows ?? [])
    setSessionUsage(restored?.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 })
    setInput(docDrafts.current.get(documentId) ?? '')
    setPinned(null)
    pinnedDocument.current = documentId
    setEditingDraft(null)
    setLocalWritePrompt(null)
    setActor('')
    setError('')
    setModelSetupNeeded(false)
    setFailurePrompt(null)
    setPendingPermission(null)
    setPendingQueue([])
    clearAttachments()
    setUnsupportedDiagnostic(null)
    setGaps([])
    setGapLabel('')
    setComparisonFile(null); setLightboxSrc(null)
    setActiveSkillNote('')
    setTaskPlan(null)
    setDesignChanges([])
    setTurnChangeIds([])
    setExcludedSelection([])
    setShowChanges(false)
    setBusy(false)
    pageDrafts.current.clear()
    lastTarget.current = snapshot.page
    void cancelTurn(desktop, endpoint, previousSession)
  }, [snapshot.doc.id])

  // Save an unsent draft when the page target changes; restore that page's
  // draft if it exists. The explicit page-AI entry below still controls which
  // prefilled prompt is shown for a page with no user draft.
  useEffect(() => {
    const previous = lastTarget.current
    if (previous === target) return
    if (input) pageDrafts.current.set(previous, input)
    lastTarget.current = target
    const draft = pageDrafts.current.get(target)
    if (draft !== undefined) setInput(draft)
  }, [target])

  const selectCanvasNode = useCallback((nodeId: string) => {
    if (!editor.state.doc.nodes[nodeId]) {
      const msg = locale === 'en' ? 'Layer does not exist or has been removed.' : '图层不存在或已移除'
      setLayerNotice(msg)
      editor.notify(msg)
      return
    }
    setLayerNotice('')
    const ownerPageId = findNodePageId(editor, nodeId)
    if (ownerPageId && ownerPageId !== editor.state.page) {
      editor.switchPage(ownerPageId)
    }
    editor.select([nodeId])
    editor.requestReveal([nodeId])
  }, [editor, locale])

  const insertSelectedLayerRefs = useCallback(() => {
    const selectedIds = editor.state.selection.filter(id => Boolean(editor.state.doc.nodes[id]))
    if (!selectedIds.length) return
    const existing = new Set(parseLayerRefs(input).map(ref => ref.id))
    const tokens: string[] = []
    for (const id of selectedIds) {
      if (existing.has(id)) continue
      const n = editor.state.doc.nodes[id]
      if (!n) continue
      tokens.push(formatLayerRef(n.name || layerKindBadge(n, uiMode, locale), id))
    }
    if (!tokens.length) {
      composerRef.current?.focus({ preventScroll: true })
      return
    }
    const separator = input.length > 0 && !/\s$/.test(input) ? ' ' : ''
    const next = `${input}${separator}${tokens.join(' ')} `
    setInput(next)
    setCursorPos(next.length)
    setLayerNotice('')
    queueMicrotask(() => {
      const el = composerRef.current
      if (el) {
        el.focus({ preventScroll: true })
        el.setSelectionRange(next.length, next.length)
      }
    })
  }, [editor, input, locale, uiMode])

  const pickLayerMention = useCallback((layer: MentionableLayer) => {
    if (!atMention) return
    const token = `${formatLayerRef(layer.name, layer.id)} `
    const before = input.slice(0, atMention.start)
    const after = input.slice(atMention.end)
    const next = `${before}${token}${after}`
    const nextPos = before.length + token.length
    setInput(next)
    setCursorPos(nextPos)
    setMentionIndex(0)
    setLayerNotice('')
    queueMicrotask(() => {
      const el = composerRef.current
      if (el) {
        el.focus({ preventScroll: true })
        el.setSelectionRange(nextPos, nextPos)
      }
    })
  }, [atMention, input])

  const removeInputLayerRef = useCallback((raw: string) => {
    setInput(prev => prev.replace(raw, '').replace(/\s{2,}/g, ' ').trimStart())
  }, [])

  const handleRevertChange = useCallback((item: DesignChangeItem) => {
    const ok = revertDesignChange(editor, item)
    if (ok) {
      setDesignChanges(prev => prev.map(c => (c.id === item.id ? { ...c, reverted: true } : c)))
    }
  }, [editor])

  /** One atomic transaction restores every layer this turn touched (⌘Z-level rollback). */
  const handleRevertTurn = useCallback(() => {
    const pending = designChanges.filter(item => !item.reverted && turnChangeIds.includes(item.id))
    const ids = new Set(revertDesignChanges(editor, pending))
    if (ids.size > 0) {
      setDesignChanges(prev => prev.map(c => (ids.has(c.id) ? { ...c, reverted: true } : c)))
    }
  }, [designChanges, editor, turnChangeIds])

  const captureCanvasAttachment = useCallback(async () => {
    const bridge = getBridge()
    const res = await bridge.executeTool('get_screenshot', { scale: 1 }, gateRef.current)
    if (res.ok && res.images?.length) {
      const { accepted, overflow } = appendToolImages(res.images)
      if (!accepted && overflow) return false
      return accepted > 0
    }
    setError(res.error || '当前无法截取画布预览')
    return false
  }, [appendToolImages, getBridge, setError])

  const pushSystemCard = useCallback((card: SystemCardData) => {
    setRows(current => [
      ...current,
      { id: `sys-${crypto.randomUUID()}`, role: 'system', text: card.title, systemCard: card },
    ])
  }, [])

  /** Reset everything the current conversation owns without touching stored
   * history. Callers persist or delete the previous session first. */
  const resetConversationView = useCallback((previous: string) => {
    generation.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    localAbortRef.current?.abort()
    localAbortRef.current = null
    if (permResolverRef.current) {
      permResolverRef.current('deny')
      permResolverRef.current = null
    }
    if (writeResolverRef.current) {
      writeResolverRef.current(false)
      writeResolverRef.current = null
    }
    session.current = `page-${crypto.randomUUID()}`
    history.current = []
    llmMessages.current = []
    sessionAutoApprovedRef.current = false
    sessionTaintedRef.current = false
    gateRef.current.reset()
    setRows([])
    setInput('')
    setActor('')
    setError('')
    setModelSetupNeeded(false)
    setFailurePrompt(null)
    setPendingPermission(null)
    setPendingQueue([])
    clearAttachments()
    setUnsupportedDiagnostic(null)
    setGaps([])
    setGapLabel('')
    setActiveSkillNote('')
    setTaskPlan(null)
    setDesignChanges([])
    setShowChanges(false)
    setSessionUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })
    setBusy(false)
    setEditingDraft(null)
    setLocalWritePrompt(null)
    pageDrafts.current.delete(target)
    lastTarget.current = target
    void cancelTurn(desktop, endpoint, previous)
  }, [desktop, endpoint, target])

  const freshConversation = useCallback(() => {
    const previous = session.current
    // Keep the finished conversation in this file's history instead of
    // dropping it when a new conversation starts.
    if (rows.length > 0) persistCurrentSession(rows, sessionUsage)
    resetConversationView(previous)
  }, [persistCurrentSession, resetConversationView, rows, sessionUsage])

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
        title: tr('斜杠命令（本地执行，不消耗模型用量）'),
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
      pushSystemCard(mcpStatusCard({
        activeToolCount: activeTools.length,
        totalToolCount: allTools.length,
        designApiCount: bridge.getDesignApiCount(),
        unlockedGroups: [...gateRef.current.unlockedGroups],
        externalServers: ext,
        sketchMode,
      }, locale))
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
          { label: '会话累计用量', value: `${formatTokenCount(sessionUsage.totalTokens)}（压缩阈值 ${formatTokenCount(autoCompactTokens)}）` },
        ],
      })
      return true
    }

    if (cmd.name === 'page') {
      pushSystemCard(pageSummaryCard(summarizePage(snapshot.doc, page?.id), locale === 'en' ? 'en' : 'zh'))
      return true
    }

    if (cmd.name === 'lint') {
      const report = lintDesignDocument(snapshot.doc, {
        pageId: page?.id,
        nodeIds: snapshot.selection.length > 0 ? snapshot.selection : undefined,
      })
      const truncationText = report.truncated
        ? ` · 已截断（上限 ${report.maxScannedNodes} 节点 / 原因：${report.truncatedReason ?? 'budget'}）`
        : ''
      pushSystemCard({
        title: `静态设计质量审查：${report.score.toFixed(1)} / 10`,
        subtitle: `离线扫描 ${report.scannedNodes} 个可见图层（零用量） · P0: ${report.counts.p0} · P1: ${report.counts.p1} · P2: ${report.counts.p2}${truncationText}`,
        metrics: [
          { label: '综合评分', value: `${report.score.toFixed(1)} / 10` },
          { label: '无障碍', value: `${report.byAxis.accessibility.toFixed(1)}` },
          { label: '品牌一致性', value: `${report.byAxis.brand.toFixed(1)}` },
          { label: '视觉 / 文案', value: `${report.byAxis.critic.toFixed(1)} / ${report.byAxis.copy.toFixed(1)}` },
        ],
        items: [
          ...(report.truncated
            ? [{
                label: '扫描已安全截断（Fail-Closed）',
                badge: 'TRUNCATED',
                detail: `仅扫描前 ${report.scannedNodes} 个可见节点以避免阻塞主线程；请选中特定画板或子树后复检。`,
              }]
            : []),
          ...(report.findings.length > 0
            ? report.findings.slice(0, 12).map(f => ({
                label: `${f.nodeName} · ${f.rule}`,
                badge: f.severity,
                detail: `${f.message} ${f.suggestion}`,
              }))
            : [{ label: '未发现静态规范问题', badge: 'PASS', detail: '对比度、最小字号、热区、4px 栅格与反模板检查全部通过。' }]),
        ],
      })
      return true
    }

    if (cmd.name === 'jury') {
      const lintOpts = {
        pageId: page?.id,
        nodeIds: snapshot.selection.length > 0 ? snapshot.selection : undefined,
      }
      const report = lintDesignDocument(snapshot.doc, lintOpts)
      const seeded = seedCritiqueFromLinter(report)
      const baselineComposite = computeWeightedComposite(seeded.scores as Record<ScoringPanelistRole, number>)
      const baselineRatchet = createCritiqueRatchet({
        threshold: DEFAULT_CRITIQUE_THRESHOLD,
        maxRounds: DEFAULT_MAX_CRITIQUE_ROUNDS,
      })
      const baselineDecision = baselineRatchet.recordRound(seeded)

      const isLocalOnly =
        availability?.tone === 'local' ||
        activeProvider?.kind === 'local' ||
        !(desktop?.designAgent
          ? typeof desktop.designAgent.stream === 'function' &&
            typeof desktop.designAgent.onStreamEvent === 'function' &&
            Boolean(activeProvider && activeProvider.kind !== 'local')
          : Boolean(endpoint))

      pushSystemCard({
        title: `Design Jury 基线评分：${baselineComposite.toFixed(2)} / 10（达标线 ${DEFAULT_CRITIQUE_THRESHOLD.toFixed(1)}）`,
        subtitle: isLocalOnly
          ? `离线确定性初审（40% 视觉 / 20% 品牌 / 20% 无障碍 / 20% 文案） · 状态：${baselineDecision.status}${report.truncated ? ` · 扫描已截断(${report.scannedNodes}/${report.maxScannedNodes})` : ''}；配置在线模型后将自动进入最多 ${DEFAULT_MAX_CRITIQUE_ROUNDS} 轮多角色迭代评审。`
          : `静态初审完成（${report.scannedNodes} 层${report.truncated ? '·已截断' : ''}），正在启动最多 ${DEFAULT_MAX_CRITIQUE_ROUNDS} 轮多角色加权评审循环…`,
        items: seeded.entries.map(e => ({
          label: e.role,
          badge: e.score !== null ? `${e.score.toFixed(1)} / 10` : 'N/A',
          detail: e.issues.length > 0 ? e.issues.slice(0, 2).join('；') : e.summary,
        })),
      })

      if (isLocalOnly || !page?.id) {
        return true
      }

      const ticket = generation.current
      const sessionId = session.current
      const controller = new AbortController()
      abortRef.current = controller
      const bridge = getBridge()
      setBusy(true)
      setError('')
      setFailurePrompt(null)
      const juryBefore = captureCanvasSnapshot(editor)
      const juryChanges: DesignChangeItem[] = []

      try {
        const juryResult = await runDesignJuryCritique({
          getDocument: () => editor.state.doc,
          lintOptions: lintOpts,
          focusInstruction: parsed.args || undefined,
          threshold: DEFAULT_CRITIQUE_THRESHOLD,
          maxRounds: DEFAULT_MAX_CRITIQUE_ROUNDS,
          desktop,
          endpoint,
          sessionId,
          providerId: activeProvider?.id,
          model: activeModel || undefined,
          targetPageId: page.id,
          priorMessages: sanitizeLlmMessages(llmMessages.current),
          bridge,
          gate: gateRef.current,
          permissionMode,
          sessionAutoApproved: sessionAutoApprovedRef.current,
          sessionTainted: sessionTaintedRef.current,
          useKnowledgeBase,
          autoCompactTokens,
          signal: controller.signal,
          callbacks: {
            onMeta: meta => {
              if (ticket !== generation.current) return
              setActor(`评审执行者：${meta.provider} · ${meta.model}`)
            },
            onChanges: newChanges => {
              if (ticket === generation.current && newChanges.length > 0) {
                juryChanges.push(...newChanges)
                setDesignChanges(prev => [...newChanges, ...prev].slice(0, 120))
              }
            },
            onJuryRound: update => {
              if (ticket !== generation.current) return
              const statusLabel: Record<string, string> = {
                ship: '达标通过 (SHIP)',
                iterate: '继续迭代 (ITERATE)',
                ship_best: '保留最佳轮次 (SHIP_BEST)',
                degraded: '评审降级 · 缺失必填评分 (DEGRADED)',
                interrupted: '已中断',
                timed_out: '已超时',
              }
              pushSystemCard({
                title: `Design Jury 第 ${update.round}/${update.maxRounds} 轮：${update.decision.composite !== null ? `${update.decision.composite.toFixed(2)} / 10` : '评分不完整'}`,
                subtitle: `${statusLabel[update.decision.status] || update.decision.status} · ${update.decision.reason}`,
                metrics: [
                  { label: '综合加权', value: update.decision.composite !== null ? `${update.decision.composite.toFixed(2)} / 10` : 'N/A' },
                  { label: '历史最佳', value: update.decision.bestRound?.composite !== null && update.decision.bestRound?.composite !== undefined ? `R${update.decision.bestRound.round} · ${update.decision.bestRound.composite.toFixed(2)}` : '—' },
                ],
                items: update.parsed.entries.length > 0
                  ? update.parsed.entries.map(e => ({
                      label: e.role,
                      badge: e.score !== null ? `${e.score.toFixed(1)} / 10` : 'MISSING',
                      detail: e.issues.length > 0 ? e.issues.slice(0, 2).join('；') : e.summary || '无备注',
                    }))
                  : [{ label: '未解析到 <PANELIST> 标签', badge: 'DEGRADED', detail: update.decision.reason }],
              })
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
        if (ticket !== generation.current) return true
        llmMessages.current = sanitizeLlmMessages(juryResult.messages)
        if (juryResult.sessionAutoApproved !== undefined) sessionAutoApprovedRef.current = juryResult.sessionAutoApproved
        if (juryResult.sessionTainted || hasExternalMcpTaint(llmMessages.current)) sessionTaintedRef.current = true
        if (juryChanges.length > 0) recordCheckpoint({ sessionId, turnId: `jury-${crypto.randomUUID()}`, prompt: parsed.args ? `/jury ${parsed.args}` : '/jury', toolName: 'design-jury', before: juryBefore, changes: juryChanges })
        const nextUsage: StreamUsage = {
          inputTokens: sessionUsage.inputTokens + juryResult.usage.inputTokens,
          outputTokens: sessionUsage.outputTokens + juryResult.usage.outputTokens,
          totalTokens: sessionUsage.totalTokens + juryResult.usage.totalTokens,
        }
        setSessionUsage(nextUsage)
        if (!juryResult.ok && juryResult.error && !juryResult.cancelled) {
          setError(juryResult.error.message)
        }
      } catch (failure) {
        if (ticket === generation.current) {
          setError(failure instanceof Error ? failure.message : 'Design Jury 评审失败')
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        if (ticket === generation.current) setBusy(false)
      }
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
        permissionTouchedRef.current = true
        setPermissionMode(next)
        pushSystemCard(permissionModeSwitchedCard(next, locale))
      } else {
        pushSystemCard(permissionModeCurrentCard(permissionMode, locale))
      }
      return true
    }

    if (cmd.name === 'model') {
      if (parsed.args) {
        setSelectedModel(parsed.args)
        setModelOwner(activeProvider?.id || '')
        pushSystemCard({
          title: tr(`本会话模型已切换为 ${parsed.args}`),
          subtitle: activeProvider ? tr(`当前连接：${activeProvider.name}`) : undefined,
        })
      } else {
        pushSystemCard({
          title: tr('模型与连接'),
          metrics: [
            { label: tr('当前连接'), value: tr(activeProvider?.name || '本机模式') },
            { label: tr('当前模型'), value: tr(activeModel || '本机规则') },
          ],
          items: providers.map(p => ({
            label: tr(p.name),
            badge: p.active ? tr('使用中') : p.coding_plan ? 'Coding Plan' : p.kind,
            detail: tr(p.model),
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
        subtitle: '输入 /skills <名称> 激活技能，或在右上角「设置 → 设计技能」新建自定义 SKILL.md',
        items: list.map(s => ({
          label: s.name,
          badge: s.builtin ? '内置' : '自定义',
          detail: `${s.title} — ${s.description}`,
        })),
      })
      return true
    }

    if (cmd.name === 'memory') {
      if (parsed.args.toLowerCase() === 'extract') {
        const extracted = extractDesignSystemFromCanvas(editor)
        let added = 0
        for (const m of extracted.memoryItems) {
          const saved = await addDesignMemory({ ...m, source: 'user' }, desktop)
          if (saved.ok && !saved.deduplicated) added += 1
        }
        pushSystemCard({
          title: `已从当前画布提取 ${added} 条品牌设计记忆`,
          subtitle: `扫描 ${extracted.scannedNodes} 个可见图层，提取高频色板、字号与圆角规范。`,
          items: extracted.memoryItems.map(m => ({ label: m.content, badge: m.pinned ? `置顶·${m.category}` : m.category })),
        })
        return true
      }
      if (parsed.args.toLowerCase().startsWith('add ')) {
        const textToSave = parsed.args.slice(4).trim()
        const saved = await addDesignMemory({ content: textToSave, category: 'preference', source: 'user' }, desktop)
        pushSystemCard({
          title: saved.ok ? '已写入本地设计记忆' : '写入设计记忆失败',
          subtitle: saved.ok ? saved.item.content : saved.error,
        })
        return true
      }
      const hits = await searchDesignMemories(parsed.args, 10, desktop)
      pushSystemCard({
        title: parsed.args ? `设计记忆检索：「${parsed.args}」（${hits.length}）` : `本地设计记忆（${hits.length} 条）`,
        subtitle: '输入 /memory add <规范> 快速添加，或 /memory extract 一键从当前画布提取品牌规范。',
        items: hits.length
          ? hits.map(m => ({ label: m.content, badge: m.pinned ? `置顶·${m.category}` : m.category }))
          : [{ label: '暂无已启用的本地设计记忆', detail: '可在设置中新增或运行 /memory extract 自动提取' }],
      })
      return true
    }

    if (cmd.name === 'kb') {
      if (parsed.args.toLowerCase() === 'extract') {
        const extracted = extractDesignSystemFromCanvas(editor)
        const saved = await addDesignKnowledge(extracted.knowledgeDoc, desktop)
        if (saved.ok) setKbDocCount(c => c + 1)
        pushSystemCard({
          title: saved.ok ? `已从画布生成规范知识库：《${saved.doc.title}》` : '生成规范知识库失败',
          subtitle: saved.ok ? `自动切分 ${saved.doc.chunkCount} 个离线 BM25 片段，后续开启「知识库」即可引用。` : saved.error,
        })
        return true
      }
      if (parsed.args) {
        const hits = await searchDesignKnowledge(parsed.args, 5, desktop)
        pushSystemCard({
          title: `本地知识库检索：「${parsed.args}」（命中 ${hits.length} 片段）`,
          items: hits.length
            ? hits.map(h => ({ label: `${h.title} · ${h.heading}`, badge: `BM25 ${h.score}`, detail: h.text.slice(0, 140) }))
            : [{ label: '未命中相关规范片段', detail: '请在「设置 → 规范知识库」中导入设计规范 Markdown 文档' }],
        })
      } else {
        const kb = await listDesignKnowledge(desktop)
        setKbDocCount(kb.stats.enabledDocs)
        pushSystemCard({
          title: '本地设计规范知识库',
          metrics: [
            { label: '已索引文档', value: `${kb.stats.enabledDocs} / ${kb.stats.totalDocs}` },
            { label: '离线切块', value: `${kb.stats.totalChunks} 片段` },
          ],
          items: kb.docs.length
            ? kb.docs.slice(0, 8).map(d => ({ label: d.title, badge: d.enabled ? `${d.chunkCount} 块` : '已停用', detail: d.preview.slice(0, 100) }))
            : [{ label: '尚无规范文档', detail: '点击右上角设置 → 规范知识库导入 .md 文档，并开启底部「知识库」开关' }],
        })
      }
      return true
    }

    if (cmd.name === 'usage') {
      const u = await getUsageSummary(desktop)
      pushSystemCard({
        title: '本地用量与费用账本',
        subtitle: '打开右上角「设置 → 用量统计」查看供应商/模型分布图与最近调用日志。',
        metrics: [
          { label: '累计用量', value: formatTokenCount(u.totalTokens) },
          { label: '缓存命中率', value: `${Math.round((u.cacheHitRate || 0) * 100)}%` },
          { label: '调用次数', value: `${u.okCalls}/${u.totalCalls} 成功` },
          { label: '估算费用 / 脱敏', value: `$${u.estimatedCostUsd.toFixed(4)} · 脱敏 ${u.redactedTotal}` },
        ],
      })
      return true
    }

    if (cmd.name === 'changes') {
      setShowChanges(v => !v)
      return true
    }

    if (cmd.name === 'compact') {
      const compacted = compactLlmMessages(llmMessages.current, 2)
      if (!compacted) {
        pushSystemCard({
          title: '当前对话上下文已足够精简',
          subtitle: `当前仅 ${llmMessages.current.length} 条消息（约 ${formatTokenCount(estimateMessageTokens(llmMessages.current))} tok），无需压缩。`,
        })
      } else {
        llmMessages.current = compacted.messages
        if (hasExternalMcpTaint(compacted.messages)) sessionTaintedRef.current = true
        setRows(current => [
          ...current,
          { id: `cmp-${crypto.randomUUID()}`, role: 'compaction', text: '上下文已压缩', compaction: compacted.info },
        ])
      }
      return true
    }

    return false
  }, [activeProvider, autoCompactTokens, activeModel, availability?.tone, captureCanvasAttachment, recordCheckpoint, desktop, editor, endpoint, freshConversation, getBridge, locale, page?.id, page?.name, permissionMode, providers, pushSystemCard, sessionUsage.inputTokens, sessionUsage.outputTokens, sessionUsage.totalTokens, sketchMode, snapshot.doc, snapshot.selection, useKnowledgeBase])

  const stopGeneration = useCallback(() => {
    const streaming = abortRef.current
    streaming?.abort()
    const local = localAbortRef.current
    if (local) {
      local.abort()
      localAbortRef.current = null
      // The local turn cannot be aborted at the transport level; drop its
      // ticket so a late response never applies, and release the composer now.
      generation.current += 1
      setBusy(false)
    }
    if (permResolverRef.current) {
      permResolverRef.current('deny')
      permResolverRef.current = null
      setPendingPermission(null)
    }
    if (writeResolverRef.current) {
      writeResolverRef.current(false)
      writeResolverRef.current = null
      setLocalWritePrompt(null)
    }
    setPendingQueue([])
    if (!streaming) void cancelTurn(desktop, endpoint, session.current)
  }, [desktop, endpoint])

  const canUseStreamingMcp = useCallback((useLocalRules?: boolean) => {
    if (useLocalRules) return false
    const isLocalMode = availability?.tone === 'local' || activeProvider?.kind === 'local'
    if (isLocalMode) return false
    if (desktop?.designAgent) {
      return typeof desktop.designAgent.stream === 'function' && typeof desktop.designAgent.onStreamEvent === 'function' && Boolean(activeProvider && activeProvider.kind !== 'local')
    }
    return Boolean(endpoint)
  }, [activeProvider, availability?.tone, desktop, endpoint])

  const requestLocalWriteConfirmation = useCallback((summary: string[], pageName: string) => new Promise<boolean>(resolve => {
    writeResolverRef.current = resolve
    setLocalWritePrompt({ summary, pageName, resolve })
  }), [])

  const decideLocalWrite = useCallback((allowed: boolean) => {
    const resolver = writeResolverRef.current
    writeResolverRef.current = null
    setLocalWritePrompt(null)
    resolver?.(allowed)
  }, [])

  const handlePermissionDecision = useCallback((decision: 'allow' | 'allow-session' | 'deny') => {
    const resolver = permResolverRef.current
    permResolverRef.current = null
    setPendingPermission(null)
    resolver?.(decision)
  }, [])

  const send = useCallback(async (
    message: string,
    pageId = target,
    options?: {
      useLocalRules?: boolean
      images?: ToolExecutionImage[]
      attachments?: PromptAttachment[]
      editCut?: { rows: Row[]; llmMessages: LlmMessage[] }
      selection?: readonly string[]
      skillNote?: string
    },
  ) => {
    const text = message.trim()
    if (!text) return

    // Nomi Pending Message Queue: if already generating, queue this follow-up instead of dropping it
    if (busy) {
      if (text.startsWith('/')) return
      const queuedAttachments = options?.attachments ?? [...attachments]
      const queuedImages = options?.images ?? attachmentToToolImages(queuedAttachments)
      const queuedSelection = (options?.selection ?? editor.state.selection).slice()
      const queuedSkillNote = options?.skillNote ?? (activeSkillNote || undefined)
      setPendingQueue(prev => [
        ...prev,
        {
          id: `q-${crypto.randomUUID()}`,
          text,
          pageId,
          selection: queuedSelection,
          ...(queuedImages.length ? { images: queuedImages } : {}),
          ...(queuedAttachments.length ? { attachments: queuedAttachments } : {}),
          ...(queuedSkillNote ? { skillNote: queuedSkillNote } : {}),
        },
      ])
      setInput('')
      clearAttachments()
      setExcludedSelection([])
      if (!options?.skillNote && activeSkillNote) setActiveSkillNote('')
      return
    }

    if (text.startsWith('/') && !options?.useLocalRules) {
      try {
        const handled = await executeSlashCommand(text)
        if (handled) {
          setInput('')
          return
        }
      } catch (slashErr) {
        setError(slashErr instanceof Error ? slashErr.message : String(slashErr))
        return
      }
    }

    if (!userPages(editor.state.doc).some(item => item.id === pageId)) {
      setError('指定的页面不在当前文档中')
      return
    }

    if (!options?.useLocalRules) {
      const quotaViolation = await checkProviderQuota(activeProvider?.id, desktop)
      if (quotaViolation) {
        setError(providerQuotaMessage(quotaViolation, attachmentLocaleFor(locale)))
        return
      }
    }

    const ticket = generation.current
    const sessionId = session.current
    const pendingAttachments = options?.attachments ?? [...attachments]
    const pendingImages = options?.images ?? attachmentToToolImages(pendingAttachments)
    const attachmentContext = buildAttachmentContext(pendingAttachments)
    const kitContext = buildMakeKitContextForIds(kits, attachedKitIds)
    const pendingAttachmentMeta = pendingAttachments.map(attachment => promptAttachmentMeta(attachment, attachmentLocaleFor(locale)))
    const pendingKitNames = kits.filter(kit => attachedKitIds.includes(kit.id)).map(kit => kit.name)
    const extraContext = [kitContext, attachmentContext].filter(Boolean).join('\n')
    const effectiveSkillNote = options?.skillNote ?? activeSkillNote
    const skillPrefix = effectiveSkillNote ? `[请先调用 design_skill_load 加载并遵循技能 "${effectiveSkillNote}"]\n` : ''
    const referencedIds = parseLayerRefs(text).map(ref => ref.id)
    const requestedSelection = options?.selection ?? editor.state.selection
    const layerContext = buildLayerContextBlock(editor.state.doc, requestedSelection, referencedIds, uiMode)
    const contextPrefix = layerContext ? `${layerContext}\n` : ''
    const effectiveMessage = `${skillPrefix}${extraContext ? `${extraContext}\n` : ''}${contextPrefix}${text}`
    const editCut = options?.editCut

    if (editCut) {
      const cutMessages = sanitizeLlmMessages(editCut.llmMessages)
      llmMessages.current = cutMessages
      sessionTaintedRef.current = sessionTaintedRef.current || hasExternalMcpTaint(cutMessages)
      setEditingDraft(null)
    }
    pageDrafts.current.delete(pageId)

    setBusy(true)
    setError('')
    setModelSetupNeeded(false)
    setLayerNotice('')
    setFailurePrompt(null)
    setInput('')
    setCursorPos(0)
    clearAttachments()
    setExcludedSelection([])
    setTurnChangeIds([])
    if (!options?.skillNote && activeSkillNote) setActiveSkillNote('')

    // Streaming live-MCP path for configured models
    if (canUseStreamingMcp(options?.useLocalRules)) {
      const userRowId = `user-${crypto.randomUUID()}`
      const agentRowId = `agent-${crypto.randomUUID()}`
      const controller = new AbortController()
      abortRef.current = controller

      setRows(current => [
        ...(editCut ? editCut.rows : current),
        { id: userRowId, role: 'user', text, ...(pendingImages.length ? { images: pendingImages } : {}), ...(pendingAttachmentMeta.length ? { attachmentMeta: pendingAttachmentMeta } : {}), ...(pendingKitNames.length ? { kitNames: pendingKitNames } : {}) },
        { id: agentRowId, role: 'agent', text: '', reasoning: '', tools: [], streaming: true },
      ])

      const bridge = getBridge()
      const checkpointBefore = captureCanvasSnapshot(editor)
      const checkpointChanges: DesignChangeItem[] = []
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
          model: activeModel || undefined,
          targetPageId: pageId,
          priorMessages: sanitizeLlmMessages(llmMessages.current),
          userMessage: effectiveMessage,
          userRowId,
          images: pendingImages,
          bridge,
          gate: gateRef.current,
          selection: requestedSelection,
          permissionMode,
          sessionAutoApproved: sessionAutoApprovedRef.current,
          sessionTainted: sessionTaintedRef.current,
          useKnowledgeBase,
          autoCompactTokens,
          signal: controller.signal,
          callbacks: {
            onMeta: meta => {
              if (ticket !== generation.current) return
              setActor(`执行者：${meta.provider} · ${meta.model}`)
              updateAgentRow(row => ({
                ...row,
                provider: meta.provider,
                model: meta.model,
                ...(meta.fallbackFrom ? { fallbackFrom: meta.fallbackFrom } : {}),
                ...(meta.redactedCount ? { redactedCount: (row.redactedCount || 0) + meta.redactedCount } : {}),
              }))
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
            onTaskPlan: plan => {
              if (ticket === generation.current) setTaskPlan(plan)
            },
            onChanges: newChanges => {
              if (ticket === generation.current && newChanges.length > 0) {
                checkpointChanges.push(...newChanges)
                setDesignChanges(prev => [...newChanges, ...prev].slice(0, 120))
                setTurnChangeIds(prev => [...newChanges.map(change => change.id), ...prev].slice(0, 120))
              }
            },
            onCompact: info => {
              if (ticket !== generation.current) return
              setRows(current => {
                const idx = current.findIndex(r => r.id === userRowId)
                const bar: Row = { id: `cmp-${crypto.randomUUID()}`, role: 'compaction', text: '上下文已自动压缩', compaction: info }
                if (idx >= 0) {
                  return [...current.slice(0, idx), bar, ...current.slice(idx)]
                }
                return [...current, bar]
              })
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
        llmMessages.current = sanitizeLlmMessages(result.messages)
        if (result.sessionAutoApproved !== undefined) sessionAutoApprovedRef.current = result.sessionAutoApproved
        if (result.sessionTainted || hasExternalMcpTaint(llmMessages.current)) sessionTaintedRef.current = true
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
          setFailurePrompt({ message: text, pageId, selection: requestedSelection.slice(), ...(pendingImages.length ? { images: pendingImages } : {}), ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}), ...(effectiveSkillNote ? { skillNote: effectiveSkillNote } : {}) })
        }

        const turnCheckpoint = checkpointChanges.length > 0
          ? recordCheckpoint({ sessionId, turnId: agentRowId, prompt: text, toolName: checkpointChanges[0]?.toolName, before: checkpointBefore, changes: checkpointChanges })
          : null
        setRows(current => {
          const updated = current.map(row =>
            row.id === agentRowId
              ? {
                  ...row,
                  text: result.text || (result.cancelled ? '已停止生成。' : result.error?.message || row.text),
                  reasoning: result.reasoning || row.reasoning,
                  tools: result.tools,
                  fallbackFrom: result.fallbackFrom || row.fallbackFrom,
                  redactedCount: result.redactedCount || row.redactedCount,
                  usage: result.usage.totalTokens > 0 ? result.usage : row.usage,
                  streaming: false,
                  ...(turnCheckpoint ? { checkpointId: turnCheckpoint.id } : {}),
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
        setFailurePrompt({ message: text, pageId, selection: requestedSelection.slice(), ...(pendingImages.length ? { images: pendingImages } : {}), ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}), ...(effectiveSkillNote ? { skillNote: effectiveSkillNote } : {}) })
        updateAgentRow(row => ({ ...row, text: row.text || msg, streaming: false }))
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        if (ticket === generation.current) setBusy(false)
      }
      return
    }

    // Legacy / local-rules synchronous turn path (preserves 100% of existing lifecycle & availability behavior)
    const context = snapshotContext(editor, pageId, text, requestedSelection)
    const fence: AgentFence = { documentId: context.document_id, session: context.session, revision: context.revision }
    const baseRows = editCut?.rows
    const withPromptMeta = (items: Row[]) => {
      if (!pendingAttachmentMeta.length && !pendingKitNames.length) return items
      const index = items.map(row => row.role).lastIndexOf('user')
      if (index < 0) return items
      return items.map((row, i) => i === index ? { ...row, ...(pendingAttachmentMeta.length ? { attachmentMeta: pendingAttachmentMeta } : {}), ...(pendingKitNames.length ? { kitNames: pendingKitNames } : {}) } : row)
    }
    const finishLocalRows = (turn: AgentTurn, extra?: Row[]) => {
      setRows(current => {
        const updated = withPromptMeta(rowsFrom(turn, baseRows ?? current))
        const withExtra = extra?.length ? [...updated, ...extra] : updated
        persistCurrentSession(withExtra, sessionUsage)
        return withExtra
      })
    }
    const localController = new AbortController()
    localAbortRef.current = localController
    let localCheckpointId: string | undefined
    try {
      const turn = await requestTurn(desktop, endpoint, {
        session_id: sessionId,
        message: extraContext ? `${extraContext}\n${text}` : text,
        history: history.current,
        context,
        use_local_rules: options?.useLocalRules === true,
      })
      if (ticket !== generation.current || localController.signal.aborted) return
      history.current = [...history.current, text].slice(-12)
      if (turn.failure) {
        setActor(assistantStatus(turn.assistant, turn.failure))
        setError(turn.failure.message)
        setFailurePrompt({ message: text, pageId, selection: requestedSelection.slice(), ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}), ...(effectiveSkillNote ? { skillNote: effectiveSkillNote } : {}) })
        setRows(current => {
          const updated = withPromptMeta(rowsFrom(turn, baseRows ?? current))
          persistCurrentSession(updated, sessionUsage)
          return updated
        })
        return
      }
      if (turn.operations.length) {
        const plannedChanges = summarizeAgentOperations(editor, turn.operations, 20, locale)
        if (permissionMode === 'plan') {
          // Plan mode is a read-only preview. Never submit the batch, so node
          // properties, the current page and the undo stack stay untouched.
          setActor(assistantStatus(turn.assistant, null))
          finishLocalRows(turn, [{
            id: `plan-${crypto.randomUUID()}`,
            role: 'plan',
            text: planModePreviewText(plannedChanges, locale),
          }])
          return
        }
        if (permissionMode === 'ask') {
          const allowed = await requestLocalWriteConfirmation(plannedChanges, page?.name || pageId)
          if (ticket !== generation.current || localController.signal.aborted) return
          if (!allowed) {
            setActor(assistantStatus(turn.assistant, null))
            setRows(current => {
              const updated = withPromptMeta(rowsFrom(turn, baseRows ?? current))
              const cancelled: Row[] = [
                ...updated,
                { id: `cancelled-${crypto.randomUUID()}`, role: 'agent', text: tr('已取消写入，画布保持不变。') },
              ]
              persistCurrentSession(cancelled, sessionUsage)
              return cancelled
            })
            return
          }
        }
        const beforeSnap = captureCanvasSnapshot(editor)
        const applied = await applyAgentOperations(editor, turn.operations, turn.skills.includes('detail-adjust') ? '细节调整' : '一键出图', turn.mutationId, fence)
        if (ticket !== generation.current || localController.signal.aborted) return
        if (!applied.ok) {
          const reason = explainApplyFailure(applied.error)
          setError(reason)
          setActor('')
          setRows(current => {
            const updated = withPromptMeta([...(baseRows ?? current), { id: `user-${crypto.randomUUID()}`, role: 'user' as const, text }, { id: `conflict-${crypto.randomUUID()}`, role: 'agent' as const, text: reason }])
            persistCurrentSession(updated, sessionUsage)
            return updated
          })
          return
        }
        const diff = diffCanvasSnapshots(beforeSnap, captureCanvasSnapshot(editor), 'local-rules')
        if (diff.length > 0) {
          setDesignChanges(prev => [...diff, ...prev].slice(0, 120))
          setTurnChangeIds(diff.map(change => change.id))
          localCheckpointId = recordCheckpoint({ sessionId, turnId: `turn-${crypto.randomUUID()}`, prompt: text, toolName: 'local-rules', before: beforeSnap, changes: diff }).id
        }
      }
      if (ticket !== generation.current || localController.signal.aborted) return
      setActor(assistantStatus(turn.assistant, null))
      setRows(current => {
        const updated = attachCheckpointToRows(withPromptMeta(rowsFrom(turn, baseRows ?? current)), localCheckpointId)
        persistCurrentSession(updated, sessionUsage)
        return updated
      })
      const failed = !turn.operations.length ? turn.items.find(item => String(item.type) === 'McpToolCall' && String(item.status) === 'Failed') : undefined
      if (failed) setError(String(failed.error || turn.summary || '操作没有执行'))
      if (permissionMode !== 'plan' && turn.targetPageId && (pinned !== null || turn.targetPageId !== editor.state.page) && editor.state.doc.pages.some(item => item.id === turn.targetPageId)) {
        pinnedDocument.current = editor.state.doc.id
        setPinned(turn.targetPageId)
      }
    } catch (failure) {
      if (ticket !== generation.current || localController.signal.aborted) return
      const message = failure instanceof Error ? failure.message : '设计助手失败'
      setError(message)
      setFailurePrompt({ message: text, pageId, selection: requestedSelection.slice(), ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}), ...(effectiveSkillNote ? { skillNote: effectiveSkillNote } : {}) })
    } finally {
      if (localAbortRef.current === localController) localAbortRef.current = null
      if (ticket === generation.current) setBusy(false)
    }
  }, [activeModel, activeProvider?.id, activeProvider?.model, activeSkillNote, attachments, attachedKitIds, autoCompactTokens, busy, canUseStreamingMcp, clearAttachments, desktop, editor, endpoint, executeSlashCommand, getBridge, kits, locale, page?.name, permissionMode, persistCurrentSession, recordCheckpoint, requestLocalWriteConfirmation, sessionUsage, target, uiMode, useKnowledgeBase])

  const contextSelection = useMemo(
    () => snapshot.selection.filter(id => !excludedSelection.includes(id)),
    [snapshot.selection, excludedSelection],
  )
  // A per-prompt exclusion never outlives the canvas selection it referred to.
  const selectionKey = snapshot.selection.join('\n')
  useEffect(() => { setExcludedSelection([]) }, [selectionKey])

  const submitComposer = (text: string, pageId = target) => {
    if (editingDraft) {
      void send(text, pageId, { editCut: { rows: editingDraft.rows, llmMessages: editingDraft.llmMessages }, selection: contextSelection })
      return
    }
    void send(text, pageId, { selection: contextSelection })
  }
  const submitComposerRef = useRef<(text: string) => void>(() => {})
  submitComposerRef.current = submitComposer
  // The child can still show the preceding document during the publication
  // debounce. Bind undo to the published edit, even across a same-ID reopen.
  const publishedUndo = useRef<{ token: string; editor: Editor; generation: number; version: number } | null>(null)
  const publishUndo = () => {
    if (!editor.canUndo || editor.interactionActive) {
      publishedUndo.current = null
      return { canUndo: false }
    }
    let current = publishedUndo.current
    if (!current || current.editor !== editor || current.generation !== editor.sessionGeneration ||
        current.version !== editor.state.version) {
      current = { token: crypto.randomUUID(), editor, generation: editor.sessionGeneration, version: editor.state.version }
      publishedUndo.current = current
    }
    return { canUndo: true, undoToken: current.token }
  }
  const assistantSnapshot = () => ({
    locale: (attachmentLocaleFor(locale)) as 'en' | 'zh-CN',
    title: tr('设计助手'),
    appearance: sketchAppearance,
    context: [editor.state.doc.name, page?.name,
      editor.state.selection.length
        ? editor.state.selection.map(id => editor.state.doc.nodes[id]?.name).filter(Boolean).slice(0, 4).join(', ') ||
          (locale === 'en' ? `${editor.state.selection.length} selected` : `已选 ${editor.state.selection.length} 层`)
        : undefined]
      .filter(Boolean).join(' · ').slice(0, 600),
    messages: assistantWindowMessages(rows),
    draft: input.slice(0, 20000),
    busy,
    plan: assistantWindowPlan(taskPlan),
    changeCount: designChanges.length,
    ...publishUndo(),
    ...assistantWindowTransient({ error, permission: pendingPermission, write: localWritePrompt }),
  })
  useEffect(() => {
    const host = assistantWindowHost()
    if (!host) return
    return host.subscribe(event => {
      if (event.kind === 'prompt') submitComposerRef.current(event.text)
      else if (event.kind === 'draft') setInput(event.text)
      else if (event.kind === 'undo') {
        const current = publishedUndo.current
        if (!current || current.token !== event.undoToken || current.editor !== editor ||
            current.generation !== editor.sessionGeneration || current.version !== editor.state.version ||
            editor.interactionActive || !editor.canUndo) return
        publishedUndo.current = null
        editor.undo()
      }
      else if (event.kind === 'plan-dismiss') setTaskPlan(null)
      else if (event.kind === 'stop') stopGeneration()
      else if (event.kind === 'permission-decision') handlePermissionDecision(event.decision)
      else if (event.kind === 'write-decision') decideLocalWrite(event.allow)
      else if (event.kind === 'closed') { publishedUndo.current = null; setPoppedOut(false) }
    })
  }, [editor, stopGeneration, handlePermissionDecision, decideLocalWrite])
  useEffect(() => {
    const host = assistantWindowHost()
    if (!host || !poppedOut) return
    const timer = setTimeout(() => { void host.update(assistantSnapshot()).catch(() => {}) }, 120)
    return () => clearTimeout(timer)
  }, [poppedOut, rows, input, busy, locale, page?.name, editor, editor.sessionGeneration, editor.state.selection.length, snapshot.version, taskPlan, designChanges, sketchAppearance, error, pendingPermission, localWritePrompt])

  const popOutAssistant = async () => {
    const host = assistantWindowHost()
    if (!host) return
    try {
      const result = await host.open(assistantSnapshot())
      if (result.status === 'ok') setPoppedOut(true)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '无法打开独立助手窗口')
    }
  }

  // Auto-dispatch next pending queued message once the current turn finishes
  useEffect(() => {
    if (busy || pendingQueue.length === 0) return
    const [next, ...rest] = pendingQueue
    setPendingQueue(rest)
    void send(next.text, next.pageId, {
      images: next.images,
      ...(next.attachments?.length ? { attachments: next.attachments } : {}),
      selection: next.selection,
      ...(next.skillNote ? { skillNote: next.skillNote } : {}),
    })
  }, [busy, pendingQueue, send])

  const appliedTarget = useRef<AgentTargetDetail | null>(null)
  useEffect(() => {
    if (!initial?.pageId || appliedTarget.current === initial) return
    appliedTarget.current = initial
    if (!editor.state.doc.pages.some(item => item.id === initial.pageId)) {
      pinnedDocument.current = editor.state.doc.id
      setPinned(initial.pageId)
      setError('指定的页面不在当前文档中')
      return
    }
    const previous = initial.previousPageId ?? lastTarget.current
    if (previous !== initial.pageId) {
      if (input) pageDrafts.current.set(previous, input)
      lastTarget.current = initial.pageId
    }
    pinnedDocument.current = editor.state.doc.id
    setPinned(initial.pageId)
    if (initial.send === false) {
      const draft = pageDrafts.current.get(initial.pageId)
      if (draft !== undefined) {
        // A page entry never overwrites text the user already wrote for this page.
        setInput(draft)
      } else if (previous !== initial.pageId || !input.trim()) {
        setInput(initial.prompt || '')
      }
      queueMicrotask(() => composerRef.current?.focus({ preventScroll: true }))
      return
    }
    const pageId = initial.pageId
    const action = initial.selectionAction
    const prompt = initial.prompt
    if (action) {
      const block = (message: string) => {
        setError(message)
        setModelSetupNeeded(true)
      }
      if (!desktop?.designAgent) {
        if (prompt) void send(prompt, pageId)
        return
      }
      void desktop.designAgent.status().then(result => {
        if (result.status !== 'ok') {
          block(result.status === 'cancelled' ? tr('已取消') : result.message || tr('设计助手不可用'))
          return
        }
        if (agentAvailability(result).tone === 'local') {
          block(selectionAiLocalBlockedMessage(action, locale))
          return
        }
        if (prompt) void send(prompt, pageId)
      }).catch(failure => {
        block(failure instanceof Error ? failure.message : tr('设计助手不可用'))
      })
      return
    }
    if (prompt) void send(prompt, pageId)
    else queueMicrotask(() => composerRef.current?.focus({ preventScroll: true }))
  }, [initial])

  const loadSession = (saved: SavedSession) => {
    if (busy || saved.documentId !== editor.state.doc.id) return
    const restoredMessages = sanitizeLlmMessages(saved.llmMessages || [])
    generation.current += 1
    session.current = saved.id
    llmMessages.current = restoredMessages
    sessionAutoApprovedRef.current = false
    sessionTaintedRef.current = Boolean(saved.sessionTainted) || hasExternalMcpTaint(restoredMessages)
    history.current = []
    gateRef.current.reset()
    setRows(saved.rows || [])
    setSessionUsage(saved.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 })
    setError('')
    setModelSetupNeeded(false)
    setFailurePrompt(null)
    setTaskPlan(null)
    setEditingDraft(null)
    setExcludedSelection([])
    setDesignChanges([])
    setTurnChangeIds([])
    setShowChanges(false)
    setInput('')
    // Make this the most recent conversation for the file so switching away
    // and back restores the conversation the user was last reading.
    commitSavedSessions([
      { ...saved, updatedAt: Date.now() },
      ...savedSessionsRef.current.filter(item => item.id !== saved.id),
    ])
  }

  /** Remove one retained conversation, bounded by the same 24-slot store.
   * Deleting the open conversation leaves the panel in a fresh one instead of
   * silently showing rows that no longer have a history entry. */
  const deleteSession = (saved: SavedSession) => {
    if (busy || saved.documentId !== editor.state.doc.id) return
    commitSavedSessions(savedSessionsRef.current.filter(item => item.id !== saved.id))
    if (saved.id === session.current) resetConversationView(saved.id)
  }

  useEffect(() => {
    if (!active) return
    if (resumeSerial > 0 && resumeSerial !== lastResumeSerial.current) {
      lastResumeSerial.current = resumeSerial
      if (!busy && rows.length === 0 && visibleSessions.length > 0) {
        loadSession(visibleSessions[0])
      }
      queueMicrotask(() => composerRef.current?.focus({ preventScroll: true }))
    }
    if (focusSerial > 0 && focusSerial !== lastFocusSerial.current) {
      lastFocusSerial.current = focusSerial
      queueMicrotask(() => composerRef.current?.focus({ preventScroll: true }))
    }
  }, [active, busy, focusSerial, resumeSerial, rows.length, visibleSessions])

  const copyRowText = (row: Row) => {
    void navigator.clipboard?.writeText(row.text).catch(() => {})
    setCopiedRowId(row.id)
    setTimeout(() => setCopiedRowId(curr => (curr === row.id ? null : curr)), 1400)
  }

  const editAndResendRow = (rowIndex: number) => {
    if (busy) return
    const targetRow = rows[rowIndex]
    if (!targetRow || targetRow.role !== 'user') return
    const keptRows = rows.slice(0, rowIndex)
    // Do not mutate the visible conversation until the edited prompt is
    // actually submitted. The snapshot can be restored without loss.
    setEditingDraft({
      rowIndex,
      rows: keptRows,
      llmMessages: truncateLlmMessagesBeforeUser(rows, rowIndex, llmMessages.current),
      inputBefore: input,
    })
    setInput(targetRow.text)
    setError('')
    setCursorPos(targetRow.text.length)
    queueMicrotask(() => {
      const el = composerRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(targetRow.text.length, targetRow.text.length)
    })
  }

  const cancelEditingDraft = () => {
    const draft = editingDraft
    if (!draft) return
    setEditingDraft(null)
    setInput(draft.inputBefore)
    setError('')
    queueMicrotask(() => composerRef.current?.focus({ preventScroll: true }))
  }

  const closeAssistant = useCallback(() => {
    setSlashDismissed(true)
    setMentionDismissed(true)
    setSlashIndex(0)
    setMentionIndex(0)
    setLightboxSrc(null)
    onClose()
  }, [onClose])

  const dismissEntry = () => {
    if (localWritePrompt) { decideLocalWrite(false); return }
    if (editingDraft) { cancelEditingDraft(); return }
    if (input) pageDrafts.current.set(target, input)
    closeAssistant()
    queueMicrotask(() => document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true }))
  }

  const regenerateFromRow = (rowIndex: number) => {
    if (busy) return
    setEditingDraft(null)
    let userIdx = -1
    for (let i = rowIndex - 1; i >= 0; i -= 1) {
      if (rows[i].role === 'user') { userIdx = i; break }
    }
    if (userIdx < 0) return
    const promptText = rows[userIdx].text
    const keptRows = rows.slice(0, userIdx)
    const cutMessages = sanitizeLlmMessages(truncateLlmMessagesBeforeUser(rows, userIdx, llmMessages.current))
    llmMessages.current = cutMessages
    sessionTaintedRef.current = sessionTaintedRef.current || hasExternalMcpTaint(cutMessages)
    setRows(keptRows)
    void send(promptText)
  }

  const forkAtRow = (rowIndex: number) => {
    if (busy) return
    const slicedRows = rows.slice(0, rowIndex + 1)
    const forkedMessages = sanitizeLlmMessages(truncateLlmMessagesThroughRow(rows, rowIndex, llmMessages.current))
    const forkedTainted = sessionTaintedRef.current || hasExternalMcpTaint(forkedMessages)
    const forkedId = `fork-${crypto.randomUUID()}`
    const firstUser = slicedRows.find(r => r.role === 'user')?.text || '设计分支'
    const forked: SavedSession = {
      id: forkedId,
      title: `分支 · ${firstUser.slice(0, 20)}`,
      rows: slicedRows,
      llmMessages: forkedMessages,
      usage: { ...sessionUsage },
      updatedAt: Date.now(),
      documentId: editor.state.doc.id,
      ...(forkedTainted ? { sessionTainted: true } : {}),
    }
    session.current = forkedId
    llmMessages.current = forkedMessages
    sessionAutoApprovedRef.current = false
    sessionTaintedRef.current = forkedTainted
    setRows(slicedRows)
    setEditingDraft(null)
    commitSavedSessions([forked, ...savedSessionsRef.current.filter(item => item.id !== forked.id)])
  }

  const handleLogScroll = () => {
    const el = scroller.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    setShowJump(distFromBottom > 80)
  }

  const scrollToBottom = () => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })
    setShowJump(false)
  }

  useEffect(() => {
    if (!showJump) {
      scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
    }
  }, [rows, busy, pendingPermission, pendingQueue, showJump])

  const compare = async () => {
    const selected = comparisonFile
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
      const report = sketchRoundTripGaps(editor.state.doc, locale)
      setGaps(report.gaps); setGapLabel('当前文档 Sketch 往返')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Sketch 导出失败') }
  }

  const cyclePermissionMode = () => {
    const order: PermissionMode[] = ['auto', 'ask', 'plan']
    const next = order[(order.indexOf(permissionMode) + 1) % order.length]
    permissionTouchedRef.current = true
    setPermissionMode(next)
  }

  const selectProviderAndModel = async (providerId: string, modelId: string) => {
    if (busy || switchingRef.current) return
    // Same connection: only the model id changes; the host connection stays.
    if (!desktop?.designAgent || providerId === activeProvider?.id) {
      setSelectedModel(modelId)
      setModelOwner(providerId)
      return
    }
    const failureText = (detail: string) => {
      const current = activeProvider?.name || (locale === 'en' ? 'Local assistant' : '本机模式')
      const base = locale === 'en'
        ? `${tr('切换连接失败，仍在使用')} “${current}”`
        : `${tr('切换连接失败，仍在使用')}「${current}」`
      return detail ? `${base}：${detail}` : base
    }
    switchingRef.current = true
    setSwitching(true)
    setError('')
    try {
      const res = await desktop.designAgent.activate({ id: providerId })
      if (res.status !== 'ok') {
        // The switch was rejected. Ownership stays with the last successfully
        // active connection: the target model is dropped instead of painted on
        // top of the old endpoint, and the next send keeps the old provider id.
        setError(failureText(res.status === 'cancelled' ? tr('已取消') : res.message))
        return
      }
      // The host confirmed the activation, so the target connection now owns the
      // model. The local provider list updates first to keep the label and the
      // next request in step while the authoritative status refresh is in flight.
      setProviders(current => current.map(item => ({ ...item, active: item.id === providerId })))
      setSelectedModel(modelId)
      setModelOwner(providerId)
      window.dispatchEvent(new Event(AGENT_CONNECTION_CHANGED))
    } catch (failure) {
      setError(failureText(failure instanceof Error ? failure.message : ''))
    } finally {
      switchingRef.current = false
      setSwitching(false)
    }
  }

  const targetLine = !page
    ? tr('指定页面已不存在')
    : locale === 'en'
      ? `${followingCurrent ? 'Edits' : 'Will edit'} “${page.name}”. ${tr('点名其他页面时，助手会改那一页。')}`
      : `${followingCurrent ? '默认改' : '将修改'}「${page.name}」。${tr('点名其他页面时，助手会改那一页。')}`

  return (
    <aside className="design-agent-panel" aria-label={tr('设计助手')} onKeyDown={event => {
      if (event.key !== 'Escape' || settingsOpen || lightboxSrc || event.defaultPrevented) return
      // Escape inside an open slash/@ palette or child popover closes only that overlay.
      if (slashMatches.length > 0 || mentionMatches.length > 0) return
      if (document.querySelector('.nomi-model-popover, .nomi-ctx-ring-tip')) return
      event.preventDefault()
      event.stopPropagation()
      dismissEntry()
    }}>
      <header className="design-agent-header">
        <h2>
          <Sparkles size={14} />
          <span className="design-agent-title-text">{tr('设计助手')}</span>
        </h2>
        <button
          type="button"
          className="nomi-header-icon-btn"
          aria-label={locale === 'en' ? 'Open AI assistant settings' : '打开 AI 助手设置'}
          title={locale === 'en' ? 'Models, privacy, usage, MCP, skills, design memory, and knowledge base' : '模型与套餐、路由隐私、用量、MCP、技能、设计记忆与知识库'}
          onClick={() => setSettingsOpen('models')}
        >
          <Settings size={13} />
        </button>
        {onToggleFloating && (
          <button
            type="button"
            className="nomi-header-icon-btn"
            aria-label={floating
              ? (locale === 'en' ? 'Dock assistant back to the sidebar' : '将设计助手停靠回侧栏')
              : (locale === 'en' ? 'Pop out assistant to a floating window' : '将设计助手弹出为浮动窗口')}
            title={floating
              ? (locale === 'en' ? 'Dock to sidebar' : '停靠回侧栏')
              : (locale === 'en' ? 'Pop out' : '弹出为浮动窗口')}
            aria-pressed={floating}
            onClick={onToggleFloating}
          >
            {floating ? <PanelRight size={13} /> : <ExternalLink size={13} />}
          </button>
        )}
        {assistantWindowHost() && <button
          type="button"
          className="nomi-header-icon-btn"
          data-testid="assistant-popout"
          aria-label={poppedOut
            ? (locale === 'en' ? 'Close the separate assistant window' : '关闭独立助手窗口')
            : (locale === 'en' ? 'Open the assistant in a separate window' : '在独立窗口中打开设计助手')}
          title={poppedOut
            ? (locale === 'en' ? 'Return to sidebar' : '停靠回侧栏')
            : (locale === 'en' ? 'Open in separate window' : '在独立窗口中打开')}
          aria-pressed={poppedOut}
          onClick={() => { if (poppedOut) { void assistantWindowHost()?.close(); setPoppedOut(false) } else void popOutAssistant() }}
        >
          <AppWindow size={13} />
        </button>}
        <button
          type="button"
          className="nomi-header-icon-btn"
          aria-label={tr('新对话')}
          title={tr('新对话')}
          onClick={freshConversation}
        >
          <SquarePen size={13} aria-hidden="true" />
          <span className="nomi-sr-only">{tr('新对话')}</span>
        </button>
        <button
          type="button"
          className="nomi-header-icon-btn"
          aria-label={locale === 'en' ? 'Close the design assistant' : '关闭设计助手'}
          title={locale === 'en' ? 'Close assistant' : '关闭助手'}
          onClick={closeAssistant}
        >
          <X size={13} />
        </button>
      </header>

      {visibleSessions.length > 0 && (
        <div
          className="nomi-session-bar"
          data-session-count={visibleSessions.length}
          aria-label={locale === 'en' ? 'Chat history' : '历史对话'}
        >
          {visibleSessions.map(item => {
            const current = item.id === session.current
            return (
              <span key={item.id} className="nomi-session-item" data-session-id={item.id}>
                <button
                  type="button"
                  className={`nomi-session-tab${current ? ' is-current' : ''}`}
                  aria-current={current ? 'true' : undefined}
                  onClick={() => loadSession(item)}
                  title={item.title}
                >
                  {item.title}
                </button>
                <button
                  type="button"
                  className="nomi-session-delete"
                  data-session-delete={item.id}
                  disabled={busy}
                  aria-label={locale === 'en' ? `Delete chat “${item.title}”` : `删除对话「${item.title}」`}
                  title={busy
                    ? (locale === 'en' ? 'Wait for the current reply before deleting' : '请等待当前回复结束后再删除')
                    : (locale === 'en' ? 'Delete this chat' : '删除这段对话')}
                  onClick={() => deleteSession(item)}
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </span>
            )
          })}
        </div>
      )}

      {availability?.text && (
        <p className={`design-agent-mode is-${availability.tone}`} role={availability.tone === 'error' ? 'alert' : 'status'} data-agent-mode={availability.tone}>
          {tr(availability.text)}
        </p>
      )}
      <p className="design-agent-target" data-target-page={target}>
        <span>{targetLine}</span>
        {pinned !== null && !followingCurrent && page && (
          <>
            {' '}
            <button
              type="button"
              className="design-agent-unpin nomi-pill-btn"
              data-agent-unpin
              title={tr('取消页面固定，回到跟随当前页')}
              onClick={() => setPinned(null)}
            >
              {locale === 'en' ? 'Follow current page' : '跟随当前页'}
            </button>
          </>
        )}
      </p>
      <p className="design-agent-context" data-selection-count={snapshot.selection.length}>
        {selectionContextText(
          snapshot.selection.map(id => snapshot.doc.nodes[id]?.name || id).filter(Boolean),
          snapshot.selection.length,
          page?.name,
          locale,
        )}
      </p>
      {actor && <p className="design-agent-actor" role="status">{tr(actor)}</p>}

      <div className="nomi-log-wrap">
        <div className="design-agent-log" ref={scroller} aria-live="polite" onScroll={handleLogScroll}>
          {rows.length === 0 && (
            <div className="design-agent-empty">
              <p>{sketchMode
                ? tr('用 @ 或「引用选区」插入 画框 / 图形 / 分区 / 层叠 / 组件 图层胶囊，或悬停页面列表里的 AI 做定向修改。')
                : tr('用一键出图生成一整页，或悬停页面列表里的 AI 做定向修改。')}</p>
              <div className="nomi-task-groups" data-testid="agent-task-groups">
                {AGENT_TASK_GROUPS.map((group: AgentTaskGroup) => {
                  const open = taskGroup === group.id
                  return (
                    <div key={group.id} className={`nomi-task-group${open ? ' is-open' : ''}`}>
                      <button
                        type="button"
                        className="nomi-task-group-head"
                        aria-expanded={open}
                        data-task-group={group.id}
                        onClick={() => setTaskGroup(current => current === group.id ? null : group.id)}
                      >
                        <ChevronRight size={12} aria-hidden="true" />
                        <span>{locale === 'en' ? group.labelEn : group.label}</span>
                      </button>
                      {open && (
                        <div className="nomi-task-list">
                          {group.tasks.map(task => {
                            const disabled = busy || (task.needsSelection === true && contextSelection.length === 0)
                            return (
                              <button
                                key={task.id}
                                type="button"
                                className="nomi-task-item"
                                data-task={task.id}
                                disabled={disabled}
                                title={task.needsSelection === true && contextSelection.length === 0
                                  ? (locale === 'en' ? 'Select a layer first' : '请先选择图层')
                                  : (locale === 'en' ? task.detailEn : task.detail)}
                                onClick={() => {
                                  if (disabled) return
                                  void send(task.run.input, target, task.run.kind === 'prompt' ? { selection: contextSelection } : undefined)
                                }}
                              >
                                <span>{locale === 'en' ? task.labelEn : task.label}</span>
                                <small>{locale === 'en' ? task.detailEn : task.detail}</small>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              <div className="nomi-empty-hints">
                <button type="button" className="nomi-empty-pill" onClick={() => void send('/mcp')}>{locale === 'en' ? '/mcp Tools' : '/mcp 查看工具'}</button>
                <button type="button" className="nomi-empty-pill" onClick={() => void send('/memory')}>{locale === 'en' ? '/memory Design memory' : '/memory 设计记忆'}</button>
                <button type="button" className="nomi-empty-pill" onClick={() => void send('/kb')}>{locale === 'en' ? '/kb Knowledge base' : '/kb 规范知识库'}</button>
                <button type="button" className="nomi-empty-pill" onClick={() => void send('/usage')}>{locale === 'en' ? '/usage Usage ledger' : '/usage 用量账本'}</button>
              </div>
            </div>
          )}

          {rows.map((row, rowIndex) => (
            <article key={row.id} className={`design-agent-row is-${row.role}`} data-status={row.status || ''}>
              {row.role === 'compaction' && row.compaction && (
                <ContextCompactionBar info={row.compaction} />
              )}

              {row.role === 'user' && (
                <>
                  {row.images && row.images.length > 0 && (
                    <div className="nomi-attach-row">
                      {row.images.map((img, idx) => (
                        <button key={idx} type="button" className="nomi-img-thumb-btn" onClick={() => setLightboxSrc(img.data)}>
                          <img src={img.data} alt={tr('附带图片')} className="nomi-attach-thumb" style={{ height: 56 }} />
                        </button>
                      ))}
                    </div>
                  )}
                  {(row.attachmentMeta?.some(item => item.kind !== 'image') || (row.kitNames && row.kitNames.length > 0)) && (
                    <div className="nomi-attach-row is-history">
                      {(row.kitNames ?? []).map(name => <span key={`kit-${name}`} className="nomi-kit-pill is-active" data-kit-history={name}>Make Kit · {name}</span>)}
                      {(row.attachmentMeta ?? []).filter(item => item.kind !== 'image').map(item => (
                        <span key={item.id} className="nomi-attach-history-chip" data-attachment-kind={item.kind} title={item.name}>{item.label} · {item.name}</span>
                      ))}
                    </div>
                  )}
                  <div className="nomi-user-bubble">
                    <LayerRichText text={row.text} knownNodeIds={knownNodeIds} onSelectNode={selectCanvasNode} />
                  </div>
                  {!busy && (
                    <div className="nomi-row-actions">
                      <button type="button" className="nomi-row-act-btn" title={tr('编辑并重发')} aria-label={tr('编辑重发')} onClick={() => editAndResendRow(rowIndex)}>
                        <Pencil size={11} />
                      </button>
                      <button type="button" className="nomi-row-act-btn" title={tr('复制')} aria-label={tr('复制消息')} onClick={() => copyRowText(row)}>
                        {copiedRowId === row.id ? <Check size={11} /> : <Copy size={11} />}
                      </button>
                    </div>
                  )}
                </>
              )}

              {row.role === 'plan' && (
                <div className="nomi-plan-box">{translateAgentRuntimeText(row.text, locale)}</div>
              )}

              {row.role === 'tool' && (
                <div className="nomi-plan-box">{translateAgentRuntimeText(row.text, locale)}</div>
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
                  {(row.provider || row.model || row.usage || row.fallbackFrom || (row.redactedCount ?? 0) > 0) && (
                    <div className="nomi-row-meta">
                      {row.provider && <span>{row.provider}</span>}
                      {row.model && <><span className="nomi-row-sep">·</span><span className="nomi-row-model" title={row.model}>{row.model}</span></>}
                      {row.usage && row.usage.totalTokens > 0 && (
                        <><span className="nomi-row-sep">·</span><span>{formatTokenCount(row.usage.totalTokens)} tok</span></>
                      )}
                      {row.fallbackFrom && <span className="nomi-badge-warn">{en ? 'Fallback from' : '故障转移自'} {row.fallbackFrom}</span>}
                      {(row.redactedCount ?? 0) > 0 && <span className="nomi-badge-info">{en ? 'Redacted' : '隐私脱敏'} {row.redactedCount}</span>}
                    </div>
                  )}
                  <AssistantMessageView
                    role="assistant"
                    text={translateAgentRuntimeText(row.text, locale)}
                    reasoning={row.reasoning}
                    tools={row.tools}
                    streaming={row.streaming}
                    locale={locale}
                    knownNodeIds={knownNodeIds}
                    onSelectNode={selectCanvasNode}
                    onUndo={() => editor.undo()}
                    onZoomImage={setLightboxSrc}
                  />
                  {row.checkpointId && (
                    <AiCheckpointCardForRow checkpointId={row.checkpointId} editor={editor} onSelectNode={selectCanvasNode} />
                  )}
                  {!row.streaming && !busy && row.text && (
                    <div className="nomi-row-actions is-left">
                      <button type="button" className="nomi-row-act-btn" title={tr('复制 Markdown')} aria-label={tr('复制回复')} onClick={() => copyRowText(row)}>
                        {copiedRowId === row.id ? <Check size={11} /> : <Copy size={11} />}
                      </button>
                      <button type="button" className="nomi-row-act-btn" title={tr('重新生成')} aria-label={tr('重新生成')} onClick={() => regenerateFromRow(rowIndex)}>
                        <RotateCcw size={11} />
                      </button>
                      <button type="button" className="nomi-row-act-btn" title={tr('从此回复分叉为新对话')} aria-label={tr('分叉对话')} onClick={() => forkAtRow(rowIndex)}>
                        <GitBranch size={11} />
                      </button>
                    </div>
                  )}
                </>
              )}
            </article>
          ))}

          {pendingQueue.map(item => {
            const queuedLayerNames = item.selection
              .map(id => snapshot.doc.nodes[id]?.name || id)
              .filter(Boolean)
            return (
              <div key={item.id} className="nomi-pending" aria-label={tr('已排队消息')}>
                <div className="nomi-pending-bubble">
                  <span>{item.text}</span>
                  <span className="nomi-pending-meta">
                    {queuedLayerNames.length > 0 && (
                      <span className="nomi-pending-selection" data-queued-selection={item.selection.join(',')}>
                        {queuedSelectionLabel(queuedLayerNames, locale)}
                      </span>
                    )}
                    {tr('已排队')}
                    <button
                      type="button"
                      className="nomi-pending-cancel"
                      onClick={() => setPendingQueue(prev => prev.filter(q => q.id !== item.id))}
                    >
                      {tr('取消')}
                    </button>
                  </span>
                </div>
              </div>
            )
          })}

          {pendingPermission && (
            <PermissionCard prompt={pendingPermission} onDecide={handlePermissionDecision} />
          )}
        </div>

        {showJump && (
          <button type="button" className="nomi-jump" onClick={scrollToBottom} aria-label={en ? 'Back to bottom' : '回到底部'}>
            <ArrowDown size={13} />
            <span>{en ? 'Back to bottom' : '回到底部'}</span>
          </button>
        )}
      </div>

      {taskPlan && <TaskPlanCard plan={taskPlan} onDismiss={() => setTaskPlan(null)} />}

      {showChanges && (
        <DesignChangesPanel
          changes={designChanges}
          editor={editor}
          onSelectNode={selectCanvasNode}
          onRevertItem={handleRevertChange}
          onRevertTurn={handleRevertTurn}
          turnCount={turnChangeIds.length}
          onUndo={() => editor.undo()}
          onClear={() => { setDesignChanges([]); setTurnChangeIds([]) }}
          onClose={() => setShowChanges(false)}
        />
      )}

      <details className="design-agent-compare">
        <summary>{tr('导入导出与 Fig / Sketch 差距')}</summary>
        <label className="design-agent-file">
          <span>{tr('选择文件')}</span>
          <HostFileInput aria-label={tr('选择 Fig 或 Sketch')} accept=".fig,.sketch" disabled={busy}
            onFiles={files => setComparisonFile(files[0] ?? null)} />
          <span className="design-agent-file-name">{comparisonFile?.name ?? tr('未选择文件')}</span>
        </label>
        <div className="design-ai-actions">
          <button type="button" disabled={busy} onClick={() => void compare()}>{tr('查看差距')}</button>
          <button type="button" disabled={busy || !comparisonFile || !onImport} onClick={() => { if (comparisonFile) onImport?.(comparisonFile, 'append') }}>{tr('追加导入')}</button>
          <button type="button" disabled={busy || !comparisonFile || !onImport} onClick={() => { if (comparisonFile) onImport?.(comparisonFile, 'open') }}>{tr('打开为文档')}</button>
          <button type="button" disabled={busy} onClick={roundTrip}>{tr('导出 Sketch 并比较往返')}</button>
        </div>
        {gapLabel && <p role="status">{tr(gapLabel)}{gaps.length ? tr(` · ${gaps.length} 处差距`) : tr(' · 没有列出差距')}</p>}
        {!!gaps.length && <ul>{gaps.map(gap => <li key={`${gap.code}-${gap.detail}`}>{tr(gap.detail)}</li>)}</ul>}
      </details>

      <form className="design-agent-composer" onSubmit={event => { event.preventDefault(); submitComposer(input) }}>
        <div className="design-ai-actions">
          <button type="button" disabled={busy} onClick={() => submitComposer(input.trim() || tr('一键出图：做一个可编辑的产品落地页，标题、副标题和三个卖点'))}>{tr('一键出图')}</button>
          <button type="button" disabled={busy} onClick={() => submitComposer(input.trim() || tr('细节调整：把这一页的标题对比加强，圆角 20'))}>{tr('细节调整')}</button>
          {activeSkillNote && (
            <button type="button" className="nomi-pill-btn is-active" onClick={() => setActiveSkillNote('')}>
              {locale === 'en' ? `Skill: ${activeSkillNote} ×` : `技能：${activeSkillNote} ×`}
            </button>
          )}
        </div>

        {editingDraft && (
          <div className="nomi-edit-banner" role="status">
            <Pencil size={12} />
            <span>{locale === 'en' ? 'Editing the next resend — the current conversation stays until you send.' : '正在编辑将重发的消息；发送前当前对话保持不变。'}</span>
            <button type="button" className="nomi-pending-cancel" onClick={cancelEditingDraft}>
              {locale === 'en' ? 'Cancel' : '取消编辑'}
            </button>
          </div>
        )}

        {localWritePrompt && (
          <div className="nomi-write-confirm" role="alertdialog" aria-label={locale === 'en' ? 'Confirm canvas write' : '确认写入画布'}>
            <div className="nomi-write-confirm-head">
              <Shield size={14} />
              <strong>{locale === 'en' ? `Confirm changes to “${localWritePrompt.pageName}”` : `确认修改「${localWritePrompt.pageName}」`}</strong>
            </div>
            <ul>
              {localWritePrompt.summary.map((line, index) => <li key={index}>{line}</li>)}
            </ul>
            <div className="nomi-write-confirm-actions">
              <button type="button" className="nomi-pending-cancel" autoFocus onClick={() => decideLocalWrite(false)}>
                {locale === 'en' ? 'Cancel' : '取消，不写入'}
              </button>
              <button type="button" className="primary" onClick={() => decideLocalWrite(true)}>
                {locale === 'en' ? 'Allow and write' : '允许并写入'}
              </button>
            </div>
          </div>
        )}

        <div
          ref={composerBoxRef}
          data-local-drop-zone="true"
          className={`nomi-composer-box${dragOver ? ' is-dragover' : ''}`}
          onDragOver={event => { event.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={event => {
            event.preventDefault()
            setDragOver(false)
            if (event.dataTransfer?.files?.length) void addFiles(event.dataTransfer.files)
          }}
        >
          {active && slashMatches.length > 0 && !busy && (
            <ComposerPalette anchor={composerBoxRef} active={active} label={locale === 'en' ? 'Slash commands' : '斜杠命令'}>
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
            </ComposerPalette>
          )}

          {active && mentionMatches.length > 0 && !busy && slashMatches.length === 0 && (
            <ComposerPalette anchor={composerBoxRef} active={active} className="nomi-layer-mention-palette" label={locale === 'en' ? 'Reference layer' : '引用图层'}>
              {mentionMatches.map((layer, idx) => (
                <button
                  key={layer.id}
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIndex}
                  className={`nomi-slash-item${idx === mentionIndex ? ' is-selected' : ''}`}
                  onMouseDown={event => {
                    event.preventDefault()
                    pickLayerMention(layer)
                  }}
                >
                  <span className="nomi-slash-cmd">{layer.name}</span>
                  <span className="nomi-slash-desc">
                    {layer.kindLabel}{layer.selected ? (locale === 'en' ? ' · Selected' : ' · 已选') : ''}
                  </span>
                </button>
              ))}
            </ComposerPalette>
          )}

          {snapshot.selection.length > 0 && (
            <div
              className="nomi-layer-pill-bar nomi-context-pill-bar"
              data-testid="agent-selection-context"
              aria-label={locale === 'en' ? 'Selection context for this prompt' : '本次提示的选区上下文'}
            >
              {snapshot.selection.slice(0, 24).map(id => {
                const name = snapshot.doc.nodes[id]?.name || id
                const excluded = excludedSelection.includes(id)
                return (
                  <span key={id} className={`nomi-layer-pill-wrap${excluded ? ' is-excluded' : ''}`}>
                    <button
                      type="button"
                      className={`nomi-node-chip nomi-layer-pill${excluded ? ' is-muted' : ''}`}
                      data-context-node={id}
                      data-excluded={excluded ? 'true' : undefined}
                      title={locale === 'en' ? `Reveal ${name} on canvas` : `在画布中定位 ${name}`}
                      onClick={() => selectCanvasNode(id)}
                    >
                      <Layers size={11} aria-hidden="true" />
                      <span>{name}</span>
                    </button>
                    <button
                      type="button"
                      className="nomi-layer-pill-remove"
                      data-context-toggle={id}
                      aria-pressed={excluded}
                      aria-label={excluded
                        ? (locale === 'en' ? `Include ${name} again` : `重新附带 ${name}`)
                        : (locale === 'en' ? `Remove ${name} from this prompt` : `从本次提示移除 ${name}`)}
                      title={excluded
                        ? (locale === 'en' ? 'Include again' : '重新附带')
                        : (locale === 'en' ? 'Remove from this prompt only' : '仅从本次提示移除')}
                      onClick={() => setExcludedSelection(current => excluded
                        ? current.filter(item => item !== id)
                        : [...current, id])}
                    >
                      {excluded ? <RotateCcw size={10} /> : <X size={10} />}
                    </button>
                  </span>
                )
              })}
            </div>
          )}

          {inputLayerRefs.length > 0 && (
            <div className="nomi-layer-pill-bar" aria-label={locale === 'en' ? 'Referenced layers' : '已引用图层'}>
              {inputLayerRefs.map((ref, idx) => {
                const missing = !knownNodeIds.has(ref.id)
                return (
                  <span key={`${ref.id}-${idx}`} className="nomi-layer-pill-wrap">
                    <button
                      type="button"
                      className={`nomi-node-chip nomi-layer-pill${missing ? ' is-missing' : ''}`}
                      data-layer-ref={ref.id}
                      data-missing={missing ? 'true' : undefined}
                      onClick={() => selectCanvasNode(ref.id)}
                    >
                      <Layers size={11} aria-hidden="true" />
                      <span>{ref.label}</span>
                    </button>
                    <button
                      type="button"
                      className="nomi-layer-pill-remove"
                      aria-label={locale === 'en' ? `Remove ${ref.label}` : `移除引用 ${ref.label}`}
                      onClick={() => removeInputLayerRef(ref.raw)}
                    >
                      <X size={10} />
                    </button>
                  </span>
                )
              })}
            </div>
          )}

          <PromptContextTray
            locale={attachmentLocaleFor(locale)}
            attachments={attachments}
            kits={kits}
            attachedKitIds={attachedKitIds}
            onToggleKit={id => setAttachedKitIds(prev => prev.includes(id) ? prev.filter(item => item !== id) : prev.length >= 4 ? prev : [...prev, id])}
            onRemoveAttachment={removeAttachment}
            onPreviewImage={src => setLightboxSrc(src)}
            onOpenKitsSettings={() => setSettingsOpen('makeKits')}
          />
          <PromptAttachmentFileInput ref={imageInput} onFiles={files => { void addFiles(files) }} />

          <textarea
            ref={composerRef}
            aria-label={tr('设计对话')}
            rows={3}
            value={input}
            maxLength={4000}
            onChange={event => {
              const value = event.target.value
              setInput(value)
              setSlashDismissed(false)
              setMentionDismissed(false)
              pageDrafts.current.set(target, value)
              setCursorPos(event.target.selectionStart ?? value.length)
              setSlashIndex(0)
              setMentionIndex(0)
            }}
            onClick={event => setCursorPos(event.currentTarget.selectionStart ?? input.length)}
            onKeyUp={event => setCursorPos(event.currentTarget.selectionStart ?? input.length)}
            onPaste={event => {
              const items = event.clipboardData?.files
              if (items && items.length > 0) void addFiles(items)
            }}
            onKeyDown={event => {
              if (event.key === 'Escape' && slashMatches.length === 0 && mentionMatches.length === 0) {
                if (document.querySelector('.nomi-model-popover, .nomi-ctx-ring-tip')) return
                event.preventDefault()
                event.stopPropagation()
                dismissEntry()
                return
              }
              if (slashMatches.length > 0 && !busy) {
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
                  event.stopPropagation()
                  // Close the palette only; the typed `/command` draft stays.
                  setSlashDismissed(true)
                  return
                }
              }
              if (mentionMatches.length > 0 && !busy) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setMentionIndex(i => (i + 1) % mentionMatches.length)
                  return
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setMentionIndex(i => (i - 1 + mentionMatches.length) % mentionMatches.length)
                  return
                }
                if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing)) {
                  event.preventDefault()
                  const picked = mentionMatches[mentionIndex] || mentionMatches[0]
                  if (picked) pickLayerMention(picked)
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  setMentionDismissed(true)
                  setCursorPos(0)
                  return
                }
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                submitComposer(input)
              }
            }}
            placeholder={busy
              ? (locale === 'en' ? 'Generating… type to queue the next message' : '生成中，继续输入可加入排队…')
              : sketchMode
                ? (locale === 'en' ? 'Ask about a Frame, Stack, Component, or Color Variable — type @ to insert layer:<ID> pill…' : '输入需求，输入 @ 引用图层胶囊，或 / 调用命令（/mcp /memory /kb）')
                : (locale === 'en' ? 'Describe your design request, or type / for commands (/mcp /memory /kb /usage /changes)' : '输入设计需求，或输入 / 调用命令（/mcp /memory /kb /usage /changes）')}
          />

          <div className="nomi-composer-bar">
            <div className="nomi-composer-left">
              <WorkflowTemplatesMenu
                editor={editor}
                desktop={desktop}
                locale={locale}
                prompt={input}
                activeSkillName={activeSkillNote}
                onApplied={template => {
                  setInput(template.promptBlueprint)
                  if (template.makeKit.skillName) setActiveSkillNote(template.makeKit.skillName)
                }}
              />
              <SpeechInputButton
                desktop={desktop}
                locale={locale}
                onTranscript={text => setInput(current => appendSpeechTranscript(current, text))}
              />
              <button
                type="button"
                className="nomi-pill-btn"
                data-testid="insert-layer-ref-btn"
                title={locale === 'en' ? 'Insert selected layer reference pill' : '将当前所选图层插入为 layer:<ID> 引用胶囊'}
                aria-label={locale === 'en' ? 'Insert selected layer' : '引用所选图层'}
                disabled={busy || snapshot.selection.length === 0}
                onClick={insertSelectedLayerRefs}
              >
                <Layers size={12} />
                <span>{locale === 'en' ? 'Selection' : '引用选区'}{snapshot.selection.length > 0 ? ` (${snapshot.selection.length})` : ''}</span>
              </button>
              <button
                type="button"
                className="nomi-icon-btn"
                title={locale === 'en' ? 'Attach images, PDF, text/code, audio or video' : '添加图片、PDF、文本/代码、音频或视频附件'}
                aria-label={locale === 'en' ? 'Attach files' : '添加附件'}
                onClick={() => imageInput.current?.click()}
              >
                <ImagePlus size={14} />
              </button>
              <button
                type="button"
                className="nomi-icon-btn"
                title={sketchMode
                  ? (locale === 'en' ? 'Attach selection or frame screenshot' : '附带当前选区/画框截图')
                  : (locale === 'en' ? 'Attach selection or canvas screenshot' : '附带当前选区/画板截图')}
                aria-label={locale === 'en' ? 'Attach selection screenshot' : '附带当前选区截图'}
                disabled={busy}
                onClick={() => void captureCanvasAttachment()}
              >
                <Camera size={14} />
              </button>
              <button
                type="button"
                className="nomi-pill-btn"
                aria-label={tr('打开图像生成助手')}
                title={tr('生成多图方案、修改原图或拆分为独立图层')}
                onClick={() => setImageAssistantOpen(true)}
              >
                <ImagePlus size={12} />
                <span>{tr('图像生成')}</span>
              </button>
              <button
                type="button"
                className="nomi-pill-btn"
                title={locale === 'en' ? 'Inspect active MCP tools and external servers' : '查看已挂载的 MCP 工具与外部服务器'}
                onClick={() => void send('/mcp')}
              >
                <Plug size={12} />
                <span>MCP {mcpToolStats.active}/{mcpToolStats.total}</span>
              </button>
              <button
                type="button"
                className={`nomi-pill-btn${useKnowledgeBase ? ' is-active' : ''}`}
                title={locale === 'en'
                  ? (useKnowledgeBase ? `Local design knowledge base enabled (${kbDocCount} active)` : 'Enable local design knowledge base search')
                  : (useKnowledgeBase ? `已开启本地设计规范知识库（${kbDocCount} 篇生效）` : '开启后将自动检索本地设计规范知识库')}
                aria-pressed={useKnowledgeBase}
                onClick={() => setUseKnowledgeBase(v => !v)}
              >
                <BookOpen size={12} />
                <span>{locale === 'en' ? 'KB' : '知识库'}{kbDocCount > 0 ? ` (${kbDocCount})` : ''}</span>
              </button>
              <button
                type="button"
                className={`nomi-pill-btn${showChanges || designChanges.length > 0 ? ' is-active' : ''}`}
                title={locale === 'en' ? 'View AI canvas property diffs' : '查看 AI 画布图层属性变更对比'}
                aria-pressed={showChanges}
                onClick={() => setShowChanges(v => !v)}
              >
                <GitCompare size={12} />
                <span>{locale === 'en' ? 'Changes' : '变更'}{designChanges.length > 0 ? ` (${designChanges.length})` : ''}</span>
              </button>
              <button
                type="button"
                className={`nomi-pill-btn${permissionMode !== 'auto' ? ' is-active' : ''}`}
                title={permissionModeCopy(permissionMode, locale).description}
                onClick={cyclePermissionMode}
              >
                <Shield size={12} />
                <span>{permissionModeCopy(permissionMode, locale).label}</span>
              </button>
            </div>

            <div className="nomi-composer-right">
              {providers.length > 0 && (
                <ModelPickerPopover
                  providers={providers}
                  activeProvider={activeProvider}
                  selectedModel={activeModel}
                  disabled={busy || switching}
                  active={active}
                  onSelect={(pid, m) => void selectProviderAndModel(pid, m)}
                  onOpenSettings={() => setSettingsOpen('models')}
                />
              )}
              <ContextUsageRing
                messages={llmMessages.current}
                sessionUsage={sessionUsage}
                presetId={activeProvider?.preset_id}
                model={activeModel || activeProvider?.model}
                autoCompactTokens={autoCompactTokens}
                canCompact={!busy && llmMessages.current.length > 4}
                active={active}
                onCompact={() => void executeSlashCommand('/compact').catch(err => setError(err instanceof Error ? err.message : String(err)))}
              />
              {busy ? (
                <>
                  {input.trim() && (
                    <button type="submit" className="nomi-pill-btn is-active" aria-label={locale === 'en' ? 'Queue message' : '加入发送队列'}>
                      {locale === 'en' ? 'Queue' : '排队'}
                    </button>
                  )}
                  <button type="button" className="nomi-send-btn is-stop" onClick={stopGeneration} aria-label={locale === 'en' ? 'Stop generating' : '停止生成'}>
                    <Square size={11} />
                    <span>{locale === 'en' ? 'Stop' : '停止'}</span>
                  </button>
                </>
              ) : (
                <button type="submit" className="primary nomi-send-btn" disabled={!input.trim()}>
                  {tr('发送')}
                </button>
              )}
            </div>
          </div>
        </div>

        {busy && <span role="status" className="nomi-status-line">{tr('正在执行…')}</span>}
        {layerNotice && <p className="design-agent-layer-notice" role="status">{layerNotice}</p>}
        {unsupportedDiagnostic && (
          <div
            className="design-agent-failure design-ai-unsupported"
            role="alert"
            data-error-code={unsupportedDiagnostic.code}
            data-unsupported-feature={unsupportedDiagnostic.feature}
          >
            <span>{locale === 'en' ? unsupportedDiagnostic.messageEn : unsupportedDiagnostic.message}</span>
            <button
              type="button"
              className="nomi-pending-cancel"
              aria-label={tr('关闭提示')}
              onClick={() => setUnsupportedDiagnostic(null)}
            >
              ×
            </button>
          </div>
        )}
        {error && <p className="design-agent-failure" role="alert">{tr(error)}</p>}
        {modelSetupNeeded && error && !settingsOpen && (
          <div className="design-ai-actions">
            <button type="button" onClick={() => setSettingsOpen('models')}>{selectionAiModelSettingsLabel(locale)}</button>
          </div>
        )}
        {failurePrompt && (
          <div className="design-ai-actions">
            <button type="button" disabled={busy} onClick={() => void send(failurePrompt.message, failurePrompt.pageId, {
              ...(failurePrompt.selection ? { selection: failurePrompt.selection } : {}), ...(failurePrompt.images?.length ? { images: failurePrompt.images } : {}),
              ...(failurePrompt.attachments?.length ? { attachments: failurePrompt.attachments } : {}),
              ...(failurePrompt.skillNote ? { skillNote: failurePrompt.skillNote } : {}),
            })}>{tr('重试')}</button>
            <button type="button" disabled={busy} onClick={() => void send(failurePrompt.message, failurePrompt.pageId, {
              useLocalRules: true, ...(failurePrompt.selection ? { selection: failurePrompt.selection } : {}),
            })}>{tr('使用本机规则模板')}</button>
          </div>
        )}
      </form>

      {active && lightboxSrc && <ImageLightbox src={lightboxSrc} locale={locale} onClose={() => setLightboxSrc(null)} />}

      {imageAssistantOpen && <ImageAssistantDialog editor={editor} desktop={desktop} locale={locale} onClose={() => setImageAssistantOpen(false)} />}
      {settingsOpen && <AgentSettingsModal section={settingsOpen} editor={editor} locale={locale} onClose={() => setSettingsOpen(null)} />}
    </aside>
  )
}

/** Settings dialog: owns focus, traps Tab, closes on Escape and restores the opener. */
function AgentSettingsModal({ section, editor, locale, onClose }: {
  section: AgentSettingsSectionId
  editor: Editor
  locale: 'zh-CN' | 'en'
  onClose(): void
}) {
  const modal = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(modal, closeButton)
  return createPortal(
    <div className="nomi-settings-backdrop" role="presentation"
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={modal} className="nomi-settings-modal" role="dialog" aria-modal="true"
        aria-label={locale === 'en' ? 'AI Design Assistant Local Settings' : 'AI 设计助手本地设置'} tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <header className="nomi-settings-modal-head">
          <div className="nomi-settings-modal-title">
            <Sparkles size={15} />
            <h2>{locale === 'en' ? 'AI Design Assistant Settings (Local-first)' : 'AI 设计助手设置（本地优先）'}</h2>
          </div>
          <button ref={closeButton} type="button" className="nomi-icon-btn"
            aria-label={locale === 'en' ? 'Close settings' : '关闭设置'} onClick={onClose}>
            <X size={14} />
          </button>
        </header>
        <div className="nomi-settings-modal-body">
          <AgentSettings initialSection={section} editor={editor} />
        </div>
      </section>
    </div>,
    document.body,
  )
}

/** Image lightbox uses the same modal keyboard contract: Escape closes, focus stays inside.
 * Portaled to <body> so the floating dock's `overflow: hidden` and its scroll
 * containers cannot clip the viewport-fixed overlay (#3090). */
function ImageLightbox({ src, locale, onClose }: { src: string; locale: 'zh-CN' | 'en'; onClose(): void }) {
  const dialog = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, closeButton)
  return createPortal(<div ref={dialog} className="nomi-lightbox" role="dialog" aria-modal="true" aria-label={locale === 'en' ? 'Image preview' : '图片预览'} tabIndex={-1}
    onKeyDown={event => modalKeyDown(event, onClose)}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <img src={src} alt={locale === 'en' ? 'Full-size preview' : '大图预览'} />
    <button ref={closeButton} type="button" className="nomi-lightbox-close" aria-label={locale === 'en' ? 'Close image preview' : '关闭图片预览'} onClick={onClose}>×</button>
  </div>, document.body)
}

/** Composer `/` and `@` completion palettes open upwards above the input box.
 * The composer is its own `overflow-y: auto` scroll container capped at 48% of
 * the panel, so an absolutely positioned palette was clipped by that container
 * (the top rows were invisible and could not be clicked). Like the model picker,
 * the palette is portaled to <body> and placed in viewport coordinates; CSS owns
 * `position: fixed`, this component owns `left`/`top`/`width` and re-measures on
 * scroll, resize and while the match list shrinks. */
function ComposerPalette({ anchor, active, className, label, children }: {
  anchor: RefObject<HTMLDivElement | null>
  active: boolean
  className?: string
  label: string
  children: ReactNode
}) {
  const palette = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number | null } | null>(null)
  const measure = useCallback(() => {
    const anchorElement = anchor.current
    if (!active || !anchorElement) return
    const rect = anchorElement.getBoundingClientRect()
    const own = palette.current?.getBoundingClientRect()
    // The palette spans the composer box. Height comes from the rendered list so
    // a shrinking match count keeps the palette flush with the input; jsdom and
    // the first layout pass report zero rects, so fall back to the 260px cap.
    const width = Math.round(rect.width)
    const height = Math.round(own && own.height > 0 ? own.height : 260)
    const placed = placeFixedPopoverAboveAnchor(
      rect,
      { width, height },
      { width: window.innerWidth, height: window.innerHeight },
      'left',
      6,
      8,
    )
    setBox(current => current && current.left === placed.left && current.top === placed.top && current.width === (width > 0 ? width : null)
      ? current
      : { ...placed, width: width > 0 ? width : null })
  }, [active, anchor])
  useLayoutEffect(() => { if (active) measure() })
  useEffect(() => {
    if (!active) return
    window.addEventListener('resize', measure)
    document.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      document.removeEventListener('scroll', measure, true)
    }
  }, [active, measure])
  if (!active) return null
  return createPortal(
    <div
      ref={palette}
      className={`nomi-slash-palette${className ? ` ${className}` : ''}`}
      role="listbox"
      aria-label={label}
      data-composer-palette=""
      style={box ? { left: box.left, top: box.top, width: box.width ?? undefined } : undefined}
    >
      {children}
    </div>,
    document.body,
  )
}
