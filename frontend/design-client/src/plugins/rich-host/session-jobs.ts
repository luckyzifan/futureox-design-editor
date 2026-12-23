export type PluginUiState = { html: string; width: number; height: number; title: string; visible: boolean; themeColors?: boolean; closed?: boolean }
/** One section a codegen generate handler returns. */
export type PluginCodegenSection = { language: string; code: string; title?: string }
/** What the latest generate event produced, or why it failed. */
export type PluginCodegenOutput = { sections: PluginCodegenSection[]; error?: string }
export type PluginCodegenUnit = 'PIXEL' | 'SCALED'
export type PluginCodegenPreferences = { readonly customSettings: Readonly<Record<string, string>> } & (
  | { readonly unit: 'PIXEL' }
  | { readonly unit: 'SCALED'; readonly scaleFactor: number }
)
export type PluginCodegenTarget = {
  nodeId: string
  language: string
  preferences: PluginCodegenPreferences
}

export type PluginPromptFormField =
  | { id: string; kind: 'select'; label: string; description?: string; options: string[]; selectedIndex: number }
  | { id: string; kind: 'radio'; label: string; options: string[]; selectedIndex: number }
  | { id: string; kind: 'text'; label: string; value: string }
  | { id: string; kind: 'checkbox'; label: string; checked: boolean }

export type PluginPromptRequest = {
  message: string
  title?: string
  initialValue?: string
  type?: 'string' | 'selection' | 'form'
  possibleValues?: string[]
  fields?: PluginPromptFormField[]
  confirmLabel?: string
  cancelLabel?: string
}
export type PluginPromptResult =
  | { cancelled: true }
  | { cancelled: false; value: string; values?: Record<string, string | number | boolean> }
export type PluginPromptJob = { id: string; request: PluginPromptRequest }
export type PluginPaletteFileOpenRequest = {
  kind: 'open'
  extension: 'sketchpalette'
  maxBytes: number
  acceptedExtensions: readonly ['sketchpalette']
}
export type PluginPaletteFileSaveRequest = {
  kind: 'save'
  extension: 'sketchpalette'
  suggestedName: string
  text: string
  maxBytes: number
  acceptedExtensions: readonly ['sketchpalette']
}
export type PluginPaletteFileRequest = PluginPaletteFileOpenRequest | PluginPaletteFileSaveRequest
export type PluginPaletteFileOpenResult =
  | { cancelled: true }
  | { cancelled?: false; name: string; text: string }
export type PluginPaletteFileSaveResult =
  | { cancelled: true }
  | { cancelled?: false; name: string }
export type PluginPaletteFileResult = PluginPaletteFileOpenResult | PluginPaletteFileSaveResult
export type PluginPaletteFileOutcome =
  | { ok: true; cancelled: true }
  | { ok: true; cancelled: false; name: string; text?: string }
  | { ok: false; code: string; message: string }

function clampPromptText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function parsePromptFormFields(raw: unknown): PluginPromptFormField[] {
  if (!Array.isArray(raw)) return []
  const fields: PluginPromptFormField[] = []
  for (const entry of raw.slice(0, 32)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    const id = clampPromptText(item.id, 64)
    const label = clampPromptText(item.label, 200)
    if (!id || !label) continue
    if (item.kind === 'select' || item.kind === 'radio') {
      const options = Array.isArray(item.options) ? item.options.slice(0, 64).map(opt => String(opt).slice(0, 200)) : []
      if (!options.length) continue
      const rawIndex = typeof item.selectedIndex === 'number' && Number.isFinite(item.selectedIndex) ? Math.trunc(item.selectedIndex) : 0
      const selectedIndex = Math.max(0, Math.min(options.length - 1, rawIndex))
      if (item.kind === 'select') {
        const description = clampPromptText(item.description, 400)
        fields.push({ id, kind: 'select', label, ...(description ? { description } : {}), options, selectedIndex })
      } else {
        fields.push({ id, kind: 'radio', label, options, selectedIndex })
      }
    } else if (item.kind === 'text') {
      fields.push({ id, kind: 'text', label, value: clampPromptText(item.value, 2000) })
    } else if (item.kind === 'checkbox') {
      fields.push({ id, kind: 'checkbox', label, checked: Boolean(item.checked) })
    }
  }
  return fields
}

export function buildPluginPromptRequest(message: string, rawOpts: unknown): PluginPromptRequest {
  const opts = rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts) ? rawOpts as Record<string, unknown> : {}
  const title = clampPromptText(opts.title, 240)
  const confirmLabel = clampPromptText(opts.confirmLabel, 80)
  const cancelLabel = clampPromptText(opts.cancelLabel, 80)
  const type = opts.type === 'form' ? 'form' as const : opts.type === 'selection' ? 'selection' as const : 'string' as const
  const fields = type === 'form' ? parsePromptFormFields(opts.fields) : []
  return {
    message,
    ...(title ? { title } : {}),
    ...(typeof opts.initialValue === 'string' ? { initialValue: opts.initialValue.slice(0, 2000) } : {}),
    type: type === 'form' && fields.length > 0 ? 'form' : type === 'selection' ? 'selection' : 'string',
    ...(Array.isArray(opts.possibleValues)
      ? { possibleValues: opts.possibleValues.slice(0, 100).map(v => String(v)) }
      : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(confirmLabel ? { confirmLabel } : {}),
    ...(cancelLabel ? { cancelLabel } : {}),
  }
}

/** One face from the host font catalog (desktop `fonts.list`). The web build has none. */
export type PluginSystemFontFace = { id: string; family: string; style: string; index: number; sourceIndex?: number; weight?: number; italic?: boolean }
export type PluginSystemFontRead = {
  /** Source catalog face identity; its id must match the requested catalog face. */
  face: PluginSystemFontFace
  data: string
  /** Face index within `data`; extracted collection faces always use 0. */
  index?: number
  /** Original collection face index, retained for source identity checks. */
  sourceIndex?: number
  extracted?: boolean
}
export type PluginSystemFonts = {
  list(): Promise<readonly PluginSystemFontFace[] | null>
  read(request: { id: string }): Promise<PluginSystemFontRead | null>
}
export type PluginFontJob = { id: string; family: string; style: string }
export type PluginExportJob = { id: string; nodeId?: string; pageId: string; format: 'png' | 'jpeg' | 'pdf'; scale: number }
