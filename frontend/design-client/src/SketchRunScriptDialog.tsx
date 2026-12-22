import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown } from './modal-keyboard'
import { buildSketchPluginBundle, openPlugin } from './plugins/rich-host/index'
import { closeSketchRunScript, sketchRunScriptOpen, subscribeSketchRunScript } from './sketch-run-script-session'

const copy = {
  'zh-CN': {
    title: '运行脚本',
    script: '脚本',
    placeholder: '输入 Sketch 插件脚本，可使用 context、require("sketch") 等本地接口。',
    run: '运行',
    running: '正在运行…',
    close: '关闭',
    empty: '请输入要运行的脚本。',
    done: '脚本运行完成。',
  },
  en: {
    title: 'Run Script',
    script: 'Script',
    placeholder: 'Enter a Sketch plugin script using context, require("sketch"), and local host APIs.',
    run: 'Run',
    running: 'Running…',
    close: 'Close',
    empty: 'Enter a script to run.',
    done: 'Script finished.',
  },
} as const

function sourceForHost(source: string): string {
  if (/\b(?:function|const|let|var)\s+onRun\b/.test(source)) return source
  return `function onRun(context) {\n${source}\n}`
}

export function SketchRunScriptDialog({ editor }: { editor: Editor }) {
  const open = useSyncExternalStore(subscribeSketchRunScript, sketchRunScriptOpen, () => false)
  const { uiMode } = useInterfacePreferences()
  useEffect(() => { if (uiMode !== 'sketch' && open) closeSketchRunScript() }, [open, uiMode])
  if (uiMode !== 'sketch' || !open) return null
  return <RunScriptDialog editor={editor} />
}

function RunScriptDialog({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const text = copy[locale]
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => { input.current?.focus({ preventScroll: true }) }, [])

  async function run() {
    if (busy) return
    if (!source.trim()) {
      setError(text.empty)
      return
    }
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const bundle = buildSketchPluginBundle({
        name: 'Run Script',
        identifier: 'local.sketch.run-script',
        version: '1.0.0',
        commands: [{ name: 'Run Script', identifier: 'run', script: 'script.js', handler: 'onRun' }],
      }, new Map([['script.js', sourceForHost(source)]]))
      const session = await openPlugin(editor, bundle)
      const notifications = [...session.notifications]
      session.close()
      setStatus(notifications.filter(Boolean).join('\n') || text.done)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  function close() {
    if (busy) return
    closeSketchRunScript()
  }

  return <div className="modal-backdrop" data-desktop-dialog="true" onPointerDown={event => { if (event.target === event.currentTarget) close() }}>
    <section className="remote-modal dialog-structured" role="dialog" aria-modal="true" aria-label={text.title}
      onKeyDown={event => modalKeyDown(event, close)}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <strong>{text.title}</strong>
        <button type="button" onClick={close} disabled={busy}>{text.close}</button>
      </header>
      <div className="dialog-card">
        <label>
          <span>{text.script}</span>
          <textarea ref={input} data-testid="sketch-run-script-input" aria-label={text.script} rows={12}
            spellCheck={false} value={source} placeholder={text.placeholder}
            onChange={event => setSource(event.target.value)} style={{ width: '100%', fontFamily: 'monospace' }} />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {status ? <p role="status">{status}</p> : null}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={close} disabled={busy}>{text.close}</button>
          <button type="button" data-testid="sketch-run-script-run" onClick={() => void run()} disabled={busy}>
            {busy ? text.running : text.run}
          </button>
        </div>
      </div>
    </section>
  </div>
}
