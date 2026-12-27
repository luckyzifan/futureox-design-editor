import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Code2, FilePlus2, RefreshCw, Trash2, Upload, Wand2 } from 'lucide-react'
import type { Editor } from '../engine'
import { desktopBridge } from '../desktop'
import { HostFileInput } from '../HostFileInput'
import { useProfessionalDialogText } from '../professional-dialog-messages'
import {
  buildMakeKitCodebase,
  createMakeKit,
  extractMakeKitLibrary,
  makeKitSpecFromText,
  MAKE_KIT_LIMITS,
  type MakeKit,
  type MakeKitCodebaseSnapshot,
  type MakeKitLibrarySnapshot,
  type MakeKitSpec,
} from './make-kits'
import { listMakeKits, MAKE_KITS_CHANGED, removeMakeKit, saveMakeKit, setMakeKitEnabled } from './make-kits-store'
import { AI_STORE_CHANGED, listDesignKnowledge, searchDesignKnowledge } from './local-ai-store'
import { listCodeConnectMappings, loadCodeConnectMappings } from '../code-connect'
import {
  localCodeFilesFromBrowser,
  scanLocalCodebase,
  type LocalCodeFile,
} from './local-codebase'
import { LocalCodebaseVisualEditor } from './LocalCodebaseVisualEditor'
import { formatTokenCount } from './provider-presets'

type EditableCodeFile = LocalCodeFile & { fileId?: string }

const CODEBASE_ACCEPT = '.ts,.tsx,.js,.jsx,.mjs,.cjs,.vue,.svelte,.css,.scss,.less,.html,.htm,.json,.md,.markdown,.txt'

