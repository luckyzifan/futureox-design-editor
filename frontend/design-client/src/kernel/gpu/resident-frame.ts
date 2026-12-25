import { terminalQualityMessage } from './terminal-quality'
import type { CanvasOverlay } from './canvas-overlay'
import type { ResidentFrame } from './resident-presenter'
import type { Bounds } from '../../model'

type WireMeasurement = NonNullable<CanvasOverlay['measurements']>[number]

/** Dash cannot be reconstructed after this copy. Without it the drawer emits a solid segment plus end ticks. */
function wireMeasurement(measurement: WireMeasurement): WireMeasurement {
  const line: WireMeasurement = {
    from: { x: measurement.from.x, y: measurement.from.y },
    to: { x: measurement.to.x, y: measurement.to.y },
  }
  if (measurement.axis) line.axis = measurement.axis
  if (measurement.dash) line.dash = true
  return line
}

/** 8-bit sRGB clear. Alpha must be exactly 1: a fractional page still composites
 * over the workspace backdrop and is not a stored unorm page plate. */
export function opaqueByteClear(color: readonly number[] | undefined): [number, number, number, number] | undefined {
  if (!color || color.length !== 4 || color[3] !== 1 || color.some(value => !Number.isFinite(value) || value < 0 || value > 1)) return
  return [color[0], color[1], color[2], 1]
}

const boundsMessage = ({ x, y, width, height }: Bounds) => ({ x, y, width, height })

/** Explicit wire projection: painted tiles also carry their document and
 * diagnostics at runtime. A TypeScript type does not remove those fields. */
export function residentFrameMessage(frame: ResidentFrame): ResidentFrame {
  const pageBackground = opaqueByteClear(frame.pageBackground)
  return {
    diagnosticSequence: Number.isSafeInteger(frame.diagnosticSequence) && frame.diagnosticSequence! > 0 ? frame.diagnosticSequence : undefined,
    presentationId: frame.presentationId,
    overlayPoseSlot:frame.overlayPoseSlot,
    terminalQuality: terminalQualityMessage(frame.terminalQuality),
    overlay: frame.overlay ? { pixelGrid: frame.overlay.pixelGrid, selection: frame.overlay.selection ? {
      ...(frame.overlay.selection.uiMode === 'sketch' ? { uiMode: 'sketch' } : {}),
      ...(frame.overlay.selection.chrome ? { chrome: frame.overlay.selection.chrome } : {}),
      ...(frame.overlay.selection.accent ? { accent: frame.overlay.selection.accent } : {}),
      ...(frame.overlay.selection.graphic ? { graphic: true } : {}),
      ...(frame.overlay.selection.members?.length ? {
        members: frame.overlay.selection.members.map(member => ({
          corners: member.corners.map(p => ({ x: p.x, y: p.y })),
          ...(member.reference ? { reference: true } : {}),
        })),
      } : {}),
      handles: frame.overlay.selection.handles, owners:frame.overlay.selection.owners?.slice(), corners: frame.overlay.selection.corners.map(p => ({ x: p.x, y: p.y })) } : undefined,
      labels:frame.overlay.labels?.map(label=>({anchor:{x:label.anchor.x,y:label.anchor.y},offset:{x:label.offset.x,y:label.offset.y},
        text:label.text,size:label.size,color:label.color,basis:label.basis?.slice() as typeof label.basis,centered:label.centered,halo:label.halo,...(label.frame==='pill'||label.frame==='accent'||label.frame==='measure'?{frame:label.frame}:{}),...(label.accent?{accent:label.accent}:{}),...(label.chip?{chip:label.chip}:{}),...(label.bold?{bold:true as const}:{}),owners:label.owners?.slice()})),
      measurements:frame.overlay.measurements?.map(wireMeasurement),
      ...(frame.overlay.measureColor ? { measureColor: frame.overlay.measureColor } : {}),
      ...(frame.overlay.crispMeasurements ? { crispMeasurements: true } : {}),
      transforms:frame.overlay.transforms?Object.fromEntries(Object.entries(frame.overlay.transforms).map(([id,m])=>[id,[...m]])):undefined,
    } : undefined,
    view: { x: frame.view.x, y: frame.view.y, zoom: frame.view.zoom },
    width: frame.width,
    height: frame.height,
    dpr: frame.dpr,
    interaction: frame.interaction,
    panGesture: frame.panGesture===true || undefined,
    ...(frame.zoomSample===true && import.meta.env?.VITE_DESIGN_GPU_ZOOM !== '0' ? {zoomSample:true as const} : {}),
    gestureGuides: frame.gestureGuides,
    allowEmpty: frame.allowEmpty,
    allowBackground: frame.allowBackground,
    ...(frame.zoomUnderlay ? { zoomUnderlay: true } : {}),
    cameraPreview: frame.cameraPreview ? { anchor: frame.cameraPreview.anchor } : undefined,
    backgroundTranslation: frame.backgroundTranslation ? { x: frame.backgroundTranslation.x, y: frame.backgroundTranslation.y } : undefined,
    backgroundBoard: frame.backgroundBoard ? {
      moving: boundsMessage(frame.backgroundBoard.moving),
      stationary: frame.backgroundBoard.stationary.map(boundsMessage),
    } : undefined,
    linearBlend: frame.linearBlend,
    backgroundLinear: frame.backgroundLinear ? [...frame.backgroundLinear] : undefined,
    ...(pageBackground ? { pageBackground } : {}),
    input: frame.input ? { sequence: frame.input.sequence, at: frame.input.at,owner:frame.input.owner,
      guides:frame.input.guides?.slice(0,2).map(g=>({axis:g.axis,position:g.position,start:g.start,end:g.end})) } : undefined,
    items: frame.items.map((item) => ({
      active: item.active,
      layer: item.layer,
      gutter: item.gutter,
      blend: item.blend,
      placement: item.placement
        ? {
            left: item.placement.left,
            top: item.placement.top,
            width: item.placement.width,
            height: item.placement.height,
          }
        : undefined,
      clip: item.clip
        ? {
            left: item.clip.left,
            top: item.clip.top,
            width: item.clip.width,
            height: item.clip.height,
          }
        : undefined,
      tile: {
        key: item.tile.key,
        serial: item.tile.serial,
        gpuTile: item.tile.gpuTile,
        x: item.tile.x,
        y: item.tile.y,
        width: item.tile.width,
        height: item.tile.height,
        zoom: item.tile.zoom,
        phaseX: item.tile.phaseX,
        phaseY: item.tile.phaseY,
      },
    })),
  }
}

