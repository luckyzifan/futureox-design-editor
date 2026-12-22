import type { DesktopResult } from './desktop'
import type { InterfaceLocale, SketchAppearance, SketchFrameOrder } from './interface-preference'

export type PrototypePreferences = { follow: boolean; floating: boolean }
type Snapshot = {
  locale: InterfaceLocale
  frameOrder?: SketchFrameOrder
  sketchAppearance?: SketchAppearance
  reducedMotion?: boolean
  revision: number
  start: string
  page: string
  selection: string | null
  snapshot?: string
}
export type PrototypeWindowState = Snapshot & PrototypePreferences & { playbackRequest: number }
type Update = Snapshot & { owner: string }
type OwnerEvent = { owner: string } & (
  { kind: 'flag'; id: string; revision: number; page: string; enabled: boolean } |
  { kind: 'closed' } | { kind: 'reveal'; id: string; revision: number } |
  ({ kind: 'settings' } & PrototypePreferences)
)
export type PrototypeHost = {
  open(value: Update & { snapshot: string; restart?: boolean } & PrototypePreferences): Promise<DesktopResult>
  update(value: Update): Promise<DesktopResult>
  close(owner: string): Promise<DesktopResult>
  subscribe(callback: (event: OwnerEvent) => void): () => void
}
export type PrototypeWindowBridge = {
  close(): Promise<void>
  read(revision: number | null): Promise<PrototypeWindowState>
  onChange(callback: () => void): () => void
  follow(enabled: boolean): Promise<void>
  floating(enabled: boolean): Promise<void>
  flag(id: string, page: string, revision: number, enabled: boolean): Promise<void>
  reveal(id: string, revision: number): Promise<void>
  openExternalLink?(url: string): Promise<void>
}
