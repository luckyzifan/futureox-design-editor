const listeners = new Set<() => void>()

/** Sketch Layer > Path > Offset shares one "Create new layer" preference
 * between the inspector checkbox and the canvas drag bake, so a drag offset
 * never destroys the original layer the panel would have kept (#5833). */
let offsetBakeCreatesLayer = true

export function offsetBakeCreatesLayerPreferred(): boolean {
  return offsetBakeCreatesLayer
}

export function setOffsetBakeCreatesLayerPreferred(value: boolean): void {
  if (value === offsetBakeCreatesLayer) return
  offsetBakeCreatesLayer = value
  for (const listener of [...listeners]) listener()
}

export function subscribeOffsetBakeCreatesLayer(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
