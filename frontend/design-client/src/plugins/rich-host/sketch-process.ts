/** One process request delegated by the offline Sketch shim. The renderer
 * never supplies a host path: only package resource tokens are executable. */
export type SketchProcessRequest = {
  file: string
  args: string[]
  cwd?: string
  timeoutMs?: number
  input?: string
  encoding?: string
}

export type SketchProcessResult = { status: number; stdout: string; stderr: string }
export type SketchProcessRunner = (request: SketchProcessRequest) => SketchProcessResult
