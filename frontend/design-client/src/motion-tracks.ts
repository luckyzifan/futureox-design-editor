import type { AnimationClip, Easing } from './animation'
import { cloneValue } from './draft'
import type { DesignDocument, DesignNode } from './model'
import type { MotionAudioAsset, MotionAudioTrack } from './motion-audio'

export const MOTION_TRACKS_SCHEMA = 40
export type TrimKeyframe = { timeMs: number; value: number; easing: Easing }
export type PathTrimTrack = { nodeId: string; start?: TrimKeyframe[]; end?: TrimKeyframe[] }
export type TextMotionEffect = {
  property: 'opacity' | 'x' | 'y'
  unit: 'character' | 'word' | 'line' | 'paragraph'
  amount: number
  durationMs: number
  staggerMs: number
  reverse: boolean
  exit: boolean
  easing: Easing
}
export type TextMotionStyle = { name: string; effects: TextMotionEffect[] }
export type TextMotionTrack = { nodeId: string; effects: TextMotionEffect[] }
export type MotionTracks = {
  pathTrims?: PathTrimTrack[]
  textAnimations?: TextMotionTrack[]
  audioAssets?: Record<string, MotionAudioAsset>
  audio?: MotionAudioTrack[]
}

export function setTextAnimation(doc: DesignDocument, clip: AnimationClip, nodeId: string, effects: TextMotionEffect[]) {
  if (doc.nodes[nodeId]?.kind !== 'text') throw new Error('Text animation requires a text layer')
  const motion = clip.motion ??= {}
  const tracks = motion.textAnimations ??= []
  const index = tracks.findIndex(track => track.nodeId === nodeId)
  if (!effects.length) {
    if (index >= 0) tracks.splice(index, 1)
  } else {
    if (effects.length > 8) throw new Error('A text animation can contain up to eight effects')
    const track = { nodeId, effects: cloneValue(effects) }
    if (index >= 0) tracks[index] = track
    else tracks.push(track)
  }
  if (doc.schemaVersion < MOTION_TRACKS_SCHEMA) doc.schemaVersion = MOTION_TRACKS_SCHEMA
}

export function supportsPathTrim(node: DesignNode | undefined) {
  if (!node || node.booleanOperation || node.vectorBrush || node.dynamicStroke || node.pathOffset) return false
  if (node.kind !== 'line' && (node.kind !== 'vector' || (!node.network?.edges.length && !node.vectorGeometry))) return false
  const strokes = node.strokes.filter(stroke => stroke.visible && stroke.width > 0)
  return strokes.length > 0 && strokes.every(stroke => stroke.align === 'center')
}

export function supportsDrawOn(node: DesignNode | undefined) {
  if (!node || !supportsPathTrim(node)) return false
  if (node.kind === 'line') return true
  if (node.vectorGeometry) {
    const commands = node.vectorGeometry.stroke ?? node.vectorGeometry.fill
    return commands.length > 1 && !commands.includes('close') &&
      commands.filter(command => typeof command === 'object' && 'move' in command).length === 1
  }
  const network = node.network!
  const neighbors = new Map<string, string[]>()
  for (const edge of network.edges) {
    for (const [from, to] of [[edge.from, edge.to], [edge.to, edge.from]]) {
      const incident = neighbors.get(from) ?? []
      incident.push(to)
      neighbors.set(from, incident)
    }
  }
  const endpoints = [...neighbors].filter(([, incident]) => incident.length === 1)
  if (endpoints.length !== 2 || [...neighbors.values()].some(incident => incident.length > 2)) return false
  const seen = new Set<string>()
  let next: string | undefined = endpoints[0][0]
  while (next && !seen.has(next)) {
    seen.add(next)
    next = neighbors.get(next)?.find(id => !seen.has(id))
  }
  return seen.size === neighbors.size
}

function trimTrack(doc: DesignDocument, clip: AnimationClip, nodeId: string) {
  if (!supportsPathTrim(doc.nodes[nodeId])) throw new Error('Path trim requires a vector path with a centered stroke')
  const motion = clip.motion ??= {}
  const tracks = motion.pathTrims ??= []
  let track = tracks.find(candidate => candidate.nodeId === nodeId)
  if (!track) {
    track = { nodeId }
    tracks.push(track)
  }
  if (doc.schemaVersion < MOTION_TRACKS_SCHEMA) doc.schemaVersion = MOTION_TRACKS_SCHEMA
  return track
}

export function recordPathTrim(doc: DesignDocument, clip: AnimationClip, nodeId: string,
  bound: 'start' | 'end', value: number, timeMs: number, easing: Easing) {
  if (!Number.isFinite(value) || value < 0 || value > 1 || !Number.isFinite(timeMs) || timeMs < 0 || timeMs > clip.durationMs)
    throw new Error('Invalid path trim keyframe')
  const track = trimTrack(doc, clip, nodeId)
  const keys = track[bound] ??= []
  if (!keys.length && timeMs > 0) keys.push({ timeMs: 0, value: bound === 'start' ? 0 : 1, easing: cloneValue(easing) })
  const index = keys.findIndex(key => key.timeMs === timeMs)
  const key = { timeMs, value, easing: cloneValue(easing) }
  if (index < 0) keys.push(key)
  else keys[index] = key
  keys.sort((a, b) => a.timeMs - b.timeMs)
}

export function drawOnPath(doc: DesignDocument, clip: AnimationClip, nodeId: string, easing: Easing) {
  if (!supportsDrawOn(doc.nodes[nodeId])) throw new Error('Draw on requires a single open path')
  const track = trimTrack(doc, clip, nodeId)
  delete track.start
  track.end = [
    { timeMs: 0, value: 0, easing: cloneValue(easing) },
    { timeMs: clip.durationMs, value: 1, easing: { kind: 'linear' } },
  ]
}
