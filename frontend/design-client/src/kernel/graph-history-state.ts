import { CpuStage, measureCpuStage } from '../cpu-stage-diagnostics'
import { historyMediaCounter } from '../retained-paint-bytes'
import { historyResourceCounter } from '../retained-document-bytes'
import { currentPreparedDocumentJson } from '../prepared-document'
import { commitPageLeaf } from './page-leaf-commit'
import { commitRemovedSubtree } from './subtree-commit'
import { confirmFlatEdit } from '../component-edit-scope'
import { Graph } from './graph'
import { augmentedDocumentJson, compileEditOps } from './op-sync'
import { documentPatch, shareDocument, type DocumentPatch, type EditResult } from '../document-patch'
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
  removePageLeaf?(pageId: string, index: number, id: string, scope: EditScope): void
  removeSubtree?(parent: string, index: number, idsJson: string, scope: EditScope): void
  historyTransforms?(ids: readonly string[], redo: boolean): Float64Array
  undo(): boolean
  redo(): boolean
  undoDepth(): number
  redoDepth(): number
  opsFrame(ops: Op[], revision: number, lz4: boolean): Uint8Array
  decodeOpsFrame(frame: Uint8Array, lz4: boolean): { revision: number; ops: Op[] }
  applyOps(ops: Op[], scope?: EditScope): void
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
  let commitMutatedKernel = false
  let inAmend = false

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
    if (!syncFrames && (commitPageLeaf(graph, current, after, patch, scope) ||
        commitRemovedSubtree(graph, current, after, patch, scope))) {
      mode = 'document'
      frameBytes = 0
      return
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
    commitMutatedKernel = true
    if (stagedFrame && syncFrames) {
      try {
        syncFrames.onFrame(stagedFrame.frame, stagedFrame.revision)
      } catch (error) {
        if (!scope?.ignoreUndoRedo) {
          graph.undo()
          if (!inAmend) {
            // Clear the failed op left on the kernel's redo stack without adding
            // an undo entry, and clear TS redoSnaps to match the cleared kernel redo.
            const rollbackJson = augmentedDocumentJson(current, currentPreparedDocumentJson(current))
            graph.replaceDocument(rollbackJson, { ...scope, ignoreUndoRedo: true })
            redoSnaps.length = 0
          }
        } else {
          const rollbackJson = augmentedDocumentJson(current, currentPreparedDocumentJson(current))
          graph.replaceDocument(rollbackJson, { ...scope, ignoreUndoRedo: true })
          if (!inAmend) redoSnaps.length = 0
        }
        throw error
      }
    }
    mode = 'op-batch'
    frameBytes = nextFrameBytes
  }
  /** Re-commit `previousCurrent` on top of `previous` when an amend failed
   * after `applyOps` had already overwritten the kernel's redo stack (for
   * example, when `syncFrames.onFrame` threw). Never call `graph.redo()` in
   * that state because redo holds the failed amendment instead of `previousCurrent`. */
  const restorePreviousOnKernel = (
    previous: DesignDocument,
    previousCurrent: DesignDocument,
    scope: EditScope,
  ): void => {
    const restoreScope: EditScope = { ...scope, ignoreUndoRedo: false }
    const batch = compileEditOps(previous, previousCurrent)
    if (batch.mode === 'ops' && batch.ops.length > 0) {
      try {
        graph.applyOps(batch.ops, restoreScope)
        return
      } catch (applyError) {
        if (!(applyError instanceof Error)) throw applyError
      }
    }
    const json = augmentedDocumentJson(previousCurrent, currentPreparedDocumentJson(previousCurrent))
    graph.replaceDocument(json, restoreScope)
  }
  /** A failed amend/rollback must not leave the kernel timeline one step
   * ahead of the authored history snapshot. When the kernel redo stack still
   * holds the pre-transaction state, one redo restores the exact pre-failure
   * kernel head; if `applyOps` already replaced redo, re-apply `previousCurrent`
   * directly instead of redoing the failed operation. */
  const restoreFailedTransaction = (
    error: unknown,
    previousSnaps: HistoryProjection[],
    previousRedo: HistoryProjection[],
    previousCurrent: DesignDocument,
    previousRevision: number,
    previousMode: 'op-batch' | 'document',
    previousFrameBytes: number,
    reapplyFrom?: { previous: DesignDocument; scope: EditScope },
  ): never => {
    let redoCleared = false
    try {
      if (reapplyFrom) {
        restorePreviousOnKernel(reapplyFrom.previous, previousCurrent, reapplyFrom.scope)
        redoCleared = true
      } else if (graph.redoDepth() > 0) {
        graph.redo()
      }
    } catch (restoreError) {
      if (!(restoreError instanceof Error)) throw restoreError
    }
    undoSnaps.length = 0
    undoSnaps.push(...previousSnaps)
    redoSnaps.length = 0
    if (!redoCleared) redoSnaps.push(...previousRedo)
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
    // Only strong history references add to the active document's charge.
    additionalHistoryBytes(stopAbove: number) {
      let count: ReturnType<typeof historyResourceCounter> | undefined
      let media: ReturnType<typeof historyMediaCounter> | undefined
      let bytes = 0
      for (const stack of [undoSnaps, redoSnaps]) for (const entry of stack) {
        const root = 'full' in entry ? entry.full : entry.root
        if (root.fonts !== current.fonts || root.designSystem !== current.designSystem) {
          count ??= historyResourceCounter(current)
          bytes += count(root, stopAbove - bytes)
          if (bytes > stopAbove) return bytes
        }
        if ('rows' in entry && !entry.rows.size && root.designSystem === current.designSystem &&
            root.animations === current.animations) continue
        media ??= historyMediaCounter(current)
        bytes += media(entry, stopAbove - bytes)
        if (bytes > stopAbove) return bytes
      }
      return bytes
    },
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
      if (graph instanceof Graph) confirmFlatEdit(current, after)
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
      commitMutatedKernel = false
      inAmend = true
      try {
        return this.apply(revision, after, scope)
      } catch (error) {
        return restoreFailedTransaction(
          error,
          previousSnaps,
          previousRedo,
          previousCurrent,
          previousRevision,
          previousMode,
          previousFrameBytes,
          commitMutatedKernel ? { previous, scope } : undefined,
        )
      } finally {
        inAmend = false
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
