import { PluginApiError } from './errors'

/** Explicit opt-in for resolving uniquely case-mismatched in-package Sketch script paths. */
export type SketchCaseRepairOptions = {
  repairSketchCase?: boolean
}

export type SketchScriptCaseRepair = {
  declared: string
  resolved: string
}

export type SketchScriptCaseAmbiguity = {
  declared: string
  matches: string[]
}

export type SketchScriptCaseDiagnosis = {
  repairs: SketchScriptCaseRepair[]
  missing: string[]
  ambiguous: SketchScriptCaseAmbiguity[]
}

type SketchScriptDeclaration = { script: string }
type SketchManifestShape = {
  name: string
  commands: readonly SketchScriptDeclaration[]
  selectionFinished?: SketchScriptDeclaration
} & Record<string, unknown>

/**
 * Thrown when admission fails because declared command scripts differ only by
 * letter case from unique package files. Callers must explicitly opt in to
 * repair the in-memory/install copy; the original manifest is never rewritten.
 */
export class SketchScriptCaseRepairRequiredError extends PluginApiError {
  readonly repairs: readonly SketchScriptCaseRepair[]

  constructor(message: string, repairs: readonly SketchScriptCaseRepair[]) {
    super('missing_source', message)
    this.name = 'SketchScriptCaseRepairRequiredError'
    this.repairs = repairs.map(({ declared, resolved }) => ({ declared, resolved }))
  }
}

function isSafeSketchScriptPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 180 ||
      value.includes('\\') || value.startsWith('/') || value.includes('\0')) return false
  const parts = value.split('/')
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..')) return false
  return /\.(?:m?js|cocoascript|sketchscript|json)$/i.test(value)
}

/** Diagnose case-only mismatches without ever accepting traversal or ambiguous collisions. */
export function planSketchScriptCaseRepair(
  declaredScriptPaths: readonly string[],
  scriptFiles: ReadonlyMap<string, string>,
): SketchScriptCaseDiagnosis {
  const byFold = new Map<string, string[]>()
  for (const candidate of scriptFiles.keys()) {
    if (!isSafeSketchScriptPath(candidate)) continue
    const key = candidate.toLowerCase()
    const entries = byFold.get(key)
    if (entries) entries.push(candidate)
    else byFold.set(key, [candidate])
  }
  const repairs: SketchScriptCaseRepair[] = []
  const missing: string[] = []
  const ambiguous: SketchScriptCaseAmbiguity[] = []
  const seen = new Set<string>()
  for (const declared of declaredScriptPaths) {
    if (seen.has(declared)) continue
    seen.add(declared)
    if (!isSafeSketchScriptPath(declared)) {
      missing.push(declared)
      continue
    }
    if (scriptFiles.has(declared)) continue
    const matches = [...(byFold.get(declared.toLowerCase()) ?? [])].sort()
    if (matches.length === 1) {
      const resolved = matches[0]
      if (resolved) repairs.push({ declared, resolved })
    } else if (matches.length > 1) {
      ambiguous.push({ declared, matches })
    } else {
      missing.push(declared)
    }
  }
  return { repairs, missing, ambiguous }
}

function declaredScripts(parsed: SketchManifestShape): string[] {
  const scripts: string[] = []
  for (const command of parsed.commands) scripts.push(command.script)
  if (parsed.selectionFinished) scripts.push(parsed.selectionFinished.script)
  return scripts
}

function ambiguityMessage(pluginName: string, ambiguity: SketchScriptCaseAmbiguity): string {
  const listed = ambiguity.matches.slice(0, 4).map(match => `"${match}"`).join(', ')
  const extra = ambiguity.matches.length > 4 ? ` (+${ambiguity.matches.length - 4} more)` : ''
  return `Sketch plugin "${pluginName}" has ambiguous case-insensitive script path "${ambiguity.declared}" matching ${listed}${extra}`
}

function resolveParsed<T extends SketchManifestShape>(
  parsed: T,
  scriptFiles: ReadonlyMap<string, string>,
  repairSketchCase: boolean,
): { parsed: T; repairs: SketchScriptCaseRepair[] } {
  const diagnosis = planSketchScriptCaseRepair(declaredScripts(parsed), scriptFiles)
  const ambiguity = diagnosis.ambiguous[0]
  if (repairSketchCase) {
    if (ambiguity) throw new PluginApiError('invalid_plugin', ambiguityMessage(parsed.name, ambiguity))
    const missing = new Set(diagnosis.missing)
    const missingCommand = parsed.commands.find(command => missing.has(command.script))
    if (missingCommand) {
      throw new PluginApiError(
        'missing_source',
        `Sketch plugin "${parsed.name}" is missing command script "${missingCommand.script}"`,
      )
    }
    if (parsed.selectionFinished && missing.has(parsed.selectionFinished.script)) {
      throw new PluginApiError(
        'missing_source',
        `Sketch plugin "${parsed.name}" is missing selection action script "${parsed.selectionFinished.script}"`,
      )
    }
    if (!diagnosis.repairs.length) return { parsed, repairs: [] }
  } else {
    const unresolved = new Set([
      ...diagnosis.repairs.map(item => item.declared),
      ...diagnosis.missing,
      ...diagnosis.ambiguous.map(item => item.declared),
    ])
    const repairable = !diagnosis.missing.length && !diagnosis.ambiguous.length && diagnosis.repairs.length > 0
    const missingCommand = parsed.commands.find(command => unresolved.has(command.script))
    if (missingCommand) {
      const message = `Sketch plugin "${parsed.name}" is missing command script "${missingCommand.script}"`
      throw repairable
        ? new SketchScriptCaseRepairRequiredError(message, diagnosis.repairs)
        : new PluginApiError('missing_source', message)
    }
    if (parsed.selectionFinished && unresolved.has(parsed.selectionFinished.script)) {
      const message = `Sketch plugin "${parsed.name}" is missing selection action script "${parsed.selectionFinished.script}"`
      throw repairable
        ? new SketchScriptCaseRepairRequiredError(message, diagnosis.repairs)
        : new PluginApiError('missing_source', message)
    }
    return { parsed, repairs: [] }
  }
  const resolved = new Map(diagnosis.repairs.map(item => [item.declared, item.resolved]))
  const commands = parsed.commands.map(command => ({ ...command, script: resolved.get(command.script) ?? command.script }))
  const selectionFinished = parsed.selectionFinished
    ? { ...parsed.selectionFinished, script: resolved.get(parsed.selectionFinished.script) ?? parsed.selectionFinished.script }
    : undefined
  return {
    parsed: {
      ...parsed,
      commands,
      ...(selectionFinished ? { selectionFinished } : {}),
    },
    repairs: diagnosis.repairs,
  }
}

/** Resolve command scripts either exactly or, only with explicit opt-in, by unique case match. */
export function resolveSketchScriptPaths<T extends SketchManifestShape>(
  parsed: T,
  scriptFiles: ReadonlyMap<string, string>,
  repairSketchCase: boolean,
): { parsed: T; repairs: SketchScriptCaseRepair[] } {
  return resolveParsed(parsed, scriptFiles, repairSketchCase)
}
