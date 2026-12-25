export const GLYPH_PALETTE_MANIFEST_ID: string
export const GLYPH_PALETTE_RESOURCE: string
export const GLYPH_PALETTE_OFFLINE_MARKER: string
export function adaptGlyphPaletteHtml(html: string, options?: { pluginId?: string }): string
export function adaptGlyphPaletteResourceBytes(pluginId: string, relativePath: string, bytes: Uint8Array): Uint8Array | null
