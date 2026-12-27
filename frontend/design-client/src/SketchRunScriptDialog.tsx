import { createPortal } from 'react-dom'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { desktopBridge } from './desktop'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { isProtectedPage } from './protected-node'
import { buildSketchPluginBundle, openPlugin, type PluginPromptRequest, type PluginPromptResult } from './plugins/rich-host/index'
import type { PluginSystemFonts } from './plugins/rich-host/session-jobs'
import { desktopSystemFontRead } from './plugins/rich-host/system-font-source'
import { initialPromptFormValues, PluginPromptDialog, type PluginPromptFormValues } from './plugins/PluginPromptDialog'
import { sketchRunScriptSource } from './sketch-run-script-source'
import { cleanupLegacySketchRunScriptStorage, readSketchRunScriptDraft, SKETCH_RUN_SCRIPT_PLUGIN_ID, SKETCH_RUN_SCRIPT_STORAGE_SCOPE, writeSketchRunScriptDraft } from './sketch-run-script-storage'
import { closeSketchRunScript, sketchRunScriptOpen, subscribeSketchRunScript } from './sketch-run-script-session'
import { currentSketchTheme } from './sketch-appearance'

const LOG_LINES = 80
const LOG_CHARS = 240
const SKETCH_LOCALES = { 'zh-CN': 'zh-CN', en: 'en-US' } as const

const copy = {
  'zh-CN': {
    title: '运行脚本',
    script: '脚本',
    placeholder: '输入 Sketch 插件脚本，可使用 context、require("sketch") 等本地接口。',
    run: '运行',
    running: '正在运行…',
    stop: '停止',
    stopped: '脚本已停止。',
    close: '关闭',
    empty: '请输入要运行的脚本。',
    done: '脚本运行完成。',
    logs: '控制台输出',
    copy: '复制',
    clear: '清空',
    inputPrompt: '输入',
    confirm: '确定',
    cancel: '取消',
  },
  en: {
    title: 'Run Script',
    script: 'Script',
    placeholder: 'Enter a Sketch plugin script using context, require("sketch"), and local host APIs.',
    run: 'Run',
    running: 'Running…',
    stop: 'Stop',
    stopped: 'Script stopped.',
    close: 'Close',
    empty: 'Enter a script to run.',
    done: 'Script finished.',
    logs: 'Console output',
    copy: 'Copy',
    clear: 'Clear',
    inputPrompt: 'Input',
    confirm: 'Confirm',
    cancel: 'Cancel',
  },
} as const

function desktopSystemFonts(): PluginSystemFonts | undefined {
  const fonts = desktopBridge()?.fonts
  if (!fonts) return undefined
  return {
    list: async () => {
      let listed = await fonts.list()
      for (let pages = 0; listed.status === 'ok' && listed.complete === false && pages < 64; pages++) listed = await fonts.list()
      return listed.status === 'ok' ? listed.fonts : null
    },
    read: async request => {
      const read = await fonts.read(request)
      return read.status === 'ok' ? desktopSystemFontRead(read) : null
    },
  }
}

export function SketchRunScriptDialog({ editor }: { editor: Editor }) {
  const open = useSyncExternalStore(subscribeSketchRunScript, sketchRunScriptOpen, () => false)
  const { uiMode } = useInterfacePreferences()
  const readOnly = useEditorReadOnly(editor)
  const generation = useSyncExternalStore(editor.subscribe, () => editor.sessionGeneration)
  useEffect(() => { if ((readOnly || uiMode !== 'sketch') && open) closeSketchRunScript() }, [open, uiMode, readOnly])
  if (readOnly || uiMode !== 'sketch' || !open) return null
  return <RunScriptDialog key={generation} editor={editor} />
}

