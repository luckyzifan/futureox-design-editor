const ON_RUN_DECLARATION = /\b(?:function|const|let|var)\s+onRun\b/

/**
 * Prepare typed Run Script input for the isolated Sketch plugin host.
 *
 * Scripts that declare `onRun` keep the plugin runtime's direct handler export.
 * Everything else runs inside an async entry wrapper so top-level `await` works
 * and a CommonJS `module.exports = function () {}` (or `{ onRun }` / `{ default }`)
 * is invoked instead of being silently dropped. The wrapper receives its own
 * module/exports pair so the host's outer module bindings remain untouched.
 */
export function sketchRunScriptSource(source: string): string {
  if (ON_RUN_DECLARATION.test(source)) return source
  return `async function onRun(context) {
  const __futureoxRunScriptModule = { exports: {} }
  await (async function (module, exports) {
${source}
  }).call(__futureoxRunScriptModule.exports, __futureoxRunScriptModule, __futureoxRunScriptModule.exports)
  const __futureoxRunScriptExport = __futureoxRunScriptModule.exports
  let __futureoxRunScriptHandler = null
  if (typeof __futureoxRunScriptExport === 'function') __futureoxRunScriptHandler = __futureoxRunScriptExport
  else if (__futureoxRunScriptExport && typeof __futureoxRunScriptExport === 'object') {
    if (typeof __futureoxRunScriptExport.onRun === 'function') __futureoxRunScriptHandler = __futureoxRunScriptExport.onRun
    else if (typeof __futureoxRunScriptExport.default === 'function') __futureoxRunScriptHandler = __futureoxRunScriptExport.default
  }
  if (__futureoxRunScriptHandler) await __futureoxRunScriptHandler(context)
}`
}
