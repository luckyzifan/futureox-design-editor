export function boundedDisplayRadius(radius: number, limit: number, channels = 15) {
  return Number.isFinite(limit) && limit > 0 && limit <= 32 && Number.isFinite(radius) &&
    radius > 0 && radius <= limit && channels === 15 && Math.ceil(Math.fround(radius)) === Math.ceil(radius)
}
export function displayFilterPass(enabled: boolean, limit: number | undefined, prepared: boolean,
  u: Float32Array, channels: number, filter?: {kind: 'tent'; radius: number}) {
  if (!enabled || u[16] !== 22 || u[39] === 2 || u[39] === 4) return false
  if (limit === undefined) return true // Existing unbounded web display contract.
  // The rational and display coefficient textures have different layouts.
  // Keep the original radius, not just its rounded uniform, in the decision.
  return prepared && filter?.kind === 'tent' && Math.fround(filter.radius) === u[36] &&
    boundedDisplayRadius(filter.radius, limit, channels)
}
