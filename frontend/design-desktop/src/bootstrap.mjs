import module from 'node:module'

// Enable Node's V8 module compile cache before the host entry graph is loaded.
// A static import of main.mjs would compile it (and its imports) before this
// runs; the dynamic import lets warm launches reuse cached bytecode instead.
// Propagating the resolved directory lets host workers/utility processes inherit
// the same cache through their sanitized environment. Best-effort by design: an
// unavailable or read-only cache is an optimization miss, never a startup
// failure or a policy decision.
try {
  const cache = module.enableCompileCache?.()
  if (cache?.directory && !process.env.NODE_COMPILE_CACHE) process.env.NODE_COMPILE_CACHE = cache.directory
} catch { /* compile cache unavailable */ }
await import('./main.mjs')
