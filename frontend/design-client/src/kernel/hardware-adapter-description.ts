const SYNTHETIC_COMMIT_DESCRIPTIONS = new Set([
  'WebGPU',
  'exact local repair',
  'exact whole viewport',
  'exact zoom focus viewport',
  'native commit viewport',
  'retained native page translation',
])

export function isHardwareAdapterDescription(description: string | undefined): description is string {
  return typeof description === 'string' && description.length > 0 && !SYNTHETIC_COMMIT_DESCRIPTIONS.has(description)
}
