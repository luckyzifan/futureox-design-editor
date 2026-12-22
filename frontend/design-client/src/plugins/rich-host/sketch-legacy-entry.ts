/**
 * Strictly bounded legacy top-level Sketch command completion gate (#5045).
 *
 * Legacy third-party Sketch packages (such as Name My Color 1.0) declare the
 * standard default `handlers.run: "onRun"` in manifest.json while placing
 * executable command statements directly at top level without defining or
 * exporting `onRun`.
 *
 * Completion without an exported handler is admitted ONLY when ALL of these
 * hold simultaneously:
 * 1. Normal command run (never SelectionChanged, data supplier, or action).
 * 2. Manifest declared the standard default `'onRun'` run handler.
 * 3. Direct top-level evaluation of the selected entry script (never merely a
 *    required dependency module) actually invoked at least one host Sketch API
 *    and completed cleanly without throwing.
 * 4. The entry script did not define a non-function `onRun`, did not reassign
 *    `module.exports`, did not attach any own properties or symbols to
 *    `exports`, and did not mutate `this` (prototype or own properties beyond
 *    the four injected CommonJS receiver bindings).
 *
 * Every custom handler name, empty/no-op script, helper-only module, or script
 * exporting other symbols continues to fail closed with
 * `Sketch command handler "<name>" was not exported by <script>`.
 */
export const SKETCH_LEGACY_TOP_LEVEL_HELPER = String.raw`
function __createSketchEntryActivityTracker(selectedScript) {
  const INITIAL_RECEIVER_KEYS = { exports: 1, module: 1, require: 1, context: 1 }
  const evalStack = []
  let directApiUsed = false
  return {
    enterModule: function (file) {
      evalStack.push(file)
    },
    leaveModule: function () {
      evalStack.pop()
    },
    markApiActivity: function () {
      if (evalStack.length === 1 && evalStack[0] === selectedScript) {
        directApiUsed = true
      }
    },
    canCompleteTopLevel: function (state) {
      if (!state || state.selectionEvent) return false
      const selected = state.selected
      if (!selected || selected.defaultRunHandler !== true || selected.handler !== 'onRun') return false
      if (!directApiUsed || state.nonFunctionHandlerDefined) return false
      if (state.exported !== state.initialExports) return false
      if (!state.exported || typeof state.exported !== 'object') return false
      if (Object.getOwnPropertyNames(state.exported).length !== 0) return false
      if (Object.getOwnPropertySymbols(state.exported).length !== 0) return false
      const receiver = state.receiver
      if (!receiver || typeof receiver !== 'object') return false
      if (Object.getPrototypeOf(receiver) !== null) return false
      if (Object.getOwnPropertySymbols(receiver).length !== 0) return false
      const keys = Object.getOwnPropertyNames(receiver)
      if (keys.length !== 4) return false
      for (let i = 0; i < keys.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(INITIAL_RECEIVER_KEYS, keys[i])) return false
      }
      return true
    },
  }
}
`
