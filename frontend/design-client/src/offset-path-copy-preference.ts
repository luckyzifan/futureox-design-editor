/** Sketch Layer > Path > Offset shares one "Create new layer" preference
 * between the inspector checkbox and the canvas drag bake, so a drag offset
 * never destroys the original layer the panel would have kept (#5833). */
let offsetBakeCreatesLayer = true

export function offsetBakeCreatesLayerPreferred(): boolean {
  return offsetBakeCreatesLayer
}

export function setOffsetBakeCreatesLayerPreferred(value: boolean): void {
  offsetBakeCreatesLayer = value
}