function RunScriptDialog({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const text = copy[locale]
  const editorState = useEditorPanelSlice(editor, panel => ({ doc: panel.doc, page: panel.page, busy: panel.busy }))
  const interactionActive = useEditorInteractionActive(editor)
  const [source, setSource] = useState(() => readSketchRunScriptDraft())
  const [busy, setBusy] = useState(false)
  const runBlocked = busy || editor.readOnly || editorState.busy || interactionActive || isProtectedPage(editorState.doc, editorState.page)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [promptState, setPromptState] = useState<{
    request: PluginPromptRequest
    value: string
    formValues: PluginPromptFormValues
  } | null>(null)
  const promptResolveRef = useRef<((result: PluginPromptResult) => void) | null>(null)
  const runAbort = useRef<AbortController | null>(null)
  const runToken = useRef(0)
  const disposed = useRef(false)
  const dialog = useRef<HTMLElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const escapeActionRef = useRef<() => void>(() => {})

  useEffect(() => {
    disposed.current = false
    cleanupLegacySketchRunScriptStorage()
    return () => {
      disposed.current = true
      runToken.current += 1
      runAbort.current?.abort()
      runAbort.current = null
      const resolve = promptResolveRef.current
      promptResolveRef.current = null
      if (resolve) {
        try { resolve({ cancelled: true }) } catch (error) { void error }
      }
    }
  }, [])

  useModalOwnership(dialog, input)
  useModalEscape(true, () => escapeActionRef.current())

  function settlePrompt(result: PluginPromptResult) {
    const resolve = promptResolveRef.current
    promptResolveRef.current = null
    setPromptState(null)
    if (resolve) {
      try { resolve(result) } catch (error) { void error }
    }
  }

  function cancelPrompt() {
    settlePrompt({ cancelled: true })
  }

  function confirmPrompt() {
    if (!promptState) return
    const isForm = promptState.request.type === 'form' && Boolean(promptState.request.fields?.length)
    const value = isForm ? JSON.stringify(promptState.formValues) : promptState.value
    const values = isForm ? { ...promptState.formValues } : undefined
    settlePrompt({ cancelled: false, value, ...(values ? { values } : {}) })
  }

  function close() {
    if (busy) return
    closeSketchRunScript()
  }

  function escapeAction() {
    if (promptState || promptResolveRef.current) {
      cancelPrompt()
      return
    }
    close()
  }
  escapeActionRef.current = escapeAction

  function stop() {
    if (!busy) return
    runAbort.current?.abort()
    if (promptState || promptResolveRef.current) settlePrompt({ cancelled: true })
  }

  async function copyLogs() {
    if (!logs.length) return
    try {
      await navigator.clipboard?.writeText(logs.join('\n'))
    } catch (error) { void error }
  }

  async function run() {
    if (busy || editor.readOnly || editor.state.busy || editor.interactionActive || isProtectedPage(editor.state.doc, editor.state.page) || runAbort.current) return
    const generation = editor.sessionGeneration
    if (!source.trim()) {
      setError(text.empty)
      return
    }
    const controller = new AbortController()
    runAbort.current = controller
    const token = ++runToken.current
    const current = () => !disposed.current && !editor.readOnly && generation === editor.sessionGeneration && token === runToken.current &&
      interfacePreference.getSnapshot().uiMode === 'sketch'
    setBusy(true)
    setError('')
    setStatus('')
    setLogs([])
    setPromptState(null)
    try {
      const bundle = buildSketchPluginBundle({
        name: 'Run Script',
        identifier: SKETCH_RUN_SCRIPT_PLUGIN_ID,
        version: '1.0.0',
        commands: [{ name: 'Run Script', identifier: 'run', script: 'script.js', handler: 'onRun' }],
      }, new Map([['script.js', sketchRunScriptSource(source)]]))
      const session = await openPlugin(editor, bundle, {
        signal: controller.signal,
        isModeCurrent: () => interfacePreference.getSnapshot().uiMode === 'sketch',
        storageScope: SKETCH_RUN_SCRIPT_STORAGE_SCOPE,
        locale: SKETCH_LOCALES[locale],
        getTheme: currentSketchTheme,
        systemFonts: desktopSystemFonts(),
        onPromptInput: request => new Promise<PluginPromptResult>(resolve => {
          if (controller.signal.aborted || disposed.current || token !== runToken.current) {
            resolve({ cancelled: true })
            return
          }
          const previous = promptResolveRef.current
          promptResolveRef.current = resolve
          if (previous && previous !== resolve) {
            try { previous({ cancelled: true }) } catch (error) { void error }
          }
          const initial = request.type === 'selection' && request.possibleValues?.length
            ? request.initialValue ?? request.possibleValues[0]
            : request.initialValue ?? ''
          setPromptState({ request, value: initial, formValues: initialPromptFormValues(request.fields) })
        }),
      })
      const nextLogs = [...session.logs]
      const notifications = [...session.notifications]
      session.close()
      if (!current() || controller.signal.aborted) return
      setLogs(nextLogs.slice(0, LOG_LINES).map(line => line.slice(0, LOG_CHARS)))
      setStatus(notifications.filter(Boolean).join('\n') || text.done)
    } catch (cause) {
      if (current()) {
        const captured = (cause && typeof cause === 'object' && Array.isArray((cause as { pluginLogs?: unknown }).pluginLogs))
          ? (cause as { pluginLogs: string[] }).pluginLogs : []
        if (captured.length) setLogs(captured.slice(0, LOG_LINES).map(line => String(line).slice(0, LOG_CHARS)))
        const notices = (cause && typeof cause === 'object' && Array.isArray((cause as { pluginNotifications?: unknown }).pluginNotifications))
          ? (cause as { pluginNotifications: string[] }).pluginNotifications.filter(Boolean) : []
        if (controller.signal.aborted) {
          setStatus(notices.join('\n') || text.stopped)
        } else {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
    } finally {
      if (runAbort.current === controller) runAbort.current = null
      if (current()) {
        const pending = promptResolveRef.current
        promptResolveRef.current = null
        setPromptState(null)
        if (pending) {
          try { pending({ cancelled: true }) } catch (error) { void error }
        }
        setBusy(false)
      }
    }
  }

  return createPortal(<div className="modal-backdrop" data-desktop-dialog="true" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget && event.button === 0 && event.isPrimary !== false) { event.preventDefault(); close() }
  }}>
    <section ref={dialog} className="remote-modal dialog-structured" role="dialog" aria-modal="true" aria-label={text.title}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.defaultPrevented) return
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key === 'Enter' && !runBlocked) {
          event.preventDefault()
          event.stopPropagation()
          void run()
          return
        }
        modalKeyDown(event, escapeActionRef.current)
      }}>
      <header className="dialog-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <strong>{text.title}</strong>
        <button type="button" onClick={close} disabled={busy}>{text.close}</button>
      </header>
      <div className="dialog-card">
        <label>
          <span>{text.script}</span>
          <textarea disabled={busy} ref={input} data-testid="sketch-run-script-input" aria-label={text.script} rows={12}
            spellCheck={false} value={source} placeholder={text.placeholder}
            onChange={event => { const next = event.target.value; setSource(next); writeSketchRunScriptDraft(next) }}
            style={{ width: '100%', fontFamily: 'monospace' }} />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {status ? <p role="status">{status}</p> : null}
        {logs.length ? <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>{text.logs}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" data-testid="sketch-run-script-copy-logs" onClick={() => void copyLogs()}>{text.copy}</button>
              <button type="button" disabled={busy} data-testid="sketch-run-script-clear-logs" onClick={() => setLogs([])}>{text.clear}</button>
            </div>
          </div>
          <pre data-testid="sketch-run-script-logs" aria-label={text.logs}
            style={{ maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: 0 }}>{logs.join('\n')}</pre>
        </div> : null}
        {promptState ? <PluginPromptDialog
          request={promptState.request}
          value={promptState.value}
          formValues={promptState.formValues}
          headingFallback={text.inputPrompt}
          confirmFallback={text.confirm}
          cancelFallback={text.cancel}
          onValueChange={next => setPromptState(prev => prev ? { ...prev, value: next } : null)}
          onFormValueChange={(id, next) => setPromptState(prev => prev ? { ...prev, formValues: { ...prev.formValues, [id]: next } } : null)}
          onConfirm={confirmPrompt}
          onCancel={cancelPrompt}
        /> : null}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          {busy ? <button type="button" data-testid="sketch-run-script-stop" onClick={stop}>{text.stop}</button> : null}
          <button type="button" onClick={close} disabled={busy}>{text.close}</button>
          <button type="button" data-testid="sketch-run-script-run" onClick={() => void run()} disabled={runBlocked}>
            {busy ? text.running : text.run}
          </button>
        </div>
      </div>
    </section>
  </div>,document.body)
}