export function residentFrameSignature(frame: ResidentFrame) {
  // Only relative priority affects compositeDrawPlan. A whole cohort changing
  // from "base" to "detail" must not enqueue identical pixels again.
  const active=frame.items.filter(item=>item.active)
  const ranks=import.meta.env.VITE_DESIGN_CANONICAL_COMPOSITE_ORDER==='1'&&active.every(item=>Number.isFinite(item.layer))
    ?new Map([...new Set(active.map(item=>item.layer))].sort((a,b)=>a-b).map((layer,i)=>[layer,i])):undefined
  return JSON.stringify([
    frame.presentationId,
    terminalQualityMessage(frame.terminalQuality),
    frame.overlay,
    frame.overlayPoseSlot,
    frame.view,
    frame.width,
    frame.height,
    frame.dpr,
    frame.interaction,
    frame.panGesture,
    ...(frame.zoomSample ? [true] : []),
    frame.gestureGuides,
    // Same snapped pixels can acknowledge a new modifier/guide decision.
    // Live captures expose only their sampled input here, so unfinished
    // pointer requests still cannot flood the queue with old pictures.
    frame.input?.owner,
    frame.input?.sequence,
    frame.input?.guides,
    frame.allowEmpty,
    frame.allowBackground,
    frame.zoomUnderlay === true,
    frame.cameraPreview,
    frame.backgroundTranslation,
    frame.backgroundBoard,
    frame.linearBlend,
    frame.backgroundLinear,
    opaqueByteClear(frame.pageBackground),
    active
      .map(({ tile, layer, placement, clip, gutter, blend }) => [
        tile.gpuTile,
        tile.x,
        tile.y,
        tile.width,
        tile.height,
        tile.zoom,
        tile.phaseX,
        tile.phaseY,
        ranks?.get(layer)??layer,
        placement,
        clip,
        gutter,
        blend,
      ]),
  ])
}

