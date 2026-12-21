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

export type PluginPromptRequest = {
  message: string
  initialValue?: string
  type?: 'string' | 'selection'
  possibleValues?: string[]
}
export type PluginPromptResult = { cancelled: true } | { cancelled: false; value: string }
export type PluginPromptJob = { id: string; request: PluginPromptRequest }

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
export type PluginExportJob = { id: string; nodeId: string; pageId: string; format: 'png' | 'jpeg' | 'pdf'; scale: number }
