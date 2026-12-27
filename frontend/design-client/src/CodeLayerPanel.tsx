import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { isPlainKey } from './modal-keyboard'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignNode } from './model'
import { pendingEditsChanged, registerPendingEdit } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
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

// Keep a paused draft only for the same editor and immutable node. An
// unrelated document reusing an ID must never inherit authored code.
const pausedSources = new WeakMap<Editor, WeakMap<DesignNode, string>>()

/** Local Code Layer editor and zero-network sandbox canvas preview. The
 * source is stored on the frame node; every preview run uses a fresh bounded
 * QuickJS runtime and only validated inert draw commands reach canvas 2D. */
export function CodeLayerPanel({ editor, node }: { editor: Editor; node: DesignNode }) {
  const { tr } = usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const liveNode = useSyncExternalStore(editor.subscribe, () => editor.state.doc.nodes[node.id], () => editor.state.doc.nodes[node.id]) ?? node
  const layer = liveNode.codeLayer
  const committedSource = layer?.source ?? ''
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const locked = Boolean(
    liveNode.locked || isEffectivelyLocked(doc, liveNode.id, parents) ||
    isProtectedPage(doc, editor.state.page) ||
    protectedNodeReason(doc, liveNode.id, protectedScope) !== null ||
    readOnly || editor.state.busy || editor.interactionActive,
  )
  const [draft, setDraft] = useState<{ owner: Editor; session: number; target: DesignNode; value: string }>()
  const session = editor.sessionGeneration
  const sameSource = draft?.owner === editor && draft.session === session &&
    draft.target.id === liveNode.id && draft.target.codeLayer?.source === committedSource
  const resumed = readOnly ? undefined : pausedSources.get(editor)?.get(liveNode)
  const source = sameSource ? draft.value : resumed ?? committedSource
  const setSource = (value: string) => {
    sourceRef.current = value
    setDraft({ owner: editor, session, target: liveNode, value })
  }
  const sourceRef = useRef(source)
  sourceRef.current = source
  const committedRef = useRef(committedSource)
  committedRef.current = committedSource
  const lockedRef = useRef(locked)
  lockedRef.current = locked
  const [runState, setRunState] = useState<{ nodeId: string; result: CodeLayerRunResult } | null>(null)
  const result = runState?.nodeId === liveNode.id ? runState.result : null
  const [running, setRunning] = useState(false)
  const [runToken, setRunToken] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    // Never carry a draft across a node switch or restore it on undo.
    if (draft && !sameSource) setDraft(undefined)
    if (resumed !== undefined) {
      setDraft({ owner: editor, session, target: liveNode, value: source })
      pausedSources.get(editor)?.delete(liveNode)
      pendingEditsChanged(editor)
    }
  }, [editor, liveNode, source, resumed, draft, sameSource, session])
  const preview = clampCodeLayerSize(Math.min(Math.max(liveNode.width, 1), 640), Math.min(Math.max(liveNode.height, 1), 480))
  useEffect(() => {
    if (!committedSource) {
      setRunState(null)
      setRunning(false)
      return
    }
    const targetNodeId = liveNode.id
    const controller = new AbortController()
    let active = true
    setRunning(true)
    void runCodeLayer({
      source: committedSource,
      width: preview.width,
      height: preview.height,
      signal: controller.signal,
    }).then(next => {
      if (!active) return
      setRunState({ nodeId: targetNodeId, result: next })
      setRunning(false)
    }).catch(() => {
      if (!active) return
      setRunState({ nodeId: targetNodeId, result: { ok: false, code: 'code_layer_error', message: tr('代码图层执行失败') } })
      setRunning(false)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [liveNode.id, committedSource, preview.width, preview.height, runToken, tr])
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !result?.ok) return
    const context = canvas.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    drawCodeLayerCommands(context, result.commands, result.width, result.height)
  }, [result])
  const commitDraft = useCallback((): 'unchanged' | 'committed' | 'invalid' => {
    const current = editor.state.doc.nodes[node.id]?.codeLayer
    if (!current || editor.readOnly || editor.sessionGeneration !== session) return 'unchanged'
    const nextSource = sourceRef.current
    if (nextSource === current.source) return 'unchanged'
    if (lockedRef.current) return 'invalid'
    const problem = codeLayerError({ ...current, source: nextSource, entry: 'render' })
    if (problem || nextSource.length > CODE_LAYER_MAX_SOURCE_CHARS) return 'invalid'
    try {
      const outcome = editor.updateProperties([node.id], draft => {
        if (!draft.codeLayer) return
        draft.codeLayer = { ...draft.codeLayer, source: nextSource }
      }, tr('编辑代码图层'))
      if (outcome?.status !== 'committed') {
        if (outcome?.status === 'rejected' && outcome.message) {
          setRunState({ nodeId: node.id, result: { ok: false, code: 'code_layer_invalid', message: outcome.message } })
        }
        pendingEditsChanged(editor)
        return 'invalid'
      }
      committedRef.current = nextSource
      pendingEditsChanged(editor)
      return 'committed'
    } catch (error) {
      void error
      setRunState({ nodeId: node.id, result: { ok: false, code: 'code_layer_invalid', message: tr('代码图层执行失败') } })
      return 'invalid'
    }
  }, [editor, node.id, tr, session])
  useEffect(() => registerPendingEdit(editor, {
    dirty: () => sourceRef.current !== committedRef.current,
    commit: () => {
      if (!editor.readOnly) return commitDraft() !== 'invalid'
      // Blur alone leaves the draft visible. An explicit navigation/save
      // boundary can suspend it without authoring a read-only document.
      if (editor.sessionGeneration !== session || editor.state.doc.nodes[node.id] !== liveNode) return false
      let paused = pausedSources.get(editor)
      if (!paused) {
        paused = new WeakMap()
        pausedSources.set(editor, paused)
      }
      paused.set(liveNode, sourceRef.current)
      sourceRef.current = committedRef.current
      setDraft(undefined)
      pendingEditsChanged(editor)
      return true
    },
  }), [editor, commitDraft, liveNode, node.id, session])
  if (!layer) return null
  const sourceProblem = codeLayerError({ ...layer, source, entry: 'render' })
  return (
    <section className="code-layer-panel" data-testid="code-layer-panel" aria-label={tr('代码图层')}>
      <h3>{tr('代码图层')} <span className="muted">{tr('零网络沙箱')}</span></h3>
      <p className="muted">{tr('本地 QuickJS 零网络沙箱预览；无 DOM、网络、存储或宿主函数权限。')}</p>
      <button type="button" aria-label={tr('移除代码图层')} disabled={locked} onClick={() => {
        if (locked) return
        editor.updateProperties([node.id], draft => { delete draft.codeLayer }, tr('移除代码图层'))
      }}>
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
          disabled={locked}
          onChange={event => {
            setSource(event.target.value)
            pendingEditsChanged(editor)
          }}
          onBlur={() => { commitDraft() }}
          onKeyDown={event => {
            if (!isPlainKey(event) || locked) return
            if (event.key === 'Escape' && source !== committedSource) {
              event.preventDefault()
              event.stopPropagation()
              setSource(committedSource)
              pendingEditsChanged(editor)
            }
          }}
        />
      </label>
      {sourceProblem && <p role="alert" data-testid="code-layer-source-error">{sourceProblem}</p>}
      <div className="code-layer-actions">
        <button type="button" aria-label={tr('运行代码图层')} disabled={locked || running || !!sourceProblem}
          onClick={() => {
            const outcome = commitDraft()
            if (outcome === 'unchanged') setRunToken(token => token + 1)
          }}>
          {tr('运行代码图层')}
        </button>
        <span role="status" data-testid="code-layer-status">
          {running || !result ? '…' : result.ok ? `${result.commands.length} · ${result.elapsedMs}ms` : tr('代码图层执行失败')}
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
  const readOnly = useEditorReadOnly(editor)
  const liveNode = useSyncExternalStore(editor.subscribe, () => editor.state.doc.nodes[node.id], () => editor.state.doc.nodes[node.id]) ?? node
  if (liveNode.codeLayer) return <CodeLayerPanel editor={editor} node={liveNode} />
  if (liveNode.kind !== 'frame') return null
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const locked = Boolean(
    liveNode.locked || isEffectivelyLocked(doc, liveNode.id, parents) ||
    isProtectedPage(doc, editor.state.page) ||
    protectedNodeReason(doc, liveNode.id, protectedScope) !== null ||
    readOnly || editor.state.busy || editor.interactionActive,
  )
  return (
    <section className="code-layer-panel" data-testid="code-layer-add">
      <button type="button" disabled={locked} onClick={() => {
        if (locked) return
        editor.updateProperties([liveNode.id], draft => {
          if (draft.kind === 'frame' && !draft.codeLayer)
            draft.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
        }, tr('添加代码图层'))
      }}>
        {tr('添加代码图层')}
      </button>
    </section>
  )
}
