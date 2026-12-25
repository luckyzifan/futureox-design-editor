import { CpuStage, measureCpuStage } from '../cpu-stage-diagnostics'
import { currentPreparedDocumentJson } from '../prepared-document'
import { augmentedDocumentJson, compileEditOps, PAGES_ROOT_ID } from './op-sync'
import { documentPatch, equalValue, shareDocument, type DocumentPatch, type EditResult } from '../document-patch'
import { historyProjection, materializeHistory, type HistoryProjection } from './history-projection'
import type { EditScope, Op } from './graph'
import type { DesignDocument } from '../model'

/** A real transport subscriber. Local commits do not build a sync frame unless
 * one is attached; the frame is checked before the kernel commit and is not
 * applied as a second document model. */
export interface SyncFrameConsumer {
  onFrame(frame: Uint8Array, revision: number): void
}

/** CPU-only history contract; production supplies the real initialized Graph. */
export interface EditingGraph {
  free(): void
  replaceDocument(json: string, scope?: EditScope): number
  appendPageLeaf?(pageId: string, index: number, nodeJson: string, scope: EditScope): void
  historyTransforms?(ids: readonly string[], redo: boolean): Float64Array
  undo(): boolean
  redo(): boolean
  undoDepth(): number
  redoDepth(): number
  opsFrame(ops: Op[], revision: number, lz4: boolean): Uint8Array
  decodeOpsFrame(frame: Uint8Array, lz4: boolean): { revision: number; ops: Op[] }
  applyOps(ops: Op[], scope?: EditScope): void
}

// A root stroke changes both the node map and page metadata. Only the complete
// publication diff may prove an append. All other edits keep the normal compiler.
function pageLeafAppend(before: DesignDocument, after: DesignDocument, patch: DocumentPatch) {
  if (patch.fields.pages !== after.pages || Object.keys(patch.fields).length !== 1 ||
      before.pages.length !== after.pages.length) return
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1) return
  const id = ids[0], node = patch.nodes[id]
  if (!node || node.id !== id || node !== after.nodes[id] || node.children.length ||
      Object.hasOwn(before.nodes, id) || id === PAGES_ROOT_ID || Object.hasOwn(before.nodes, PAGES_ROOT_ID)) return
  let appended
  for (let i = 0; i < before.pages.length; i++) {
    const prev = before.pages[i], next = after.pages[i]
    if (prev.id === id || Object.hasOwn(before.nodes, prev.id)) return
    if (prev === next) continue
    if (appended || next.children.length !== prev.children.length + 1 ||
        next.children.at(-1) !== id || !prev.children.every((child, j) => next.children[j] === child) ||
        !equalValue(prev, { ...next, children: prev.children })) return
    appended = { pageId: prev.id, index: prev.children.length, node }
  }
  return appended
}

