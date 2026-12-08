import type { AuthoredSnapshot } from './authored-snapshot'
import type { DesignDocument } from '../model'
import type { GpuScene } from './gpu/types'
import type { RenderKernel } from './render-kernel'
import { createDecodedImageOwner } from './decoded-image-cache'

export type RenderLaneName = 'canvas' | 'interaction'
/** CPU/authored state has one stable object per lane. No save/restore copies:
 * an asynchronous continuation can retain its lane even when another is active.
 * GPU caches, encoders and device policy deliberately do not belong here. */
export class RenderLaneState {
  decodedImageOwner = createDecodedImageOwner()
  enginePromise?: Promise<RenderKernel>
  loadedDocument = ''
  loadedLocalFonts?: string
  sourceSnapshotToken?: string
  authoredSnapshot?: AuthoredSnapshot
  loadedRevision = -1
  interactionDocument?: DesignDocument
  synchronizedInteractionDocument?: DesignDocument
  // Only accepted pure translations may leave the CPU kernel behind the GPU graph.
  deferredInteractionDocument?: DesignDocument
  // One scene per lane, certified by document revision and complete compile options.
  compiledScene?: { revision: number; options: string; scene: GpuScene }
  loadedDocumentId = ''
  loadedNodeCount = 0
  documentGeneration = 0
  resourceGeneration = 0
  constructor(readonly name: RenderLaneName) {}
}
export class RenderLaneStates {
  private lanes = new Map<RenderLaneName, RenderLaneState>()
  retireInteraction() {
    const retired = this.lanes.get('interaction')
    this.lanes.delete('interaction')
    return retired
  }
  /** Drop JS mirrors of the largest loaded document. Engine promises stay so the
   * next admitted document can replace the native source without a new worker. */
  releaseRetainedSources(): Promise<RenderKernel | undefined>[] {
    const pending: Promise<RenderKernel | undefined>[] = []
    for (const lane of this.lanes.values()) {
      lane.loadedDocument = ''
      lane.loadedLocalFonts = undefined
      lane.authoredSnapshot = undefined
      lane.interactionDocument = undefined
      lane.synchronizedInteractionDocument = undefined
      lane.deferredInteractionDocument = undefined
      lane.loadedRevision = -1
      lane.compiledScene = undefined
      lane.loadedDocumentId = ''
      lane.loadedNodeCount = 0
      lane.sourceSnapshotToken = undefined
      if (lane.enginePromise) pending.push(lane.enginePromise.catch(() => undefined))
    }
    return pending
  }
  get(name: RenderLaneName): RenderLaneState {
    let lane = this.lanes.get(name)
    if (!lane) { lane = new RenderLaneState(name); this.lanes.set(name, lane) }
    return lane
  }
}
