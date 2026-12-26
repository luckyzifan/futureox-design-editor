import type { CanvasCamera } from '../canvas-camera'
import type { Bounds, DesignDocument, DesignNode, Matrix } from '../model'
import { projectedIds, projectedNode, projectionRoot } from '../immutable-document'
import { validColor } from '../color'
import { boardViewportBounds, clippedBoardSource, containsBoardSource, sameBoardViewport, visibleBoardSource, type BoardViewport } from './clipped-board-drag'
import { translateOverlay, type CanvasOverlay } from './gpu/canvas-overlay'
import { tilesCoverBounds } from './tile-cache'
import { tileHasNativePhase } from './tile-preview'
import type { CompositeItem, CompositeTile } from './gpu/tile-compositor'
import { PoseFeedback } from './pose-feedback'
import {
  interactionOffsets,
  interactionPatchedOffsets,
  type GpuMoveControl,
  type InteractionPlan,
  type InteractionProps,
  type InteractionInput,
} from './interaction-layers'

function viewportBounds({ view, width, height }: { view: CanvasCamera; width: number; height: number }): Bounds {
  return { x: -view.x / view.zoom, y: -view.y / view.zoom, width: width / view.zoom, height: height / view.zoom }
}

const pageTranslationIds = new WeakMap<InteractionPlan, ReadonlySet<string>>()
function selectionIds(plan: InteractionPlan): ReadonlySet<string> {
  let ids = pageTranslationIds.get(plan)
  if (!ids) { ids = new Set(plan.ids); pageTranslationIds.set(plan, ids) }
  return ids
}
function transformPatchOnly(patch: object | undefined) {
  if (!patch) return true
  for (const key in patch) if (Object.hasOwn(patch, key) && key !== 'transform') return false
  return true
}
function validTranslationTransform(after: readonly number[], before: readonly number[]) {
  if (!after || after.length !== 6 || !before || before.length !== 6) return false
  for (let i = 0; i < 6; i++) {
    if (!Object.hasOwn(after, i) || typeof after[i] !== 'number' || !Number.isFinite(after[i])) return false
    if (!Object.hasOwn(before, i) || typeof before[i] !== 'number' || !Number.isFinite(before[i])) return false
  }
  for (let i = 0; i < 4; i++) if (after[i] !== before[i]) return false
  return true
}

/** Positive-area intersection. Touching edges are not coverage. */
export function intersectBounds(a: Bounds, b: Bounds): Bounds | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (!(right > x) || !(bottom > y)) return
  return { x, y, width: right - x, height: bottom - y }
}

export function boundsContain(outer: Bounds, inner: Bounds, epsilon = 1e-6) {
  return inner.x >= outer.x - epsilon && inner.y >= outer.y - epsilon &&
    inner.x + inner.width <= outer.x + outer.width + epsilon &&
    inner.y + inner.height <= outer.y + outer.height + epsilon
}

let boardFillTokens = 0

/** Viewport tiles are enough to start a retained board drag. The off-screen
 * remainder of the board is filled through the existing tile budget; it is
 * not a reason to redraw the whole scene on every pointer sample. */
function boardTilesCover(
  tiles: Parameters<typeof tilesCoverBounds>[0],
  board: Bounds,
  camera?: { view: CanvasCamera; width: number; height: number },
) {
  if (tilesCoverBounds(tiles, board)) return true
  if (!camera) return false
  const visible = intersectBounds(board, viewportBounds(camera))
  return !!visible && tilesCoverBounds(tiles, visible)
}

/** Moving every visible page root by the same vector leaves all inter-root
 * backdrop/blend dependencies unchanged. Reuse the already displayed page
 * tiles directly; a uniform page background is translation invariant. */