export function createGraphHistoryState(
  document: DesignDocument,
  graph: EditingGraph,
  options?: { syncFrames?: SyncFrameConsumer | null },
) {
  let current: DesignDocument = document
  // Only pin rows that the kernel cannot reproduce shape-faithfully.
  const undoSnaps: HistoryProjection[] = []
  const redoSnaps: HistoryProjection[] = []
  let revision = 0
  let mode: 'op-batch' | 'document' = 'document'
  let frameBytes = 0
  let disposed = false
  let syncFrames = options?.syncFrames ?? null

  const assertLive = () => {
    if (disposed) throw Error('编辑历史已释放')
  }
  const result = (patch: DocumentPatch = { nodes: {}, fields: {} }, undoDepth?: number, redoDepth?: number): EditResult => {
    const edit = {
      document: current,
      revision,
      patch,
      changedIds: undefined as unknown as string[],
      undoDepth: undoDepth ?? graph.undoDepth(),
      redoDepth: redoDepth ?? graph.redoDepth(),
    }
    let keys: string[] | undefined
    Object.defineProperty(edit, 'changedIds', {
      enumerable: true,
      configurable: true,
      get() { return keys ??= Object.keys(patch.nodes) },
    })
    return edit
  }
  const free = () => {
    if (disposed) return
    graph.free()
    disposed = true
    undoSnaps.length = 0
    redoSnaps.length = 0
  }

  /** Exactly one successful kernel commit per edit. GraphApi stages op
   * failures atomically and replaceDocument shares the same undo timeline.
   * The edit scope declares the batch's provenance (default: user). */
  const commitOps = (after: DesignDocument, scope: EditScope, patch: DocumentPatch): void => {
    const append = graph.appendPageLeaf
    if (append && !syncFrames) {
      const leaf = pageLeafAppend(current, after, patch)
      if (leaf) {
        const json = measureCpuStage(CpuStage.serialize, () => JSON.stringify(leaf.node))
        measureCpuStage(CpuStage.historyApply, () => append.call(graph, leaf.pageId, leaf.index, json, scope))
        mode = 'document'; frameBytes = 0
        return
      }
    }
    const batch = measureCpuStage(CpuStage.historyCompile, () => compileEditOps(current, after))
    if (batch.mode === 'replace') {
      const json = measureCpuStage(CpuStage.serialize, () => augmentedDocumentJson(after, currentPreparedDocumentJson(after)))
      measureCpuStage(CpuStage.historyApply, () => graph.replaceDocument(json, scope))
      mode = 'document'; frameBytes = 0
      return
    }
    // A changed after-state without represented ops must never advance only TS.
    if (!batch.ops.length) {
      const json = measureCpuStage(CpuStage.serialize, () => augmentedDocumentJson(after, currentPreparedDocumentJson(after)))
      measureCpuStage(CpuStage.historyApply, () => graph.replaceDocument(json, scope))
      mode = 'document'; frameBytes = 0
      return
    }
    // Local authority is one typed admission. The LZ4 frame is a transport
    // artifact: encode and decode it only for an attached sync consumer, and
    // reject a bad protocol revision before the kernel commit. applyOps still
    // parses native ops, so defaults, atomic rejection and edit scope remain.
    let ops = batch.ops
    let nextFrameBytes = 0
    let stagedFrame: { frame: Uint8Array; revision: number } | undefined
    if (syncFrames) {
      const frame = measureCpuStage(CpuStage.historyEncode, () => graph.opsFrame(batch.ops, revision + 1, true))
      const decoded = measureCpuStage(CpuStage.historyDecode, () => graph.decodeOpsFrame(frame, true))
      if (decoded.revision !== revision + 1) throw Error('同步协议帧版本不一致')
      stagedFrame = { frame, revision: decoded.revision }
      ops = decoded.ops
      nextFrameBytes = frame.byteLength
    }
    // Rejection is an editing error, not a reason to silently commit a
    // different operation. GraphApi stages failed batches atomically.
    measureCpuStage(CpuStage.historyApply, () => graph.applyOps(ops, scope))
    if (stagedFrame && syncFrames) {
      try {
        syncFrames.onFrame(stagedFrame.frame, stagedFrame.revision)
      } catch (error) {
        if (!scope?.ignoreUndoRedo) {
          graph.undo()
        } else {
          const rollbackJson = augmentedDocumentJson(current, currentPreparedDocumentJson(current))
          graph.replaceDocument(rollbackJson, { ...scope, ignoreUndoRedo: true })
        }
        throw error
      }
    }
    mode = 'op-batch'
    frameBytes = nextFrameBytes
  }
  /** A failed amend/rollback must not leave the kernel timeline one step
   * ahead of the authored history snapshot. graph.undo() already staged the
   * pre-transaction state on redo, so one redo restores the exact pre-failure
   * kernel head before the JS snapshot is reinstated. */
  const restoreFailedTransaction = (
    error: unknown,
    previousSnaps: HistoryProjection[],
    previousRedo: HistoryProjection[],
    previousCurrent: DesignDocument,
    previousRevision: number,
    previousMode: 'op-batch' | 'document',
    previousFrameBytes: number,
  ): never => {
    try {
      if (graph.redoDepth() > 0) graph.redo()
    } catch (error) {
      if (!(error instanceof Error)) throw error
    }
    undoSnaps.length = 0
    undoSnaps.push(...previousSnaps)
    redoSnaps.length = 0
    redoSnaps.push(...previousRedo)
    current = previousCurrent
    revision = previousRevision
    mode = previousMode
    frameBytes = previousFrameBytes
    throw error
  }

  return {
    get document() { return current },
    get revision() { return revision },
    get mode() { return mode },
    get frameBytes() { return frameBytes },
    /** Attach or clear the only sync-frame subscriber. Passing null restores
     * the local commit path, which does not allocate a transport frame. */
    setSyncFrameConsumer(consumer: SyncFrameConsumer | null) { syncFrames = consumer },
    free,
    [Symbol.dispose]: free,
    /** Typed local commit. JSON belongs only at the WASM/transport boundary.
     * The caller must publish result.document only after this returns.
     * The optional edit scope declares provenance (default: user);
     * ignoreUndoRedo commits skip the undo timeline on both sides. */
    apply(expectedRevision: number, candidate: DesignDocument, scope: EditScope = { source: 'user' }): EditResult {
      assertLive()
      if (expectedRevision !== revision) throw Error('编辑历史版本冲突')
      if (candidate.id !== current.id) throw Error('编辑操作不能改变文件标识')
      const after = shareDocument(current, candidate)
      if (after === current) return result()
      const changed = documentPatch(current, after)
      // A silent edit changes the base under the preceding inverse patch.
      // Preserve its original target before submitting the new Rust batch.
      const prior = undoSnaps.at(-1)
      const inverse: HistoryProjection | undefined = scope.ignoreUndoRedo
        ? prior && { full: materializeHistory(prior, current, graph) }
        : historyProjection(current, after, changed, !!graph.historyTransforms)
      commitOps(after, scope, changed)
      const undoDepth = graph.undoDepth()
      if (scope.ignoreUndoRedo) {
        if (inverse) undoSnaps[undoSnaps.length - 1] = inverse
      } else if (inverse) {
        undoSnaps.push(inverse)
        if (undoSnaps.length > undoDepth) undoSnaps.splice(0, undoSnaps.length - undoDepth)
      }
      redoSnaps.length = 0
      current = after
      revision++
      return result(changed, undoDepth)
    },
    amend(expectedRevision: number, candidate: DesignDocument, scope: EditScope = { source: 'user' }): EditResult {
      assertLive()
      if (expectedRevision !== revision) throw Error('编辑历史版本冲突')
      if (candidate.id !== current.id) throw Error('编辑操作不能改变文件标识')
      if (graph.undoDepth() !== undoSnaps.length) throw Error('编辑历史与内核撤销记录不一致')
      const entry = undoSnaps.at(-1)
      const previous = entry && materializeHistory(entry, current, graph)
      if (!previous) return this.apply(expectedRevision, candidate, scope)
      const after = shareDocument(previous, candidate)
      const cancelled = after === previous ? {
        patch: documentPatch(current, after),
        json: measureCpuStage(CpuStage.serialize, () => augmentedDocumentJson(after, currentPreparedDocumentJson(after))),
      } : undefined
      const previousSnaps = undoSnaps.slice(), previousRedo = redoSnaps.slice()
      const previousCurrent = current, previousRevision = revision, previousMode = mode, previousFrameBytes = frameBytes
      if (!graph.undo()) throw Error('内核未完成撤销')
      undoSnaps.pop()
      redoSnaps.length = 0
      current = previous
      revision++
      if (cancelled) {
        // The trusted amendment reversed its own entry. Clear only the
        // discarded redo created by graph.undo(), without adding a new undo.
        try {
          measureCpuStage(CpuStage.historyApply, () => graph.replaceDocument(cancelled.json, { ...scope, ignoreUndoRedo: true }))
        } catch (error) {
          restoreFailedTransaction(error, previousSnaps, previousRedo, previousCurrent, previousRevision, previousMode, previousFrameBytes)
        }
        mode = 'document'; frameBytes = 0
        revision++
        return result(cancelled.patch)
      }
      try {
        return this.apply(revision, after, scope)
      } catch (error) {
        return restoreFailedTransaction(error, previousSnaps, previousRedo, previousCurrent, previousRevision, previousMode, previousFrameBytes)
      }
    },
    undo(): EditResult {
      assertLive()
      if (graph.undoDepth() !== undoSnaps.length) throw Error('编辑历史与内核撤销记录不一致')
      const entry = undoSnaps.at(-1)
      const previous = entry && materializeHistory(entry, current, graph)
      if (!previous) return result()
      const patch = documentPatch(current, previous)
      const inverse = historyProjection(current, previous, patch, !!graph.historyTransforms)
      if (!graph.undo()) throw Error('内核未完成撤销')
      undoSnaps.pop()
      redoSnaps.push(inverse)
      current = previous
      revision++
      return result(patch)
    },
    redo(): EditResult {
      assertLive()
      if (graph.redoDepth() !== redoSnaps.length) throw Error('编辑历史与内核重做记录不一致')
      const entry = redoSnaps.at(-1)
      const next = entry && materializeHistory(entry, current, graph, true)
      if (!next) return result()
      const patch = documentPatch(current, next)
      const inverse = historyProjection(current, next, patch, !!graph.historyTransforms)
      if (!graph.redo()) throw Error('内核未完成重做')
      redoSnaps.pop()
      undoSnaps.push(inverse)
      current = next
      revision++
      return result(patch)
    },
    rollbackLast(expectedRevision: number): EditResult | null {
      assertLive()
      if (expectedRevision !== revision) throw Error('编辑历史版本冲突')
      if (graph.undoDepth() !== undoSnaps.length) throw Error('编辑历史与内核撤销记录不一致')
      const entry = undoSnaps.at(-1)
      const previous = entry && materializeHistory(entry, current, graph)
      if (!previous) return null
      const patch = documentPatch(current, previous)
      const json = measureCpuStage(CpuStage.serialize, () => augmentedDocumentJson(previous, currentPreparedDocumentJson(previous)))
      const previousSnaps = undoSnaps.slice(), previousRedo = redoSnaps.slice()
      const previousCurrent = current, previousRevision = revision, previousMode = mode, previousFrameBytes = frameBytes
      if (!graph.undo()) throw Error('内核未完成撤销')
      undoSnaps.pop()
      redoSnaps.length = 0
      current = previous
      try {
        measureCpuStage(CpuStage.historyApply, () => graph.replaceDocument(json, { source: 'user', ignoreUndoRedo: true }))
      } catch (error) {
        restoreFailedTransaction(error, previousSnaps, previousRedo, previousCurrent, previousRevision, previousMode, previousFrameBytes)
      }
      mode = 'document'; frameBytes = 0
      revision++
      return result(patch)
    },
  }
}
