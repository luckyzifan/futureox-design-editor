import { isDeepFrozenData } from '../render-dependency'
import { peekSceneIndex, sceneIndex, selectionHas } from './scene-index'
import type { GpuNode, GpuScene } from './types'

type ValueSnapshot = { kind: 'primitive'; value: unknown } |
  { kind: 'record'; keys: string[]; values: unknown[] }
function captureValue(value: unknown): ValueSnapshot | undefined {
  if (value === null || typeof value !== 'object') return { kind: 'primitive', value }
  if (Array.isArray(value)) return
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null || 'toJSON' in value) return
  const keys = Object.keys(value), values: unknown[] = []
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (!desc || !('value' in desc)) return
    if (desc.value !== null && typeof desc.value === 'object') return
    values.push(desc.value)
  }
  return { kind: 'record', keys, values }
}
function sameValue(snapshot: ValueSnapshot, value: unknown): boolean {
  if (snapshot.kind === 'primitive') return Object.is(snapshot.value, value)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null || 'toJSON' in value) return false
  let index = 0
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue
    if (index >= snapshot.keys.length || snapshot.keys[index] !== key) return false
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (!desc || !('value' in desc) || !Object.is(desc.value, snapshot.values[index])) return false
    index++
  }
  return index === snapshot.keys.length
}
type ListSnapshot = { kind: 'primitive'; value: unknown } |
  { kind: 'frozen'; value: readonly string[] } | { kind: 'array'; values: string[] }
function captureStringList(value: unknown): ListSnapshot | undefined {
  if (value === null || value === undefined) return { kind: 'primitive', value }
  if (!Array.isArray(value)) return
  for (let index = 0; index < value.length; index++) if (!(index in value) || typeof value[index] !== 'string') return
  if (Object.isFrozen(value)) return { kind: 'frozen', value }
  return { kind: 'array', values: value.slice() }
}
function sameList(snapshot: ListSnapshot, value: unknown): boolean {
  if (snapshot.kind === 'primitive') return Object.is(snapshot.value, value)
  if (!Array.isArray(value)) return false
  if (snapshot.kind === 'frozen') return value === snapshot.value
  if (value.length !== snapshot.values.length) return false
  for (let index = 0; index < value.length; index++) if (value[index] !== snapshot.values[index]) return false
  return true
}
type SceneState = {
  nodes: GpuScene['nodes']; roots: ListSnapshot; selection: ListSnapshot
  view: ValueSnapshot; extent: ValueSnapshot; colorManagement: ValueSnapshot
  interactionRetained: unknown; coherentSamples: unknown; nativeInteraction: unknown
  interactionLease: unknown; background: unknown; transparent: unknown; grid: unknown
  checkerboard: unknown; integratedBlur: unknown; floatCompositing: unknown
  displayFilters: unknown; displayTentRadius: boolean
}
type NodeMemo = { key: string | undefined }
type SceneCache = {
  state: SceneState
  staticKeys: WeakMap<GpuNode, NodeMemo>
  movingKeys: WeakMap<GpuNode, NodeMemo>
}
const sceneCaches = new WeakMap<GpuScene, SceneCache>()
function captureSceneState(scene: GpuScene): SceneState | undefined {
  if (!Object.isFrozen(scene.nodes)) return
  const roots = captureStringList(scene.roots), selection = captureStringList(scene.interactionSelection)
  const view = captureValue(scene.view), extent = captureValue(scene.extent)
  const colorManagement = captureValue(scene.colorManagement)
  if (!roots || !selection || !view || !extent || !colorManagement) return
  return {
    nodes: scene.nodes, roots, selection, view, extent, colorManagement,
    interactionRetained: scene.interactionRetained, coherentSamples: scene.coherentSamples,
    nativeInteraction: scene.nativeInteraction, interactionLease: scene.interactionLease,
    background: scene.background, transparent: scene.transparent, grid: scene.grid,
    checkerboard: scene.checkerboard, integratedBlur: scene.integratedBlur,
    floatCompositing: scene.floatCompositing, displayFilters: scene.displayFilters,
    displayTentRadius: !!scene.displayTentRadius,
  }
}
function sameSceneState(state: SceneState, scene: GpuScene): boolean {
  return scene.nodes === state.nodes && sameList(state.roots, scene.roots) &&
    sameList(state.selection, scene.interactionSelection) &&
    sameValue(state.view, scene.view) && sameValue(state.extent, scene.extent) &&
    sameValue(state.colorManagement, scene.colorManagement) &&
    Object.is(scene.interactionRetained, state.interactionRetained) &&
    Object.is(scene.coherentSamples, state.coherentSamples) &&
    Object.is(scene.nativeInteraction, state.nativeInteraction) &&
    scene.interactionLease === state.interactionLease &&
    Object.is(scene.background, state.background) && Object.is(scene.transparent, state.transparent) &&
    Object.is(scene.grid, state.grid) && Object.is(scene.checkerboard, state.checkerboard) &&
    Object.is(scene.integratedBlur, state.integratedBlur) &&
    Object.is(scene.floatCompositing, state.floatCompositing) &&
    Object.is(scene.displayFilters, state.displayFilters) &&
    (!!scene.displayTentRadius) === state.displayTentRadius
}
function sceneCache(scene: GpuScene): SceneCache | undefined {
  const existing = sceneCaches.get(scene)
  if (existing && sameSceneState(existing.state, scene)) return existing
  const state = captureSceneState(scene)
  if (!state) return
  const next: SceneCache = { state, staticKeys: new WeakMap(), movingKeys: new WeakMap() }
  sceneCaches.set(scene, next)
  return next
}
function sceneIndexReady(scene: GpuScene): boolean {
  return peekSceneIndex(scene) !== undefined || isDeepFrozenData(scene.nodes)
}
function frozenPrefix(scene: GpuScene, position: number): boolean {
  for (let index = 0; index < position; index++) {
    const node = scene.nodes[scene.roots[index]]
    if (node && (!Object.isFrozen(node) || !isDeepFrozenData(node.rect) || !isDeepFrozenData(node.matrix))) return false
  }
  return true
}