export class PageTranslation {
  private plan?: InteractionPlan
  private props?: InteractionProps
  private residents: CompositeTile[] = []
  private active = false
  private phaseRevoked = false
  private clippedInputClosed = false
  private handoffCommitted = false
  private releaseCamera?: BoardViewport
  private boardCommit?: { document: DesignDocument; camera: BoardViewport }
  private fractional = false
  private feedback = new PoseFeedback()
  private offset = { x: 0, y: 0 }
  /** Whole-device-pixel picture shown while a covered clipped pose is still
   * waiting for its exact native frame. Never the committed document pose. */
  private handoffSnap?: { x: number; y: number }
  private epoch = -1
  private input: InteractionInput = { sequence: 0, at: 0 }
  private pendingPose?: { document: DesignDocument; patches: Parameters<GpuMoveControl['apply']>[1] }
  private board?: Bounds
private tracking = false
  private readonly fillToken = ++boardFillTokens
  private boardFillSequence = 0
  private coveredMisses = 0
  private srgbBoard?: { others: Bounds[]; viewport: Bounds; camera: BoardViewport; shown: { x: number; y: number };
    snapMotion?: boolean; clipped?: { source: Bounds; camera: BoardViewport } }
  private checkedDocument?: DesignDocument
  private checkedOffset: { x: number; y: number } | null = null
  moves = 0
  readonly samples = 0
  readonly warming = false
  readonly error = ''
  lastEnd = ''
  get mode() { return this.srgbBoard?.clipped ? 'retained-clipped-board' : this.board ? 'retained-board' : 'retained-page' }
  readonly lastSampleMs = 0
  readonly lastSampleCompileMs = 0
  readonly lastSampleGraphMs = 0
  readonly lastSampleReused = true
  readonly lastSampleGroupHits = 0
  readonly sampleTrace: unknown[] = []
  readonly backgroundLinear = undefined
  constructor(private changed: () => void, private fractionalPose?: (
    document: DesignDocument, patches: Parameters<GpuMoveControl['apply']>[1], displayed: DesignDocument, guides?:InteractionInput['guides'],
  ) => ReturnType<GpuMoveControl['apply']>, private reportPhase?: (fields:Record<string,number>)=>void,
    private fillCoverage?: (source:DesignDocument,offset:{x:number;y:number},sequence:number,failed:()=>void,region?:Bounds)=>boolean,
    private releasePreparedBoard?: (document: DesignDocument, id: string, transform: Matrix) => void,
    private enableRetainedBoardPreparation = false) {}
  get handingOff() { return this.phaseRevoked }
  ownsBoardHandoffSource(document: DesignDocument, pageId: string, camera: BoardViewport) {
    const board = this.srgbBoard
    const captured = board?.clipped?.camera ?? (board?.snapMotion ? board.camera : undefined)
    return !!captured && !this.clippedInputClosed && this.plan?.document === document &&
      this.plan.pageId === pageId && sameBoardViewport(captured, camera)
  }
  ownsExactBoardPreparation(document: DesignDocument, pageId: string, camera: BoardViewport) {
    const board = this.srgbBoard, plan = this.plan
    return this.enableRetainedBoardPreparation && !!board?.snapMotion && !this.phaseRevoked && plan?.pageId === pageId &&
      sameBoardViewport(board.camera, camera) &&
      (plan.document === document || !!this.delta(document))
  }
  get backgroundTranslation() { return this.board ? undefined : { ...this.offset } }
  get backgroundBoard() {
    if (!this.srgbBoard || !this.board) return
    const shift = this.shownOffset() ?? this.offset
    const view = this.srgbBoard.viewport
    const visible = this.srgbBoard.others.filter(b => b.x < view.x + view.width && b.x + b.width > view.x &&
      b.y < view.y + view.height && b.y + b.height > view.y)
    return { moving: { ...this.board, x: this.board.x + shift.x, y: this.board.y + shift.y }, stationary: visible }
  }
  /** A viewport crop is not a complete page. Missing original pixels are
   * filled through the existing tile budget. A clipped board asks for its own
   * uncovered pixels there. A rejected fill, or a covered pose the presenter
   * still refuses, returns to the live scene. Late replies cannot restart a
   * retired owner, and a pointer-up does not. */
  repairMissingCoverage(sequence: number) {
    const pending = this.pendingPose
    if (!this.active || this.phaseRevoked || this.clippedInputClosed || sequence !== this.input.sequence || !pending) return false
    // An uncommitted whole-page translation can fill the missing original
    // world tiles through the canvas's existing owner/budget/queue. No document
    // patch or enlarged capture is needed. A clipped board uses that same
    // budget for the board's own missing pixels instead of a full redraw.
    const owner=this.plan
    const failPage=()=>{
      const latest=this.pendingPose
      if(this.plan===owner&&this.active&&!this.phaseRevoked&&latest)this.rebase(latest.document,latest.patches)
    }
    if (!this.board && this.fillCoverage?.(owner!.document, {...this.offset}, sequence, failPage)) return true
    if (this.board) {
      if (!tilesCoverBounds(this.residents, this.board)) {
        if (this.requestBoardFill()) return true
      } else if (this.boardFillSequence !== 0 && this.coveredMisses++ < 2) {
        // The incomplete frame was recorded before these board pixels arrived.
        // One stale rejection must not start a whole-scene redraw.
        return false
      }
      if (this.boardFillSequence !== 0 && !this.tracking) return false
    }
    this.rebase(pending.document, pending.patches)
    return true
  }
private requestBoardFill() {
    const owner = this.plan, board = this.board
    if (!owner || !board || !this.tracking || this.phaseRevoked || tilesCoverBounds(this.residents, board)) return false
    if (!this.boardFillSequence) this.boardFillSequence = this.fillToken
    return this.fillCoverage?.(owner.document, { ...this.offset }, this.boardFillSequence, () => {
      const latest = this.pendingPose
      if (this.tracking && this.plan === owner && this.active && !this.phaseRevoked && latest)
        this.rebase(latest.document, latest.patches)
    }, { ...board }) === true
  }
  private integerPhysicalOffset(offset: { x: number; y: number }) {
    return this.residents.length > 0 && this.residents.every(tile =>
      [offset.x * tile.zoom, offset.y * tile.zoom].every(Number.isSafeInteger))
  }
  private reusableOffset(offset: { x: number; y: number }) {
    // A fractional page translation or a clipped finite window keeps its
    // texels on one sample lattice and must hand off to native when an axis
    // leaves whole physical pixels. A fully visible isolated sRGB board may
    // use its exact release bands at fractional offsets.
    const worldInteger = Number.isSafeInteger(offset.x) && Number.isSafeInteger(offset.y)
    if (this.board && (this.fractional || !this.srgbBoard || this.srgbBoard.clipped || !worldInteger))
      return this.integerPhysicalOffset(offset)
    if (this.srgbBoard) return this.residents.length > 0
    return this.residents.length > 0 && (this.fractional || this.integerPhysicalOffset(offset))
  }

