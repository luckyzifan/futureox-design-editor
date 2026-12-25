import type { SketchImageAppearanceDiagnostic } from './import-file-worker'
import type { DesignDocument } from './model'

export type SketchImageAppearancePrompt = Readonly<{
  document: DesignDocument
  session: number
  version: number
  fontConflict?: string
  completed?: readonly SketchImageAppearanceDiagnostic[]
}>

export function isSketchImageAppearanceRefusal(error: unknown): boolean {
  return String(error).includes('Sketch cannot preserve image transform/adjust')
}
