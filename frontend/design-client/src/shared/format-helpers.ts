/**
 * Small formatting and numeric helpers shared across call sites that must
 * keep byte-identical output. Each contract below is preserved exactly from
 * the previous per-file implementations (see shared/format-helpers.test.ts
 * for the old-implementation equivalence grids).
 */

/** Clamp `value` into the closed interval [min, max]. NaN propagates and
 * ±Infinity clamps to the nearer bound. Callers must pass min <= max. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escape the five HTML-significant characters so text can be interpolated
 * into element content and quoted attributes without breaking markup. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch] ?? ch)
}

/** GPU memory readouts: binary (1024-step) scaling with IEC unit labels.
 * Undefined or non-finite values render as an em dash placeholder. */
export function formatBytesBinary(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  if (value < 1024) return `${value} B`
  const units = ['KiB', 'MiB', 'GiB']
  let scaled = value
  let unit = 'B'
  for (const next of units) {
    if (scaled < 1024) break
    scaled /= 1024
    unit = next
  }
  return `${scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)} ${unit}`
}

/** Asset/file sizes: decimal-style unit labels (B/KB/MB) with two decimal
 * places above 1 KB. Thresholds stay 1024-step as the historical callers do. */
export function formatBytesDecimal(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