  private setResidents(items: CompositeItem[]) {
    this.residents = items.map(item => item.tile)
    if (!this.srgbBoard) return
    const { camera, clipped } = this.srgbBoard
    const { dpr, view } = camera
    this.srgbBoard.snapMotion = !clipped && !!this.board && !!dpr &&
      this.residents.every(tile => !!tile.gpuTile && tileHasNativePhase(tile, view, dpr)) &&
      tilesCoverBounds(this.residents, this.board)
  }

  private snapBoardMotion(offset: { x: number; y: number }) {
    if (!this.srgbBoard?.snapMotion) return
    const snapped = this.deviceSnap(offset)
    if (snapped && !this.overlapsStationary(snapped)) return snapped
  }
  private get canShowHandoff() {
    return !!(this.srgbBoard?.clipped || this.srgbBoard?.snapMotion)
  }
  private rebase(document: DesignDocument, patches: Parameters<GpuMoveControl['apply']>[1], guides=this.input.guides) {
if (this.clippedInputClosed) return null
    this.tracking = false
    this.phaseRevoked = true
    if(this.reportPhase){
      // Uniform translation was checked by the caller. Inspect one transform
      // and the bounded resident list; diagnostics never clone the document.
      const id=this.plan!.ids[0],before=projectedNode(this.plan!.document,id).transform,after=patches[id]?.transform||projectedNode(document,id).transform
      let error=0
      for(const tile of this.residents)for(const shift of [(after[4]-before[4])*tile.zoom,(after[5]-before[5])*tile.zoom])
        error=Math.max(error,Math.abs(shift-Math.round(shift)))
      this.reportPhase({retainedPhaseRejects:1,retainedPhaseSamples:this.residents.length*2,retainedPhaseError:error})
    }
    // Both the clipped window and a fully covered board retain original
    // page pixels. Hand the native compiler their immutable source receipt.
    const source = this.srgbBoard?.clipped || this.srgbBoard?.snapMotion || this.handoffSnap
      ? this.plan!.document : this.displayedDocument()
    return this.fractionalPose?.(document, patches, source, guides) ?? null
  }
  private displayedDocument() {
    const document = this.plan!.document
    const offset = this.srgbBoard?.shown ?? this.offset
    // No pixels have moved yet. Preserve the authored snapshot's private
    // native receipt instead of cloning every node and forcing a full bridge
    // serialization merely to hand the first fractional pose to the kernel.
    if (offset.x === 0 && offset.y === 0) return document
    const overrides = Object.fromEntries(this.plan!.ids.map(id => {
      const node = projectedNode(document, id), transform = [...node.transform] as typeof node.transform
      transform[4] += offset.x; transform[5] += offset.y
      return [id, { ...node, transform }]
    }))
    const nodes: DesignDocument['nodes'] = {}
    for (const id of projectedIds(document)) {
      Object.defineProperty(nodes, id, {
        value: projectedNode(document, id), enumerable: true, writable: true, configurable: true,
      })
    }
    for (const id of Object.keys(overrides)) {
      Object.defineProperty(nodes, id, {
        value: overrides[id], enumerable: true, writable: true, configurable: true,
      })
    }
    return { ...projectionRoot(document), nodes }
  }
  private poseIntersectsViewport(offset: { x: number; y: number }) {
    return !!this.board && !!this.srgbBoard && !!visibleBoardSource(this.board, this.srgbBoard.viewport, offset)
  }
  private clippedPoseCovered(offset: { x: number; y: number }) {
    const clip = this.srgbBoard?.clipped
    if (!clip || !this.board || !this.srgbBoard) return true
    const source = visibleBoardSource(this.board, this.srgbBoard.viewport, offset)
    return !source || containsBoardSource(clip.source, source)
  }
  private overlapsStationary(offset: { x: number; y: number }) {
    if (!this.board || !this.srgbBoard) return false
    const { viewport, others } = this.srgbBoard
    const x = this.board.x + offset.x, y = this.board.y + offset.y
    const left = Math.max(x, viewport.x), top = Math.max(y, viewport.y)
    const right = Math.min(x + this.board.width, viewport.x + viewport.width)
    const bottom = Math.min(y + this.board.height, viewport.y + viewport.height)
    return left < right && top < bottom && others.some(b =>
      b.x < right && b.x + b.width > left && b.y < bottom && b.y + b.height > top)
  }
  private delta(document: DesignDocument) {
    if (!this.plan) return null
    if (document === this.plan.document) return { x: 0, y: 0 }
    if (document === this.checkedDocument) return this.checkedOffset
    const offsets = interactionOffsets(this.plan, document)
    this.checkedDocument = document
    if (!offsets?.size) return this.checkedOffset = null
    const first = offsets.values().next().value!
    return this.checkedOffset = [...offsets.values()].every(
      (v) => Math.abs(v.x - first.x) < 1e-7 && Math.abs(v.y - first.y) < 1e-7,
    )
      ? first
      : null
  }
  readonly control: GpuMoveControl = {
    applyHistoryDocument: () => {
      // A history command supersedes any active or revoked retained preview.
      // Retire stale sprites immediately so they never cover the restored frame.
      if (this.phaseRevoked || this.active || this.handoffSnap || this.boardCommit) {
        this.clear()
        this.changed()
      }
    },
    releaseInput: (gesture) => {
      if (this.srgbBoard?.clipped || (this.phaseRevoked && this.canShowHandoff)) this.clippedInputClosed = true
      if (gesture === 'move' && this.active && !this.phaseRevoked) {
        const released = !!this.releaseCamera
        this.releaseCamera = this.srgbBoard?.camera
        const plan = this.plan, pending = this.pendingPose
        const id = plan?.ids[0], transform = id && pending?.patches[id]?.transform
        if (this.enableRetainedBoardPreparation && !released && this.srgbBoard?.snapMotion &&
            plan && id && transform && pending?.document === plan.document)
          this.releasePreparedBoard?.(plan.document, id, transform)
      }
    },
    isActive: () => this.active,
    boardCommit: (doc, pageId, camera) => {
      const commit = this.boardCommit
      return commit?.document === doc && this.plan?.pageId === pageId &&
        sameBoardViewport(commit.camera, camera)
    },
    guidesInSurface:()=>true,
    feedbackPending:()=>true,
    inputSequence:()=>this.input.sequence,
    covers: (document, ids) =>
      !!this.plan &&
      ids.length === this.plan.ids.length &&
      ids.every((id) => selectionIds(this.plan!).has(id)) &&
      !!this.delta(document),
    apply: (document, patches, _trace, guides) => {
      if (this.clippedInputClosed || !this.plan) return null
      for (const id in patches) if (Object.hasOwn(patches, id) && !selectionIds(this.plan).has(id)) return null
      if (!this.delta(document)) return null
      // The editor document is immutable during a retained move. Validate it
      // once by identity; pointer samples only need the selected transforms.
      // Do not clone/enumerate a 20,000-node document for every mouse event.
      let offset: { x: number; y: number } | undefined
      for (const id of this.plan.ids) {
        const patch = patches[id], before = projectedNode(this.plan.document, id).transform
        if (!transformPatchOnly(patch)) return null
        const after = patch?.transform || projectedNode(document, id).transform
        if (!validTranslationTransform(after, before)) return null
        const next = { x: after[4] - before[4], y: after[5] - before[5] }
        if (offset && (Math.abs(next.x - offset.x) > 1e-7 || Math.abs(next.y - offset.y) > 1e-7)) return null
        offset = next
      }
      if (!offset || this.phaseRevoked) return null
      // A visible overlap needs native painter order. Motion beyond the edge
      // of the viewport does not invalidate this composition.
      if (this.overlapsStationary(offset)) return this.rebase(document, patches, guides)
      // A complete isolated board can follow the pointer using its original
      // texels on the nearest device pixel. Keep the authored offset for the
      // release transaction, and align feedback with the presented pixels.
      // Without the opt-in release preparation, start the native fractional
      // pose on pointer movement. The covered board can follow on its pixel
      // lattice while the native renderer prepares the first exact frame.
      const presentedOffset = this.reusableOffset(offset) ? offset :
        this.enableRetainedBoardPreparation ? this.snapBoardMotion(offset) : undefined
      if (!this.clippedPoseCovered(offset) || !presentedOffset) {
        // Until the exact native frame arrives, keep the blit on the nearest
        // whole device pixel of this pose. That picture stays within half a
        // pixel of the committed pose. A pose outside the certified crop does
        // not get a blit; native owns that handoff.
        if (this.canShowHandoff && this.clippedPoseCovered(offset) && this.poseIntersectsViewport(offset)) {
          const snapped = this.deviceSnap(offset)
          this.handoffSnap = snapped && this.clippedPoseCovered(snapped) && this.poseIntersectsViewport(snapped)
            && !this.overlapsStationary(snapped) ? snapped : undefined
        } else this.handoffSnap = undefined
        return this.rebase(document, patches, guides)
      }
      const id = this.plan.ids[0],
        before = projectedNode(document, id).transform,
        after = patches[id]?.transform || before
      const wasActive = this.active
      this.offset = presentedOffset
      this.active = true
      this.tracking = true
      this.moves++
      this.input = { sequence: this.moves, at: performance.now(), guides:guides?.slice(0,2).map(g=>({...g})) }
      this.pendingPose = { document, patches: Object.fromEntries(this.plan.ids.map(id =>
        [id, { transform: [...(patches[id]?.transform || projectedNode(document, id).transform)] }])) }
      const feedback = {
        x: after[4] - before[4] + (presentedOffset.x - offset.x),
        y: after[5] - before[5] + (presentedOffset.y - offset.y),
      }
      this.feedback.submit(this.input.sequence,feedback,document)
      this.changed()
      if (!wasActive) this.props?.onReady()
      if (this.board) this.requestBoardFill()
      return feedback
    },
    end: (document) => {
      this.tracking = false
      this.input = { ...this.input, guides:undefined }
      this.feedback.clear()
      const clipped = this.srgbBoard?.clipped
      const camera = clipped?.camera ?? this.releaseCamera
      this.releaseCamera = undefined
      if (clipped) this.clippedInputClosed = true
      if (this.phaseRevoked && this.plan) {
        if (document !== this.plan.document) this.handoffCommitted = true
        else if (this.clippedInputClosed && this.canShowHandoff) {
          this.clear()
          this.changed()
          return
        }
      }
      if (!this.active || this.phaseRevoked) return
      const offset = this.delta(document)
      if (offset && (!this.clippedPoseCovered(offset) || !this.reusableOffset(offset))) {
        if (this.clippedInputClosed) {
          this.clear()
          this.changed()
        } else this.rebase(document, {})
        return
      }
      this.active = !!offset && (offset.x !== 0 || offset.y !== 0)
      if (offset) this.offset = offset
      if (this.active && camera) this.boardCommit = { document, camera }
      else if (!this.active || this.boardCommit?.document !== document) this.boardCommit = undefined
      this.lastEnd = offset ? `${offset.x},${offset.y}` : 'content-changed'
      this.changed()
    },
  }
  prepare(
    props: InteractionProps | undefined,
    pageId: string,
    source: DesignDocument,
    items: CompositeItem[],
    settled: DesignDocument | undefined,
    allowed: boolean,
    fractional=false,
    camera?: BoardViewport,
    clippedItems?: CompositeItem[],
  ) {
    if(this.fractional!==fractional){this.clear();this.fractional=fractional}
    // A second drag can start before the committed frame arrives. The old
    // clipped pose must not become the source of that new gesture.
    if (this.clippedInputClosed && props?.active && this.props?.active === false) this.clear()
    if (props?.active && this.props?.active === false) this.boardCommit = undefined
    if (this.phaseRevoked && (this.handoffCommitted || this.clippedInputClosed) &&
        props?.active === false && this.plan && source === this.plan.document && settled === source) {
      // Immediate Undo after a fractional drag restores the authored scene back
      // to the settled source (either identical reference or zero-delta clone).
      // Retire the revoked handoff snap so it never permanently covers x=0.
      const delta = this.poseDelta(props.document)
      if (props.document === source || (!!delta && Math.abs(delta.x) < 1e-7 && Math.abs(delta.y) < 1e-7))
        this.clear()
    }
    if (this.phaseRevoked) {
      // React refreshes during imperative input still refer to the old
      // authored document. Do not rebind its invalid pixel fast path.
      const sameCapture = !this.canShowHandoff || !!camera && sameBoardViewport(this.srgbBoard!.camera, camera)
      if (allowed && sameCapture && this.plan && props?.epoch === this.epoch && source === this.plan.document &&
          props?.selection.length === this.plan.ids.length && props.selection.every(id => selectionIds(this.plan!).has(id))) {
        this.props = props
        return false
      }
      this.clear()
    }
    // Pointer down temporarily replaces the viewport plan before the first
    // move. Keep the prepared pixel owner while this is still its exact view.
    const prepared = this.srgbBoard?.clipped
    if (!this.active && prepared && camera && sameBoardViewport(prepared.camera, camera) &&
        this.ready && allowed && props?.active && props.figmaBoardPreview &&
        this.epoch === props.epoch && this.plan?.pageId === pageId &&
        this.plan.document === source && props.document === source &&
        props.selection.length === 1 && props.selection[0] === this.plan.ids[0]) {
      this.props = props
      return true
    }
    const document = this.active && this.plan ? this.plan.document : props?.document
    const page = document?.pages.find((page) => page.id === pageId)
    const roots = page?.children.filter((id) => document ? projectedNode(document, id)?.visible : undefined) || []
    const selected = new Set(props?.selection)
    const all = roots.length === props?.selection.length && roots.every(id => selected.has(id))
    const allowSrgb = !!camera && props?.figmaBoardPreview === true && !document?.colorManagement
    const proof = document && props?.selection.length === 1
      ? opaqueBoardProof(document, roots, props.selection[0], allowSrgb) : undefined
    const board = proof?.box
const coveredBoard = !!board && (this.active && !!this.board || boardTilesCover(items.map(i => i.tile), board, camera))
    // A proved finite window is smaller than the full board fill and keeps the
    // exact native lattice, so prefer it whenever the caller supplies one.
    const clippedSource = board && proof?.srgb && camera && clippedItems?.length
      ? clippedBoardSource(board, camera) : undefined
    const clipped = clippedSource && tilesCoverBounds(clippedItems!.map(item => item.tile), clippedSource)
      ? { source: clippedSource, camera: camera! } : undefined
    if (clipped) items = clippedItems!
    const eligible =
      !!props &&
      allowed &&
      roots.length > 0 &&
      (all || coveredBoard || !!clipped)
    if (!eligible || this.epoch !== props?.epoch || this.plan?.pageId !== pageId) {
      this.clear()
      this.epoch = props?.epoch ?? -1
    }
    if (!eligible || !props) return false
    this.props = props
    if (this.active && this.srgbBoard && camera) {
      const supplied = this.srgbBoard.clipped?.camera ?? (this.srgbBoard.snapMotion ? this.srgbBoard.camera : undefined)
      this.srgbBoard.viewport = boardViewportBounds(camera)
      if (this.pendingPose && (this.overlapsStationary(this.offset) || !this.clippedPoseCovered(this.offset) ||
        supplied && !sameBoardViewport(supplied, camera))) {
        const { document, patches } = this.pendingPose
        if (this.clippedInputClosed) this.clear()
        else this.rebase(document, patches)
        return false
      }
    }
    if (this.plan && this.active) {
      if (!this.delta(props.document)) {
        this.clear()
        return false
      }
      if (props.active || props.document === this.plan.document) {
        if (!this.srgbBoard?.clipped && source === this.plan.document && items.length)
          this.setResidents(items)
        return true
      }
      if (settled !== props.document) return true
    }
    if (settled === source && items.length) {
      this.boardCommit = undefined
      if (this.clippedInputClosed) {
        this.clippedInputClosed = false
        this.pendingPose = undefined
      }
      this.plan = { document: source, pageId, ids: [...props.selection], layers: [] }
      this.checkedDocument = undefined
      this.board = all ? undefined : board
      this.srgbBoard = this.board && proof?.srgb && camera
        ? { others: proof.others, viewport: boardViewportBounds(camera), camera, shown: { x: 0, y: 0 }, clipped } : undefined
      this.setResidents(items)
      const offset = this.delta(props.document) || { x: 0, y: 0 }
      this.offset = { x: 0, y: 0 }
      if (!this.reusableOffset(offset)) { this.rebase(props.document, {}); return false }
      this.offset = offset
      this.active = props.active && (this.offset.x !== 0 || this.offset.y !== 0)
    }
    return !!this.plan && this.plan.document === source && this.residents.length > 0
  }
  bind() {
    if (this.props) this.props.control.current = this.control
  }
  /** Keep the interim whole-device-pixel blit following imperative pointer
   * patches while the native renderer is still compiling its first pose. */
  updateHandoffPose(
    document: DesignDocument,
    patches: Parameters<GpuMoveControl['apply']>[1],
    guides?: InteractionInput['guides'],
    notify = true,
  ) {
    if (!this.phaseRevoked || this.clippedInputClosed || !this.canShowHandoff || !this.plan) return false
    for (const id in patches) if (Object.hasOwn(patches, id) && !selectionIds(this.plan).has(id)) return false
    if (!this.delta(document)) return false
    let offset: { x: number; y: number } | undefined
    for (const id of this.plan.ids) {
      const patch = patches[id], before = projectedNode(this.plan.document, id).transform
      if (!transformPatchOnly(patch)) return false
      const after = patch?.transform || projectedNode(document, id).transform
      if (!validTranslationTransform(after, before)) return false
      const next = { x: after[4] - before[4], y: after[5] - before[5] }
      if (offset && (Math.abs(next.x - offset.x) > 1e-7 || Math.abs(next.y - offset.y) > 1e-7)) return false
      offset = next
    }
    if (!offset) return false
    let snapped: { x: number; y: number } | undefined
    if (this.clippedPoseCovered(offset) && this.poseIntersectsViewport(offset) && !this.overlapsStationary(offset)) {
      const candidate = this.deviceSnap(offset)
      if (candidate && this.clippedPoseCovered(candidate) && this.poseIntersectsViewport(candidate) && !this.overlapsStationary(candidate))
        snapped = candidate
    }
    this.handoffSnap = snapped
    this.moves++
    this.input = { sequence: this.moves, at: performance.now(), guides: guides?.slice(0, 2).map(g => ({ ...g })) }
    if (snapped) {
      const base = this.delta(document)!
      this.pendingPose = { document, patches: Object.fromEntries(this.plan.ids.map(id =>
        [id, { transform: [...(patches[id]?.transform || projectedNode(document, id).transform)] }])) }
      this.feedback.submit(this.input.sequence, { x: snapped.x - base.x, y: snapped.y - base.y }, document)
    }
    if (notify) this.changed()
    return !!snapped
  }
  acceptPresentedInput(sequence:number,at:number,ownerMatches:boolean,slots:readonly number[]){
    const document=this.pendingPose?.document
    if((!this.active && !(this.phaseRevoked && this.handoffSnap))||!ownerMatches||!document||!this.props)return
    const slotSet = slots.length > 8 ? new Set(slots) : undefined
    if(this.residents.some(tile=>!tile.gpuTile||!(slotSet ? slotSet.has(tile.gpuTile) : slots.includes(tile.gpuTile))))return
    const offset=this.feedback.present(sequence,document)
    if (offset && this.srgbBoard && !this.phaseRevoked) {
      const base = this.delta(document)
      if (base) this.srgbBoard.shown = { x: base.x + offset.x, y: base.y + offset.y }
    }
    if(offset)this.props.onPosePresented?.({sequence,offset,document,epoch:this.props.epoch,
      control:this.phaseRevoked?(this.props.control.current??this.control):this.control,
      latencyMs:Math.max(0,performance.now()-at)})
  }
  items(view: CanvasCamera, live?: DesignDocument): CompositeItem[] | null {
    const snap = this.shownOffset(live)
    if (!this.active && !snap) return null
    const shift = snap ?? this.offset
    if (this.board) {
      const b = this.board, left = b.x * view.zoom + view.x, top = b.y * view.zoom + view.y
      const width = b.width * view.zoom, height = b.height * view.zoom
      const items: CompositeItem[] = []
      for (const tile of this.residents) {
        const s = view.zoom / tile.zoom
        const placement = { left: (tile.x - (tile.phaseX || 0)) * s + view.x,
          top: (tile.y - (tile.phaseY || 0)) * s + view.y, width: tile.width * s, height: tile.height * s }
        const x0 = placement.left, y0 = placement.top, x1 = x0 + placement.width, y1 = y0 + placement.height
        // Remove the board's old rectangle from the stationary page. The
        // uniform page background underneath fills the vacancy immediately.
        for (const clip of [
          { left: x0, top: y0, width: x1 - x0, height: Math.min(y1, top) - y0 },
          { left: x0, top: Math.max(y0, top + height), width: x1 - x0, height: y1 - Math.max(y0, top + height) },
          { left: x0, top: Math.max(y0, top), width: Math.min(x1, left) - x0, height: Math.min(y1, top + height) - Math.max(y0, top) },
          { left: Math.max(x0, left + width), top: Math.max(y0, top), width: x1 - Math.max(x0, left + width), height: Math.min(y1, top + height) - Math.max(y0, top) },
        ]) if (clip.width > 0 && clip.height > 0) items.push({ tile, active: true, layer: 0, placement, clip, gutter: tile.gutter ?? 1 })
        const dx = shift.x * view.zoom, dy = shift.y * view.zoom
        items.push({ tile, active: true, layer: 4, gutter: tile.gutter ?? 1,
          placement: { ...placement, left: placement.left + dx, top: placement.top + dy },
          clip: { left: left + dx, top: top + dy, width, height } })
      }
      return items
    }
    return this.residents.map((tile) => {
      const scale = view.zoom / tile.zoom
      return {
        tile,
        active: true,
        layer: 0,
        gutter: tile.gutter ?? 1,
        placement: {
          left: (tile.x - (tile.phaseX || 0)) * scale + view.x + shift.x * view.zoom,
          top: (tile.y - (tile.phaseY || 0)) * scale + view.y + shift.y * view.zoom,
          width: tile.width * scale,
          height: tile.height * scale,
        },
      }
    })
  }
  overlay(overlay:CanvasOverlay):CanvasOverlay|undefined {
    const shift = this.shownOffset() ?? (this.active ? this.offset : undefined)
    if(!shift||!this.plan||!overlay.transforms)return overlay.transforms ? { ...overlay, transforms: undefined } : overlay
    const base=interactionPatchedOffsets(this.plan,this.plan.document,Object.fromEntries(Object.entries(overlay.transforms).map(([id,transform])=>[id,{transform}])))
    if(!base)return undefined
    return { ...translateOverlay(overlay,new Map([...base].map(([id,p])=>[id,{x:shift.x-p.x,y:shift.y-p.y}]))), transforms: undefined }
  }
  get tiles() {
    return this.residents
  }
  get ready() {
    return this.residents.length > 0
  }
  get presentedInput() {
    return this.input
  }
  clear() {
    this.feedback.clear()
    if (this.props?.control.current === this.control) this.props.control.current = null
    this.plan = undefined
    this.checkedDocument = undefined
    this.checkedOffset = null
    this.props = undefined
    this.residents = []
    this.board = undefined
    this.srgbBoard = undefined
    this.tracking = false
    this.boardFillSequence = 0
    this.coveredMisses = 0
    this.active = false
    this.phaseRevoked = false
    this.clippedInputClosed = false
    this.handoffCommitted = false
    this.releaseCamera = undefined
    this.boardCommit = undefined
    this.pendingPose = undefined
    this.offset = { x: 0, y: 0 }
    this.handoffSnap = undefined
  }
  /** Latest covered pose while native is still painting the fractional frame.
   * Callers pass the live preview document so the blit follows the pointer.
   * Omitted, the last admitted snap remains. */
  private shownOffset(live?: DesignDocument) {
    if (!this.phaseRevoked || !this.canShowHandoff) return
    const liveDelta = live ? this.poseDelta(live) : undefined
    if (live && liveDelta && (this.clippedInputClosed || this.handoffCommitted) &&
        this.props?.active === false && Math.abs(liveDelta.x) < 1e-7 && Math.abs(liveDelta.y) < 1e-7)
      return
    const candidate = liveDelta && (live !== this.plan?.document || liveDelta.x !== 0 || liveDelta.y !== 0)
      ? liveDelta : this.handoffSnap
    if (!candidate || !this.clippedPoseCovered(candidate) || !this.poseIntersectsViewport(candidate)
      || this.overlapsStationary(candidate)) return
    const snapped = this.deviceSnap(candidate)
    if (!snapped || !this.clippedPoseCovered(snapped) || !this.poseIntersectsViewport(snapped)
      || this.overlapsStationary(snapped)) return
    this.handoffSnap = snapped
    return snapped
  }
  private poseDelta(document: DesignDocument) {
    const id = this.plan?.ids[0]
    const before = id && this.plan ? projectedNode(this.plan.document, id)?.transform : undefined
    const after = id ? projectedNode(document, id)?.transform : undefined
    if (!before || !after || !validTranslationTransform(after, before)) return
    return { x: after[4] - before[4], y: after[5] - before[5] }
  }
  /** Nearest whole device pixel of a covered clipped pose. The committed
   * transform stays exact; this is only the interim blit. */
  private deviceSnap(offset: { x: number; y: number }) {
    const zoom = this.residents[0]?.zoom
    if (!(zoom > 0) || this.residents.some(tile => tile.zoom !== zoom)) return
    const rx = Math.round(offset.x * zoom), ry = Math.round(offset.y * zoom)
    if (!Number.isSafeInteger(rx) || !Number.isSafeInteger(ry)) return
    const snapped = { x: rx / zoom, y: ry / zoom }
    if (Math.abs(snapped.x * zoom - rx) > 1e-6 || Math.abs(snapped.y * zoom - ry) > 1e-6) return
    return snapped
  }
}

