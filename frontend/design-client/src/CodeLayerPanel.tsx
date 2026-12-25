import { useEffect, useRef, useState } from 'react'
import type { Editor } from './engine'
import type { DesignNode } from './model'
import {
  clampCodeLayerSize,
  CODE_LAYER_MAX_SOURCE_CHARS,
  codeLayerError,
  drawCodeLayerCommands,
  type CodeLayerRunResult,
} from './code-layer'
import { runCodeLayer } from './code-layer-sandbox'
import { usePropertyText } from './property-interface-messages'

export const DEFAULT_CODE_LAYER_SOURCE = `function render(ctx) {
  ctx.clear('#101820');
  ctx.fillRect(16, 16, 64, 32, '#5b8cff');
}`

/** Local Code Layer editor and zero-network sandbox canvas preview. The
 * source is stored on the frame node; every preview run uses a fresh bounded
 * QuickJS runtime and only validated inert draw commands reach canvas 2D. */
export function CodeLayerPanel({ editor, node }: { editor: Editor; node: DesignNode }) {
  const { tr } = usePropertyText()
  const layer = node.codeLayer
  const [source, setSource] = useState(layer?.source ?? '')
  const [result, setResult] = useState<CodeLayerRunResult | null>(null)
  const [running, setRunning] = useState(false)
  const [runToken, setRunToken] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => { setSource(layer?.source ?? '') }, [node.id, layer?.source])
  const preview = clampCodeLayerSize(Math.min(Math.max(node.width, 1), 640), Math.min(Math.max(node.height, 1), 480))
  useEffect(() => {
    if (!layer) return
    const controller = new AbortController()
    let active = true
    setRunning(true)
    void runCodeLayer({
      source: layer.source,
      width: preview.width,
      height: preview.height,
      signal: controller.signal,
    }).then(next => {
      if (!active) return
      setResult(next)
      setRunning(false)
    }).catch(() => {
      if (!active) return
      setResult({ ok: false, code: 'code_layer_error', message: tr('代码图层执行失败') })
      setRunning(false)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [layer?.source, preview.width, preview.height, runToken, layer, tr])
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !result?.ok) return
    const context = canvas.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    drawCodeLayerCommands(context, result.commands, result.width, result.height)
  }, [result])
  if (!layer) return null
  const commitSource = (nextSource: string) => {
    setSource(nextSource)
    const problem = codeLayerError({ ...layer, source: nextSource, entry: 'render' })
    if (problem || nextSource.length > CODE_LAYER_MAX_SOURCE_CHARS) return
    try {
      editor.updateProperties([node.id], draft => {
        if (!draft.codeLayer) return
        draft.codeLayer = { ...draft.codeLayer, source: nextSource }
      }, '编辑代码图层')
    } catch (error) {
      setResult({ ok: false, code: 'code_layer_invalid', message: error instanceof Error ? error.message : tr('代码图层执行失败') })
    }
  }
  const sourceProblem = codeLayerError({ ...layer, source, entry: 'render' })
  return (
    <section className="code-layer-panel" data-testid="code-layer-panel" aria-label={tr('代码图层')}>
      <h3>{tr('代码图层')} <span className="muted">{tr('零网络沙箱')}</span></h3>
      <p className="muted">{tr('本地 QuickJS 零网络沙箱预览；无 DOM、网络、存储或宿主函数权限。')}</p>
      <button type="button" aria-label={tr('移除代码图层')} onClick={() => editor.updateProperties([node.id], draft => { delete draft.codeLayer }, '移除代码图层')}>
        {tr('移除代码图层')}
      </button>
      <label className="code-layer-source">
        <span>{tr('代码图层源码')}</span>
        <textarea
          aria-label={tr('代码图层源码')}
          value={source}
          rows={10}
          maxLength={CODE_LAYER_MAX_SOURCE_CHARS}
          spellCheck={false}
          onChange={event => commitSource(event.target.value)}
        />
      </label>
      {sourceProblem && <p role="alert" data-testid="code-layer-source-error">{sourceProblem}</p>}
      <div className="code-layer-actions">
        <button type="button" aria-label={tr('运行代码图层')} disabled={running || !!sourceProblem}
          onClick={() => setRunToken(token => token + 1)}>
          {tr('运行代码图层')}
        </button>
        <span role="status" data-testid="code-layer-status">
          {running ? '…' : result?.ok ? `${result.commands.length} · ${result.elapsedMs}ms` : tr('代码图层执行失败')}
        </span>
      </div>
      {result && !result.ok && (
        <p role="alert" data-testid="code-layer-error" data-code={result.code}>{result.message}</p>
      )}
      <canvas
        ref={canvasRef}
        data-testid="code-layer-preview"
        aria-label={tr('代码图层预览')}
        width={preview.width}
        height={preview.height}
        style={{ width: '100%', maxWidth: preview.width, height: 'auto', background: '#111827', borderRadius: 4 }}
      />
    </section>
  )
}

/** Inspector entry point: frame nodes can create one bounded Code Layer, and
 * existing layers render the sandbox editor/preview above. */
export function CodeLayerSection({ editor, node }: { editor: Editor; node: DesignNode }) {
  const { tr } = usePropertyText()
  if (node.codeLayer) return <CodeLayerPanel editor={editor} node={node} />
  if (node.kind !== 'frame') return null
  return (
    <section className="code-layer-panel" data-testid="code-layer-add">
      <button type="button" onClick={() => editor.updateProperties([node.id], draft => {
        if (draft.kind === 'frame' && !draft.codeLayer)
          draft.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
      }, '添加代码图层')}>
        {tr('添加代码图层')}
      </button>
    </section>
  )
}
