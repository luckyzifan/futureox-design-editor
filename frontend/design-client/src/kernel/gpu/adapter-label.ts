/** Format a bounded, sanitized WebGPU adapter label from `GPUAdapterInfo` so
 * users on dual-GPU Windows hosts can see whether Chromium selected an iGPU
 * or dGPU even when `info.description` is masked to an empty string (#2218). */
export function formatWebGpuAdapterLabel(info?: {
  vendor?: string
  architecture?: string
  device?: string
  description?: string
} | null): string {
  const clean = (raw?: string) =>
    typeof raw === 'string'
      ? raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim()
      : ''
  const description = clean(info?.description)
  const vendor = clean(info?.vendor)
  const architecture = clean(info?.architecture)
  const device = clean(info?.device)
  let label = description
  if (label && vendor && !label.toLowerCase().includes(vendor.toLowerCase())) {
    label = `${vendor} ${label}`
  }
  if (!label) {
    label = [vendor, architecture, device].filter(Boolean).join(' ')
  }
  return (label || 'WebGPU').slice(0, 96)
}