/** Page pixels are an exact isolated board source only when the board is an
 * opaque clipped rectangle and other roots cannot paint into its old bounds.
 * Transparent/overlapping/effect-dependent selections use the layer renderer. */
export function isolatedOpaqueBoard(document: DesignDocument, roots: string[], id: string): Bounds | undefined {
  return opaqueBoardProof(document, roots, id, false)?.box
}

export function isolatedSrgbBoard(document: DesignDocument, pageId: string, id: string) {
  if (document.colorManagement) return
  const roots = document.pages.find(page => page.id === pageId)?.children.filter(key => projectedNode(document, key)?.visible)
  if (!roots) return
  const proof = opaqueBoardProof(document, roots, id, true)
  return proof?.srgb ? proof.box : undefined
}

function hasVisibleBoardStroke(n: DesignNode): boolean {
  if (n.strokeWeights?.some(w => !(w <= 0))) return true
  return n.strokes.some(s =>
    s.visible && (
      !(s.width <= 0) ||
      (s.sideWeights?.some(w => !(w <= 0)) ?? false)
    ),
  )
}

function opaqueBoardProof(document: DesignDocument, roots: string[], id: string, allowSrgb: boolean) {
  if (!roots.includes(id)) return
  const boxes = roots.map(key => {
    const n = projectedNode(document, key), m = n.transform
    if (n.kind !== 'frame' || !n.clip || n.blend !== 'normal' || n.mask || n.spatial ||
      m[0] !== 1 || m[1] !== 0 || m[2] !== 0 || m[3] !== 1 ||
      !Number.isFinite(m[4]) || !Number.isFinite(m[5]) || !Number.isFinite(n.width) || !Number.isFinite(n.height) ||
      n.effects.some(e => e.visible) || hasVisibleBoardStroke(n)) return undefined
    return { x: m[4], y: m[5], width: n.width, height: n.height }
  })
  if (boxes.some(box => !box)) return
  const n = projectedNode(document, id), box = boxes[roots.indexOf(id)]
  if (!box || n.opacity !== 1 || n.radii.some(r => r !== 0) ||
    (n.cornerRadius !== undefined && n.cornerRadius !== 0) ||
    (n.smoothing !== undefined && n.smoothing !== 0)) return
  const solids = n.fills.filter(p => p.kind === 'solid').filter(p => p.visible && p.opacity === 1 && p.blend === 'normal')
  const hex = solids.some(p => /^#[\da-f]{6}$/i.test(p.color))
  const srgb = !hex && allowSrgb && solids.some(p => {
    if (!p.color.startsWith('color(srgb ') || !validColor(p.color)) return false
    const alpha = p.color.slice(6, -1).split('/')[1]
    return alpha === undefined || Number(alpha) === 1
  })
  if (!hex && !srgb) return
  const others = boxes.filter((other): other is Bounds => !!other && other !== box)
  if (others.some(other => other.x < box.x + box.width &&
    other.x + other.width > box.x && other.y < box.y + box.height && other.y + other.height > box.y)) return
  return { box, srgb, others }
}
