import type { DesktopResult } from '../desktop'

export type DesignAiModel = 'pro' | 'flash'
export type DesignAiVariantCount = 1 | 2 | 3 | 4
export type DesignAiProviderMode = 'auto' | 'local' | 'remote'
export type DesignAiLayer = {
  name: string; zIndex: number; x: number; y: number; width: number; height: number
  imageWidth: number; imageHeight: number; uri: string
}
export type DesignAiVariant = { width: number; height: number; layers: DesignAiLayer[] }
export type DesignAiResult = DesignAiVariant & { variants?: DesignAiVariant[] }
export type DesignAiStatusPayload = {
  configured: boolean
  busy: boolean
  maxVariants?: number
  localRemoveBackground?: boolean
  localRemoveBackgroundEngine?: string
}
export type DesignAiRequest = {
  requestId: string; mode: 'generate' | 'decompose' | 'remove-background'; model?: DesignAiModel
  prompt?: string; size?: '1K' | '1.5K' | '2K'; count?: DesignAiVariantCount; image?: string
  provider?: DesignAiProviderMode
}
export interface DesignAiBridge {
  status(): Promise<DesktopResult<DesignAiStatusPayload>>
  configure(request: { apiKey: string }): Promise<DesktopResult<DesignAiStatusPayload>>
  run(request: DesignAiRequest): Promise<DesktopResult<{ result: DesignAiResult }>>
  cancel(request: { requestId: string }): Promise<DesktopResult>
}