const MAKECOPY = {
  'zh-CN': {
    sectionLabel: 'Make Kits 本地套件',
    title: 'Make Kits 本地设计上下文',
    description: '把当前画布的样式、变量与组件目录，Markdown 设计规范，以及本地代码仓库的 package.json、组件清单与 Code Connect 映射打包为纯本地 Make Kit，并在设计助手中一键附带；不连接任何云服务。',
    refresh: '刷新',
    canvasLibrary: '从画布提取样式/变量/组件',
    canvasLibraryEmpty: '尚未提取画布库；点击后会读取当前文档的色板、变量、共享样式与组件清单。',
    canvasLibrarySummary: (colors: number, variables: number, styles: number, components: number) => `画布库：${colors} 色彩 · ${variables} 变量 · ${styles} 样式 · ${components} 组件`,
    localCodebase: '关联本地代码仓库',
    localCodebaseHint: '选择本地代码目录，读取 package.json、组件源码与样式令牌，生成组件清单与可视化编辑器；不执行项目代码。',
    localCodebaseSummary: (files: number, components: number, tokens: number, packageName: string) => `代码库 ${packageName || 'local'}：${files} 文件 · ${components} 组件 · ${tokens} 令牌`,
    importCodebase: '选择本地代码目录',
    visualEditorTitle: '本地代码库可视化编辑器',
    specsTitle: '设计规范 Markdown',
    specTitle: '规范标题',
    specTitlePlaceholder: '如：品牌与组件规范',
    specTags: '标签（逗号分隔）',
    specContent: 'Markdown 规范内容',
    specContentPlaceholder: '# 品牌规范\n主色 #C45425，按钮圆角 12px…',
    addSpec: '添加规范',
    importSpec: '导入 .md / .txt',
    specsEmpty: '尚未添加 Markdown 规范文档。',
    kitTitle: '套件名称',
    kitTitlePlaceholder: '如：品牌 Web 组件库',
    kitDescription: '套件说明',
    kitDescriptionPlaceholder: '告诉助手这个套件包含哪些产品、组件和规范',
    saveKit: '保存 Make Kit',
    savingKit: '保存中…',
    kitsTitle: '本地 Make Kits',
    kitsEmpty: '还没有本地 Make Kit。提取画布库、添加规范或关联本地代码库后保存即可。',
    attachHint: '保存后可在设计助手输入框的 Make Kits 栏中附带上下文。',
    enabled: '已启用',
    disabled: '已停用',
    delete: '删除',
    confirmDelete: '确认删除',
    cancelDelete: '取消',
    importingKnowledge: '导入中…',
    kitSummary: (specs: number, codebase: MakeKitCodebaseSnapshot | null) => `${specs} 份规范${codebase ? ` · ${codebase.components.length} 个代码组件 · package.json ${codebase.packageName || '本地'}` : ' · 未绑定代码库'}`,
    librarySummary: (library: MakeKitLibrarySnapshot) => `库：${library.colors.length} 色 · ${library.variables.length} 变量 · ${library.styles.length} 样式 · ${library.components.length} 组件`,
    saved: (name: string) => `已保存本地 Make Kit「${name}」，可在设计助手输入框附带。`,
    deleted: (name: string) => `已删除 Make Kit「${name}」。`,
    nameRequired: '请填写 Make Kit 名称。',
    canvasImported: '已从当前画布提取本地设计库。',
    canvasUnavailable: '请在桌面设计中打开包含文档的编辑器后再提取画布库。',
    codebaseImported: (files: number, components: number, tokens: number) => `已导入本地代码库：${files} 文件、${components} 组件、${tokens} 令牌。`,
    codebaseEmpty: '所选目录中没有可读取的代码/样式文件（已跳过 node_modules、隐藏文件与二进制文件）。',
    codebaseFailed: '导入本地代码库失败：',
    codebaseCancelled: '已取消选择本地代码库。',
    specImported: (title: string) => `已载入规范「${title}」。`,
    kitCardTitle: 'Make Kit 组合',
    specTooLarge: '规范文件超过大小上限，未载入。',
    specReadFailed: '规范文件读取失败。',
    specAdded: '已添加规范文档。',
    specLimit: `最多保存 ${MAKE_KIT_LIMITS.maxSpecs} 份规范文档。`,
    fromKnowledge: '导入知识库启用规范',
    knowledgeEmpty: '本地规范知识库没有已启用的文档。',
    knowledgeImported: (count: number) => `已从本地知识库载入 ${count} 份启用规范。`,
    localOnlyNote: '所有 Make Kit 数据只保存在本机；附带时仅把有界上下文注入当前提示词，不上传或同步到云端。',
    codebaseFilesTruncated: '目录内容超过本地编辑器上限，已截断。',
  },
  en: {
    sectionLabel: 'Make Kits local bundles',
    title: 'Make Kits local design context',
    description: 'Bundle this canvas’s styles, variables, and component catalog, Markdown specs, and a local codebase’s package.json, component manifest, and Code Connect mappings into a purely local Make Kit for one-click prompt attachment. No cloud service is contacted.',
    refresh: 'Refresh',
    canvasLibrary: 'Extract canvas styles/variables/components',
    canvasLibraryEmpty: 'No canvas library extracted yet. This reads the current document’s palette, variables, shared styles, and component catalog.',
    canvasLibrarySummary: (colors: number, variables: number, styles: number, components: number) => `Canvas library: ${colors} colors · ${variables} variables · ${styles} styles · ${components} components`,
    localCodebase: 'Link local code repository',
    localCodebaseHint: 'Choose a local code folder to read package.json, component sources, and style tokens into a component manifest with a visual editor. Project code is never executed.',
    localCodebaseSummary: (files: number, components: number, tokens: number, packageName: string) => `Codebase ${packageName || 'local'}: ${files} files · ${components} components · ${tokens} tokens`,
    importCodebase: 'Choose local code folder',
    visualEditorTitle: 'Local codebase visual editor',
    specsTitle: 'Design spec Markdown',
    specTitle: 'Spec title',
    specTitlePlaceholder: 'For example: Brand and component spec',
    specTags: 'Tags (comma-separated)',
    specContent: 'Markdown spec content',
    specContentPlaceholder: '# Brand spec\nPrimary #C45425, button radius 12px…',
    addSpec: 'Add spec',
    importSpec: 'Import .md / .txt',
    specsEmpty: 'No Markdown spec documents added yet.',
    kitTitle: 'Kit name',
    kitTitlePlaceholder: 'For example: Brand web component library',
    kitDescription: 'Kit description',
    kitDescriptionPlaceholder: 'Tell the assistant which products, components, and specs this kit covers',
    saveKit: 'Save Make Kit',
    savingKit: 'Saving…',
    kitsTitle: 'Local Make Kits',
    kitsEmpty: 'No local Make Kits yet. Extract a canvas library, add a spec, or link a local codebase and save.',
    attachHint: 'After saving, attach context from the Make Kits bar above the assistant composer.',
    enabled: 'Enabled',
    disabled: 'Disabled',
    delete: 'Delete',
    confirmDelete: 'Confirm delete',
    cancelDelete: 'Cancel',
    importingKnowledge: 'Importing…',
    kitSummary: (specs: number, codebase: MakeKitCodebaseSnapshot | null) => `${specs} spec${specs === 1 ? '' : 's'}${codebase ? ` · ${codebase.components.length} code components · package.json ${codebase.packageName || 'local'}` : ' · no codebase linked'}`,
    librarySummary: (library: MakeKitLibrarySnapshot) => `Library: ${library.colors.length} colors · ${library.variables.length} variables · ${library.styles.length} styles · ${library.components.length} components`,
    saved: (name: string) => `Saved local Make Kit “${name}”. Attach it from the assistant composer.`,
    deleted: (name: string) => `Deleted Make Kit “${name}”.`,
    nameRequired: 'Enter a Make Kit name.',
    canvasImported: 'Extracted the local design library from the active canvas.',
    canvasUnavailable: 'Open a document editor in the desktop app before extracting a canvas library.',
    codebaseImported: (files: number, components: number, tokens: number) => `Imported local codebase: ${files} files, ${components} components, ${tokens} tokens.`,
    codebaseEmpty: 'No readable code/style files were found in that folder (node_modules, hidden files, and binaries are skipped).',
    codebaseFailed: 'Could not import the local codebase: ',
    codebaseCancelled: 'Local codebase selection cancelled.',
    specImported: (title: string) => `Loaded spec “${title}”.`,
    kitCardTitle: 'Make Kit composition',
    specTooLarge: 'The spec file exceeds the size limit and was not loaded.',
    specReadFailed: 'Could not read the spec file.',
    specAdded: 'Spec document added.',
    specLimit: `Up to ${MAKE_KIT_LIMITS.maxSpecs} spec documents can be saved.`,
    fromKnowledge: 'Import enabled knowledge specs',
    knowledgeEmpty: 'The local knowledge base has no enabled documents.',
    knowledgeImported: (count: number) => `Loaded ${count} enabled spec document${count === 1 ? '' : 's'} from the local knowledge base.`,
    localOnlyNote: 'All Make Kit data stays on this computer. Attaching injects only bounded context into the current prompt; nothing is uploaded or synced.',
    codebaseFilesTruncated: 'Folder contents exceeded the local editor limit and were truncated.',
  },
} as const

function readTextFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('read failed'))
    }
    reader.onerror = () => reject(new Error('read failed'))
    reader.readAsText(file)
  })
}

function cloneFiles(files: readonly EditableCodeFile[]): EditableCodeFile[] {
  return files.map(file => ({ ...file }))
}

export function MakeKitsSection({
  editor,
  onNotify,
}: {
  editor?: Editor
  onNotify: (tone: 'status' | 'error', text: string) => void
}) {
  const { locale } = useProfessionalDialogText()
  const en = locale === 'en'
  const copy = MAKECOPY[en ? 'en' : 'zh-CN']
  const desktop = desktopBridge()
  const [kits, setKits] = useState<MakeKit[]>([])
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [library, setLibrary] = useState<MakeKitLibrarySnapshot | null>(null)
  const [specs, setSpecs] = useState<MakeKitSpec[]>([])
  const [specTitle, setSpecTitle] = useState('')
  const [specTags, setSpecTags] = useState('')
  const [specContent, setSpecContent] = useState('')
  const [codeRootName, setCodeRootName] = useState('')
  const [codeFiles, setCodeFiles] = useState<EditableCodeFile[]>([])
  const [baselineFiles, setBaselineFiles] = useState<LocalCodeFile[]>([])
  const [hostHandle, setHostHandle] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [codebusy, setCodeBusy] = useState(false)
  const [importingKnowledge, setImportingKnowledge] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [busyKitIds, setBusyKitIds] = useState<ReadonlySet<string>>(() => new Set())
  const mountedRef = useRef(true)
  const importingKnowledgeRef = useRef(false)
  const busyKitIdsRef = useRef(new Set<string>())
  const codeInputRef = useRef<HTMLInputElement>(null)
  const specInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const reload = useCallback(async () => {
    try {
      const next = await listMakeKits(desktop)
      if (mountedRef.current) setKits(next)
    } catch (error) {
      if (mountedRef.current) {
        onNotify('error', error instanceof Error ? error.message : copy.specReadFailed)
      }
    }
  }, [copy.specReadFailed, desktop, onNotify])

  useEffect(() => {
    void reload()
    const onChange = () => { void reload() }
    window.addEventListener(MAKE_KITS_CHANGED, onChange)
    window.addEventListener(AI_STORE_CHANGED, onChange)
    return () => {
      window.removeEventListener(MAKE_KITS_CHANGED, onChange)
      window.removeEventListener(AI_STORE_CHANGED, onChange)
    }
  }, [reload])

  const manifest = useMemo(
    () => codeFiles.length ? scanLocalCodebase(codeFiles, { rootName: codeRootName }) : null,
    [codeFiles, codeRootName],
  )

  const extractLibrary = () => {
    if (!editor) {
      onNotify('error', copy.canvasUnavailable)
      return
    }
    const extracted = extractMakeKitLibrary(editor)
    setLibrary(extracted)
    if (!name.trim()) setName(extracted.sourceDocumentName ? `${extracted.sourceDocumentName} Kit` : 'Make Kit')
    onNotify('status', copy.canvasImported)
  }

  const addCurrentSpec = () => {
    if (!specContent.trim()) return
    if (specs.length >= MAKE_KIT_LIMITS.maxSpecs) {
      onNotify('error', copy.specLimit)
      return
    }
    const spec = makeKitSpecFromText(specTitle.trim() || 'Spec', specContent, specTags.split(/[,，\s]+/).filter(Boolean))
    setSpecs(prev => [...prev, spec])
    setSpecTitle('')
    setSpecTags('')
    setSpecContent('')
    onNotify('status', copy.specAdded)
  }

  const handleSpecFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 2 * 1024 * 1024) {
      onNotify('error', copy.specTooLarge)
      return
    }
    try {
      const text = await readTextFile(file)
      if (!mountedRef.current) return
      if (text.length > MAKE_KIT_LIMITS.maxSpecChars) {
        onNotify('error', copy.specTooLarge)
        return
      }
      const title = file.name.replace(/\.(md|markdown|txt)$/i, '') || 'Spec'
      setSpecTitle(title)
      setSpecContent(text)
      onNotify('status', copy.specImported(title))
    } catch (error) {
      void error
      if (mountedRef.current) onNotify('error', copy.specReadFailed)
    }
  }

  const importKnowledgeSpecs = async () => {
    if (importingKnowledgeRef.current) return
    importingKnowledgeRef.current = true
    setImportingKnowledge(true)
    try {
      const result = await listDesignKnowledge(desktop)
      if (!mountedRef.current) return
      const enabled = result.docs.filter(doc => doc.enabled)
      if (!enabled.length) {
        onNotify('error', copy.knowledgeEmpty)
        return
      }
      const room = Math.max(0, MAKE_KIT_LIMITS.maxSpecs - specs.length)
      if (!room) {
        onNotify('error', copy.specLimit)
        return
      }
      // Knowledge list views intentionally omit full content; use the local
      // search facade to pull representative chunks scoped strictly to each doc.
      const added: MakeKitSpec[] = []
      for (const doc of enabled.slice(0, room)) {
        const hits = await searchDesignKnowledge(doc.title, 12, desktop)
        if (!mountedRef.current) return
        const docHits = hits.filter(hit => hit.docId === doc.id)
        const content = docHits.length
          ? docHits.map(hit => `## ${hit.heading}\n${hit.text}`).join('\n\n')
          : doc.preview
        added.push(makeKitSpecFromText(doc.title, content, doc.tags))
      }
      if (!mountedRef.current) return
      setSpecs(prev => [...prev, ...added].slice(0, MAKE_KIT_LIMITS.maxSpecs))
      onNotify('status', copy.knowledgeImported(added.length))
    } catch (error) {
      if (mountedRef.current) {
        onNotify('error', error instanceof Error ? error.message : copy.knowledgeEmpty)
      }
    } finally {
      importingKnowledgeRef.current = false
      if (mountedRef.current) setImportingKnowledge(false)
    }
  }

  const applyCodebaseFiles = (files: EditableCodeFile[], rootName: string, handle: string | null) => {
    const scan = scanLocalCodebase(files, { rootName })
    if (!files.length) {
      onNotify('error', copy.codebaseEmpty)
      return
    }
    setCodeRootName(rootName)
    setCodeFiles(files)
    setBaselineFiles(cloneFiles(files))
    setHostHandle(handle)
    if (!name.trim() && scan.packageName) setName(`${scan.packageName} Kit`)
    onNotify('status', copy.codebaseImported(files.length, scan.components.length, scan.tokens.length))
  }

  const openCodebase = async () => {
    if (codebusy) return
    setCodeBusy(true)
    try {
      const host = desktop?.localCodebase
      if (host) {
        const result = await host.open()
        if (!mountedRef.current) return
        if (result.status === 'cancelled') {
          onNotify('status', copy.codebaseCancelled)
          return
        }
        if (result.status !== 'ok') {
          onNotify('error', copy.codebaseFailed + result.message)
          return
        }
        applyCodebaseFiles(result.files.map(file => ({ path: file.path, content: file.content, fileId: file.fileId })), result.rootName, result.handle)
        if (result.truncated) onNotify('status', copy.codebaseFilesTruncated)
        return
      }
      codeInputRef.current?.click()
    } finally {
      if (mountedRef.current) setCodeBusy(false)
    }
  }

  const handleCodebaseInput = async (files: File[]) => {
    if (!files.length) return
    setCodeBusy(true)
    try {
      const rootName = files[0]?.webkitRelativePath?.split('/')[0] || 'local-codebase'
      const converted = await localCodeFilesFromBrowser(
        files.map(file => ({
          name: file.name,
          ...(file.webkitRelativePath ? { webkitRelativePath: file.webkitRelativePath } : {}),
          size: file.size,
        })),
        { readText: raw => readTextFile(raw as File) },
        files,
      )
      if (!mountedRef.current) return
      applyCodebaseFiles(converted, rootName, null)
    } catch (error) {
      if (mountedRef.current) {
        onNotify('error', copy.codebaseFailed + (error instanceof Error ? error.message : String(error)))
      }
    } finally {
      if (mountedRef.current) setCodeBusy(false)
    }
  }

  const saveKit = async () => {
    if (saving) return
    const kitName = name.trim()
    if (!kitName) {
      onNotify('error', copy.nameRequired)
      return
    }
    setSaving(true)
    try {
      let codebase: MakeKitCodebaseSnapshot | null = null
      if (codeFiles.length) {
        let mappings = editor ? listCodeConnectMappings(editor.state.doc.id) : []
        if (editor) {
          await loadCodeConnectMappings(editor.state.doc.id).catch(() => undefined)
          if (!mountedRef.current) return
          mappings = listCodeConnectMappings(editor.state.doc.id)
        }
        const scan = scanLocalCodebase(codeFiles, { rootName: codeRootName })
        codebase = buildMakeKitCodebase(scan, mappings, codeFiles)
      }
      const combinedSpecs = [...specs]
      if (specContent.trim() && combinedSpecs.length < MAKE_KIT_LIMITS.maxSpecs) {
        combinedSpecs.push(makeKitSpecFromText(specTitle.trim() || 'Spec', specContent, specTags.split(/[,，\s]+/).filter(Boolean)))
      }
      const kit = createMakeKit({ name: kitName, description, library, specs: combinedSpecs, codebase })
      const result = await saveMakeKit(kit, desktop)
      if (!mountedRef.current) return
      if (!result.ok) {
        onNotify('error', result.error)
        return
      }
      const nextKits = await listMakeKits(desktop)
      if (!mountedRef.current) return
      const previousHandle = hostHandle
      setKits(nextKits)
      setName('')
      setDescription('')
      setLibrary(null)
      setSpecs([])
      setSpecTitle('')
      setSpecTags('')
      setSpecContent('')
      setCodeFiles([])
      setCodeRootName('')
      setBaselineFiles([])
      setHostHandle(null)
      if (previousHandle && desktop?.localCodebase) {
        void desktop.localCodebase.close({ handle: previousHandle }).catch(error => { void error })
      }
      onNotify('status', copy.saved(result.kit.name))
    } catch (error) {
      if (mountedRef.current) {
        onNotify('error', error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const withKitLock = async (kitId: string, work: () => Promise<void>) => {
    if (busyKitIdsRef.current.has(kitId)) return
    busyKitIdsRef.current.add(kitId)
    setBusyKitIds(new Set(busyKitIdsRef.current))
    try {
      await work()
    } finally {
      busyKitIdsRef.current.delete(kitId)
      if (mountedRef.current) setBusyKitIds(new Set(busyKitIdsRef.current))
    }
  }

  const toggleKit = async (kit: MakeKit) => {
    await withKitLock(kit.id, async () => {
      try {
        await setMakeKitEnabled(kit.id, !kit.enabled, desktop)
        if (!mountedRef.current) return
        await reload()
      } catch (error) {
        if (mountedRef.current) {
          onNotify('error', error instanceof Error ? error.message : String(error))
        }
      }
    })
  }

  const deleteKit = async (kit: MakeKit) => {
    await withKitLock(kit.id, async () => {
      try {
        await removeMakeKit(kit.id, desktop)
        if (!mountedRef.current) return
        setConfirmDeleteId(current => current === kit.id ? null : current)
        await reload()
        if (mountedRef.current) onNotify('status', copy.deleted(kit.name))
      } catch (error) {
        if (mountedRef.current) {
          onNotify('error', error instanceof Error ? error.message : String(error))
        }
      }
    })
  }

  return (
    <div className="nomi-sec-stack" aria-label={copy.sectionLabel} data-testid="make-kits-section">
      <div className="nomi-sec-header">
        <div>
          <h3>{copy.title}</h3>
          <p className="nomi-sec-desc">{copy.description}</p>
        </div>
        <div className="nomi-header-actions">
          <button type="button" className="agent-connection-action" onClick={() => void reload()}>
            <RefreshCw size={12} /> {copy.refresh}
          </button>
        </div>
      </div>
      <p className="nomi-empty-note">{copy.localOnlyNote}</p>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><BookOpen size={14} /> <span>{copy.canvasLibrary}</span></div>
        {library ? (
          <p className="nomi-muted-small">{copy.librarySummary(library)}</p>
        ) : (
          <p className="nomi-empty-note">{copy.canvasLibraryEmpty}</p>
        )}
        <div className="design-ai-actions">
          <button type="button" className="agent-connection-action" onClick={extractLibrary}>
            <Wand2 size={12} /> {copy.canvasLibrary}
          </button>
        </div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><FilePlus2 size={14} /> <span>{copy.specsTitle}</span></div>
        <HostFileInput
          ref={specInputRef}
          accept=".md,.markdown,.txt"
          hidden
          onFiles={files => { void handleSpecFile(files[0]) }}
          onPickError={message => onNotify('error', message || copy.specReadFailed)}
        />
        <div className="agent-settings-grid">
          <label>{copy.specTitle}
            <input aria-label={copy.specTitle} placeholder={copy.specTitlePlaceholder} value={specTitle} onChange={event => setSpecTitle(event.target.value)} />
          </label>
          <label>{copy.specTags}
            <input aria-label={copy.specTags} placeholder="design-system, tokens" value={specTags} onChange={event => setSpecTags(event.target.value)} />
          </label>
          <label className="is-wide">{copy.specContent}
            <textarea
              aria-label={copy.specContent}
              style={{ minHeight: 88 }}
              placeholder={copy.specContentPlaceholder}
              value={specContent}
              onChange={event => setSpecContent(event.target.value)}
            />
          </label>
        </div>
        <div className="design-ai-actions">
          <button type="button" className="agent-connection-action" onClick={() => specInputRef.current?.click()}>
            <Upload size={12} /> {copy.importSpec}
          </button>
          <button type="button" className="agent-connection-action" onClick={addCurrentSpec} disabled={!specContent.trim() || specs.length >= MAKE_KIT_LIMITS.maxSpecs}>
            {copy.addSpec}
          </button>
          <button
            type="button"
            className="agent-connection-action"
            disabled={importingKnowledge}
            onClick={() => void importKnowledgeSpecs()}
          >
            {importingKnowledge ? copy.importingKnowledge : copy.fromKnowledge}
          </button>
        </div>
        {specs.length === 0 ? (
          <p className="nomi-empty-note">{copy.specsEmpty}</p>
        ) : (
          <ul aria-label={copy.specsTitle} data-testid="make-kit-spec-list">
            {specs.map(spec => (
              <li key={spec.id}>
                <span>{spec.title} · {formatTokenCount(spec.content.length)}</span>
                <button type="button" className="agent-connection-action danger" aria-label={`${copy.delete} ${spec.title}`} onClick={() => setSpecs(prev => prev.filter(item => item.id !== spec.id))}>
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><Code2 size={14} /> <span>{copy.localCodebase}</span></div>
        <p className="nomi-sec-desc">{copy.localCodebaseHint}</p>
        <HostFileInput
          ref={codeInputRef}
          directory
          accept={CODEBASE_ACCEPT}
          multiple
          hidden
          aria-label={copy.importCodebase}
          onFiles={files => { void handleCodebaseInput(files) }}
          onPickError={message => onNotify('error', copy.codebaseFailed + (message || copy.specReadFailed))}
        />
        <div className="design-ai-actions">
          <button type="button" className="agent-connection-action" disabled={codebusy} onClick={() => void openCodebase()}>
            <Code2 size={12} /> {copy.importCodebase}
          </button>
        </div>
        {manifest && (
          <p className="nomi-muted-small" data-testid="make-kit-codebase-summary">
            {copy.localCodebaseSummary(manifest.filesScanned, manifest.components.length, manifest.tokens.length, manifest.packageName)}
          </p>
        )}
        {codeFiles.length > 0 && (
          <div className="make-kit-visual-editor">
            <h4>{copy.visualEditorTitle}</h4>
            <LocalCodebaseVisualEditor
              rootName={codeRootName}
              files={codeFiles}
              baselineFiles={baselineFiles}
              hostHandle={hostHandle}
              editor={editor}
              desktop={desktop}
              onFilesChange={setCodeFiles}
              onSaved={savedFiles => {
                const byPath = new Map(savedFiles.map(file => [file.path, file.content]))
                setBaselineFiles(prev => prev.map(file => byPath.has(file.path) ? { ...file, content: byPath.get(file.path) ?? file.content } : file))
              }}
              onNotify={onNotify}
            />
          </div>
        )}
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><FilePlus2 size={14} /> <span>{copy.kitCardTitle}</span></div>
        <div className="agent-settings-grid">
          <label>{copy.kitTitle}
            <input aria-label={copy.kitTitle} placeholder={copy.kitTitlePlaceholder} value={name} onChange={event => setName(event.target.value)} />
          </label>
          <label>{copy.kitDescription}
            <input aria-label={copy.kitDescription} placeholder={copy.kitDescriptionPlaceholder} value={description} onChange={event => setDescription(event.target.value)} />
          </label>
        </div>
        <p className="nomi-muted-small">{copy.attachHint}</p>
        <div className="design-ai-actions">
          <button type="button" className="primary nomi-btn-primary" disabled={saving || !name.trim()} onClick={() => void saveKit()}>
            {saving ? copy.savingKit : copy.saveKit}
          </button>
        </div>
      </div>

      <div className="settings-card nomi-card">
        <div className="nomi-card-title"><BookOpen size={14} /> <span>{copy.kitsTitle} ({kits.length})</span></div>
        {kits.length === 0 ? (
          <p className="nomi-empty-note">{copy.kitsEmpty}</p>
        ) : (
          <ul aria-label={copy.kitsTitle} data-testid="make-kit-list">
            {kits.map(kit => (
              <li key={kit.id} data-testid="make-kit-row" data-make-kit-id={kit.id} className={kit.enabled ? 'is-active' : undefined}>
                <span className="agent-saved-summary" style={{ opacity: kit.enabled ? 1 : 0.55 }}>
                  <strong>{kit.name}</strong>
                  <span className="nomi-muted-small"> · {copy.kitSummary(kit.specs.length, kit.codebase)}</span>
                  {kit.description && <div className="nomi-muted-small">{kit.description}</div>}
                  <div className="nomi-muted-small">{copy.librarySummary(kit.library)}</div>
                </span>
                <span className="agent-saved-actions">
                  <button
                    type="button"
                    className="agent-connection-action"
                    aria-pressed={kit.enabled}
                    disabled={busyKitIds.has(kit.id)}
                    onClick={() => void toggleKit(kit)}
                  >
                    {kit.enabled ? copy.enabled : copy.disabled}
                  </button>
                  {confirmDeleteId === kit.id ? (
                    <>
                      <button
                        type="button"
                        className="agent-connection-action danger"
                        data-testid="make-kit-confirm-delete"
                        aria-label={`${copy.confirmDelete} ${kit.name}`}
                        disabled={busyKitIds.has(kit.id)}
                        onClick={() => void deleteKit(kit)}
                      >
                        {copy.confirmDelete}
                      </button>
                      <button
                        type="button"
                        className="agent-connection-action"
                        data-testid="make-kit-cancel-delete"
                        disabled={busyKitIds.has(kit.id)}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        {copy.cancelDelete}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="agent-connection-action danger"
                      aria-label={`${copy.delete} ${kit.name}`}
                      disabled={busyKitIds.has(kit.id)}
                      onClick={() => setConfirmDeleteId(kit.id)}
                    >
                      <Trash2 size={12} /> {copy.delete}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