/** Only the first moving root's stationary clipped backdrop is independent of
 * its selected descendants. Earlier moving roots, root movement, a new compiled
 * scene, camera or capture lattice must invalidate this proof. */
export function staticBackdropKey(scene: GpuScene, n: GpuNode): string | undefined {
  const cache = sceneCache(scene), memo = cache?.staticKeys.get(n)
  if (memo) return memo.key
  const key = computeStaticBackdropKey(scene, n)
  if (cache && Object.isFrozen(n) && isDeepFrozenData(n.rect) && isDeepFrozenData(n.matrix) &&
      isDeepFrozenData(n.effects) && sceneIndexReady(scene) &&
      frozenPrefix(scene, scene.roots.indexOf(n.id))) {
    cache.staticKeys.set(n, { key })
  }
  return key
}
function computeStaticBackdropKey(scene: GpuScene, n: GpuNode): string | undefined {
  const index = sceneIndex(scene), selection = scene.interactionSelection || []
  if (index.unknownEffectSubtrees.size || !scene.interactionRetained || scene.coherentSamples || !n.clip || n.mask || n.passthrough ||
      !index.roots.has(n.id) || selectionHas(selection, n.id) || !selection.some(id=>index.rootFor.get(id)===n.id)) return
  const position=scene.roots.indexOf(n.id)
  if(selection.some(id=>{const root=index.rootFor.get(id);return !root||scene.roots.indexOf(root)<position}))return
  const prefix=scene.roots.slice(0,position).map(id=>scene.nodes[id])
  // A prior gesture can have changed an earlier subtree without changing its
  // root box. Such dynamic ancestors cannot certify a stationary background.
  if(prefix.some(node=>node?.previewDynamic))return
  return JSON.stringify([prefix.map(node=>node?[node.id,node.rect,node.matrix]:null),n.id,n.rect,n.matrix,n.effects,scene.view,scene.extent,scene.background,scene.transparent,
    scene.grid,scene.checkerboard,scene.colorManagement,scene.integratedBlur,scene.floatCompositing,!!scene.displayTentRadius],
    (_key,value)=>Object.is(value,-0)?'-0':value)
}

/** A translated first selected root samples an unchanged prefix. The lease
 * certifies that only selected transforms changed; no arbitrary document edit
 * may reuse this result. Crop boundaries are handled by the overlap planner. */
export function movingBackdropKey(scene: GpuScene, n: GpuNode): string | undefined {
  const cache = sceneCache(scene), memo = cache?.movingKeys.get(n)
  if (memo) return memo.key
  const key = computeMovingBackdropKey(scene, n)
  if (cache && Object.isFrozen(n) && isDeepFrozenData(n.effects) && sceneIndexReady(scene) &&
      frozenPrefix(scene, scene.roots.indexOf(n.id))) {
    cache.movingKeys.set(n, { key })
  }
  return key
}
function computeMovingBackdropKey(scene: GpuScene, n: GpuNode): string | undefined {
  const selection=scene.interactionSelection
  if (!scene.nativeInteraction || !scene.interactionLease || !scene.interactionRetained || scene.coherentSamples ||
      !n.clip || n.mask || n.passthrough || !selection || !selectionHas(selection, n.id)) return
  const index=sceneIndex(scene), position=scene.roots.indexOf(n.id)
  if(index.unknownEffectSubtrees.size || position<0 || selection.some(id=>index.rootFor.get(id)!==n.id))return
  const prefix=scene.roots.slice(0,position).map(id=>scene.nodes[id])
  if(prefix.some(node=>node?.previewDynamic))return
  return JSON.stringify([prefix.map(node=>node?[node.id,node.rect,node.matrix]:null),n.id,n.effects,
    scene.view,scene.extent,scene.background,scene.transparent,scene.grid,scene.checkerboard,
    scene.colorManagement,scene.integratedBlur,scene.floatCompositing,scene.displayFilters,!!scene.displayTentRadius],
    (_key,value)=>Object.is(value,-0)?'-0':value)
}
