import type { DesignDocument, Paint, Stroke } from './model'
import { pruneDevMeasures } from './dev-measures'
import { projectedIds, projectedNode } from './immutable-document'
import { documentTransitionNodeIds, inspectNodeRows } from './document-patch'

function degradePatternPaint(paint: unknown, removed: ReadonlySet<string>): boolean {
  if (!paint || typeof paint !== 'object') return false
  const p = paint as Paint
  if (p.kind !== 'pattern' || typeof p.sourceNodeId !== 'string' || !removed.has(p.sourceNodeId)) return false
  // A pattern fill cannot survive its source layer: renderers treat it as
  // transparent, while FIG/Sketch exports cannot preserve it at all. Keep the
  // layer valid and exportable by materialising the paint's fallback solid.
  p.kind = 'solid'
  delete p.sourceNodeId
  delete p.tile
  delete p.transform
  delete p.adjust
  delete p.image
  delete p.mesh
  delete p.video
  delete p.videoSettings
  delete p.spreadMethod
  return true
}

function cleanPaints(value: unknown, removed: ReadonlySet<string>) {
  if (!Array.isArray(value)) return
  for (const paint of value) degradePatternPaint(paint, removed)
}

function cleanStrokes(value: unknown, removed: ReadonlySet<string>) {
  if (!Array.isArray(value)) return
  for (const stroke of value) {
    if (stroke && typeof stroke === 'object') degradePatternPaint((stroke as Stroke).paint, removed)
  }
}

function cleanKeyframe(keyframe: unknown, removed: ReadonlySet<string>) {
  if (!keyframe || typeof keyframe !== 'object') return
  const value = (keyframe as { value?: unknown }).value
  if (value && typeof value === 'object') {
    const pose = value as { fills?: unknown; strokes?: unknown }
    cleanPaints(pose.fills, removed)
    cleanStrokes(pose.strokes, removed)
  }
}

function cleanAnimationClip(clip: unknown, removed: ReadonlySet<string>) {
  if (!clip || typeof clip !== 'object') return
  const tracks = (clip as { tracks?: unknown }).tracks
  if (!Array.isArray(tracks)) return
  for (const track of tracks) {
    if (!track || typeof track !== 'object') continue
    const t = track as { keyframes?: unknown; authoredKeyframes?: unknown; properties?: unknown }
    if (Array.isArray(t.keyframes)) for (const keyframe of t.keyframes) cleanKeyframe(keyframe, removed)
    if (Array.isArray(t.authoredKeyframes)) for (const keyframe of t.authoredKeyframes) cleanKeyframe(keyframe, removed)
    if (t.properties && typeof t.properties === 'object') {
      for (const [channel, entries] of Object.entries(t.properties as Record<string, unknown>)) {
        if ((channel !== 'fills' && channel !== 'strokes') || !Array.isArray(entries)) continue
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object' || !('value' in entry)) continue
          const value = (entry as { value?: unknown }).value
          if (channel === 'fills') cleanPaints(value, removed)
          else cleanStrokes(value, removed)
        }
      }
    }
  }
}

export function cleanupDeletedPatternSources(doc: DesignDocument, removed: ReadonlySet<string>) {
  if (!removed.size) return
  inspectNodeRows(doc, (row, id) => {
    if (!row.instance && !row.fills?.some(p => p?.kind === 'pattern') &&
        !row.strokes?.some(s => s?.paint?.kind === 'pattern')) return
    const node = doc.nodes[id]
    cleanPaints(node.fills, removed)
    cleanStrokes(node.strokes, removed)
    const overrides = node.instance?.overrides
    if (!overrides) return
    for (const fields of Object.values(overrides)) {
      if (!fields || typeof fields !== 'object') continue
      const f = fields as { fills?: unknown; strokes?: unknown }
      cleanPaints(f.fills, removed)
      cleanStrokes(f.strokes, removed)
    }
  })
  for (const style of Object.values(doc.designSystem?.styles ?? {})) {
    if (style.kind !== 'paint') continue
    cleanPaints(style.value, removed)
    cleanStrokes(style.strokes, removed)
  }
  if (doc.animations) for (const clip of doc.animations) cleanAnimationClip(clip, removed)
}

export function cleanupDeletedDocumentReferences(
  before: DesignDocument,
  authored: DesignDocument,
  draft: DesignDocument,
) {
  pruneDevMeasures(draft)
  const removed = new Set<string>()
  const candidates = documentTransitionNodeIds(before, authored) ?? projectedIds(before)
  for (const id of candidates) if (projectedNode(before, id) && !projectedNode(authored, id)) removed.add(id)
  if (!removed.size) return
  cleanupDeletedPatternSources(draft, removed)
  cleanupDeletedNodeMetadata(draft, removed)
}

export function cleanupDeletedNodeMetadata(doc: DesignDocument, removed: ReadonlySet<string>) {
  if (!removed.size) return
  const containers = doc.designSystem?.sketchContainers
  if (!containers) return
  for (const key of ['nodeMetadata', 'textSourceLayouts', 'prototypeExtendedKeys'] as const) {
    const entries = containers[key]
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue
    for (const id of removed) if (Object.hasOwn(entries, id)) delete (entries as Record<string, unknown>)[id]
  }
}
