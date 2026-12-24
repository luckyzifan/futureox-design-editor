const ON_RUN_DECLARATION = /\b(?:function|const|let|var)\s+onRun\b/

/** Strip comments and string/template literals before looking for a real
 * top-level `onRun` declaration; textual mentions inside comments or strings
 * must not bypass the Run Script wrapper. */
function hasOnRunDeclaration(source: string): boolean {
  let code = ''
  for (let i = 0; i < source.length;) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i++
      code += ' '
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i = Math.min(source.length, i + 2)
      code += ' '
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      i++
      while (i < source.length) {
        const current = source[i]
        if (current === '\\') { i += 2; continue }
        if (current === quote) { i++; break }
        i++
      }
      code += ' '
      continue
    }
    code += ch
    i++
  }
  return ON_RUN_DECLARATION.test(code)
}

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
  if (hasOnRunDeclaration(source)) return source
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