function sameJsonField(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  return JSON.stringify(a) === JSON.stringify(b)
}

function sameNumberTuple4(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Fast-fail structural equality equivalent to `residentFrameSignature(a) === residentFrameSignature(b)`.
 * Short-circuits in ~5ns with 0 allocations on the 99% camera/drag hot path where
 * view coordinates or input sequence changed. */
export function sameResidentFrame(a: ResidentFrame | undefined, b: ResidentFrame): boolean {
  if (!a) return false
  if (a === b) return true
  if (
    a.view.x !== b.view.x ||
    a.view.y !== b.view.y ||
    a.view.zoom !== b.view.zoom ||
    a.width !== b.width ||
    a.height !== b.height ||
    a.dpr !== b.dpr ||
    a.presentationId !== b.presentationId ||
    a.overlayPoseSlot !== b.overlayPoseSlot ||
    a.interaction !== b.interaction ||
    a.panGesture !== b.panGesture ||
    Boolean(a.zoomSample) !== Boolean(b.zoomSample) ||
    a.gestureGuides !== b.gestureGuides ||
    a.input?.owner !== b.input?.owner ||
    a.input?.sequence !== b.input?.sequence ||
    a.allowEmpty !== b.allowEmpty ||
    a.allowBackground !== b.allowBackground ||
    (a.zoomUnderlay === true) !== (b.zoomUnderlay === true) ||
    a.cameraPreview !== b.cameraPreview ||
    a.linearBlend !== b.linearBlend
  ) return false
  if (a.backgroundTranslation !== b.backgroundTranslation) {
    if (!a.backgroundTranslation || !b.backgroundTranslation ||
      a.backgroundTranslation.x !== b.backgroundTranslation.x ||
      a.backgroundTranslation.y !== b.backgroundTranslation.y) return false
  }
  if (!sameNumberTuple4(a.backgroundLinear, b.backgroundLinear)) return false
  const qa = terminalQualityMessage(a.terminalQuality), qb = terminalQualityMessage(b.terminalQuality)
  if (qa?.qualitySequence !== qb?.qualitySequence ||
      qa?.qualityRevision !== qb?.qualityRevision ||
      qa?.pageToken !== qb?.pageToken ||
      qa?.documentRevision !== qb?.documentRevision ||
      qa?.generation !== qb?.generation ||
      qa?.fillGeneration !== qb?.fillGeneration) return false
  if (!sameNumberTuple4(opaqueByteClear(a.pageBackground), opaqueByteClear(b.pageBackground))) return false
  if (!sameJsonField(a.input?.guides, b.input?.guides)) return false
  if (!sameJsonField(a.overlay, b.overlay)) return false
  if (!sameJsonField(a.backgroundBoard, b.backgroundBoard)) return false
  const canonical = import.meta.env.VITE_DESIGN_CANONICAL_COMPOSITE_ORDER === '1'
  if (canonical) return residentFrameSignature(a) === residentFrameSignature(b)
  // Compare active items in order with 0 intermediate array allocations.
  let ia = 0, ib = 0
  const itemsA = a.items, itemsB = b.items
  while (true) {
    while (ia < itemsA.length && !itemsA[ia].active) ia++
    while (ib < itemsB.length && !itemsB[ib].active) ib++
    if (ia >= itemsA.length || ib >= itemsB.length) return ia >= itemsA.length && ib >= itemsB.length
    const x = itemsA[ia++], y = itemsB[ib++]
    if (
      x.tile.gpuTile !== y.tile.gpuTile ||
      x.tile.x !== y.tile.x ||
      x.tile.y !== y.tile.y ||
      x.tile.width !== y.tile.width ||
      x.tile.height !== y.tile.height ||
      x.tile.zoom !== y.tile.zoom ||
      x.tile.phaseX !== y.tile.phaseX ||
      x.tile.phaseY !== y.tile.phaseY ||
      x.layer !== y.layer ||
      x.gutter !== y.gutter ||
      x.blend !== y.blend ||
      !sameJsonField(x.placement, y.placement) ||
      !sameJsonField(x.clip, y.clip)
    ) return false
  }
}
